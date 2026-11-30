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
import type { BrowserImportLease } from 'becoder-oj-connect';
import { problemImportTarget, type ImportOptions, type ImportTarget } from './importTarget';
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
	selectFolder(folders: readonly string[]): Promise<string | undefined>;
	directories(): SiteDirectories;
	byContest?(): boolean;
	acquireLease?(root: string): Promise<() => Promise<void>>;
	claimBrowserImport?(requestId: string): Promise<BrowserImportLease>;
	assertAssociation?(sourceUri: string, problem: ProblemDocument['ref']): Promise<void>;
	open(sourceUri: string, document: ProblemDocument, signal: AbortSignal, presentation: ImportPresentation): Promise<void>;
	acquired?(document: ProblemDocument, sourceUri: string, acquisition: IBeaconAcquisition | undefined): Promise<void>;
}
export class ImportController {
	private active: AbortController | undefined;
	private requestId: string | undefined;
	private readonly cancelledRequests = new Set<string>();
	private disposed = false;
	constructor(private readonly adapters: readonly OjAdapter[], private readonly host: ImportHost, private readonly store = new SourceStore()) { }
	async import(input: unknown, requestId?: string, acquisition?: IBeaconAcquisition, suppliedSettings?: ProblemImportSettings, suppliedPresentation?: ImportPresentation): Promise<{ sourceUri: string } | undefined> {
		if (requestId && this.cancelledRequests.delete(requestId)) { throw new DOMException('Import cancelled.', 'AbortError'); }
		if (this.disposed || this.active) { throw new Error('A problem import is already in progress or OJ Connect is stopped.'); }
		const controller = new AbortController(); this.active = controller; this.requestId = requestId;
		let release: (() => Promise<void>) | undefined;
		try {
			const presentation = readPresentation(suppliedPresentation);
			const settings = readImportSettings(suppliedSettings ?? { byContest: this.host.byContest?.() ?? true, directories: this.host.directories() });
			const document = validateProblem(input), adapter = this.adapters.find(item => item.site === document.ref.site);
			if (!adapter) { throw new Error('This site is not available yet.'); }
			const reservation = requestId ? await this.host.claimBrowserImport?.(requestId) : undefined;
			if (reservation) { release = () => reservation.release(); }
			const signal = reservation ? AbortSignal.any([controller.signal, reservation.signal]) : controller.signal;
			signal.throwIfAborted(); reservation?.assertCurrent();
			const folders = [...this.host.folders()];
			if (!folders.length) { throw new Error('Open a folder before importing a problem.'); }
			const roots = new Map(folders.map(folder => { try { return [folder, captureSourceRoot(folder)] as const; } catch { return [folder, undefined] as const; } }));
			const root = reservation?.root ?? (folders.length === 1 ? folders[0] : await this.host.selectFolder(folders));
			signal.throwIfAborted(); if (!root) { return undefined; }
			if (!folders.includes(root) || !this.host.folders().includes(root)) { throw new Error('The selected workspace changed.'); }
			const originalRoot = roots.get(root);
			if (!originalRoot) { throw new Error('The selected workspace changed.'); }
			const checkRoot = () => { signal.throwIfAborted(); reservation?.assertCurrent(); originalRoot(); };
			checkRoot();
			if (!reservation) { release = await this.host.acquireLease?.(root); }
			signal.throwIfAborted();
			checkRoot();
			if (!this.host.folders().includes(root)) { throw new Error('The selected workspace changed.'); }
			const target = problemImportTarget(document.ref, settings.directories[document.ref.site], adapter.fileName(document.ref), { root, byContest: settings.byContest, contestTitle: document.contestTitle, signal });
			const result = await this.store.openOrCreate(root, target.directory, target.fileName, signal, target.subdirectory);
			signal.throwIfAborted();
			const sourceUri = pathToFileURL(result.sourcePath).href;
			await this.host.assertAssociation?.(sourceUri, document.ref);
			signal.throwIfAborted();
			checkRoot();
			await this.host.open(sourceUri, document, signal, presentation);
			checkRoot();
			try { await this.host.acquired?.(document, sourceUri, acquisition); } catch { /* Evidence storage cannot undo a successful user import. */ }
			return { sourceUri };
		} finally { try { await release?.(); } finally { this.active = undefined; this.requestId = undefined; } }
	}
	cancel(requestId: string): void {
		if (!requestId) { return; }
		if (this.requestId === requestId) { this.active?.abort(); return; }
		// A navigation may cancel the command while its extension is still activating.
		this.cancelledRequests.add(requestId);
		if (this.cancelledRequests.size > 64) { this.cancelledRequests.delete(this.cancelledRequests.values().next().value!); }
	}
	dispose(): void { this.disposed = true; this.active?.abort(); }
}
