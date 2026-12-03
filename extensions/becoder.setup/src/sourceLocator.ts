/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { SourceLookupRequest } from 'becoder-source';
import { assertIdentity, captureSourceFile, captureSourceRoot, ordinary, pathKey, snapshotTarget } from './sourcePaths';

/** Read only: exact target directory and at most one supported source. */
export function locateSourceFile(request: SourceLookupRequest): { sourcePath?: string; assertCurrent(): void } {
	const target = snapshotTarget(request.target), root = path.resolve(request.root), assertRoot = captureSourceRoot(root);
	const directories: { value: string; identity: fs.BigIntStats }[] = [];
	const check = () => {
		request.signal.throwIfAborted(); request.assertCurrent(); assertRoot();
		for (const directory of directories) { assertIdentity(directory.value, directory.identity, true); }
	};
	check();
	let folder = root;
	for (const segment of target.directories) {
		const child = path.join(folder, segment);
		check();
		let identity: fs.BigIntStats;
		try { identity = ordinary(child, true); } catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || request.associatedSourceUri !== undefined) { throw error; }
			check(); return { assertCurrent: check };
		}
		if (pathKey(path.dirname(fs.realpathSync.native(child))) !== pathKey(fs.realpathSync.native(folder))) { throw new Error('The source directory escaped the workspace.'); }
		directories.push({ value: child, identity }); folder = child;
	}
	let source: string | undefined;
	if (request.associatedSourceUri !== undefined) {
		source = fileURLToPath(request.associatedSourceUri);
		if (pathKey(path.dirname(source)) !== pathKey(folder) || !['.c', '.cpp', '.cc', '.cxx'].includes(path.extname(source).toLowerCase())) { throw new Error('Invalid associated source.'); }
	} else {
		const candidates = fs.readdirSync(folder).filter(name => {
			const extension = path.extname(name);
			return ['.c', '.cpp', '.cc', '.cxx'].includes(extension.toLowerCase()) && pathKey(name.slice(0, -extension.length)) === pathKey(target.stem);
		});
		if (candidates.length > 1) { throw new Error('oj-connect-source-ambiguous'); }
		if (candidates.length) { source = path.join(folder, candidates[0]); }
	}
	check();
	if (!source) { return { assertCurrent: check }; }
	const file = captureSourceFile(source, folder);
	return { sourcePath: file.sourcePath, assertCurrent: () => { check(); file.assertCurrent(); } };
}
