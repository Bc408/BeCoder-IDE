/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { test, TestContext } from 'node:test';
import { ProblemStore, metadataName, safeSourceName } from '../src/problemStore';
import { ImportedProblem } from '../src/problem';

function workspace(t: TestContext): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-cph-test-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	return fs.realpathSync(root);
}

function problem(url = 'https://codeforces.com/problemset/problem/1/A'): ImportedProblem {
	return {
		name: '中文题目', group: 'Codeforces', url, timeLimit: 1000, memoryLimit: 256,
		interactive: false, tests: [{ input: '1\n', output: '2\n' }],
		batch: { id: 'one', size: 1 }, input: { type: 'stdin' }, output: { type: 'stdout' }, testType: 'single'
	};
}







/** Prepare test-owned source bytes before exercising metadata publication. */
async function importFixture(store: ProblemStore, input: ImportedProblem, confirm: Parameters<ProblemStore['importProblem']>[1], signal?: AbortSignal, target?: { source: string }, contents = '') {
 const source = target?.source ?? (store.readImportSource(input) ? require('url').fileURLToPath(store.readImportSource(input)!.sourceUri) : path.join(store.root, safeSourceName(input.name) + '.cpp'));
 if (!fs.existsSync(source)) { fs.writeFileSync(source, contents, { flag: 'wx' }); }
 return store.importProblem(input, confirm, signal, { source });
}

test('precise source samples never rebind a sibling solution or initialize source bytes', async t => {
	const root = workspace(t), store = new ProblemStore(root);
	const a = path.join(root, 'a.cpp'), b = path.join(root, 'b.cpp');
	fs.writeFileSync(a, '$CURSOR_PLACEHOLDER\r\nA'); fs.writeFileSync(b, 'B');
	const input = { name: 'A+B', group: 'luogu', url: 'https://www.luogu.com.cn/problem/P1001', interactive: false, tests: [{ input: ' 1\n', output: '' }] };
	await store.importSamplesForSource(a, input, async () => true);
	await store.importSamplesForSource(b, input, async () => true);
	assert.strictEqual(store.load(a)?.problem.srcPath, a); assert.strictEqual(store.load(b)?.problem.srcPath, b);
	assert.deepStrictEqual(store.load(a)?.problem.localLimitDefaults, ['time', 'memory']);
	assert.strictEqual(fs.readFileSync(a, 'utf8'), '$CURSOR_PLACEHOLDER\r\nA');
	const before = fs.readFileSync(path.join(root, '.cph', metadataName(a)), 'utf8');
	assert.strictEqual((await store.importSamplesForSource(a, { ...input, tests: [] }, async () => false)).kind, 'kept');
	assert.strictEqual(fs.readFileSync(path.join(root, '.cph', metadataName(a)), 'utf8'), before);
});

test('publishes CPH-compatible metadata for the prepared source', async t => {
	const root = workspace(t);
	const result = await importFixture(new ProblemStore(root), problem(), async () => assert.fail('new import must not confirm'), undefined, undefined, '');
	assert.strictEqual(result.kind, 'created');
	assert.strictEqual(Object.hasOwn(result, 'sourceCreated'), false);
	assert.strictEqual(fs.readFileSync(result.problem.srcPath, 'utf8'), '');
	const stored = JSON.parse(fs.readFileSync(path.join(root, '.cph', metadataName(result.problem.srcPath)), 'utf8'));
	assert.deepStrictEqual(stored, result.problem);
	assert.deepStrictEqual(fs.readdirSync(path.join(root, '.cph')), [metadataName(result.problem.srcPath)]);
});

test('new metadata for an existing source is not source initialization', async t => {
	const root = workspace(t), source = path.join(root, 'P1001.cpp');
	fs.writeFileSync(source, '$CURSOR_PLACEHOLDER\nuser source');
	const store = new ProblemStore(root);
	const result = await importFixture(store, problem(), async () => assert.fail(), undefined, { source }, '');
	assert.strictEqual(Object.hasOwn(result, 'sourceCreated'), false);
	assert.strictEqual(fs.readFileSync(source, 'utf8'), '$CURSOR_PLACEHOLDER\nuser source');
});

test('creates an upstream-style local problem without changing the existing source', async t => {
	const root = workspace(t);
	const source = path.join(root, 'manual.cpp');
	fs.writeFileSync(source, 'int main() { return 0; }');
	const store = new ProblemStore(root);
	const created = await store.createLocal(source);
	assert.strictEqual(fs.readFileSync(source, 'utf8'), 'int main() { return 0; }');
	assert.strictEqual(created.problem.local, true);
	assert.strictEqual(created.problem.url, source);
	assert.strictEqual(created.problem.name, 'Local: manual');
	assert.deepStrictEqual(created.problem.tests, [{ id: 0, input: '', output: '' }]);
	assert.deepStrictEqual(store.load(source)?.problem, created.problem);
	assert.strictEqual((await store.createLocal(source)).revision, created.revision);
});

test('same URL preserves source and declined replacement preserves exact metadata', async t => {
	const root = workspace(t);
	const store = new ProblemStore(root);
	const original = await importFixture(store, problem(), async () => false, undefined, undefined, '');
	fs.writeFileSync(original.problem.srcPath, 'user code');
	const file = path.join(root, '.cph', metadataName(original.problem.srcPath));
	const before = fs.readFileSync(file, 'utf8');
	const kept = await importFixture(store, { ...problem(), name: 'new title' }, async () => false, undefined, undefined, '');
	assert.strictEqual(kept.kind, 'kept');
	assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
	const updated = await importFixture(store, { ...problem(), tests: [{ input: '', output: '3' }] }, async () => true, undefined, undefined, '');
	assert.strictEqual(updated.kind, 'replaced');
	assert.strictEqual(updated.problem.srcPath, original.problem.srcPath);
	assert.strictEqual(fs.readFileSync(original.problem.srcPath, 'utf8'), 'user code');
	assert.strictEqual(updated.problem.tests[0].output, '3\n');
});

test('an exact OJ target rejects different problem metadata without rebinding source or samples', async t => {
	const root = workspace(t), store = new ProblemStore(root), source = path.join(root, '1_a.cpp');
	const first = await importFixture(store, problem(), async () => false, undefined, { source }, 'solution');
	const before = store.load(source)!;
	await assert.rejects(importFixture(store, problem('https://atcoder.jp/contests/abc001/tasks/abc001_1'), async () => assert.fail('a different identity is not sample replacement'), undefined, { source }, ''), /different problem/i);
	assert.strictEqual(fs.readFileSync(source, 'utf8'), 'solution');
	assert.strictEqual(store.load(first.problem.srcPath)!.revision, before.revision);
});

test('Windows case alias loads the existing exact source metadata and preserves declined samples', { skip: process.platform !== 'win32' }, async t => {
	const root = workspace(t), store = new ProblemStore(root);
	const source = path.join(root, '5657_A.cpp'), alias = path.join(root, '5657_a.cpp');
	const input = problem('https://ac.nowcoder.com/acm/contest/5657/A');
	fs.writeFileSync(source, 'user solution\r\n');
	await importFixture(store, input, async () => assert.fail('new metadata does not replace samples'), undefined, { source }, '');
	const snapshot = store.load(source)!;
	const before = fs.readFileSync(snapshot.metadataPath, 'utf8');
	assert.strictEqual(store.load(alias)?.metadataPath, snapshot.metadataPath);
	assert.strictEqual(store.load(alias)?.problem.srcPath, source);
	const result = await importFixture(store, { ...input, tests: [{ input: 'new', output: 'new' }] }, async existing => {
		assert.strictEqual(existing.srcPath, source);
		assert.deepStrictEqual(existing.tests, snapshot.problem.tests);
		return false;
	}, undefined, { source: alias }, 'must not initialize');
	assert.strictEqual(result.kind, 'kept');
	assert.strictEqual(result.problem.srcPath, source);
	assert.strictEqual(fs.readFileSync(source, 'utf8'), 'user solution\r\n');
	assert.strictEqual(fs.readFileSync(snapshot.metadataPath, 'utf8'), before);
	assert.deepStrictEqual(fs.readdirSync(path.join(root, '.cph')), [metadataName(source)]);
	assert.deepStrictEqual(fs.readdirSync(root).filter(name => name.endsWith('.cpp')), ['5657_A.cpp']);
});

test('Windows case alias exact import rejects a foreign existing association', { skip: process.platform !== 'win32' }, async t => {
	const root = workspace(t), store = new ProblemStore(root);
	const source = path.join(root, '5657_A.cpp'), alias = path.join(root, '5657_a.cpp');
	fs.writeFileSync(source, 'protected solution');
	await importFixture(store, problem('https://ac.nowcoder.com/acm/contest/5657/B'), async () => false, undefined, { source }, '');
	const snapshot = store.load(source)!;
	const before = fs.readFileSync(snapshot.metadataPath, 'utf8');
	await assert.rejects(importFixture(store, problem('https://ac.nowcoder.com/acm/contest/5657/A'), async () => assert.fail('foreign identity is not sample replacement'), undefined, { source: alias }, ''), /different problem/i);
	assert.strictEqual(fs.readFileSync(source, 'utf8'), 'protected solution');
	assert.strictEqual(fs.readFileSync(snapshot.metadataPath, 'utf8'), before);
	assert.deepStrictEqual(fs.readdirSync(path.join(root, '.cph')), [metadataName(source)]);
});

test('Windows case alias new metadata records the existing physical source casing', { skip: process.platform !== 'win32' }, async t => {
	const root = workspace(t), store = new ProblemStore(root);
	const source = path.join(root, '5657_A.cpp'), alias = path.join(root, '5657_a.cpp');
	fs.writeFileSync(source, 'existing solution');
	const result = await importFixture(store, problem('https://ac.nowcoder.com/acm/contest/5657/A'), async () => assert.fail(), undefined, { source: alias }, '');
	assert.strictEqual(result.problem.srcPath, source);
	assert.strictEqual(Object.hasOwn(result, 'sourceCreated'), false);
	assert.strictEqual(fs.readFileSync(source, 'utf8'), 'existing solution');
	assert.deepStrictEqual(fs.readdirSync(path.join(root, '.cph')), [metadataName(source)]);
});

test('Windows case alias local creation and precise sample import use the physical source', { skip: process.platform !== 'win32' }, async t => {
	const root = workspace(t), store = new ProblemStore(root);
	const source = path.join(root, '5657_A.cpp'), alias = path.join(root, '5657_a.cpp');
	fs.writeFileSync(source, 'local solution');
	const local = await store.createLocal(alias);
	assert.strictEqual(local.problem.srcPath, source);
	assert.strictEqual(local.problem.url, source);
	assert.strictEqual(store.load(alias)?.metadataPath, local.metadataPath);
	const input = { name: 'A', group: 'NowCoder', url: 'https://ac.nowcoder.com/acm/contest/5657/A', interactive: false, tests: [{ input: '1', output: '2' }] };
	const imported = await store.importSamplesForSource(alias, input, async existing => {
		assert.strictEqual(existing.srcPath, source);
		return true;
	});
	assert.strictEqual(imported.kind, 'replaced');
	assert.strictEqual(imported.problem.srcPath, source);
	assert.strictEqual(store.load(alias)?.problem.url, input.url);
	assert.strictEqual(fs.readFileSync(source, 'utf8'), 'local solution');
	assert.deepStrictEqual(fs.readdirSync(path.join(root, '.cph')), [metadataName(source)]);
});

test('an exact OJ target accepts the same CF contest and problemset identity', async t => {
	const root = workspace(t), store = new ProblemStore(root), source = path.join(root, '1_a.cpp');
	await importFixture(store, problem('https://codeforces.com/contest/1/problem/A'), async () => false, undefined, { source }, 'solution');
	const result = await importFixture(store, problem('https://codeforces.com/problemset/problem/1/A?locale=en'), async () => true, undefined, { source }, '');
	assert.strictEqual(result.kind, 'replaced');
	assert.strictEqual(fs.readFileSync(source, 'utf8'), 'solution');
});

test('different URLs cannot rebind an associated source', async t => {
	const root = workspace(t);
	fs.writeFileSync(path.join(root, '中文题目.cpp'), 'existing');
	const store = new ProblemStore(root);
	const a = await importFixture(store, problem(), async () => true, undefined, undefined, '');
	await assert.rejects(importFixture(store, problem('https://atcoder.jp/contests/abc001/tasks/abc001_1'), async () => true), /different problem/);
	assert.strictEqual(store.load(a.problem.srcPath)?.problem.url, a.problem.url);
	assert.strictEqual(fs.readFileSync(path.join(root, '中文题目.cpp'), 'utf8'), 'existing');
});



test('filename reuse rejects linked source files and preserves their target', async t => {
	const root = workspace(t);
	const target = path.join(root, 'target.cpp');
	fs.writeFileSync(target, 'protected');
	fs.linkSync(target, path.join(root, '中文题目.cpp'));
	await assert.rejects(importFixture(new ProblemStore(root), problem(), async () => true, undefined, undefined, ''), { code: 'unsafe-path' });
	assert.strictEqual(fs.readFileSync(target, 'utf8'), 'protected');
});

test('refuses changed metadata after confirmation without overwriting the edit', async t => {
	const root = workspace(t);
	const store = new ProblemStore(root);
	const created = await importFixture(store, problem(), async () => true, undefined, undefined, '');
	const file = path.join(root, '.cph', metadataName(created.problem.srcPath));
	await assert.rejects(importFixture(store, problem(), async () => {
		fs.writeFileSync(file, 'edited during confirmation');
		return true;
	}, undefined, undefined, ''), { code: 'changed' });
	assert.strictEqual(fs.readFileSync(file, 'utf8'), 'edited during confirmation');
});

test('nested contest stores reject a replaced site ancestor after confirmation', async t => {
	const root = workspace(t), site = path.join(root, 'nowcoder');
	const store = new ProblemStore(root).child('nowcoder').child('训练赛_5657');
	const first = await importFixture(store, problem(), async () => true, undefined, undefined, '');
	fs.writeFileSync(first.problem.srcPath, 'user code');
	await assert.rejects(importFixture(store, problem(), async () => {
		fs.renameSync(site, path.join(root, 'old-site')); fs.mkdirSync(site);
		return true;
	}, undefined, undefined, ''), { code: 'changed' });
	assert.strictEqual(fs.readFileSync(path.join(root, 'old-site', '训练赛_5657', path.basename(first.problem.srcPath)), 'utf8'), 'user code');
	assert.deepStrictEqual(fs.readdirSync(site), []);
});

test('rejects another importer during confirmation and unlocks afterwards', async t => {
	const root = workspace(t);
	const store = new ProblemStore(root);
	await importFixture(store, problem(), async () => true, undefined, undefined, '');
	await importFixture(store, problem(), async () => {
		await assert.rejects(importFixture(new ProblemStore(root), problem(), async () => true, undefined, undefined, ''), { code: 'busy' });
		return false;
	}, undefined, undefined, '');
	assert.strictEqual((await importFixture(store, problem(), async () => true, undefined, undefined, '')).kind, 'replaced');
});

test('aborted confirmation retires the lock and preserves source and samples', async t => {
	const root = workspace(t);
	const store = new ProblemStore(root);
	const created = await importFixture(store, problem(), async () => true, undefined, undefined, '');
	const controller = new AbortController();
	await assert.rejects(importFixture(store, problem(), async () => {
		controller.abort();
		return true;
	}, controller.signal, undefined, ''), { name: 'AbortError' });
	assert.ok(fs.existsSync(created.problem.srcPath));
	assert.strictEqual((await importFixture(store, problem(), async () => false, undefined, undefined, '')).kind, 'kept');
});

test('loads legacy CPH transport-less metadata without importing settings', async t => {
	const root = workspace(t);
	const source = path.join(root, 'legacy.cpp');
	fs.writeFileSync(source, 'existing');
	fs.mkdirSync(path.join(root, '.cph'));
	const old = { name: 'old', url: problem().url, group: 'cf', timeLimit: 1000, memoryLimit: 256, interactive: false,
		srcPath: source, tests: [{ id: 42, input: 'no newline', output: '  meaningful ' }] };
	fs.writeFileSync(path.join(root, '.cph', metadataName(source)), JSON.stringify(old));
	const result = await importFixture(new ProblemStore(root), problem(), async () => false, undefined, undefined, '');
	assert.strictEqual(result.problem.srcPath, source);
	assert.deepStrictEqual(result.problem.tests, old.tests);
});

test('rejects redirected .cph junction without writing outside the workspace', async t => {
	const root = workspace(t);
	const outside = workspace(t);
	fs.symlinkSync(outside, path.join(root, '.cph'), 'junction');
	await assert.rejects(importFixture(new ProblemStore(root), problem(), async () => true, undefined, undefined, ''), { code: 'unsafe-path' });
	assert.deepStrictEqual(fs.readdirSync(outside), []);
});

test('does not follow page path separators or Windows device names', () => {
	for (const name of ['../../evil', 'CON', 'NUL.txt', 'a:b', 'a\\b', '...', '中文题目']) {
		const stem = safeSourceName(name);
		assert.ok(!/[<>:"/\\|?*]/.test(stem));
		assert.ok(!stem.startsWith('.'));
		assert.ok(!/^(CON|NUL)(\.|$)/i.test(stem));
	}
});

test('failed metadata publication preserves original data, removes only owned temporary file and releases lease', async t => {
	const root = workspace(t);
	const store = new ProblemStore(root);
	const original = await importFixture(store, problem(), async () => true, undefined, undefined, '');
	const snapshot = store.load(original.problem.srcPath)!;
	const before = fs.readFileSync(snapshot.metadataPath, 'utf8');
	const rename = t.mock.method(require('fs'), 'renameSync', () => { throw Object.assign(new Error('injected publication failure'), { code: 'EACCES' }); });
	await assert.rejects(importFixture(store, problem(), async () => true, undefined, undefined, ''), /injected publication/);
	await assert.rejects(store.saveSamples(snapshot, [{ id: 0, input: '', output: 'edit' }]), /injected publication/);
	assert.strictEqual(fs.readFileSync(snapshot.metadataPath, 'utf8'), before);
	assert.deepStrictEqual(fs.readdirSync(path.join(root, '.cph')), [metadataName(original.problem.srcPath)]);
	rename.mock.restore();
	assert.strictEqual((await importFixture(store, problem(), async () => true, undefined, undefined, '')).kind, 'replaced');
});

test('old prototype lock file is not deleted and cannot block new imports', async t => {
	const root = workspace(t);
	fs.mkdirSync(path.join(root, '.cph'));
	const oldLock = path.join(root, '.cph', '.becoder-import.lock');
	fs.writeFileSync(oldLock, 'old owner');
	await importFixture(new ProblemStore(root), problem(), async () => true, undefined, undefined, '');
	assert.strictEqual(fs.readFileSync(oldLock, 'utf8'), 'old owner');
});


test('import source association is readonly and exact existing source is mandatory', async t => {
	const root = workspace(t), store = new ProblemStore(root);
	const read = (store as unknown as { readImportSource(input: ImportedProblem): unknown }).readImportSource;
	assert.strictEqual(typeof read, 'function');
	assert.strictEqual(read.call(store, problem()), undefined);
	assert.deepStrictEqual(fs.readdirSync(root), []);
	await assert.rejects(Reflect.apply(store.importProblem, store, [problem(), async () => true, undefined, { source: path.join(root, 'missing.cpp') }]));
	assert.strictEqual(fs.existsSync(path.join(root, 'missing.cpp')), false);
});
