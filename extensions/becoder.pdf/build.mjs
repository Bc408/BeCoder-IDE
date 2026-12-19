/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { build } from 'esbuild';
import { cpSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const root = import.meta.dirname;
const pdf = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const output = join(root, 'preview-out');
const options = { absWorkingDir: root, bundle: true, target: 'es2024', minify: true };
await Promise.all([
	build({ ...options, entryPoints: ['src/extension.ts'], platform: 'node', external: ['vscode'], outfile: 'out/extension.js' }),
	build({ ...options, entryPoints: ['preview-src/index.ts'], format: 'esm', external: ['*.gif', '*.png', '*.svg'], outdir: output }),
]);

// Keep all offline assets in sync with the renderer. PDF scripting is not supported.
for (const name of ['LICENSE', 'cmaps', 'standard_fonts', 'wasm', 'iccs', 'build/pdf.worker.min.mjs', 'web/images']) {
	const dest = name === 'web/images' ? 'images' : `pdfjs/${name.replace('build/', '')}`;
	cpSync(join(pdf, name), join(output, dest), { recursive: true, filter: file => !file.includes('quickjs-eval') });
}
