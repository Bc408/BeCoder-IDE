/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IWindowsMainService } from '../../../windows/electron-main/windows.js';
import { IAuxiliaryWindowsMainService } from '../../../auxiliaryWindow/electron-main/auxiliaryWindows.js';
import { IDialogMainService } from '../../../dialogs/electron-main/dialogMainService.js';
import { IEnvironmentMainService } from '../../../environment/electron-main/environmentMainService.js';
import { IProductService } from '../../../product/common/productService.js';
import { ILogService } from '../../../log/common/log.js';
import { IStateService } from '../../../state/node/state.js';
import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { OperatingSystem } from '../../../../base/common/platform.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { ICodeWindow } from '../../../window/electron-main/window.js';
import { IUpdateService, State } from '../../common/update.js';
import { IUnattendedRestartHost, UnattendedRestartScheduler, UNATTENDED_RESTART_LOCKED_DURATION as minute } from '../../electron-main/unattendedRestartScheduler.js';

suite('UnattendedRestartScheduler', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function fixture(os = OperatingSystem.Macintosh) {
		const lock = store.add(new Emitter<void>());
		const unlock = store.add(new Emitter<void>());
		const changed = store.add(new Emitter<State>());
		const window = upcastPartial<ICodeWindow>({ isReady: true, win: upcastPartial<Electron.BrowserWindow>({ isVisible: () => true, isMinimized: () => false }) });
		const state = {
			os, feed: true, dialogs: false, busy: false, battery: false, focused: true,
			locked: true, windows: [window], count: 0, ready: State.Ready({ version: 'build-2', productVersion: '2.4.1' }, false, false),
			read: async () => ({ enabled: true, blockers: [] as string[] }),
		};
		const host: IUnattendedRestartHost = {
			onDidLockScreen: lock.event, onDidUnlockScreen: unlock.event, onDidSuspend: Event.None, onDidResume: Event.None,
			onDidSwitchToBattery: Event.None, onDidChangeThermalState: Event.None,
			isWindowFocused: () => state.focused, getIdleState: () => state.locked ? 'locked' : 'unknown',
			isOnBatteryPower: () => state.battery, getThermalState: () => 'nominal'
		};
		const configuration = new TestConfigurationService();
		configuration.setUserConfiguration('update.restartWhenIdle', true);
		const attempts = new Map<string, unknown>();
		store.add(new UnattendedRestartScheduler(
			{ os, host, argv: [], env: {}, getWindowReadiness: () => state.read(), isProductIdle: () => !state.busy },
			upcastPartial<IUpdateService>({ get state() { return state.ready; }, onStateChange: changed.event, quitAndInstall: async () => { state.count++; } }),
			upcastPartial<IWindowsMainService>({ getWindows: () => state.windows }), upcastPartial<IAuxiliaryWindowsMainService>({ getWindows: () => [] }),
			upcastPartial<IDialogMainService>({ hasOpenDialogs: () => state.dialogs }), configuration,
			upcastPartial<IEnvironmentMainService>({ args: { _: [] } }), upcastPartial<IProductService>({ commit: 'build-1', get updateUrl() { return state.feed ? 'https://update.invalid' : undefined; } }),
			upcastPartial<ILogService>({ error: () => { } }), upcastPartial<IStateService>({ getItem: <T>(key: string) => attempts.get(key) as T | undefined, setItem: (key, value) => { attempts.set(key, value); } })
		));
		return { state, lock, unlock, changed, configuration };
	}

	test('requires a full minute of uninterrupted lock; a late reply from a previous lock cannot restart', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { state, lock, unlock } = fixture();
		const answer = new DeferredPromise<void>();
		state.read = async () => { await answer.p; return { enabled: true, blockers: [] }; };
		lock.fire();
		await timeout(minute + 1);
		unlock.fire();
		lock.fire();
		await answer.complete();
		await timeout(minute - 1);
		assert.strictEqual(state.count, 0);
		await timeout(2);
		assert.strictEqual(state.count, 1);
	}));

	test('unsupported platforms, unknown lock, battery, background, missing source or disabled setting stay idle', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const cases = [fixture(OperatingSystem.Windows), fixture(OperatingSystem.Linux), ...Array.from({ length: 9 }, () => fixture())];
		cases[2].state.locked = false;
		cases[3].state.battery = true;
		cases[4].state.focused = false;
		cases[5].state.feed = false;
		cases[6].configuration.setUserConfiguration('update.restartWhenIdle', false);
		cases[7].state.busy = true;
		cases[8].state.dialogs = true;
		cases[9].state.windows = [];
		cases[10].state.read = async () => ({ enabled: true, blockers: ['terminal.pendingInput'] });
		for (const entry of cases) { entry.lock.fire(); }
		await timeout(minute + 1);
		assert.deepStrictEqual(cases.map(entry => entry.state.count), cases.map(() => 0));
	}));

	test('a vetoed update is not retried; replacing it cancels a pending check', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { state, lock, unlock, changed } = fixture();
		lock.fire();
		await timeout(minute + 1);
		changed.fire(state.ready);
		unlock.fire();
		lock.fire();
		await timeout(minute + 1);
		assert.strictEqual(state.count, 1);
		unlock.fire();
		lock.fire();
		state.ready = State.Ready({ version: 'build-3', productVersion: '2.4.2' }, false, false);
		changed.fire(state.ready);
		await timeout(minute + 1);
		assert.strictEqual(state.count, 1);
		lock.fire();
		await timeout(minute + 1);
		assert.strictEqual(state.count, 2);
	}));

	test('never acts on an invalid, missing, rejected or expired window response', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const cases = [fixture(), fixture(), fixture(), fixture(), fixture()];
		cases[0].state.read = async () => { throw new Error('window gone'); };
		cases[1].state.read = async () => ({ enabled: false, blockers: [] });
		cases[2].state.read = async () => { await timeout(11000); return { enabled: true, blockers: [] }; };
		cases[3].state.read = async () => { cases[3].state.windows = []; return { enabled: true, blockers: [] }; };
		cases[4].state.read = async () => { cases[4].state.busy = true; return { enabled: true, blockers: [] }; };
		for (const entry of cases) { entry.lock.fire(); }
		await timeout(minute + 12000);
		assert.deepStrictEqual(cases.map(entry => entry.state.count), cases.map(() => 0));
	}));
});
