/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { test, type TestContext } from 'node:test';
import { ProblemStore } from '../src/problemStore';

async function fixture(t: TestContext) {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cph-get-independent-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const sources = ['a.cpp', 'b.cpp'].map(name => path.join(root, name));
	const store = new ProblemStore(root);
	for (const source of sources) {
		fs.writeFileSync(source, 'int main() {}');
		await store.saveSamples(await store.createLocal(source), [{ id: 0, input: '1', output: '2' }]);
	}
	const Module = require('module'), originalLoad = Module._load;
	const subscriptions: { dispose(): void }[] = [];
	const commands = new Map<string, (...args: any[]) => Promise<unknown>>();
	const messages: any[] = [], errors: string[] = [];
	const event = <T>() => {
		const listeners = new Set<(value: T) => unknown>();
		return { event: (listener: (value: T) => unknown) => { listeners.add(listener); return { dispose: () => listeners.delete(listener) }; }, fire: (value: T) => { for (const listener of listeners) { listener(value); } } };
	};
	const changed = event<any>(), closed = event<any>();
	const none = () => ({ dispose() { } });
	const uri = (source: string) => ({ scheme: 'file', fsPath: source, toString: () => pathToFileURL(source).href });
	const documents = sources.map(source => ({ uri: uri(source), languageId: 'cpp', getText: () => fs.readFileSync(source, 'utf8'), save: async () => true }));
	let runs = 0;
	let view: any, finish!: () => void, started!: () => void, held = false;
	const running = new Promise<void>(resolve => { started = resolve; });
	const vscode = {
		workspace: { isTrusted: true, workspaceFolders: [{ uri: uri(root) }], textDocuments: documents,
			getWorkspaceFolder: () => ({ uri: uri(root) }), getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }),
			onDidChangeTextDocument: none, onDidCloseTextDocument: closed.event,
			openTextDocument: async (value: { fsPath: string }) => documents.find(document => document.uri.fsPath === value.fsPath) },
		window: { activeTextEditor: { document: documents[0] }, onDidChangeActiveTextEditor: changed.event,
			registerWebviewViewProvider: (_name: string, provider: any) => { view = provider; return none(); },
			showErrorMessage: async (message: string) => { errors.push(message); }, showInformationMessage: async () => undefined, showWarningMessage: async () => undefined },
		extensions: { getExtension: () => ({ activate: async () => ({ prepareCapturedCompilation: async (source: string) => ({ compiler: 'gcc', args: [], environment: {}, sourceSnapshot: { bytesBase64: fs.readFileSync(source).toString('base64') } }) }) }) },
		commands: { registerCommand: (id: string, action: (...args: any[]) => Promise<unknown>) => { commands.set(id, action); return none(); }, executeCommand: async (id: string, ...args: unknown[]) => commands.get(id)?.(...args) },
		Uri: { file: uri, parse: (value: string) => uri(fileURLToPath(value)) }, l10n: { t: (message: string) => message }, env: { language: 'en' },
		EventEmitter: class { event = none; fire() { } dispose() { } }
	};
	const entry = require.resolve('../src/extension'), judgeEntry = require.resolve('../src/judgeView');
	delete require.cache[entry]; delete require.cache[judgeEntry];
	Module._load = function (name: string, parent: any, ...rest: unknown[]) {
		if (name === 'vscode') { return vscode; }
		if (name === './execution' && parent.filename === judgeEntry) {
			return { CphExecutor: class {
				constructor(private readonly options: any) { }
				async judge(problem: any, source: string) {
					runs++;
					await this.options.prepareCompilation(source, 'private.exe', root);
					started();
					if (held) { await new Promise<void>(resolve => { finish = resolve; }); }
					const result = { stdout: '2', stderr: '', exitCode: 0, signal: null, timedOut: false, cancelled: false, outputLimitExceeded: false };
					return { compile: result, samples: problem.tests.map(() => ({ result, verdict: 'passed' })) };
				}
				cancel() { finish?.(); } dispose() { }
			} };
		}
		return originalLoad.call(this, name, parent, ...rest);
	};
	t.after(() => { subscriptions.forEach(value => value.dispose()); Module._load = originalLoad; delete require.cache[entry]; delete require.cache[judgeEntry]; });
	const api = require(entry).activate({ subscriptions, extensionPath: root, globalStorageUri: { fsPath: root } });
	await new Promise(resolve => setImmediate(resolve));
	view.view = { webview: { postMessage: async (message: unknown) => { messages.push(message); return true; } } };
	return {
		api, view, sources, documents, store, commands, messages, errors, running, get runs() { return runs; },
		hold: () => { held = true; }, finish: () => finish(),
		focus: (index: number) => { vscode.window.activeTextEditor = { document: documents[index] }; changed.fire(vscode.window.activeTextEditor); },
		close: (index: number) => closed.fire(documents[index]),
		untrust: () => { vscode.workspace.isTrusted = false; },
		run: () => view.receive({ command: 'run', revision: view.session.current.revision, tests: view.session.current.problem.tests }),
		settle: () => new Promise(resolve => setImmediate(resolve))
	};
}

test('Get presentation never queues a different CPH source while A is running', async t => {
	const f = await fixture(t), [a] = f.sources;
	f.hold();
	const run = f.run(); await f.running;
	await f.api.withoutSourceFollowing(async () => { f.focus(1); await f.settle(); });
	assert.strictEqual(f.view.associatedSource, a);
	f.finish(); await run;
	assert.strictEqual(f.view.source, a);
	assert.strictEqual(f.view.associatedSource, a, 'finishing A must not replay the ignored Get focus');
	assert.ok(f.messages.some(message => message.command === 'state' && message.state.cases[0]?.result?.pass));
	assert.deepStrictEqual(f.errors, []);
});

test('Get focus and close events leave dirty CPH samples intact without saving', async t => {
	const f = await fixture(t), [a] = f.sources;
	const revision = f.store.load(a)!.revision;
	await f.view.receive({ command: 'dirty' });
	await f.api.withoutSourceFollowing(async () => { f.focus(1); f.close(0); await f.settle(); });
	assert.strictEqual(f.view.source, a);
	assert.strictEqual(f.view.associatedSource, a);
	assert.strictEqual(f.view.hasUnsavedEdits, true);
	assert.strictEqual(f.store.load(a)!.revision, revision);
	assert.strictEqual(f.messages.some(message => message.command === 'requestSave'), false);
	assert.deepStrictEqual(f.errors, []);
});

test('failed and nested Get presentations restore ordinary manual source following', async t => {
	const f = await fixture(t);
	await assert.rejects(f.api.withoutSourceFollowing(async () => {
		await f.api.withoutSourceFollowing(async () => { f.focus(1); });
		f.focus(1);
		assert.strictEqual(f.view.source, f.sources[0]);
		throw new Error('presentation failed');
	}), /presentation failed/);
	f.view.view = undefined;
	f.focus(1); await f.settle();
	assert.strictEqual(f.view.source, f.sources[1]);
	assert.deepStrictEqual(f.errors, []);
});

test('explicit CPH import preflight rejects running, dirty or untrusted state before filesystem work', async t => {
	const f = await fixture(t);
	f.api.assertImportAvailable();
	f.hold(); const run = f.run(); await f.running;
	assert.throws(() => f.api.assertImportAvailable(), /CPH is busy/);
	await assert.rejects(f.commands.get('_becoder.cph.importSamplesForSource')!({}), /CPH is busy/);
	f.finish(); await run;
	await f.view.receive({ command: 'dirty' });
	assert.throws(() => f.api.assertImportAvailable(), /Save the edited samples/);
	await assert.rejects(f.commands.get('_becoder.cph.importSamplesForSource')!({}), /Save the edited samples/);
	f.untrust();
	assert.throws(() => f.api.assertImportAvailable(), /Trust this workspace/);
});

test('malformed local data blocks the shortcut, active judge and explicit creation', async t => {
	const f = await fixture(t), [source] = f.sources, snapshot = f.store.load(source)!;
	fs.writeFileSync(snapshot.metadataPath, '{');
	await assert.rejects(f.commands.get('becoder.cph.runTestCases')!(), /local CPH sample data is invalid/);
	await assert.rejects(f.commands.get('becoder.cph.openCurrent')!(), /local CPH sample data is invalid/);
	await f.run();
	assert.strictEqual(f.runs, 0);
	assert.strictEqual(fs.readFileSync(snapshot.metadataPath, 'utf8'), '{');
	assert.deepStrictEqual(await f.api.inspectSourceAssociation(pathToFileURL(source).href, 'existing'), { kind: 'invalid' });
});

test('the OJ inspection gives only exact identity information and enforces workspace trust', async t => {
	const f = await fixture(t), [source] = f.sources, stored = f.store.load(source)!;
	const uri = pathToFileURL(source).href;
	assert.deepStrictEqual(await f.api.inspectSourceAssociation(uri, 'existing'), { kind: 'valid', url: source, local: true, revision: stored.revision });
	const missing = path.join(f.store.root, 'new.cpp');
	assert.deepStrictEqual(await f.api.inspectSourceAssociation(pathToFileURL(missing).href, 'beforeCreate'), { kind: 'missing' });
	assert.strictEqual(fs.existsSync(missing), false);
	await assert.rejects(f.api.inspectSourceAssociation(pathToFileURL(missing).href, 'existing'), { code: 'ENOENT' });
	await assert.rejects(f.api.inspectSourceAssociation(pathToFileURL(path.join(f.store.root, '..', 'outside.cpp')).href, 'beforeCreate'), { code: 'unsafe-path' });
	f.untrust();
	await assert.rejects(f.api.inspectSourceAssociation(uri, 'existing'), { code: 'unsafe-path' });
});
