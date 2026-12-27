/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'fs/promises';
import nativeFs from 'node:fs/promises';
import * as path from 'path';
import { tmpdir } from 'os';
import { fileURLToPath, pathToFileURL } from 'url';
import { ContextTools } from '../src/contextTools';
import { BeaconContextClient } from '../src/context';
import { FileTools } from '../src/fileTools';
import { createGenerator } from '../src/provider';
import { defaultCapabilities } from '../src/models';
import { contextToolNames, contextInputValid, type BeaconContextToolName } from '../src/contextToolContract';

const state = { slot: 'fixture', root: 'C:/practice', mode: 'spot', workspaceState: 'ready', usable: true, epoch: 1, busy: false, runtimeBusy: false, collectionPending: false, activeId: 'chat', recent: [] };
const signal = new AbortController().signal;

test('page metadata excludes protected targets through another junction in every mode', async () => {
	const directory = await fs.mkdtemp(path.join(tmpdir(), 'beacon-page-metadata-'));
	try {
		const privateRoot = path.join(directory, 'private-becoder'), alias = path.join(directory, 'notes-link');
		await fs.mkdir(privateRoot); await fs.symlink(privateRoot, alias, 'junction');
		await fs.writeFile(path.join(privateRoot, 'problem-statements.json'), '{}');
		const ordinary = path.join(directory, 'paper.pdf'); await fs.writeFile(ordinary, 'loaded page');
		const access = new FileTools('computer', [], undefined, { protectedRoots: [privateRoot] });
		for (const mode of ['blackout', 'spot', 'flood', 'no-root']) {
			const client = new BeaconContextClient(async (operation, raw) => {
				if (operation === 'context') { return { ...state, mode: mode === 'no-root' ? 'blackout' : mode, workspaceState: mode === 'no-root' ? 'none' : mode === 'blackout' ? 'blackout' : 'ready', ...(mode === 'no-root' ? { root: undefined, usable: false } : {}) }; }
				if (operation === 'pages') { return [
					...(['text', 'pdf', 'notebook'] as const).map(kind => ({ id: `private-${kind}`, kind, title: 'problem-statements.json', uri: pathToFileURL(path.join(alias, 'problem-statements.json')).href, version: '1' })),
					{ id: 'ordinary-pdf', kind: 'pdf', title: 'paper.pdf', uri: pathToFileURL(ordinary).href, version: '1', pageCount: 1 },
					{ id: 'untitled', kind: 'notebook', title: 'Untitled-1', uri: 'untitled:Untitled-1', version: '1' },
					{ id: 'browser', kind: 'browser', title: 'Public page', uri: 'https://example.com', version: '1' }
				]; }
				if (operation === 'checkPageAccess') { await access.authorize((raw as { source: string }).source, signal); return; }
				throw new Error('Metadata must not read page contents.');
			});
			await client.refresh(); const tools = new ContextTools(client, client.captureScope(), [privateRoot]);
			const overview = JSON.parse(await tools.describe(signal));
			assert.deepStrictEqual(overview.pages.map((page: { id: string }) => page.id), ['ordinary-pdf', 'untitled', 'browser']);
			assert.doesNotMatch(JSON.stringify(overview.pages), /problem-statements|notes-link/);
		}
	} finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('page metadata propagates cancellation during the native access check', async () => {
	const controller = new AbortController();
	const client = new BeaconContextClient(async operation => {
		if (operation === 'context') { return state; }
		if (operation === 'pages') { return [{ id: 'page', kind: 'text', title: 'paper', uri: 'file:///C:/outside/paper.txt', version: '1' }]; }
		if (operation === 'checkPageAccess') { controller.abort(); throw controller.signal.reason; }
		throw new Error(operation);
	});
	await client.refresh(); const tools = new ContextTools(client, client.captureScope());
	await assert.rejects(tools.describe(controller.signal), { name: 'AbortError' });
});

test('a metadata-only filesystem rejection still propagates cancellation', async t => {
	const directory = await fs.mkdtemp(path.join(tmpdir(), 'beacon-cancel-page-metadata-'));
	try {
		const privateRoot = path.join(directory, 'private-assets'), alias = path.join(directory, 'notes-link');
		await fs.mkdir(privateRoot); await fs.symlink(privateRoot, alias, 'junction');
		await fs.writeFile(path.join(privateRoot, 'old-material.json'), '{}');
		const file = path.join(alias, 'old-material.json'), controller = new AbortController(), reason = new Error('cancel during metadata identity resolution');
		const realpath = nativeFs.realpath;
		t.mock.method(nativeFs, 'realpath', async (...args: Parameters<typeof fs.realpath>) => {
			const result = await realpath(...args); if (String(args[0]) === file) { controller.abort(reason); } return result;
		});
		const client = new BeaconContextClient(async operation => {
			if (operation === 'context') { return state; }
			if (operation === 'pages') { return [{ id: 'private', kind: 'text', title: 'old-material.json', uri: pathToFileURL(file).href, version: '1' }]; }
			throw new Error('Private metadata must be rejected before its content is read.');
		});
		await client.refresh(); const tools = new ContextTools(client, client.captureScope(), [privateRoot]);
		await assert.rejects(tools.execute('readPage', { id: 'private' }, controller.signal), error => error === reason);
	} finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('page metadata excludes extra private roots whose junction targets have ordinary names', async () => {
	const directory = await fs.mkdtemp(path.join(tmpdir(), 'beacon-extra-page-root-'));
	try {
		const privateRoot = path.join(directory, 'private-assets'), storage = path.join(directory, 'extension-storage'), alias = path.join(directory, 'notes-link');
		await fs.mkdir(privateRoot); await fs.symlink(privateRoot, storage, 'junction'); await fs.symlink(privateRoot, alias, 'junction');
		await fs.writeFile(path.join(privateRoot, 'old-material.json'), '{}');
		const client = new BeaconContextClient(async operation => {
			if (operation === 'context') { return state; }
			if (operation === 'pages') { return [{ id: 'private', kind: 'text', title: 'old-material.json', uri: pathToFileURL(path.join(alias, 'old-material.json')).href, version: '1' }]; }
			if (operation === 'checkPageAccess') { return; }
			throw new Error(operation);
		});
		await client.refresh(); const tools = new ContextTools(client, client.captureScope(), [storage]);
		assert.deepStrictEqual(JSON.parse(await tools.describe(signal)).pages, []);
	} finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('page metadata retains initial private targets and follows current targets after retargeting', async () => {
	const directory = await fs.mkdtemp(path.join(tmpdir(), 'beacon-retarget-page-root-'));
	try {
		const first = path.join(directory, 'first'), second = path.join(directory, 'second'), storage = path.join(directory, 'extension-storage');
		await fs.mkdir(first); await fs.mkdir(second); await fs.symlink(first, storage, 'junction');
		const ordinary = path.join(directory, 'paper.txt'); await fs.writeFile(ordinary, 'loaded');
		for (const root of [first, second]) { await fs.writeFile(path.join(root, 'old-material.json'), '{}'); }
		let opened = [ordinary];
		const client = new BeaconContextClient(async operation => {
			if (operation === 'context') { return state; }
			if (operation === 'pages') { return opened.map(file => ({ id: file, kind: 'text', title: path.basename(file), uri: pathToFileURL(file).href, version: '1' })); }
			if (operation === 'checkPageAccess') { return; }
			throw new Error(operation);
		});
		await client.refresh(); const tools = new ContextTools(client, client.captureScope(), [storage]);
		assert.equal(JSON.parse(await tools.describe(signal)).pages.length, 1);
		await fs.unlink(storage); await fs.symlink(second, storage, 'junction');
		opened = [path.join(first, 'old-material.json'), path.join(second, 'old-material.json')];
		assert.deepStrictEqual(JSON.parse(await tools.describe(signal)).pages, []);
		assert.deepStrictEqual(JSON.parse(await tools.compactionView().describe(signal)).pages, []);
	} finally { await fs.rm(directory, { recursive: true, force: true }); }
});

for (const observer of ['response', 'compaction'] as const) {
	test(`page metadata retains every private target observed by the ${observer} after repeated retargeting`, async () => {
		const directory = await fs.mkdtemp(path.join(tmpdir(), 'beacon-repeat-page-root-'));
		try {
			const first = path.join(directory, 'first'), middle = path.join(directory, 'middle'), last = path.join(directory, 'last'), storage = path.join(directory, 'profile-storage');
			for (const root of [first, middle, last]) { await fs.mkdir(root); await fs.writeFile(path.join(root, 'history.json'), 'PRIVATE_CHAT_MARKER'); }
			const ordinary = path.join(directory, 'paper.txt'); await fs.writeFile(ordinary, 'ordinary');
			await fs.symlink(first, storage, 'junction');
			let opened = [ordinary];
			const client = new BeaconContextClient(async operation => {
				if (operation === 'context') { return state; }
				if (operation === 'pages') { return opened.map(file => ({ id: file, kind: 'text', title: path.basename(file), uri: pathToFileURL(file).href, version: '1' })); }
				if (operation === 'checkPageAccess') { return; }
				if (operation === 'page') { return { contents: 'PRIVATE_CHAT_MARKER' }; }
				throw new Error(operation);
			});
			await client.refresh(); const tools = new ContextTools(client, client.captureScope(), [storage]), compaction = tools.compactionView();
			assert.deepStrictEqual(JSON.parse(await tools.describe(signal)).pages.map((page: { id: string }) => page.id), [ordinary]);
			await fs.unlink(storage); await fs.symlink(middle, storage, 'junction');
			opened = [path.join(middle, 'history.json')];
			assert.deepStrictEqual(JSON.parse(await (observer === 'response' ? tools : compaction).describe(signal)).pages, []);
			await fs.unlink(storage); await fs.symlink(last, storage, 'junction');
			opened = [first, middle, last].map(root => path.join(root, 'history.json')).concat(ordinary);
			for (const view of [tools, compaction, tools.compactionView()]) {
				assert.deepStrictEqual(JSON.parse(await view.describe(signal)).pages.map((page: { id: string }) => page.id), [ordinary]);
			}
			const result = await tools.execute('readPage', { id: path.join(middle, 'history.json') }, signal);
			assert.ok(result.error); assert.equal(result.contents, undefined);
			const next = new ContextTools(client, client.captureScope(), [storage]);
			assert.deepStrictEqual(JSON.parse(await next.describe(signal)).pages.map((page: { id: string }) => page.id), [path.join(first, 'history.json'), path.join(middle, 'history.json'), ordinary]);
		} finally { await fs.rm(directory, { recursive: true, force: true }); }
	});
}

test('metadata root checks resolve missing private suffixes while preserving adjacent dirty documents', async () => {
	const directory = await fs.mkdtemp(path.join(tmpdir(), 'beacon-missing-page-root-'));
	try {
		const profile = path.join(directory, 'profile'), storage = path.join(directory, 'profile-link'), alias = path.join(directory, 'notes-link');
		await fs.mkdir(profile); await fs.symlink(profile, storage, 'junction'); await fs.symlink(profile, alias, 'junction');
		const privateRoot = path.join(storage, 'missing', 'private-assets');
		const client = new BeaconContextClient(async operation => {
			if (operation === 'context') { return { ...state, mode: 'blackout', workspaceState: 'blackout' }; }
			if (operation === 'pages') { return [
				{ id: 'private', kind: 'notebook', title: 'old.bcnb', uri: pathToFileURL(path.join(alias, 'missing', 'private-assets', 'old.bcnb')).href, version: '1', dirty: true },
				{ id: 'ordinary', kind: 'notebook', title: 'dirty.bcnb', uri: pathToFileURL(path.join(alias, 'missing', 'private-assets-notes', 'dirty.bcnb')).href, version: '1', dirty: true }
			]; }
			if (operation === 'checkPageAccess') { return; }
			throw new Error(operation);
		});
		await client.refresh(); const tools = new ContextTools(client, client.captureScope(), [privateRoot]);
		assert.deepStrictEqual(JSON.parse(await tools.describe(signal)).pages.map((page: { id: string }) => page.id), ['ordinary']);
	} finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('page metadata propagates a scope replacement during the native access check', async () => {
	let current = { ...state };
	const client = new BeaconContextClient(async operation => {
		if (operation === 'context') { return current; }
		if (operation === 'pages') { return [{ id: 'page', kind: 'text', title: 'paper', uri: 'file:///C:/outside/paper.txt', version: '1' }]; }
		if (operation === 'checkPageAccess') { current = { ...current, epoch: current.epoch + 1 }; return; }
		throw new Error(operation);
	});
	await client.refresh(); const tools = new ContextTools(client, client.captureScope());
	await assert.rejects(tools.describe(signal), /beacon-context-changed/);
});

test('page metadata retains loaded dirty documents without requiring a surviving backing file', async () => {
	const page = { id: 'dirty', kind: 'notebook', title: 'dirty.bcnb', uri: 'file:///C:/outside/removed/dirty.bcnb', version: '1', dirty: true };
	const client = new BeaconContextClient(async operation => {
		if (operation === 'context') { return { ...state, mode: 'blackout', workspaceState: 'blackout' }; }
		if (operation === 'pages') { return [page]; }
		if (operation === 'checkPageAccess') { return; }
		throw new Error('Metadata must not read backing files.');
	});
	await client.refresh(); const tools = new ContextTools(client, client.captureScope(), [], { authorizeLocal: async () => { throw new Error('Ordinary file permission does not govern loaded pages.'); } });
	const overview = JSON.parse(await tools.describe(signal));
	assert.deepStrictEqual(overview.pages, [page]);
});

test('page access is checked again after delivery when its junction becomes protected', async () => {
	const directory = await fs.mkdtemp(path.join(await fs.realpath(tmpdir()), 'beacon-page-access-'));
	try {
		const ordinary = path.join(directory, 'ordinary'), privateRoot = path.join(directory, 'private-becoder'), alias = path.join(directory, 'notes-link');
		await fs.mkdir(ordinary); await fs.mkdir(privateRoot); await fs.symlink(ordinary, alias, 'junction');
		for (const root of [ordinary, privateRoot]) { await fs.writeFile(path.join(root, 'paper.txt'), 'loaded content'); }
		const access = new FileTools('computer', [], undefined, { protectedRoots: [privateRoot] });
		const page = { id: 'page', kind: 'text', title: 'paper', uri: pathToFileURL(path.join(alias, 'paper.txt')).href, version: '1' };
		const client = new BeaconContextClient(async (operation, raw) => {
			if (operation === 'context') { return state; }
			if (operation === 'pages') { return [page]; }
			if (operation === 'checkPageAccess') { await access.authorize((raw as { source: string }).source, signal); return; }
			if (operation === 'page') { await fs.unlink(alias); await fs.symlink(privateRoot, alias, 'junction'); return { ...page, contents: 'must-not-deliver', totalCharacters: 16 }; }
			throw new Error(operation);
		});
		await client.refresh(); const tools = new ContextTools(client, client.captureScope(), [privateRoot]);
		const result = await tools.execute('readPage', { id: 'page' }, signal);
		assert.ok(result.error); assert.equal(result.contents, undefined);
		assert.equal(await fs.realpath(fileURLToPath(page.uri)), path.join(privateRoot, 'paper.txt'));
	} finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('fetchProblem reads only the requested cached language in every mode without network or timestamps', async () => {
	for (const mode of ['blackout', 'spot', 'flood'] as const) {
		const current = { ...state, mode, workspaceState: mode === 'blackout' ? 'blackout' : 'ready' };
		const client = new BeaconContextClient(async () => current); await client.refresh();
		let reads = 0;
		const ref = { site: 'luogu' as const, nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' };
		const tools = new ContextTools(client, client.captureScope(), [], {
			resolveProblemId: async () => ref,
			readCachedProblem: async () => ({ ref, version: { language: 'zh-CN', origin: 'translation', title: 'Cached', sections: [{ format: 'markdown', content: 'Only this problem' }] }, samples: [], limits: [], interactive: false }),
			readProblem: async () => { reads++; throw new Error('unexpected-network'); }
		} as ConstructorParameters<typeof ContextTools>[3]);
		const result = await tools.execute('fetchProblem', { oj: 'luogu', problemId: 'P1001', language: 'zh-CN' }, signal);
		assert.equal(result.language, 'zh-CN'); assert.equal(result.origin, 'translation'); assert.equal(reads, 0);
		assert.doesNotMatch(JSON.stringify(result), /retrievedAt|viewedAt|entries|filePath/);
	}
});
test('fetchProblem checks the requested language on network fallback and exposes only available languages on failure', async () => {
	const client = new BeaconContextClient(async () => ({ ...state, root: undefined, mode: 'blackout', usable: false, workspaceState: 'none' })); await client.refresh();
	let network = 0;
	const ref = { site: 'luogu' as const, nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' };
	const tools = new ContextTools(client, client.captureScope(), [], { resolveProblemId: async () => ref, readCachedProblem: async () => undefined,
		readProblem: async () => { network++; return { ref, title: 'English', bodies: [{ locale: 'en', sections: [{ format: 'markdown', content: 'Official content' }] }], samples: [], limits: [], interactive: false }; } });
	const result = await tools.execute('fetchProblem', { oj: 'luogu', problemId: 'P1001', language: 'zh-CN' }, signal);
	assert.equal((result.error as { code: string }).code, 'statement_language_unavailable'); assert.deepEqual(result.availableLanguages, ['en']);
	assert.equal(network, 1); assert.doesNotMatch(JSON.stringify(result), /Official content/);
	const english = await tools.execute('fetchProblem', { oj: 'luogu', problemId: 'P1001', language: 'en' }, signal);
	assert.equal(english.origin, 'site'); assert.equal(network, 2);
	assert.equal(contextInputValid('fetchProblem', { oj: 'luogu', problemId: 'P1001' }), false);
	assert.equal(contextInputValid('fetchProblem', { oj: 'luogu', problemId: 'P1001', language: 'ja' }), false);
});
interface FixtureOutput { files: { code: string }[]; records: { program: { code?: string }; problem?: unknown }[]; record: { program: { code: string } }; error?: unknown }
const execute = (tools: ContextTools, name: string, input: object = {}) => tools.execute(name as BeaconContextToolName, input as Record<string, unknown>, signal) as unknown as Promise<FixtureOutput>;

test('semantic current code reads complete fresh visible files without any save operation', async () => {
	let code = 'x'.repeat(200000); const calls: string[] = [];
	const client = new BeaconContextClient(async operation => { if (operation === 'context') { return state; } calls.push(operation); if (operation === 'visibleCurrentCode') { return [{ fileName: 'A.cpp', filePath: 'C:/practice/A.cpp', isDirty: true, code }]; } throw new Error(operation); });
	await client.refresh(); const tools = new ContextTools(client, client.captureScope());
	assert.strictEqual((await execute(tools, 'readCurrentCode')).files[0].code.length, 200000);
	code = 'changed'; assert.strictEqual((await execute(tools, 'readCurrentCode')).files[0].code, 'changed');
	assert.deepStrictEqual(calls, ['visibleCurrentCode', 'visibleCurrentCode']);
});

test('record tools list on demand, read whole ID records, and pin only this answer without copying into private storage', async () => {
	let lists = 0, reads = 0;
	const record = { id: 'run', source: 'runner', operation: 'run', program: { filePath: 'C:/practice/A.cpp', code: 'original' }, compile: { status: 'succeeded', compiler: 'C:/private/g++.exe', args: ['-std=c++20', '-O2', '-include', 'private-header.h'], durationMs: 128.5 }, runs: [{ input: { mode: 'text', text: '' }, status: 'completed', durationMs: 1.7, output: { merged: '' } }], startedAt: '2026-11-26T01:10:00.123Z', endedAt: '2026-11-26T01:10:01.456Z', status: 'completed' };
	const client = new BeaconContextClient(async operation => { if (operation === 'context') { return state; } if (operation === 'pages') { return []; } if (operation === 'listRecords') { lists++; return [record]; } if (operation === 'readRecord') { reads++; return structuredClone(record); } throw new Error(operation); });
	await client.refresh(); const tools = new ContextTools(client, client.captureScope());
	await tools.describe(signal); assert.strictEqual(lists, 0);
	const listing = await execute(tools, 'readRunRecord'); assert.strictEqual(listing.records[0].program.code, undefined); assert.strictEqual(listing.records[0].problem, undefined);
	assert.doesNotMatch(JSON.stringify(listing), /compiler|args|durationMs|endedAt|private-header/);
	const first = await execute(tools, 'readRunRecord', { id: 'run' }); record.program.code = 'changed';
	assert.doesNotMatch(JSON.stringify(first), /compiler|args|endedAt|private-header|128\.5/);
	assert.equal(Reflect.get(first.record, 'startedAt'), '2026-11-26T01:10:00Z');
	assert.deepEqual(Reflect.get(first.record, 'compile'), { status: 'succeeded', standard: 'c++20', optimization: 'O2' });
	assert.equal(Reflect.get(first.record, 'runs')[0].durationMs, 2);
	assert.strictEqual((await execute(tools, 'readRunRecord', { id: 'run' })).record.program.code, first.record.program.code);
	assert.strictEqual(reads, 1);
	const compact = tools.compactionView()!;
	assert.ok((await execute(compact as ContextTools, 'readRunRecord')).error);
	assert.ok((await execute(compact as ContextTools, 'readRunRecord', { id: 'other' })).error);
	assert.strictEqual((await execute(compact as ContextTools, 'readRunRecord', { id: 'run' })).record.program.code, 'original');
});

test('invalid selectors fail before reads and Blackout cannot consume queue records', async () => {
	let reads = 0;
	const client = new BeaconContextClient(async operation => { if (operation === 'context') { return { ...state, mode: 'blackout', workspaceState: 'blackout' }; } reads++; throw new Error(operation); });
	await client.refresh(); const tools = new ContextTools(client, client.captureScope());
	assert.ok((await execute(tools, 'readRunRecord', { id: 'r' })).error);
	assert.ok((await execute(tools, 'readCurrentCode', { pageId: 'r' })).error);
	assert.strictEqual(reads, 0);
});

test('provider registers independent semantic tools and no legacy writer or operation union', async () => {
	const client = new BeaconContextClient(async operation => operation === 'context' ? state : []); await client.refresh();
	const tools = new ContextTools(client, client.captureScope(), [], { readBeCoderInfo: async topic => ({ version: '2.1.1', topic, content: 'Product fixture' }) }); let names: string[] = [];
	const generator = createGenerator(async () => ({ provider: 'deepseek', baseURL: 'https://fixture.invalid', apiKey: 'synthetic', model: 'fixture', parameters: {}, capabilities: { ...defaultCapabilities, source: 'service' } }), async (_url, options) => {
		const body = JSON.parse(String(options?.body)); names = (body.tools ?? []).map((tool: { function: { name: string } }) => tool.function.name).sort();
		return new Response('data: ' + JSON.stringify({ id: 'one', choices: [{ index: 0, delta: { content: 'answer' }, finish_reason: null }] }) + '\n\ndata: ' + JSON.stringify({ id: 'one', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
	}, 'workspace', [{ name: 'practice', path: 'C:/practice' }], true, undefined, {}, tools);
	for await (const result of generator([{ role: 'user', content: 'Explain.' }], signal, async input => ({ ok: false, path: input.path, error: 'unused' }))) { void result; }
	assert.deepStrictEqual(names, ['browseWeb', 'fetchProblem', 'inspectFile', 'readBeCoderInfo', 'readCurrentCode', 'readPage', 'readProblemRecord', 'readRunRecord', 'readVerdictRecord'].sort());
});

test('each semantic schema accepts its own request and rejects nulls, selectors and unknown fields', () => {
	for (const name of contextToolNames) {
		const input = name === 'fetchProblem' ? { oj: 'luogu', problemId: 'P1001', language: 'en' } : name === 'readPage' ? { id: 'page' } : {};
		assert.equal(contextInputValid(name, input), true);
		assert.equal(contextInputValid(name, { ...input, producer: 'runner' }), false);
		assert.equal(contextInputValid(name, null), false);
	}
	for (const value of [null, '', '   ', 1]) { assert.equal(contextInputValid('readRunRecord', { id: value }), false); }
	assert.equal(contextInputValid('fetchProblem', { oj: 'other', problemId: '1' }), false);
	assert.equal(contextInputValid('readPage', { id: 'page', version: '1' }), false);
});

test('concurrent first reads share one fixed body and a failed first read can be retried', async () => {
	let reads = 0, reject = true;
	const client = new BeaconContextClient(async operation => {
		if (operation === 'context') { return state; }
		if (operation === 'readRecord') { reads++; await Promise.resolve(); if (reject) { throw new Error('missing'); } return { id: 'run', source: 'runner', operation: 'run', program: { filePath: 'C:/practice/A.cpp', language: 'cpp', code: 'fixed' }, compile: { status: 'succeeded' }, runs: [], startedAt: '2026-11-26T01:10:00Z', endedAt: '2026-11-26T01:10:01Z', status: 'completed' }; }
		throw new Error(operation);
	});
	await client.refresh(); const tools = new ContextTools(client, client.captureScope());
	assert.ok((await execute(tools, 'readRunRecord', { id: 'run' })).error); reject = false;
	const results = await Promise.all([execute(tools, 'readRunRecord', { id: 'run' }), execute(tools, 'readRunRecord', { id: 'run' })]);
	assert.equal(reads, 2); assert.deepEqual(results[0], results[1]);
});

test('compaction permits only fixed records and never new pages, code, directories or network', async () => {
	const client = new BeaconContextClient(async operation => operation === 'context' ? state : []);
	await client.refresh(); const tools = new ContextTools(client, client.captureScope()).compactionView();
	for (const [name, input] of [['readCurrentCode', {}], ['readPage', { id: 'page' }], ['fetchProblem', { oj: 'luogu', problemId: 'P1001', language: 'en' }], ['readProblemRecord', {}], ['readVerdictRecord', { id: 'unknown' }]] as const) {
		assert.ok((await tools.execute(name, input, signal)).error);
	}
});

test('Blackout fetches canonical statements without saving records or requiring web search', async () => {
	const operations: string[] = [];
	const client = new BeaconContextClient(async operation => { operations.push(operation); if (operation === 'context') { return { ...state, mode: 'blackout', workspaceState: 'blackout' }; } return []; });
	await client.refresh(); let fetched = 0;
	const tools = new ContextTools(client, client.captureScope(), [], {
		resolveProblemId: async (oj, problemId) => ({ site: oj, nativeId: problemId, url: 'https://www.luogu.com.cn/problem/P1001' }),
		readProblem: async ref => { fetched++; return { ref, title: 'A+B', bodies: [{locale:'en',sections:[{format:'markdown',content:'Statement'}]}], samples: [], limits: [], interactive: false }; }
	});
	const result = await tools.execute('fetchProblem', { oj: 'luogu', problemId: 'P1001', language: 'en' }, signal);
	assert.equal(result.error, undefined); assert.equal(fetched, 1); assert.ok(operations.every(name => name === 'context'));
	assert.deepEqual(tools.names, ['readCurrentCode', 'fetchProblem', 'readPage']);
});

test('cancellation and root replacement never fix or return a record body', async () => {
	for (const cancelled of [true, false]) {
		let current = { ...state }; const abort = new AbortController();
		const client = new BeaconContextClient(async operation => {
			if (operation === 'context') { return current; }
			if (cancelled) { abort.abort(); } else { current = { ...current, epoch: 2 }; }
			return { id: 'run', program: { code: 'must-not-deliver' } };
		});
		await client.refresh(); const tools = new ContextTools(client, client.captureScope());
		if (cancelled) { await assert.rejects(tools.execute('readRunRecord', { id: 'run' }, abort.signal)); }
		else { assert.ok((await tools.execute('readRunRecord', { id: 'run' }, signal)).error); }
		assert.ok((await tools.compactionView().execute('readRunRecord', { id: 'run' }, signal)).error);
	}
});
