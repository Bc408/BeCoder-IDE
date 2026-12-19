/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../base/common/event.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { Disposable, DisposableMap } from '../../../base/common/lifecycle.js';
import { URI, UriComponents } from '../../../base/common/uri.js';
import { ILogService } from '../../../platform/log/common/log.js';
import { MainContext, MainThreadTimelineShape, ExtHostTimelineShape, ExtHostContext } from '../common/extHost.protocol.js';
import { extHostNamedCustomer, IExtHostContext } from '../../services/extensions/common/extHostCustomers.js';
import { TimelineOptions, TimelineProviderDescriptor, ITimelineService, Timeline, WorkspaceTimelineProviderDescriptor } from '../../contrib/timeline/common/timeline.js';
import { revive } from '../../../base/common/marshalling.js';

@extHostNamedCustomer(MainContext.MainThreadTimeline)
export class MainThreadTimeline extends Disposable implements MainThreadTimelineShape {
	private static _nextGeneration = 0;
	private readonly _generation = ++MainThreadTimeline._nextGeneration;
	private readonly _hostKind: IExtHostContext['extensionHostKind'];
	private readonly _proxy: ExtHostTimelineShape;
	private readonly _providerEmitters = this._register(new DisposableMap<string, Emitter<readonly URI[] | undefined>>());
	private readonly _workspaceProviderEmitters = this._register(new DisposableMap<string, Emitter<void>>());

	constructor(
		context: IExtHostContext,
		@ILogService private readonly logService: ILogService,
		@ITimelineService private readonly _timelineService: ITimelineService
	) {
		super();
		this._hostKind = context.extensionHostKind;
		this._proxy = context.getProxy(ExtHostContext.ExtHostTimeline);
	}

	private registerProvider<T>(id: string, emitters: DisposableMap<string, Emitter<T>>, register: (emitter: Emitter<T>) => void): void {
		if (this._store.isDisposed || emitters.has(id)) {
			throw new Error(`Timeline Provider ${id} already exists.`);
		}
		const emitter = new Emitter<T>();
		emitters.set(id, emitter);
		try {
			register(emitter);
		} catch (error) {
			// A rejected registration must not gain the ability to unregister the existing source.
			emitters.deleteAndDispose(id);
			throw error;
		}
	}

	$registerTimelineProvider(provider: TimelineProviderDescriptor, extensionId: string): void {
		this.logService.trace(`MainThreadTimeline#registerTimelineProvider: id=${provider.id}`);

		const proxy = this._proxy;

		this.registerProvider(provider.id, this._providerEmitters, onDidChange => {
			this._timelineService.registerTimelineProvider({
				...provider,
				onDidChange: onDidChange.event,
				async provideTimeline(uri: URI, options: TimelineOptions, token: CancellationToken) {
					return revive<Timeline>(await proxy.$getTimeline(provider.id, uri, options, token));
				},
				dispose: () => this._providerEmitters.deleteAndDispose(provider.id)
			}, { extensionId, hostKind: this._hostKind, generation: this._generation });
		});
	}

	$unregisterTimelineProvider(id: string): void {
		this.logService.trace(`MainThreadTimeline#unregisterTimelineProvider: id=${id}`);

		if (this._providerEmitters.has(id)) {
			this._timelineService.unregisterTimelineProvider(id);
			this._providerEmitters.deleteAndDispose(id);
		}
	}

	$registerWorkspaceTimelineProvider(provider: WorkspaceTimelineProviderDescriptor, extensionId: string): void {
		this.logService.trace(`MainThreadTimeline#registerWorkspaceTimelineProvider: id=${provider.id}`);

		const proxy = this._proxy;

		this.registerProvider(provider.id, this._workspaceProviderEmitters, onDidChange => {
			this._timelineService.registerWorkspaceTimelineProvider({
				...provider,
				onDidChange: onDidChange.event,
				async provideWorkspaceTimeline(options: TimelineOptions, token: CancellationToken) {
					return revive<Timeline>(await proxy.$getTimeline(provider.id, undefined, options, token));
				},
				dispose: () => this._workspaceProviderEmitters.deleteAndDispose(provider.id)
			}, { extensionId, hostKind: this._hostKind, generation: this._generation });
		});
	}

	$unregisterWorkspaceTimelineProvider(id: string): void {
		this.logService.trace(`MainThreadTimeline#unregisterWorkspaceTimelineProvider: id=${id}`);

		if (this._workspaceProviderEmitters.has(id)) {
			this._timelineService.unregisterWorkspaceTimelineProvider(id);
			this._workspaceProviderEmitters.deleteAndDispose(id);
		}
	}

	$emitTimelineChangeEvent(id: string, uris: UriComponents[] | undefined): void {
		this.logService.trace(`MainThreadTimeline#emitChangeEvent: id=${id}, uris=${uris?.map(uri => URI.revive(uri).toString(true)).join(', ')}`);

		this._providerEmitters.get(id)?.fire(uris?.map(uri => URI.revive(uri)));
	}

	$emitWorkspaceTimelineChangeEvent(id: string): void {
		this.logService.trace(`MainThreadTimeline#emitWorkspaceChangeEvent: id=${id}`);

		this._workspaceProviderEmitters.get(id)?.fire();
	}

	override dispose(): void {
		for (const id of this._providerEmitters.keys()) {
			this.$unregisterTimelineProvider(id);
		}
		for (const id of this._workspaceProviderEmitters.keys()) {
			this.$unregisterWorkspaceTimelineProvider(id);
		}
		super.dispose();
	}
}
