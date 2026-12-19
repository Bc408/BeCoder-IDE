/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import electron from 'electron';
import { raceTimeout, RunOnceScheduler } from '../../../base/common/async.js';
import { CancellationTokenSource } from '../../../base/common/cancellation.js';
import { Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { IProcessEnvironment, OperatingSystem, OS } from '../../../base/common/platform.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { IAuxiliaryWindowsMainService } from '../../auxiliaryWindow/electron-main/auxiliaryWindows.js';
import { IDialogMainService } from '../../dialogs/electron-main/dialogMainService.js';
import { NativeParsedArgs } from '../../environment/common/argv.js';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { isLaunchedFromCli } from '../../environment/node/argvHelper.js';
import { IUnattendedRestartWindowReadiness } from '../../lifecycle/common/unattendedRestart.js';
import { ILogService } from '../../log/common/log.js';
import { SystemIdleState, ThermalState } from '../../native/common/native.js';
import { IProductService } from '../../product/common/productService.js';
import { IStateService } from '../../state/node/state.js';
import { ICodeWindow } from '../../window/electron-main/window.js';
import { IWindowsMainService } from '../../windows/electron-main/windows.js';
import { isUnattendedRestartSupported, IUpdateService, RESTART_WHEN_IDLE_SETTING, StateType } from '../common/update.js';
import { getRelaunchArguments } from './updateRelaunchArguments.js';

export const UNATTENDED_RESTART_LOCKED_DURATION = 60 * 1000;
const WINDOW_READINESS_TIMEOUT = 10 * 1000;
const ATTEMPT_KEY = 'update.lastUnattendedAttempt';

/**
 * Switches with which the session would not come back as it is after the update relaunch:
 * they are either not carried over, or (`disable-layout-restore`) discard the saved layout.
 */
const SESSION_ARGUMENTS: readonly (keyof NativeParsedArgs)[] = [
	'disable-extensions',
	'disable-extension',
	'disable-layout-restore',
	'enable-proposed-api',
	'profile',
	'profile-temp',
	'use-inmemory-secretstorage',
];

export interface IUnattendedRestartHost {
	readonly onDidLockScreen: Event<void>;
	readonly onDidUnlockScreen: Event<void>;
	readonly onDidSuspend: Event<void>;
	readonly onDidResume: Event<void>;
	readonly onDidSwitchToBattery: Event<void>;
	readonly onDidChangeThermalState: Event<ThermalState>;
	isWindowFocused(): boolean;

	/**
	 * On macOS, reports the screen as locked only shortly after the lock event.
	 */
	getIdleState(): SystemIdleState;
	isOnBatteryPower(): boolean;
	getThermalState(): ThermalState;
}

function createElectronHost(): IUnattendedRestartHost {
	const { BrowserWindow, powerMonitor } = electron;

	return {
		onDidLockScreen: Event.fromNodeEventEmitter<void>(powerMonitor, 'lock-screen'),
		onDidUnlockScreen: Event.fromNodeEventEmitter<void>(powerMonitor, 'unlock-screen'),
		onDidSuspend: Event.fromNodeEventEmitter<void>(powerMonitor, 'suspend'),
		onDidResume: Event.fromNodeEventEmitter<void>(powerMonitor, 'resume'),
		onDidSwitchToBattery: Event.fromNodeEventEmitter<void>(powerMonitor, 'on-battery'),
		onDidChangeThermalState: Event.map(Event.fromNodeEventEmitter<{ state: ThermalState }>(powerMonitor, 'thermal-state-change'), e => e.state),
		isWindowFocused: () => !!BrowserWindow.getFocusedWindow(),
		getIdleState: () => powerMonitor.getSystemIdleState(60),
		isOnBatteryPower: () => powerMonitor.isOnBatteryPower(),
		getThermalState: () => powerMonitor.getCurrentThermalState(),
	};
}

export interface IUnattendedRestartSchedulerOptions {
	readonly getWindowReadiness: (window: ICodeWindow) => Promise<IUnattendedRestartWindowReadiness>;
	readonly isProductIdle: () => boolean;
	readonly host?: IUnattendedRestartHost;
	readonly os?: OperatingSystem;
	readonly argv?: readonly string[];
	readonly env?: IProcessEnvironment;
}

function isUnderThermalPressure(state: ThermalState): boolean {
	return state !== 'nominal' && state !== 'fair';
}

/**
 * Returns whether the arguments contain switches that shape the session but that the relaunch drops.
 */
function hasSessionArguments(args: NativeParsedArgs): boolean {
	return SESSION_ARGUMENTS.some(key => {
		const value = args[key];
		return Array.isArray(value) ? value.length > 0 : !!value;
	});
}

/**
 * Returns whether restarting would drop command line arguments that shape the current session.
 */
export function hasArgumentsLostOnRelaunch(args: NativeParsedArgs, argv: readonly string[], os: OperatingSystem): boolean {
	if (os === OperatingSystem.Macintosh && getRelaunchArguments(args, argv)) {
		return true; // the macOS updater relaunches without any arguments
	}

	return hasSessionArguments(args);
}

/**
 * BeCoder does not have a background relaunch or exact auxiliary-window restore.
 * Only consider an active, normal desktop window. Do not wake the device to update.
 */
export class UnattendedRestartScheduler extends Disposable {
	private readonly host: IUnattendedRestartHost;
	private readonly os: OperatingSystem;
	private pending: CancellationTokenSource | undefined;
	private readonly timer = this._register(new RunOnceScheduler(() => {
		this.evaluate().catch(error => this.logService.error('update#unattendedRestart', error));
	}, UNATTENDED_RESTART_LOCKED_DURATION));

	constructor(
		private readonly options: IUnattendedRestartSchedulerOptions,
		@IUpdateService private readonly updateService: IUpdateService,
		@IWindowsMainService private readonly windowsMainService: IWindowsMainService,
		@IAuxiliaryWindowsMainService private readonly auxiliaryWindowsMainService: IAuxiliaryWindowsMainService,
		@IDialogMainService private readonly dialogMainService: IDialogMainService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IEnvironmentMainService private readonly environmentMainService: IEnvironmentMainService,
		@IProductService private readonly productService: IProductService,
		@ILogService private readonly logService: ILogService,
		@IStateService private readonly stateService: IStateService,
	) {
		super();

		this.host = options.host ?? createElectronHost();
		this.os = options.os ?? OS;

		if (!isUnattendedRestartSupported(this.os)) {
			return;
		}
		this._register(this.host.onDidLockScreen(() => {
			this.cancel();
			if (this.enabled() && this.host.isWindowFocused() && this.updateService.state.type === StateType.Ready) {
				this.pending = new CancellationTokenSource();
				this.timer.schedule();
			}
		}));
		this._register(Event.any(this.host.onDidUnlockScreen, this.host.onDidSuspend, this.host.onDidResume, this.host.onDidSwitchToBattery)(() => this.cancel()));
		this._register(this.host.onDidChangeThermalState(state => {
			if (isUnderThermalPressure(state)) {
				this.cancel();
			}
		}));
		this._register(this.updateService.onStateChange(() => this.cancel()));
	}

	override dispose(): void {
		this.cancel();
		super.dispose();
	}

	private cancel(): void {
		this.timer.cancel();
		this.pending?.dispose(true);
		this.pending = undefined;
	}

	private enabled(): boolean {
		return !!this.productService.updateUrl && !!this.productService.commit &&
			this.configurationService.getValue<boolean>(RESTART_WHEN_IDLE_SETTING) === true;
	}

	private getRestorableWindow(): ICodeWindow | undefined {
		const windows = this.windowsMainService.getWindows();
		if (windows.length !== 1 || this.auxiliaryWindowsMainService.getWindows().length > 0 || this.dialogMainService.hasOpenDialogs()) {
			return undefined;
		}
		const window = windows[0];
		if (!window.isReady || window.isExtensionDevelopmentHost || window.isExtensionTestHost || window.profile?.isTransient ||
			window.isFullScreen || !window.win?.isVisible() || window.win.isMinimized() || (window.config && hasSessionArguments(window.config)) ||
			(window.config?.userEnv && isLaunchedFromCli(window.config.userEnv))) {
			return undefined;
		}
		return window;
	}

	private isSafe(): boolean {
		return this.enabled() && this.host.getIdleState() === 'locked' && this.host.isOnBatteryPower() === false &&
			!isUnderThermalPressure(this.host.getThermalState()) && this.options.isProductIdle() === true;
	}

	private async evaluate(): Promise<void> {
		const pending = this.pending;
		const candidate = this.updateService.state;
		if (!pending || candidate.type !== StateType.Ready || !candidate.update.version || candidate.update.version === 'unknown' || !this.isSafe()) {
			return;
		}
		const attempt = `${this.productService.commit}:${candidate.update.version}`;
		if (this.stateService.getItem(ATTEMPT_KEY) === attempt || isLaunchedFromCli(this.options.env ?? process.env) ||
			hasArgumentsLostOnRelaunch(this.environmentMainService.args, this.options.argv ?? process.argv, this.os)) {
			return;
		}
		const window = this.getRestorableWindow();
		if (!window) {
			return;
		}
		const readiness = await raceTimeout(this.options.getWindowReadiness(window), WINDOW_READINESS_TIMEOUT);
		if (pending !== this.pending || readiness?.enabled !== true || !Array.isArray(readiness.blockers) || readiness.blockers.length !== 0 ||
			this.updateService.state !== candidate || this.getRestorableWindow() !== window || !this.isSafe()) {
			return;
		}

		// Do not retry a failed or vetoed update on every lock. Manual installation remains available.
		this.stateService.setItem(ATTEMPT_KEY, attempt);
		await this.updateService.quitAndInstall({ unattended: true, token: pending.token });
	}
}
