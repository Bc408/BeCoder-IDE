/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { getZoomFactor } from '../../../../base/browser/browser.js';
import { Separator, toAction } from '../../../../base/common/actions.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { localize } from '../../../../nls.js';
import { BrowserSelectionMenuAction, IBrowserSelectionMenu, IBrowserSelectionRequest, IBrowserViewService, ipcBrowserViewChannelName } from '../../../../platform/browserView/common/browserView.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { BrowserEditorInput } from '../../browserView/common/browserEditorInput.js';
import type { IBrowserViewModel } from '../../browserView/common/browserView.js';

interface IPendingSelection {
	readonly request: IBrowserSelectionRequest;
	readonly current: () => boolean;
	intent?: number;
	claimed: boolean;
}

/** The native tab owns the text. Extension activation sees only a one-use id from this window. */
export class BeaconBrowserSelection extends Disposable {
	private readonly editors = this._register(new DisposableMap<BrowserEditorInput, DisposableStore>());
	private readonly pending = new Map<string, IPendingSelection>();

	constructor(
		private readonly windowId: number,
		private readonly browsers: IBrowserViewService,
		private readonly editorService: IEditorService,
		private readonly commands: ICommandService,
		private readonly menus?: IContextMenuService
	) {
		super();
		this._register(browsers.onDynamicDidInvalidateBrowserSelection(windowId)(e => {
			if (e.windowId === windowId) { this.invalidate(e.id); }
		}));
		this._register(editorService.onDidVisibleEditorsChange(() => this.syncEditors()));
		this.syncEditors();
	}

	private syncEditors(): void {
		const visible = this.editorService.visibleEditors;
		for (const input of this.editors.keys()) {
			if (!visible.includes(input)) { this.editors.deleteAndDispose(input); }
		}
		for (const input of visible) {
			if (!(input instanceof BrowserEditorInput) || input.isDisposed() || input.isTaskOnly || this.editors.has(input)) { continue; }
			const listeners = new DisposableStore();
			this.editors.set(input, listeners);
			const binding = listeners.add(new MutableDisposable<DisposableStore>());
			const bind = (model: IBrowserViewModel) => {
				binding.clear();
				if (model.id !== input.id || model.owner.mainWindowId !== this.windowId) { return; }
				const store = binding.value = new DisposableStore();
				const current = () => !store.isDisposed && !input.isDisposed() && input.model === model && model.visible && !model.loading
					&& !model.error && !model.certificateError && this.editorService.visibleEditors.includes(input);
				const invalidate = () => {
					for (const [id, entry] of this.pending) {
						if (entry.current === current) { this.invalidate(id); }
					}
				};
				store.add(toDisposable(invalidate));
				store.add(model.onWillNavigate(invalidate));
				store.add(model.onDidNavigate(invalidate));
				store.add(model.onDidChangeVisibility(e => { if (!e.visible) { invalidate(); } }));
				store.add(model.onWillDispose(() => binding.clear()));
				store.add(model.onDidClose(() => binding.clear()));
				store.add(this.browsers.onDynamicDidRequestBrowserSelection({ windowId: this.windowId, viewId: model.id })(request => {
					if (request.windowId === this.windowId && request.viewId === model.id && (request.action === 'quote' || request.action === 'translate')) {
						void this.dispatch(request, current);
					}
				}));
				if (this.menus) {
					const menu = store.add(new MutableDisposable<DisposableStore>());
					store.add(model.onWillNavigate(() => menu.clear()));
					store.add(model.onDidNavigate(() => menu.clear()));
					store.add(this.browsers.onDynamicDidRequestBrowserSelectionMenu({ windowId: this.windowId, viewId: model.id })(request => {
						if (request.windowId !== this.windowId || request.viewId !== model.id) { return; }
						menu.value = new DisposableStore();
						this.showMenu(request, model, current, menu.value);
					}));
				}
			};
			listeners.add(input.onWillDispose(() => this.editors.deleteAndDispose(input)));
			listeners.add(input.onDidResolveModel(bind));
			if (input.model) { bind(input.model); }
		}
	}

	private showMenu(request: IBrowserSelectionMenu, model: IBrowserViewModel, current: () => boolean, lifetime: DisposableStore): void {
		const { windowId, viewId, id, x, y } = request;
		let resolved = false;
		let chosen = false;
		const resolve = (action?: BrowserSelectionMenuAction) => {
			if (resolved) { return; }
			resolved = true;
			void this.browsers.resolveBrowserSelectionMenu({ windowId, viewId }, id, action).catch(() => { });
			lifetime.dispose();
		};
		lifetime.add(toDisposable(() => resolve()));
		if (!this.menus || !current()) { resolve(); return; }
		const choose = (action: BrowserSelectionMenuAction) => {
			if (resolved || chosen) { return; }
			chosen = true;
			// OverlayManager hides WebContentsView while the workbench menu covers it.
			// Do not force it visible or defer an action to a subsequent editor activation.
			if (model.visible) { resolve(current() ? action : undefined); return; }
			lifetime.add(model.onDidChangeVisibility(e => {
				if (e.visible) { resolve(current() ? action : undefined); }
			}));
			disposableTimeout(() => resolve(), 500, lifetime);
		};
		const zoom = getZoomFactor(mainWindow);
		this.menus.showContextMenu({
			getAnchor: () => ({ x: x / zoom, y: y / zoom }),
			getActions: () => [
				toAction({ id: 'becoder.browser.quote', label: localize('quote', 'Ask about Quote'), run: () => choose('quote') }),
				toAction({ id: 'becoder.browser.translate', label: localize('translate', 'Translate Selection'), run: () => choose('translate') }),
				new Separator(),
				toAction({ id: 'editor.action.clipboardCutAction', label: localize('cut', 'Cut'), enabled: false, run: () => { } }),
				toAction({ id: 'editor.action.clipboardCopyAction', label: localize('copy', 'Copy'), run: () => choose('copy') }),
				toAction({ id: 'editor.action.clipboardPasteAction', label: localize('paste', 'Paste'), enabled: false, run: () => { } })
			],
			skipTelemetry: true,
			onHide: cancelled => {
				if (resolved || chosen) { return; }
				if (cancelled) { resolve(); return; }
				// The native delegate calls onHide before invoking the chosen action.
				disposableTimeout(() => { if (!chosen) { resolve(); } }, 500, lifetime);
			}
		});
	}

	private async dispatch(request: IBrowserSelectionRequest, current: () => boolean): Promise<void> {
		const { id } = request;
		if (this.pending.has(id)) { return; }
		const entry: IPendingSelection = { request, current, claimed: false };
		this.pending.set(id, entry);
		try {
			if (!current()) { return; }
			const intent = await this.commands.executeCommand<number>('_becoder.beacon.auxiliary', { type: 'intent' });
			if (!intent || !Number.isSafeInteger(intent) || intent < 1 || this.pending.get(id) !== entry || !current()) { return; }
			entry.intent = intent;
			await this.commands.executeCommand('_becoder.beacon.browserSelection', id);
		} catch {
			// Activation can fail or the host may go away. Do not log material or retry.
		} finally {
			if (this.pending.get(id) === entry) { await this.release(id); }
		}
	}

	async take(id: unknown) {
		if (typeof id !== 'string') { return undefined; }
		const entry = this.pending.get(id);
		if (!entry?.intent || entry.claimed || !entry.current()) { return undefined; }
		entry.claimed = true;
		const result = await this.browsers.takeBrowserSelection(this.windowId, id);
		if (!result || result.viewId !== entry.request.viewId || !Number.isSafeInteger(result.revision) || this.pending.get(id) !== entry || !entry.current()) { return undefined; }
		return { text: result.text, ...(result.blocks?.length && { blocks: result.blocks }), action: entry.request.action, intent: entry.intent };
	}

	private invalidate(id: string): void {
		const entry = this.pending.get(id);
		if (!entry) { return; }
		if (entry.claimed) {
			void this.commands.executeCommand('_becoder.beacon.invalidateBrowserSelection', id).catch(() => { });
		}
		void this.release(id);
	}

	async release(id: unknown): Promise<void> {
		if (typeof id === 'string' && this.pending.delete(id)) {
			await this.browsers.releaseBrowserSelection(this.windowId, id).catch(() => { });
		}
	}
}

class BeaconBrowserSelectionContribution extends Disposable implements IWorkbenchContribution {
	constructor(
		@IMainProcessService main: IMainProcessService,
		@IEditorService editors: IEditorService,
		@ICommandService commands: ICommandService,
		@IContextMenuService menus: IContextMenuService
	) {
		super();
		const browsers = ProxyChannel.toService<IBrowserViewService>(main.getChannel(ipcBrowserViewChannelName));
		const bridge = this._register(new BeaconBrowserSelection(mainWindow.vscodeWindowId, browsers, editors, commands, menus));
		this._register(CommandsRegistry.registerCommand('_becoder.beacon.takeBrowserSelection', (_accessor, id: unknown) => bridge.take(id)));
		this._register(CommandsRegistry.registerCommand('_becoder.beacon.releaseBrowserSelection', (_accessor, id: unknown) => bridge.release(id)));
	}
}

registerWorkbenchContribution2('workbench.contrib.beaconBrowserSelection', BeaconBrowserSelectionContribution, WorkbenchPhase.BlockRestore);
