/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { ITimelineService, Timeline, TimelineChangeEvent, TimelineOptions, TimelineProvidersChangeEvent, TimelineProvider, TimelineProviderOwner, TimelinePaneId, TimelineEditable, TimelineItemIdentifier, TimelineRequest, TimelineSource, WorkspaceTimelineProvider } from './timeline.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IEditableData } from '../../../common/views.js';

export const TimelineHasProviderContext = new RawContextKey<boolean>('timelineHasProvider', false);
export const TimelineHasWorkspaceProviderContext = new RawContextKey<boolean>('timelineHasWorkspaceProvider', false);

// A provider can re-register the same object. Each registration has its own request and event lifetime.
class ProviderRegistration<T> extends DisposableStore {
	constructor(readonly provider: T, readonly owner: TimelineProviderOwner | undefined) {
		super();
	}
}

export class TimelineService extends Disposable implements ITimelineService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeProviders = this._register(new Emitter<TimelineProvidersChangeEvent>());
	readonly onDidChangeProviders = this._onDidChangeProviders.event;

	private readonly _onDidChangeTimeline = this._register(new Emitter<TimelineChangeEvent>());
	readonly onDidChangeTimeline = this._onDidChangeTimeline.event;

	private readonly _onDidChangeUri = this._register(new Emitter<URI | undefined>());
	readonly onDidChangeUri = this._onDidChangeUri.event;

	private readonly _onDidChangeEditable = this._register(new Emitter<void>());
	readonly onDidChangeEditable = this._onDidChangeEditable.event;

	private _editable: TimelineEditable | undefined;
	get editable(): TimelineEditable | undefined {
		return this._editable;
	}

	private readonly hasProviderContext: IContextKey<boolean>;
	private readonly hasWorkspaceProviderContext: IContextKey<boolean>;
	private readonly providers = this._register(new DisposableMap<string, ProviderRegistration<TimelineProvider>>());
	private readonly workspaceProviders = this._register(new DisposableMap<string, ProviderRegistration<WorkspaceTimelineProvider>>());

	constructor(
		@ILogService private readonly logService: ILogService,
		@IViewsService protected viewsService: IViewsService,
		@IConfigurationService protected configurationService: IConfigurationService,
		@IContextKeyService protected contextKeyService: IContextKeyService,
	) {
		super();

		this.hasProviderContext = TimelineHasProviderContext.bindTo(this.contextKeyService);
		this.hasWorkspaceProviderContext = TimelineHasWorkspaceProviderContext.bindTo(this.contextKeyService);
		this.updateHasProviderContext();
	}

	getSources(): TimelineSource[] {
		const sources = new Map<string, TimelineSource>();
		for (const { provider } of [...this.providers.values(), ...this.workspaceProviders.values()]) {
			if (!sources.has(provider.id)) {
				sources.set(provider.id, { id: provider.id, label: provider.label });
			}
		}
		return [...sources.values()];
	}

	hasWorkspaceProviders(): boolean {
		return this.workspaceProviders.size !== 0;
	}

	getTimeline(id: string, uri: URI | undefined, options: TimelineOptions, tokenSource: CancellationTokenSource): TimelineRequest | undefined {
		this.logService.trace(`TimelineService#getTimeline(${id}): uri=${uri?.toString() ?? 'workspace'}`);

		const token = tokenSource.token;
		if (token.isCancellationRequested) {
			return undefined;
		}

		let result: Promise<Timeline | undefined>;
		let registration: ProviderRegistration<TimelineProvider | WorkspaceTimelineProvider>;
		if (uri === undefined) {
			const workspace = this.workspaceProviders.get(id);
			if (workspace === undefined) {
				return undefined;
			}

			registration = workspace;
			result = workspace.provider.provideWorkspaceTimeline(options, token);
		} else {
			const resource = this.providers.get(id);
			if (resource === undefined) {
				return undefined;
			}

			const { provider } = resource;
			if (typeof provider.scheme === 'string') {
				if (provider.scheme !== '*' && provider.scheme !== uri.scheme) {
					return undefined;
				}
			} else if (!provider.scheme.includes(uri.scheme)) {
				return undefined;
			}

			registration = resource;
			result = provider.provideTimeline(uri, options, token);
		}

		return {
			result: result.then(result => {
				if (result === undefined || token.isCancellationRequested || registration.isDisposed) {
					return undefined;
				}

				result.items = result.items.map(item => ({ ...item, source: id }));
				result.items.sort((a, b) => (b.timestamp - a.timestamp) || b.source.localeCompare(a.source, undefined, { numeric: true, sensitivity: 'base' }));

				return result;
			}),
			options,
			source: id,
			tokenSource,
			uri
		};
	}

	private checkOwner(id: string, owner: TimelineProviderOwner | undefined, existing: ProviderRegistration<TimelineProvider | WorkspaceTimelineProvider> | undefined, other: ProviderRegistration<TimelineProvider | WorkspaceTimelineProvider> | undefined): void {
		// Local history can be disabled and re-enabled. Its id belongs to the workbench even while unregistered.
		if ((owner && (!owner.extensionId || id === 'timeline.localHistory'))
			|| (other && !ExtensionIdentifier.equals(other.owner?.extensionId, owner?.extensionId))
			|| (existing && !ExtensionIdentifier.equals(existing.owner?.extensionId, owner?.extensionId))
			|| (existing?.owner && owner && (existing.owner.hostKind !== owner.hostKind || existing.owner.generation >= owner.generation))) {
			throw new Error(`Timeline Provider ${id} already exists.`);
		}
	}

	registerTimelineProvider(provider: TimelineProvider, owner?: TimelineProviderOwner): IDisposable {
		this.logService.trace(`TimelineService#registerTimelineProvider: id=${provider.id}`);

		const id = provider.id;
		// A restarted extension host can register a replacement before the previous host has shut down.
		const existing = this.providers.get(id);
		this.checkOwner(id, owner, existing, this.workspaceProviders.get(id));
		if (existing && existing.provider !== provider) {
			this.providers.deleteAndDispose(id);
			try {
				existing.provider.dispose();
			} catch (error) {
				this.logService.error(error);
			}
		}

		const registration = new ProviderRegistration(provider, owner);
		this.providers.set(id, registration);
		this.updateHasProviderContext();
		if (provider.onDidChange) {
			registration.add(provider.onDidChange(uris => this._onDidChangeTimeline.fire({ id, workspace: false, uris })));
		}
		this._onDidChangeProviders.fire(existing ? { removed: [id], added: [id] } : { added: [id] });

		return {
			dispose: () => {
				if (!registration.isDisposed) {
					this.unregisterTimelineProvider(id);
				}
			}
		};
	}

	unregisterTimelineProvider(id: string): void {
		this.logService.trace(`TimelineService#unregisterTimelineProvider: id=${id}`);

		if (!this.providers.has(id)) {
			return;
		}

		this.providers.deleteAndDispose(id);

		this.updateHasProviderContext();

		this.fireProviderRemoved(id);
	}

	registerWorkspaceTimelineProvider(provider: WorkspaceTimelineProvider, owner?: TimelineProviderOwner): IDisposable {
		this.logService.trace(`TimelineService#registerWorkspaceTimelineProvider: id=${provider.id}`);

		const id = provider.id;
		// A restarted extension host can register a replacement before the previous host has shut down.
		const existing = this.workspaceProviders.get(id);
		this.checkOwner(id, owner, existing, this.providers.get(id));
		if (existing && existing.provider !== provider) {
			this.workspaceProviders.deleteAndDispose(id);
			try {
				existing.provider.dispose();
			} catch (error) {
				this.logService.error(error);
			}
		}

		const registration = new ProviderRegistration(provider, owner);
		this.workspaceProviders.set(id, registration);
		this.updateHasProviderContext();
		if (provider.onDidChange) {
			registration.add(provider.onDidChange(() => this._onDidChangeTimeline.fire({ id, workspace: true, uris: undefined })));
		}
		this._onDidChangeProviders.fire(existing ? { removed: [id], added: [id] } : { added: [id] });

		return {
			dispose: () => {
				if (!registration.isDisposed) {
					this.unregisterWorkspaceTimelineProvider(id);
				}
			}
		};
	}

	unregisterWorkspaceTimelineProvider(id: string): void {
		this.logService.trace(`TimelineService#unregisterWorkspaceTimelineProvider: id=${id}`);

		if (!this.workspaceProviders.has(id)) {
			return;
		}

		this.workspaceProviders.deleteAndDispose(id);

		this.updateHasProviderContext();

		this.fireProviderRemoved(id);
	}

	private fireProviderRemoved(id: string): void {
		// A file and a workspace timeline provider can share an id, so when one of them remains, its source is reloaded
		if (this.providers.has(id) || this.workspaceProviders.has(id)) {
			this._onDidChangeProviders.fire({ removed: [id], added: [id] });
		} else {
			this._onDidChangeProviders.fire({ removed: [id] });
		}
	}

	async setUri(uri: URI | undefined): Promise<void> {
		// Wait for the view to be created and visible, otherwise it would miss the new uri or skip loading it
		await this.viewsService.openView(TimelinePaneId, true);
		this._onDidChangeUri.fire(uri);
	}

	setEditable(item: TimelineItemIdentifier, data: IEditableData | null): void {
		this._editable = data ? { item, data } : undefined;
		this._onDidChangeEditable.fire();
	}

	private updateHasProviderContext() {
		this.hasProviderContext.set(this.providers.size !== 0 || this.workspaceProviders.size !== 0);
		this.hasWorkspaceProviderContext.set(this.workspaceProviders.size !== 0);
	}
}
