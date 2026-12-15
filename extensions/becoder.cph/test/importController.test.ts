/*---------------------------------------------------------------------------------------------
	*  Copyright (c) BeCoder contributors. All rights reserved.
	*  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
	*--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { test } from 'node:test';
import { ImportController, ImportHost } from '../src/importController';
import { ProblemStore, metadataName } from '../src/problemStore';
import { BrowserImports } from '../src/browserImport';
import type { SourceImportLease, SourcePreparationApi, SourceTarget } from 'becoder-source';
import { acquireWorkspaceLease } from '../src/workspaceLease';

const url = 'https://codeforces.com/problemset/problem/1/A';
const json = JSON.stringify({ name: 'A', group: 'CF', url, timeLimit: 1000, memoryLimit: 256,
	interactive: false, tests: [], batch: { id: 'one', size: 1 }, input: { type: 'stdin' }, output: { type: 'stdout' }, testType: 'single' });

const { createSourceServiceFixture } = require(path.resolve('extensions/becoder.setup/out-test/test/sourceServiceFixture.js')) as { createSourceServiceFixture(options?: { template?: string; insert?: () => Promise<boolean> }): SourcePreparationApi };
function asTarget(value: { directory: string; fileName: string; subdirectory?: string }): SourceTarget { return { directories: [value.directory, ...(value.subdirectory ? [value.subdirectory] : [])], stem: value.fileName.replace(/\.(?:cpp|c|cc|cxx)$/i, '') }; }
function testHost(value: Partial<ImportHost> & Pick<ImportHost, 'workspaceFolders'>): ImportHost {
	return { selectFolder: async () => undefined, requestWorkspace: async () => {}, confirmReplacement: async () => false, showProblem: async () => {}, sources: async () => createSourceServiceFixture(), resolveDestination: async (_folder, _problem, destination) => asTarget(destination), ...value };
}

for (const extension of ['c', 'cpp', 'cc', 'cxx']) {
	test(`browser existing .${extension} destination imports and confirms samples without initializing source`, async t => {
		const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-browser-existing-')));
		t.after(() => fs.rmSync(root, { recursive: true, force: true }));
		const folder = path.join(root, 'codeforces'); fs.mkdirSync(folder);
		const source = path.join(folder, '1_a.' + extension), contents = '// user code $CURSOR_PLACEHOLDER'; fs.writeFileSync(source, contents);
		let confirmations = 0, replace = false;
		const controller = new ImportController(testHost({ workspaceFolders: () => [root], selectFolder: async () => assert.fail(), requestWorkspace: async () => assert.fail(),
			confirmReplacement: async () => { confirmations++; return replace; }, showProblem: async () => { },
			sources: async () => {  return createSourceServiceFixture(); } }));
		const destination = { directory: 'codeforces', fileName: '1_a.cpp' };
		const first = await Reflect.apply(controller.import, controller, [json, url, destination]);
		assert.strictEqual(first.problem.srcPath, source); assert.strictEqual(Object.hasOwn(first, 'sourceCreated'), false); assert.strictEqual(confirmations, 0);
		assert.strictEqual(fs.readFileSync(source, 'utf8'), contents);
		const changed = JSON.stringify({ ...JSON.parse(json), tests: [{ input: '1', output: '2' }] });
		assert.strictEqual((await Reflect.apply(controller.import, controller, [changed, url, destination])).kind, 'kept');
		assert.strictEqual(confirmations, 1); assert.deepStrictEqual(new ProblemStore(folder).load(source)!.problem.tests, []);
		replace = true;
		assert.strictEqual((await Reflect.apply(controller.import, controller, [changed, url, destination])).kind, 'replaced');
		assert.strictEqual(confirmations, 2); assert.strictEqual(new ProblemStore(folder).load(source)!.problem.tests[0].input, '1\n');
		assert.strictEqual(fs.readFileSync(source, 'utf8'), contents);
		assert.deepStrictEqual(fs.readdirSync(folder).sort(), ['.cph', path.basename(source)].sort());
	});
}

test('a browser matched source removed before publication is not recreated from its template', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-browser-removed-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const folder = path.join(root, 'codeforces'); fs.mkdirSync(folder);
	const source = path.join(folder, '1_a.cpp'); fs.writeFileSync(source, 'user code');
	const shared = createSourceServiceFixture();
	const controller = new ImportController(testHost({ workspaceFolders: () => [root], selectFolder: async () => assert.fail(), requestWorkspace: async () => assert.fail(), confirmReplacement: async () => assert.fail(), showProblem: async () => assert.fail(),
		sources: async () => ({ ...shared, locateSource: shared.locateSource.bind(shared), prepareSource: async request => {
			return shared.prepareSource({ ...request, assertAssociation: async (sourceUri, phase) => {
				await request.assertAssociation(sourceUri, phase);
				if (phase === 'existing') { fs.unlinkSync(source); }
			} });
		} }) }));
	await assert.rejects(Reflect.apply(controller.import, controller, [json, url, { directory: 'codeforces', fileName: '1_a.cpp' }]), { code: 'ENOENT' });
	assert.strictEqual(fs.existsSync(source), false);
	assert.throws(() => new ProblemStore(folder).load(source), { code: 'ENOENT' });
});

test('browser presentation is frozen before awaiting preferences and delivered only to the matching import', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-presentation-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const presentation = { readingGroupId: 7, statementOnLeft: true };
	const shown: unknown[] = [];
	const controller = new ImportController(testHost({
		workspaceFolders: () => [root], selectFolder: async () => assert.fail(), requestWorkspace: async () => assert.fail(), confirmReplacement: async () => true,
		sources: async () => { presentation.readingGroupId = 9;
presentation.statementOnLeft = false; return createSourceServiceFixture(); },
		showProblem: async (...args: unknown[]) => { shown.push(args[2]); }
	}));
	await Reflect.apply(controller.import, controller, [json, url, undefined, undefined, presentation]);
	assert.deepStrictEqual(shown, [{ readingGroupId: 7, statementOnLeft: true }]);
	await controller.import(json, url);
	assert.deepStrictEqual(shown, [{ readingGroupId: 7, statementOnLeft: true }, undefined], 'ordinary imports cannot inherit another browser request');
});

test('invalid browser presentation is rejected before creating source or sample files', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-invalid-presentation-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const controller = new ImportController(testHost({ workspaceFolders: () => [root], selectFolder: async () => assert.fail(), requestWorkspace: async () => assert.fail(), confirmReplacement: async () => true, showProblem: async () => { } }));
	for (const presentation of [{ readingGroupId: -1, statementOnLeft: true }, { readingGroupId: 1, statementOnLeft: 'false' }, { readingGroupId: 1, statementOnLeft: false, extra: true }]) {
		await assert.rejects(Reflect.apply(controller.import, controller, [json, url, undefined, 'invalid', presentation]), /presentation/i);
		assert.deepStrictEqual(fs.readdirSync(root), []);
	}
});

test('contest destinations retain workspace template scope and reject escaping child paths', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-contest-target-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const controller = new ImportController(testHost({ workspaceFolders: () => [root], selectFolder: async () => assert.fail(), requestWorkspace: async () => assert.fail(), confirmReplacement: async () => true, showProblem: async () => { }, sources: async () => { return createSourceServiceFixture(); } }));
	const first = await controller.import(json, url, { directory: 'codeforces', fileName: '1_a.cpp', subdirectory: '训练赛_1' } as Parameters<ImportController['import']>[2]); assert.ok(first);
	assert.strictEqual(first.problem.srcPath, path.join(root, 'codeforces', '训练赛_1', '1_a.cpp'));
	fs.writeFileSync(first.problem.srcPath, 'user code');
	await controller.import(json, url, { directory: 'codeforces', fileName: '1_a.cpp', subdirectory: '训练赛_1' } as Parameters<ImportController['import']>[2]);
	assert.strictEqual(fs.readFileSync(first.problem.srcPath, 'utf8'), 'user code');
	await assert.rejects(controller.import(json, url, { directory: 'codeforces', fileName: '1_a.cpp', subdirectory: '../escape' } as Parameters<ImportController['import']>[2]), /destination/i);
});

test('browser destination snapshot cannot be changed while source preferences are read', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-contest-snapshot-'))); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const snapshot = { byContest: true, directories: { luogu: 'luogu', atcoder: 'atcoder', codeforces: 'codeforces', nowcoder: 'nowcoder', lanqiao: 'lanqiao' } };
	const target = { directory: 'codeforces', fileName: '1_a.cpp', settings: snapshot };
	const controller = new ImportController(testHost({ workspaceFolders: () => [root], selectFolder: async () => assert.fail(), requestWorkspace: async () => assert.fail(), confirmReplacement: async () => false, showProblem: async () => { }, sources: async () => { snapshot.byContest = false;
snapshot.directories.codeforces = 'changed'; return createSourceServiceFixture(); }, resolveDestination: async (_folder, _problem, destination) => {
		const captured = Reflect.get(destination, 'settings');
		assert.ok(captured);
		assert.strictEqual(captured.byContest, true);
		assert.strictEqual(captured.directories.codeforces, 'codeforces');
		return asTarget({ ...destination, subdirectory: 'cf1_d2' });
	} }));
	const first = await controller.import(json, url, target); assert.ok(first);
	assert.strictEqual(first.problem.srcPath, path.join(root, 'codeforces', 'cf1_d2', '1_a.cpp'));
});

test('contest destination is resolved after service activation and revalidated before writing', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-contest-resolve-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	let ready = false;
	const controller = new ImportController(testHost({ workspaceFolders: () => [root], selectFolder: async () => assert.fail(), requestWorkspace: async () => assert.fail(), confirmReplacement: async () => false, showProblem: async () => { }, sources: async () => { ready = true; return createSourceServiceFixture(); }, resolveDestination: async () => { assert.strictEqual(ready, true); return asTarget({ directory: 'codeforces', subdirectory: '../escape', fileName: '1_a.cpp' }); } }));
	await assert.rejects(controller.import(json, url, { directory: 'codeforces', fileName: '1_a.cpp' }), /source target/i);
	assert.deepStrictEqual(fs.readdirSync(root), []);
});

test('contest imports retain the selected workspace identity across preference reads', async t => {
	const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-contest-root-change-')));
	t.after(() => fs.rmSync(base, { recursive: true, force: true }));
	const root = path.join(base, 'workspace'); fs.mkdirSync(root);
	const controller = new ImportController(testHost({ workspaceFolders: () => [root], selectFolder: async () => assert.fail(), requestWorkspace: async () => assert.fail(), confirmReplacement: async () => false, showProblem: async () => { }, sources: async () => { fs.renameSync(root, path.join(base, 'old'));
fs.mkdirSync(root); return createSourceServiceFixture(); } }));
	await assert.rejects(controller.import(json, url, { directory: 'codeforces', fileName: '1_a.cpp' }), { code: 'changed' });
	assert.deepStrictEqual(fs.readdirSync(root), []);
});

test('CPH rejects a selected workspace replaced while the folder picker is open', async t => {
	const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-picker-replaced-'))); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
	const root = path.join(base, 'workspace'); fs.mkdirSync(root);
	const controller = new ImportController(testHost({ workspaceFolders: () => [root, base], selectFolder: async () => { fs.renameSync(root, path.join(base, 'old')); fs.mkdirSync(root); return root; }, requestWorkspace: async () => assert.fail(), confirmReplacement: async () => false, showProblem: async () => { } }));
	await assert.rejects(controller.import(json, url, { directory: 'codeforces', fileName: '1_a.cpp' }), { code: 'changed' });
	assert.deepStrictEqual(fs.readdirSync(root), []);
});

for (const linkedAncestor of [false, true]) {
	test(`browser explicit destination rejects an offered ${linkedAncestor ? 'ancestor junction' : 'workspace junction'} before writing`, { skip: process.platform !== 'win32' }, async t => {
		const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-browser-linked-root-')));
		t.after(() => fs.rmSync(base, { recursive: true, force: true }));
		const outside = path.join(base, 'outside'); fs.mkdirSync(outside);
		const actual = linkedAncestor ? path.join(outside, 'workspace') : outside;
		if (linkedAncestor) { fs.mkdirSync(actual); }
		const link = path.join(base, 'linked'); fs.symlinkSync(outside, link, 'junction');
		const root = linkedAncestor ? path.join(link, 'workspace') : link;
		assert.strictEqual(fs.lstatSync(root).isSymbolicLink(), !linkedAncestor);
		const controller = new ImportController(testHost({ workspaceFolders: () => [root], selectFolder: async () => assert.fail(), requestWorkspace: async () => assert.fail(), confirmReplacement: async () => false, showProblem: async () => { } }));
		await assert.rejects(controller.import(json, url, { directory: 'codeforces', fileName: '1_a.cpp' }), { code: 'changed' });
		assert.deepStrictEqual(fs.readdirSync(actual), [], 'the linked target receives no source, samples, or site directory');
	});
}

test('browser explicit destination rechecks its original workspace after a preference await redirects an ancestor', { skip: process.platform !== 'win32' }, async t => {
	const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-browser-root-redirect-')));
	t.after(() => fs.rmSync(base, { recursive: true, force: true }));
	const parent = path.join(base, 'parent'); fs.mkdirSync(parent);
	const root = path.join(parent, 'workspace'); fs.mkdirSync(root);
	const moved = path.join(base, 'moved');
	let entered!: () => void, resume!: () => void;
	const preparing = new Promise<void>(resolve => { entered = resolve; });
	const barrier = new Promise<void>(resolve => { resume = resolve; });
	const controller = new ImportController(testHost({ workspaceFolders: () => [root], selectFolder: async () => assert.fail(), requestWorkspace: async () => assert.fail(), confirmReplacement: async () => false, showProblem: async () => assert.fail(),
		sources: async () => { entered();
await barrier; return createSourceServiceFixture(); }
	}));
	const pending = controller.import(json, url, { directory: 'codeforces', fileName: '1_a.cpp' });
	const rejected = assert.rejects(pending, { code: 'changed' });
	await preparing;
	fs.renameSync(parent, moved); fs.symlinkSync(moved, parent, 'junction'); resume();
	await rejected;
	assert.deepStrictEqual(fs.readdirSync(path.join(moved, 'workspace')), [], 'redirecting the original ancestor cannot publish into the moved workspace');
	assert.strictEqual(controller.isBusy, false);
});



test('no workspace prompts without writing; picker cancellation does not import', async () => {
	let prompted = 0;
	const host: ImportHost = testHost({
		workspaceFolders: () => [], selectFolder: async () => undefined,
		requestWorkspace: async () => { prompted++; }, confirmReplacement: async () => false,
		showProblem: async () => assert.fail('must not show a problem')
	});
	assert.strictEqual(await new ImportController(host).import(json, url), undefined);
	assert.strictEqual(prompted, 1);
	host.workspaceFolders = () => ['one', 'two'];
	assert.strictEqual(await new ImportController(host).import(json, url), undefined);
});

test('multi-root import uses the selected folder, single root needs no picker', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-cph-controller-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const a = path.join(root, 'a');
	const b = path.join(root, 'b');
	fs.mkdirSync(a);
	fs.mkdirSync(b);
	let shown = 0;
	const host: ImportHost = testHost({
		workspaceFolders: () => [a, b], selectFolder: async () => b,
		requestWorkspace: async () => assert.fail(), confirmReplacement: async () => false,
		showProblem: async result => { assert.strictEqual(path.dirname(result.problem.srcPath), fs.realpathSync(b)); shown++; }
	});
	await new ImportController(host).import(json, url);
	assert.deepStrictEqual(fs.readdirSync(a), []);
	host.workspaceFolders = () => [b];
	host.selectFolder = async () => assert.fail('single root must not show a picker');
	await new ImportController(host).import(json, url);
	assert.strictEqual(shown, 2);
});

test('workspace change during selection rejects import', async () => {
	let folders = ['a', 'b'];
	const host: ImportHost = testHost({
		workspaceFolders: () => folders,
		selectFolder: async () => { folders = []; return 'b'; },
		requestWorkspace: async () => undefined, confirmReplacement: async () => false, showProblem: async () => assert.fail()
	});
	await assert.rejects(new ImportController(host).import(json, url), { code: 'changed' });
});

test('rejects concurrent requests and window disposal cancels pending import', async () => {
	let release!: (value: string) => void;
	const host: ImportHost = testHost({
		workspaceFolders: () => ['a', 'b'], selectFolder: () => new Promise(resolve => { release = resolve; }),
		requestWorkspace: async () => undefined, confirmReplacement: async () => false, showProblem: async () => assert.fail()
	});
	const controller = new ImportController(host);
	const pending = controller.import(json, url);
	await assert.rejects(controller.import(json, url), { code: 'busy' });
	controller.dispose();
	release('b');
	await assert.rejects(pending, { name: 'AbortError' });
});


test('cancelling a browser request during workspace selection prevents file publication', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-oj-abort-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	let release!: (value: string) => void;
	const host: ImportHost = testHost({ workspaceFolders: () => [root, 'other'], selectFolder: () => new Promise(resolve => { release = resolve; }),
		requestWorkspace: async () => assert.fail(), confirmReplacement: async () => assert.fail(), showProblem: async () => assert.fail() });
	const imports = new BrowserImports({ ...host, assertAvailable: () => undefined });
	t.after(() => imports.dispose());
	const controller = new ImportController({ ...host, claimBrowserImport: requestId => imports.claim(requestId) });
	const pending = imports.begin('browser-one');
	controller.cancel('unrelated'); controller.cancel('browser-one'); imports.cancel('browser-one'); release(root);
	await assert.rejects(pending, { name: 'AbortError' });
	await assert.rejects(controller.import(json, url, { directory: 'atcoder', fileName: 'abc086_a.cpp' }, 'browser-one'), { name: 'AbortError' });
	assert.deepStrictEqual(fs.readdirSync(root), []);
});

test('cancellation delivered before extension activation cannot start an import', async () => {
	const controller = new ImportController(testHost({ workspaceFolders: () => assert.fail('cancelled request must not query folders'), selectFolder: async () => assert.fail(),
		requestWorkspace: async () => assert.fail(), confirmReplacement: async () => assert.fail(), showProblem: async () => assert.fail() }));
	controller.cancel('pending-activation');
	await assert.rejects(controller.import(json, url, undefined, 'pending-activation'), { name: 'AbortError' });
	await assert.rejects(controller.import(json, url, undefined, 'pending-activation'), /no longer available/i, 'consuming an early cancellation cannot revive the old browser request');
});

test('browser cancellation reaches an already pending problem presentation without deleting the imported source', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-oj-presentation-abort-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	let entered!: () => void, release!: () => void, signal: AbortSignal | undefined, shown = 0;
	const opened = new Promise<void>(resolve => { entered = resolve; });
	const barrier = new Promise<void>(resolve => { release = resolve; });
	const host: ImportHost = testHost({ workspaceFolders: () => [root], selectFolder: async () => assert.fail(), requestWorkspace: async () => assert.fail(), confirmReplacement: async () => assert.fail(),
		showProblem: async (_result, current?: AbortSignal) => { signal = current; entered(); await barrier; assert.ok(current, 'presentation receives the active import signal'); current.throwIfAborted(); shown++; }
	});
	const imports = new BrowserImports({ ...host, assertAvailable: () => undefined });
	t.after(() => imports.dispose());
	const controller = new ImportController({ ...host, claimBrowserImport: requestId => imports.claim(requestId) });
	await imports.begin('browser-presentation');
	const pending = controller.import(json, url, { directory: 'codeforces', fileName: '1_a.cpp' }, 'browser-presentation');
	const cancelled = assert.rejects(pending, { name: 'AbortError' });
	await opened;
	controller.cancel('browser-presentation'); release();
	await cancelled;
	assert.strictEqual(signal?.aborted, true);
	assert.strictEqual(shown, 0);
	assert.strictEqual(controller.isBusy, false, 'cancelled presentation retires the active import');
	assert.ok(fs.existsSync(path.join(root, 'codeforces', '1_a.cpp')), 'a published source survives late cancellation');
});

test('a reserved extra CPH site borrows its root pipe and releases it after presentation', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-extra-site-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const host: ImportHost = testHost({ workspaceFolders: () => [root], selectFolder: async () => assert.fail(), requestWorkspace: async () => assert.fail(), confirmReplacement: async () => true,
		showProblem: async result => { assert.strictEqual(path.dirname(result.problem.srcPath), root); await assert.rejects(acquireWorkspaceLease(root), { code: 'busy' }); } });
	const imports = new BrowserImports({ ...host, assertAvailable: () => undefined });
	t.after(() => imports.dispose());
	const controller = new ImportController({ ...host, claimBrowserImport: requestId => imports.claim(requestId) });
	await imports.begin('extra-site');
	const extra = { ...JSON.parse(json), url: 'https://example.com/extra-site' };
	const result = await controller.import(JSON.stringify(extra), extra.url, undefined, 'extra-site');
	assert.ok(result);
	await (await acquireWorkspaceLease(root))();
	await assert.rejects(controller.import(JSON.stringify(extra), extra.url, undefined, 'extra-site'), /no longer available/i, 'a consumed browser request cannot fall back to an ordinary import');
});

test('reserved imports retain the selected root when other roots are present', async t => {
	const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-reserved-choice-')));
	t.after(() => fs.rmSync(base, { recursive: true, force: true }));
	const first = path.join(base, 'one'), selected = path.join(base, 'two'); fs.mkdirSync(first); fs.mkdirSync(selected);
	let picks = 0;
	const host: ImportHost = testHost({ workspaceFolders: () => [first, selected], selectFolder: async () => { picks++; return selected; }, requestWorkspace: async () => assert.fail(), confirmReplacement: async () => true, showProblem: async () => undefined });
	const imports = new BrowserImports({ ...host, assertAvailable: () => undefined }); t.after(() => imports.dispose());
	const controller = new ImportController({ ...host, claimBrowserImport: requestId => imports.claim(requestId) });
	await imports.begin('selected');
	const result = await controller.import(json, url, { directory: 'codeforces', fileName: '1_a.cpp' }, 'selected');
	assert.strictEqual(result?.problem.srcPath, path.join(selected, 'codeforces', '1_a.cpp'));
	assert.strictEqual(picks, 1);
	assert.deepStrictEqual(fs.readdirSync(first), []);
});

test('pending native insertion rejects Get and CPH without replay and retains the browser root lease', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-native-pending-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const entered = Promise.withResolvers<void>(), insertion = Promise.withResolvers<boolean>();
	let insertions = 0, shown = 0, oldLease: SourceImportLease | undefined;
	const shared = createSourceServiceFixture({ template: '$CLIPBOARD $0', insert: () => { insertions++; entered.resolve(); return insertion.promise; } });
	const host = testHost({ workspaceFolders: () => [root], sources: async () => shared,
		showProblem: async () => {
			shown++;
			await assert.rejects(acquireWorkspaceLease(root), { code: 'busy' });
			const releaseChild = await acquireWorkspaceLease(path.join(root, 'codeforces', 'cf1'));
			await releaseChild();
		} });
	const imports = new BrowserImports({ ...host, assertAvailable() {} });
	t.after(() => imports.dispose());
	const controller = new ImportController({ ...host, claimBrowserImport: id => { const lease = imports.claim(id); oldLease = lease; return lease; } });
	t.after(() => controller.dispose());
	await imports.begin('native-old');
	const pending = controller.import(json, url, { directory: 'codeforces', subdirectory: 'cf1', fileName: '1_a.cpp' }, 'native-old');
	const cancelled = assert.rejects(pending, { name: 'AbortError' });
	t.after(() => insertion.resolve(false));
	await entered.promise;
	await imports.end('native-old');
	await assert.rejects(controller.import(json, url), { code: 'busy' });
	await assert.rejects(imports.begin('too-early'), { code: 'busy' });
	const { ImportController: OjImportController } = require(path.resolve('extensions/becoder.oj-connect/out-test/src/importController.js'));
	const oj = new OjImportController([{ site: 'codeforces', fileName: () => '1_a.cpp' }], {
		folders: () => [root], directories: () => ({ codeforces: 'codeforces' }), byContest: () => false,
		sources: async () => shared, withoutSourceFollowing: async (run: () => Promise<unknown>) => run(),
		acquireLease: async (folder: string) => ({ root: folder, assertCurrent() {}, release: await acquireWorkspaceLease(folder) }),
		assertAssociation: async () => assert.fail('a rejected Get must not reach association inspection'),
		open: async () => assert.fail('a rejected Get must not be replayed')
	});
	await assert.rejects(oj.import({ ref: { site: 'codeforces', nativeId: '1/A', url: 'https://codeforces.com/contest/1/problem/A' }, title: 'A', bodies: [], samples: [], limits: [], interactive: false }), { code: 'busy' });
	assert.strictEqual(controller.isBusy, true);
	await assert.rejects(acquireWorkspaceLease(root), { code: 'busy' });
	insertion.resolve(true); await cancelled;
	assert.strictEqual(controller.isBusy, false);
	const source = path.join(root, 'codeforces', 'cf1', '1_a.cpp');
	assert.ok(fs.existsSync(source));
	assert.strictEqual(new ProblemStore(path.dirname(source)).load(source), undefined);
	assert.strictEqual(shown, 0);
	assert.strictEqual(insertions, 1);
	await imports.begin('native-new');
	await oldLease!.release(); // A late finally from the old reservation cannot clear the new one.
	await imports.end('native-old');
	await assert.rejects(acquireWorkspaceLease(root), { code: 'busy' });
	const next = await controller.import(json, url, { directory: 'codeforces', subdirectory: 'cf1', fileName: '1_a.cpp' }, 'native-new');
	assert.strictEqual(next?.problem.srcPath, source);
	assert.strictEqual(shown, 1);
	assert.strictEqual(insertions, 1, 'a retained file never receives the template again');
	await (await acquireWorkspaceLease(root))();
	oj.dispose();
});

test('ignores unrelated metadata and never selects one of two matching sources', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-中文 副本-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const folder = path.join(root, 'codeforces'), data = path.join(folder, '.cph');
	fs.mkdirSync(data, { recursive: true });
	const source = path.join(folder, '1_a.c'), sibling = path.join(folder, 'renamed.cpp');
	fs.writeFileSync(source, 'target'); fs.writeFileSync(sibling, 'sibling');
	const store = new ProblemStore(folder);
	await store.importProblem(JSON.parse(json), async () => true, undefined, { source: sibling });
	const old = path.join(root, '旧目录', '1_a.cpp');
	const copied = path.join(data, metadataName(old)), unrelated = path.join(data, 'bad.prob');
	const bytes = JSON.stringify({ ...JSON.parse(json), srcPath: old });
	fs.writeFileSync(copied, bytes); fs.writeFileSync(unrelated, '{');
	const oldPathReads: string[] = [], read = fs.readFileSync;
	t.mock.method(require('fs'), 'readFileSync', (file: string, encoding: BufferEncoding) => {
		if ([old, copied, unrelated, sibling, path.join(data, metadataName(sibling))].includes(file)) { oldPathReads.push(file); }
		return read(file, encoding);
	});
	const opened: string[] = [];
	const controller = new ImportController(testHost({ workspaceFolders: () => [root], confirmReplacement: async () => assert.fail(),
		showProblem: async result => { opened.push(result.problem.srcPath); } }));
	const destination = { directory: 'codeforces', fileName: '1_a.cpp' };
	assert.strictEqual((await controller.import(json, url, destination))?.problem.srcPath, source);
	assert.deepStrictEqual(oldPathReads, []);
	fs.writeFileSync(path.join(folder, '1_a.cpp'), 'another solution');
	opened.length = 0;
	await assert.rejects(controller.import(json, url, destination), /ambiguous/);
	assert.deepStrictEqual(opened, []);
	assert.deepStrictEqual(oldPathReads, []);
	assert.strictEqual(read(copied, 'utf8'), bytes);
	assert.strictEqual(read(unrelated, 'utf8'), '{');
});

test('rejects orphan conflicts and broken records before source creation', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-orphan-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const source = path.join(root, 'A.cpp'), store = new ProblemStore(root);
	fs.writeFileSync(source, 'old');
	await store.importProblem({ ...JSON.parse(json), url: 'https://codeforces.com/contest/1/problem/B' }, async () => true, undefined, { source });
	const { metadataPath } = store.load(source)!;
	fs.unlinkSync(source);
	const controller = new ImportController(testHost({ workspaceFolders: () => [root], confirmReplacement: async () => assert.fail(), showProblem: async () => assert.fail() }));
	for (const [bytes, code] of [[fs.readFileSync(metadataPath, 'utf8'), 'association-conflict'], ['{', 'invalid-record']]) {
		fs.writeFileSync(metadataPath, bytes);
		await assert.rejects(controller.import(json, url), { code });
		assert.strictEqual(fs.existsSync(source), false);
		assert.strictEqual(fs.readFileSync(metadataPath, 'utf8'), bytes);
	}
});
