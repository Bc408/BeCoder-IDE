/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import type { ProblemRef } from './domain';
import { problemImportTarget, type ImportTarget } from './importTarget';
import { readImportSettings, type ProblemImportSettings } from './settings';

function pathKey(value: string): string { return process.platform === 'win32' ? value.toLowerCase() : value; }
function ordinary(value: string, directory: boolean): fs.BigIntStats {
	const stat = fs.lstatSync(value, { bigint: true });
	if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n)) { throw new Error('The source path is linked or is not an ordinary file/directory.'); }
	return stat;
}

/** Locate one supported source only in this problem's current directory, without writing any files. */
export function locateProblemSource(root: string, problem: ProblemRef, settings: ProblemImportSettings, fileName: string, contestTitle?: string): { target: ImportTarget; sourcePath?: string } {
	settings = readImportSettings(settings);
	if (!/^[A-Za-z0-9_@.-]+\.cpp$/.test(fileName) || fileName.length > 200 || fileName.startsWith('.') || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(fileName)) { throw new Error('Invalid problem source filename.'); }
	root = path.resolve(root);
	const rootIdentity = ordinary(root, true), canonicalRoot = fs.realpathSync(root);
	if (pathKey(canonicalRoot) !== pathKey(root)) { throw new Error('The source workspace path is redirected.'); }
	const target = problemImportTarget(problem, settings.directories[problem.site], fileName, { root, byContest: settings.byContest, contestTitle, readOnly: true });
	const directories: { value: string; identity: fs.BigIntStats }[] = [{ value: root, identity: rootIdentity }];
	const check = () => {
		for (const directory of directories) {
			const current = ordinary(directory.value, true);
			if (current.dev !== directory.identity.dev || current.ino !== directory.identity.ino) { throw new Error('The source directory changed during lookup.'); }
		}
	};
	let folder = root;
	for (const child of [target.directory, ...(target.subdirectory ? [target.subdirectory] : [])]) {
		const value = path.join(folder, child);
		check();
		let identity: fs.BigIntStats;
		try { identity = ordinary(value, true); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') { check(); return { target }; } throw error; }
		if (pathKey(path.dirname(fs.realpathSync.native(value))) !== pathKey(fs.realpathSync.native(folder))) { throw new Error('The source directory escaped the workspace.'); }
		directories.push({ value, identity }); folder = value;
	}
	const stem = target.fileName.slice(0, -4), key = (value: string) => pathKey(value);
	const candidates = fs.readdirSync(folder).filter(name => {
		const extension = path.extname(name);
		return ['.c', '.cpp', '.cc', '.cxx'].includes(extension.toLowerCase()) && key(name.slice(0, -extension.length)) === key(stem);
	});
	check();
	if (candidates.length > 1) { throw new Error('oj-connect-source-ambiguous'); }
	if (!candidates.length) { return { target }; }
	const source = path.join(folder, candidates[0]), identity = ordinary(source, false);
	const actual = fs.realpathSync.native(source), actualFolder = fs.realpathSync.native(folder);
	if (pathKey(actual) !== pathKey(path.join(actualFolder, candidates[0]))) { throw new Error('The source file escaped its problem directory.'); }
	const current = ordinary(source, false);
	if (current.dev !== identity.dev || current.ino !== identity.ino) { throw new Error('The source file changed during lookup.'); }
	check();
	return { target, sourcePath: path.join(folder, path.basename(actual)) };
}
