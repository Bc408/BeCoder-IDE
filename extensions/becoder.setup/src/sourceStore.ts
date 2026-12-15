/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import type { SourceTarget } from 'becoder-source';
import { assertIdentity, captureSourceRoot, ordinary, pathKey, snapshotTarget } from './sourcePaths';
import { locateSourceFile } from './sourceLocator';

/** Exclusive empty-file creation; the caller retains its import lease. */
export class SourceStore {
	constructor(private readonly beforeCreate?: () => void) { }
	async openOrCreate(root: string, input: SourceTarget, signal: AbortSignal, assertCurrent: () => void,
		checkAssociation: (sourcePath: string) => Promise<void>): Promise<{ sourcePath: string; created: boolean; assertCurrent(): void }> {
		const target = snapshotTarget(input); root = path.resolve(root);
		const assertRoot = captureSourceRoot(root), directories: { value: string; identity: fs.BigIntStats }[] = [];
		const check = () => { signal.throwIfAborted(); assertCurrent(); assertRoot(); for (const directory of directories) { assertIdentity(directory.value, directory.identity, true); } };
		const lookup = () => locateSourceFile({ root, target, signal, assertCurrent: check, async assertAssociation() { } });
		check();
		let folder = root;
		for (const segment of target.directories) {
			const child = path.join(folder, segment); check();
			try { fs.mkdirSync(child); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') { throw error; } }
			const identity = ordinary(child, true);
			if (pathKey(path.dirname(fs.realpathSync.native(child))) !== pathKey(fs.realpathSync.native(folder))) { throw new Error('The source directory escaped the workspace.'); }
			directories.push({ value: child, identity }); folder = child;
		}
		check(); this.beforeCreate?.(); check();
		const existing = lookup();
		if (existing.sourcePath) { return { sourcePath: existing.sourcePath, created: false, assertCurrent: existing.assertCurrent }; }
		const source = path.join(folder, `${target.stem}.cpp`);
		await checkAssociation(source);
		// The association lookup yields: the directory or the unique source may have changed.
		check();
		const current = lookup();
		if (current.sourcePath) { return { sourcePath: current.sourcePath, created: false, assertCurrent: current.assertCurrent }; }
		let descriptor: number | undefined, owned: fs.BigIntStats | undefined, committed = false, closeFailed = false;
		try {
			try { descriptor = fs.openSync(source, 'wx'); } catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'EEXIST') { throw error; }
				const raced = lookup();
				if (!raced.sourcePath) { throw new Error('The racing source disappeared.'); }
				return { sourcePath: raced.sourcePath, created: false, assertCurrent: raced.assertCurrent };
			}
			owned = fs.fstatSync(descriptor, { bigint: true });
			check(); assertIdentity(source, owned, false);
			try { fs.closeSync(descriptor); descriptor = undefined; } catch (error) { closeFailed = true; throw error; }
			committed = true;
			const found = lookup();
			if (!found.sourcePath) { throw new Error('The created source disappeared.'); }
			assertIdentity(source, owned, false);
			return { sourcePath: found.sourcePath, created: true, assertCurrent: found.assertCurrent };
		} finally {
			if (descriptor !== undefined) { try { fs.closeSync(descriptor); } catch { closeFailed = true; } }
			if (owned && !committed && !closeFailed) {
				// Cleanup has no cancellation guard, but requires the exact original ancestry and file.
				assertRoot(); for (const directory of directories) { assertIdentity(directory.value, directory.identity, true); }
				if (fs.existsSync(source)) {
					const current = ordinary(source, false);
					if (current.dev === owned.dev && current.ino === owned.ino && current.size === 0n) { fs.unlinkSync(source); }
				}
			}
		}
	}
}
