/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { ImportedProblem, parseImportedProblem, sourceProblemIdentity } from './problem';
import { ImportResult, ProblemStore, ProblemStoreError, StoredProblem, safeSourceName } from './problemStore';
import { problemDisplayName, problemFileStem } from './importPreferences';
import type { SourcePreparationApi, SourceTarget, SourceImportLease } from 'becoder-source';
import { fileURLToPath } from 'url';
import * as fs from 'fs';
import { acquireWorkspaceLease } from './workspaceLease';
import type { BrowserImportLease } from 'becoder-oj-connect';
import { captureBrowserRoot } from './browserImport';

export interface ImportDestination { directory: string; fileName: string; subdirectory?: string; settings?: { readonly byContest: boolean; readonly directories: Readonly<Record<string, string>> } }
export interface ImportPresentation { readonly readingGroupId: number; readonly statementOnLeft: boolean }

function snapshotPresentation(value: ImportPresentation | undefined): ImportPresentation | undefined {
	if (value === undefined) { return undefined; }
	if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2 || !Object.hasOwn(value, 'readingGroupId') || !Object.hasOwn(value, 'statementOnLeft') || !Number.isSafeInteger(value.readingGroupId) || value.readingGroupId < 0 || typeof value.statementOnLeft !== 'boolean') {
		throw new ProblemStoreError('invalid-data', 'Invalid browser presentation.');
	}
	return Object.freeze({ readingGroupId: value.readingGroupId, statementOnLeft: value.statementOnLeft });
}

function validateDestination(destination: ImportDestination): void {
	const validDirectory = (value: unknown) => typeof value === 'string' && !!value && value !== '.' && value !== '..' && value.length <= 255 && value.trim() === value && !/[<>:"/\\|?*\x00-\x1f]/.test(value) && !/[. ]$/.test(value) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value);
	if (!validDirectory(destination.directory) || (destination.subdirectory !== undefined && !validDirectory(destination.subdirectory)) || typeof destination.fileName !== 'string' || !/^[A-Za-z0-9_@.-]+\.(?:c|cpp|cc|cxx)$/i.test(destination.fileName) || destination.fileName.length > 200 || destination.fileName.startsWith('.') || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(destination.fileName) || !/\.cpp$/i.test(destination.fileName)) { throw new ProblemStoreError('unsafe-path', 'Invalid import destination.'); }
}

function snapshotDestination(destination: ImportDestination): ImportDestination {
	validateDestination(destination);
	if (destination.settings === undefined) { return { ...destination }; }
	const settings = destination.settings, keys = ['luogu', 'atcoder', 'codeforces', 'nowcoder', 'lanqiao'];
	if (!settings || typeof settings.byContest !== 'boolean' || !settings.directories || typeof settings.directories !== 'object' || Object.keys(settings).length !== 2 || Object.keys(settings.directories).length !== keys.length || keys.some(key => typeof settings.directories[key] !== 'string') || keys.some(key => !Object.hasOwn(settings.directories, key))) { throw new ProblemStoreError('invalid-data', 'Invalid problem import settings.'); }
	return { ...destination, settings: Object.freeze({ byContest: settings.byContest, directories: Object.freeze({ ...settings.directories }) }) };
}

/** UI adapter supplies only folders from this window, never paths from the page. */
export interface ImportHost {
	workspaceFolders(): readonly string[];
	selectFolder(folders: readonly string[]): Promise<string | undefined>;
	requestWorkspace(): Promise<void>;
	claimBrowserImport?(requestId: string): BrowserImportLease;
	confirmReplacement(existing: StoredProblem): Promise<boolean>;
	showProblem(result: ImportResult, signal: AbortSignal, presentation?: ImportPresentation): Promise<void>;
	sources(): Promise<SourcePreparationApi>;
	resolveDestination?(folder: string, problem: ImportedProblem, destination: ImportDestination, signal: AbortSignal, assertCurrent: () => void): Promise<SourceTarget>;
}

export class ImportController {
	private active: AbortController | undefined;
	private disposed = false;
	private requestId: string | undefined;
	private readonly cancelledRequests = new Set<string>();

	constructor(private readonly host: ImportHost) { }
	get isBusy(): boolean { return !!this.active; }

	async import(json: string, pageUrl: string, destination?: ImportDestination, requestId?: string, presentation?: ImportPresentation): Promise<ImportResult | undefined> {
		if (requestId && this.cancelledRequests.delete(requestId)) { throw new DOMException('Import cancelled.', 'AbortError'); }
		if (this.disposed || this.active) {
			throw new ProblemStoreError('busy', 'An import is already active or this window is closed.');
		}
		const controller = new AbortController();
		this.active = controller;
		this.requestId = requestId;
		let rootLease: SourceImportLease | undefined;
		let browserLease: BrowserImportLease | undefined;
		const abort = () => controller.abort();
		try {
			presentation = snapshotPresentation(presentation);
			if (requestId) {
				browserLease = this.host.claimBrowserImport?.(requestId);
				if (!browserLease) { throw new ProblemStoreError('changed', 'The browser import is no longer available.'); }
				rootLease = browserLease;
				browserLease.assertCurrent();
				browserLease.signal.addEventListener('abort', abort, { once: true });
			}
			const original = parseImportedProblem(json, pageUrl);
			const problem = { ...original, name: problemDisplayName(original) };
			if (destination) { destination = snapshotDestination(destination); }
			const folders = [...this.host.workspaceFolders()];
			if (!folders.length) { await this.host.requestWorkspace(); return undefined; }
			const roots = new Map(folders.map(folder => { try { return [folder, captureBrowserRoot(folder)] as const; } catch { return [folder, undefined] as const; } }));
			const folder = browserLease?.root ?? (folders.length === 1 ? folders[0] : await this.host.selectFolder(folders));
			controller.signal.throwIfAborted();
			if (!folder) { return undefined; }
			const checkRoot = roots.get(folder);
			if (!checkRoot || !folders.includes(folder)) { throw new ProblemStoreError('changed', 'The selected workspace changed.'); }
			const assertCurrent = () => {
				controller.signal.throwIfAborted(); checkRoot(); rootLease?.assertCurrent();
				if (this.disposed || this.active !== controller || !this.host.workspaceFolders().includes(folder)) { throw new ProblemStoreError('changed', 'The selected workspace changed.'); }
			};
			assertCurrent();
			if (browserLease) { rootLease = browserLease; }
			else {
				const release = await acquireWorkspaceLease(fs.realpathSync(folder));
				rootLease = { root: folder, assertCurrent: checkRoot, release };
			}
			assertCurrent();
			const sources = await this.host.sources();
			assertCurrent();
			const target = destination ? await this.host.resolveDestination!(folder, original, destination, controller.signal, assertCurrent)
				: { directories: [], stem: safeSourceName(problemFileStem(original)) };
			assertCurrent();
			const rootStore = new ProblemStore(folder);
			const readStore = (): ProblemStore | undefined => {
				let store: ProblemStore | undefined = rootStore;
				for (const directory of target.directories) { store = store?.readChild(directory); }
				return store;
			};
			const initialStore = readStore();
			const association = initialStore?.readImportSource(problem);
			const checkAssociation = () => {
				assertCurrent(); initialStore?.assertCurrent(); association?.assertCurrent();
				if (!association && readStore()?.readImportSource(problem)) { throw new ProblemStoreError('changed', 'The problem association changed.'); }
			};
			checkAssociation();
			const source = await sources.prepareSource({ root: folder, target, signal: controller.signal,
				associatedSourceUri: association?.sourceUri,
				presentation: presentation ? { kind: 'problem', ...presentation } : { kind: 'beside' },
				assertCurrent: checkAssociation,
				assertAssociation: async uri => {
					checkAssociation();
					const current = readStore()?.load(fileURLToPath(uri));
					if (current && !current.problem.local && sourceProblemIdentity(current.problem.url) !== sourceProblemIdentity(problem.url)) { throw new ProblemStoreError('invalid-data', 'The selected source is already associated with a different problem.'); }
				}
			});
			checkAssociation();
			const store = readStore();
			if (!store) { throw new ProblemStoreError('changed', 'The source directory is unavailable.'); }
			const result = await store.importProblem(problem, async existing => {
				const accepted = await this.host.confirmReplacement(existing); checkAssociation(); return accepted;
			}, controller.signal, { source: fileURLToPath(source.sourceUri) }, store === rootStore ? rootLease : undefined, checkAssociation);
			assertCurrent(); store.assertCurrent();
			await this.host.showProblem(result, controller.signal, presentation);
			assertCurrent();
			return result;
		} finally {
			browserLease?.signal.removeEventListener('abort', abort);
			try { await rootLease?.release(); }
			finally { if (this.active === controller) { this.active = undefined; this.requestId = undefined; } }
		}
	}

	cancel(requestId: string): void {
		if (!requestId) { return; }
		if (requestId === this.requestId) { this.active?.abort(); return; }
		// Cancellation can arrive before the import command finishes extension activation.
		this.cancelledRequests.add(requestId);
		if (this.cancelledRequests.size > 64) { this.cancelledRequests.delete(this.cancelledRequests.values().next().value!); }
	}

	dispose(): void {
		this.disposed = true;
		this.active?.abort();
	}
}
