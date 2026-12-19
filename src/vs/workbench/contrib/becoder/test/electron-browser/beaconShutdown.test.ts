/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IMainProcessService } from '../../../../../platform/ipc/common/mainProcessService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { BeforeShutdownEvent, ILifecycleService, ShutdownReason } from '../../../../services/lifecycle/common/lifecycle.js';
import { UnattendedRestartService } from '../../../../services/lifecycle/common/unattendedRestart.js';
import { BeaconContextContribution } from '../../electron-browser/beaconContext.contribution.js';

suite('Beacon window shutdown', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	test('failed saves veto closing and keep the same window available for retry', async () => {
		let before!: (event: BeforeShutdownEvent) => void;
		let failure: Error | undefined = new Error('disk full');
		const calls: string[] = [], notices: string[] = [], errors: unknown[] = [];
		const command = '_becoder.beacon.flush';
		disposables.add(new BeaconContextContribution(
			{ getChannel: () => ({ listen: () => Event.None }) } as unknown as IMainProcessService,
			{ executeCommand: async (id: string) => { calls.push(id); if (failure) { throw failure; } } } as unknown as ICommandService,
			{ onWillStop: Event.None, onDidChangeExtensionsStatus: Event.None } as unknown as IExtensionService,
			{ onBeforeShutdown: (listener: typeof before) => { before = listener; return { dispose() { } }; } } as unknown as ILifecycleService,
			{ error: (_message: string, error: unknown) => errors.push(error) } as unknown as ILogService,
			new UnattendedRestartService(disposables.add(new NullLogService())),
			{ error: (message: string) => notices.push(message) } as unknown as INotificationService
		));
		const attempt = () => {
			let veto: boolean | Promise<boolean> | undefined;
			before({ reason: ShutdownReason.CLOSE, veto: (value, id) => { assert.strictEqual(id, 'beacon.drafts'); veto = value; } });
			return veto;
		};
		assert.strictEqual(attempt(), undefined, 'an inactive extension is not asked to flush');
		disposables.add(CommandsRegistry.registerCommand(command, () => undefined));
		assert.strictEqual(await attempt(), true);
		assert.deepStrictEqual(errors, [failure]);
		assert.strictEqual(notices.length, 1);
		failure = undefined;
		assert.strictEqual(await attempt(), false);
		assert.deepStrictEqual(calls, [command, command]);
		assert.strictEqual(notices.length, 1);
	});
});
