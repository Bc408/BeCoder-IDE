/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Menu } from 'electron';
import { EventEmitter } from 'events';
import * as sinon from 'sinon';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ChannelClient, ChannelServer, ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { IBrowserSelectionRequest, IBrowserViewService } from '../../common/browserView.js';
import { BrowserViewMainService } from '../../electron-main/browserViewMainService.js';

suite('Browser selection native menu', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function fixture() {
		const frame = { url: 'https://en.cppreference.com/w/cpp/algorithm/lower_bound', origin: 'https://en.cppreference.com', detached: false, isDestroyed: () => false, frames: [] as unknown[] };
		const state = { visible: true, loading: false, destroyed: false, title: 'std::lower_bound - cppreference.com', successful: true };
		const contents = Object.assign(new EventEmitter(), {
			mainFrame: frame, getURL: () => frame.url, getTitle: () => state.title, isDestroyed: () => state.destroyed, isLoading: () => state.loading,
			navigationHistory: { canGoBack: () => false, canGoForward: () => false }
		});
		const child = { webContents: contents, getVisible: () => state.visible, getBounds: () => ({ x: 0, y: 0, width: 500, height: 300 }) };
		const win = Object.assign(new EventEmitter(), { id: 41, isVisible: () => true, isMinimized: () => false, isDestroyed: () => false, contentView: { children: [child] } });
		const closed = store.add(new Emitter<void>());
		const visibility = store.add(new Emitter<{ visible: boolean }>());
		const dialog = store.add(new Emitter<void>());
		const view = {
			id: 'tab', owner: { mainWindowId: win.id }, webContents: contents, getWebContentsView: () => child, getElectronWindow: () => win,
			get hasSuccessfulDocument() { return state.successful; },
			get session(): never { throw new Error('selection must not touch browser sessions'); },
			dialogs: { pendingDialog: undefined as unknown, onDidChangeDialog: dialog.event }, onDidChangeVisibility: visibility.event,
			onDidNavigate: Event.None, onDidChangeLoadingState: Event.None, onDidChangeTitle: Event.None, onDidClose: closed.event, dispose() { closed.fire(); }
		};
		const service = store.add(new BrowserViewMainService({} as never, {} as never, { getWindowById: () => ({ win }) } as never, {} as never, {} as never, {} as never, {} as never));
		service['browserViews'].set(view.id, view as never);
		const requests: IBrowserSelectionRequest[] = [];
		const invalid: string[] = [];
		const bind = (windowId = win.id) => store.add(service.onDynamicDidRequestBrowserSelection({ windowId, viewId: view.id })(e => requests.push(e)));
		const popup = sinon.stub(Menu.prototype, 'popup');
		store.add({ dispose: () => popup.restore() });
		const open = async (overrides = {}) => {
			const params = {
				pageURL: frame.url, frameURL: '', frame, x: 24, y: 15, mediaType: 'none', formControlType: 'none', isEditable: false,
				selectionText: '  selected text\n', selectionRect: { x: 20, y: 10, width: 90, height: 18 }, editFlags: { canCopy: true }, ...overrides
			};
			await service['showContextMenu'](view as never, params as never);
			const menu = popup.lastCall.thisValue as Menu;
			const items = menu.items.filter(item => item.label === 'Ask Beacon' || item.label === 'Translate Selection');
			const close = popup.lastCall.args[0]?.callback;
			return { items, menu, params, cancel: () => close?.() };
		};
		return { state, frame, contents, view, win, service, requests, invalid, bind, open, visibility, dialog };
	}

	test('only a bound visible editor can request actions; preserve native menus', async () => {
		const f = fixture();
		assert.strictEqual((await f.open()).items.length, 0);
		f.bind(42);
		assert.strictEqual((await f.open()).items.length, 0);
		f.bind();
		const normal = await f.open({ linkURL: 'https://example.org/link' });
		assert.deepStrictEqual(normal.items.map(item => item.label), ['Ask Beacon', 'Translate Selection']);
		assert.ok(normal.menu.items.some(item => item.role === 'copy'));
		assert.ok(normal.menu.items.some(item => item.label === 'Copy Link'));
		const edit = await f.open({ isEditable: true });
		assert.deepStrictEqual(edit.menu.items.filter(item => item.role).map(item => item.role), ['cut', 'copy', 'paste', 'pasteandmatchstyle', 'selectall']);
		assert.strictEqual(edit.items.length, 0);
		assert.ok((await f.open({ selectionText: '' })).menu.items.some(item => item.label === 'Reload'));
	});

	test('other window cannot consume or release; freeze only native selection, consume once', async () => {
		const f = fixture(); f.bind();
		const menu = await f.open();
		menu.params.selectionText = 'replacement';
		menu.items[1].click(); menu.cancel(); menu.items[0].click();
		const id = f.requests[0].id;
		assert.deepStrictEqual(f.requests, [{ id, windowId: 41, viewId: 'tab', action: 'translate' }]);
		assert.strictEqual(await f.service.takeBrowserSelection(42, id), undefined);
		await f.service.releaseBrowserSelection(42, id);
		const result = await f.service.takeBrowserSelection(41, id);
		assert.ok(result && Number.isSafeInteger(result.revision));
		assert.deepStrictEqual(result, { text: '  selected text\n', viewId: 'tab', revision: result.revision });
		assert.strictEqual(await f.service.takeBrowserSelection(41, id), undefined);
		await f.service.releaseBrowserSelection(41, id);
	});

	test('reload same URL before click, menu cancellation and rebinding do not resurrect a capture', async () => {
		const f = fixture(); const binding = f.bind();
		const stale = await f.open();
		f.contents.emit('did-start-navigation', { isMainFrame: true, url: f.frame.url });
		stale.items[0].click();
		const canceled = await f.open(); canceled.cancel(); canceled.items[0].click();
		const unbound = await f.open(); binding.dispose(); f.bind(); unbound.items[0].click();
		assert.deepStrictEqual(f.requests, []);
	});

	test('invalidates before and after take; release removes only its own revision watcher', async () => {
		const f = fixture(); f.bind();
		store.add(f.service.onDynamicDidInvalidateBrowserSelection(41)(e => f.invalid.push(e.id)));
		store.add(f.service.onDynamicDidInvalidateBrowserSelection(42)(() => assert.fail('wrong owner')));
		for (let i = 0; i < 3; i++) { (await f.open()).items[0].click(); }
		const [a, b, c] = f.requests;
		assert.ok(await f.service.takeBrowserSelection(41, a.id));
		await f.service.releaseBrowserSelection(41, b.id);
		f.contents.emit('did-start-navigation', { isMainFrame: true, url: f.frame.url });
		assert.deepStrictEqual(f.invalid, [a.id, c.id]);
		assert.strictEqual(await f.service.takeBrowserSelection(41, c.id), undefined);
	});

	test('dynamic IPC delivers only to the owning subscription and never replays on rebind', async () => {
		const f = fixture();
		const outgoing = store.add(new Emitter<VSBuffer>());
		const incoming = store.add(new Emitter<VSBuffer>());
		const client = store.add(new ChannelClient({ send: data => outgoing.fire(data), onMessage: incoming.event }));
		const server = store.add(new ChannelServer({ send: data => incoming.fire(data), onMessage: outgoing.event }, undefined));
		server.registerChannel('browser', ProxyChannel.fromService(f.service, store.add(new DisposableStore())));
		const service = ProxyChannel.toService<IBrowserViewService>(client.getChannel('browser'));
		const subscribe = (windowId: number) => store.add(service.onDynamicDidRequestBrowserSelection({ windowId, viewId: 'tab' })(e => f.requests.push(e)));
		subscribe(42);
		store.add(service.onDynamicDidInvalidateBrowserSelection(41)(e => f.invalid.push(e.id)));
		const first = subscribe(41);
		(await f.open()).items[0].click();
		assert.strictEqual(f.requests.length, 1);
		const { id } = f.requests[0];
		first.dispose();
		assert.deepStrictEqual(f.invalid, [id]);
		subscribe(41);
		assert.strictEqual(await service.takeBrowserSelection(41, id), undefined);
		assert.strictEqual(f.requests.length, 1);
		(await f.open()).items[1].click();
		const fresh = f.requests[1].id;
		assert.notStrictEqual(fresh, id);
		assert.strictEqual((await service.takeBrowserSelection(41, fresh))?.text, '  selected text\n');
		await service.releaseBrowserSelection(41, fresh);
	});

	test('closing, minimization and hiding the host retire old captures', async () => {
		const f = fixture(); f.bind();
		for (const action of [() => f.win.emit('minimize'), () => f.win.emit('hide'), () => f.view.dispose()]) {
			(await f.open()).items[0].click();
			action();
			assert.strictEqual(await f.service.takeBrowserSelection(41, f.requests.at(-1)!.id), undefined);
		}
		assert.strictEqual((await f.open()).items.length, 0);
	});

	test('no editable, password, form, media, blank, uncopyable, invisible or mismatched frame selection', async () => {
		const f = fixture(); f.bind();
		for (const params of [
			{ isEditable: true }, { isEditable: undefined }, { formControlType: 'input-password' }, { formControlType: 'input-text' },
			{ formControlType: undefined }, { mediaType: 'image' }, { selectionText: ' \n ' }, { editFlags: { canCopy: false } },
			{ frame: null }, { frame: { ...f.frame } }, { frameURL: 'https://example.org/' }, { pageURL: 'https://example.org/' },
			{ selectionRect: { x: 0, y: 0, width: 0, height: 0 } }, { x: -1 }
		]) { assert.strictEqual((await f.open(params)).items.length, 0, JSON.stringify(params)); }
		for (const state of [{ visible: false }, { loading: true }, { successful: false }, { title: 'Just a moment...' }, { title: '请稍候…' }, { title: 'Sign in' }, { title: 'std::upper_bound - cppreference.com' }]) {
			const before = { ...f.state }; Object.assign(f.state, state);
			assert.strictEqual((await f.open()).items.length, 0);
			Object.assign(f.state, before);
		}
		f.view.dialogs.pendingDialog = { type: 'login' };
		assert.strictEqual((await f.open()).items.length, 0);
		f.view.dialogs.pendingDialog = undefined;
		f.frame.frames.push({});
		assert.strictEqual((await f.open()).items.length, 0);
	});

	test('no login, verification, records, unknown pages or credentials even with a normal-looking title', async () => {
		const f = fixture(); f.bind();
		for (const url of ['https://www.luogu.com.cn/auth/login', 'https://www.luogu.com.cn/record/123', 'https://codeforces.com/enter', 'https://example.org/article', 'https://en.cppreference.com/w/cpp/login/lower_bound', 'https://user@en.cppreference.com/w/cpp/algorithm/lower_bound', `${f.frame.url}?verify`, `${f.frame.url}#login`, 'file:///notes.txt']) {
			Object.assign(f.frame, { url, origin: new URL(url).origin });
			assert.strictEqual((await f.open()).items.length, 0, url);
		}
	});

	test('recheck visibility, dialogs, live frame, owner and destruction after click', async () => {
		const f = fixture(); f.bind();
		for (const invalidate of [() => f.visibility.fire({ visible: false }), () => f.dialog.fire(), () => { f.frame.detached = true; }, () => { f.view.owner.mainWindowId = 12; }, () => { f.state.destroyed = true; }]) {
			(await f.open()).items[0].click();
			invalidate();
			assert.strictEqual(await f.service.takeBrowserSelection(41, f.requests.at(-1)!.id), undefined);
			f.frame.detached = false; f.view.owner.mainWindowId = 41;
		}
	});
});
