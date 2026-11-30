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
import type { OjAdapter } from '../src/adapters/adapter';
import type { BrowserImportLease } from 'becoder-oj-connect';

test('Get adopts its early browser lease without selecting or locking the root again', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-import-reserved-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const signal = new AbortController().signal;
	let released = 0, checked = 0;
	const host: ImportHost & { claimBrowserImport(request: string): Promise<BrowserImportLease> } = {
		folders: () => [root, 'other'], selectFolder: async () => assert.fail('the root was selected before reading'), directories: () => defaultDirectories,
		acquireLease: async () => assert.fail('the browser already holds the workspace lease'),
		claimBrowserImport: async request => { assert.strictEqual(request, 'early-get'); return { root, signal, assertCurrent: () => { checked++; }, release: async () => { released++; } }; },
		open: async (source, _problem, actualSignal) => { assert.strictEqual(fileURLToPath(source), path.join(root, 'luogu', 'p1001.cpp')); assert.strictEqual(actualSignal.aborted, false); }
	};
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'p1001.cpp' }] as unknown as OjAdapter[], host);
	const result = await importer.import({ ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [], samples: [], limits: [], interactive: false }, 'early-get');
	assert.ok(result); assert.ok(checked > 0); assert.strictEqual(released, 1);
});

test('a cancelled early browser lease cannot publish a source or be silently reacquired', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-import-retired-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const controller = new AbortController(); controller.abort(); let released = 0;
	const host: ImportHost & { claimBrowserImport(request: string): Promise<BrowserImportLease> } = {
		folders: () => [root], selectFolder: async () => assert.fail(), directories: () => defaultDirectories, acquireLease: async () => assert.fail('a cancelled reservation cannot be replaced'),
		claimBrowserImport: async () => ({ root, signal: controller.signal, assertCurrent: () => controller.signal.throwIfAborted(), release: async () => { released++; } }), open: async () => assert.fail()
	};
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'p1001.cpp' }] as unknown as OjAdapter[], host);
	await assert.rejects(importer.import({ ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [], samples: [], limits: [], interactive: false }, 'retired'), { name: 'AbortError' });
	assert.strictEqual(released, 1); assert.deepStrictEqual(fs.readdirSync(root), []);
});

test('cancellation while claiming the early lease releases its late permit without writing', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-import-late-permit-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	let deliver!: (lease: BrowserImportLease) => void, released = 0;
	const permit = new Promise<BrowserImportLease>(resolve => { deliver = resolve; });
	const host: ImportHost & { claimBrowserImport(request: string): Promise<BrowserImportLease> } = {
		folders: () => [root], selectFolder: async () => assert.fail(), directories: () => defaultDirectories,
		claimBrowserImport: async () => permit, open: async () => assert.fail('a retired Get cannot show a panel')
	};
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'p1001.cpp' }] as unknown as OjAdapter[], host);
	const pending = importer.import({ ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [], samples: [], limits: [], interactive: false }, 'late-permit');
	importer.cancel('late-permit');
	deliver({ root, signal: new AbortController().signal, assertCurrent: () => {}, release: async () => { released++; } });
	await assert.rejects(pending, { name: 'AbortError' });
	assert.strictEqual(released, 1); assert.deepStrictEqual(fs.readdirSync(root), []);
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
	const importer = new ImportController([new NowcoderAdapter({} as ConstructorParameters<typeof NowcoderAdapter>[0])], { folders: () => [root], directories: () => defaultDirectories, byContest: () => true, selectFolder: async () => undefined, open: async () => { } } as ImportHost);
	const first = await importer.import(document); assert.ok(first);
	assert.strictEqual(fileURLToPath(first.sourceUri), path.join(root, 'nowcoder', '训练赛_5657', '5657_a.cpp'));
	fs.writeFileSync(fileURLToPath(first.sourceUri), 'user solution');
	assert.deepStrictEqual(await importer.import({ ...document, contestTitle: '比赛改名' }), first);
	assert.strictEqual(fs.readFileSync(fileURLToPath(first.sourceUri), 'utf8'), 'user solution');
});

test('contest Get retains selected root identity while acquiring the shared lease', async t => {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-contest-lease-root-')); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
	const root = path.join(base, 'workspace'); fs.mkdirSync(root); let released = false;
	const importer = new ImportController([new NowcoderAdapter({} as ConstructorParameters<typeof NowcoderAdapter>[0])], { folders: () => [root], directories: () => defaultDirectories, byContest: () => true, selectFolder: async () => undefined, open: async () => assert.fail('must not open replaced root'), acquireLease: async () => { fs.renameSync(root, path.join(base, 'old')); fs.mkdirSync(root); return async () => { released = true; }; } });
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

test('Get snapshots the mode and directories before awaiting workspace selection', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-settings-snapshot-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	let byContest = true, directories = { ...defaultDirectories };
	let select!: (root: string) => void;
	const importer = new ImportController([new NowcoderAdapter({} as ConstructorParameters<typeof NowcoderAdapter>[0])], { folders: () => [root, 'other'], directories: () => directories, byContest: () => byContest, selectFolder: () => new Promise(resolve => { select = resolve; }), open: async () => { } });
	const document = { ref: { site: 'nowcoder', nativeId: 'contest/5657/A', url: 'https://ac.nowcoder.com/acm/contest/5657/A' }, contestTitle: '训练赛', title: 'A+B', bodies: [{ locale: 'en', sections: [] }], samples: [], limits: [], interactive: false };
	const pending = importer.import(document);
	byContest = false; directories = { ...defaultDirectories, nowcoder: 'changed' }; select(root);
	assert.strictEqual(fileURLToPath((await pending)!.sourceUri), path.join(root, 'nowcoder', '训练赛_5657', '5657_a.cpp'));
	assert.strictEqual(fs.existsSync(path.join(root, 'changed')), false);
});

test('Get retains its reading group and side snapshot while choosing a workspace', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-presentation-snapshot-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	let select!: (root: string) => void;
	const opened: unknown[][] = [];
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'P1001.cpp' }] as unknown as OjAdapter[], { folders: () => [root, 'other'], directories: () => defaultDirectories, selectFolder: () => new Promise(resolve => { select = resolve; }), open: async (...args: unknown[]) => { opened.push(args); } });
	const document = { ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [{ locale: 'en', sections: [] }], samples: [], limits: [], interactive: false };
	const presentation = { readingGroupId: 7, statementOnLeft: true };
	const pending = Reflect.apply(importer.import, importer, [document, undefined, undefined, undefined, presentation]);
	presentation.readingGroupId = 9; presentation.statementOnLeft = false; select(root);
	await pending;
	assert.deepStrictEqual(opened[0][3], { readingGroupId: 7, statementOnLeft: true }, 'late settings and navigation changes cannot redirect the original import');
});

test('Get rejects a selected workspace replaced while the folder picker is open', async t => {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-picker-replaced-')); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
	const root = path.join(base, 'workspace'); fs.mkdirSync(root);
	const importer = new ImportController([new NowcoderAdapter({} as ConstructorParameters<typeof NowcoderAdapter>[0])], { folders: () => [root, base], directories: () => defaultDirectories, selectFolder: async () => { fs.renameSync(root, path.join(base, 'old')); fs.mkdirSync(root); return root; }, open: async () => { } });
	const document = { ref: { site: 'nowcoder', nativeId: 'contest/5657/A', url: 'https://ac.nowcoder.com/acm/contest/5657/A' }, title: 'A+B', bodies: [{ locale: 'en', sections: [] }], samples: [], limits: [], interactive: false };
	await assert.rejects(importer.import(document), /changed/i);
	assert.deepStrictEqual(fs.readdirSync(root), []);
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
	const opened: string[] = [], host: ImportHost = { folders: () => [root], directories: () => ({ ...defaultDirectories, luogu: '_atcoder' }), selectFolder: async () => undefined, open: async source => { opened.push(source); } };
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'P1001.cpp' }] as unknown as OjAdapter[], host);
	const document = { ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [{ locale: 'zh-CN', sections: [] }], samples: [], limits: [], interactive: false };
	const first = await importer.import(document); assert.ok(first);
	fs.writeFileSync(fileURLToPath(first.sourceUri), 'draft stays');
	assert.deepStrictEqual(await importer.import(document), first);
	assert.strictEqual(fs.readFileSync(fileURLToPath(first.sourceUri), 'utf8'), 'draft stays');
	assert.deepStrictEqual(opened, [first.sourceUri, first.sourceUri]); assert.deepStrictEqual(fs.readdirSync(root), ['_atcoder']);
});

test('cancellation delivered before extension activation cannot publish an old page', async () => {
	const importer = new ImportController([], { folders: () => assert.fail(), directories: () => assert.fail(), selectFolder: async () => assert.fail(), open: async () => assert.fail() });
	importer.cancel('pending-activation');
	await assert.rejects(importer.import({}, 'pending-activation'), { name: 'AbortError' });
});

test('cancellation during layout preparation cannot publish an acquisition or report import success', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-layout-cancel-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	let entered!: () => void, finish!: () => void, acquired = 0;
	const opening = new Promise<void>(resolve => { entered = resolve; }), prepared = new Promise<void>(resolve => { finish = resolve; });
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'P1001.cpp' }] as unknown as OjAdapter[], { folders: () => [root], directories: () => defaultDirectories, selectFolder: async () => undefined, open: async () => { entered(); await prepared; }, acquired: async () => { acquired++; } });
	const document = { ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [{ locale: 'en', sections: [] }], samples: [], limits: [], interactive: false };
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
	const host = { folders: () => [root], directories: () => defaultDirectories, selectFolder: async () => undefined, open: async () => { }, acquired: async (...args: unknown[]) => { published.push(args); throw new Error('storage-unavailable'); } };
	const importer = new ImportController([{ site: 'luogu', fileName: () => 'P1001.cpp' }] as unknown as OjAdapter[], host);
	const result = await Reflect.apply(importer.import, importer, [document, 'request-one', acquisition]);
	assert.ok(result?.sourceUri);
	assert.equal(published.length, 1);
	assert.deepStrictEqual(published[0].slice(0, 2), [document, result.sourceUri]);
	assert.equal(published[0][2], acquisition, 'explicit absence of scope must survive asynchronous import');
});
