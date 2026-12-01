/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { ImportedProblem, parseImportedProblem } from './problem';
import { ImportResult, ProblemStore, ProblemStoreError, StoredProblem } from './problemStore';
import { SourcePreferences } from './importPreferences';
import * as path from 'path';
import { acquireWorkspaceLease } from './workspaceLease';
import type { BrowserImportLease } from 'becoder-oj-connect';
import { captureBrowserRoot } from './browserImport';

export interface ImportDestination { directory: string; fileName: string; subdirectory?: string; create?: false; settings?: { readonly byContest: boolean; readonly directories: Readonly<Record<string, string>> } }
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
	if (!validDirectory(destination.directory) || (destination.subdirectory !== undefined && !validDirectory(destination.subdirectory)) || typeof destination.fileName !== 'string' || !/^[A-Za-z0-9_@.-]+\.(?:c|cpp|cc|cxx)$/i.test(destination.fileName) || destination.fileName.length > 200 || destination.fileName.startsWith('.') || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(destination.fileName) || destination.create !== undefined && destination.create !== false || destination.create !== false && !/\.cpp$/i.test(destination.fileName)) { throw new ProblemStoreError('unsafe-path', 'Invalid import destination.'); }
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
	sourcePreferences?(problem: ImportedProblem, folder: string, language?: 'cpp'): Promise<SourcePreferences | undefined>;
	resolveDestination?(folder: string, problem: ImportedProblem, destination: ImportDestination, signal: AbortSignal, assertCurrent: () => void): Promise<ImportDestination>;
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
		let release: (() => Promise<void>) | undefined;
		let lease: BrowserImportLease | undefined;
		const abort = () => controller.abort();
		try {
			presentation = snapshotPresentation(presentation);
			if (requestId) {
				lease = this.host.claimBrowserImport?.(requestId);
				if (!lease) { throw new ProblemStoreError('changed', 'The browser import is no longer available.'); }
				lease.assertCurrent();
				lease.signal.addEventListener('abort', abort, { once: true });
			}
			const problem = parseImportedProblem(json, pageUrl);
			if (destination) { destination = snapshotDestination(destination); }
			const folders = [...this.host.workspaceFolders()];
			if (!folders.length) {
				await this.host.requestWorkspace();
				return undefined;
			}
			const rootStores = new Map(folders.map(folder => { try { const assertOriginal = destination ? captureBrowserRoot(folder) : undefined; return [folder, { store: new ProblemStore(folder), assertOriginal }] as const; } catch { return [folder, undefined] as const; } }));
			const folder = lease?.root ?? (folders.length === 1 ? folders[0] : await this.host.selectFolder(folders));
			controller.signal.throwIfAborted();
			if (!folder) {
				return undefined;
			}
			if (!folders.includes(folder) || !this.host.workspaceFolders().includes(folder)) {
				throw new ProblemStoreError('changed', 'The selected workspace changed.');
			}
			const selected = rootStores.get(folder);
			if (!selected) { throw new ProblemStoreError('changed', 'The selected workspace changed.'); }
			const { store: rootStore } = selected;
			const assertOriginal = () => { lease?.assertCurrent(); selected.assertOriginal?.(); };
			assertOriginal?.();
			rootStore.assertCurrent();
			// Both OJ entry points share this root lease before choosing or publishing a destination.
			// Ordinary CPH imports already hold the same lease in their root ProblemStore.
			if (destination && !lease) { release = await acquireWorkspaceLease(rootStore.root); }
			controller.signal.throwIfAborted();
			assertOriginal?.();
			const preferences = await this.host.sourcePreferences?.(problem, folder, destination ? 'cpp' : undefined);
			if (this.host.sourcePreferences && !preferences) { return undefined; }
			controller.signal.throwIfAborted();
			assertOriginal?.();
			if (!this.host.workspaceFolders().includes(folder)) { throw new ProblemStoreError('changed', 'The selected workspace changed.'); }
			if (destination && this.host.resolveDestination) { destination = await this.host.resolveDestination(folder, problem, destination, controller.signal, () => { controller.signal.throwIfAborted(); assertOriginal?.(); rootStore.assertCurrent(); if (!this.host.workspaceFolders().includes(folder)) { throw new ProblemStoreError('changed', 'The selected workspace changed.'); } }); }
			if (destination) { destination = snapshotDestination(destination); }
			controller.signal.throwIfAborted();
			assertOriginal?.();
			if (!this.host.workspaceFolders().includes(folder)) { throw new ProblemStoreError('changed', 'The selected workspace changed.'); }
			const siteStore = destination ? rootStore.child(destination.directory) : rootStore;
			const store = destination?.subdirectory !== undefined ? siteStore.child(destination.subdirectory) : siteStore;
			const result = await store.importProblem(problem, async existing => {
				const accepted = await this.host.confirmReplacement(existing);
				assertOriginal?.();
				if (!this.host.workspaceFolders().includes(folder)) {
					controller.abort();
				}
				return accepted;
			}, controller.signal, destination && preferences ? { ...preferences, language: 'cpp' } : preferences,
				destination ? { source: path.join(store.root, destination.fileName), create: destination.create !== false } : undefined, lease && !destination ? lease : undefined);
			controller.signal.throwIfAborted();
			assertOriginal?.();
			await this.host.showProblem(result, controller.signal, presentation);
			controller.signal.throwIfAborted();
			assertOriginal?.();
			return result;
		} finally {
			lease?.signal.removeEventListener('abort', abort);
			try { try { await release?.(); } finally { await lease?.release(); } }
			finally { this.active = undefined; this.requestId = undefined; }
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
