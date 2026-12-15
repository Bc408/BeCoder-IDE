/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import { createHash } from 'crypto';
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
	const source = target?.source ?? path.join(store.root, safeSourceName(input.name) + '.cpp');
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
	const kept = await importFixture(store, { ...problem(), name: 'new title' }, async () => false, undefined, { source: original.problem.srcPath });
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

test('exact imports use official task aliases without merging contest or site identities', async t => {
	const root = workspace(t), store = new ProblemStore(root);
	const aliases = [
		['https://www.luogu.com.cn/problem/b2004/', 'https://www.luogu.com.cn/problem/B2004'],
		['https://ac.nowcoder.com/acm/problem/14000/', 'https://ac.nowcoder.com/acm/problem/14000'],
		['https://www.lanqiao.cn/problems/1001/learning/?page=2', 'https://www.lanqiao.cn/problems/1001/learning/']
	];
	for (const [index, [alias, canonical]] of aliases.entries()) {
		const source = path.join(root, 'alias' + index + '.cpp');
		await importFixture(store, problem(alias), async () => false, undefined, { source }, 'solution');
		assert.ok(store.checkImport(source, 'existing', canonical));
		assert.throws(() => store.checkImport(source, 'existing', 'https://www.luogu.com.cn/problem/B2004?contestId=1'), { code: 'association-conflict' });
		const result = await importFixture(store, problem(canonical), async () => true, undefined, { source }, '');
		assert.strictEqual(result.kind, 'replaced');
		assert.strictEqual(fs.readFileSync(source, 'utf8'), 'solution');
	}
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
	const result = await importFixture(new ProblemStore(root), problem(), async () => false, undefined, { source });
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


test('load and import require the exact source to exist', async t => {
	const root = workspace(t), store = new ProblemStore(root), source = path.join(root, 'missing.cpp');
	assert.throws(() => store.load(source), { code: 'ENOENT' });
	await assert.rejects(store.importProblem(problem(), async () => true, undefined, { source }), { code: 'ENOENT' });
	assert.deepStrictEqual(fs.readdirSync(root), []);
});

test('preserves original records across copy and resave without following moved paths', async t => {
	const root = workspace(t), folder = path.join(root, '中文 练习'), source = path.join(folder, '题 A.cpp');
	fs.mkdirSync(folder); fs.writeFileSync(source, 'draft');
	const original = new ProblemStore(folder), directory = path.join(folder, '.cph');
	fs.mkdirSync(directory);
	const name = '.题 A.cpp_' + createHash('md5').update(source).digest('hex') + '.prob';
	const file = path.join(directory, name);
	const fixture = { name: 'A', group: 'cf', url: problem().url, srcPath: source, interactive: false,
		timeLimit: 2100, memoryLimit: 512, tests: [{ id: 43, input: ' 1\r\n', output: ' 2\n\n' }], customCheckerPath: 'special.cpp' };
	const bytes = JSON.stringify(fixture);
	fs.writeFileSync(file, bytes);
	const copy = path.join(root, '副本 A'), duplicate = path.join(copy, '题 A.cpp');
	fs.cpSync(folder, copy, { recursive: true });
	const copied = new ProblemStore(copy);
	assert.strictEqual(copied.load(duplicate), undefined);
	const local = await copied.createLocal(duplicate);
	assert.strictEqual(local.problem.url, duplicate);
	assert.strictEqual(local.problem.srcPath, duplicate);
	assert.strictEqual(local.problem.customCheckerPath, undefined);
	assert.strictEqual(fs.readFileSync(path.join(copy, '.cph', name), 'utf8'), bytes);
	for (const next of ['different.cpp', '题 A.c', '题 A.cc', '题 A.cxx']) {
		const moved = path.join(folder, next);
		fs.renameSync(source, moved);
		assert.strictEqual(original.load(moved), undefined);
		fs.renameSync(moved, source);
		assert.strictEqual(original.load(source)?.problem.srcPath, source);
	}
	fs.unlinkSync(source); fs.writeFileSync(source, 'recreated');
	assert.strictEqual(fs.readFileSync(file, 'utf8'), bytes);
	const snapshot = original.load(source)!;
	const saved = await original.saveSamples(snapshot, snapshot.problem.tests);
	for (const [key, value] of Object.entries(fixture)) {
		assert.deepStrictEqual(saved.problem[key as keyof typeof fixture], value);
	}
	assert.strictEqual(fs.readFileSync(source, 'utf8'), 'recreated');
	assert.strictEqual(fs.readFileSync(path.join(copy, '.cph', name), 'utf8'), bytes);
});

test('does not replace a byte-identical new record during confirmation', async t => {
	const root = workspace(t), store = new ProblemStore(root), source = path.join(root, 'a.cpp');
	await importFixture(store, problem(), async () => true, undefined, { source });
	const metadata = store.load(source)!.metadataPath;
	const original = fs.readFileSync(metadata);
	await assert.rejects(store.importProblem({ ...problem(), tests: [] }, async () => {
		fs.renameSync(metadata, metadata + '.previous');
		fs.writeFileSync(metadata, original);
		return true;
	}, undefined, { source }), { code: 'changed' });
	assert.deepStrictEqual(fs.readFileSync(metadata), original);
});

test('malformed records block local creation and import without replacing any bytes', async t => {
	const root = workspace(t), store = new ProblemStore(root), source = path.join(root, 'a.cpp');
	fs.writeFileSync(source, 'code');
	const info = await store.createLocal(source);
	for (const data of ['{', JSON.stringify({ ...info.problem, tests: [{}] }), JSON.stringify({ ...info.problem, srcPath: path.join(root, 'other.cpp') })]) {
		fs.writeFileSync(info.metadataPath, data);
		assert.throws(() => store.load(source), { code: 'invalid-record' });
		await assert.rejects(store.createLocal(source), { code: 'invalid-record' });
		await assert.rejects(store.importProblem(problem(), async () => assert.fail(), undefined, { source }), { code: 'invalid-record' });
		assert.strictEqual(fs.readFileSync(info.metadataPath, 'utf8'), data);
	}
});

test('only beforeCreate reads orphan records and never follows a stored source path', async t => {
	const root = workspace(t), store = new ProblemStore(root), source = path.join(root, 'a.cpp');
	assert.deepStrictEqual(await store.inspectExact(source, 'beforeCreate'), { kind: 'missing' });
	await importFixture(store, problem(), async () => true, undefined, { source });
	const { metadataPath, revision } = store.load(source)!;
	fs.unlinkSync(source);
	const orphan = await store.inspectExact(source, 'beforeCreate');
	assert.strictEqual(orphan.kind, 'valid');
	assert.strictEqual(orphan.revision, revision);
	assert.strictEqual(store.checkImport(source, 'beforeCreate', problem().url)?.revision, revision);
	assert.throws(() => store.checkImport(source, 'beforeCreate', 'https://codeforces.com/contest/1/problem/B'), { code: 'association-conflict' });
	await assert.rejects(store.inspectExact(source, 'existing'), { code: 'ENOENT' });
	fs.writeFileSync(metadataPath, '{');
	assert.deepStrictEqual(await store.inspectExact(source, 'beforeCreate'), { kind: 'invalid' });
	assert.strictEqual(fs.existsSync(source), false);
	await assert.rejects(store.inspectExact(path.join(root, '..', 'other.cpp'), 'beforeCreate'), { code: 'unsafe-path' });
});

test('an unreadable exact file is distinct from an unsafe link or denied directory access', async t => {
	const root = workspace(t), store = new ProblemStore(root), source = path.join(root, 'a.cpp');
	fs.writeFileSync(source, 'original');
	const { metadataPath } = await store.createLocal(source);
	const read = fs.readFileSync;
	const denied = t.mock.method(require('fs'), 'readFileSync', (file: string, encoding: BufferEncoding) => {
		if (file === metadataPath) { throw Object.assign(new Error('locked record'), { code: 'EACCES' }); }
		return read(file, encoding);
	});
	assert.deepStrictEqual(await store.inspectExact(source, 'existing'), { kind: 'unreadable' });
	await assert.rejects(store.createLocal(source), { code: 'unreadable-record' });
	await assert.rejects(store.importProblem(problem(), async () => assert.fail(), undefined, { source }), { code: 'unreadable-record' });
	denied.mock.restore();
	const stat = fs.lstatSync;
	const blocked = t.mock.method(require('fs'), 'lstatSync', (file: string, options: fs.StatOptions) => {
		if (file === path.dirname(metadataPath)) { throw Object.assign(new Error('directory denied'), { code: 'EACCES' }); }
		return stat(file, options);
	});
	await assert.rejects(store.inspectExact(source, 'existing'), { code: 'EACCES' });
	blocked.mock.restore();
	fs.linkSync(metadataPath, metadataPath + '.link');
	await assert.rejects(store.inspectExact(source, 'existing'), { code: 'unsafe-path' });
});

test('unknown links block replacement without claiming a proven mismatch', async t => {
	const root = workspace(t), store = new ProblemStore(root), source = path.join(root, 'a.cpp');
	const original = problem('https://example.org/task/1');
	await importFixture(store, original, async () => true, undefined, { source });
	const before = store.load(source)!;
	for (const next of [problem(), problem('https://example.org/task/2')]) {
		await assert.rejects(store.importProblem(next, async () => assert.fail(), undefined, { source }), { code: 'association-unverified' });
		assert.strictEqual(store.load(source)?.revision, before.revision);
	}
	assert.strictEqual((await store.importProblem(original, async () => false, undefined, { source })).kind, 'kept');
});

test('a record appearing before publication cannot be overwritten without confirmation', async t => {
	const root = workspace(t), store = new ProblemStore(root), source = path.join(root, 'a.cpp');
	fs.writeFileSync(source, 'draft');
	const file = path.join(root, '.cph', metadataName(source));
	const guard = () => {
		if (fs.existsSync(path.dirname(file)) && !fs.existsSync(file)) {
			const entry = fs.readdirSync(path.dirname(file)).find(candidate => candidate.endsWith('.tmp'));
			if (entry) { fs.writeFileSync(file, 'concurrent'); }
		}
	};
	await assert.rejects(store.importProblem(problem(), async () => assert.fail(), undefined, { source }, undefined, guard), { code: 'EEXIST' });
	assert.strictEqual(fs.readFileSync(file, 'utf8'), 'concurrent');
	assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]);
});

test('stops after confirmation replaces the selected source without touching metadata', async t => {
	const root = workspace(t), store = new ProblemStore(root), source = path.join(root, 'a.cpp');
	await importFixture(store, problem(), async () => true, undefined, { source });
	const { metadataPath } = store.load(source)!;
	const before = fs.readFileSync(metadataPath);
	await assert.rejects(store.importSamplesForSource(source, problem(), async () => {
		fs.renameSync(source, source + '.old');
		fs.writeFileSync(source, 'new owner');
		return true;
	}), { code: 'changed' });
	assert.deepStrictEqual(fs.readFileSync(metadataPath), before);
	assert.strictEqual(fs.readFileSync(source, 'utf8'), 'new owner');
});
