/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { test } from 'node:test';
import { problemFileStem, problemDisplayName } from '../src/importPreferences';
import { ImportedProblem } from '../src/problem';
import { ProblemStore } from '../src/problemStore';
import { diffOutput } from '../src/diffOutput';

const problem: ImportedProblem = { name: 'A - Theatre Square', group: 'CF', url: 'https://codeforces.com/problemset/problem/1/A', timeLimit: 1000, memoryLimit: 256,
	interactive: false, tests: [{ input: '1\n', output: '2\n' }], batch: { id: 'a', size: 1 }, input: { type: 'stdin' }, output: { type: 'stdout' }, testType: 'single' };

test('fixed naming preserves the existing default rules', () => {
	assert.strictEqual(problemFileStem(problem), 'Theatre_Square');
	assert.strictEqual(problemDisplayName(problem), 'Theatre Square');
	assert.strictEqual(problemDisplayName({ name: 'A - B - C' }), 'B,C');
	assert.strictEqual(problemFileStem({ name: 'A - B - C' }), 'B_C');
	assert.strictEqual(problemFileStem({ name: '中文 123' }), '中文_123');

});

test('existing C association survives reimport and keeps checker', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-cph-settings-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const store = new ProblemStore(root), source = path.join(root, '1A.c');
	fs.writeFileSync(source, 'user template');
	await store.importProblem(problem, async () => true, undefined, { source });
	const association = store.load(source)!;
	assert.strictEqual(association.problem.srcPath, source);
	const saved = await store.saveSamples(association, problem.tests.map((item, id) => ({ ...item, id })), 'checker.py');
	await assert.rejects(store.saveSamples(association, association.problem.tests), { code: 'changed' });
	await assert.rejects(store.saveSamples(saved, saved.problem.tests, 'bad\0path'));
	await store.importProblem(problem, async () => true, undefined, { source });
	assert.strictEqual(fs.readFileSync(source, 'utf8'), 'user template');
	assert.strictEqual(store.load(source)!.problem.customCheckerPath, 'checker.py');
	assert.strictEqual(fs.existsSync(path.join(root, '1A.cpp')), false);
});

test('upstream difference tokens and bounded large-output fallback', () => {
	const diff = diffOutput('1 2\n', '1 3\n');
	assert.ok(diff.tokenDiff.some(item => item.token === '2' && item.status === 'missing'));
	assert.ok(diff.tokenDiff.some(item => item.token === '3' && item.status === 'extra'));
	assert.strictEqual(diffOutput('a '.repeat(20000), 'b '.repeat(20000)).tokenDiff.length, 2);
});
