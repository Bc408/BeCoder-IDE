/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import type { SourceTarget } from 'becoder-source';

export function pathKey(value: string): string { return process.platform === 'win32' ? value.toLowerCase() : value; }

export function ordinary(value: string, directory: boolean): fs.BigIntStats {
	const stat = fs.lstatSync(value, { bigint: true });
	if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n)) { throw new Error('The source path is linked or is not an ordinary file/directory.'); }
	return stat;
}

export function assertIdentity(value: string, identity: fs.BigIntStats, directory: boolean): void {
	const current = ordinary(value, directory);
	if (current.dev !== identity.dev || current.ino !== identity.ino) { throw new Error('The source file or directory changed.'); }
}

export function validSourceSegment(value: unknown, maximum = 255): value is string {
	return typeof value === 'string' && !!value && value.length <= maximum && value.trim() === value
		&& !value.startsWith('.') && !/[<>:"/\\|?*\x00-\x1f]/.test(value) && !/[. ]$/.test(value)
		&& !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value);
}

export function snapshotTarget(target: SourceTarget): SourceTarget {
	if (!target || !Array.isArray(target.directories) || target.directories.length > 2 || !target.directories.every(value => validSourceSegment(value)) || !validSourceSegment(target.stem, 196)) { throw new Error('Invalid source target.'); }
	return Object.freeze({ directories: Object.freeze([...target.directories]), stem: target.stem });
}

export function captureSourceRoot(root: string): () => void {
	root = path.resolve(root);
	const identity = ordinary(root, true), canonical = fs.realpathSync(root);
	if (pathKey(canonical) !== pathKey(root)) { throw new Error('The source workspace path is redirected.'); }
	return () => {
		assertIdentity(root, identity, true);
		if (pathKey(fs.realpathSync(root)) !== pathKey(canonical)) { throw new Error('The source workspace changed.'); }
	};
}

export function captureSourceFile(source: string, folder: string): { sourcePath: string; assertCurrent(): void } {
	const identity = ordinary(source, false), actual = fs.realpathSync.native(source), canonicalFolder = fs.realpathSync.native(folder);
	if (pathKey(actual) !== pathKey(path.join(canonicalFolder, path.basename(source)))) { throw new Error('The source file escaped its directory.'); }
	const assertCurrent = () => {
		assertIdentity(source, identity, false);
		if (pathKey(fs.realpathSync.native(source)) !== pathKey(actual)) { throw new Error('The source file changed.'); }
	};
	assertCurrent();
	return { sourcePath: path.join(folder, path.basename(actual)), assertCurrent };
}
