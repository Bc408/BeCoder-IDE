/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout } from '../../../base/common/async.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { browserViewIsolatedWorldId, type BrowserSelectionMenuAction, type IBrowserQuoteBlock, type IBrowserSelectionMenu, type IBrowserSelectionOwner, type IBrowserSelectionRequest } from '../common/browserView.js';
import type { BrowserView } from './browserView.js';

interface IBinding {
	readonly view: BrowserView;
	readonly windowId: number;
	readonly win: Electron.BrowserWindow;
	readonly requests: Emitter<IBrowserSelectionRequest>;
	readonly menus: Emitter<IBrowserSelectionMenu>;
	menu?: { id: string; resolve(action?: BrowserSelectionMenuAction): void };
	revision: number;
	cancelMenu?: () => void;
}

async function readQuote(view: BrowserView, original: string): Promise<{ text: string; blocks?: readonly IBrowserQuoteBlock[] }> {
	try {
		const result = await raceTimeout(view.webContents.executeJavaScriptInIsolatedWorld(browserViewIsolatedWorldId, [{ code: 'window.browserViewAPI?.getQuote?.()' }]), 500);
		if (typeof result?.plain === 'string' && result.plain.replace(/\r\n/g, '\n') === original.replace(/\r\n/g, '\n')
			&& typeof result.text === 'string' && result.text.trim() && Array.isArray(result.blocks)) {
			return { text: result.text, blocks: result.blocks };
		}
	} catch { /* A missing or retired preload leaves the native selection intact. */ }
	return { text: original };
}

interface ISelection {
	readonly binding: IBinding;
	readonly current: () => boolean;
	quote?: Promise<{ text: string; blocks?: readonly IBrowserQuoteBlock[] }>;
	text: string | undefined;
}

// Filter familiar sensitive routes and interstitial titles, including SPA fragments.
// This is a UI precaution, not a page classifier: only an explicit user selection may leave the view.
function isReadingPage(url: string, title: string): boolean {
	const page = new URL(url);
	if ((page.protocol !== 'https:' && page.protocol !== 'http:') || page.username || page.password || !title.trim()) {
		return false;
	}
	const route = decodeURIComponent(`${page.hostname}${page.pathname}${page.search}${page.hash}`);
	if (/(?:^|[^a-z0-9])(?:auth|oauth2?|authorize|login|log-in|signin|sign-in|signup|sign-up|register|enter|logout|password|captcha|challenge|verify|verification|submissions?|submit|records?|judgement|verdict|results?)(?:$|[^a-z0-9])/i.test(route)) {
		return false;
	}
	return !/\b(?:just a moment|checking your browser|verify (?:you are|that you are|your identity)|security verification|attention required|sign[ -]?in|log[ -]?in|captcha|access denied)\b|请稍候|请稍等|人机验证|安全验证|登录|登入|评测记录/i.test(title);
}

/** A live editor subscription is the authority to show a menu, not a browser session. */
export class BrowserSelections extends Disposable {
	private readonly bindings = this._register(new DisposableMap<string, IBinding & DisposableStore>());
	private readonly pending = new Map<string, ISelection>();
	private readonly invalidated = this._register(new Emitter<{ windowId: number; id: string }>());
	readonly onDidInvalidate = this.invalidated.event;

	constructor(
		private readonly findView: (id: string) => BrowserView | undefined,
		private readonly findWindow: (windowId: number) => Electron.BrowserWindow | null | undefined
	) { super(); }

	subscribe({ windowId, viewId }: IBrowserSelectionOwner): Event<IBrowserSelectionRequest> {
		return (listener, thisArgs, disposables) => {
			const view = this.findView(viewId);
			const win = this.findWindow(windowId);
			if (!win || win.isDestroyed() || !view || view.owner.mainWindowId !== windowId || this.bindings.has(viewId) || view.webContents.isDestroyed()) {
				return Disposable.None;
			}
			const store = new DisposableStore();
			const requests = store.add(new Emitter<IBrowserSelectionRequest>());
			const menus = store.add(new Emitter<IBrowserSelectionMenu>());
			const binding = Object.assign(store, { view, win, windowId, requests, menus, revision: 0 });
			this.bindings.set(viewId, binding);
			const invalidate = () => this.invalidate(view);
			const detach = () => {
				if (this.bindings.get(viewId) === binding) { this.bindings.deleteAndDispose(viewId); }
			};
			store.add(toDisposable(invalidate));
			store.add(view.onDidClose(detach));
			store.add(Event.fromNodeEventEmitter(win, 'minimize')(invalidate));
			store.add(Event.fromNodeEventEmitter(win, 'hide')(invalidate));
			store.add(view.onDidNavigate(invalidate));
			// A workbench menu temporarily occludes the native view. Already dispatched
			// requests still expire; only the menu handle can survive until it is visible again.
			store.add(view.onDidChangeVisibility(() => this.invalidate(view, true)));
			store.add(view.onDidChangeLoadingState(e => { if (e.loading || e.error) { invalidate(); } }));
			store.add(view.onDidChangeTitle(invalidate));
			store.add(view.dialogs.onDidChangeDialog(invalidate));
			store.add(Event.fromNodeEventEmitter(view.webContents, 'did-start-navigation')(invalidate));
			store.add(Event.fromNodeEventEmitter(view.webContents, 'render-process-gone')(invalidate));
			store.add(requests.event(listener, thisArgs));
			const subscription = toDisposable(detach);
			if (Array.isArray(disposables)) { disposables.push(subscription); } else { disposables?.add(subscription); }
			return subscription;
		};
	}

	subscribeMenu({ windowId, viewId }: IBrowserSelectionOwner): Event<IBrowserSelectionMenu> {
		return (listener, thisArgs, disposables) => {
			const binding = this.bindings.get(viewId);
			if (!binding || binding.windowId !== windowId || binding.menus.hasListeners()) { return Disposable.None; }
			return binding.menus.event(listener, thisArgs, disposables);
		};
	}

	resolveMenu({ windowId, viewId }: IBrowserSelectionOwner, id: string, action?: BrowserSelectionMenuAction): void {
		const binding = this.bindings.get(viewId);
		if (binding?.windowId === windowId && binding.menu?.id === id) { binding.menu.resolve(action); }
	}

	invalidate(view: BrowserView, occlusion = false): void {
		const binding = this.bindings.get(view.id);
		if (binding?.view !== view) { return; }
		if (!occlusion || !binding.menu) {
			binding.revision++;
			binding.cancelMenu?.();
		}
		for (const [id, selection] of this.pending) {
			if (selection.binding === binding) {
				this.pending.delete(id);
				this.invalidated.fire({ windowId: binding.windowId, id });
			}
		}
	}

	capture(view: BrowserView, params: Electron.ContextMenuParams) {
		const binding = this.bindings.get(view.id);
		if (binding?.view !== view) { return undefined; }
		binding.cancelMenu?.();
		const { windowId, revision } = binding;
		const { frame, frameURL, pageURL, selectionRect, x, y } = params;
		if (!frame || (frameURL !== '' && frameURL !== pageURL) || params.isEditable !== false || params.formControlType !== 'none'
			|| params.mediaType !== 'none' || params.editFlags?.canCopy !== true || !(selectionRect?.width > 0 && selectionRect.height > 0)
			|| typeof params.selectionText !== 'string' || !params.selectionText.trim()) { return undefined; }

		const current = () => {
			try {
				const win = view.getElectronWindow();
				const child = view.getWebContentsView();
				const contents = view.webContents;
				if (this.bindings.get(view.id) !== binding || this.findView(view.id) !== view || binding.revision !== revision || view.owner.mainWindowId !== windowId
					|| win !== binding.win || this.findWindow(windowId) !== win || win.isDestroyed() || !win.isVisible() || win.isMinimized()
					|| !child.getVisible() || !win.contentView.children.includes(child) || child.webContents !== contents
					|| contents.isDestroyed() || contents.isLoading() || !view.hasSuccessfulDocument || view.dialogs.pendingDialog
					|| frame.isDestroyed() || frame.detached || frame !== contents.mainFrame
					|| pageURL !== contents.getURL() || frame.url !== pageURL || !isReadingPage(pageURL, contents.getTitle()) || frame.origin !== new URL(pageURL).origin) {
					return false;
				}
				const bounds = child.getBounds();
				return x >= 0 && y >= 0 && x < bounds.width && y < bounds.height;
			} catch {
				// Electron can retire a frame while the native popup is open.
				return false;
			}
		};
		if (!current()) { return undefined; }
		let text: string | undefined = params.selectionText;
		const cancel = () => {
			text = undefined;
			if (binding.cancelMenu === cancel) { binding.cancelMenu = undefined; binding.menu = undefined; }
		};
		binding.cancelMenu = cancel;
		const request = (action: IBrowserSelectionRequest['action']) => {
			const selected = text;
			cancel();
			if (!selected || !current()) { return; }
			const id = generateUuid();
			this.pending.set(id, { binding, current, text: selected, quote: action === 'quote' ? readQuote(view, selected) : undefined });
			binding.requests.fire({ windowId, viewId: view.id, action, id });
		};
		return {
			cancel, request,
			showMenu: () => {
				if (!binding.menus.hasListeners() || !text || !current()) { return false; }
				const id = generateUuid();
				const bounds = view.getWebContentsView().getBounds();
				binding.menu = { id, resolve: action => {
					if (action === 'quote' || action === 'translate') { request(action); return; }
					cancel();
					if (action === 'copy' && current()) { view.webContents.copy(); }
				} };
				binding.menus.fire({ windowId, viewId: view.id, id, x: bounds.x + x, y: bounds.y + y });
				return true;
			}
		};
	}

	async take(windowId: number, id: string) {
		const selection = this.pending.get(id);
		if (!selection || selection.binding.windowId !== windowId || selection.text === undefined) { return undefined; }
		if (!selection.current()) {
			this.pending.delete(id);
			return undefined;
		}
		const { text, binding, quote } = selection;
		selection.text = undefined; // Keep only invalidation until draft/translation acceptance.
		selection.quote = undefined;
		const material = quote ? await quote : { text };
		if (this.pending.get(id) !== selection || !selection.current()) { return undefined; }
		return { ...material, viewId: binding.view.id, revision: binding.revision };
	}

	release(windowId: number, id: string): void {
		if (this.pending.get(id)?.binding.windowId === windowId) { this.pending.delete(id); }
	}
}
