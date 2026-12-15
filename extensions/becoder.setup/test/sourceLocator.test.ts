/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { test, type TestContext } from 'node:test';

function fixture(t: TestContext, directories: readonly string[] = []) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-source-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const request = { root, target: { directories, stem: '中文_题目' }, signal: new AbortController().signal, assertCurrent() { }, async assertAssociation() { } };
	return { root, request, folder: path.join(root, ...directories) };
}

test('shared source targets retain Unicode and all existing suffixes', t => {
	const { locateSourceFile } = require('../src/sourceLocator');
	for (const directories of [[], ['站点'], ['站点', '比赛']]) {
		const f = fixture(t, directories);
		assert.strictEqual(locateSourceFile(f.request).sourcePath, undefined);
		assert.deepStrictEqual(fs.readdirSync(f.root), []);
		fs.mkdirSync(f.folder, { recursive: true });
		for (const suffix of ['c', 'cpp', 'cc', 'cxx']) {
			const source = path.join(f.folder, '中文_题目.' + suffix);
			fs.writeFileSync(source, '// 保留\r\n');
			const found = locateSourceFile(f.request); assert.strictEqual(found.sourcePath, source); found.assertCurrent();
			assert.strictEqual(fs.readFileSync(source, 'utf8'), '// 保留\r\n'); fs.unlinkSync(source);
		}
	}
});

test('only the target stem can be selected, even with a stale association hint', t => {
	const { locateSourceFile } = require('../src/sourceLocator');
	const f = fixture(t), old = path.join(f.root, 'old.c'), target = path.join(f.root, '中文_题目.cpp');
	fs.writeFileSync(old, 'old'); fs.writeFileSync(target, 'new');
	const request = { ...f.request, associatedSourceUri: pathToFileURL(old).href };
	const found = locateSourceFile(request); assert.strictEqual(found.sourcePath, target);
	fs.writeFileSync(path.join(f.root, '中文_题目.cc'), 'second');
	assert.throws(() => locateSourceFile(request), /ambiguous/);
	assert.throws(() => found.assertCurrent(), /ambiguous/);
	fs.unlinkSync(target); assert.throws(() => found.assertCurrent());
});

test('ambiguous and redirected sources are rejected', t => {
	const { locateSourceFile } = require('../src/sourceLocator');
	const f = fixture(t); const source = path.join(f.root, '中文_题目.c'); fs.writeFileSync(source, 'keep');
	fs.writeFileSync(path.join(f.root, '中文_题目.cpp'), 'second'); assert.throws(() => locateSourceFile(f.request), /ambiguous/);
	fs.unlinkSync(path.join(f.root, '中文_题目.cpp')); fs.linkSync(source, path.join(f.root, 'alias.c'));
	assert.throws(() => locateSourceFile(f.request), /linked|ordinary/);
	for (const stem of ['../bad', '.hidden', 'con', 'x.', 'x/y', 'a'.repeat(197)]) {
		assert.throws(() => locateSourceFile({ ...f.request, target: { directories: [], stem } }));
	}
	const alias = path.join(f.root, 'redirect'); fs.symlinkSync(f.root, alias, 'junction');
	assert.throws(() => locateSourceFile({ ...f.request, root: alias }));
});
