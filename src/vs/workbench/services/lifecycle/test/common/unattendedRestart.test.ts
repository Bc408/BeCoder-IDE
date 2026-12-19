/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/virtualScheduling/index.js';
import { IUnattendedRestartReadiness } from '../../../../../platform/lifecycle/common/unattendedRestart.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { UnattendedRestartService } from '../../common/unattendedRestart.js';

suite('UnattendedRestartService', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('aggregates blockers, treats failures as blockers and forgets disposed participants', async () => {
		const service = new UnattendedRestartService(store.add(new NullLogService()));
		const results: IUnattendedRestartReadiness[] = [await service.canRestartUnattended()];

		store.add(service.registerParticipant({ check: () => undefined }));
		store.add(service.registerParticipant({ check: () => 'terminal.runningProcess' }));
		store.add(service.registerParticipant({ check: async () => 'workbench.dialogOpen' }));
		store.add(service.registerParticipant({ check: () => 'terminal.runningProcess' }));
		const failing = service.registerParticipant({ check: () => { throw new Error('participant failure'); } });
		results.push(await service.canRestartUnattended());

		failing.dispose();
		results.push(await service.canRestartUnattended());

		assert.deepStrictEqual(results, [
			{ blockers: [] },
			{ blockers: ['participant.error', 'terminal.runningProcess', 'workbench.dialogOpen'] },
			{ blockers: ['terminal.runningProcess', 'workbench.dialogOpen'] },
		]);
	});

	test('blocks on participants that do not answer in time and cancels them', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const service = new UnattendedRestartService(store.add(new NullLogService()));
		let participantToken: CancellationToken | undefined;
		store.add(service.registerParticipant({
			check: token => {
				participantToken = token;
				return new Promise<string | undefined>(() => { /* never answers */ });
			}
		}));

		const readiness = await service.canRestartUnattended();

		assert.deepStrictEqual({ readiness, cancelled: participantToken?.isCancellationRequested }, {
			readiness: { blockers: ['participant.timeout'] },
			cancelled: true,
		});
	}));

	test('cancellation never counts as a successful readiness check', async () => {
		const service = new UnattendedRestartService(store.add(new NullLogService()));
		const cts = store.add(new CancellationTokenSource());
		let calls = 0;
		store.add(service.registerParticipant({
			check: () => {
				calls++;
				return undefined;
			}
		}));

		const pending = service.canRestartUnattended(cts.token);
		cts.cancel();
		assert.deepStrictEqual(await pending, { blockers: ['participant.cancelled'] });
		assert.deepStrictEqual(await service.canRestartUnattended(cts.token), { blockers: ['participant.cancelled'] });
		assert.strictEqual(calls, 1);
	});

	test('rejecting checks block and duplicate details are preserved in registration order', async () => {
		const service = new UnattendedRestartService(store.add(new NullLogService()));
		store.add(service.registerParticipant({ check: async () => { throw new Error('rejected'); } }));
		store.add(service.registerParticipant({ check: async () => ({ id: 'workbench.editorNotRestorable', detail: 'first' }) }));
		store.add(service.registerParticipant({ check: () => ({ id: 'workbench.editorNotRestorable', detail: 'second' }) }));

		assert.deepStrictEqual(await service.canRestartUnattended(), {
			blockers: ['participant.error', 'workbench.editorNotRestorable'],
			details: { 'workbench.editorNotRestorable': 'first; second' },
		});
	});

	test('logs and passes on what exactly blocks', async () => {
		class RecordingLogService extends NullLogService {
			readonly messages: string[] = [];
			override info(message: string): void {
				this.messages.push(message);
			}
		}
		const logService = store.add(new RecordingLogService());
		const service = new UnattendedRestartService(logService);
		store.add(service.registerParticipant({ check: () => 'terminal.runningProcess' }));
		store.add(service.registerParticipant({ check: () => ({ id: 'workbench.editorNotRestorable', detail: 'Release Notes: 1.145.0 [workbench.editors.webviewInput, releaseNotes]' }) }));

		const readiness = await service.canRestartUnattended();
		await service.canRestartUnattended();

		assert.deepStrictEqual({ readiness, log: logService.messages }, {
			readiness: {
				blockers: ['terminal.runningProcess', 'workbench.editorNotRestorable'],
				details: { 'workbench.editorNotRestorable': 'Release Notes: 1.145.0 [workbench.editors.webviewInput, releaseNotes]' },
			},
			log: ['[unattended restart] blocked by: terminal.runningProcess, workbench.editorNotRestorable (Release Notes: 1.145.0 [workbench.editors.webviewInput, releaseNotes])'],
		});
	});
});
