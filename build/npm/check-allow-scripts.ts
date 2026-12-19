/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { existsSync } from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { dirs } from './dirs.ts';

interface PendingPackage {
	changes: { key: string; change: string }[];
}

interface CheckResult {
	directory: string;
	pending: string[];
}

const root = path.resolve(import.meta.dirname, '../..');

function parsePendingScripts(output: string): string[] {
	const { allowScripts }: { allowScripts: PendingPackage[] } = JSON.parse(output);
	return allowScripts.flatMap(pkg => pkg.changes.map(change => {
		if (change.change !== 'pending' || !change.key) {
			throw new Error('Unexpected npm install script report');
		}
		return change.key;
	}));
}

function checkDirectory(directory: string): CheckResult {
	// Windows requires a shell to invoke npm.cmd. Keep the command fixed and pass the project via cwd.
	const result = spawnSync('npm approve-scripts --allow-scripts-pending --json', {
		shell: true,
		cwd: directory,
		encoding: 'utf8',
		env: { ...process.env, npm_config_loglevel: 'error' }
	});
	if (result.error) {
		throw new Error(`Failed to run npm approve-scripts in ${path.relative(root, directory) || '.'}: ${result.error.message}`);
	}
	if (result.status !== 0) {
		throw new Error(`npm approve-scripts failed in ${path.relative(root, directory) || '.'}:\n${result.stderr}`);
	}
	return {
		directory,
		pending: parsePendingScripts(result.stdout)
	};
}

function main(): void {
	const packageDirectories = dirs
		.map(dir => path.join(root, dir))
		.filter(directory => existsSync(path.join(directory, 'package.json')));
	const results: CheckResult[] = [];
	for (const directory of packageDirectories) {
		const result = checkDirectory(directory);
		if (result.pending.length > 0) {
			results.push(result);
		}
	}

	if (results.length === 0) {
		console.log(`Checked ${packageDirectories.length} package.json files: all install scripts are covered by allowScripts.`);
		return;
	}

	console.error(`Found unreviewed install scripts in ${results.length} package.json files:`);
	for (const result of results) {
		console.error(`\n${path.relative(root, result.directory) || '.'}/package.json`);
		for (const pending of result.pending) {
			console.error(`  - ${pending}`);
		}
	}
	console.error('\nRun `npm approve-scripts <pkg>` in each directory to review the pending install scripts.');
	process.exitCode = 1;
}

main();
