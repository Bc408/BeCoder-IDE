/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';
import { test, type TestContext } from 'node:test';

function fixture(t: TestContext) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-preparation-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const controller = new AbortController();
	const values: Record<string, unknown> = { 'becoder.templateEnabled': false };
	const reads: string[] = [], documents: any[] = [], editors: any[] = [], calls: string[] = [];
	let layout: (() => Promise<void>) | undefined, insert: (() => Promise<boolean>) | undefined;
	const uri = (source: string) => ({ fsPath: source, toString: () => pathToFileURL(source).href });
	const vscode = {
		env: { language: 'en' },
		Position: class { constructor(readonly line: number, readonly character: number) { } },
		SnippetString: class { constructor(readonly value: string) { } },
		Uri: { parse: (value: string) => uri(fileURLToPath(value)), file: uri }, ViewColumn: { Beside: -2 },
		l10n: { t: (value: string) => value },
		workspace: {
			textDocuments: documents, getConfiguration: () => ({ inspect: (key: string) => { reads.push(key); return { globalValue: values[key], workspaceValue: { body: 'wrong' }, globalLanguageValue: { body: 'wrong' } }; } }),
			openTextDocument: async (resource: any) => {
				let document = documents.find(d => d.fileName === resource.fsPath && !d.isClosed);
				if (!document) { document = { uri: resource, fileName: resource.fsPath, version: 1, isDirty: false, isClosed: false, text: fs.readFileSync(resource.fsPath, 'utf8'), getText() { return this.text; }, save: () => assert.fail('must not save') }; documents.push(document); }
				return document;
			}
		},
		window: {
			visibleTextEditors: editors, showTextDocument: async (document: any) => {
				if (layout) { await layout(); }
				const editor = { document, viewColumn: 1, insertSnippet: async (snippet: any) => { calls.push(snippet.value); if (insert) { return insert(); } document.text = snippet.value; document.version++; document.isDirty = true; return true; } };
				editors.push(editor); return editor;
			}
		},
		commands: { executeCommand: async () => ({ sourceColumn: 1, readingColumn: 2 }) }
	};
	const cache = new Map<string, any>();
	function load(file: string): any {
		file = path.resolve(__dirname, file);
		if (cache.has(file)) { return cache.get(file); }
		const exports: any = {}; cache.set(file, exports); const nativeRequire = createRequire(file);
		new vm.Script(`(function(require,exports){${fs.readFileSync(file, 'utf8')}\n})`).runInThisContext()((id: string) => {
			if (id === 'vscode') { return vscode; }
			if (id === './sourceTemplate') { return load('../src/sourceTemplate.js'); }
			if (id === './localize') { return load('../src/localize.js'); }
			return nativeRequire(id);
		}, exports);
		return exports;
	}
	const request = { root, target: { directories: [] as string[], stem: 'main' }, signal: controller.signal, presentation: { kind: 'beside' as const }, assertCurrent() { controller.signal.throwIfAborted(); }, async assertAssociation(_uri: string, _phase: 'beforeCreate' | 'existing') { } };
	const prepare = () => new (load('../src/sourcePreparation.js').SourcePreparation)().prepareSource(request);
	return { root, request, prepare, values, reads, documents, editors, calls, controller, load, setLayout(value: () => Promise<void>) { layout = value; }, setInsert(value: () => Promise<boolean>) { insert = value; } };
}

test('disabled and reused sources never inspect template body', async t => {
	const f = fixture(t); const created = await f.prepare();
	assert.strictEqual(created.sourceCreated, true); assert.strictEqual(fs.readFileSync(fileURLToPath(created.sourceUri), 'utf8'), '');
	assert.deepStrictEqual(f.reads, ['becoder.templateEnabled']);
	f.reads.length = 0; f.values['becoder.templateEnabled'] = true; f.values['becoder.template'] = { extra: 'invalid' };
	const reused = await f.prepare(); assert.strictEqual(reused.sourceCreated, false); assert.deepStrictEqual(f.reads, []);
});

test('invalid enabled body aborts before creation', async t => {
	for (const body of [null, {}, { body: 42 }, { body: ['x', 1] }, { body: '', prefix: 'x' }]) {
		const f = fixture(t); f.values['becoder.templateEnabled'] = true; f.values['becoder.template'] = body;
		await assert.rejects(f.prepare(), /becoder.template/); assert.deepStrictEqual(fs.readdirSync(f.root), []);
	}
});

test('first document eligibility cannot be refreshed', async t => {
	for (const change of ['edit-save', 'close-reopen', 'dirty']) {
		const f = fixture(t); f.values['becoder.templateEnabled'] = true; f.values['becoder.template'] = { body: '${1:name} $0' };
		f.setLayout(async () => {
			const doc = f.documents[0];
			if (change === 'close-reopen') { doc.isClosed = true; f.documents.splice(0, 1, { ...doc, isClosed: false }); }
			else { doc.version++; doc.isDirty = change === 'dirty'; }
		});
		await f.prepare(); assert.deepStrictEqual(f.calls, []); assert.strictEqual(f.documents[0].getText(), '');
	}
});

test('cancelled native insertion retains occupancy until settlement', async t => {
	const f = fixture(t); f.values['becoder.templateEnabled'] = true; f.values['becoder.template'] = { body: '$CLIPBOARD $0' };
	let finish!: (value: boolean) => void, entered!: () => void;
	const pending = new Promise<boolean>(resolve => { finish = resolve; }), ready = new Promise<void>(resolve => { entered = resolve; });
	f.setInsert(() => { entered(); return pending; });
	let settled = false; const operation = f.prepare().finally(() => { settled = true; });
	await ready; f.controller.abort(); await Promise.resolve(); assert.strictEqual(settled, false);
	finish(true); await assert.rejects(operation, /abort/i); assert.ok(fs.existsSync(path.join(f.root, 'main.cpp')));
});

test('native false retains created source and never retries or saves', async t => {
	const f = fixture(t); f.values['becoder.templateEnabled'] = true; f.values['becoder.template'] = { body: ['${1:x}', '$0'] };
	f.setInsert(async () => false); await assert.rejects(f.prepare(), /template/i);
	assert.ok(fs.existsSync(path.join(f.root, 'main.cpp'))); assert.deepStrictEqual(f.calls, ['${1:x}\n$0']);
	assert.strictEqual((await f.prepare()).sourceCreated, false); assert.strictEqual(f.calls.length, 1);
});

test('native rejection retains created source and never retries or saves', async t => {
	const f = fixture(t); f.values['becoder.templateEnabled'] = true; f.values['becoder.template'] = { body: '$CLIPBOARD $0' };
	const failure = new TypeError('native editor detached');
	f.setInsert(async () => { throw failure; });
	await assert.rejects(f.prepare(), error => error === failure);
	assert.strictEqual(fs.readFileSync(path.join(f.root, 'main.cpp'), 'utf8'), '');
	assert.deepStrictEqual(f.calls, ['$CLIPBOARD $0']);
	assert.strictEqual((await f.prepare()).sourceCreated, false); assert.strictEqual(f.calls.length, 1);
});

test('association is checked after await and the returned URI is the exact prepared source', async t => {
	const f = fixture(t); const source = path.join(f.root, 'main.c'); fs.writeFileSync(source, 'keep');
	const seen: string[] = [];
	f.request.assertAssociation = async uri => { seen.push(uri); };
	const result = await f.prepare(); assert.deepStrictEqual(result, { sourceUri: pathToFileURL(source).href, sourceCreated: false });
	assert.deepStrictEqual(seen, [result.sourceUri]); assert.strictEqual(f.documents[0].text, 'keep');
});

test('orphaned metadata conflict stops before empty file creation', async t => {
	const f = fixture(t), source = path.join(f.root, 'main.cpp');
	f.request.assertAssociation = async uri => { assert.strictEqual(fileURLToPath(uri), source); throw new Error('conflict'); };
	await assert.rejects(f.prepare(), /conflict/);
	assert.strictEqual(fs.existsSync(source), false);
	assert.deepStrictEqual(f.documents, []);
});

test('the exact path is checked before creation and rechecked after creation', async t => {
	const f = fixture(t), seen: string[] = [];
	f.request.assertAssociation = async (uri, phase) => {
		seen.push(phase);
		assert.strictEqual(fs.existsSync(fileURLToPath(uri)), phase === 'existing');
	};
	const result = await f.prepare();
	assert.strictEqual(result.sourceCreated, true);
	assert.deepStrictEqual(seen, ['beforeCreate', 'existing']);
});

test('a competing source during preflight wins without template initialization', async t => {
	const f = fixture(t), other = path.join(f.root, 'main.cc');
	f.values['becoder.templateEnabled'] = true; f.values['becoder.template'] = { body: 'template' };
	f.request.assertAssociation = async (uri, phase) => {
		if (phase === 'beforeCreate') { fs.writeFileSync(other, 'user code'); }
		else { assert.strictEqual(fileURLToPath(uri), other); }
	};
	assert.deepStrictEqual(await f.prepare(), { sourceUri: pathToFileURL(other).href, sourceCreated: false });
	assert.deepStrictEqual(f.calls, []); assert.deepStrictEqual(fs.readdirSync(f.root), ['main.cc']);
	assert.strictEqual(f.documents[0].text, 'user code');
});

test('cancelled or ambiguous preflight never creates or opens a source', async t => {
	for (const cancel of [true, false]) {
		const f = fixture(t);
		f.request.assertAssociation = async () => {
			if (cancel) { f.controller.abort(); }
			else { for (const suffix of ['c', 'cc']) { fs.writeFileSync(path.join(f.root, 'main.' + suffix), 'competing'); } }
		};
		await assert.rejects(f.prepare(), cancel ? /abort/i : /ambiguous/);
		assert.strictEqual(fs.existsSync(path.join(f.root, 'main.cpp')), false);
		assert.deepStrictEqual(f.documents, []);
	}
});
