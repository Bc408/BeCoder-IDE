/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { pathToFileURL } from 'url';
import type { OjAdapter } from './adapters/adapter';
import { type ProblemDocument, validateProblem } from './domain';
import { readImportSettings, type ProblemImportSettings, type SiteDirectories } from './settings';
import { SourceStore, captureSourceRoot } from './sourceStore';
import { browserProblem } from './browserProblem';
import type { IBeaconAcquisition } from 'becoder-beacon';
import { problemImportTarget, type ImportOptions, type ImportTarget } from './importTarget';
import { locateProblemSource } from './sourceLocator';
import { readPresentation, type ImportPresentation } from './presentation';

export function browserImportTarget(input: string, directories: () => SiteDirectories, adapters: readonly OjAdapter[], options?: ImportOptions): ImportTarget | undefined {
	const problem = browserProblem(input);
	if (!problem) { return undefined; }
	const adapter = adapters.find(adapter => adapter.site === problem.site);
	if (!adapter) { return undefined; }
	return problemImportTarget(problem, directories()[problem.site], adapter.fileName(problem), options);
}

export interface ImportHost {
	folders(): readonly string[];
	directories(): SiteDirectories;
	byContest?(): boolean;
	acquireLease?(root: string): Promise<() => Promise<void>>;
	assertAssociation?(sourceUri: string, problem: ProblemDocument['ref']): Promise<void>;
	open(sourceUri: string, document: ProblemDocument, signal: AbortSignal, presentation: ImportPresentation): Promise<void>;
	acquired?(document: ProblemDocument, sourceUri: string, acquisition: IBeaconAcquisition | undefined): Promise<void>;
}
export class ImportController {
	private active: AbortController | undefined;
	private requestId: string | undefined;
	private readonly cancelledRequests = new Set<string>();
	private browserGet: { requestId: string; root: string; controller: AbortController; assertRoot(): void } | undefined;
	private disposed = false;
	constructor(private readonly adapters: readonly OjAdapter[], private readonly host: ImportHost, private readonly store = new SourceStore()) { }
	beginBrowserGet(requestId: string): void {
		if (!requestId || this.disposed || this.active || this.browserGet) { throw new Error('A problem import is already in progress or OJ Connect is stopped.'); }
		if (this.cancelledRequests.delete(requestId)) { throw new DOMException('Import cancelled.', 'AbortError'); }
		const root = this.singleRoot();
		this.browserGet = { requestId, root, controller: new AbortController(), assertRoot: captureSourceRoot(root) };
	}
	endBrowserGet(requestId: string): void {
		this.cancel(requestId);
		if (this.browserGet?.requestId === requestId) { this.browserGet = undefined; }
	}
	private singleRoot(): string {
		const folders = this.host.folders();
		if (!folders.length) { throw new Error('Open a folder before importing a problem.'); }
		if (folders.length !== 1) { throw new Error('oj-connect-single-folder-required'); }
		return folders[0];
	}
	async prepareSource(document: ProblemDocument, settings: ProblemImportSettings, beforeWrite?: () => void, signal: AbortSignal = new AbortController().signal, expectedRoot?: string): Promise<string> {
		const root = this.singleRoot(), originalRoot = captureSourceRoot(root);
		const checkRoot = () => {
			signal.throwIfAborted(); originalRoot();
			if (this.disposed || this.singleRoot() !== root || expectedRoot !== undefined && expectedRoot !== root) { throw new Error('The selected workspace changed.'); }
		};
		checkRoot();
		const adapter = this.adapters.find(item => item.site === document.ref.site);
		if (!adapter) { throw new Error('This site is not available yet.'); }
		const release = await this.host.acquireLease?.(root);
		try {
			checkRoot(); beforeWrite?.();
			const located = locateProblemSource(root, document.ref, settings, adapter.fileName(document.ref), document.contestTitle);
			let sourcePath = located.sourcePath;
			if (!sourcePath) {
				const target = problemImportTarget(document.ref, settings.directories[document.ref.site], adapter.fileName(document.ref), { root, byContest: settings.byContest, contestTitle: document.contestTitle, signal });
				sourcePath = (await this.store.openOrCreate(root, target.directory, target.fileName, signal, target.subdirectory)).sourcePath;
			}
			checkRoot();
			const sourceUri = pathToFileURL(sourcePath).href;
			await this.host.assertAssociation?.(sourceUri, document.ref);
			checkRoot();
			return sourceUri;
		} finally { await release?.(); }
	}
	async import(input: unknown, requestId?: string, acquisition?: IBeaconAcquisition, suppliedSettings?: ProblemImportSettings, suppliedPresentation?: ImportPresentation): Promise<{ sourceUri: string }> {
		if (requestId && this.cancelledRequests.delete(requestId)) { throw new DOMException('Import cancelled.', 'AbortError'); }
		if (this.disposed || this.active) { throw new Error('A problem import is already in progress or OJ Connect is stopped.'); }
		const controller = new AbortController(); this.active = controller; this.requestId = requestId;
		try {
			const presentation = readPresentation(suppliedPresentation);
			if (presentation.browserGetRequestId !== undefined && presentation.browserGetRequestId !== requestId) { throw new DOMException('Import cancelled.', 'AbortError'); }
			const settings = readImportSettings(suppliedSettings ?? { byContest: this.host.byContest?.() ?? true, directories: this.host.directories() });
			const document = validateProblem(input);
			const operation = requestId ? this.browserGet : undefined;
			if (requestId && operation?.requestId !== requestId) { throw new DOMException('Import cancelled.', 'AbortError'); }
			const signal = operation ? AbortSignal.any([controller.signal, operation.controller.signal]) : controller.signal;
			operation?.assertRoot(); signal.throwIfAborted();
			const root = operation?.root ?? this.singleRoot();
			const sourceUri = await this.prepareSource(document, settings, undefined, signal, root);
			const checkRoot = () => { signal.throwIfAborted(); operation?.assertRoot(); if (this.singleRoot() !== root) { throw new Error('The selected workspace changed.'); } };
			checkRoot();
			await this.host.open(sourceUri, document, signal, presentation);
			checkRoot();
			try { await this.host.acquired?.(document, sourceUri, acquisition); } catch { /* Evidence storage cannot undo a successful user import. */ }
			return { sourceUri };
		} finally { this.active = undefined; this.requestId = undefined; }
	}
	cancel(requestId: string): void {
		if (!requestId) { return; }
		if (this.browserGet?.requestId === requestId) { this.browserGet.controller.abort(); }
		if (this.requestId === requestId) { this.active?.abort(); return; }
		// A navigation may cancel the command while its extension is still activating.
		this.cancelledRequests.add(requestId);
		if (this.cancelledRequests.size > 64) { this.cancelledRequests.delete(this.cancelledRequests.values().next().value!); }
	}
	dispose(): void { this.disposed = true; this.active?.abort(); this.browserGet?.controller.abort(); this.browserGet = undefined; }
}
