/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { test } from 'node:test';
import { ImportController, browserImportTarget, type ImportHost } from '../src/importController';
import { LuoguAdapter } from '../src/adapters/luogu/adapter';
import { AtCoderAdapter } from '../src/adapters/atcoder/adapter';
import { NowcoderAdapter } from '../src/adapters/nowcoder/adapter';
import { defaultDirectories } from '../src/settings';
import { companionContestTitle } from '../src/importTarget';
import type { SourceImportLease, SourcePreparationApi } from 'becoder-source';
import type { OjAdapter } from '../src/adapters/adapter';
import { cphSamples } from '../src/cphHost';

const { createSourceServiceFixture } = require(path.resolve(__dirname, '../../../becoder.setup/out-test/test/sourceServiceFixture.js')) as { createSourceServiceFixture(): SourcePreparationApi };
function testLease(root: string, release: () => Promise<void> = async () => { }): SourceImportLease { return { root, assertCurrent() { }, release }; }
function testHost(value: Partial<ImportHost> & Pick<ImportHost, 'folders'>): ImportHost {
	const sources = createSourceServiceFixture();
	return { directories: () => defaultDirectories, sources: async () => sources, acquireLease: async root => testLease(root), withoutSourceFollowing: async operation => operation(), assertAssociation: async () => { }, open: async () => { }, ...value };
}

test('sample fields retain the raw title and only map known website limits', () => {
	const document = { ref: { site: 'luogu' as const, nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A - B - C', bodies: [], samples: [], limits: [], interactive: false };
	assert.deepStrictEqual(cphSamples(document), { name: document.title, group: 'luogu', url: document.ref.url, interactive: false, tests: [], timeLimitMs: undefined, memoryLimitMiB: undefined });
	assert.strictEqual(cphSamples({ ...document, limits: [{ label: 'Time Limit', value: '1.5 sec' }] }).timeLimitMs, 1500);
});

test('Get reuses the unique C or C++ source without creating a cpp duplicate', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-get-extension-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const site = path.join(root, 'luogu'); fs.mkdirSync(site);
	const file = path.join(site, 'p1001.cxx'); fs.writeFileSync(file, 'existing solution');
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'p1001.cpp' }] as unknown as OjAdapter[], testHost({
		folders: () => [root], directories: () => defaultDirectories, open: async () => { }
	}));
	const result = await importer.import({ ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [], samples: [], limits: [], interactive: false });
	assert.strictEqual(fileURLToPath(result!.sourceUri), file);
	assert.deepStrictEqual(fs.readdirSync(site), ['p1001.cxx']);
	assert.strictEqual(fs.readFileSync(file, 'utf8'), 'existing solution');
});

test('Get checks the exact candidate before and after creation and reuses only the current path', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oj-副本 练习-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const site = path.join(root, 'luogu'); fs.mkdirSync(site);
	fs.writeFileSync(path.join(site, 'old.cpp'), 'previous solution');
	const checked: unknown[][] = [];
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'p1001.cpp' }] as unknown as OjAdapter[], testHost({
		folders: () => [root], assertAssociation: async (...args) => { checked.push(args); }
	}));
	const ref = { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' };
	const document = { ref, title: 'A+B', bodies: [], samples: [], limits: [], interactive: false };
	const { sourceUri } = await importer.import(document);
	assert.strictEqual(fileURLToPath(sourceUri), path.join(site, 'p1001.cpp'));
	await importer.import(document);
	assert.deepStrictEqual(checked, [[sourceUri, ref, 'get', 'beforeCreate'], [sourceUri, ref, 'get', 'existing'], [sourceUri, ref, 'get', 'existing']]);
	assert.strictEqual(fs.readFileSync(path.join(site, 'old.cpp'), 'utf8'), 'previous solution');
});

test('Get rejects multiple matching sources without showing or writing another file', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-get-ambiguous-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const site = path.join(root, 'luogu'); fs.mkdirSync(site);
	fs.writeFileSync(path.join(site, 'p1001.c'), 'C'); fs.writeFileSync(path.join(site, 'p1001.cpp'), 'C++');
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'p1001.cpp' }] as unknown as OjAdapter[], testHost({
		folders: () => [root], directories: () => defaultDirectories, open: async () => assert.fail('ambiguous source must not open')
	}));
	await assert.rejects(importer.import({ ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [], samples: [], limits: [], interactive: false }), /oj-connect-source-ambiguous/);
	assert.deepStrictEqual(fs.readdirSync(site).sort(), ['p1001.c', 'p1001.cpp']);
});

test('Get captures one root without locking before website read and holds its lease through the panel', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-import-reserved-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	let acquired = 0, released = 0;
	const host: ImportHost = testHost({
		folders: () => [root], directories: () => defaultDirectories,
		acquireLease: async selected => { assert.strictEqual(selected, root); acquired++; assert.deepStrictEqual(fs.readdirSync(root), []); return testLease(root, async () => { released++; }); },
		open: async (source, _problem, actualSignal) => { assert.strictEqual(fileURLToPath(source), path.join(root, 'luogu', 'p1001.cpp')); assert.strictEqual(actualSignal.aborted, false); assert.strictEqual(released, 0); }
	});
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'p1001.cpp' }] as unknown as OjAdapter[], host);
	importer.beginBrowserGet('early-get');
	assert.strictEqual(acquired, 0); assert.deepStrictEqual(fs.readdirSync(root), []);
	const result = await importer.import({ ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [], samples: [], limits: [], interactive: false }, 'early-get');
	assert.ok(result); assert.strictEqual(acquired, 1); assert.strictEqual(released, 1);
	importer.endBrowserGet('early-get');
});

test('a cancelled browser Get cannot acquire a write lock or publish source', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-import-retired-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const host: ImportHost = testHost({
		folders: () => [root], directories: () => defaultDirectories, acquireLease: async () => assert.fail('a cancelled Get cannot start writing'), open: async () => assert.fail()
	});
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'p1001.cpp' }] as unknown as OjAdapter[], host);
	importer.beginBrowserGet('retired'); importer.cancel('retired');
	await assert.rejects(importer.import({ ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [], samples: [], limits: [], interactive: false }, 'retired'), { name: 'AbortError' });
	assert.deepStrictEqual(fs.readdirSync(root), []); importer.endBrowserGet('retired');
});

test('cancellation while acquiring the short write lock releases a late permit without writing', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-import-late-permit-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	let deliver!: (lease: SourceImportLease) => void, released = 0;
	const permit = new Promise<SourceImportLease>(resolve => { deliver = resolve; });
	const host: ImportHost = testHost({
		folders: () => [root], directories: () => defaultDirectories,
		acquireLease: async () => permit, open: async () => assert.fail('a retired Get cannot show a panel')
	});
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'p1001.cpp' }] as unknown as OjAdapter[], host);
	importer.beginBrowserGet('late-permit');
	const pending = importer.import({ ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [], samples: [], limits: [], interactive: false }, 'late-permit');
	importer.cancel('late-permit');
	deliver(testLease(root, async () => { released++; }));
	await assert.rejects(pending, { name: 'AbortError' });
	assert.strictEqual(released, 1); assert.deepStrictEqual(fs.readdirSync(root), []); importer.endBrowserGet('late-permit');
});
test('browser targets use actual adapters and settings without accepting unsupported same-site entries', () => {
	const adapters = [new LuoguAdapter({} as ConstructorParameters<typeof LuoguAdapter>[0]), new AtCoderAdapter({} as ConstructorParameters<typeof AtCoderAdapter>[0]), new NowcoderAdapter({} as ConstructorParameters<typeof NowcoderAdapter>[0])];
	for (const [url, expected] of [
		['https://www.luogu.com.cn/problem/P1001', { directory: 'practice', fileName: 'p1001.cpp' }],
		['https://atcoder.jp/contests/abc086/tasks/abc086_a?lang=en', { directory: 'atcoder', fileName: 'abc086_a.cpp' }],
		['https://ac.nowcoder.com/acm/problem/18204', { directory: 'nowcoder', fileName: '18204.cpp' }],
		['https://ac.nowcoder.com/acm/contest/5657/A', { directory: 'nowcoder', fileName: '5657_a.cpp' }],
		['https://ac.nowcoder.com/pat/1/problem/2', undefined],
		['https://codeforces.com/problemset/problem/1/A', undefined],
		['P1001.cpp', undefined]
	] as const) { assert.deepStrictEqual(browserImportTarget(url, () => ({ ...defaultDirectories, luogu: 'practice' }), adapters), expected); }
	assert.strictEqual(browserImportTarget('https://codeforces.com/problemset/problem/1/A', () => assert.fail('unsupported page must ignore OJ settings'), adapters), undefined);
});

test('contest imports use only the selected mode target and never adopt legacy folders', t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-contest-target-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const adapters = [new NowcoderAdapter({} as ConstructorParameters<typeof NowcoderAdapter>[0]), new LuoguAdapter({} as ConstructorParameters<typeof LuoguAdapter>[0])];
	const url = 'https://ac.nowcoder.com/acm/contest/5657/A';
	const target = (enabled: boolean, title?: string) => Reflect.apply(browserImportTarget, undefined, [url, () => defaultDirectories, adapters, { byContest: enabled, contestTitle: title, root }]);
	assert.deepStrictEqual(target(false), { directory: 'nowcoder', fileName: '5657_a.cpp' });
	assert.deepStrictEqual(target(true, '训练赛'), { directory: 'nowcoder', subdirectory: '训练赛_5657', fileName: '5657_a.cpp' });
	assert.deepStrictEqual(target(true), { directory: 'nowcoder', subdirectory: '训练赛_5657', fileName: '5657_a.cpp' }, 'first recorded name remains fixed');
	fs.writeFileSync(path.join(root, 'nowcoder', '5657_A.cpp'), 'old solution');
	assert.deepStrictEqual(target(true, '训练赛'), { directory: 'nowcoder', subdirectory: '训练赛_5657', fileName: '5657_a.cpp' }, 'flat sources cannot redirect grouped imports');
	fs.unlinkSync(path.join(root, 'nowcoder', '5657_A.cpp'));
	fs.mkdirSync(path.join(root, 'nowcoder', '旧比赛名_5657')); fs.writeFileSync(path.join(root, 'nowcoder', '旧比赛名_5657', '5657_a.cpp'), 'kept');
	assert.deepStrictEqual(target(true, '新比赛名'), { directory: 'nowcoder', subdirectory: '训练赛_5657', fileName: '5657_a.cpp' });
	assert.deepStrictEqual(target(false), { directory: 'nowcoder', fileName: '5657_a.cpp' }, 'grouped sources cannot redirect flat imports');
	assert.deepStrictEqual(Reflect.apply(browserImportTarget, undefined, ['https://ac.nowcoder.com/acm/problem/18204', () => defaultDirectories, adapters, { byContest: true }]), { directory: 'nowcoder', fileName: '18204.cpp' });
});

test('Get Problem creates the same contest target as browser CPH import', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-contest-get-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const document = { ref: { site: 'nowcoder', nativeId: 'contest/5657/A', url: 'https://ac.nowcoder.com/acm/contest/5657/A' }, contestTitle: '训练赛', title: 'A+B', bodies: [{ locale: 'zh-CN', sections: [] }], samples: [], limits: [], interactive: false };
	const importer = new ImportController([new NowcoderAdapter({} as ConstructorParameters<typeof NowcoderAdapter>[0])], testHost({ folders: () => [root], directories: () => defaultDirectories, byContest: () => true, open: async () => { } }) as ImportHost);
	const first = await importer.import(document); assert.ok(first);
	assert.strictEqual(fileURLToPath(first.sourceUri), path.join(root, 'nowcoder', '训练赛_5657', '5657_a.cpp'));
	fs.writeFileSync(fileURLToPath(first.sourceUri), 'user solution');
	assert.deepStrictEqual(await importer.import({ ...document, contestTitle: '比赛改名' }), first);
	assert.strictEqual(fs.readFileSync(fileURLToPath(first.sourceUri), 'utf8'), 'user solution');
});

test('contest Get retains selected root identity while acquiring the shared lease', async t => {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-contest-lease-root-')); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
	const root = path.join(base, 'workspace'); fs.mkdirSync(root); let released = false;
	const importer = new ImportController([new NowcoderAdapter({} as ConstructorParameters<typeof NowcoderAdapter>[0])], testHost({ folders: () => [root], directories: () => defaultDirectories, byContest: () => true, open: async () => assert.fail('must not open replaced root'), acquireLease: async () => { fs.renameSync(root, path.join(base, 'old')); fs.mkdirSync(root); return testLease(root, async () => { released = true; }); } }));
	const document = { ref: { site: 'nowcoder', nativeId: 'contest/5657/A', url: 'https://ac.nowcoder.com/acm/contest/5657/A' }, title: 'A+B', bodies: [{ locale: 'en', sections: [] }], samples: [], limits: [], interactive: false };
	await assert.rejects(importer.import(document), /changed/i);
	assert.strictEqual(released, true);
	assert.deepStrictEqual(fs.readdirSync(root), []);
});

test('different paths with the same filename do not make a selected import ambiguous', t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-contest-ambiguous-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const site = path.join(root, 'nowcoder'), contest = path.join(site, '训练赛_5657'); fs.mkdirSync(site); fs.mkdirSync(contest);
	const flat = path.join(site, '5657_A.cpp'), grouped = path.join(contest, '5657_a.cpp');
	fs.writeFileSync(flat, 'first'); fs.writeFileSync(grouped, 'second');
	const target = () => browserImportTarget('https://ac.nowcoder.com/acm/contest/5657/A', () => defaultDirectories, [new NowcoderAdapter({} as ConstructorParameters<typeof NowcoderAdapter>[0])], { root, byContest: true, contestTitle: '训练赛' });
	assert.deepStrictEqual(target(), { directory: 'nowcoder', subdirectory: '训练赛_5657', fileName: '5657_a.cpp' });
	assert.strictEqual(fs.readFileSync(flat, 'utf8'), 'first'); assert.strictEqual(fs.readFileSync(grouped, 'utf8'), 'second');
	fs.unlinkSync(flat); fs.linkSync(grouped, flat);
	assert.deepStrictEqual(target(), { directory: 'nowcoder', subdirectory: '训练赛_5657', fileName: '5657_a.cpp' }, 'path planning does not claim another matching source');
});

test('Get snapshots the mode and directories before awaiting its short write lock', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-settings-snapshot-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	let byContest = true, directories = { ...defaultDirectories };
	let ready!: (lease: SourceImportLease) => void;
	const importer = new ImportController([new NowcoderAdapter({} as ConstructorParameters<typeof NowcoderAdapter>[0])], testHost({ folders: () => [root], directories: () => directories, byContest: () => byContest, acquireLease: () => new Promise(resolve => { ready = resolve; }), open: async () => { } }));
	const document = { ref: { site: 'nowcoder', nativeId: 'contest/5657/A', url: 'https://ac.nowcoder.com/acm/contest/5657/A' }, contestTitle: '训练赛', title: 'A+B', bodies: [{ locale: 'en', sections: [] }], samples: [], limits: [], interactive: false };
	const pending = importer.import(document);
	byContest = false; directories = { ...defaultDirectories, nowcoder: 'changed' }; ready(testLease(root));
	assert.strictEqual(fileURLToPath((await pending)!.sourceUri), path.join(root, 'nowcoder', '训练赛_5657', '5657_a.cpp'));
	assert.strictEqual(fs.existsSync(path.join(root, 'changed')), false);
});

test('Get retains its reading group and side snapshot while waiting for its short write lock', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-presentation-snapshot-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	let ready!: (lease: SourceImportLease) => void;
	const opened: unknown[][] = [];
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'P1001.cpp' }] as unknown as OjAdapter[], testHost({ folders: () => [root], directories: () => defaultDirectories, acquireLease: () => new Promise(resolve => { ready = resolve; }), open: async (...args: unknown[]) => { opened.push(args); } }));
	const document = { ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [{ locale: 'en', sections: [] }], samples: [], limits: [], interactive: false };
	const presentation = { readingGroupId: 7, statementOnLeft: true };
	const pending = Reflect.apply(importer.import, importer, [document, undefined, undefined, undefined, presentation]);
	presentation.readingGroupId = 9; presentation.statementOnLeft = false; ready(testLease(root));
	await pending;
	assert.deepStrictEqual(opened[0][3], { readingGroupId: 7, statementOnLeft: true }, 'late settings and navigation changes cannot redirect the original import');
});

test('Get passes its exact request through presentation to the pending layout', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-get-request-layout-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const opened: unknown[][] = [];
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'p1001.cpp' }] as unknown as OjAdapter[], testHost({ folders: () => [root], directories: () => defaultDirectories, acquireLease: async () => testLease(root), open: async (...args: unknown[]) => { opened.push(args); } }));
	const document = { ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [], samples: [], limits: [], interactive: false };
	importer.beginBrowserGet('get-request');
	const presentation = { readingGroupId: 7, statementOnLeft: true, browserGetRequestId: 'get-request' };
	await importer.import(document, 'get-request', undefined, undefined, presentation);
	assert.deepStrictEqual(opened[0][3], { readingGroupId: 7, statementOnLeft: true, browserGetRequestId: 'get-request' });
	importer.endBrowserGet('get-request');
});

test('Get refuses a layout that belongs to another browser request before creating files', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-get-foreign-layout-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const importer = new ImportController([], testHost({ folders: () => [root], directories: () => defaultDirectories, acquireLease: async () => assert.fail('a foreign layout cannot acquire the write lease'), open: async () => assert.fail('a foreign layout cannot be published') }));
	importer.beginBrowserGet('actual-get');
	await assert.rejects(importer.import({}, 'actual-get', undefined, undefined, { browserGetRequestId: 'other-get' }), { name: 'AbortError' });
	assert.deepStrictEqual(fs.readdirSync(root), []); importer.endBrowserGet('actual-get');
});

test('Get rejects a captured workspace replaced while its website document is being read', async t => {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-picker-replaced-')); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
	const root = path.join(base, 'workspace'); fs.mkdirSync(root);
	const importer = new ImportController([new NowcoderAdapter({} as ConstructorParameters<typeof NowcoderAdapter>[0])], testHost({ folders: () => [root], directories: () => defaultDirectories, acquireLease: async () => assert.fail('root identity is checked before writing'), open: async () => assert.fail('a replaced root cannot be displayed') }));
	importer.beginBrowserGet('root-read'); fs.renameSync(root, path.join(base, 'old')); fs.mkdirSync(root);
	const document = { ref: { site: 'nowcoder', nativeId: 'contest/5657/A', url: 'https://ac.nowcoder.com/acm/contest/5657/A' }, title: 'A+B', bodies: [{ locale: 'en', sections: [] }], samples: [], limits: [], interactive: false };
	await assert.rejects(importer.import(document, 'root-read'), /changed/i);
	assert.deepStrictEqual(fs.readdirSync(root), []);
});

test('Get rejects multiple roots before selecting a folder or acquiring any write lock', async t => {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-single-folder-')); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
	const roots = [path.join(base, 'one'), path.join(base, 'two')]; roots.forEach(root => fs.mkdirSync(root));
	const importer = new ImportController([], testHost({ folders: () => roots, directories: () => defaultDirectories, acquireLease: async () => assert.fail('Get preflight cannot write'), open: async () => assert.fail() }));
	assert.throws(() => importer.beginBrowserGet('multi-root'), /single-folder-required/);
	assert.deepStrictEqual(roots.map(root => fs.readdirSync(root)), [[], []]);
});

test('changing the current folder after Get begins rejects the old result before any write', async t => {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-get-folder-change-')); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
	const one = path.join(base, 'one'), two = path.join(base, 'two'); fs.mkdirSync(one); fs.mkdirSync(two);
	let current = one;
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'p1001.cpp' }] as unknown as OjAdapter[], testHost({ folders: () => [current], directories: () => defaultDirectories, acquireLease: async () => assert.fail('a stale root cannot reach write acquisition'), open: async () => assert.fail() }));
	importer.beginBrowserGet('old-folder'); current = two;
	await assert.rejects(importer.import({ ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [], samples: [], limits: [], interactive: false }, 'old-folder'), /changed/i);
	assert.deepStrictEqual(fs.readdirSync(one), []); assert.deepStrictEqual(fs.readdirSync(two), []);
});

test('ending an old Get cannot retire the next explicit request', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-get-old-end-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'p1001.cpp' }] as unknown as OjAdapter[], testHost({ folders: () => [root], directories: () => defaultDirectories, open: async () => { } }));
	importer.beginBrowserGet('old'); importer.endBrowserGet('old'); importer.beginBrowserGet('new'); importer.endBrowserGet('old');
	const result = await importer.import({ ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [], samples: [], limits: [], interactive: false }, 'new');
	assert.strictEqual(fileURLToPath(result!.sourceUri), path.join(root, 'luogu', 'p1001.cpp')); importer.endBrowserGet('new');
});

test('Companion contest names require the same canonical problem identity', () => {
	const ref = { site: 'codeforces' as const, nativeId: '4/A', url: 'https://codeforces.com/contest/4/problem/A' };
	assert.strictEqual(companionContestTitle(JSON.stringify({ url: 'https://codeforces.com/problemset/problem/4/A', group: 'Codeforces - 训练赛' }), ref), '训练赛');
	assert.strictEqual(companionContestTitle(JSON.stringify({ url: 'https://codeforces.com/problemset/problem/5/A', group: 'Codeforces - Wrong contest' }), ref), undefined);
	assert.strictEqual(companionContestTitle(JSON.stringify({ url: ref.url, group: 'AtCoder - Foreign name' }), ref), undefined);
	assert.strictEqual(companionContestTitle('{', ref), undefined);
});
test('browser import opens the same solution without CPH and supports every valid custom directory', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-import-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const opened: string[] = [], host: ImportHost = testHost({ folders: () => [root], directories: () => ({ ...defaultDirectories, luogu: '_atcoder' }), open: async source => { opened.push(source); } });
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'P1001.cpp' }] as unknown as OjAdapter[], host);
	const document = { ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [{ locale: 'zh-CN', sections: [] }], samples: [], limits: [], interactive: false };
	const first = await importer.import(document); assert.ok(first);
	fs.writeFileSync(fileURLToPath(first.sourceUri), 'draft stays');
	assert.deepStrictEqual(await importer.import(document), first);
	assert.strictEqual(fs.readFileSync(fileURLToPath(first.sourceUri), 'utf8'), 'draft stays');
	assert.deepStrictEqual(opened, [first.sourceUri, first.sourceUri]); assert.deepStrictEqual(fs.readdirSync(root), ['_atcoder']);
});

test('cancellation delivered before extension activation cannot publish an old page', async () => {
	const importer = new ImportController([], testHost({ folders: () => assert.fail(), directories: () => assert.fail(), open: async () => assert.fail() }));
	importer.cancel('pending-activation');
	await assert.rejects(importer.import({}, 'pending-activation'), { name: 'AbortError' });
});

test('cancellation during layout preparation cannot publish an acquisition or report import success', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-layout-cancel-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	let entered!: () => void, finish!: () => void, acquired = 0;
	const opening = new Promise<void>(resolve => { entered = resolve; }), prepared = new Promise<void>(resolve => { finish = resolve; });
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'P1001.cpp' }] as unknown as OjAdapter[], testHost({ folders: () => [root], directories: () => defaultDirectories, open: async () => { entered(); await prepared; }, acquired: async () => { acquired++; } }));
	const document = { ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [{ locale: 'en', sections: [] }], samples: [], limits: [], interactive: false };
	importer.beginBrowserGet('cancel-layout');
	const pending = importer.import(document, 'cancel-layout'); await opening;
	importer.cancel('cancel-layout'); finish();
	await assert.rejects(pending, { name: 'AbortError' });
	assert.strictEqual(acquired, 0);
});

test('successful import publishes the original acquisition and full statement without failing the user import', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-acquisition-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const acquisition = { scope: undefined, trigger: 'get-problem' };
	const document = { ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [{ locale: 'zh-CN', sections: [{ format: 'markdown', content: 'Actual full statement' }] }], samples: [], limits: [], interactive: false };
	const published: unknown[][] = [];
	const host = testHost({ folders: () => [root], directories: () => defaultDirectories, open: async () => { }, acquired: async (...args: unknown[]) => { published.push(args); throw new Error('storage-unavailable'); } });
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'P1001.cpp' }] as unknown as OjAdapter[], host);
	importer.beginBrowserGet('request-one');
	const result = await Reflect.apply(importer.import, importer, [document, 'request-one', acquisition]);
	assert.ok(result?.sourceUri);
	assert.equal(published.length, 1);
	assert.deepStrictEqual(published[0].slice(0, 2), [document, result.sourceUri]);
	assert.equal(published[0][2], acquisition, 'explicit absence of scope must survive asynchronous import');
});


test('Get exposes one leased preparation and continuation operation', () => {
	assert.strictEqual(typeof (ImportController.prototype as unknown as { withPreparedSource: unknown }).withPreparedSource, 'function');
});
