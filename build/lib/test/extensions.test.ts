/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { suite, test } from 'node:test';
import { getUnbundledExtensionFiles, isPackagedTypeScriptFile } from '../extensions.ts';

suite('extension packaging', () => {
	test('keeps the shared TypeScript runtime and language files without shipping compiler entry points', () => {
		const retained = ['package.json', 'LICENSE.txt', 'ThirdPartyNoticeText.txt', 'lib/typescript.js', 'lib/lib.d.ts', 'lib/lib.es2025.d.ts', 'lib/typescript.d.ts', 'lib/protocol.d.ts', 'lib/zh-cn/diagnosticMessages.generated.json'];
		const excluded = ['bin/tsc', 'lib/tsc.js', 'lib/_tsc.js', 'lib/tsc6.js', 'lib/_tsc6.js', 'lib/tsserverlibrary.d.ts', 'lib/typescriptServices.js'];
		assert.deepStrictEqual([...retained, ...excluded].filter(isPackagedTypeScriptFile), retained);
	});

	test('ships the script loaded by the CodeSnap webview and avoids duplicating the clangd bundle', () => {
		const extensions = path.resolve(import.meta.dirname, '../../../extensions');
		const codeSnap = path.join(extensions, 'aadityanarayan.code-snap');
		const files = getUnbundledExtensionFiles(codeSnap);
		const html = fs.readFileSync(path.join(codeSnap, 'webview', 'index.html'), 'utf8');
		assert.ok(files.some(file => file.endsWith('.js') && html.includes(file)));
		for (const file of files) {
			assert.ok(fs.statSync(path.join(codeSnap, file)).isFile(), file);
		}
		assert.deepStrictEqual(getUnbundledExtensionFiles(path.join(extensions, 'llvm-vs-code-extensions.vscode-clangd')), []);
	});

	test('fails explicitly if a new dependency would be dropped', t => {
		const extension = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-extension-'));
		t.after(() => fs.rmSync(extension, { recursive: true, force: true }));
		fs.writeFileSync(path.join(extension, 'package.json'), JSON.stringify({ dependencies: { example: '1.0.0' } }));
		assert.throws(() => getUnbundledExtensionFiles(extension), /require explicit packaging: example/);
	});
});
