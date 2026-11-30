/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import { validDirectoryName } from './settings';

function ordinary(value: string, directory: boolean): fs.BigIntStats {
	const stat = fs.lstatSync(value, { bigint: true });
	if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n)) { throw new Error('The import path is linked or is not an ordinary file/directory.'); }
	return stat;
}
function same(value: string, identity: fs.BigIntStats, directory: boolean): void {
	const current = ordinary(value, directory);
	if (current.dev !== identity.dev || current.ino !== identity.ino) { throw new Error('The import directory changed.'); }
}

/** Retain the user-selected directory across asynchronous preparation. */
export function captureSourceRoot(root: string): () => void {
	root = path.resolve(root);
	const canonical = fs.realpathSync(root);
	if (canonical.toLowerCase() !== root.toLowerCase()) { throw new Error('The workspace path is redirected.'); }
	const identity = ordinary(root, true);
	return () => {
		same(root, identity, true);
		if (fs.realpathSync(root).toLowerCase() !== canonical.toLowerCase()) { throw new Error('The workspace changed.'); }
	};
}
/** One explicitly selected workspace, its site and optional contest child; never truncates a solution. */
export class SourceStore {
	constructor(private readonly beforeCreate?: () => void) { }
	async openOrCreate(root: string, directory: string, fileName: string, signal: AbortSignal, subdirectory?: string): Promise<{ sourcePath: string; created: boolean }> {
		signal.throwIfAborted();
		// Reuse the settings validator without accepting a page-provided directory.
		if (!validDirectoryName(directory) || (subdirectory !== undefined && !validDirectoryName(subdirectory))) { throw new Error('Invalid site directory setting.'); }
		if (!/^[A-Za-z0-9_@.-]+\.cpp$/.test(fileName) || fileName.length > 200 || fileName.startsWith('.') || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(fileName)) { throw new Error('Invalid problem source filename.'); }
		root = path.resolve(root);
		const checkRootIdentity = captureSourceRoot(root);
		const canonical = fs.realpathSync(root);
		const site = path.join(root, directory), target = subdirectory ? path.join(site, subdirectory) : site, sourcePath = path.join(target, fileName);
		const checkRoot = () => { signal.throwIfAborted(); checkRootIdentity(); };
		checkRoot();
		try { fs.mkdirSync(site); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') { throw error; } }
		const siteIdentity = ordinary(site, true);
		const checkSite = () => { checkRoot(); same(site, siteIdentity, true); if (path.dirname(fs.realpathSync(site)).toLowerCase() !== canonical.toLowerCase()) { throw new Error('The site directory escaped the workspace.'); } };
		checkSite();
		if (subdirectory) { try { fs.mkdirSync(target); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') { throw error; } } }
		const identity = ordinary(target, true);
		const check = () => { checkSite(); same(target, identity, true); if (subdirectory && path.dirname(fs.realpathSync(target)).toLowerCase() !== fs.realpathSync(site).toLowerCase()) { throw new Error('The contest directory escaped the site directory.'); } };
		check(); this.beforeCreate?.(); check();
		let descriptor: number | undefined, created = false;
		try {
			try { descriptor = fs.openSync(sourcePath, 'wx'); created = true; }
			catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') { throw error; } }
			check(); const source = ordinary(sourcePath, false);
			if (descriptor !== undefined) { const opened = fs.fstatSync(descriptor, { bigint: true }); if (source.dev !== opened.dev || source.ino !== opened.ino) { throw new Error('The source file changed during import.'); } }
			const actualPath = fs.realpathSync.native(sourcePath), actualTarget = fs.realpathSync.native(target);
			// Compare native spellings together: Windows may expand a short workspace path.
			const matchesTarget = process.platform === 'win32' ? actualPath.toLowerCase() === path.join(actualTarget, fileName).toLowerCase() : actualPath === sourcePath;
			if (!matchesTarget || path.dirname(actualPath) !== actualTarget) { throw new Error('The source file escaped the import directory.'); }
			const actual = ordinary(actualPath, false);
			if (actual.dev !== source.dev || actual.ino !== source.ino) { throw new Error('The source file changed during import.'); }
			check(); same(sourcePath, source, false);
			return { sourcePath: path.join(target, path.basename(actualPath)), created };
		} finally { if (descriptor !== undefined) { fs.closeSync(descriptor); } }
	}
}
