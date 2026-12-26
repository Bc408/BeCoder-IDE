/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { generateUuid } from '../../../base/common/uuid.js';
import type { IBrowserSelectionOwner, IBrowserSelectionRequest } from '../common/browserView.js';
import type { BrowserView } from './browserView.js';

interface IBinding {
	readonly view: BrowserView;
	readonly windowId: number;
	readonly win: Electron.BrowserWindow;
	readonly requests: Emitter<IBrowserSelectionRequest>;
	revision: number;
	cancelMenu?: () => void;
}

interface ISelection {
	readonly binding: IBinding;
	readonly current: () => boolean;
	text: string | undefined;
}

// A successful HTTP response and an ordinary-looking URL alone are insufficient:
// verification interstitials can be served at the original document URL. Only
// accept the documented C++ reference route with its matching article title.
function isReadingPage(url: string, title: string): boolean {
	const article = /^https:\/\/en\.cppreference\.com\/w\/cpp\/(?:algorithm|container)\/([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(url);
	return !!article && title === `std::${article[1]} - cppreference.com`;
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
			const binding = Object.assign(store, { view, win, windowId, requests, revision: 0 });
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
			store.add(view.onDidChangeVisibility(invalidate));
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

	invalidate(view: BrowserView): void {
		const binding = this.bindings.get(view.id);
		if (binding?.view !== view) { return; }
		binding.revision++;
		binding.cancelMenu?.();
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
					|| frame.isDestroyed() || frame.detached || frame !== contents.mainFrame || frame.frames.length !== 0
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
			if (binding.cancelMenu === cancel) { binding.cancelMenu = undefined; }
		};
		binding.cancelMenu = cancel;
		return {
			cancel,
			request: (action: IBrowserSelectionRequest['action']) => {
				const selected = text;
				cancel();
				if (!selected || !current()) { return; }
				const id = generateUuid();
				this.pending.set(id, { binding, current, text: selected });
				binding.requests.fire({ windowId, viewId: view.id, action, id });
			}
		};
	}

	take(windowId: number, id: string) {
		const selection = this.pending.get(id);
		if (!selection || selection.binding.windowId !== windowId || selection.text === undefined) { return undefined; }
		if (!selection.current()) {
			this.pending.delete(id);
			return undefined;
		}
		const { text, binding } = selection;
		selection.text = undefined; // Keep only invalidation until draft/translation acceptance.
		return { text, viewId: binding.view.id, revision: binding.revision };
	}

	release(windowId: number, id: string): void {
		if (this.pending.get(id)?.binding.windowId === windowId) { this.pending.delete(id); }
	}
}
