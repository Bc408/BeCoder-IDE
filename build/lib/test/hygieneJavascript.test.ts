/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import cp from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { test } from 'node:test';
import VinylFile from 'vinyl';
import { all, copyrightFilter, indentationFilter, unicodeFilter } from '../../filters.ts';
import { checkNoNewJavaScriptFiles, hasAcceptedCopyrightHeader } from '../../hygiene.ts';
import { filter } from '../gulp/facade.ts';

test('CodeSnap retains upstream attribution and style without excluding application source from hygiene', async () => {
	const root = path.resolve(import.meta.dirname, '../../..');
	const files = ['extensions/aadityanarayan.code-snap/src/extension.js', 'extensions/aadityanarayan.code-snap/webview/src/snap.js', 'src/vs/base/common/event.ts', 'src/vs/base/common/marked/ordinary.js'];
	for (const patterns of [all, unicodeFilter, indentationFilter, copyrightFilter]) {
		const selected = filter(Array.from(patterns));
		const result = new Promise<string[]>((resolve, reject) => {
			const paths: string[] = [];
			selected.on('data', (file: VinylFile) => paths.push(file.relative.replace(/\\/g, '/')));
			selected.once('error', reject);
			selected.once('end', () => resolve(paths));
		});
		for (const file of files) { selected.write(new VinylFile({ cwd: root, base: root, path: path.join(root, file) })); }
		selected.end();
		assert.deepStrictEqual(await result, patterns === all ? files : ['src/vs/base/common/event.ts', 'src/vs/base/common/marked/ordinary.js']);
	}
});

test('shared MIT source retains its own copyright and requires the complete license header', () => {
	const header = [
		'/*---------------------------------------------------------------------------------------------',
		' *  Copyright (c) 2026 BeCoder contributors.',
		' *  Licensed under the MIT License. See LICENSE in the component root for license information.',
		' *--------------------------------------------------------------------------------------------*/'
	];
	assert.strictEqual(hasAcceptedCopyrightHeader(header), true);
	assert.strictEqual(hasAcceptedCopyrightHeader(header.slice(0, -1)), false);
	assert.strictEqual(hasAcceptedCopyrightHeader(header.map(line => line.replace('MIT License', 'Unspecified License'))), false);
});

test('commit JavaScript gate rejects additions without misclassifying baseline files', t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-hygiene-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const git = (...args: string[]) => cp.execFileSync('git', args, { cwd: root, stdio: 'pipe' });
	git('init');
	fs.writeFileSync(path.join(root, '.eslint-allowed-javascript-files'), 'allowed.js\n');
	fs.writeFileSync(path.join(root, 'legacy.js'), 'baseline');
	git('add', '.');
	git('-c', 'core.hooksPath=nonexistent', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'baseline');
	fs.writeFileSync(path.join(root, 'legacy.js'), 'modified');
	git('add', 'legacy.js');
	assert.strictEqual(checkNoNewJavaScriptFiles(root, true), undefined);
	assert.match(checkNoNewJavaScriptFiles(root)!, /legacy\.js/);
	fs.writeFileSync(path.join(root, 'new.cjs'), 'new');
	git('add', 'new.cjs');
	assert.match(checkNoNewJavaScriptFiles(root, true)!, /new\.cjs/);
	fs.writeFileSync(path.join(root, '.eslint-allowed-javascript-files'), 'allowed.js\nnew.cjs\n');
	assert.strictEqual(checkNoNewJavaScriptFiles(root, true), undefined);
});
