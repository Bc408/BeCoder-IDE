/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { build } from 'esbuild';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

const node = process.argv[2] === 'node';
const directory = path.join(import.meta.dirname, node ? 'node' : '.');
const files = (await readdir(directory)).filter(file => file.endsWith('.ts'));
await build({
	absWorkingDir: path.resolve(import.meta.dirname, '..'),
	entryPoints: files.map(file => path.join(directory, file)),
	outdir: node ? 'out-test/node' : 'out/test',
	outExtension: node ? { '.js': '.cjs' } : undefined,
	bundle: true, platform: 'node', format: 'cjs', target: 'node22',
	packages: 'external', external: ['vscode'], sourcemap: true
});
