/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import { createRequire } from 'module';
import * as path from 'path';
import { test } from 'node:test';
import * as vm from 'vm';

test('activation leaves historical settings and migration markers untouched', async () => {
	const reads: string[] = [], writes: unknown[][] = [];
	const globalState = new Map<string, unknown>([['becoder.fileExcludes.v4', true]]);
	const excludes = { '**/*.exe': true, '**/*.bin': true, '**/*.bin.dSYM': true, '**/*.dSYM': true };
	const commands = new Map<string, () => Promise<void>>();
	const disposable = () => ({ dispose() { } });
	const vscode = {
		ConfigurationTarget: { Global: 1 },
		commands: {
			registerCommand: (id: string, handler: () => Promise<void>) => { commands.set(id, handler); return disposable(); },
			executeCommand: async () => undefined
		},
		workspace: {
			getConfiguration: (section: string) => ({
				get: () => excludes,
				inspect: () => ({ globalValue: section === 'files' ? excludes : 'user-value' }),
				update: async (...args: unknown[]) => { writes.push(args); }
			}),
			onDidChangeConfiguration: disposable,
			onDidChangeWorkspaceFolders: disposable
		}
	};
	const entry = path.resolve(__dirname, '../src/extension.js'), nativeRequire = createRequire(entry);
	const load = (file: string): any => {
		const exports = {};
		new vm.Script(`(function(require,exports){${fs.readFileSync(file, 'utf8')}\n})`).runInThisContext()((id: string) => {
			if (id === 'vscode') { return vscode; }
			if (id === './simpleSettings') { return load(path.join(path.dirname(file), 'simpleSettings.js')); }
			if (id === './toolchain') { return { initializeInstalledToolchain() { } }; }
			if (id === './gchGeneration') { return { registerGchGeneration() { } }; }
			if (id === './sourcePreparation') { return { SourcePreparation: class { } }; }
			return nativeRequire(id);
		}, exports);
		return exports;
	};
	await load(entry).activate({
		subscriptions: [],
		globalState: {
			get: (key: string) => { reads.push(key); return globalState.get(key); },
			update: async (...args: unknown[]) => { writes.push(args); }
		}
	});
	assert.deepStrictEqual(writes, [], 'activation must not rewrite user settings or migration markers');
	assert.deepStrictEqual(reads, [], 'activation must not consult historical migration markers');
	assert.ok(commands.has('becoder.showAllFiles'));
	assert.ok(commands.has('becoder.hideSetupFiles'));
	assert.ok(commands.has('becoder.openSettings'));
});
