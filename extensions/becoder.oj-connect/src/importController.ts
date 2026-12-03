/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import type { PreparedSource, SourcePreparationApi, SourceTarget, SourceImportLease, SourcePresentation } from 'becoder-source';
import type { OjAdapter } from './adapters/adapter';
import { type ProblemDocument, validateProblem } from './domain';
import { readImportSettings, type ProblemImportSettings, type SiteDirectories } from './settings';
import { browserProblem } from './browserProblem';
import type { IBeaconAcquisition } from 'becoder-beacon';
import { problemImportTarget, type ImportOptions, type ImportTarget } from './importTarget';
import { readPresentation, type ImportPresentation } from './presentation';

/** Request ownership must be captured before the website read or any asynchronous selection. */
function captureSourceRoot(root: string): () => void {
	root = path.resolve(root);
	const same = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
	const identity = fs.lstatSync(root, { bigint: true }), canonical = fs.realpathSync(root);
	if (identity.isSymbolicLink() || !identity.isDirectory() || !same(root, canonical)) { throw new Error('The workspace path is redirected.'); }
	return () => {
		const current = fs.lstatSync(root, { bigint: true });
		if (current.isSymbolicLink() || !current.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino || !same(fs.realpathSync(root), canonical)) { throw new Error('The selected workspace changed.'); }
	};
}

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
	acquireLease(root: string): Promise<SourceImportLease>;
	sources(): Promise<SourcePreparationApi>;
	withoutSourceFollowing<T>(operation: () => Promise<T>): Promise<T>;
	readAssociation?(root: string, target: SourceTarget, document: ProblemDocument): Promise<{ readonly sourceUri: string; assertCurrent(): void } | undefined>;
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
	private preparing = false;
	constructor(private readonly adapters: readonly OjAdapter[], private readonly host: ImportHost) { }
	beginBrowserGet(requestId: string): void {
		if (!requestId || this.disposed || this.active || this.browserGet || this.preparing) { throw new Error('A problem import is already in progress or OJ Connect is stopped.'); }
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
	async withPreparedSource<T>(document: ProblemDocument, settings: ProblemImportSettings, presentation: SourcePresentation, signal: AbortSignal, assertCurrent: () => void, use: (source: PreparedSource, lease: SourceImportLease) => Promise<T>): Promise<T> {
		if (this.preparing || this.disposed) { throw new Error('A problem import is already in progress or OJ Connect is stopped.'); }
		const root = this.singleRoot(), originalRoot = captureSourceRoot(root);
		const check = () => {
			signal.throwIfAborted(); originalRoot(); assertCurrent();
			if (this.disposed || this.singleRoot() !== root) { throw new Error('The selected workspace changed.'); }
		};
		check();
		const adapter = this.adapters.find(item => item.site === document.ref.site);
		if (!adapter) { throw new Error('This site is not available yet.'); }
		this.preparing = true;
		let lease: SourceImportLease | undefined;
		try {
			lease = await this.host.acquireLease(root);
			const checkLease = () => { check(); lease!.assertCurrent(); };
			checkLease();
			return await this.host.withoutSourceFollowing(async () => {
				const named = problemImportTarget(document.ref, settings.directories[document.ref.site], adapter.fileName(document.ref), { root, byContest: settings.byContest, contestTitle: document.contestTitle, signal });
				const target = { directories: [named.directory, ...(named.subdirectory ? [named.subdirectory] : [])], stem: named.fileName.slice(0, -4) };
				const association = await this.host.readAssociation?.(root, target, document);
				const guard = () => { checkLease(); association?.assertCurrent(); };
				guard();
				const sources = await this.host.sources(); guard();
				const source = await sources.prepareSource({
					root, target, signal, presentation, associatedSourceUri: association?.sourceUri,
					assertCurrent: guard, assertAssociation: async uri => { guard(); await this.host.assertAssociation?.(uri, document.ref); guard(); }
				});
				guard();
				const result = await use(source, { root: lease!.root, assertCurrent: checkLease, release: () => lease!.release() }); checkLease(); return result;
			});
		} finally {
			try { await lease?.release(); } finally { this.preparing = false; }
		}
	}
	async import(input: unknown, requestId?: string, acquisition?: IBeaconAcquisition, suppliedSettings?: ProblemImportSettings, suppliedPresentation?: ImportPresentation): Promise<{ sourceUri: string }> {
		if (requestId && this.cancelledRequests.delete(requestId)) { throw new DOMException('Import cancelled.', 'AbortError'); }
		if (this.disposed || this.active || this.preparing) { throw new Error('A problem import is already in progress or OJ Connect is stopped.'); }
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
			const checkRoot = () => { signal.throwIfAborted(); operation?.assertRoot(); if (this.singleRoot() !== root) { throw new Error('The selected workspace changed.'); } };
			checkRoot();
			return await this.withPreparedSource(document, settings, { kind: 'problem', ...presentation }, signal, checkRoot, async ({ sourceUri }) => {
				await this.host.open(sourceUri, document, signal, presentation); checkRoot();
				try { await this.host.acquired?.(document, sourceUri, acquisition); } catch { /* Evidence storage cannot undo a successful user import. */ }
				checkRoot(); return { sourceUri };
			});
		} finally { if (this.active === controller) { this.active = undefined; this.requestId = undefined; } }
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
