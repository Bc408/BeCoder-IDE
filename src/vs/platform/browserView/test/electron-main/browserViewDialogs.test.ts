/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ChannelClient, ChannelServer, ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IBrowserViewDialogResponse } from '../../common/browserView.js';
import { BrowserViewDialogs } from '../../electron-main/browserViewDialogs.js';

suite('BrowserViewDialogs', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const dialog = { type: 'login' as const, origin: 'https://example.com' };

	function createPresenter(queue: BrowserViewDialogs) {
		// Synchronous transport: ChannelClient sends EventListen before installing its first listener.
		const requests = store.add(new Emitter<VSBuffer>());
		const responses = store.add(new Emitter<VSBuffer>());
		const client = store.add(new ChannelClient({ send: data => requests.fire(data), onMessage: responses.event }));
		const server = store.add(new ChannelServer({ send: data => responses.fire(data), onMessage: requests.event }, undefined));
		const service = new class {
			onDynamicDidChangeDialog(_id: string) { return queue.onDidChangeDialogForPresentation; }
		}();
		server.registerChannel('dialogs', ProxyChannel.fromService(service, store.add(new DisposableStore())));
		return ProxyChannel.toService<typeof service>(client.getChannel('dialogs'));
	}

	test('a visible subscriber receives the live queue, and hiding revokes only its answer', async () => {
		const queue = store.add(new BrowserViewDialogs());
		const presenter = createPresenter(queue);
		const answers: boolean[] = [];
		const ids: (string | undefined)[] = [];
		queue.request(dialog, response => answers.push(response.accept));
		const attach = () => store.add(presenter.onDynamicDidChangeDialog('tab')(request => ids.push(request?.requestId)));
		const first = attach();
		await Promise.resolve();
		assert.ok(ids[0]);
		first.dispose();
		assert.strictEqual(queue.respondToPresentation(ids[0], { accept: false }), false);
		attach();
		await Promise.resolve();
		assert.ok(ids[1]);
		assert.notStrictEqual(ids[0], ids[1]);
		assert.strictEqual(queue.respondToPresentation(ids[0], { accept: false }), false);
		assert.strictEqual(queue.respondToPresentation(ids[1], { accept: false }), true);
		assert.deepStrictEqual({ answers, count: ids.length, last: ids.at(-1) }, { answers: [false], count: 3, last: undefined });
	});

	test('subscription uses current state after cancellation, without duplicate or late initial events', async () => {
		const queue = store.add(new BrowserViewDialogs());
		const presenter = createPresenter(queue);
		const seen: (string | undefined)[] = [];
		const attach = () => store.add(presenter.onDynamicDidChangeDialog('tab')(request => seen.push(request?.type)));
		queue.request(dialog, () => { });
		queue.settleAll();
		attach().dispose();
		const active = attach();
		await Promise.resolve();
		active.dispose();
		attach();
		queue.request({ type: 'alert', origin: dialog.origin }, () => { });
		await Promise.resolve();
		assert.deepStrictEqual(seen, [undefined, 'alert']);
	});

	test('a hidden presenter cannot answer after reentrant cleanup removes its subscription', async () => {
		const queue = store.add(new BrowserViewDialogs());
		const answers: boolean[] = [];
		let id: string | undefined;
		let attached = true;
		queue.request(dialog, response => answers.push(response.accept));
		const subscription = store.add(queue.onDidChangeDialogForPresentation(request => { id = request?.requestId; }));
		await Promise.resolve();
		queue.request({ type: 'confirm', origin: dialog.origin }, () => subscription.dispose(), () => attached);
		attached = false;
		const accepted = queue.respondToPresentation(id!, { accept: true, username: 'fixture', password: 'fixture' });
		assert.deepStrictEqual({ accepted, answers, pending: queue.pendingDialog?.type }, { accepted: false, answers: [], pending: 'login' });
	});

	test('nested cleanup rejects requests until the outer cancellation finishes', () => {
		const queue = store.add(new BrowserViewDialogs());
		const answers: boolean[] = [];
		queue.request(dialog, () => {
			queue.settleAll();
			queue.request(dialog, response => answers.push(response.accept));
		});
		queue.settleAll();
		assert.deepStrictEqual({ answers, pending: queue.pendingDialog }, { answers: [false], pending: undefined });
	});

	test('cancelling one frame can invalidate its successor before presentation', () => {
		const queue = store.add(new BrowserViewDialogs());
		const changes: (string | undefined)[] = [];
		const answers: boolean[] = [];
		let first = true;
		let second = true;
		store.add(queue.onDidChangeDialog(request => changes.push(request?.type)));
		queue.request({ type: 'prompt', origin: dialog.origin }, () => { second = false; }, () => first);
		queue.request(dialog, response => answers.push(response.accept), () => second);
		first = false;
		queue.cancelInvalid();
		assert.deepStrictEqual({ changes, answers, pending: queue.pendingDialog }, { changes: ['prompt', undefined], answers: [false], pending: undefined });
	});

	test('a closing listener can invalidate the origin before the website receives an answer', () => {
		const queue = store.add(new BrowserViewDialogs());
		const answers: IBrowserViewDialogResponse[] = [];
		let valid = true;
		queue.request(dialog, response => answers.push(response), () => valid);
		store.add(queue.onDidCloseDialog(() => { valid = false; }));
		queue.respond(queue.pendingDialog!.requestId, { accept: true, username: 'fixture', password: 'fixture' });
		assert.deepStrictEqual(answers, [{ accept: false }]);
	});

	test('concurrent challenges wait in FIFO order and stale answers do not settle twice', () => {
		const queue = store.add(new BrowserViewDialogs());
		const responses: IBrowserViewDialogResponse[] = [];
		const changes: (string | undefined)[] = [];
		store.add(queue.onDidChangeDialog(request => changes.push(request?.origin)));
		queue.request(dialog, response => responses.push(response));
		const first = queue.pendingDialog!.requestId;
		queue.request({ ...dialog, origin: 'https://second.example.com' }, response => responses.push(response));
		const beforeAnswer = [...changes];
		queue.respond(first, { accept: true, username: 'user', password: 'password' });
		const stale = queue.respond(first, { accept: false });
		queue.respond(queue.pendingDialog!.requestId, { accept: false });
		assert.deepStrictEqual({ beforeAnswer, changes, responses, stale, pending: queue.pendingDialog }, {
			beforeAnswer: ['https://example.com'],
			changes: ['https://example.com', 'https://second.example.com', undefined],
			responses: [{ accept: true, username: 'user', password: 'password' }, { accept: false }],
			stale: false, pending: undefined,
		});
	});

	test('navigation cleanup cancels all challenges and rejects reentrant challenges', () => {
		const queue = store.add(new BrowserViewDialogs());
		const responses: boolean[] = [];
		queue.request(dialog, response => {
			responses.push(response.accept);
			queue.request(dialog, response => responses.push(response.accept));
		});
		queue.request(dialog, response => responses.push(response.accept));
		queue.settleAll();
		queue.request(dialog, () => { });
		assert.deepStrictEqual({ responses, pending: queue.pendingDialog?.origin }, { responses: [false, false, false], pending: 'https://example.com' });
	});

	test('disposal cancels pending and subsequent challenges', () => {
		const queue = store.add(new BrowserViewDialogs());
		const responses: boolean[] = [];
		queue.request(dialog, response => responses.push(response.accept));
		queue.dispose();
		queue.request(dialog, response => responses.push(response.accept));
		assert.deepStrictEqual({ responses, pending: queue.pendingDialog }, { responses: [false, false], pending: undefined });
	});

	test('invalid credentials leave the challenge pending', () => {
		const queue = store.add(new BrowserViewDialogs());
		queue.request(dialog, () => { });
		const pending = queue.pendingDialog!;
		assert.throws(() => queue.respond(pending.requestId, { accept: true }), /Invalid browser authentication response/);
		assert.strictEqual(queue.pendingDialog, pending);
	});

	test('JavaScript dialogs share the FIFO with sign-in and preserve prompt text', () => {
		const queue = store.add(new BrowserViewDialogs());
		const responses: IBrowserViewDialogResponse[] = [];
		const types: (string | undefined)[] = [];
		store.add(queue.onDidChangeDialog(request => types.push(request?.type)));
		for (const type of ['alert', 'confirm', 'prompt', 'login'] as const) {
			queue.request({ type, origin: 'https://example.com', message: type, defaultPrompt: 'initial' }, response => responses.push(response));
		}
		queue.respond(queue.pendingDialog!.requestId, { accept: true });
		queue.respond(queue.pendingDialog!.requestId, { accept: false });
		queue.respond(queue.pendingDialog!.requestId, { accept: true, promptText: 'answer' });
		queue.respond(queue.pendingDialog!.requestId, { accept: false });
		assert.deepStrictEqual({ types, responses }, {
			types: ['alert', 'confirm', 'prompt', 'login', undefined],
			responses: [{ accept: true }, { accept: false }, { accept: true, promptText: 'answer' }, { accept: false }],
		});
	});

	for (const loginFirst of [true, false]) {
		test(`JavaScript dialog cancellation preserves ${loginFirst ? 'active' : 'queued'} sign-in`, () => {
			const queue = store.add(new BrowserViewDialogs());
			const responses: string[] = [];
			const changes: (string | undefined)[] = [];
			store.add(queue.onDidChangeDialog(request => changes.push(request?.type)));
			const types = loginFirst ? ['login', 'alert', 'prompt'] as const : ['alert', 'login', 'prompt'] as const;
			for (const type of types) {
				queue.request({ type, origin: 'https://example.com' }, () => responses.push(type));
			}
			queue.settleJavaScriptDialogs();
			assert.deepStrictEqual({ responses, changes, pending: queue.pendingDialog?.type }, {
				responses: ['alert', 'prompt'], changes: loginFirst ? ['login'] : ['alert', 'login'], pending: 'login',
			});
		});
	}

	test('detached frames are cancelled without presenting their queued prompts', () => {
		const queue = store.add(new BrowserViewDialogs());
		let attached = true;
		const responses: boolean[] = [];
		const types: (string | undefined)[] = [];
		store.add(queue.onDidChangeDialog(request => types.push(request?.type)));
		for (let i = 0; i < 2; i++) {
			queue.request({ type: 'prompt', origin: 'https://frame.example', message: 'Frame prompt' }, response => responses.push(response.accept), () => attached);
		}
		queue.request(dialog, () => { });
		attached = false;
		queue.cancelInvalid();
		assert.deepStrictEqual({ responses, types, pending: queue.pendingDialog?.type }, {
			responses: [false, false], types: ['prompt', 'login'], pending: 'login',
		});
	});
});
