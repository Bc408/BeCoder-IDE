/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { test, type TestContext } from 'node:test';
import { BrowserImports, type BrowserImportHost } from '../src/browserImport';
import { acquireWorkspaceLease } from '../src/workspaceLease';
import { ProblemStore } from '../src/problemStore';

function folders(t: TestContext): { base: string; one: string; two: string } {
	const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-browser-entry-')));
	t.after(() => fs.rmSync(base, { recursive: true, force: true }));
	const one = path.join(base, 'one'), two = path.join(base, 'two');
	fs.mkdirSync(one); fs.mkdirSync(two);
	return { base, one, two };
}

function host(root: string): BrowserImportHost {
	return { workspaceFolders: () => [root], selectFolder: async () => assert.fail('one root needs no picker'), requestWorkspace: async () => assert.fail('root is open'), assertAvailable: () => undefined };
}

test('independent owners reject a second request on the same real root before parsing and never replay it', async t => {
	const { one, two } = folders(t), first = new BrowserImports(host(one)), second = new BrowserImports(host(one)), independent = new BrowserImports(host(two));
	t.after(async () => { await first.dispose(); await second.dispose(); await independent.dispose(); });
	assert.strictEqual(await first.begin('first'), true);
	await assert.rejects(second.begin('rejected'), { code: 'busy' });
	assert.strictEqual(await independent.begin('independent'), true, 'unrelated roots remain available');
	await first.end('first');
	assert.throws(() => second.claim('rejected'), /no longer available/i, 'a rejected action never becomes an admitted import');
	assert.strictEqual(await second.begin('new-explicit-request'), true);
});

test('multi-root entry selects once and holds only its actual root before parsing', async t => {
	const { one, two } = folders(t);
	let picks = 0;
	const offered = host(one);
	offered.workspaceFolders = () => [one, two];
	offered.selectFolder = async values => { picks++; assert.deepStrictEqual(values, [one, two]); return two; };
	const imports = new BrowserImports(offered), separate = new BrowserImports(host(one));
	t.after(async () => { await imports.dispose(); await separate.dispose(); });
	await imports.begin('selected');
	assert.strictEqual(await separate.begin('unrelated'), true);
	const lease = imports.claim('selected');
	assert.strictEqual(lease.root, two);
	assert.strictEqual(picks, 1);
	await assert.rejects(acquireWorkspaceLease(two), { code: 'busy' });
	await lease.release();
});

test('missing root and dismissed picker do not create an import permit', async t => {
	const { one, two } = folders(t);
	let requested = 0;
	const offered = host(one); offered.workspaceFolders = () => []; offered.requestWorkspace = async () => { requested++; };
	const imports = new BrowserImports(offered);
	t.after(() => imports.dispose());
	assert.strictEqual(await imports.begin('empty'), false);
	assert.strictEqual(requested, 1);
	offered.workspaceFolders = () => [one, two]; offered.selectFolder = async () => undefined;
	assert.strictEqual(await imports.begin('dismissed'), false);
	assert.throws(() => imports.claim('empty'), /no longer available/i);
	await (await acquireWorkspaceLease(one))(); await (await acquireWorkspaceLease(two))();
});

test('entry remembers early cancellation and rejects simultaneous local requests during a picker', async t => {
	const { one, two } = folders(t);
	let finish!: (root: string) => void, picks = 0;
	const offered = host(one); offered.workspaceFolders = () => [one, two];
	offered.selectFolder = async () => { picks++; return new Promise(resolve => { finish = resolve; }); };
	const imports = new BrowserImports(offered);
	t.after(() => imports.dispose());
	imports.cancel('activation');
	await assert.rejects(imports.begin('activation'), { name: 'AbortError' });
	assert.strictEqual(picks, 0);
	const pending = imports.begin('picker');
	const rejected = assert.rejects(pending, { name: 'AbortError' });
	await assert.rejects(imports.begin('same-window'), { code: 'busy' });
	imports.cancel('picker'); finish(two); await rejected;
	assert.throws(() => imports.claim('picker'), /no longer available/i);
	await (await acquireWorkspaceLease(two))();
});

for (const ending of ['end', 'cancel', 'dispose'] as const) {
	test(`${ending} before claim closes a late kernel acquisition without clearing a newer owner`, async t => {
		const { one, two } = folders(t);
		let acquired!: () => void, finish!: () => void;
		const ready = new Promise<void>(resolve => { acquired = resolve; }), waiting = new Promise<void>(resolve => { finish = resolve; });
		t.after(() => { finish(); });
		const offered = host(one);
		let acquisitions = 0;
		const imports = new BrowserImports(offered, async root => { const release = await acquireWorkspaceLease(root); if (++acquisitions === 1) { acquired(); await waiting; } return release; });
		const pending = imports.begin('old'), rejected = assert.rejects(pending, { name: 'AbortError' });
		await ready;
		if (ending === 'cancel') { imports.cancel('old'); await imports.end('old'); } else if (ending === 'end') { await imports.end('old'); } else { await imports.dispose(); }
		offered.workspaceFolders = () => [two];
		const next = ending === 'dispose' ? new BrowserImports(host(two)) : imports; t.after(() => next.dispose());
		await next.begin('new');
		finish(); await rejected;
		await (await acquireWorkspaceLease(one))();
		await assert.rejects(acquireWorkspaceLease(two), { code: 'busy' });
		const lease = next.claim('new'); lease.assertCurrent(); await lease.release();
	});
}

for (const ending of ['end', 'cancel', 'dispose'] as const) {
	test(`${ending} after claim aborts the consumer and retains the pipe until its precise release`, async t => {
		const { one } = folders(t), imports = new BrowserImports(host(one));
		await imports.begin('claimed'); const lease = imports.claim('claimed');
		assert.throws(() => imports.claim('claimed'), /no longer available/i, 'one permit has one consumer');
		if (ending === 'cancel') { imports.cancel('claimed'); } else if (ending === 'end') { await imports.end('claimed'); } else { await imports.dispose(); }
		assert.strictEqual(lease.signal.aborted, true);
		assert.throws(() => lease.assertCurrent(), { name: 'AbortError' });
		await assert.rejects(acquireWorkspaceLease(one), { code: 'busy' });
		await lease.release(); await lease.release();
		await (await acquireWorkspaceLease(one))();
		await imports.dispose();
	});
}

test('old request cleanup cannot abort or release a later request', async t => {
	const { one } = folders(t), imports = new BrowserImports(host(one));
	t.after(() => imports.dispose());
	await imports.begin('old'); const old = imports.claim('old'); await old.release();
	await imports.begin('new'); const current = imports.claim('new');
	await imports.end('old'); await old.release();
	current.assertCurrent();
	assert.strictEqual(current.signal.aborted, false);
	assert.throws(() => imports.claim('wrong-id'), /no longer available/i);
	await assert.rejects(acquireWorkspaceLease(one), { code: 'busy' });
	await current.release();
});

test('root replacement during the picker is rejected before a lease is offered', async t => {
	const { base, one, two } = folders(t), offered = host(one);
	offered.workspaceFolders = () => [one, two];
	offered.selectFolder = async () => { fs.renameSync(one, path.join(base, 'former')); fs.mkdirSync(one); return one; };
	const imports = new BrowserImports(offered); t.after(() => imports.dispose());
	await assert.rejects(imports.begin('replaced'), /changed/i);
	assert.throws(() => imports.claim('replaced'), /no longer available/i);
	assert.deepStrictEqual(fs.readdirSync(one), []);
});

test('claimed root is revalidated against current trusted membership and filesystem identity', async t => {
	const { base, one } = folders(t), offered = host(one), imports = new BrowserImports(offered);
	await imports.begin('current'); const lease = imports.claim('current');
	offered.workspaceFolders = () => [];
	assert.throws(() => lease.assertCurrent(), /changed/i);
	offered.workspaceFolders = () => [one];
	lease.assertCurrent();
	fs.renameSync(one, path.join(base, 'old')); fs.mkdirSync(one);
	assert.throws(() => lease.assertCurrent(), /changed/i);
	await lease.release();
	await imports.dispose();
});

test('a borrowed browser permit cannot bypass a foreign or already released store root lease', async t => {
	const { one, two } = folders(t), imports = new BrowserImports(host(one));
	const problem = { name: 'A', group: 'extra', url: 'https://example.com/problem', timeLimit: 1000, memoryLimit: 256, interactive: false,
		tests: [], batch: { id: 'one', size: 1 }, input: { type: 'stdin' as const }, output: { type: 'stdout' as const }, testType: 'single' as const };
	await imports.begin('owned'); const lease = imports.claim('owned');
	await assert.rejects(new ProblemStore(two).importProblem(problem, async () => true, undefined, { source: path.join(two, 'existing.cpp') }, lease), { code: 'changed' });
	assert.deepStrictEqual(fs.readdirSync(two), [], 'foreign permits fail before creating metadata directories');
	await assert.rejects(acquireWorkspaceLease(one), { code: 'busy' });
	await lease.release();
	await assert.rejects(new ProblemStore(one).importProblem(problem, async () => true, undefined, { source: path.join(one, 'existing.cpp') }, lease), { name: 'AbortError' });
	assert.deepStrictEqual(fs.readdirSync(one), []);
	await imports.dispose();
});
