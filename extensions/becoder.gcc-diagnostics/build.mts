/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { createRequire } from 'node:module';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
const require = createRequire(path.resolve(import.meta.dirname, '../../build/package.json'));
const { build } = require('esbuild');
const testing = process.argv[2] === 'test';
const entryPoints = testing ? (await readdir(path.join(import.meta.dirname, 'test'))).filter(file => file.endsWith('.test.ts')).map(file => `test/${file}`) : ['src/extension.ts'];
await build({ absWorkingDir: import.meta.dirname, entryPoints, outdir: testing ? 'out-test/test' : 'out', bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['vscode'], sourcemap: true });
if (testing) {
	await build({ absWorkingDir: import.meta.dirname, entryPoints: ['src/compilerRunner.ts', 'src/diagnosticModel.ts', 'src/diagnosticStore.ts', 'src/latestCoordinator.ts'], outdir: 'out-test/src', bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['vscode'], sourcemap: true });
}
