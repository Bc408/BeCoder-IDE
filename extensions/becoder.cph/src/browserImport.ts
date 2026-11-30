/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import type { BrowserImportLease } from 'becoder-oj-connect';
import { ProblemStoreError } from './problemStore';
import { acquireWorkspaceLease } from './workspaceLease';

/** Browser imports retain the offered path before resolving its canonical root. */
export function captureBrowserRoot(root: string): () => void {
	root = path.resolve(root);
	const identity = fs.lstatSync(root, { bigint: true }), canonical = fs.realpathSync(root);
	const samePath = (left: string, right: string) => process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
	if (identity.isSymbolicLink() || !identity.isDirectory() || !samePath(canonical, root)) { throw new ProblemStoreError('unsafe-path', 'The workspace path is redirected.'); }
	return () => {
		const current = fs.lstatSync(root, { bigint: true });
		if (current.isSymbolicLink() || !current.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino || !samePath(fs.realpathSync(root), canonical)) { throw new ProblemStoreError('changed', 'The selected workspace changed.'); }
	};
}

export interface BrowserImportHost {
	workspaceFolders(): readonly string[];
	selectFolder(folders: readonly string[]): Promise<string | undefined>;
	requestWorkspace(): Promise<void>;
	assertAvailable(): void;
}

interface Reservation {
	readonly requestId: string;
	readonly controller: AbortController;
	root?: string;
	assertRoot?: () => void;
	release?: () => Promise<void>;
	claimed: boolean;
	closed: boolean;
	closing?: Promise<void>;
}

/** One window owns selection; the kernel pipe rejects other windows on the selected root. */
export class BrowserImports {
	private active: Reservation | undefined;
	private disposed = false;
	private readonly cancelledRequests = new Set<string>();

	constructor(private readonly host: BrowserImportHost, private readonly acquire = acquireWorkspaceLease) { }
	get isBusy(): boolean { return !!this.active; }

	async begin(requestId: string): Promise<boolean> {
		if (!requestId || typeof requestId !== 'string') { throw new ProblemStoreError('invalid-data', 'Invalid browser import request.'); }
		if (this.cancelledRequests.delete(requestId)) { throw new DOMException('Import cancelled.', 'AbortError'); }
		if (this.disposed || this.active) { throw new ProblemStoreError('busy', 'An import is already active or this window is closed.'); }
		this.host.assertAvailable();
		const operation: Reservation = { requestId, controller: new AbortController(), claimed: false, closed: false };
		this.active = operation;
		let accepted = false;
		try {
			const folders = [...this.host.workspaceFolders()];
			if (!folders.length) { await this.host.requestWorkspace(); return false; }
			const roots = new Map(folders.map(folder => { try { return [folder, captureBrowserRoot(folder)] as const; } catch { return [folder, undefined] as const; } }));
			const root = folders.length === 1 ? folders[0] : await this.host.selectFolder(folders);
			operation.controller.signal.throwIfAborted();
			if (!root) { return false; }
			if (!folders.includes(root) || !roots.get(root)) { throw new ProblemStoreError('changed', 'The selected workspace changed.'); }
			operation.root = root; operation.assertRoot = roots.get(root);
			this.assertCurrent(operation);
			const release = await this.acquire(fs.realpathSync(root));
			// Cancellation may finish the entry while kernel acquisition is still returning.
			if (operation.closed || operation.controller.signal.aborted || this.active !== operation) {
				await release();
				throw new DOMException('Import cancelled.', 'AbortError');
			}
			operation.release = release;
			this.assertCurrent(operation);
			accepted = true;
			return true;
		} finally {
			if (!accepted) { await this.close(operation); }
		}
	}

	claim(requestId: string): BrowserImportLease {
		const operation = this.active;
		if (!operation || operation.requestId !== requestId || operation.claimed || !operation.release) { throw new ProblemStoreError('changed', 'The browser import is no longer available.'); }
		this.assertCurrent(operation);
		operation.claimed = true;
		return Object.freeze({
			root: operation.root!, signal: operation.controller.signal,
			assertCurrent: () => this.assertCurrent(operation),
			release: () => this.close(operation)
		});
	}

	async end(requestId: string): Promise<void> {
		if (!requestId || typeof requestId !== 'string') { return; }
		this.cancelledRequests.add(requestId);
		if (this.cancelledRequests.size > 64) { this.cancelledRequests.delete(this.cancelledRequests.values().next().value!); }
		const operation = this.active;
		if (!operation || operation.requestId !== requestId) { return; }
		operation.controller.abort();
		if (!operation.claimed) { await this.close(operation); }
	}

	cancel(requestId: string): void { void this.end(requestId).catch(() => undefined); }

	async dispose(): Promise<void> {
		this.disposed = true;
		const operation = this.active;
		if (!operation) { return; }
		operation.controller.abort();
		if (!operation.claimed) { await this.close(operation); }
	}

	private assertCurrent(operation: Reservation): void {
		operation.controller.signal.throwIfAborted();
		if (this.disposed || operation.closed || this.active !== operation || !operation.root || !this.host.workspaceFolders().includes(operation.root)) { throw new ProblemStoreError('changed', 'The selected workspace changed.'); }
		operation.assertRoot!();
	}

	private close(operation: Reservation): Promise<void> {
		if (!operation.closing) {
			operation.closed = true;
			operation.controller.abort();
			operation.closing = (async () => {
				try { await operation.release?.(); }
				finally { if (this.active === operation) { this.active = undefined; } }
			})();
		}
		return operation.closing;
	}
}
