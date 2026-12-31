/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { DeferredPromise, disposableTimeout } from '../../../../base/common/async.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { Language } from '../../../../base/common/platform.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid, isUUID } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import { IWebviewElement, IWebviewService } from '../../webview/browser/webview.js';
import { asWebviewUri, webviewGenericCspSource } from '../../webview/common/webview.js';
import { BeaconAuxiliaryPanel, PanelLayout } from './beaconAuxiliaryPanel.js';

export const restoreBeaconAuxiliary = '_becoder.beacon.restoreAuxiliary';
const restoreEntry = 'status.beaconAuxiliary';
const actions = ['select', 'closeTab', 'retry', 'translatePlain', 'settings', 'dictionarySettings', 'retryDictionary'] as const;
export type BeaconAuxiliaryAction =
	| { type: 'ready' | 'dispose'; instance: string }
	| { type: typeof actions[number]; instance: string; tabId: string }
	| { type: 'captureSelection'; instance: string; tabId: string; revision: number; captureId: string; part: 'source' | 'card' | number; text: string }
	| { type: 'clearSelection'; instance: string; tabId: string }
	| { type: 'selectModel'; instance: string; tabId: string; index: number; modelRevision: number }
	| { type: 'selectWord'; instance: string; tabId: string; index: number; listRevision: number }
	| { type: 'regenerate'; instance: string; tabId: string; generation: number; index: number }
	| { type: 'stop'; instance: string; tabId: string; generation: number }
	| { type: 'draft' | 'send'; instance: string; tabId: string; text: string; draftRevision: number; wordIndex?: never; listRevision?: never }
	| { type: 'send'; instance: string; tabId: string; text: string; draftRevision: number; wordIndex: number; listRevision: number };

type WebviewMessage =
	| { type: 'windowState'; instance: string; maximized: boolean }
	| { type: 'minimized'; instance: string; value: boolean }
	| { type: 'focus'; instance: string }
	| { type: 'auxiliaryModels'; instance: string; revision: number; connection: Record<string, unknown> }
	| { type: 'auxiliaryView'; instance: string; revision: number; activeId: string; tabs: readonly Record<string, unknown>[]; blocked?: string };

interface Host {
	readonly contextKeys?: IContextKeyService;
	readonly extensions: Pick<IExtensionService, 'getExtension'>;
	readonly layout: PanelLayout;
	readonly webviews: Pick<IWebviewService, 'createWebviewElement'>;
	readonly statusbar: Pick<IStatusbarService, 'addEntry'>;
	hasFocus(): boolean;
	dispatch(action: BeaconAuxiliaryAction): void;
}

class Binding extends Disposable {
	readonly ready = new DeferredPromise<void>();
	readonly icon = this._register(new MutableDisposable<IStatusbarEntryAccessor>());
	readonly resources = this._register(new DisposableStore());
	panel?: BeaconAuxiliaryPanel;
	focusGrant = 0;
	projectedIntent = 0;
	webview?: IWebviewElement;
	revision = -1;
	modelsRevision = -1;
	tabs = new Set<string>();
	activeId = '';
	presented = false;
	intent = 0;
	constructor(readonly instance: string) { super(); }
}

function record(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
	return typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(value);
}

function natural(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function html(dist: URI, instance: string): string {
	const nonce = generateUuid();
	const root = asWebviewUri(dist);
	// The file+ host is a valid Webview URL but not a valid CSP host source.
	const cspSource = webviewGenericCspSource;
	const asset = (file: string) => URI.joinPath(root, file).toString();
	return `<!DOCTYPE html><html lang="${Language.value().startsWith('zh') ? 'zh-CN' : 'en'}"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' 'wasm-unsafe-eval'; worker-src blob:; connect-src ${cspSource}; style-src ${cspSource} 'unsafe-inline'; font-src ${cspSource}; img-src ${cspSource} data:;">
<link rel="stylesheet" href="${asset('beacon.css')}"></head><body data-surface="auxiliary" data-instance="${instance}"><div id="root"></div><script nonce="${nonce}" src="${asset('beacon.js')}"></script></body></html>`;
}

const selectionCommands = new Set([
	'becoder.beacon.quotePdfSelection', 'becoder.beacon.translatePdfSelection',
	'becoder.beacon.quoteProblemSelection', 'becoder.beacon.translateProblemSelection',
	'becoder.beacon.quoteReadingSelection', 'becoder.beacon.translateReadingSelection',
	'becoder.beacon.quoteAuxiliarySelection', 'becoder.beacon.translateAuxiliarySelection',
	'becoder.beacon.quoteSelection', 'becoder.beacon.translateAnswerSelection'
]);

export function registerBeaconSelectionIntents(commands: ICommandService, getHost: () => BeaconAuxiliaryWindow) {
	// onWillExecuteCommand runs after cold activation, when a newer click or edit
	// may already have superseded the original menu action.
	return (commands.onWillRequestCommand ?? commands.onWillExecuteCommand)(({ commandId, args }) => {
		if (!selectionCommands.has(commandId)) { return; }
		const context = args[0];
		if (record(context) && identifier(context.beCoderCaptureId)) {
			getHost().issueIntent(context.beCoderCaptureId);
		}
	});
}

/** One per workbench. No resource paths or HTML come from the Webview. */
export class BeaconAuxiliaryWindow extends Disposable {
	private binding?: Binding;
	private readonly closing = this._register(new MutableDisposable<Binding>());
	private sequence = 0;
	private currentIntent = 0;
	private restoreIntent = 0;
	private readonly issued = new Map<number, string | undefined>();

	constructor(private readonly host: Host) {
		super();
	}

	issueIntent(captureId?: string): number {
		// A source can abandon capture. Keep no unbounded history of unused tickets.
		if (this.issued.size >= 256) { this.issued.delete(this.issued.keys().next().value!); }
		const token = ++this.sequence;
		this.currentIntent = token;
		this.restoreIntent = this.binding?.icon.value ? token : 0;
		this.issued.set(token, captureId);
		return token;
	}

	invalidateIntent(): void { this.currentIntent = this.restoreIntent = 0; }

	// Focus can move to a native browser or back from its menu during dispatch.
	// Revoking keyboard focus must not strand a new task in the minimized panel.
	invalidateFocus(): void { this.currentIntent = 0; }

	async handle(input: unknown): Promise<number | void> {
		if (this._store.isDisposed || !record(input)) { throw new Error('beacon-auxiliary-invalid'); }
		const { instance, type, intent, captureId } = input;
		if (type === 'intent') {
			if (captureId === undefined) { return this.issueIntent(); }
			if (!identifier(captureId)) { return 0; }
			for (const [ticket, id] of this.issued) {
				if (id === captureId) {
					this.issued.set(ticket, undefined);
					return ticket;
				}
			}
			return 0;
		}
		if (type === 'current') {
			// A diagnostic can still be in workbench access checks when close revokes its ticket.
			// Reject it before the extension chooses a runtime. Loss of focus alone keeps the ticket.
			if (natural(intent) && intent > 0 && !this.issued.has(intent)) { throw new Error('beacon-auxiliary-intent'); }
			return intent === this.currentIntent || intent === this.restoreIntent ? intent : 0;
		}
		if (!identifier(instance)) { throw new Error('beacon-auxiliary-instance'); }
		switch (type) {
			case 'open':
				if (!natural(intent)) { throw new Error('beacon-auxiliary-intent'); }
				return this.present(instance, intent);
			case 'dispose': return this.disposeWindow(instance);
			case 'auxiliaryModels': {
				const binding = this.binding;
				const { revision, connection } = input;
				if (binding?.instance !== instance || !natural(revision) || !record(connection)) { return; }
				if (!natural(connection.revision) || !Array.isArray(connection.choices) || typeof connection.loading !== 'boolean') { return; }
				await binding.ready.p;
				if (this.binding !== binding || revision <= binding.modelsRevision) { return; }
				binding.modelsRevision = revision;
				// Settings updates must not consume a focus grant or replace the active task.
				const fields = ['provider', 'model', 'displayName', 'choices', 'revision', 'loading', 'capabilities'];
				const picker = Object.fromEntries(fields.filter(key => Object.hasOwn(connection, key)).map(key => [key, connection[key]]));
				return this.post(binding, { type, instance, revision, connection: picker });
			}
			case 'auxiliaryView': {
				const binding = this.binding;
				if (binding?.instance !== instance) { return; }
				const { revision, tabs, activeId, blocked } = input;
				if (!natural(revision) || !Array.isArray(tabs) || !identifier(activeId) || (blocked !== undefined && typeof blocked !== 'string')) { return; }
				const ids = new Set<string>();
				for (const tab of tabs) {
					if (!record(tab) || !identifier(tab.id) || ids.has(tab.id)) { return; }
					ids.add(tab.id);
				}
				if (!ids.has(activeId)) { return; }
				const { activeIntent } = input;
				await binding.ready.p;
				if (this.binding !== binding || revision <= binding.revision) { return; }
				binding.revision = revision;
				binding.tabs = ids;
				binding.activeId = activeId;
				// Window state and input focus belong to the workbench, not to a snapshot.
				await this.post(binding, { type, instance, revision, activeId, tabs, ...(blocked === undefined ? {} : { blocked }) });
				// A delayed older tab (even its first projection) cannot spend a newer focus grant.
				if (binding.revision === revision) { binding.projectedIntent = natural(activeIntent) ? activeIntent : 0; }
				return this.focusIfGranted(binding);
			}
		}
		throw new Error('beacon-auxiliary-invalid');
	}

	ensureWindow(instance: string): Promise<void> {
		if (this._store.isDisposed || !identifier(instance) || (this.binding && this.binding.instance !== instance)) {
			return Promise.reject(new Error('beacon-auxiliary-instance'));
		}
		if (!this.binding) {
			this.closing.clear();
			const binding = this.binding = new Binding(instance);
			const timeout = binding.resources.add(disposableTimeout(() => this.close(binding), 15000));
			void this.mount(binding).catch(() => this.close(binding));
			void binding.ready.p.then(() => timeout.dispose(), () => timeout.dispose());
		}
		return this.binding.ready.p;
	}

	private async mount(binding: Binding): Promise<void> {
		const extension = await this.host.extensions.getExtension('becoder.beacon');
		if (this.binding !== binding) { return; }
		if (!extension?.isBuiltin || extension.isUserBuiltin || !ExtensionIdentifier.equals(extension.identifier, 'becoder.beacon') || extension.extensionLocation.scheme !== Schemas.file) {
			throw new Error('beacon-auxiliary-extension');
		}
		const { resources, instance } = binding;
		const panel = binding.panel = resources.add(new BeaconAuxiliaryPanel(this.host.layout));
		const dist = URI.joinPath(extension.extensionLocation, 'dist');
		const webview = binding.webview = resources.add(this.host.webviews.createWebviewElement({
			providedViewType: 'becoder.beacon.auxiliary', title: 'Beacon', options: {},
			extension: { id: extension.identifier, location: extension.extensionLocation },
			contentOptions: { allowScripts: true, allowForms: false, enableCommandUris: false, localResourceRoots: [dist] }
		}));
		if (this.host.contextKeys) { webview.setContextKeyService(this.host.contextKeys); }
		resources.add(webview.onDidDispose(() => {
			if (this.binding === binding) {
				resources.deleteAndLeak(webview); // Already disposing externally.
				this.close(binding);
			}
		}));
		resources.add(webview.onFatalError(() => this.close(binding)));
		resources.add(webview.onMessage(({ message }) => this.receive(binding, message)));
		webview.setHtml(html(dist, instance));
		webview.mountTo(panel.surface, mainWindow);
	}

	private restoreTarget(): DOMRect | undefined {
		// The statusbar owns this element and its accessor exposes no geometry.
		// Look up only our entry in this workbench; a hidden bar falls back to a fade.
		// eslint-disable-next-line no-restricted-syntax
		return this.host.layout.container.querySelector(`[id="${restoreEntry}"]`)?.getBoundingClientRect();
	}

	private minimize(binding: Binding): void {
		if (binding.icon.value) { return; }
		const label = localize('beacon.restoreAuxiliary', 'Restore Beacon auxiliary window');
		binding.icon.value = this.host.statusbar.addEntry(
			{ name: label, ariaLabel: label, tooltip: label, text: '$(multiple-windows)', command: restoreBeaconAuxiliary },
			restoreEntry, StatusbarAlignment.RIGHT,
			{ location: { id: 'status.notifications', priority: Number.NEGATIVE_INFINITY }, alignment: StatusbarAlignment.LEFT }
		);
		binding.panel?.setVisible(false, this.restoreTarget());
		void this.post(binding, { type: 'minimized', instance: binding.instance, value: true });
	}

	private async post(binding: Binding, message: WebviewMessage): Promise<void> {
		try {
			if (await binding.webview?.postMessage(message)) { return; }
		} catch { /* A dead renderer must not leave a hidden window behind. */ }
		this.close(binding);
	}

	private receive(binding: Binding, message: unknown): void {
		if (this.binding !== binding || !record(message) || message.instance !== binding.instance) { return; }
		const { type, action, tabId, text, draftRevision, generation } = message;
		const instance = binding.instance;
		if (!binding.ready.isSettled) {
			if (type === 'ready' && Object.keys(message).length === 2) {
				void binding.ready.complete();
				this.host.dispatch({ type, instance });
			}
			return;
		}
		if (type === 'drag') {
			const { phase, dx, dy } = message;
			if (Object.keys(message).length === 5 && (phase === 'start' || phase === 'move' || phase === 'end')
				&& typeof dx === 'number' && Number.isFinite(dx) && typeof dy === 'number' && Number.isFinite(dy)) {
				this.invalidateIntent();
				binding.panel?.move(phase, dx, dy);
			}
			return;
		}
		if (type === 'window' && Object.keys(message).length === 3 && binding.panel) {
			this.invalidateIntent();
			switch (action) {
				case 'minimize': this.minimize(binding); break;
				case 'toggleMaximize': void this.post(binding, { type: 'windowState', instance, maximized: binding.panel.toggleMaximize() }); break;
				case 'close': this.close(binding, true); break;
			}
			return;
		}
		// Snapshots can advance while a keystroke or a click is in flight. Only the
		// live instance and tab route the action; Beacon checks draft and word list revisions.
		if (!identifier(tabId) || !binding.tabs.has(tabId)) { return; }
		if (type === 'captureSelection' || type === 'clearSelection') {
			if (binding.icon.value || tabId !== binding.activeId) { return; }
			if (type === 'clearSelection') {
				if (Object.keys(message).length === 3) { this.host.dispatch({ type, instance, tabId }); }
				return;
			}
			const { captureId, revision, part } = message;
			if (Object.keys(message).length !== 7 || typeof captureId !== 'string' || !isUUID(captureId)
				|| !natural(revision) || revision > binding.revision || typeof text !== 'string' || !text.trim()
				|| (part !== 'source' && part !== 'card' && !natural(part))) { return; }
			// Capturing a menu is not a task activation. Its command owns the focus grant.
			this.host.dispatch({ type, instance, tabId, revision, captureId, part, text });
			return;
		}
		const editing = type === 'draft' || type === 'send';
		for (const key of Object.keys(message)) {
			if (key === 'type' || key === 'instance' || key === 'tabId' || key === 'revision') { continue; }
			if (editing && (key === 'text' || key === 'draftRevision')) { continue; }
			if (type === 'send' && (key === 'wordIndex' || key === 'listRevision')) { continue; }
			if (type === 'selectWord' && (key === 'index' || key === 'listRevision')) { continue; }
			if (type === 'selectModel' && (key === 'index' || key === 'modelRevision')) { continue; }
			if (type === 'regenerate' && (key === 'index' || key === 'generation')) { continue; }
			if (type === 'stop' && key === 'generation') { continue; }
			return;
		}
		let event: BeaconAuxiliaryAction;
		if (editing) {
			if (typeof text !== 'string' || !natural(draftRevision)) { return; }
			if (type === 'send' && (Object.hasOwn(message, 'wordIndex') || Object.hasOwn(message, 'listRevision'))) {
				const { wordIndex, listRevision } = message;
				if (!natural(wordIndex) || !natural(listRevision)) { return; }
				event = { type, instance, tabId, text, draftRevision, wordIndex, listRevision };
			} else {
				event = { type, instance, tabId, text, draftRevision };
			}
		} else if (type === 'selectWord') {
			const { index, listRevision } = message;
			if (!natural(index) || !natural(listRevision)) { return; }
			event = { type, instance, tabId, index, listRevision };
		} else if (type === 'selectModel') {
			const { index, modelRevision } = message;
			if (!natural(index) || !natural(modelRevision)) { return; }
			event = { type, instance, tabId, index, modelRevision };
		} else if (type === 'regenerate') {
			if (binding.icon.value || tabId !== binding.activeId || !natural(generation) || !generation || !natural(message.index)) { return; }
			event = { type, instance, tabId, generation, index: message.index };
		} else if (type === 'stop') {
			// Forward the generation the user saw. Only the task owner can decide
			// whether that exact request is still running when the action arrives.
			if (!natural(generation) || generation === 0) { return; }
			event = { type, instance, tabId, generation };
		} else {
			const allowed = actions.find(candidate => candidate === type);
			if (!allowed) { return; }
			event = { type: allowed, instance, tabId };
		}
		this.invalidateIntent();
		this.host.dispatch(event);
	}

	private async focusIfGranted(binding: Binding): Promise<void> {
		if (!binding.focusGrant || binding.projectedIntent !== binding.focusGrant) { return; }
		const intent = binding.focusGrant;
		binding.focusGrant = 0;
		if (this.binding !== binding || this.currentIntent !== intent || binding.icon.value || !this.host.hasFocus()) { return; }
		binding.webview?.focus();
		await this.post(binding, { type: 'focus', instance: binding.instance });
	}

	async present(instance: string, intent: number): Promise<void> {
		if (this.issued.get(intent) !== undefined || !this.issued.delete(intent)) { throw new Error('beacon-auxiliary-intent'); }
		const ready = this.ensureWindow(instance);
		const binding = this.binding;
		if (binding?.instance === instance) { binding.intent = Math.max(binding.intent, intent); }
		await ready;
		if (!binding || this.binding !== binding || !binding.panel || binding.intent !== intent) { return; }
		const activate = intent === this.currentIntent && this.host.hasFocus();
		if (!activate && binding.presented && intent !== this.restoreIntent) { return; }
		this.restoreIntent = 0;
		binding.presented = true;
		this.show(binding);
		if (activate) {
			binding.focusGrant = intent;
			await this.focusIfGranted(binding);
		}
	}

	restore(): void {
		const binding = this.binding;
		if (!binding?.icon.value || !this.host.hasFocus()) { return; }
		this.invalidateIntent();
		this.show(binding);
	}

	private show(binding: Binding): void {
		binding.panel?.setVisible(true, binding.icon.value ? this.restoreTarget() : undefined);
		if (binding.icon.value) {
			binding.icon.clear();
			void this.post(binding, { type: 'minimized', instance: binding.instance, value: false });
		}
	}

	disposeWindow(instance: string): void {
		if (this.binding?.instance === instance) { this.close(this.binding, true); }
	}

	private close(binding: Binding, animate = false): void {
		if (this.binding !== binding) { return; }
		this.binding = undefined;
		this.issued.clear();
		this.invalidateIntent();
		void binding.ready.error(new Error('beacon-auxiliary-closed'));
		// Retire the instance immediately. Only its inert visual may outlive the
		// close action; a new open or workbench shutdown releases it synchronously.
		const motion = animate && binding.panel?.setVisible(false);
		if (motion) {
			this.closing.value = binding;
			const release = () => { if (this.closing.value === binding) { this.closing.clear(); } };
			void motion.finished.then(release, release);
		} else {
			binding.dispose();
		}
		this.host.dispatch({ type: 'dispose', instance: binding.instance });
	}

	reset(): void {
		this.closing.clear();
		this.issued.clear();
		this.invalidateIntent();
		if (this.binding) { this.close(this.binding); }
	}

	override dispose(): void {
		this.reset();
		super.dispose();
	}
}
