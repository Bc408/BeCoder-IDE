/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as path from 'path';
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

for (const invalidation of ['root', 'editor', 'disposed view', 'PDF'] as const) {
	test('a delayed selection cannot cross a changed ' + invalidation, async () => {
		const { native, start, stop } = setup();
		const held = gate(), reading = gate();
		let valid = true;
		mock.commandHandlers.set(contextId, async (operation, input) => {
			if (operation === 'resume') { reading.resolve(); await held.promise; }
			return native(operation, input);
		});
		mock.window.activeTextEditor = { document: { uri: mock.Uri.file('selected.cpp'), isClosed: false, getText: () => 'stale' }, selection: { isEmpty: false } };
		mock.extensions.getExtension = () => ({ activate: async () => ({ captureSelection: async () => ({ uri: mock.Uri.file('test.pdf').toString(), contents: 'stale PDF', isCurrent: () => valid }) }) });
		await start();
		try {
			const view = open(); await reading.promise;
			const selection = execute(invalidation === 'PDF' ? 'becoder.beacon.askPdfSelection' : 'becoder.beacon.askSelection');
			await new Promise<void>(resolve => setImmediate(resolve));
			if (invalidation === 'root') { await native('select', { root: path.resolve('different') }); }
			if (invalidation === 'editor') { mock.window.activeTextEditor = undefined; }
			if (invalidation === 'disposed view') { view.dispose(); }
			if (invalidation === 'PDF') { valid = false; }
			held.resolve(); await selection;
			assert.equal(mock.beaconConversations.size, 0);
			assert.equal(mock.commandCalls.some(call => call.id === 'becoder.beacon.chat.focus'), false);
			if (invalidation === 'disposed view') { assert.equal(view.messages.some(message => message.type === 'snapshot'), false); }
		} finally { held.resolve(); await stop(); }
	});
}

for (const failure of ['cancelled busy', 'release failed', 'save and release failed'] as const) {
	test('shutdown releases once despite ' + failure, async () => {
		const { native, start, stop } = setup();
		const saveError = new Error('write failed'), releaseError = new Error('release failed');
		let releases = 0;
		await start();
		try {
			const view = open(); const { viewKey } = await view.untilMessage('snapshot');
			view.receive({ type: 'draft', text: 'keep this', viewKey });
			await view.untilMessage('snapshot', message => message.draftText === 'keep this');
			mock.commandHandlers.set(contextId, (operation, input) => {
				if (operation === 'busy') { throw Object.assign(new Error('Canceled'), { name: 'Canceled' }); }
				if (operation === 'save' && failure === 'save and release failed') { throw saveError; }
				if (operation === 'release') { releases++; if (failure !== 'cancelled busy') { throw releaseError; } }
				return native(operation, input);
			});
			const command = execute('_becoder.beacon.shutdown'), first = deactivate()!;
			assert.equal(first, deactivate());
			const outcomes = await Promise.allSettled([first, command]);
			for (const outcome of outcomes) {
				if (failure === 'cancelled busy') { assert.equal(outcome.status, 'fulfilled'); }
				else { assert.equal(outcome.status, 'rejected'); assert.equal(outcome.reason, failure === 'release failed' ? releaseError : saveError); }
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

test('a delayed PDF captured during restore cannot attach to a later conversation', async () => {
	const { native, start, stop } = setup();
	const captured = gate(), held = gate(), reading = gate(), restored = gate();
	mock.commandHandlers.set(contextId, async (operation, input) => {
		if (operation === 'resume') { reading.resolve(); await restored.promise; }
		return native(operation, input);
	});
	mock.extensions.getExtension = () => ({ activate: async () => ({ captureSelection: async () => {
		captured.resolve(); await held.promise;
		return { uri: mock.Uri.file('test.pdf').toString(), contents: 'stale PDF', isCurrent: () => true };
	} }) });
	await start();
	try {
		const view = open(); await reading.promise;
		const selection = execute('becoder.beacon.askPdfSelection'); await captured.promise;
		restored.resolve(); const first = await view.untilMessage('snapshot');
		view.receive({ type: 'newChat' });
		await view.untilMessage('snapshot', next => next.viewKey !== first.viewKey && !next.busy);
		held.resolve(); await selection;
		assert.equal(mock.beaconConversations.size, 0);
	} finally { held.resolve(); restored.resolve(); await stop(); }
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

for (const invalidation of ['editor', 'PDF', 'disposed view', 'page access', 'mode', 'conversation', 'root', 'before focus'] as const) {
	test('first selection is rechecked after open: ' + invalidation, async () => {
		const { native, start, stop } = setup();
		const entered = gate(), held = gate();
		let valid = true;
		mock.window.activeTextEditor = { document: { uri: mock.Uri.file('selected.cpp'), isClosed: false, getText: () => 'stale' }, selection: { isEmpty: false } };
		mock.extensions.getExtension = () => ({ activate: async () => ({ captureSelection: async () => ({ uri: mock.Uri.file('test.pdf').toString(), contents: 'stale PDF', isCurrent: () => valid }) }) });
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
			const selection = execute(invalidation === 'PDF' ? 'becoder.beacon.askPdfSelection' : 'becoder.beacon.askSelection');
			await entered.promise;
			const id = mock.beaconContext.activeId;
			if (invalidation === 'editor' || invalidation === 'before focus') { mock.window.activeTextEditor = undefined; }
			if (invalidation === 'PDF' || invalidation === 'page access') { valid = false; }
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
