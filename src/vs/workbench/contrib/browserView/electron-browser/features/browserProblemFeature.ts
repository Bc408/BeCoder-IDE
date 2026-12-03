/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize, localize2 } from '../../../../../nls.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { createStyleSheet } from '../../../../../base/browser/domStylesheets.js';
import { asCSSUrl } from '../../../../../base/browser/cssValue.js';
import { URI } from '../../../../../base/common/uri.js';
import { FileAccess, builtinExtensionsPath } from '../../../../../base/common/network.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ProxyChannel } from '../../../../../base/parts/ipc/common/ipc.js';
import { Action2, registerAction2, MenuId, MenuRegistry, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { IActionViewItemService } from '../../../../../platform/actions/browser/actionViewItemService.js';
import { DropdownWithDefaultActionViewItem } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ContextKeyExpr, IContextKey, IContextKeyService, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { IMainProcessService } from '../../../../../platform/ipc/common/mainProcessService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { BrowserViewCommandId, IBrowserViewService, ipcBrowserViewChannelName } from '../../../../../platform/browserView/common/browserView.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IBrowserViewModel, IBrowserViewWorkbenchService } from '../../common/browserView.js';
import { BrowserEditor, BrowserEditorContribution, BROWSER_EDITOR_ACTIVE, BrowserActionCategory, BrowserActionGroup } from '../browserEditor.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import type { IBeaconCollectionScope } from '../../../../../platform/beacon/common/beaconContextTypes.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { registerBrowserGetLayout } from './browserProblemLayout.js';

export const browserProblemMenu = new MenuId('BrowserProblemActions');
const canGet = new RawContextKey('browserCanGetProblem', false);
const canImport = new RawContextKey('browserCanImportCph', false);
const importBusy = new RawContextKey('browserProblemImportBusy', false);
const ojIconUri = URI.joinPath(FileAccess.asFileUri(builtinExtensionsPath), 'becoder.oj-connect', 'resources', 'oj-connect.svg');
const cphIconUri = URI.joinPath(FileAccess.asFileUri(builtinExtensionsPath), 'becoder.cph', 'resources', 'judge.svg');
const ojIcon = { dark: ojIconUri, light: ojIconUri };
const cphIcon = { dark: cphIconUri, light: cphIconUri };

// Keep native menu rows and keyboard handling; URI icons use their existing check slot.
export class BrowserProblemActionViewContribution extends Disposable {
	static readonly ID = 'workbench.contrib.browserProblemActionView';
	constructor(@IActionViewItemService items: IActionViewItemService) {
		super();
		createStyleSheet(undefined, style => {
			style.textContent = [ojIconUri, cphIconUri].map((uri, index) => `
				.browser-problem-actions-menu .monaco-action-bar.vertical .action-item:nth-child(${index + 1}) .menu-item-check {
					visibility: visible;
					mask: ${asCSSUrl(uri)} center / 16px 16px no-repeat;
					background-color: currentColor;
				}
				.browser-problem-actions-menu .action-item:nth-child(${index + 1}) .menu-item-check::before { content: none; }
			`).join('') + `
				.browser-problem-actions-menu .monaco-menu { min-width: 0; }
				.browser-problem-actions-menu .monaco-action-bar.vertical .action-label:not(.separator) { padding-right: 10px; }
				.browser-problem-actions-menu .action-item.disabled .menu-item-check { color: var(--vscode-disabledForeground); }
				.browser-root .browser-actions-toolbar [data-command-id="${BrowserViewCommandId.GetProblem}"] .action-label.icon {
					background-image: none !important;
					mask: ${asCSSUrl(ojIconUri)} center / 16px 16px no-repeat;
					/* This background fills the icon mask; native hover belongs to the split container. */
					background-color: var(--vscode-icon-foreground) !important;
				}
			`;
		}, this._store);
		this._register(items.register(MenuId.BrowserActionsToolbar, browserProblemMenu, (action, options, instantiation) => {
			if (action instanceof SubmenuItemAction) {
				return instantiation.createInstance(DropdownWithDefaultActionViewItem, action, { ...options, togglePrimaryAction: false, menuAsChild: false, menuClassName: 'browser-problem-actions-menu' });
			}
			return undefined;
		}));
	}
}

registerWorkbenchContribution2(BrowserProblemActionViewContribution.ID, BrowserProblemActionViewContribution, WorkbenchPhase.BlockRestore);

interface IBrowserProblemImportOperation {
	readonly controller: AbortController;
	readonly kind: 'get' | 'cph';
	cphImportStarted?: true;
}

const activeImports = new WeakMap<ICommandService, IBrowserProblemImportOperation>();

export class BrowserProblemContribution extends BrowserEditorContribution {
	private readonly getKey: IContextKey<boolean>;
	private readonly cphKey: IContextKey<boolean>;
	private readonly busyKey: IContextKey<boolean>;
	private readonly service: IBrowserViewService;
	private readonly patterns: Promise<readonly string[]>;
	private active: IBrowserProblemImportOperation | undefined;

	constructor(editor: BrowserEditor,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IMainProcessService mainProcess: IMainProcessService,
		@ICommandService private readonly commands: ICommandService,
		@INotificationService private readonly notifications: INotificationService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IBrowserViewWorkbenchService private readonly browsers: IBrowserViewWorkbenchService,
		@IWorkspaceTrustManagementService private readonly workspaceTrust: IWorkspaceTrustManagementService
	) {
		super(editor);
		this.getKey = canGet.bindTo(contextKeyService); this.cphKey = canImport.bindTo(contextKeyService); this.busyKey = importBusy.bindTo(contextKeyService);
		this.service = ProxyChannel.toService<IBrowserViewService>(mainProcess.getChannel(ipcBrowserViewChannelName));
		this.patterns = this.service.getProblemParserPatterns().catch(error => { console.warn('[CPH] Could not read parser capabilities', error); return []; });
		this._register(toDisposable(() => { if (this.active?.kind === 'cph' && !this.active.cphImportStarted) { this.active.controller.abort(); } this.getKey.reset(); this.cphKey.reset(); this.busyKey.reset(); }));
	}

	protected override onModelAttached(model: IBrowserViewModel, store: DisposableStore): void {
		let live = true, revision = 0;
		const refresh = async () => {
			const version = ++revision, url = model.url;
			this.getKey.set(false); this.cphKey.set(false);
			if (model.loading) { return; }
			const [problem, patterns] = await Promise.all([
				this.service.resolveBrowserProblem(url).catch(error => { console.warn('[OJ Connect] Could not resolve browser problem', error); return undefined; }), this.patterns
			]);
			if (!live || revision !== version || model.loading || model.url !== url) { return; }
			this.getKey.set(!!problem);
			this.cphKey.set(patterns.some(pattern => new RegExp('^' + pattern.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(url)));
		};
		store.add(toDisposable(() => { live = false; }));
		store.add(model.onWillNavigate(() => { revision++; this.getKey.set(false); this.cphKey.set(false); }));
		store.add(model.onDidNavigate(() => { void refresh(); }));
		store.add(model.onDidChangeLoadingState(() => { void refresh(); }));
		void refresh();
	}

	override onModelDetached(): void { if (this.active?.kind === 'cph' && !this.active.cphImportStarted) { this.active.controller.abort(); } this.getKey.set(false); this.cphKey.set(false); }

	async run(kind: 'get' | 'cph'): Promise<void> {
		const editor = this.editor, model = editor.model;
		if (!model || model.loading) { return; }
		if (kind === 'get' && !this.workspaceTrust.isWorkspaceTrusted()) { this.notifications.info(localize('browser.problem.trustRequired', 'Trust this workspace before importing a problem.')); return; }
		if (this.active || activeImports.has(this.commands)) { this.notifications.info(localize('browser.problem.busy', 'A problem import is already in progress.')); return; }
		const controller = new AbortController(), requestId = generateUuid(), url = model.url, input = editor.input, storageScope = model.storageScope;
		const operation: IBrowserProblemImportOperation = { controller, kind };
		const presentation = { readingGroupId: editor.group.id, statementOnLeft: this.configuration.getValue<unknown>('becoder.ojConnect.statementOnLeft') === true };
		this.active = operation; activeImports.set(this.commands, operation); this.busyKey.set(true);
		// Publishing may replace the visible browser pane. Its original input and model still own cancellation.
		const listeners = new DisposableStore();
		const abort = () => controller.abort();
		listeners.add(model.onWillNavigate(abort));
		listeners.add(model.onDidNavigate(abort));
		listeners.add(model.onDidChangeLoadingState(event => { if (event.loading) { abort(); } }));
		listeners.add(model.onDidClose(abort));
		listeners.add(model.onWillDispose(abort));
		if (input) { listeners.add(input.onWillDispose(abort)); }
		listeners.add(this.browsers.onDidChangeStorageScope(abort));
		const check = () => {
			controller.signal.throwIfAborted();
			if ((kind === 'cph' && !operation.cphImportStarted && editor.model !== model) || input?.isDisposed() || (input && input.model !== model) || model.loading || model.url !== url || model.storageScope !== storageScope) {
				throw new Error(localize('browser.problem.changed', 'The problem page changed during import.'));
			}
		};
		const cancel = () => {
			if (kind === 'get') {
				void this.service.cancelOjStatementRead(mainWindow.vscodeWindowId, requestId).catch(() => undefined);
				void this.commands.executeCommand('_becoder.ojConnect.cancelBrowserImport', requestId).catch(() => undefined);
			} else { void this.commands.executeCommand('_becoder.cph.cancelBrowserImport', requestId).catch(() => undefined); }
		};
		controller.signal.addEventListener('abort', cancel, { once: true });
		if (kind === 'get') {
			listeners.add(registerBrowserGetLayout(requestId, controller.signal));
			listeners.add(this.service.onDidInvalidateBrowserOjProblem(event => {
				if (event.windowId === mainWindow.vscodeWindowId && event.requestId === requestId) { abort(); }
			}));
		}
		let failed = false;
		try {
			const directories = this.configuration.inspect<Record<string, string>>('becoder.ojConnect.directories');
			const settings = { byContest: this.configuration.getValue<unknown>('becoder.ojConnect.groupByContest') !== false, directories: { luogu: 'luogu', codeforces: 'codeforces', atcoder: 'atcoder', lanqiao: 'lanqiao', nowcoder: 'nowcoder', ...(directories.userValue ?? directories.defaultValue) } };
			const reserved = await this.commands.executeCommand<boolean>(kind === 'get' ? '_becoder.ojConnect.beginBrowserGet' : '_becoder.cph.beginBrowserImport', requestId);
			check();
			if (!reserved) { return; }
			const scope = await this.commands.executeCommand<IBeaconCollectionScope | undefined>('_becoder.beacon.context', 'captureCollectionScope').catch(() => undefined);
			check();
			const acquisition = { scope, trigger: kind === 'get' ? 'get-problem' as const : 'import-cph' as const };
			if (kind === 'get') {
				const problem = await this.service.resolveBrowserProblem(url);
				check();
				if (!problem) { this.notifications.info(localize('browser.problem.unsupported', 'This page does not support OJ Connect statements.')); return; }
				const document = await this.service.readBrowserOjProblem(model.id, mainWindow.vscodeWindowId, problem, requestId);
				check();
				await this.commands.executeCommand('_becoder.ojConnect.importFromBrowser', document, requestId, acquisition, settings, { ...presentation, browserGetRequestId: requestId });
				check();
			} else {
				const result = await this.service.parseProblem(model.id, mainWindow.vscodeWindowId);
				check();
				const target = await this.commands.executeCommand('_becoder.ojConnect.importTarget', result.url, result.json, settings);
				check();
				operation.cphImportStarted = true;
				await this.commands.executeCommand('_becoder.cph.importProblem', result.json, result.url, target, requestId, acquisition, presentation);
				check();
			}
		} catch (error) {
			failed = true;
			if (!controller.signal.aborted) { this.notifications.error(localize('browser.problem.failed', 'Could not import the problem: {0}', error instanceof Error ? error.message : String(error))); }
		} finally {
			try { await this.commands.executeCommand(kind === 'get' ? '_becoder.ojConnect.endBrowserGet' : '_becoder.cph.endBrowserImport', requestId); }
			catch (error) { if (!failed && !controller.signal.aborted) { this.notifications.error(localize('browser.problem.failed', 'Could not import the problem: {0}', error instanceof Error ? error.message : String(error))); } }
			finally {
				try { if (kind === 'get') { await this.service.releaseBrowserOjProblem(mainWindow.vscodeWindowId, requestId); } }
				catch (error) { if (!failed && !controller.signal.aborted) { this.notifications.error(localize('browser.problem.failed', 'Could not import the problem: {0}', error instanceof Error ? error.message : String(error))); } }
				finally {
					listeners.dispose(); controller.signal.removeEventListener('abort', cancel);
					if (activeImports.get(this.commands) === operation) { activeImports.delete(this.commands); }
					this.active = undefined; this.busyKey.set(false);
				}
			}
		}
	}
}

BrowserEditor.registerContribution(BrowserProblemContribution);

MenuRegistry.appendMenuItem(MenuId.BrowserActionsToolbar, { submenu: browserProblemMenu, title: localize2('browser.problem.actions', 'Problem Actions'), icon: ojIcon, isSplitButton: true, when: BROWSER_EDITOR_ACTIVE, group: BrowserActionGroup.Tools, order: 1 });

class GetProblemAction extends Action2 {
	constructor() {
		super({
			id: BrowserViewCommandId.GetProblem, title: localize2('browser.getProblem', 'Get Problem'), tooltip: localize('browser.problem.getTooltip', 'Get Problem — OJ Connect (supported problem pages only)'), icon: ojIcon, category: BrowserActionCategory, f1: true,
			precondition: ContextKeyExpr.and(BROWSER_EDITOR_ACTIVE, canGet, importBusy.negate()), menu: { id: browserProblemMenu, order: 1 }
		});
	}
	async run(accessor: ServicesAccessor, editor = accessor.get(IEditorService).activeEditorPane): Promise<void> { if (editor instanceof BrowserEditor) { await editor.getContribution(BrowserProblemContribution)?.run('get'); } }
}

class ImportProblemAction extends Action2 {
	constructor() {
		super({
			id: BrowserViewCommandId.ImportProblem, title: localize2('browser.importCph', 'Import to CPH'), icon: cphIcon, category: BrowserActionCategory, f1: true,
			precondition: ContextKeyExpr.and(BROWSER_EDITOR_ACTIVE, canImport, importBusy.negate()), menu: { id: browserProblemMenu, order: 2 }
		});
	}
	async run(accessor: ServicesAccessor, editor = accessor.get(IEditorService).activeEditorPane): Promise<void> { if (editor instanceof BrowserEditor) { await editor.getContribution(BrowserProblemContribution)?.run('cph'); } }
}

registerAction2(GetProblemAction);
registerAction2(ImportProblemAction);
