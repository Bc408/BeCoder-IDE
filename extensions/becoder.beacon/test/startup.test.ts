/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { test, type TestContext } from 'node:test';
import * as assert from 'node:assert/strict';
import * as path from 'path';
import { pathToFileURL } from 'node:url';
import type * as vscode from 'vscode';
import { activate, deactivate } from '../src/extension';
import * as mock from './vscodeMock';

const contextId = '_becoder.beacon.context';
const execute = mock.commands.executeCommand;
function setup() {
	const context = mock.reset(path.resolve('.'));
	Object.assign(mock.beaconContext, { root: path.resolve('.'), usable: true, mode: 'spot', workspaceState: 'ready' });
	const native = mock.commandHandlers.get(contextId)!;
	return { context, native, start: () => activate(context as unknown as vscode.ExtensionContext), stop: async () => {
		try { await deactivate(); } finally { for (const disposable of context.subscriptions) { disposable.dispose(); } }
	} };
}
function open() {
	const view = mock.makeView();
	mock.viewProviders.get('becoder.beacon.chat')!.resolveWebviewView(view);
	view.receive({ type: 'ready' });
	return view;
}
function gate() {
	let resolve!: () => void;
	const promise = new Promise<void>(done => { resolve = done; });
	return { promise, resolve };
}

test('activation without chat never binds history, including settings and translation cancellation', async t => {
	const { context, start, stop } = setup();
	const read = context.secrets.get, held = gate(), reading = gate();
	const reads = new Set<string>();
	let duplicate = false;
	context.secrets.get = async key => { duplicate ||= reads.has(key); reads.add(key); reading.resolve(); await held.promise; return read(key); };
	const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
	const activation = start();
	try {
		assert.ok(mock.viewProviders.has('becoder.beacon.chat'));
		await activation;
		assert.equal(reads.size, 0);
		const requestId = '00000000-0000-4000-8000-000000000001';
		const translation = execute('_becoder.beacon.translateProblem', { source: {}, targetLanguage: 'zh-CN' }, requestId);
		const cancelled = assert.rejects(translation, { name: 'AbortError' });
		await reading.promise;
		const settings = execute('becoder.beacon.settings');
		await execute('_becoder.beacon.cancelProblemTranslation', requestId);
		assert.ok(await Promise.race([cancelled.then(() => true), new Promise<boolean>(resolve => setImmediate(() => resolve(false)))]), 'Cancellation does not wait for blocked secret storage');
		held.resolve(); await cancelled; await settings;
		const panel = mock.panels[0]; panel.receive({ type: 'ready' });
		assert.ok(panel.messages.some(message => message.type === 'settingsSnapshot'));
		assert.equal(duplicate, false); assert.equal(fetch.mock.callCount(), 0);
		Object.assign(mock.beaconContext, { mode: 'blackout', workspaceState: 'blackout' });
		await execute('_becoder.beacon.contextChanged'); await execute('_becoder.beacon.flush');
		await execute('_becoder.beacon.shutdown');
		assert.deepEqual(mock.commandCalls.filter(call => call.id === contextId && call.args[0] !== 'context'), []);
		assert.deepEqual([...mock.loadedChatModules], []);
	} finally { held.resolve(); await activation; await stop(); }
});

test('shows shell before first real snapshot and rejects early changes without replay', async t => {
	const { native, start, stop } = setup();
	const held = gate(), reading = gate();
	const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
	await start();
	mock.commandHandlers.set(contextId, async (operation, input) => {
		if (operation === 'history') { reading.resolve(); await held.promise; }
		return native(operation, input);
	});
	try {
		const view = open();
		assert.ok(view.webview.html);
		assert.equal(view.messages.some(message => message.type === 'snapshot'), false);
		await reading.promise;
		for (const type of ['send', 'draft', 'edit', 'pasteImages', 'newChat']) { view.receive({ type, id: 1, text: 'must not replay', viewKey: '' }); }
		held.resolve(); await view.untilMessage('snapshot');
		assert.ok(mock.loadedChatModules.has('history.ts'));
		assert.equal(mock.beaconConversations.size, 0);
		assert.equal(fetch.mock.callCount(), 0);
	} finally { held.resolve(); await stop(); }
});

test('flush veto leaves chat usable and retries the unchanged draft', async () => {
	const { native, start, stop } = setup();
	const saveError = new Error('save failed');
	await start();
	try {
		const view = open(); const { viewKey } = await view.untilMessage('snapshot');
		mock.commandHandlers.set(contextId, (operation, input) => { if (operation === 'save') { throw saveError; } return native(operation, input); });
		view.receive({ type: 'draft', text: 'first', viewKey });
		await assert.rejects(execute('_becoder.beacon.flush'), error => error === saveError);
		mock.commandHandlers.set(contextId, native);
		await execute('_becoder.beacon.flush');
		const stored = () => [...mock.beaconConversations.values()][0].data.draft?.text;
		assert.equal(stored(), 'first');
		view.receive({ type: 'draft', text: 'changed', viewKey }); await execute('_becoder.beacon.flush');
		assert.equal(stored(), 'changed');
	} finally { mock.commandHandlers.set(contextId, native); await stop(); }
});

test('shares restore with a first selection and never replays a blocked send', async t => {
	const { native, start, stop } = setup();
	const reading = gate(), held = gate();
	const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
	let resumes = 0;
	mock.commandHandlers.set(contextId, async (operation, input) => {
		if (operation === 'resume') { resumes++; reading.resolve(); await held.promise; }
		return native(operation, input);
	});
	mock.window.activeTextEditor = { document: { uri: mock.Uri.file('selected.cpp'), isClosed: false, getText: () => 'selected source' }, selection: { isEmpty: false } };
	await start();
	try {
		const view = open(); await reading.promise;
		const selection = execute('becoder.beacon.askSelection');
		mock.beaconContext.runtimeBusy = true;
		view.receive({ type: 'send', text: 'before ready' }); held.resolve();
		const { viewKey } = await view.untilMessage('snapshot'); await selection;
		assert.equal(resumes, 1);
		const latest = () => view.messages.filter(message => message.type === 'snapshot').at(-1)!;
		assert.equal((latest().attachments as unknown[]).length, 1);
		view.receive({ type: 'draft', text: 'keep me', viewKey });
		await view.untilMessage('snapshot', message => message.draftText === 'keep me');
		for (const owner of ['Runner', 'CPH', 'Notebook']) {
			mock.beaconContext.runtimeBusy = true; await execute('_becoder.beacon.contextChanged');
			view.receive({ type: 'send', text: 'keep me', viewKey });
			mock.beaconContext.runtimeBusy = false; await execute('_becoder.beacon.contextChanged');
			assert.equal(latest().draftText, 'keep me', owner);
			assert.equal((latest().attachments as unknown[]).length, 1, owner);
		}
		await execute('_becoder.beacon.flush');
		assert.equal(fetch.mock.callCount(), 0);
		assert.equal(([...mock.beaconConversations.values()][0].data.draft?.attachments[0] as { contents: string }).contents, 'selected source');
	} finally { held.resolve(); await stop(); }
});

test('a failed restore does not write an empty history and can be retried explicitly', async () => {
	const { native, start, stop } = setup();
	mock.commandHandlers.set(contextId, (operation, input) => {
		if (operation === 'history') { throw new Error('beacon-unreadable-history'); }
		return native(operation, input);
	});
	await start();
	try {
		const view = open(); await view.untilMessage('chatLoad', message => message.state === 'failed');
		view.receive({ type: 'draft', text: 'lost', viewKey: '' });
		await execute('_becoder.beacon.flush');
		assert.ok(!view.messages.some(message => message.type === 'snapshot'));
		assert.ok(!mock.commandCalls.some(call => ['save', 'open', 'view'].includes(String(call.args[0]))));
		mock.commandHandlers.set(contextId, native);
		view.receive({ type: 'retryChat' }); await view.untilMessage('snapshot');
		assert.equal(mock.beaconConversations.size, 0);
	} finally { await stop(); }
});

for (const invalidation of ['root', 'editor', 'disposed view', 'closed document'] as const) {
	test('a delayed selection cannot cross a changed ' + invalidation, async () => {
		const { native, start, stop } = setup();
		const held = gate(), reading = gate();
		let valid = true;
		mock.commandHandlers.set(contextId, async (operation, input) => {
			if (operation === 'resume') { reading.resolve(); await held.promise; }
			return native(operation, input);
		});
		mock.window.activeTextEditor = { document: { uri: mock.Uri.file('selected.cpp'), get isClosed() { return invalidation === 'closed document' && !valid; }, getText: () => 'stale' }, selection: { isEmpty: false } };
		await start();
		try {
			const view = open(); await reading.promise;
			const selection = execute('becoder.beacon.askSelection');
			await new Promise<void>(resolve => setImmediate(resolve));
			if (invalidation === 'root') { await native('select', { root: path.resolve('different') }); }
			if (invalidation === 'editor') { mock.window.activeTextEditor = undefined; }
			if (invalidation === 'disposed view') { view.dispose(); }
			if (invalidation === 'closed document') { valid = false; }
			held.resolve(); await selection;
			assert.equal(mock.beaconConversations.size, 0);
			assert.equal(mock.commandCalls.some(call => call.id === 'becoder.beacon.chat.focus'), false);
			if (invalidation === 'disposed view') { assert.equal(view.messages.some(message => message.type === 'snapshot'), false); }
		} finally { held.resolve(); await stop(); }
	});
}

for (const failure of ['cancelled busy', 'cancelled view', 'view failed', 'cancelled save', 'release failed', 'save and release failed'] as const) {
	test('shutdown releases once despite ' + failure, async () => {
		const { native, start, stop } = setup();
		const cancelled = Object.assign(new Error('Canceled'), { name: 'Canceled' });
		const viewError = new Error('view failed'), saveError = new Error('write failed'), releaseError = new Error('release failed');
		let releases = 0;
		await start();
		try {
			const view = open(); const { viewKey } = await view.untilMessage('snapshot');
			view.receive({ type: 'draft', text: 'keep this', viewKey });
			await view.untilMessage('snapshot', message => message.draftText === 'keep this');
			mock.commandHandlers.set(contextId, (operation, input) => {
				if (operation === 'busy') { throw cancelled; }
				if (operation === 'view' && failure === 'cancelled view') { throw cancelled; }
				if (operation === 'view' && failure === 'view failed') { throw viewError; }
				if (operation === 'save' && failure === 'cancelled save') { throw cancelled; }
				if (operation === 'save' && failure === 'save and release failed') { throw saveError; }
				if (operation === 'release') { releases++; if (failure.endsWith('release failed')) { throw releaseError; } }
				return native(operation, input);
			});
			const command = execute('_becoder.beacon.shutdown'), first = deactivate()!;
			assert.equal(first, deactivate());
			const outcomes = await Promise.allSettled([first, command]);
			for (const outcome of outcomes) {
				if (failure === 'cancelled busy' || failure === 'cancelled view') { assert.equal(outcome.status, 'fulfilled'); }
				else {
					assert.equal(outcome.status, 'rejected');
					assert.equal(outcome.reason, { 'release failed': releaseError, 'save and release failed': saveError, 'cancelled save': cancelled, 'view failed': viewError }[failure]);
				}
			}
			assert.equal(releases, 1);
		} finally { await stop().catch(() => undefined); }
	});
}

test('shutdown during restore retires the generation and reports a real release failure', async () => {
	const { native, start, stop } = setup();
	const held = gate(), reading = gate();
	const failure = new Error('release failed');
	let releases = 0;
	mock.commandHandlers.set(contextId, async (operation, input) => {
		if (operation === 'resume') { reading.resolve(); await held.promise; }
		if (operation === 'release') { releases++; throw failure; }
		return native(operation, input);
	});
	await start();
	try {
		const view = open(); await reading.promise;
		const closing = deactivate()!; held.resolve();
		await assert.rejects(closing, error => error === failure);
		assert.equal(releases, 1);
		assert.ok(!view.messages.some(message => message.type === 'snapshot'));
		assert.ok(!mock.commandCalls.some(call => ['view', 'save'].includes(String(call.args[0]))));
	} finally { held.resolve(); await stop().catch(() => undefined); }
});

test('a PDF quote must still belong to the active page when capture finishes', async () => {
	const { start, stop } = setup();
	const views = auxiliaryHost(), captured = gate(), held = gate();
	let active = true;
	mock.extensions.getExtension = () => ({ activate: async () => ({ captureSelection: async () => {
		captured.resolve(); await held.promise;
		return { uri: mock.Uri.file('test.pdf').toString(), contents: 'stale PDF', isCurrent: () => active };
	} }) });
	await start();
	try {
		const selection = execute('becoder.beacon.quotePdfSelection', { beCoderCaptureId: capture }); await captured.promise;
		active = false; held.resolve(); await selection;
		assert.equal(views.length, 0);
		assert.equal(mock.beaconConversations.size, 0);
	} finally { held.resolve(); await stop(); }
});

test('a first draft that cannot open storage vetoes closing until it can be saved', async () => {
	const { native, start, stop } = setup();
	const failure = new Error('open failed');
	await start();
	try {
		const view = open(); const { viewKey } = await view.untilMessage('snapshot');
		mock.commandHandlers.set(contextId, (operation, input) => { if (operation === 'open') { throw failure; } return native(operation, input); });
		view.receive({ type: 'draft', text: 'still here', viewKey });
		await assert.rejects(execute('_becoder.beacon.flush'), error => error === failure);
		mock.commandHandlers.set(contextId, native);
		await execute('_becoder.beacon.flush');
		assert.equal([...mock.beaconConversations.values()][0].data.draft?.text, 'still here');
	} finally { mock.commandHandlers.set(contextId, native); await stop(); }
});

test('sending during a failed first draft open cannot strand the draft behind a second lease', async t => {
	const { native, start, stop } = setup();
	const entered = gate(), held = gate();
	const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
	const attempts: string[] = [];
	await start();
	try {
		const view = open(); const { viewKey } = await view.untilMessage('snapshot', message => !!message.configured);
		mock.commandHandlers.set(contextId, async (action, input) => {
			if (action === 'open') {
				attempts.push((input as { id: string }).id);
				if (attempts.length === 1) { entered.resolve(); await held.promise; throw new Error('storage unavailable'); }
			}
			return native(action, input);
		});
		view.receive({ type: 'draft', text: 'keep this', viewKey }); await entered.promise;
		view.receive({ type: 'send', text: 'keep this', viewKey });
		await view.untilMessage('snapshot', message => !!message.busy); held.resolve();
		const failed = await view.untilMessage('snapshot', message => !!message.saveFailed && !message.busy);
		assert.equal(failed.draftText, 'keep this');
		assert.equal(attempts.length, 1);
		assert.equal(mock.beaconConversations.size, 0);
		await execute('_becoder.beacon.flush');
		assert.deepStrictEqual(attempts, [attempts[0], attempts[0]]);
		assert.equal([...mock.beaconConversations.values()][0].data.draft?.text, 'keep this');
		assert.equal(view.messages.some(message => message.type === 'sendAccepted'), false);
		assert.equal(fetch.mock.callCount(), 0);
	} finally { held.resolve(); mock.commandHandlers.set(contextId, native); await stop().catch(() => undefined); }
});

test('typing in an open conversation does not reread the view for each edit and flush still confirms ownership', async () => {
	const { start, stop } = setup();
	const key = mock.beaconContext.root + ':detail';
	const stored = { id: 'detail', title: 'Stored', updatedAt: 1, workspace: [], error: '', messages: [{ id: 1, role: 'user', text: 'saved', activities: [], status: 'complete' }] };
	mock.beaconConversations.set(key, { revision: 1, data: stored });
	await start();
	try {
		const view = open(); await view.untilMessage('snapshot');
		view.receive({ type: 'openHistory', conversationId: 'detail' });
		const { viewKey } = await view.untilMessage('snapshot', message => message.screen === 'conversation' && !message.busy);
		const writes = () => mock.commandCalls.filter(call => call.id === contextId && call.args[0] === 'view').length;
		const before = writes();
		for (const text of ['f', 'fo', 'foo']) { view.receive({ type: 'draft', text, viewKey }); }
		await view.untilMessage('snapshot', message => message.draftText === 'foo');
		assert.equal(writes(), before);
		await execute('_becoder.beacon.flush');
		assert.ok(writes() > before);
		assert.equal(mock.beaconConversations.get(key)?.data.draft?.text, 'foo');
	} finally { await stop(); }
});

test('a late message from the outgoing composer cannot bind a draft to an opening history item', async () => {
	const { native, start, stop } = setup();
	const entered = gate(), held = gate();
	const stored = { id: 'detail', title: 'Stored', updatedAt: 1, workspace: [], error: '', messages: [{ id: 1, role: 'user', text: 'saved', activities: [], status: 'complete' }] };
	mock.beaconConversations.set(mock.beaconContext.root + ':detail', { revision: 1, data: structuredClone(stored) });
	await start();
	try {
		const view = open(); const { viewKey } = await view.untilMessage('snapshot');
		mock.commandHandlers.set(contextId, async (action, input) => {
			const result = await native(action, input);
			if (action === 'open' && mock.beaconContext.activeId === 'detail') { entered.resolve(); await held.promise; }
			return result;
		});
		view.receive({ type: 'openHistory', conversationId: 'detail' }); await entered.promise;
		view.receive({ type: 'draft', text: 'stale home input', viewKey });
		await new Promise<void>(resolve => setImmediate(resolve)); held.resolve();
		const opened = await view.untilMessage('snapshot', message => message.screen === 'conversation' && !message.busy);
		await execute('_becoder.beacon.flush');
		assert.equal(opened.saveFailed, false); assert.equal(opened.canSend, true);
		assert.equal(opened.draftText, '');
		assert.deepStrictEqual([...mock.beaconConversations.values()][0].data, stored);
		assert.equal(mock.beaconConversations.size, 1);
	} finally { held.resolve(); mock.commandHandlers.set(contextId, native); await stop().catch(() => undefined); }
});

for (const home of ['empty', 'draft'] as const) {
	test('failed history open restores the ' + home + ' home before the next edit', async () => {
		const { native, start, stop } = setup();
		const detail = { id: 'detail', title: 'Stored', updatedAt: 1, workspace: [], error: '', messages: [{ id: 1, role: 'user', text: 'saved original', activities: [], status: 'complete' }] };
		mock.beaconConversations.set(mock.beaconContext.root + ':detail', { revision: 1, data: structuredClone(detail) });
		await start();
		try {
			const view = open(); const { viewKey } = await view.untilMessage('snapshot');
			if (home === 'draft') {
				view.receive({ type: 'draft', text: 'original draft', viewKey });
				await execute('_becoder.beacon.flush');
			}
			const homeId = mock.beaconContext.activeId;
			let failed = false;
			mock.commandHandlers.set(contextId, (action, input) => {
				if (!failed && action === 'history' && mock.beaconContext.activeId === 'detail') { failed = true; throw new Error('history unavailable'); }
				return native(action, input);
			});
			view.receive({ type: 'openHistory', conversationId: 'detail' });
			await view.untilMessage('snapshot', message => failed && !message.busy);
			assert.equal(mock.beaconContext.activeId, homeId);
			view.receive({ type: 'draft', text: 'later edit', viewKey });
			await execute('_becoder.beacon.flush');
			const key = mock.beaconContext.root + ':' + (homeId ?? mock.beaconContext.activeId);
			assert.equal(mock.beaconConversations.get(key)?.data.draft?.text, 'later edit');
			assert.deepStrictEqual(mock.beaconConversations.get(mock.beaconContext.root + ':detail')?.data, detail);
			view.receive({ type: 'openHistory', conversationId: 'detail' });
			await view.untilMessage('snapshot', message => message.screen === 'conversation' && !message.busy);
			assert.equal(mock.beaconContext.activeId, 'detail');
		} finally { mock.commandHandlers.set(contextId, native); await stop().catch(() => undefined); }
	});
}

test('an unaccepted selection cannot strand an empty draft after the workspace becomes unavailable', async () => {
	const { native, start, stop } = setup();
	mock.window.activeTextEditor = { document: { uri: mock.Uri.file('selected.cpp'), isClosed: false, getText: () => 'stale' }, selection: { isEmpty: false } };
	await start();
	try {
		const view = open(); await view.untilMessage('snapshot');
		mock.commandHandlers.set(contextId, async (action, input) => {
			const result = await native(action, input);
			if (action === 'open') {
				Object.assign(mock.beaconContext, { activeId: undefined, usable: false, mode: 'blackout', workspaceState: 'unavailable' });
				mock.beaconContext.epoch++;
			}
			return result;
		});
		await execute('becoder.beacon.askSelection');
		mock.commandHandlers.set(contextId, native);
		await execute('_becoder.beacon.contextChanged');
		Object.assign(mock.beaconContext, { usable: true, mode: 'spot', workspaceState: 'ready' });
		mock.beaconContext.epoch++;
		await execute('_becoder.beacon.contextChanged');
		await execute('_becoder.beacon.flush');
		const latest = view.messages.filter(message => message.type === 'snapshot').at(-1)!;
		assert.equal(latest.saveFailed, false); assert.equal(latest.canSend, true);
		view.receive({ type: 'draft', text: 'new input', viewKey: latest.viewKey });
		await execute('_becoder.beacon.flush');
		const key = mock.beaconContext.root + ':' + mock.beaconContext.activeId;
		assert.deepStrictEqual(mock.beaconConversations.get(key)?.data.draft, { text: 'new input', attachments: [] });
	} finally { mock.commandHandlers.set(contextId, native); await stop().catch(() => undefined); }
});

test('a failed first selection keeps its lease available for typing without replaying the selection', async () => {
	const { native, start, stop } = setup();
	mock.window.activeTextEditor = { document: { uri: mock.Uri.file('selected.cpp'), isClosed: false, getText: () => 'stale' }, selection: { isEmpty: false } };
	await start();
	try {
		const view = open(); const { viewKey } = await view.untilMessage('snapshot');
		mock.commandHandlers.set(contextId, (action, input) => {
			if (action === 'history' && mock.beaconContext.activeId) { throw new Error('history unavailable'); }
			return native(action, input);
		});
		await execute('becoder.beacon.askSelection');
		const id = mock.beaconContext.activeId;
		assert.ok(id);
		mock.window.activeTextEditor = undefined;
		mock.commandHandlers.set(contextId, native);
		view.receive({ type: 'draft', text: 'later text', viewKey });
		await execute('_becoder.beacon.flush');
		assert.equal(mock.beaconContext.activeId, id);
		assert.equal(mock.beaconConversations.size, 1);
		assert.deepStrictEqual([...mock.beaconConversations.values()][0].data.draft, { text: 'later text', attachments: [] });
		assert.equal(mock.commandCalls.some(call => call.id === 'becoder.beacon.chat.focus'), false);
	} finally { mock.commandHandlers.set(contextId, native); await stop().catch(() => undefined); }
});

test('disposing the only view while restoring does not record a placeholder or keep a lease', async () => {
	const { native, start, stop } = setup();
	const held = gate(), reading = gate();
	mock.commandHandlers.set(contextId, async (operation, input) => {
		if (operation === 'resume') { reading.resolve(); await held.promise; }
		return native(operation, input);
	});
	await start();
	try {
		const view = open(); await reading.promise;
		view.dispose(); held.resolve();
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(mock.commandCalls.some(call => call.args[0] === 'view'), false);
		assert.equal(view.messages.some(message => message.type === 'snapshot'), false);
		await open().untilMessage('snapshot');
	} finally { held.resolve(); await stop(); }
});

for (const operation of ['save', 'view'] as const) {
	test('shutdown flush includes later input received during ' + operation, async () => {
		const { native, start, stop } = setup();
		const entered = gate(), held = gate(), failure = new Error('disk full');
		await start();
		try {
			const view = open(); const { viewKey } = await view.untilMessage('snapshot');
			view.receive({ type: 'draft', text: 'alpha', viewKey });
			await view.untilMessage('snapshot', message => message.draftText === 'alpha');
			let waiting = true, saves = 0;
			mock.commandHandlers.set(contextId, async (action, input) => {
				if (action === operation && waiting) { waiting = false; entered.resolve(); await held.promise; }
				if (action === 'save' && ++saves === 2) { throw failure; }
				return native(action, input);
			});
			const flush = execute('_becoder.beacon.flush'); await entered.promise;
			view.receive({ type: 'draft', text: 'beta', viewKey });
			await view.untilMessage('snapshot', message => message.draftText === 'beta');
			held.resolve();
			await assert.rejects(flush, error => error === failure);
			assert.equal([...mock.beaconConversations.values()][0].data.draft?.text, 'alpha');
			await execute('_becoder.beacon.flush');
			assert.equal([...mock.beaconConversations.values()][0].data.draft?.text, 'beta');
		} finally { held.resolve(); mock.commandHandlers.set(contextId, native); await stop(); }
	});
}

for (const owner of ['same', 'different conversation', 'different workspace', 'different epoch', 'released'] as const) {
	test('first draft recovers after metadata fails following open: ' + owner, async () => {
		const { native, start, stop } = setup();
		const failure = new Error('history unavailable');
		await start();
		try {
			const view = open(); const { viewKey } = await view.untilMessage('snapshot');
			mock.commandHandlers.set(contextId, (action, input) => {
				if (action === 'history' && mock.beaconContext.activeId) { throw failure; }
				return native(action, input);
			});
			view.receive({ type: 'draft', text: 'first', viewKey });
			await view.untilMessage('snapshot', message => message.saveFailed === true && message.draftText === 'first');
			const scope = { ...mock.beaconContext };
			assert.ok(scope.activeId);
			mock.commandHandlers.set(contextId, native);
			if (owner === 'different conversation') { await native('open', { id: 'other', create: true }); }
			if (owner === 'different workspace') { mock.beaconContext.root = path.resolve('other'); }
			if (owner === 'different epoch') { mock.beaconContext.epoch++; }
			if (owner === 'released') { await native('release'); }
			const opens = () => mock.commandCalls.filter(call => call.args[0] === 'open').length;
			const previous = opens();
			if (owner !== 'same') {
				await assert.rejects(execute('_becoder.beacon.flush'), /beacon-conversation-owner/);
				assert.equal(opens(), previous);
				assert.ok(!mock.commandCalls.some(call => call.args[0] === 'save'));
				Object.assign(mock.beaconContext, scope);
			}
			await execute('_becoder.beacon.flush');
			assert.equal(mock.beaconContext.activeId, scope.activeId);
			assert.equal(mock.beaconConversations.get(scope.root + ':' + scope.activeId)?.data.draft?.text, 'first');
			assert.equal(mock.beaconConversations.size, owner === 'different conversation' ? 2 : 1);
		} finally { mock.commandHandlers.set(contextId, native); await stop().catch(() => undefined); }
	});
}

for (const invalidation of ['editor', 'closed document', 'disposed view', 'page access', 'mode', 'conversation', 'root', 'before focus'] as const) {
	test('first selection is rechecked after open: ' + invalidation, async () => {
		const { native, start, stop } = setup();
		const entered = gate(), held = gate();
		let valid = true;
		mock.window.activeTextEditor = { document: { uri: mock.Uri.file('selected.cpp'), get isClosed() { return invalidation === 'closed document' && !valid; }, getText: () => 'stale' }, selection: { isEmpty: false } };
		await start();
		try {
			const view = open(); await view.untilMessage('snapshot');
			const scope = { ...mock.beaconContext };
			mock.commandHandlers.set(contextId, async (action, input) => {
				if (action === 'checkPageAccess' && !valid && invalidation === 'page access') { throw new Error('protected page'); }
				const result = await native(action, input);
				if (action === (invalidation === 'before focus' ? 'view' : 'open')) { entered.resolve(); await held.promise; }
				return result;
			});
			const selection = execute('becoder.beacon.askSelection');
			await entered.promise;
			const id = mock.beaconContext.activeId;
			if (invalidation === 'editor' || invalidation === 'before focus') { mock.window.activeTextEditor = undefined; }
			if (invalidation === 'closed document' || invalidation === 'page access') { valid = false; }
			if (invalidation === 'disposed view') { view.dispose(); }
			if (invalidation === 'mode') { await native('mode', { mode: 'flood' }); }
			if (invalidation === 'conversation') { await native('open', { id: 'other', create: true }); }
			if (invalidation === 'root') { await native('select', { root: path.resolve('other') }); }
			held.resolve(); await selection;
			Object.assign(mock.beaconContext, scope, { activeId: id });
			await execute('_becoder.beacon.flush');
			assert.equal(mock.beaconConversations.get(scope.root + ':' + id)?.data.draft?.attachments.length ?? 0, invalidation === 'before focus' ? 1 : 0);
			assert.equal(mock.commandCalls.some(call => call.id === 'becoder.beacon.chat.focus'), false);
		} finally { held.resolve(); mock.commandHandlers.set(contextId, native); await stop(); }
	});
}

test('a later edit wins when flush is rebinding a first draft after a metadata failure', async () => {
	const { native, start, stop } = setup();
	const entered = gate(), held = gate();
	await start();
	try {
		const view = open(); const { viewKey } = await view.untilMessage('snapshot');
		mock.commandHandlers.set(contextId, (action, input) => {
			if (action === 'history' && mock.beaconContext.activeId) { throw new Error('history unavailable'); }
			return native(action, input);
		});
		view.receive({ type: 'draft', text: 'first', viewKey });
		await view.untilMessage('snapshot', message => message.saveFailed === true && message.draftText === 'first');
		const id = mock.beaconContext.activeId;
		let binds = 0;
		mock.commandHandlers.set(contextId, async (action, input) => {
			const result = await native(action, input);
			if (action === 'open' && ++binds === 1) { entered.resolve(); await held.promise; }
			return result;
		});
		const flush = execute('_becoder.beacon.flush'); await entered.promise;
		view.receive({ type: 'draft', text: 'latest', viewKey });
		await new Promise<void>(resolve => setImmediate(resolve));
		held.resolve(); await flush;
		assert.equal(binds, 1);
		assert.equal(mock.beaconContext.activeId, id);
		assert.equal([...mock.beaconConversations.values()][0].data.draft?.text, 'latest');
	} finally { held.resolve(); mock.commandHandlers.set(contextId, native); await stop().catch(() => undefined); }
});

const auxiliaryCommand = '_becoder.beacon.auxiliary';
function dictionaryRequests(t: TestContext) {
	const requests: { url: string; headers?: HeadersInit; body?: BodyInit | null }[] = [];
	t.mock.method(globalThis, 'fetch', async (url: unknown, options?: RequestInit) => {
		requests.push({ url: String(url), headers: options?.headers, body: options?.body });
		return new Response(null, { status: 503 });
	});
	return (...words: string[]) => {
		assert.deepEqual(requests, words.map(word => ({
			url: 'https://uapis.cn/api/v1/dictionary/lookup?word=' + word + '&engine=local', headers: {}, body: undefined
		})));
	};
}
const capture = '00000000-0000-4000-8000-000000000123';
function auxiliaryHost(onView?: (view: import('../src/auxiliaryProtocol').AuxView) => void) {
	let next = 0;
	const views: import('../src/auxiliaryProtocol').AuxView[] = [];
	mock.commandHandlers.set(auxiliaryCommand, value => {
		const message = value as { type: string };
		if (message.type === 'intent') { return ++next; }
		if (message.type === 'current') { return next; }
		if (message.type === 'auxiliaryView') { views.push(value as import('../src/auxiliaryProtocol').AuxView); onView?.(views.at(-1)!); }
		return undefined;
	});
	return views;
}

test('a cold word lookup only consumes the exact PDF menu token and never binds or writes chat', { timeout: 5000 }, async t => {
	const { context, start, stop } = setup();
	context.extensionUri = mock.Uri.file(path.join(__dirname, 'no-dictionary'));
	const done = gate();
	const views = auxiliaryHost(view => { if (view.tabs[0].plain) { done.resolve(); } });
	const checkRequests = dictionaryRequests(t);
	let captured: string | undefined;
	mock.extensions.getExtension = () => ({ activate: async () => ({ captureSelection: async (id: string) => {
		captured = id;
		return { uri: mock.Uri.file('selected.pdf').toString(), contents: '“graph”', firstPage: 4, isCurrent: () => true };
	} }) });
	await start();
	try {
		await execute('becoder.beacon.translatePdfSelection', {});
		assert.equal(captured, undefined);
		await execute('becoder.beacon.translatePdfSelection', { beCoderCaptureId: capture });
		assert.equal(captured, capture);
		await done.promise;
		const view = views.at(-1)!;
		assert.equal(view.tabs[0].kind, 'word'); assert.equal(view.tabs[0].source, '“graph”');
		assert.equal(view.tabs[0].plain, true); checkRequests('graph');
		assert.equal(mock.beaconConversations.size, 0);
		assert.deepEqual(mock.commandCalls.filter(call => call.id === contextId).map(call => call.args[0]), ['checkPageAccess']);
		assert.doesNotMatch(JSON.stringify(view), /selected.pdf|mock-secret/);
		await execute('_becoder.beacon.auxiliaryAction', { instance: view.instance, type: 'closeTab', tabId: view.activeId });
		assert.ok(mock.commandCalls.some(call => call.id === auxiliaryCommand && (call.args[0] as { type: string }).type === 'dispose'));
	} finally { await stop(); }
});

test('local contest lookup is independent of secrets, chat, workspace and model availability', { timeout: 5000 }, async t => {
	const { withSampleDictionary } = await import(pathToFileURL(path.join(__dirname, '../test/dictionary-fixture.mjs')).href);
	await withSampleDictionary(async (root: string) => {
		const { context, start, stop } = setup();
		context.extensionUri = mock.Uri.file(path.resolve(root, '../..'));
		Object.assign(mock.beaconContext, { usable: false, root: undefined, workspaceState: 'none', mode: 'blackout', runtimeBusy: true });
		const holding = gate(), started = gate(), done = gate();
		context.secrets.get = async () => { started.resolve(); await holding.promise; return undefined; };
		const views = auxiliaryHost(view => { if (view.tabs.length === 4 && view.tabs.every(tab => tab.dictionary?.contest?.length && !tab.general?.localLoading)) { done.resolve(); } });
		const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
		mock.extensions.getExtension = () => ({ activate: async () => ({
			captureProblemSelection: async () => ({ contents: '“Graph”', isCurrent: () => true }),
			captureSelection: async () => ({ contents: 'indices', uri: mock.Uri.file('selected.pdf').toString(), isCurrent: () => true })
		}) });
		mock.commandHandlers.set(takeBrowser, () => ({ action: 'translate', text: 'queries', intent: 4 }));
		mock.commandHandlers.set(releaseBrowser, () => undefined);
		await start();
		try {
			for (let i = 0; i < 2; i++) { await execute('becoder.beacon.translateProblemSelection', { beCoderCaptureId: capture }); }
			await execute('becoder.beacon.translatePdfSelection', { beCoderCaptureId: capture });
			await execute(browserCommand, capture);
			await started.promise; await done.promise;
			const { tabs } = views.at(-1)!;
			assert.deepEqual(tabs.map(tab => tab.dictionary?.contestWord ?? tab.dictionary?.word), ['graph', 'graph', 'index', 'query']);
			assert.notEqual(tabs[0].wordChoice!.listRevision, tabs[1].wordChoice!.listRevision);
			assert.equal(network.mock.callCount(), 0);
			assert.equal(mock.beaconConversations.size, 0);
			assert.deepEqual(mock.commandCalls.filter(call => call.id === contextId).map(call => call.args[0]), ['checkPageAccess']);
		} finally { holding.resolve(); await stop(); }
	});
});

test('auxiliary model selection shares chat settings without loading chat, changing translation or sending a request', async t => {
	const { start, stop } = setup();
	const views = auxiliaryHost();
	const checkRequests = dictionaryRequests(t);
	mock.extensions.getExtension = () => ({ activate: async () => ({ captureSelection: async () => ({
		uri: mock.Uri.file('selected.pdf').toString(), contents: 'graph', isCurrent: () => true
	}) }) });
	const data = mock.values.get('modelConfiguration') as import('../src/modelConfiguration').ModelConfiguration;
	data.translationSelection = { provider: 'deepseek', model: 'deepseek-flash' };
	const latest = () => (mock.commandCalls.findLast(call => call.id === auxiliaryCommand && (call.args[0] as { type: string }).type === 'auxiliaryModels')!.args[0] as import('../src/auxiliaryProtocol').AuxModels).connection;
	await start();
	try {
		await execute('becoder.beacon.translatePdfSelection', { beCoderCaptureId: capture });
		const { instance, activeId: tabId } = views.at(-1)!;
		const action = (message: object) => execute('_becoder.beacon.auxiliaryAction', { instance, tabId, ...message });
		await action({ type: 'ready' });
		await new Promise(resolve => setImmediate(resolve));
		const first = latest();
		assert.equal(first.model, 'deepseek-flash');
		assert.doesNotMatch(JSON.stringify(first), /mock-secret|baseURL|parameters|modelSettings|keyConfigured/);
		const select = { type: 'selectModel', modelRevision: first.revision, index: first.choices!.findIndex(item => item.id === 'deepseek-chat') };
		assert.ok(select.index >= 0);
		for (const invalid of [{ tabId: 'retired' }, { instance: 'other' }, { modelRevision: -1 }, { index: 12345 }]) {
			await action({ ...select, ...invalid });
		}
		assert.equal(latest().model, first.model);
		await action(select);
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(latest().loading, false);
		assert.equal(latest().model, 'deepseek-chat');
		const persisted = mock.values.get('modelConfiguration') as typeof data;
		assert.deepEqual(persisted.selection, { provider: 'deepseek', model: 'deepseek-chat' });
		assert.deepEqual(persisted.translationSelection, data.translationSelection);
		await action({ ...select, index: 0 });
		assert.equal(latest().model, 'deepseek-chat', 'An old list cannot select a different model');
		await mock.workspace.getConfiguration().update('modelConfiguration', data);
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(latest().model, 'deepseek-flash', 'External changes reach the open picker');
		await action({ type: 'settings' });
		assert.equal(mock.panels.length, 1);
		checkRequests('graph');
		assert.equal(mock.beaconConversations.size, 0);
		assert.ok(mock.commandCalls.filter(call => call.id === contextId).every(call => ['checkPageAccess', 'context'].includes(String(call.args[0]))));
	} finally { await stop(); }
});

test('Ask Beacon attaches only the completed answer selection to the current draft once, without opening a panel or sending', { timeout: 5000 }, async t => {
	const { start, stop } = setup();
	const views = auxiliaryHost();
	const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
	const key = mock.beaconContext.root + ':detail';
	const messages = [{ id: 1, role: 'user', text: 'private question', activities: [], status: 'complete' },
		{ id: 2, role: 'assistant', text: '**graph** and more', activities: [], status: 'complete' }];
	mock.beaconConversations.set(key, { revision: 1, data: { id: 'detail', title: 'Stored', updatedAt: 1, workspace: [], error: '', messages } });
	await start();
	try {
		const view = open(); await view.untilMessage('snapshot');
		view.receive({ type: 'openHistory', conversationId: 'detail' });
		const current = await view.untilMessage('snapshot', message => message.screen === 'conversation' && !message.busy);
		const revision = (current.messages as { answerRevision: number }[])[1].answerRevision;
		view.receive({ type: 'draft', text: 'keep me', viewKey: current.viewKey });
		await view.untilMessage('snapshot', message => message.draftText === 'keep me');
		const select = (text: string, version = revision) => view.receive({ type: 'answerSelection', text, id: 2, revision: version, captureId: capture, viewKey: current.viewKey });
		const ask = () => execute('becoder.beacon.askAnswerSelection', { beCoderCaptureId: capture, text: 'ignore menu payload' });
		select('stale', revision + 1); await ask();
		select('hidden'); view.visible = false; await ask(); view.visible = true;
		select('graph'); await ask(); await ask();
		await execute('becoder.beacon.quoteSelection', { beCoderCaptureId: capture });
		select('more'); await ask();
		await execute('_becoder.beacon.flush');
		const draft = mock.beaconConversations.get(key)?.data.draft;
		assert.equal(draft?.text, 'keep me');
		assert.deepEqual(draft?.attachments.map(item => (item as { contents: string }).contents), ['graph', 'more']);
		assert.doesNotMatch(JSON.stringify(draft), /private question|ignore menu payload|and more/);
		assert.deepEqual(views, []); assert.equal(network.mock.callCount(), 0);
	} finally { await stop(); }
});

test('answer menus consume only once and send only the requested word to the dictionary', { timeout: 5000 }, async t => {
	const { withSampleDictionary } = await import(pathToFileURL(path.join(__dirname, '../test/dictionary-fixture.mjs')).href);
	await withSampleDictionary(async (root: string) => {
		const { context, start, stop } = setup();
		context.extensionUri = mock.Uri.file(path.resolve(root, '../..'));
		const done = gate();
		const views = auxiliaryHost(view => { if (view.tabs[1]?.dictionary && !view.tabs[1].busy) { done.resolve(); } });
		const checkRequests = dictionaryRequests(t);
		const key = mock.beaconContext.root + ':detail';
		const messages = [{ id: 1, role: 'user', text: 'private question', activities: [], status: 'complete' },
			{ id: 2, role: 'assistant', text: '**graph** and other answers', activities: [], status: 'complete' }];
		mock.beaconConversations.set(key, { revision: 1, data: { id: 'detail', title: 'Stored', updatedAt: 1, workspace: [], error: '', messages } });
		await start();
		try {
			const view = open(); await view.untilMessage('snapshot');
			view.receive({ type: 'openHistory', conversationId: 'detail' });
			const current = await view.untilMessage('snapshot', message => message.screen === 'conversation' && !message.busy);
			const revision = (current.messages as { answerRevision?: number }[])[1].answerRevision;
			assert.ok(revision);
			view.receive({ type: 'answerSelection', text: 'graph', id: 2, revision, captureId: capture, viewKey: current.viewKey });
			await execute('becoder.beacon.quoteSelection', { beCoderCaptureId: capture });
			await execute('becoder.beacon.translateAnswerSelection', { beCoderCaptureId: capture });
			assert.deepEqual(views.at(-1)!.tabs.map(tab => [tab.kind, tab.source]), [['quote', 'graph']]);
			view.receive({ type: 'answerSelection', text: 'graph', id: 2, revision, captureId: capture, viewKey: current.viewKey });
			await execute('becoder.beacon.translateAnswerSelection', { beCoderCaptureId: capture });
			await execute('becoder.beacon.translateAnswerSelection', { beCoderCaptureId: capture });
			await done.promise;
			assert.equal(views.at(-1)!.tabs[1].dictionary?.word, 'graph');
			assert.deepEqual(views.at(-1)!.tabs.map(tab => [tab.kind, tab.source]), [['quote', 'graph'], ['word', 'graph']]);
			assert.doesNotMatch(JSON.stringify(views), /private question|other answers/);
			checkRequests('graph');
		} finally { await stop(); }
	});
});

const browserCommand = '_becoder.beacon.browserSelection';
const takeBrowser = '_becoder.beacon.takeBrowserSelection';
const releaseBrowser = '_becoder.beacon.releaseBrowserSelection';

test('cold browser and OJ word lookups do not open chat, save history, or forward extra source fields', async t => {
	const { start, stop } = setup();
	const views = auxiliaryHost();
	const checkRequests = dictionaryRequests(t);
	mock.commandHandlers.set(takeBrowser, () => ({ action: 'translate', text: 'graph', intent: 1, url: 'https://private.example/path' }));
	mock.commandHandlers.set(releaseBrowser, () => undefined);
	mock.extensions.getExtension = () => ({ activate: async () => ({ captureProblemSelection: async (id: string) =>
		id === capture ? { contents: 'permutation', isCurrent: () => true, statement: 'private problem' } : undefined }) });
	await start();
	try {
		await execute(browserCommand, capture);
		await new Promise(resolve => setImmediate(resolve));
		await execute('becoder.beacon.translateProblemSelection', { beCoderCaptureId: capture });
		await new Promise(resolve => setImmediate(resolve));
		assert.deepEqual(views.at(-1)?.tabs.map(tab => tab.source), ['graph', 'permutation']);
		assert.doesNotMatch(JSON.stringify(views), /private/);
		assert.equal(mock.beaconConversations.size, 0);
		assert.equal(mock.commandCalls.some(call => call.id === contextId), false);
		checkRequests('graph', 'permutation');
	} finally { await stop(); }
});

for (const change of ['none', 'new chat', 'navigation', 'focus'] as const) {
	test('a browser quote stays independent of the main draft: ' + change, async () => {
		const { start, stop } = setup();
		const held = gate(), entered = gate();
		mock.commandHandlers.set(takeBrowser, async () => {
			entered.resolve(); await held.promise;
			return { action: 'quote', text: 'browser marker', intent: 51, url: 'https://private.example/path' };
		});
		const views = auxiliaryHost();
		const project = mock.commandHandlers.get(auxiliaryCommand)!;
		mock.commandHandlers.set(auxiliaryCommand, message => (message as { type: string }).type === 'current' ? (change === 'focus' ? 0 : 51) : project(message));
		mock.commandHandlers.set(releaseBrowser, () => undefined);
		await start();
		try {
			const view = open(), first = await view.untilMessage('snapshot');
			const request = execute(browserCommand, capture); await entered.promise;
			if (change === 'new chat') {
				view.receive({ type: 'newChat' });
				await view.untilMessage('snapshot', next => next.viewKey !== first.viewKey && !next.busy);
			}
			if (change === 'navigation') { await execute('_becoder.beacon.invalidateBrowserSelection', capture); }
			held.resolve(); await request; await execute('_becoder.beacon.flush');
			const saved = JSON.stringify([...mock.beaconConversations.values()]);
			assert.doesNotMatch(saved, /browser marker|private.example/);
			assert.doesNotMatch(JSON.stringify(views), /private.example/);
			assert.deepEqual(views.at(-1)?.tabs.map(tab => [tab.kind, tab.source]) ?? [], change === 'navigation' ? [] : [['quote', 'browser marker']]);
			assert.equal(mock.commandCalls.some(call => call.id === 'becoder.beacon.chat.focus'), false);
			assert.equal(mock.commandCalls.filter(call => call.id === releaseBrowser).length, 1);
		} finally { held.resolve(); await stop(); }
	});
}

test('Ask Beacon from a quote opens a cold main draft with only the selected fragment once', { timeout: 5000 }, async t => {
	const { start, stop } = setup();
	const views = auxiliaryHost();
	const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
	mock.commandHandlers.set(takeBrowser, () => ({ action: 'quote', text: 'private surrounding text and graph', intent: 1 }));
	mock.commandHandlers.set(releaseBrowser, () => undefined);
	await start();
	try {
		await execute(browserCommand, capture);
		const { instance, activeId: tabId, revision } = views.at(-1)!;
		const select = () => execute('_becoder.beacon.auxiliaryAction', { type: 'captureSelection', instance, tabId, revision, captureId: capture, part: 'source', text: 'graph' });
		const ask = () => execute('becoder.beacon.askAuxiliarySelection', { beCoderCaptureId: capture, text: 'ignore menu payload' });
		await select();
		await execute('_becoder.beacon.auxiliaryAction', { type: 'clearSelection', instance, tabId });
		await ask();
		assert.equal(mock.beaconConversations.size, 0);
		await select(); await ask(); await ask();
		await execute('_becoder.beacon.flush');
		const draft = [...mock.beaconConversations.values()][0]?.data.draft;
		assert.deepEqual(draft?.attachments.map(item => (item as { contents: string }).contents), ['graph']);
		assert.doesNotMatch(JSON.stringify(draft), /private surrounding|ignore menu payload/);
		assert.equal(mock.commandCalls.filter(call => call.id === 'becoder.beacon.chat.focus').length, 1);
		assert.equal(views.at(-1)?.tabs.length, 1);
		assert.equal(network.mock.callCount(), 0);
	} finally { await stop(); }
});

test('reader quotes open independent unsent tabs, recheck the document and never publish hidden context', async t => {
	const { start, stop } = setup();
	const views = auxiliaryHost();
	const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
	const uri = mock.Uri.file('local.md').toString();
	let current = true, released = 0;
	const project = mock.commandHandlers.get(auxiliaryCommand)!;
	mock.commandHandlers.set(auxiliaryCommand, value => {
		// The preview can be replaced while the workbench checks the focus intent.
		if (!released && (value as { type: string }).type === 'current') { current = false; }
		return project(value);
	});
	mock.commandHandlers.set('_becoder.beacon.takeReadingSelection', () => ({ contents: 'preview', uri }));
	mock.commandHandlers.set('_becoder.beacon.isReadingSelectionCurrent', () => current);
	mock.commandHandlers.set('_becoder.beacon.releaseReadingSelection', () => released++);
	mock.extensions.getExtension = () => ({ activate: async () => ({
		captureSelection: async () => ({ uri: mock.Uri.file('local.pdf').toString(), contents: 'PDF', isCurrent: () => true }),
		captureProblemSelection: async (_id: string, include: boolean) => ({ contents: 'problem', statement: include ? 'private statement' : undefined, isCurrent: () => true })
	}) });
	await start();
	try {
		const menu = { beCoderCaptureId: capture };
		await execute('becoder.beacon.quoteReadingSelection', menu);
		assert.equal(views.length, 0);
		current = true;
		for (const type of ['Reading', 'Pdf', 'Problem']) { await execute(`becoder.beacon.quote${type}Selection`, menu); }
		assert.deepEqual(views.at(-1)?.tabs.map(tab => [tab.kind, tab.source]), [['quote', 'preview'], ['quote', 'PDF'], ['quote', 'problem']]);
		assert.equal(views.at(-1)?.activeId, views.at(-1)?.tabs[2].id);
		assert.equal(released, 2);
		assert.doesNotMatch(JSON.stringify(views), /private statement|local\.md|local\.pdf/);
		assert.equal(mock.beaconConversations.size, 0);
		assert.equal(network.mock.callCount(), 0);
	} finally { await stop(); }
});

test('editor translation checks the owning file and rejects a changed selection', async () => {
	const { start, stop, native } = setup();
	const views = auxiliaryHost();
	const editor = { document: { uri: mock.Uri.file('selected.md'), isClosed: false, getText: () => 'graph' }, selection: { isEmpty: false } };
	mock.window.activeTextEditor = editor;
	let change = true;
	mock.commandHandlers.set(contextId, (operation, input) => {
		if (operation === 'checkPageAccess' && change) { mock.window.activeTextEditor = undefined; }
		return native(operation, input);
	});
	await start();
	try {
		await execute('becoder.beacon.translateEditorSelection', mock.Uri.file('another.md'));
		assert.equal(mock.window.activeTextEditor, editor);
		await execute('becoder.beacon.translateEditorSelection', editor.document.uri);
		assert.equal(views.length, 0);
		change = false; mock.window.activeTextEditor = editor;
		await execute('becoder.beacon.translateEditorSelection');
		assert.equal(views.at(-1)?.tabs[0].source, 'graph');
		assert.equal(mock.beaconConversations.size, 0);
	} finally { await stop(); }
});

test('temporary translation, follow-up, cancellation and reopening never persist or replay the material', { timeout: 5000 }, async t => {
	const { start, stop } = setup();
	const views = auxiliaryHost();
	const before = structuredClone(mock.values);
	const logs: string[] = [], bodies: string[] = [];
	t.mock.method(mock.window, 'createOutputChannel', () => ({ appendLine: (text: string) => logs.push(text), dispose() {} }));
	const translated = gate(), sending = gate(), aborted = gate();
	const lookups: string[] = [];
	const project = mock.commandHandlers.get(auxiliaryCommand)!;
	mock.commandHandlers.set(auxiliaryCommand, value => {
		const result = project(value);
		if (views.at(-1)?.tabs[0]?.messages[0]?.text === '译文标记' && !views.at(-1)?.tabs[0].busy) { translated.resolve(); }
		return result;
	});
	t.mock.method(globalThis, 'fetch', async (_url: string | URL | Request, init: RequestInit) => {
		if (init.method === 'GET' && !init.body) {
			lookups.push(String(_url));
			return new Response(null, { status: 503 });
		}
		bodies.push(String(init.body));
		if (bodies.length === 1) { return Response.json([{ translations: [{ text: '译文标记', to: 'zh-Hans' }] }]); }
		sending.resolve();
		return new Promise<Response>((_resolve, reject) => init.signal!.addEventListener('abort', () => {
			aborted.resolve(); reject(new DOMException('Aborted', 'AbortError'));
		}, { once: true }));
	});
	let contents = 'temporary marker';
	mock.extensions.getExtension = () => ({ activate: async () => ({ captureProblemSelection: async () => ({ contents, isCurrent: () => true }) }) });
	await start();
	try {
		const openSelection = () => execute('becoder.beacon.translateProblemSelection', { beCoderCaptureId: capture });
		await openSelection(); await translated.promise;
		assert.deepEqual(JSON.parse(bodies[0]), ['temporary marker']);
		const { instance, activeId: tabId } = views.at(-1)!;
		const act = (type: string) => execute('_becoder.beacon.auxiliaryAction', { type, instance, tabId, draftRevision: 1, text: 'followup marker' });
		await act('draft'); await act('send'); await sending.promise;
		const wire = JSON.parse(bodies[1]);
		assert.equal(wire.tools?.length ?? 0, 0);
		for (const text of ['temporary marker', '译文标记', 'followup marker']) { assert.ok(bodies[1].includes(text)); }
		const chat = open(); await chat.untilMessage('snapshot');
		assert.equal(views.at(-1)?.tabs[0].busy, true, 'Opening chat cannot retire the auxiliary request');
		await act('closeTab'); await aborted.promise;
		contents = 'heap'; await openSelection();
		assert.notEqual(views.at(-1)?.instance, instance);
		assert.deepEqual(views.at(-1)?.tabs.map(tab => tab.source), ['heap']);
		await act('send'); await execute('_becoder.beacon.flush');
		assert.equal(bodies.length, 2); assert.deepEqual(mock.values, before);
		assert.deepEqual(lookups, ['https://uapis.cn/api/v1/dictionary/lookup?word=heap&engine=local']);
		assert.equal(mock.beaconConversations.size, 0);
		const contextCalls = mock.commandCalls.filter(call => call.id === contextId);
		assert.doesNotMatch(JSON.stringify([logs, chat.messages, contextCalls, [...mock.beaconResumes]]), /temporary marker|译文标记|followup marker/);
	} finally { await stop(); }
});

for (const origin of ['pdf', 'problem', 'diagnostic'] as const) {
	test('late ' + origin + ' capture cannot retire a reopened window', { timeout: 5000 }, async () => {
		const { start, stop, native } = setup();
		const views = auxiliaryHost(), held = gate(), suspended = gate();
		const project = mock.commandHandlers.get(auxiliaryCommand)!;
		const opened: number[] = [];
		mock.commandHandlers.set(auxiliaryCommand, value => {
			const { type, intent } = value as { type: string; intent: number };
			if (type === 'open') {
				opened.push(intent);
				if (intent === 2) { throw new Error('retired-intent'); }
			}
			return project(value);
		});
		let contents = 'initial';
		const pause = async () => { suspended.resolve(); await held.promise; };
		mock.commandHandlers.set(contextId, async (...args) => {
			if (args[0] === 'checkPageAccess' && contents === 'late') { await pause(); }
			return native(...args);
		});
		const document = { uri: mock.Uri.file('selected.cpp'), isClosed: false, getText: () => 'int main() {}' };
		if (origin === 'diagnostic') {
			mock.workspace.textDocuments = [document];
			Object.assign(mock.window, { visibleTextEditors: [{ document }] });
			mock.commandHandlers.set('_becoder.beacon.claimDiagnostic', async () => ({
				intent: await execute(auxiliaryCommand, { type: 'intent' }),
				target: { uri: document.uri.toString(), version: 1, language: 'cpp', message: 'error', related: [],
					range: { startLine: 0, startColumn: 0, endLine: 0, endColumn: 1 } }
			}));
			mock.commandHandlers.set('_becoder.beacon.confirmDiagnostic', () => true);
		}
		mock.extensions.getExtension = id => id === 'becoder.gcc-diagnostics' ? {
			isActive: true, activate: async () => undefined,
			exports: { resolvePublishedDiagnostic: () => ({ document, isCurrent: () => true, onInvalidate: () => ({ dispose() {} }) }) }
		} : ({ activate: async () => ({
			captureSelection: async () => ({ uri: mock.Uri.file('selected.pdf').toString(), contents, isCurrent: () => true }),
			captureProblemSelection: async () => {
				const selection = { contents, isCurrent: () => true };
				if (contents === 'late') { await pause(); }
				return selection;
			}
		}) });
		const select = () => execute(origin === 'pdf' ? 'becoder.beacon.translatePdfSelection' : 'becoder.beacon.translateProblemSelection', { beCoderCaptureId: capture });
		await start();
		try {
			await select(); contents = 'late';
			const delayed = origin === 'diagnostic' ? execute('_becoder.beacon.analyzeDiagnostic', capture) : select();
			await suspended.promise;
			await execute('_becoder.beacon.auxiliaryAction', { type: 'dispose', instance: views.at(-1)!.instance });
			contents = 'fresh'; await select();
			const fresh = views.at(-1)!;
			held.resolve(); await delayed;
			assert.ok(!mock.commandCalls.some(call => call.id === '_becoder.beacon.confirmDiagnostic'));
			await execute('_becoder.beacon.auxiliaryAction', { type: 'draft', instance: fresh.instance, tabId: fresh.activeId, draftRevision: 1, text: 'kept' });
			assert.deepEqual(opened, [1, 3]);
			assert.deepEqual(views.at(-1)!.tabs.map(tab => [tab.source, tab.draft]), [['fresh', 'kept']]);
		} finally { held.resolve(); await stop(); }
	});
}
