/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { createRequire } from 'module';
import { assertCleanBeCoderPackage } from '../../lib/becoderPackage.ts';

assert.ok(process.argv[2], 'A staged package path is required.');
const packagePath = path.resolve(process.argv[2]);
const repositoryRoot = path.resolve(import.meta.dirname, '../../..');
assertCleanBeCoderPackage(packagePath);
const extensionPath = 'extensions/becoder.oj-connect';
function files(root: string, relative = ''): string[] {
	return fs.readdirSync(path.join(root, relative), { withFileTypes: true }).flatMap(entry => {
		assert.ok(!entry.isSymbolicLink(), 'Unexpected runtime asset link: ' + entry.name);
		const target = path.join(relative, entry.name);
		return entry.isDirectory() ? files(root, target) : [target];
	}).sort();
}
for (const directory of ['dist/grammars', 'dist/fonts']) {
	const source = path.join(repositoryRoot, extensionPath, directory), target = path.join(packagePath, 'resources/app', extensionPath, directory);
	const expected = files(source);
	assert.ok(expected.length > 0, 'Empty source runtime assets: ' + directory);
	assert.deepStrictEqual(files(target), expected, 'Runtime asset set differs: ' + directory);
	for (const file of expected) { assert.ok(fs.readFileSync(path.join(source, file)).equals(fs.readFileSync(path.join(target, file))), 'Runtime asset differs: ' + directory + '/' + file); }
}
const require = createRequire(import.meta.url);
const asar = require('asar') as { extractFile(archive: string, file: string): Buffer };
const app = path.join(packagePath, 'resources/app');
// Compare to the installed distribution, not preview-out: a partial copy in the
// extension build must fail even when the packaging step copied it faithfully.
const pdf = 'extensions/becoder.pdf';
const distribution = path.dirname(createRequire(path.join(repositoryRoot, pdf, 'package.json')).resolve('pdfjs-dist/package.json'));
const preview = path.join(app, pdf, 'preview-out');
assert.strictEqual(JSON.parse(fs.readFileSync(path.join(distribution, 'package.json'), 'utf8')).version, '6.4.299');
const pdfAssets = new Map([
	['pdfjs/LICENSE', 'LICENSE'],
	['pdfjs/pdf.worker.min.mjs', 'build/pdf.worker.min.mjs'],
]);
for (const directory of ['cmaps', 'standard_fonts', 'iccs', 'wasm', 'web/images']) {
	const source = files(path.join(distribution, directory));
	assert.ok(source.length, 'Empty PDF.js resource directory: ' + directory);
	for (const file of source) {
		if (directory === 'wasm' && /^quickjs-eval\.(js|wasm)$/.test(file)) {
			continue;
		}
		const target = directory === 'web/images' ? 'images' : `pdfjs/${directory}`;
		pdfAssets.set(path.join(target, file), path.join(directory, file));
	}
}
assert.deepStrictEqual(files(preview), ['index.js', 'index.css', ...pdfAssets.keys()].map(file => path.normalize(file)).sort(), 'Unexpected or missing PDF preview files');
for (const [target, source] of pdfAssets) {
	const expected = fs.readFileSync(path.join(distribution, source));
	assert.ok(expected.length && expected.equals(fs.readFileSync(path.join(preview, target))), 'PDF.js asset differs: ' + target);
}

const archive = path.join(app, 'node_modules.asar');
function readModule(file: string): Buffer {
	try {
		// asar splits nested directories using the host platform's path separator.
		return asar.extractFile(archive, path.normalize(file));
	} catch (cause) {
		throw new Error('Failed to read ASAR module: ' + file, { cause });
	}
}
const acorn = JSON.parse(readModule('acorn/package.json').toString('utf8'));
assert.strictEqual(acorn.version, '8.16.0');
assert.strictEqual(acorn.license, 'MIT');
// The packaged AMD loader resolves these through the ASAR. The WASM loaders use
// unpacked files, and the CodeSnap webview needs an extension-relative script.
for (const file of ['vscode-textmate/release/main.js', 'vscode-textmate/release/wasm/main.js', 'vscode-oniguruma/release/main.js', '@xterm/xterm/lib/xterm.js']) {
	assert.ok(readModule(file).length > 0, 'Empty ASAR module: ' + file);
}
for (const file of ['vscode-oniguruma/release/onig.wasm', 'vscode-textmate/release/wasm/vscode-textmate.wasm']) {
	const source = fs.readFileSync(path.join(repositoryRoot, 'node_modules', file));
	assert.ok(source.length > 0 && source.equals(fs.readFileSync(path.join(app, 'node_modules.asar.unpacked', file))), 'WASM asset differs: ' + file);
}
for (const file of [
	'extensions/aadityanarayan.code-snap/node_modules/dom-to-image-even-more/dist/dom-to-image-more.min.js',
	'extensions/aadityanarayan.code-snap/node_modules/dom-to-image-even-more/LICENSE',
	'extensions/node_modules/typescript/LICENSE.txt',
	'extensions/node_modules/typescript/ThirdPartyNoticeText.txt',
]) {
	const source = fs.readFileSync(path.join(repositoryRoot, file));
	assert.ok(source.length > 0 && source.equals(fs.readFileSync(path.join(app, file))), 'Extension asset differs: ' + file);
}
console.log('Release payload is clean; OJ and PDF assets, Acorn, syntax highlighting, terminal, CodeSnap and TypeScript notices verified.');
