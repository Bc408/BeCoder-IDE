/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { test } from 'node:test';
import { createRequire } from 'module';
import { spawnSync } from 'child_process';

test('release payload accepts only the seeded data and onboarding source', async t => {
	const { assertCleanBeCoderPackage } = await import('../becoderPackage.ts');
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-payload-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	fs.mkdirSync(path.join(root, 'data/toolchains'), { recursive: true });
	fs.mkdirSync(path.join(root, 'coding'));
	fs.writeFileSync(path.join(root, 'coding/helloCoder.cpp'), 'onboarding');
	fs.writeFileSync(path.join(root, 'data/.becoder-data-root'), 'marker');
	fs.writeFileSync(path.join(root, 'data/.becoder-open-hello-coder'), '');
	assert.doesNotThrow(() => assertCleanBeCoderPackage(root));
	for (const relative of ['data/user-data', 'data/shared-data', 'data/extensions', 'tmp']) {
		fs.mkdirSync(path.join(root, relative));
		assert.throws(() => assertCleanBeCoderPackage(root), /Unexpected release payload/);
		fs.rmdirSync(path.join(root, relative));
	}
	fs.writeFileSync(path.join(root, 'data/argv.json'), '{}');
	assert.throws(() => assertCleanBeCoderPackage(root), /Unexpected release payload/);
	fs.unlinkSync(path.join(root, 'data/argv.json'));
	fs.writeFileSync(path.join(root, 'coding/solution.cpp'), 'user source');
	assert.throws(() => assertCleanBeCoderPackage(root), /Unexpected release payload/);
	fs.unlinkSync(path.join(root, 'coding/solution.cpp'));
	fs.writeFileSync(path.join(root, 'debug.log'), 'runtime log');
	assert.throws(() => assertCleanBeCoderPackage(root), /Unexpected release payload/);
});

test('release verification checks ASAR modules and unpacked runtime assets', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-release-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const repository = path.resolve(import.meta.dirname, '../../..'), app = path.join(root, 'resources/app');
	fs.mkdirSync(path.join(root, 'data/toolchains'), { recursive: true });
	fs.mkdirSync(path.join(root, 'coding'));
	for (const directory of [
		'extensions/becoder.oj-connect/dist/grammars',
		'extensions/becoder.oj-connect/dist/fonts',
		'extensions/becoder.pdf/preview-out',
	]) {
		fs.cpSync(path.join(repository, directory), path.join(app, directory), { recursive: true });
	}
	const packages = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-release-modules-'));
	t.after(() => fs.rmSync(packages, { recursive: true, force: true }));
	fs.mkdirSync(path.join(packages, 'acorn'), { recursive: true });
	fs.writeFileSync(path.join(packages, 'acorn/package.json'), JSON.stringify({ name: 'acorn', version: '8.16.0', license: 'MIT' }));
	for (const file of ['vscode-textmate/release/main.js', 'vscode-textmate/release/wasm/main.js', 'vscode-oniguruma/release/main.js', '@xterm/xterm/lib/xterm.js']) {
		fs.cpSync(path.join(repository, 'node_modules', file), path.join(packages, file));
	}
	const unpacked = path.join(app, 'node_modules.asar.unpacked');
	for (const file of ['vscode-oniguruma/release/onig.wasm', 'vscode-textmate/release/wasm/vscode-textmate.wasm']) {
		fs.cpSync(path.join(repository, 'node_modules', file), path.join(unpacked, file));
	}
	for (const file of [
		'extensions/aadityanarayan.code-snap/node_modules/dom-to-image-even-more/dist/dom-to-image-more.min.js',
		'extensions/aadityanarayan.code-snap/node_modules/dom-to-image-even-more/LICENSE',
		'extensions/node_modules/typescript/LICENSE.txt',
		'extensions/node_modules/typescript/ThirdPartyNoticeText.txt',
	]) {
		fs.cpSync(path.join(repository, file), path.join(app, file));
	}
	const require = createRequire(import.meta.url);
	await require('asar').createPackage(packages, path.join(app, 'node_modules.asar'));
	const verify = () => spawnSync(process.execPath, [path.join(repository, 'build/azure-pipelines/win32/verify-becoder-release-payload.ts'), root], { encoding: 'utf8', windowsHide: true });
	const result = verify();
	assert.strictEqual(result.status, 0, result.stdout + result.stderr);
	const worker = 'extensions/becoder.pdf/preview-out/pdfjs/pdf.worker.min.mjs';
	fs.writeFileSync(path.join(app, worker), 'corrupt');
	const corruptPdf = verify();
	assert.strictEqual(corruptPdf.status, 1);
	assert.match(corruptPdf.stderr, /PDF\.js asset differs: pdfjs\/pdf\.worker\.min\.mjs/);
	fs.copyFileSync(path.join(repository, worker), path.join(app, worker));
	fs.writeFileSync(path.join(unpacked, 'vscode-oniguruma/release/onig.wasm'), 'corrupt');
	const corrupt = verify();
	assert.strictEqual(corrupt.status, 1);
	assert.match(corrupt.stderr, /WASM asset differs: vscode-oniguruma\/release\/onig\.wasm/);
});
