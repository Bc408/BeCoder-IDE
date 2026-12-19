/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spy } from 'sinon';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IBrowserViewDialog, IBrowserViewDialogResponse } from '../../../../../platform/browserView/common/browserView.js';
import { IDialogService, IInput, IInputResult } from '../../../../../platform/dialogs/common/dialogs.js';
import { TestDialogService } from '../../../../../platform/dialogs/test/common/testDialogService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IBrowserViewModel } from '../../common/browserView.js';
import { BrowserDialogs } from '../../electron-browser/browserDialogs.js';

suite('F3b 统一网站弹窗和 HTTPS Basic', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function present(request: IBrowserViewDialog, result: Promise<IInputResult>) {
		const inputs: IInput[] = [];
		const delegate = new TestDialogService();
		const prompts = spy(delegate, 'prompt');
		const answers: IBrowserViewDialogResponse[] = [];
		const change = store.add(new Emitter<IBrowserViewDialog | undefined>());
		const model = upcastPartial<IBrowserViewModel>({
			onDidChangeDialog: change.event,
			respondToDialog: async (_, response) => { answers.push(response); },
		});
		const dialogs = store.add(new BrowserDialogs(upcastPartial<IDialogService>({
			input: options => { inputs.push(options); return result; },
			prompt: delegate.prompt.bind(delegate),
		}), new NullLogService()));
		dialogs.setModel(model);
		dialogs.setVisible(true);
		change.fire(request);
		return { inputs, prompts, answers, revoke: () => change.fire(undefined) };
	}

	test('HTTP explains the rejection without presenting any credential inputs', async () => {
		const { inputs, prompts, answers } = present({ requestId: 'http', type: 'login', origin: 'http://example.test:8080' }, Promise.resolve({ confirmed: true, values: ['x', 'y'] }));
		await timeout(0);
		assert.deepStrictEqual(inputs, []);
		assert.ok(prompts.firstCall.args[0].message.includes('http://example.test:8080'));
		assert.deepStrictEqual(answers, [{ accept: false }]);
	});

	test('only canonical HTTPS origins present a masked credential prompt; cancel carries no values', async () => {
		const result = Promise.resolve({ confirmed: false, values: ['x', 'y'] });
		const valid = present({ requestId: 'secure', type: 'login', origin: 'https://example.test:9443' }, result);
		const invalid = present({ requestId: 'bad', type: 'login', origin: 'https://foo@example.test/page' }, result);
		await timeout(0);
		assert.ok(valid.inputs[0].message.includes('https://example.test:9443'));
		assert.strictEqual(valid.inputs[0].inputs[1].type, 'password');
		assert.deepStrictEqual(valid.answers, [{ accept: false }]);
		assert.deepStrictEqual(invalid.inputs, []);
		assert.deepStrictEqual(invalid.answers, [{ accept: false }]);
	});

	test('embedded prompts preserve Chinese and distinguish empty confirmation from cancellation', async () => {
		const request: IBrowserViewDialog = { requestId: 'text', type: 'prompt', origin: '', message: '请输入', defaultPrompt: '默认值' };
		const confirmed = present(request, Promise.resolve({ confirmed: true, values: [''] }));
		const cancelled = present(request, Promise.resolve({ confirmed: false, values: ['obsolete'] }));
		await timeout(0);
		assert.strictEqual(confirmed.inputs[0].detail, '请输入');
		assert.strictEqual(confirmed.inputs[0].inputs[0].value, '默认值');
		assert.deepStrictEqual(confirmed.answers, [{ accept: true, promptText: '' }]);
		assert.deepStrictEqual(cancelled.answers, [{ accept: false }]);
	});

	test('revocation closes a pending dialog and never forwards the old response', async () => {
		const late = new DeferredPromise<IInputResult>();
		const shown = present({ requestId: 'nav', type: 'prompt', origin: 'https://example.test' }, late.p);
		shown.revoke();
		assert.ok(shown.inputs[0].token?.isCancellationRequested);
		await late.complete({ confirmed: true, values: ['old'] });
		await Promise.resolve();
		assert.deepStrictEqual(shown.answers, []);
	});
});
