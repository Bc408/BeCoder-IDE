/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { Schemas } from '../../../../../base/common/network.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { EditorActivation } from '../../../../../platform/editor/common/editor.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { GroupDirection, IEditorGroup, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { editorGroupToColumn } from '../../../../services/editor/common/editorGroupColumn.js';
import { IBrowserViewWorkbenchService } from '../../common/browserView.js';
import { registerRecordLayout, releaseRecordLayout } from '../../../webviewPanel/browser/webviewWorkbenchService.js';
import { GroupModelChangeKind } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';

interface IOjProblemLayoutRequest {
	readonly sourceUri: string;
	readonly readingGroupId?: number;
	readonly statementOnLeft?: boolean;
	readonly browserGetRequestId?: string;
}

const browserGetLayouts = new Map<string, AbortSignal>();

/** The browser action owns this signal only until its complete import has retired. */
export function registerBrowserGetLayout(requestId: string, signal: AbortSignal): IDisposable {
	browserGetLayouts.set(requestId, signal);
	return toDisposable(() => { if (browserGetLayouts.get(requestId) === signal) { browserGetLayouts.delete(requestId); } });
}

interface IOjProblemLayout {
	readonly source: IEditorGroup;
	readonly sourceInput: EditorInput;
	readonly reading: IEditorGroup;
	readonly created?: IEditorGroup;
}

interface ILayoutServices { readonly groups: IEditorGroupsService; readonly editors: IEditorService; readonly browsers: IBrowserViewWorkbenchService }

function layoutServices(accessor: ServicesAccessor): ILayoutServices {
	return { groups: accessor.get(IEditorGroupsService), editors: accessor.get(IEditorService), browsers: accessor.get(IBrowserViewWorkbenchService) };
}

function removeEmptyCreatedGroup(groups: IEditorGroupsService, created: IEditorGroup | undefined): void {
	if (created && created.count === 0 && groups.getGroup(created.id) === created) {
		groups.getPart(created).removeGroup(created);
	}
}

function layoutRequest(request: IOjProblemLayoutRequest): { resource: URI; checkGet(): void } {
	if (!request || typeof request.sourceUri !== 'string' || !request.sourceUri ||
		(request.statementOnLeft !== undefined && typeof request.statementOnLeft !== 'boolean') ||
		(request.browserGetRequestId !== undefined && (typeof request.browserGetRequestId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(request.browserGetRequestId))) ||
		(request.readingGroupId !== undefined && (!Number.isInteger(request.readingGroupId) || request.readingGroupId < 0))) {
		throw new Error(localize('browser.problem.sourceRequired', 'A source file is required for the problem layout.'));
	}
	const getSignal = request.browserGetRequestId === undefined ? undefined : browserGetLayouts.get(request.browserGetRequestId);
	const checkGet = () => {
		if (request.browserGetRequestId !== undefined && (!getSignal || getSignal.aborted || browserGetLayouts.get(request.browserGetRequestId) !== getSignal)) { throw new CancellationError(); }
	};
	checkGet();
	const resource = URI.parse(request.sourceUri, true);
	if (resource.scheme !== Schemas.file || !resource.path || resource.path.endsWith('/') || resource.query || resource.fragment) {
		throw new Error(localize('browser.problem.invalidSource', 'The problem source file URI is invalid.'));
	}
	return { resource, checkGet };
}

/** Capture before source resolution, compiler prompts or network waits. Never open a source here. */
CommandsRegistry.registerCommand('_becoder.ojConnect.captureRecordLayout', (accessor, request: { sourceUri?: string; statementOnLeft: boolean }) => {
	const { groups, browsers } = layoutServices(accessor);
	const origin = groups.activeGroup, part = groups.getPart(origin);
	const resource = request.sourceUri === undefined ? undefined : layoutRequest({ sourceUri: request.sourceUri }).resource;
	const direction = request.statementOnLeft === true ? GroupDirection.LEFT : GroupDirection.RIGHT;
	// A statement button can precede (asynchronous) source resolution. Its own
	// focused reading page must stay selected; never guess a different source.
	const source = resource && (origin.findEditors(resource).length ? origin : part.groups.find(group => group.findEditors(resource).length));
	const sourceInput = source && resource && source.findEditors(resource)[0];
	const reading = source ? part.findGroup({ direction }, source) : origin;
	const readingInput = reading?.activeEditor;
	const browser = readingInput ? [...browsers.getKnownBrowserViews().values()].find(input => input === readingInput) : undefined;
	const model = browser?.model;
	const id = generateUuid(), listeners = new DisposableStore();
	let changed = false;
	const invalidate = () => { changed = true; listeners.dispose(); };
	// An away-and-back switch is also a later user choice, even if the final
	// column, URL and active input happen to look identical.
	listeners.add(groups.onDidChangeActiveGroup(invalidate));
	listeners.add(groups.onDidMoveGroup(invalidate));
	listeners.add(groups.onDidAddGroup(invalidate));
	listeners.add(groups.onDidRemoveGroup(invalidate));
	// Model selection is synchronous; onDidActiveEditorChange waits for the pane to load.
	for (const group of [source, reading]) {
		if (!group) { continue; }
		listeners.add(group.onDidModelChange(event => {
			if (event.kind === GroupModelChangeKind.EDITOR_ACTIVE || event.kind === GroupModelChangeKind.EDITORS_SELECTION) { invalidate(); }
		}));
	}
	if (model) {
		listeners.add(model.onWillNavigate(invalidate));
		listeners.add(model.onDidNavigate(invalidate));
		listeners.add(model.onDidClose(invalidate));
		listeners.add(model.onWillDispose(invalidate));
		listeners.add(model.onDidChangeLoadingState(event => { if (event.loading) { invalidate(); } }));
	}
	const live = (group: IEditorGroup | undefined): group is IEditorGroup => !!group && groups.getGroup(group.id) === group && groups.getPart(group) === part;
	registerRecordLayout(groups, {
		id, dispose: () => listeners.dispose(),
		resolve: () => {
			if (!changed && source === origin && groups.activeGroup === source && live(source) && resource && sourceInput && !sourceInput.isDisposed()
				&& source.activeEditor === sourceInput && source.findEditors(resource).includes(sourceInput) && part.findGroup({ direction }, source) === reading
				&& (!reading || live(reading) && reading !== source && reading.activeEditor === readingInput && !reading.isLocked)
				&& browser?.model === model) {
				if (reading) { return { group: reading, inactive: false }; }
				try { return { group: part.addGroup(source, direction), inactive: false }; }
				catch { /* A failed split must not lose a confirmed receipt. */ }
			}
			// A changed or closed pair must not create a split, move a tab or
			// select the receipt over the user's new editor (including one group).
			// An empty group always selects its first tab, even for inactive opens.
			const group = live(reading) && reading.count ? reading : live(source) && source.count ? source : groups.activeGroup;
			return { group, inactive: true };
		}
	});
	return id;
});

CommandsRegistry.registerCommand('_becoder.ojConnect.releaseRecordLayout', (accessor, id: string) => {
	releaseRecordLayout(accessor.get(IEditorGroupsService), id);
});

async function prepareLayout(services: ILayoutServices, request: IOjProblemLayoutRequest): Promise<IOjProblemLayout> {
	const { resource, checkGet } = layoutRequest(request);
	const { groups, editors, browsers } = services;
	const anchor = request.readingGroupId === undefined ? undefined : groups.getGroup(request.readingGroupId);
	if (request.readingGroupId !== undefined && !anchor) {
		throw new Error(localize('browser.problem.groupClosed', 'The problem editor group was closed.'));
	}
	const part = groups.getPart(anchor ?? groups.activeGroup);
	const owner = part.groups.find(group => group === groups.activeGroup && group.findEditors(resource).length > 0)
		?? part.groups.find(group => group.findEditors(resource).length > 0);
	let source: IEditorGroup, reading: IEditorGroup, created: IEditorGroup | undefined;
	if (anchor) {
		reading = anchor;
		const direction = request.statementOnLeft === true ? GroupDirection.RIGHT : GroupDirection.LEFT;
		source = part.findGroup({ direction }, reading) ?? (created = part.addGroup(reading, direction));
	} else {
		source = owner ?? groups.activeGroup;
		const direction = request.statementOnLeft === true ? GroupDirection.LEFT : GroupDirection.RIGHT;
		reading = part.findGroup({ direction }, source) ?? (created = part.addGroup(source, direction));
	}
	const input = owner?.findEditors(resource)[0], capturedInput = anchor?.activeEditor;
	const browser = capturedInput ? [...browsers.getKnownBrowserViews().values()].find(value => value === capturedInput) : undefined;
	const model = browser?.model, url = model?.url, storageScope = model?.storageScope;
	const listeners = new DisposableStore();
	let invalidated = false;
	const invalidate = () => { invalidated = true; };
	listeners.add(source.onWillDispose(invalidate));
	listeners.add(source.onWillCloseEditor(event => { if (event.editor.resource?.toString() === resource.toString()) { invalidate(); } }));
	listeners.add(reading.onWillDispose(invalidate));
	listeners.add(browsers.onDidChangeStorageScope(invalidate));
	if (input) { listeners.add(input.onWillDispose(invalidate)); }
	if (capturedInput && capturedInput !== input) { listeners.add(capturedInput.onWillDispose(invalidate)); }
	if (anchor && capturedInput && capturedInput !== input) { listeners.add(anchor.onWillCloseEditor(event => { if (event.editor === capturedInput) { invalidate(); } })); }
	if (model) {
		listeners.add(model.onWillNavigate(invalidate));
		listeners.add(model.onDidNavigate(invalidate));
		listeners.add(model.onDidChangeLoadingState(event => { if (event.loading) { invalidate(); } }));
		listeners.add(model.onDidClose(invalidate));
		listeners.add(model.onWillDispose(invalidate));
	}
	try {
		// A source in another editor part remains there; opening its resource shares the existing document.
		if (input && owner && owner !== source && !owner.moveEditor(input, source, { pinned: true, preserveFocus: true, activation: EditorActivation.PRESERVE })) {
			throw new Error(localize('browser.problem.moveFailed', 'Could not move the source editor into the problem layout.'));
		}
		checkGet();
		const opened = input
			? await editors.openEditor(input, { pinned: true, preserveFocus: true, activation: EditorActivation.PRESERVE }, source)
			: await editors.openEditor({ resource, options: { pinned: true, preserveFocus: true, activation: EditorActivation.PRESERVE } }, source);
		checkGet();
		const sourceInput = source.findEditors(resource)[0];
		if (invalidated || input?.isDisposed() || capturedInput?.isDisposed() || (model && (browser?.model !== model || model.url !== url || model.storageScope !== storageScope || model.loading)) ||
			!opened || !sourceInput || sourceInput.isDisposed() || source.activeEditor !== sourceInput || opened.input !== sourceInput || groups.getGroup(source.id) !== source || groups.getGroup(reading.id) !== reading || groups.getPart(source) !== part || groups.getPart(reading) !== part) {
			throw new Error(localize('browser.problem.layoutChanged', 'The problem editor layout changed while opening the source.'));
		}
		source.focus();
		return { source, sourceInput, reading, created };
	} catch (error) {
		removeEmptyCreatedGroup(groups, created);
		throw error;
	} finally {
		listeners.dispose();
	}
}

function columns(groups: IEditorGroupsService, layout: IOjProblemLayout): { sourceColumn: number; readingColumn: number } {
	const sourceColumn = editorGroupToColumn(groups, layout.source) + 1, readingColumn = editorGroupToColumn(groups, layout.reading) + 1;
	if (groups.getGroup(layout.source.id) !== layout.source || groups.getGroup(layout.reading.id) !== layout.reading || sourceColumn < 1 || readingColumn < 1 || groups.getPart(layout.source) !== groups.getPart(layout.reading)) {
		throw new Error(localize('browser.problem.layoutChanged', 'The problem editor layout changed while opening the source.'));
	}
	return { sourceColumn, readingColumn };
}

/** Query the exact prepared inputs without moving, opening, creating or focusing anything. */
function readLayout(services: ILayoutServices, request: IOjProblemLayoutRequest): IOjProblemLayout {
	const { resource, checkGet } = layoutRequest(request), { groups } = services;
	const anchor = request.readingGroupId === undefined ? undefined : groups.getGroup(request.readingGroupId);
	if (request.readingGroupId !== undefined && !anchor) { throw new Error(localize('browser.problem.groupClosed', 'The problem editor group was closed.')); }
	const part = groups.getPart(anchor ?? groups.activeGroup);
	const source = anchor ? part.findGroup({ direction: request.statementOnLeft === true ? GroupDirection.RIGHT : GroupDirection.LEFT }, anchor)
		: part.groups.find(group => group === groups.activeGroup && group.findEditors(resource).length > 0) ?? part.groups.find(group => group.findEditors(resource).length > 0);
	const reading = anchor ?? (source && part.findGroup({ direction: request.statementOnLeft === true ? GroupDirection.LEFT : GroupDirection.RIGHT }, source));
	const sourceInput = source?.findEditors(resource)[0];
	checkGet();
	if (!source || !reading || source === reading || !sourceInput || sourceInput.isDisposed() || source.activeEditor !== sourceInput || groups.getGroup(source.id) !== source || groups.getGroup(reading.id) !== reading || groups.getPart(source) !== part || groups.getPart(reading) !== part) {
		throw new Error(localize('browser.problem.layoutChanged', 'The problem editor layout changed while opening the source.'));
	}
	return { source, sourceInput, reading };
}

CommandsRegistry.registerCommand('_becoder.ojConnect.readLayout', (accessor, request: IOjProblemLayoutRequest) => {
	const services = layoutServices(accessor);
	return columns(services.groups, readLayout(services, request));
});

CommandsRegistry.registerCommand('_becoder.ojConnect.prepareLayout', async (accessor, request: IOjProblemLayoutRequest) => {
	const services = layoutServices(accessor);
	return columns(services.groups, await prepareLayout(services, request));
});

CommandsRegistry.registerCommand('_becoder.ojConnect.openBrowserForSource', async (accessor, request: IOjProblemLayoutRequest & { readonly url: string }) => {
	const target = URL.parse(request?.url);
	if (!target || (target.protocol !== 'https:' && target.protocol !== 'http:') || target.username || target.password) {
		throw new Error(localize('browser.problem.invalidUrl', 'The problem page URL is invalid.'));
	}
	const services = layoutServices(accessor), { groups, editors, browsers } = services;
	const layout = await prepareLayout(services, request);
	const listeners = new DisposableStore();
	let invalidated = false;
	const invalidate = () => { invalidated = true; };
	listeners.add(layout.sourceInput.onWillDispose(invalidate));
	listeners.add(layout.source.onWillDispose(invalidate));
	listeners.add(layout.source.onWillCloseEditor(event => { if (event.editor === layout.sourceInput) { invalidate(); } }));
	listeners.add(layout.reading.onWillDispose(invalidate));
	listeners.add(browsers.onDidChangeStorageScope(invalidate));
	const sourceLive = () => !layout.sourceInput.isDisposed() && groups.getGroup(layout.source.id) === layout.source && layout.source.editors.includes(layout.sourceInput) && layout.source.activeEditor === layout.sourceInput;
	try {
		const existing = [...browsers.getKnownBrowserViews().values()].find(input => input.url === request.url && layout.reading.contains(input));
		const browser = existing ?? browsers.getOrCreateLazy(generateUuid(), { url: request.url });
		const opened = await editors.openEditor(browser, { pinned: true, preserveFocus: true, activation: EditorActivation.PRESERVE }, layout.reading);
		if (!opened) { throw new Error(localize('browser.problem.openFailed', 'Could not open the problem page.')); }
		if (invalidated || !sourceLive()) { throw new Error(localize('browser.problem.layoutChanged', 'The problem editor layout changed while opening the source.')); }
		return columns(groups, layout);
	} catch (error) {
		removeEmptyCreatedGroup(groups, layout.created);
		throw error;
	} finally {
		listeners.dispose();
		if (!invalidated && sourceLive()) { layout.source.focus(); }
	}
});
