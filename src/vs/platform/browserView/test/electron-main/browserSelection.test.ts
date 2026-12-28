/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { BrowserWindow, Menu, nativeImage, WebContentsView } from 'electron';
import { EventEmitter } from 'events';
import * as sinon from 'sinon';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { FileAccess } from '../../../../base/common/network.js';
import { ChannelClient, ChannelServer, ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { IBrowserSelectionRequest, IBrowserViewService } from '../../common/browserView.js';
import { BrowserView } from '../../electron-main/browserView.js';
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
		const paramsFor = (overrides = {}) => ({
			pageURL: frame.url, frameURL: '', frame, x: 24, y: 15, mediaType: 'none', formControlType: 'none', isEditable: false,
			selectionText: '  selected text\n', selectionRect: { x: 20, y: 10, width: 90, height: 18 }, editFlags: { canCopy: true }, ...overrides
		});
		const open = async (overrides = {}) => {
			const params = paramsFor(overrides);
			await service['showContextMenu'](view as never, params as never);
			const menu = popup.lastCall.thisValue as Menu;
			const items = menu.items.filter(item => item.label === 'Ask about Quote' || item.label === 'Translate Selection');
			const close = popup.lastCall.args[0]?.callback;
			return { items, menu, params, cancel: () => close?.() };
		};
		return { state, frame, contents, view, win, service, requests, invalid, bind, open, paramsFor, visibility, dialog };
	}

	test('wheel scrolling updates the hidden page bitmap without exposing its native view', async function () {
		this.timeout(8000);
		const host = new BrowserWindow({ show: false, opacity: 0, skipTaskbar: true, focusable: false });
		const view = new WebContentsView({ webPreferences: {
			preload: FileAccess.asFileUri('vs/platform/browserView/electron-browser/preload-browserView.js').fsPath, sandbox: true, contextIsolation: true
		} });
		const contents = view.webContents;
		try {
			host.contentView.addChildView(view);
			host.showInactive();
			view.setBounds({ x: 0, y: 0, width: 320, height: 200 });
			await contents.loadURL('data:text/html,' + encodeURIComponent('<!doctype html><body style="margin:0;background:blue"><div style="height:100vh;background:red"></div><div style="height:150vh"></div>'));
			await contents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
			const first = await contents.capturePage();
			assert.ok(first.toBitmap()[2] > 200, 'first screen is red');
			view.setVisible(false);
			const throttled = contents.getBackgroundThrottling();
			const owner = { webContents: contents, hasSuccessfulDocument: true, dialogs: {} } as unknown as BrowserView;
			const scroll = (dy: number) => BrowserView.prototype.scrollBehindPanel.call(owner, contents.getURL(), 0.5, 0.5, 0, dy);
			for (let i = 0; i < 8; i++) {
				const frame = await scroll(220);
				assert.ok(frame);
				assert.ok(await contents.executeJavaScript('scrollY >= innerHeight'));
				assert.ok(nativeImage.createFromBuffer(Buffer.from(frame.buffer)).toBitmap()[0] > 200, 'second screen is blue');
				assert.strictEqual(view.getVisible(), false);
				const back = await scroll(-220);
				assert.ok(back && nativeImage.createFromBuffer(Buffer.from(back.buffer)).toBitmap()[2] > 200, 'scroll back to red');
			}
			assert.strictEqual(await scroll(-220), undefined);
			await contents.executeJavaScript(`addEventListener('scroll', () => history.replaceState(null, '', '#section'), { once: true })`);
			await scroll(220);
			assert.ok(contents.getURL().endsWith('#section'));
			const refreshed = await scroll(0);
			assert.ok(refreshed && nativeImage.createFromBuffer(Buffer.from(refreshed.buffer)).toBitmap()[0] > 200, 'refresh the new anchor without moving');
			await scroll(-220);
			await contents.executeJavaScript(`document.body.innerHTML = '<div id="box" style="height:100vh;overflow:auto"><div style="height:300vh"></div></div><div style="height:150vh"></div>'`);
			await scroll(80);
			assert.deepStrictEqual(await contents.executeJavaScript('[document.getElementById("box").scrollTop, scrollY]'), [80, 0]);
			assert.strictEqual(contents.getBackgroundThrottling(), throttled);
			assert.strictEqual(view.getVisible(), false);
		} finally {
			contents.close();
			host.destroy();
		}
	});

	test('an isolated quote keeps heading, inline and display math, literal code and selection boundaries', async () => {
		const window = new BrowserWindow({ show: false, webPreferences: {
			preload: FileAccess.asFileUri('vs/platform/browserView/electron-browser/preload-browserView.js').fsPath, sandbox: true, contextIsolation: true
		} });
		try {
			const html = String.raw`<p>outside</p><article><h2>Proof</h2><p>For <mjx-container><mjx-math aria-hidden="true" data-latex="a_i">ai</mjx-math><mjx-assistive-mml style="user-select:none">duplicate</mjx-assistive-mml></mjx-container> and <span class="katex"><span class="katex-mathml" style="display:none"><annotation encoding="application/x-tex">b_j</annotation></span><span class="katex-html">bj</span></span>.</p><mjx-container display="true"><mjx-math data-latex="\sum_{i=1}^k a_i">sum</mjx-math></mjx-container><pre>  a\(x\)
  b
</pre><p>After</p><span hidden>secret</span></article><p>outside</p><section><h2>Example</h2><table><tr><td>1</td><td>23</td></tr></table></section><pre id="lines"><div>// test</div><div>foo();</div></pre>`;
			await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
			const read = (selector: string) => window.webContents.executeJavaScriptInIsolatedWorld(999, [{ code: `(() => {
				getSelection().selectAllChildren(document.querySelector('${selector}'));
				return window.browserViewAPI.getQuote?.() ?? { text: getSelection().toString() };
			})()` }]);
			const quote = await read('article');
			assert.match((await read('section')).text, /1\t23/);
			assert.match((await read('#lines')).text, /\/\/ test\nfoo\(\);/);
			assert.strictEqual(quote.text, 'Proof\n\nFor \\(a_i\\) and \\(b_j\\).\n\n\\[\\sum_{i=1}^k a_i\\]\n\n  a\\(x\\)\n  b\n\nAfter');
			assert.deepStrictEqual(quote.blocks.map((b: { kind: string; start: number; end: number }) => [b.kind, quote.text.slice(b.start, b.end)]), [['heading', 'Proof'], ['code', '  a\\(x\\)\n  b\n']]);
			assert.strictEqual((await read('article p')).text, 'For \\(a_i\\) and \\(b_j\\).');
			assert.strictEqual(await window.webContents.executeJavaScript('typeof window.browserViewAPI'), 'undefined');
		} finally { window.destroy(); }
	});

	test('only quote reads matching source text and a delayed read cannot survive navigation', async () => {
		const f = fixture(); f.bind();
		const selectionText = 'Proof\r\nai';
		const result = { plain: 'Proof\nai', text: 'Proof\n\n\\(a_i\\)', blocks: [{ kind: 'heading', start: 0, end: 5 }] };
		const read = sinon.stub().resolves(result);
		Object.assign(f.contents, { executeJavaScriptInIsolatedWorld: read });
		const take = async (action: number, text = selectionText) => {
			(await f.open({ selectionText: text })).items[action].click();
			return f.service.takeBrowserSelection(41, f.requests.at(-1)!.id);
		};
		assert.strictEqual((await take(1))?.text, selectionText);
		assert.ok(read.notCalled);
		const quote = await take(0);
		assert.deepStrictEqual([quote?.text, quote?.blocks], [result.text, result.blocks]);
		assert.strictEqual((await take(0, 'different'))?.text, 'different');
		const pending = Promise.withResolvers<typeof result>();
		read.returns(pending.promise);
		const delayed = await f.open({ selectionText });
		delayed.items[0].click();
		const stale = f.service.takeBrowserSelection(41, f.requests.at(-1)!.id);
		f.contents.emit('did-start-navigation', { isMainFrame: true, url: f.frame.url });
		pending.resolve(result);
		assert.strictEqual(await stale, undefined);
	});

	test('only a bound visible editor can request actions; preserve native menus', async () => {
		const f = fixture();
		assert.strictEqual((await f.open()).items.length, 0);
		f.bind(42);
		assert.strictEqual((await f.open()).items.length, 0);
		f.bind();
		const normal = await f.open({ linkURL: 'https://example.org/link' });
		assert.deepStrictEqual(normal.items.map(item => item.label), ['Ask about Quote', 'Translate Selection']);
		assert.ok(normal.menu.items.some(item => item.role === 'copy'));
		assert.ok(normal.menu.items.some(item => item.label === 'Copy Link'));
		const edit = await f.open({ isEditable: true });
		assert.deepStrictEqual(edit.menu.items.filter(item => item.role).map(item => item.role), ['cut', 'copy', 'paste', 'pasteandmatchstyle', 'selectall']);
		assert.strictEqual(edit.items.length, 0);
		assert.ok((await f.open({ selectionText: '' })).menu.items.some(item => item.label === 'Reload'));
	});

	test('native page, link, image and selection menus have no inspection action or empty groups', async () => {
		const f = fixture(); f.bind();
		for (const overrides of [{}, { selectionText: '' }, { isEditable: true }, { linkURL: 'https://example.org' }, { hasImageContents: true, srcURL: 'https://example.org/image.png' }]) {
			const { menu } = await f.open(overrides);
			assert.ok(!menu.items.some(item => item.label === 'Inspect'));
			assert.notStrictEqual(menu.items.at(-1)?.type, 'separator');
			assert.ok(!menu.items.some((item, index) => item.type === 'separator' && (!index || menu.items[index - 1].type === 'separator')));
		}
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
		for (const state of [{ visible: false }, { loading: true }, { successful: false }, { title: 'Just a moment...' }, { title: '请稍候…' }, { title: 'Sign in' }]) {
			const before = { ...f.state }; Object.assign(f.state, state);
			assert.strictEqual((await f.open()).items.length, 0);
			Object.assign(f.state, before);
		}
		f.view.dialogs.pendingDialog = { type: 'login' };
		assert.strictEqual((await f.open()).items.length, 0);
		f.view.dialogs.pendingDialog = undefined;
		f.frame.frames.push({});
		assert.strictEqual((await f.open()).items.length, 2);
		assert.strictEqual((await f.open({ frame: f.frame.frames[0] })).items.length, 0);
	});

	test('workbench menu contains only an anchor and token; restore visibility before resolving once', async () => {
		const f = fixture(); f.bind();
		const owner = { windowId: 41, viewId: 'tab' };
		const menus: { id: string }[] = [];
		store.add(f.service.onDynamicDidRequestBrowserSelectionMenu(owner)(menu => menus.push(menu)));
		const open = async () => {
			await f.service['showContextMenu'](f.view as never, f.paramsFor() as never);
			return menus.at(-1)!;
		};
		const first = await open();
		assert.deepStrictEqual(first, { ...owner, x: 24, y: 15, id: first.id });
		await f.service.resolveBrowserSelectionMenu({ ...owner, windowId: 42 }, first.id, 'quote');
		assert.strictEqual(f.requests.length, 0);
		f.state.visible = false; f.visibility.fire({ visible: false });
		f.state.visible = true; f.visibility.fire({ visible: true });
		await f.service.resolveBrowserSelectionMenu(owner, first.id, 'translate');
		await f.service.resolveBrowserSelectionMenu(owner, first.id, 'quote');
		assert.deepStrictEqual(f.requests.map(r => r.action), ['translate']);
		assert.strictEqual((await f.service.takeBrowserSelection(41, f.requests[0].id))?.text, '  selected text\n');
		const stale = await open();
		f.contents.emit('did-start-navigation');
		await f.service.resolveBrowserSelectionMenu(owner, stale.id, 'quote');
		const cancelled = await open();
		await f.service.resolveBrowserSelectionMenu(owner, cancelled.id);
		await f.service.resolveBrowserSelectionMenu(owner, cancelled.id, 'translate');
		const hidden = await open();
		f.state.visible = false;
		await f.service.resolveBrowserSelectionMenu(owner, hidden.id, 'quote');
		assert.strictEqual(f.requests.length, 1);
	});

	test('ordinary documents and task pages expose the same two actions before copy', async () => {
		const f = fixture(); f.bind();
		for (const url of ['https://atcoder.jp/contests/abc490/tasks/abc490_a', 'https://example.org/article#section', 'http://localhost:8000/notes']) {
			Object.assign(f.frame, { url, origin: new URL(url).origin });
			f.state.title = 'A - Checkout for Merchandise';
			const { menu } = await f.open({ selectionText: 'merchandise' });
			assert.deepStrictEqual(menu.items.slice(0, 2).map(item => item.label), ['Ask about Quote', 'Translate Selection']);
			assert.strictEqual(menu.items[2].type, 'separator');
			assert.ok(menu.items.some(item => item.role === 'copy'));
		}
	});

	test('no login, verification, records, submissions or credentials even with a normal-looking title', async () => {
		const f = fixture(); f.bind();
		for (const url of ['https://www.luogu.com.cn/auth/login', 'https://www.luogu.com.cn/record/123', 'https://codeforces.com/enter', 'https://atcoder.jp/contests/abc490/submissions/123', 'https://example.org/%6Cogin', 'https://example.org/captcha', 'https://example.org/oauth/authorize', 'https://en.cppreference.com/w/cpp/login/lower_bound', 'https://user@en.cppreference.com/w/cpp/algorithm/lower_bound', `${f.frame.url}?verify`, `${f.frame.url}#login`, 'file:///notes.txt']) {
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
