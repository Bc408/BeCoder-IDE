/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IUnattendedRestartService } from '../../../services/lifecycle/common/unattendedRestart.js';
import { BrowserViewCommandId, BrowserViewStorageScope, IBrowserViewOpenOptions, IBrowserViewOwner, IBrowserViewService, IBrowserViewState, ipcBrowserViewChannelName } from '../../../../platform/browserView/common/browserView.js';
import { IBrowserViewWorkbenchService, IBrowserViewModel, BrowserViewModel, IBrowserEditorViewState } from '../common/browserView.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../platform/workspace/common/workspace.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ACTIVE_GROUP, AUX_WINDOW_GROUP, IEditorService, PreferredGroup, SIDE_GROUP, USE_MODAL_EDITOR_SETTING, UseModalEditorMode } from '../../../services/editor/common/editorService.js';
import { getWindowById } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { BrowserEditorInput } from '../common/browserEditorInput.js';
import { GroupsOrder, IEditorGroup, IEditorGroupsService, preferredSideBySideGroupDirection } from '../../../services/editor/common/editorGroupsService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { findGroup } from '../../../services/editor/common/editorGroupFinder.js';
import { Schemas } from '../../../../base/common/network.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { BrowserColorTheme, BrowserColorThemeSettingId, resolveBrowserAppearance } from '../common/browserAppearance.js';
import { CancellationError } from '../../../../base/common/errors.js';

export const BrowserMaxHistoryEntriesSettingId = 'workbench.browser.maxHistoryEntries';
export const BrowserNewTabPlacementSettingId = 'workbench.browser.newTabPlacement';

/**
 * Where new integrated browser tabs are opened.
 * - `activeGroup`: the currently active editor group (default).
 * - `sideGroup`: a dedicated editor group to the side, locked so that other editors are not opened into it.
 * - `window`: a dedicated auxiliary window, locked so that other editors are not opened into it.
 */
export type BrowserNewTabPlacement = 'activeGroup' | 'sideGroup' | 'window';

/** The placement kinds that resolve to a new group. */
type DedicatedGroupPlacement = Exclude<BrowserNewTabPlacement, 'activeGroup'>;

/** Command IDs whose accelerators are shown in browser view context menus. */
const browserViewContextMenuCommands = [
	BrowserViewCommandId.GoBack,
	BrowserViewCommandId.GoForward,
	BrowserViewCommandId.Reload,
];

export class BrowserViewWorkbenchService extends Disposable implements IBrowserViewWorkbenchService {
	declare readonly _serviceBrand: undefined;

	private readonly _browserViewService: IBrowserViewService;
	private readonly _known = new Map<string, BrowserEditorInput>();
	private readonly _mainWindowId: number;

	/**
	 * In-flight creation of the dedicated browser window group, used to coalesce
	 * concurrent requests so we don't spawn multiple auxiliary windows. The group
	 * itself is not tracked in memory: it is rediscovered dynamically via
	 * {@link _findDedicatedGroup} so that it survives window reloads.
	 */
	private _dedicatedWindowGroupPromise: Promise<IEditorGroup> | undefined;

	private readonly _onDidChangeBrowserViews = this._register(new Emitter<void>());
	readonly onDidChangeBrowserViews: Event<void> = this._onDidChangeBrowserViews.event;
	private readonly _onDidChangeStorageScope = this._register(new Emitter<void>());
	readonly onDidChangeStorageScope: Event<void> = this._onDidChangeStorageScope.event;

	constructor(
		@IMainProcessService mainProcessService: IMainProcessService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IEditorService private readonly editorService: IEditorService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IWorkspaceTrustManagementService private readonly workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@IWorkspaceTrustEnablementService private readonly workspaceTrustEnablementService: IWorkspaceTrustEnablementService,
		@ILogService private readonly logService: ILogService,
		@IThemeService private readonly themeService: IThemeService,
		@IUnattendedRestartService unattendedRestartService: IUnattendedRestartService,
	) {
		super();
		const channel = mainProcessService.getChannel(ipcBrowserViewChannelName);
		this._browserViewService = ProxyChannel.toService<IBrowserViewService>(channel);
		this._mainWindowId = mainWindow.vscodeWindowId;

		// A restart reloads every live page, which loses its state (e.g. form input or an ephemeral login)
		this._register(unattendedRestartService.registerParticipant({
			check: () => this._known.size > 0 ? 'browser.livePage' : undefined
		}));

		const invalidateStorageContext = () => {
			// Dispatch invalidation before notifying consumers; no old Lanqiao report may follow.
			void this._browserViewService.cancelLanqiaoOperations(this._mainWindowId).catch(() => undefined);
			this._onDidChangeStorageScope.fire();
		};
		this._register(this.workspaceTrustManagementService.onDidChangeTrust(invalidateStorageContext));
		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(invalidateStorageContext));
		this._register(this.configurationService.onDidChangeConfiguration(event => { if (event.affectsConfiguration('workbench.browser.dataStorage')) { invalidateStorageContext(); } }));

		// Send the full per-window configuration as a single unit, and resend it
		// whenever any of its inputs change.
		this._updateWindowConfiguration();
		this._register(this.themeService.onDidColorThemeChange(() => this._updateWindowConfiguration()));
		this._register(this.keybindingService.onDidUpdateKeybindings(() => this._updateWindowConfiguration()));
		this._register(this.workspaceTrustManagementService.onDidChangeTrustedFolders(() => this._updateWindowConfiguration()));
		this._register(this.workspaceTrustManagementService.onDidChangeTrust(() => this._updateWindowConfiguration()));
		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(() => this._updateWindowConfiguration()));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(BrowserMaxHistoryEntriesSettingId) || e.affectsConfiguration(BrowserColorThemeSettingId)) {
				this._updateWindowConfiguration();
			}
		}));

		// Start asynchronously creating models for all views we already own.
		void this._initializeExistingViews().catch(e => {
			this.logService.error('[BrowserViewWorkbenchService] Failed to initialize existing browser views.', e);
		});

		// Listen for new browser views
		this._register(this._browserViewService.onDidCreateBrowserView(e => {
			if (e.info.owner.mainWindowId !== this._mainWindowId) {
				return; // Not for this window
			}

			// Eagerly create the model from the state we already have
			this._createModel(e.info.id, e.info.owner, e.info.state);

			const editor = this._known.get(e.info.id);
			if (editor && e.openOptions) {
				void this._openEditorForCreatedView(editor, e.openOptions).catch(error => {
					this.logService.error('[BrowserViewWorkbenchService] Failed to open editor for created browser view.', error);
				});
			}
		}));
	}

	getKnownBrowserViews(): Map<string, BrowserEditorInput> {
		return new Map([...this._known].filter(([, input]) => !input.isTaskOnly));
	}

	async getPreferredGroup(preferredGroup?: PreferredGroup, sourceWindowId?: number): Promise<PreferredGroup | undefined> {
		// Link requests carry the originating window, which may no longer be focused.
		if (sourceWindowId !== undefined && (preferredGroup === undefined || preferredGroup === ACTIVE_GROUP || preferredGroup === SIDE_GROUP)) {
			const sourceWindow = getWindowById(sourceWindowId);
			if (!sourceWindow) {
				throw new CancellationError();
			}
			const part = this.editorGroupsService.getPart(sourceWindow.window.document.body);
			const source = part.activeGroup;
			if (source.windowId !== sourceWindowId) {
				throw new CancellationError();
			}
			if (preferredGroup !== SIDE_GROUP) {
				const placement = this.configurationService.getValue<BrowserNewTabPlacement>(BrowserNewTabPlacementSettingId);
				if (placement === 'window') {
					return this._getOrCreateDedicatedGroup(placement);
				}
				if (placement !== 'sideGroup') {
					const unlocked = !source.isLocked ? source : part.getGroups(GroupsOrder.MOST_RECENTLY_ACTIVE).find(group => !group.isLocked);
					if (unlocked) {
						return unlocked;
					}
				}
			}
			if (part.supportsSplitting === false) {
				throw new CancellationError();
			}
			const direction = preferredSideBySideGroupDirection(this.configurationService);
			const adjacent = this.editorGroupsService.findGroup({ direction }, source);
			if (adjacent && adjacent.windowId === sourceWindowId && (!adjacent.isLocked || adjacent.editors.some(editor => editor instanceof BrowserEditorInput))) {
				return adjacent;
			}
			const group = this.editorGroupsService.addGroup(source, direction);
			group.lock(true);
			return group;
		}

		// "Open to side" requests are routed into the dedicated side group.
		if (preferredGroup === SIDE_GROUP) {
			return this._getOrCreateDedicatedGroup('sideGroup');
		}

		// Other explicit placements are always honored as-is.
		if (preferredGroup !== undefined && preferredGroup !== ACTIVE_GROUP) {
			return preferredGroup;
		}

		// Honor the user-configured default for new browser tabs.
		const placement = this.configurationService.getValue<BrowserNewTabPlacement>(BrowserNewTabPlacementSettingId);
		if (placement === 'sideGroup' || placement === 'window') {
			return this._getOrCreateDedicatedGroup(placement);
		}

		// When editors are forced modal via `workbench.editor.useModal: 'all'`,
		// redirect active/unspecified browser opens to the main editor area so the
		// browser docks instead of opening as a modal overlay.
		if (this.configurationService.getValue<UseModalEditorMode>(USE_MODAL_EDITOR_SETTING) === 'all') {
			return this.editorGroupsService.mainPart.activeGroup;
		}

		return preferredGroup;
	}

	/**
	 * Resolve the dedicated editor group for the given placement, reusing an
	 * existing locked browser group if one is found (so it survives window
	 * reloads) or creating and locking a new one otherwise. Side-group creation
	 * is synchronous; window creation is asynchronous.
	 */
	private _getOrCreateDedicatedGroup(placement: DedicatedGroupPlacement): IEditorGroup | Promise<IEditorGroup> {
		const existing = this._findDedicatedGroup(placement);
		if (existing) {
			return existing;
		}

		if (placement === 'sideGroup') {
			const direction = preferredSideBySideGroupDirection(this.configurationService);
			const group = this.editorGroupsService.addGroup(this.editorGroupsService.activeGroup, direction);
			// Lock the group so that other (non-browser) editors are not opened
			// into it. Browser tabs still open here because we target it directly.
			group.lock(true);
			return group;
		}

		// Auxiliary-window creation is async; coalesce concurrent requests so we don't spawn multiple windows.
		if (!this._dedicatedWindowGroupPromise) {
			this._dedicatedWindowGroupPromise = this.editorGroupsService.createAuxiliaryEditorPart()
				.then(part => {
					part.activeGroup.lock(true);
					return part.activeGroup;
				})
				.finally(() => this._dedicatedWindowGroupPromise = undefined);
		}
		return this._dedicatedWindowGroupPromise;
	}

	/**
	 * Find an existing dedicated browser group for the given placement. A group
	 * qualifies when it is locked and contains a browser editor (or is empty),
	 * which lets us rediscover the dedicated group after a window reload
	 * without tracking it in memory. Side groups live in the main editor part;
	 * window groups live in an auxiliary editor part.
	 */
	private _findDedicatedGroup(placement: DedicatedGroupPlacement): IEditorGroup | undefined {
		const mainPart = this.editorGroupsService.mainPart;
		for (const group of this.editorGroupsService.groups) {
			if (!group.isLocked) {
				continue;
			}
			if (group.editors.length > 0 && !group.editors.some(editor => editor instanceof BrowserEditorInput)) {
				continue;
			}
			const inMainPart = this.editorGroupsService.getPart(group) === mainPart;
			const matchesPlacement = placement === 'sideGroup' ? inMainPart : !inMainPart;
			if (matchesPlacement) {
				return group;
			}
		}
		return undefined;
	}

	getOrCreateLazy(id: string, initialState?: IBrowserEditorViewState, model?: IBrowserViewModel): BrowserEditorInput {
		if (!this._known.has(id)) {
			const input = this.instantiationService.createInstance(BrowserEditorInput, { id, ...initialState }, async () => {
				const scope = await this.resolveStorageScope();
				if (input.isDisposed() || this._known.get(id) !== input) { throw new CancellationError(); }
				const state = await this._browserViewService.getOrCreateBrowserView(
					id,
					{
						owner: this._getDefaultOwner(),
						sessionOptions: {
							scope
						},
						initialState: {
							url: initialState?.url,
							title: initialState?.title,
							lastFavicon: initialState?.favicon
						}
					}
				);
				if (input.isDisposed() || this._known.get(id) !== input) {
					if (!this._known.has(id)) { await this._browserViewService.destroyBrowserView(id); }
					throw new CancellationError();
				}
				return this._createModel(id, this._getDefaultOwner(), state);
			});
			Event.once(input.onWillDispose)(() => {
				if (this._known.get(id) === input) { this._known.delete(id); }
				this._onDidChangeBrowserViews.fire();
			});
			if (model) {
				input.model = model;
			}
			this._known.set(id, input);
			this._onDidChangeBrowserViews.fire();
		}

		return this._known.get(id)!;
	}

	async createDuplicate(source: BrowserEditorInput): Promise<BrowserEditorInput> {
		const model = source.model;
		const url = source.duplicateUrl;
		if (!model || url === undefined || model.owner.mainWindowId !== this._mainWindowId || this._known.get(source.id) !== source) {
			throw new CancellationError();
		}

		// Do not allow a trust, workspace or document switch (including A → B → A)
		// to revive a request that began in a different context.
		const listeners = new DisposableStore();
		let invalidated = false;
		const invalidate = () => { invalidated = true; };
		listeners.add(this.onDidChangeStorageScope(invalidate));
		listeners.add(model.onWillNavigate(invalidate));
		listeners.add(model.onDidNavigate(invalidate));
		listeners.add(model.onWillDispose(invalidate));
		const current = () => !invalidated && this._known.get(source.id) === source && source.model === model && source.duplicateUrl === url;
		const scope = model.storageScope;
		try {
			const allowedScope = await this.resolveStorageScope();
			if (!current() || (scope !== BrowserViewStorageScope.Ephemeral && scope !== allowedScope)) {
				throw new CancellationError();
			}
			const id = generateUuid();
			const owner = this._getDefaultOwner();
			const state = await this._browserViewService.getOrCreateBrowserView(id, {
				owner, duplicateFrom: source.id, sessionOptions: { scope }, initialState: { url },
			});
			try {
				if (!current() || state.storageScope !== scope) {
					throw new CancellationError();
				}
				this._createModel(id, owner, state);
				const duplicate = this._known.get(id);
				if (!duplicate || !current()) {
					throw new CancellationError();
				}
				return duplicate;
			} catch (error) {
				const orphan = this._known.get(id);
				if (orphan) {
					orphan.dispose(true);
				} else {
					await this._browserViewService.destroyBrowserView(id);
				}
				throw error;
			}
		} finally {
			listeners.dispose();
		}
	}

	async clearGlobalStorage(): Promise<void> {
		return this._browserViewService.clearGlobalStorage();
	}

	async clearWorkspaceStorage(): Promise<void> {
		const workspaceId = this.workspaceContextService.getWorkspace().id;
		return this._browserViewService.clearWorkspaceStorage(workspaceId);
	}

	private _getDefaultOwner(): IBrowserViewOwner {
		return { mainWindowId: this._mainWindowId };
	}

	async resolveStorageScope(): Promise<BrowserViewStorageScope> {
		await this.workspaceTrustManagementService.workspaceTrustInitialized;
		let dataStorage = this.configurationService.getValue<BrowserViewStorageScope | 'default'>(
			'workbench.browser.dataStorage'
		) ?? 'default';

		const isWorkspaceUntrusted =
			this.workspaceContextService.getWorkbenchState() !== WorkbenchState.EMPTY &&
			!this.workspaceTrustManagementService.isWorkspaceTrusted();

		if (isWorkspaceUntrusted) {
			// Always use ephemeral sessions for untrusted workspaces
			dataStorage = BrowserViewStorageScope.Ephemeral;
		} else if (dataStorage === 'default') {
			dataStorage = BrowserViewStorageScope.Global;
		}

		return dataStorage;
	}

	/**
	 * Fetch all views owned by this window from the main service and create
	 * models for them so they are available synchronously.
	 */
	private async _initializeExistingViews(): Promise<void> {
		const views = await this._browserViewService.getBrowserViews(this._mainWindowId);
		for (const info of views) {
			if (!this._store.isDisposed && info.owner.mainWindowId === this._mainWindowId) {
				this._createModel(info.id, info.owner, info.state);
			}
		}
	}

	private _createModel(id: string, owner: IBrowserViewOwner, state: IBrowserViewState): IBrowserViewModel {
		// Don't double-create
		const existing = this._known.get(id)?.model;
		if (existing) {
			return existing;
		}

		const model = this.instantiationService.createInstance(BrowserViewModel, id, owner, state, this._browserViewService);

		// Sanity: both pass and assign the model to be sure. It will no-op if already set.
		this.getOrCreateLazy(id, {}, model).model = model;

		this._onDidChangeBrowserViews.fire();

		return model;
	}

	/**
	 * Open an editor tab for a newly created browser view.
	 */
	private async _openEditorForCreatedView(view: BrowserEditorInput, openOptions: IBrowserViewOpenOptions): Promise<void> {
		const opts = openOptions;

		// Resolve target group: auxiliary window, parent's group, or default
		let targetGroup: PreferredGroup | undefined;
		if (opts.auxiliaryWindow) {
			targetGroup = AUX_WINDOW_GROUP;
		} else if (opts.parentViewId) {
			targetGroup = this._findEditorGroupForView(opts.parentViewId);
			if (targetGroup === undefined) {
				return; // If the parent isn't open, don't open the child either
			}
		} else {
			// Keep the browser docked in the main editor area even when editors
			// are forced modal via `workbench.editor.useModal: 'all'`.
			targetGroup = await this.getPreferredGroup();
		}

		const editorOptions = {
			inactive: opts.background,
			preserveFocus: opts.preserveFocus,
			pinned: opts.pinned,
			auxiliary: opts.auxiliaryWindow
				? { bounds: opts.auxiliaryWindow, compact: true }
				: undefined,
		};

		const [group] = await this.instantiationService.invokeFunction(findGroup, { editor: view, options: editorOptions }, targetGroup);
		void this.editorService.openEditor(view, editorOptions, group);
	}

	/**
	 * Find the editor group that currently contains a browser view with the
	 * given ID, or undefined if not open in any group.
	 */
	private _findEditorGroupForView(viewId: string): number | undefined {
		for (const group of this.editorGroupsService.groups) {
			for (const editor of group.editors) {
				if (editor instanceof BrowserEditorInput && editor.id === viewId) {
					return group.id;
				}
			}
		}
		return undefined;
	}

	private _updateWindowConfiguration(): void {
		void this._browserViewService.updateWindowConfiguration(this._mainWindowId, {
			appearance: resolveBrowserAppearance(this.configurationService.getValue<BrowserColorTheme>(BrowserColorThemeSettingId), this.themeService.getColorTheme()),
			keybindings: this._getKeybindings(),
			maxHistoryEntries: this.configurationService.getValue<number>(BrowserMaxHistoryEntriesSettingId),
			trustedFileRoots: this._getTrustedFileRoots(),
			trustAllFiles: !this.workspaceTrustEnablementService.isWorkspaceTrustEnabled(),
		});
	}

	private _getKeybindings(): { [commandId: string]: string } {
		const keybindings: { [commandId: string]: string } = Object.create(null);
		for (const commandId of browserViewContextMenuCommands) {
			const binding = this.keybindingService.lookupKeybinding(commandId);
			const accelerator = binding?.getElectronMenuAccelerator();
			if (accelerator) {
				keybindings[commandId] = accelerator;
			}
		}
		return keybindings;
	}

	private _getTrustedFileRoots(): string[] {
		const roots = new Set<string>();
		if (this.workspaceTrustManagementService.isWorkspaceTrusted()) {
			for (const folder of this.workspaceContextService.getWorkspace().folders) {
				if (folder.uri.scheme === Schemas.file) {
					roots.add(folder.uri.fsPath);
				}
			}
		}
		for (const uri of this.workspaceTrustManagementService.getTrustedUris()) {
			if (uri.scheme === Schemas.file) {
				roots.add(uri.fsPath);
			}
		}
		return [...roots];
	}
}
