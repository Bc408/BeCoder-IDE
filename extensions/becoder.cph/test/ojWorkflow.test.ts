/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { test } from 'node:test';
import { ImportController } from '../src/importController';
import { ProblemStore } from '../src/problemStore';
import { CphExecutor } from '../src/execution';
import { acquireWorkspaceLease } from '../src/workspaceLease';
import type { SourcePreparationApi, SourceTarget } from 'becoder-source';

// Compile the owning OJ test project before this cross-extension workflow suite.
const oj = path.resolve(process.env.BECODER_TEST_OJ_ROOT ?? 'extensions/becoder.oj-connect/out-test/src');
const { ImportController: OjImportController, browserImportTarget } = require(path.join(oj, 'importController.js'));
const { cphSamples } = require(path.join(oj, 'cphHost.js'));
const { createSourceServiceFixture } = require(path.resolve('extensions/becoder.setup/out-test/test/sourceServiceFixture.js'));
const { LuoguAdapter } = require(path.join(oj, 'adapters/luogu/adapter.js'));
const { AtCoderAdapter } = require(path.join(oj, 'adapters/atcoder/adapter.js'));
const { NowcoderAdapter } = require(path.join(oj, 'adapters/nowcoder/adapter.js'));
const adapters = [new LuoguAdapter({}), new AtCoderAdapter({}), new NowcoderAdapter({})];
const directories = { luogu: 'luogu', atcoder: 'atcoder', nowcoder: 'nowcoder', codeforces: 'codeforces', lanqiao: 'lanqiao' };

function sourceTarget(named: { directory: string; subdirectory?: string; fileName: string }): SourceTarget {
	return { directories: [named.directory, ...(named.subdirectory ? [named.subdirectory] : [])], stem: named.fileName.slice(0, -4) };
}
async function acquireLease(root: string) {
	const release = await acquireWorkspaceLease(root);
	return { root, assertCurrent() { }, release };
}
type AssociationPhase = 'beforeCreate' | 'existing';
type Inspection = { kind: 'missing' | 'invalid' | 'unreadable' } | { kind: 'valid'; local: boolean; url: string };
const { browserProblem } = require(path.join(oj, 'browserProblem.js'));
function sharedHost(sources: SourcePreparationApi, cph?: { inspectSourceAssociation(uri: string, phase: AssociationPhase): Promise<Inspection> }) {
	const assertAssociation = async (uri: string, ref: { site: string; nativeId: string }, operation: 'get' | 'import' | 'submit', phase: AssociationPhase) => {
		const source = fileURLToPath(uri);
		const record = cph ? await cph.inspectSourceAssociation(uri, phase) : await new ProblemStore(path.dirname(source)).inspectExact(source, phase).then(result =>
			result.kind === 'valid' ? { kind: result.kind, local: result.problem.local, url: result.problem.url } : result);
		if (record.kind === 'missing') { return; }
		if (record.kind !== 'valid') {
			if (operation !== 'get') { throw new Error('Local CPH sample data is unavailable.'); }
			return;
		}
		if (record.local) { return; }
		const linked = browserProblem(record.url);
		if (!linked) {
			if (operation !== 'get') { throw new Error('Cannot verify the associated problem.'); }
			return;
		}
		if (linked.site !== ref.site || linked.nativeId !== ref.nativeId) { throw new Error('The selected source is already associated with a different problem.'); }
	};
	return { sources: async () => sources, acquireLease, assertAssociation, withoutSourceFollowing: async <T>(operation: () => Promise<T>) => operation() };
}
const resolveDestination = async (folder: string, problem: { url: string }, destination: { settings?: { byContest: boolean } }) => sourceTarget(browserImportTarget(problem.url, () => directories, adapters, { root: folder, byContest: destination.settings?.byContest ?? false }));

test('browser CPH commands reuse the actual OJ target and preserve existing dirty sources', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-browser-cph-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const Module = require('module'), load = Module._load, ojEntry = path.join(oj, 'extension.js'), cphEntry = require.resolve('../src/extension');
	const commands = new Map<string, (...args: any[]) => Promise<any>>(), subscriptions: { dispose(): void }[] = [];
	const shown: string[] = [], displayed: string[] = [];
	let currentRoot = root, replace = false, dirty = false, busy = false, confirmations = 0;
	let duringConfirmation: (() => void) | undefined;
	let ojApi: any, cphApi: any, shared: SourcePreparationApi;
	const event = () => ({ dispose() { } });
	const uri = (filename: string) => ({ scheme: 'file', fsPath: filename, toString: () => pathToFileURL(filename).href });
	const documents = new Map<string, any>();
	const vscode = {
		ConfigurationTarget: { Global: 1 }, EventEmitter: class { event = event; fire() { } dispose() { } },
		extensions: { getExtension: (id: string) => ({ activate: async () => id === 'becoder.becoder-setup' ? { sources: shared } : id === 'becoder.cph' ? cphApi : ojApi }) },
		l10n: { t: (text: string) => text }, env: { language: 'en' }, ViewColumn: { Beside: 2 }, Uri: { file: uri, parse: (value: string) => uri(fileURLToPath(value)) },
		workspace: { isTrusted: true, get workspaceFolders() { return [{ uri: uri(currentRoot) }]; }, getWorkspaceFolder: () => ({ uri: uri(currentRoot) }),
			getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback, inspect: () => undefined }),
			onDidCloseTextDocument: event, onDidChangeTextDocument: event, onDidChangeConfiguration: event, onDidGrantWorkspaceTrust: event,
			openTextDocument: async (value: { fsPath: string }) => documents.get(value.fsPath) },
		commands: { registerCommand: (name: string, action: (...args: any[]) => Promise<any>) => { commands.set(name, action); return event(); }, executeCommand: async (name: string, ...args: unknown[]) => name === '_becoder.ojConnect.prepareLayout' || name === '_becoder.ojConnect.readLayout' ? { sourceColumn: 1, readingColumn: 2 } : commands.get(name)?.(...args) },
		window: { onDidChangeActiveTextEditor: event, registerWebviewViewProvider: event,
			showTextDocument: async (document: { uri: { fsPath: string } }) => { shown.push(document.uri.fsPath); return { edit: async () => assert.fail('an existing dirty source cannot be edited') }; },
			showWarningMessage: async () => { confirmations++; duringConfirmation?.(); return replace ? 'Replace Samples' : undefined; }, showInformationMessage: async () => undefined }
	};
	Module._load = function (name: string, parent: any, ...rest: unknown[]) {
		if (name === 'vscode') { return vscode; }
		if (parent.filename === ojEntry && name.startsWith('./views/')) {
			const exportName = { './views/problemPanel': 'ProblemPanel', './views/recordPanel': 'RecordPanel', './views/loginView': 'LoginView', './views/luoguCaptcha': 'LuoguCaptcha' }[name as string];
			if (exportName) { return { [exportName]: class { dispose() { } } }; }
		}
		if (parent.filename === cphEntry && name === './judgeView') {
			return { JudgeView: class { static id = 'fixture'; get isBusy() { return busy; } get hasUnsavedEdits() { return dirty; } async open(value: { srcPath: string }) { displayed.push(value.srcPath); } dispose() { } } };
		}
		return load.call(this, name, parent, ...rest);
	};
	try {
		delete require.cache[ojEntry]; delete require.cache[cphEntry];
		ojApi = await require(ojEntry).activate({ subscriptions, globalState: { get: () => undefined, update: async () => { } } });
			cphApi = require(cphEntry).activate({ subscriptions });
			shared = createSourceServiceFixture({ api: vscode });
		const url = 'https://www.luogu.com.cn/problem/P1001';
		const payload = JSON.stringify({ name: 'A+B', group: 'Luogu', url, timeLimit: 1000, memoryLimit: 256, interactive: false, tests: [{ input: '1 2', output: '3' }], batch: { id: 'one', size: 1 }, input: { type: 'stdin' }, output: { type: 'stdout' }, testType: 'single' });
		for (const extension of ['c', 'cpp', 'cc', 'cxx']) {
			currentRoot = path.join(root, extension); const folder = path.join(currentRoot, 'luogu'); fs.mkdirSync(folder, { recursive: true });
			const source = path.join(folder, 'p1001.' + extension), contents = '// user source $CURSOR_PLACEHOLDER'; fs.writeFileSync(source, contents);
			const document = { uri: uri(source), languageId: extension === 'c' ? 'c' : 'cpp', isDirty: true, getText: () => contents + '\n// unsaved draft' }; documents.set(source, document);
			const destination = await commands.get('_becoder.ojConnect.importTarget')!(url, payload, { byContest: false, directories });
			const importProblem = () => commands.get('_becoder.cph.importProblem')!(payload, url, destination, undefined, { scope: undefined, trigger: 'import-cph' });
			for (const state of ['busy', 'dirty']) {
				busy = state === 'busy'; dirty = state === 'dirty';
				await assert.rejects(importProblem(), state === 'busy' ? /busy/ : /Save the edited samples/);
				assert.deepStrictEqual(fs.readdirSync(folder), [path.basename(source)]);
			}
			busy = false; dirty = false; const before = confirmations;
			assert.strictEqual((await importProblem()).sourceCreated, undefined); assert.strictEqual(confirmations, before);
			assert.strictEqual((await importProblem()).kind, 'kept'); assert.strictEqual(confirmations, before + 1);
			replace = true; assert.strictEqual((await importProblem()).kind, 'replaced'); replace = false;
			assert.strictEqual(shown.at(-1), source); assert.strictEqual(displayed.at(-1), source);
			const previous = new ProblemStore(folder).load(source)!;
			const draft = document.getText(), concurrent = JSON.stringify({ ...previous.problem, tests: [] });
			const presentations = displayed.length;
			duringConfirmation = () => { fs.writeFileSync(previous.metadataPath, concurrent); };
			replace = true;
			try { await assert.rejects(importProblem(), { code: 'changed' }); }
			finally { duringConfirmation = undefined; replace = false; }
			assert.strictEqual(fs.readFileSync(previous.metadataPath, 'utf8'), concurrent);
			assert.strictEqual(displayed.length, presentations);
			assert.strictEqual(document.getText(), draft);
			assert.strictEqual(fs.readFileSync(source, 'utf8'), contents); assert.strictEqual(document.getText(), contents + '\n// unsaved draft');
			assert.deepStrictEqual(fs.readdirSync(folder).sort(), ['.cph', path.basename(source)].sort());
		}
	} finally {
		Module._load = load; subscriptions.forEach(value => value.dispose()); delete require.cache[ojEntry]; delete require.cache[cphEntry];
	}
});

test('three OJs: Get Problem → statement send to CPH preserves source, samples and both browser import orders', { timeout: 110000 }, async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-oj-cph-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const Module = require('module'), load = Module._load;
	const commands = new Map<string, (...args: any[]) => Promise<any>>();
	const captures: { action: (value: any) => Promise<void>; dispose: () => void }[] = [];
	const displayed: string[] = [];
	const subscriptions: { dispose(): void }[] = [];
	let replace = false, dirty = false, busy = false, currentRoot = root;
	let shared: SourcePreparationApi;
	const event = () => ({ dispose() { } });
	const uri = (filename: string) => ({ scheme: 'file', fsPath: filename, toString: () => pathToFileURL(filename).href });
	const documents = new Map<string, any>();
	const document = (filename: string) => {
		if (!documents.has(filename)) { documents.set(filename, { uri: uri(filename), languageId: 'cpp', isClosed: false, getText: () => fs.readFileSync(filename, 'utf8') }); }
		if (documents.get(filename).isClosed) { documents.set(filename, { ...documents.get(filename), isClosed: false }); }
		return documents.get(filename);
	};
	const api = {
		extensions: { getExtension: (id: string) => ({ activate: async () => {
			if (id === 'becoder.becoder-setup') { return { sources: shared }; }
			return { resolveImportTarget: (url: string, _json: string, folder: string, settings: { byContest: boolean }, signal: AbortSignal, current: () => void) => {
				current(); return sourceTarget(browserImportTarget(url, () => directories, adapters, { root: folder, byContest: settings.byContest, signal }));
			} };
		} }) },
		l10n: { t: (text: string) => text }, env: { language: 'zh-cn' }, ViewColumn: { Beside: 2 },
		Uri: { file: uri, parse: (value: string) => uri(fileURLToPath(value)) },
		EventEmitter: class { event = event; fire() { } dispose() { } },
		workspace: {
			isTrusted: true, workspaceFolders: [{ uri: uri(root) }], getWorkspaceFolder: () => ({ uri: uri(root) }),
			getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback, inspect: () => undefined }),
			onDidCloseTextDocument: event, onDidSaveTextDocument: event, onDidRenameFiles: event, onDidDeleteFiles: event, onDidChangeTextDocument: event,
			openTextDocument: async (value: { fsPath: string }) => document(value.fsPath)
		},
		commands: { registerCommand: (name: string, action: (...args: any[]) => Promise<any>) => { commands.set(name, action); return event(); }, executeCommand: async (name: string, ...args: unknown[]) => name === '_becoder.ojConnect.prepareLayout' || name === '_becoder.ojConnect.readLayout' ? { sourceColumn: 1, readingColumn: 2 } : commands.get(name)?.(...args) },
		window: {
			onDidChangeActiveTextEditor: event, registerWebviewViewProvider: event,
			showTextDocument: async () => ({ edit: async () => assert.fail('existing source must not be edited during import') }),
			showWarningMessage: async () => replace ? 'Replace Samples' : undefined,
			showInformationMessage: async () => undefined
		}
	};
	commands.set('_becoder.ojConnect.importTarget', async (url: string, _json: string, folder: string) => browserImportTarget(url, () => directories, adapters, { root: folder }));
	Module._load = function (name: string, parent: any, ...rest: unknown[]) {
		if (name === 'vscode') { return api; }
		if (name === './judgeView' && parent.filename.endsWith(path.join('src', 'extension.js'))) {
			return { JudgeView: class { static id = 'fixture'; get isBusy() { return busy; } get hasUnsavedEdits() { return dirty; }
				async open(value: { srcPath: string }) { displayed.push(value.srcPath); } dispose() { } } };
		}
		if (name === './webview' && parent.filename === path.join(oj, 'views', 'problemPanel.js')) {
			return { labels: () => ({}), Panel: class { constructor(_context: unknown, public state: Record<string, unknown>, action: (value: any) => Promise<void>, close: () => void) { captures.push({ action, dispose: close }); } update(value: Record<string, unknown>) { Object.assign(this.state, value); } reveal() { } dispose() { } } };
		}
		return load.call(this, name, parent, ...rest);
	};
	try {
		shared = createSourceServiceFixture({ api });
		delete require.cache[require.resolve('../src/extension')]; const cphApi = require('../src/extension').activate({ subscriptions });
		const panelEntry = path.join(oj, 'views', 'problemPanel.js'); delete require.cache[panelEntry];
		const { ProblemPanel } = require(panelEntry);
		const panels = new ProblemPanel({}, { preferredLanguage: () => undefined, selectLanguage: () => undefined, submit: async () => assert.fail('no online submission'),
			resolveSource: async (value: any) => {
				const adapter = adapters.find(adapter => adapter.site === value.ref.site);
				const sourceUri = await shared.locateSource({ root: currentRoot, target: { directories: [directories[value.ref.site as keyof typeof directories]], stem: adapter.fileName(value.ref).slice(0, -4) }, signal: new AbortController().signal, assertCurrent() { }, assertAssociation: (uri, phase) => sharedHost(shared, cphApi).assertAssociation(uri, value.ref, 'submit', phase) });
				if (!sourceUri) { throw new Error('oj-connect-source-missing'); }
				return document(fileURLToPath(sourceUri));
			},
			importCph: async (value: unknown, current: () => void) => {
				cphApi.assertImportAvailable();
				await importer.withPreparedSource('import', value, { byContest: false, directories }, { kind: 'beside' }, new AbortController().signal, current, async ({ sourceUri }: { sourceUri: string }, lease: unknown) => cphApi.importSamplesForSource(sourceUri, cphSamples(value), new AbortController().signal, lease));
			}, openOriginal: async () => assert.fail('no browser navigation') });
		const importer = new OjImportController(adapters, { folders: () => [currentRoot], directories: () => directories, byContest: () => false,
			...sharedHost(shared, cphApi),
			open: async (sourceUri: string, value: unknown) => panels.open(value, sourceUri, document(fileURLToPath(sourceUri))) });
		const direct = new ImportController({ workspaceFolders: () => [root], selectFolder: async () => assert.fail(), requestWorkspace: async () => assert.fail(),
			confirmReplacement: async () => replace, showProblem: async value => { displayed.push(value.problem.srcPath); },
			sources: async () => shared, resolveDestination });
		for (const url of ['https://www.luogu.com.cn/problem/P1001', 'https://atcoder.jp/contests/abc086/tasks/abc086_a', 'https://ac.nowcoder.com/acm/problem/18204']) {
			currentRoot = root;
			const adapter = adapters.find(value => value.resolve(url)); const ref = adapter.resolve(url);
			const value = { ref, title: 'A+B', bodies: [{ locale: 'en', sections: [] }], interactive: false,
				samples: [{ input: '1 2\n', output: '3\n' }, { input: ' 4 5\n\n', output: '9\n' }], limits: [{ label: 'Time Limit', value: '2.00s' }, { label: 'Memory Limit', value: '256.00MiB' }] };
			const imported = await importer.import(value); assert.ok(imported);
			const source = fileURLToPath(imported.sourceUri), folder = path.dirname(source), store = new ProblemStore(folder);
			assert.strictEqual(fs.existsSync(path.join(folder, '.cph')), false, 'Get alone does not initialize CPH');
			const solution = '// $CURSOR_PLACEHOLDER\n#include <iostream>\nint main(){long long a,b;if(std::cin>>a>>b)std::cout<<a+b<<"\\n";}\n';
			fs.writeFileSync(source, solution);
			const bound = document(source); bound.getText = () => solution + '// unsaved draft';
			const action = captures.at(-1)!.action;
			await action({ action: 'importCph' });
			assert.strictEqual(displayed.at(-1), source);
			let saved = store.load(source)!;
			assert.deepStrictEqual(saved.problem.tests.map(({ input, output }) => ({ input, output })), value.samples);
			assert.strictEqual(saved.problem.timeLimit, 2000); assert.strictEqual(saved.problem.memoryLimit, 256);
			assert.strictEqual(fs.readFileSync(source, 'utf8'), solution); assert.match(bound.getText(), /unsaved draft/);
			const manual = await store.saveSamples(saved, [{ id: 0, input: '6 7', output: '13' }]);
			replace = false; await action({ action: 'importCph' });
			assert.strictEqual(store.load(source)!.revision, manual.revision, 'cancel preserves edited samples');
			dirty = true; await assert.rejects(action({ action: 'importCph' }), /Save the edited samples/); dirty = false;
			busy = true; await assert.rejects(action({ action: 'importCph' }), /busy/); busy = false;
			replace = true; await action({ action: 'importCph' });
			const payload = { ...cphSamples(value), timeLimit: 2000, memoryLimit: 256, batch: { id: 'one', size: 1 }, input: { type: 'stdin' }, output: { type: 'stdout' }, testType: 'single' };
			const targeted = await direct.import(JSON.stringify(payload), url, browserImportTarget(url, () => directories, adapters));
			assert.strictEqual(targeted!.problem.srcPath, source);
			await commands.get('_becoder.cph.importProblem')!(JSON.stringify(payload), url, { ...browserImportTarget(url, () => directories, adapters), settings: { byContest: false, directories } });
			await importer.import(value); await action({ action: 'importCph' });
			assert.deepStrictEqual(fs.readdirSync(folder).sort(), ['.cph', path.basename(source)].sort());
			assert.strictEqual(fs.readdirSync(path.join(folder, '.cph')).filter(name => name.endsWith('.prob')).length, 1);
			assert.strictEqual(fs.readFileSync(source, 'utf8'), solution);
			saved = store.load(source)!;
			const application = path.resolve('../VSCode-win32-x64');
			const compiler = path.join(process.env.BECODER_TEST_TOOLCHAIN_ROOT ?? path.join(application, 'data/toolchains/ucrt64'), 'bin/g++.exe');
			const executor = new CphExecutor({ dataRoot: path.join(root, 'sessions'),
				createInputSession: (request, callbacks) => require(path.resolve('extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/src/runnerInputControl.js')).createRunnerInputSession(process.env.BECODER_NOTEBOOK_HELPER ?? path.join(application, 'resources/app/extensions/danielpinto8zz6.c-cpp-compile-run/dist/runner-input.exe'), request, callbacks),
				prepareCompilation: async (filename: string, output: string, session: string) => ({ compiler, args: [filename, '-o', output, '-std=c++20', '-O2'],
					environment: require(path.resolve('extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/src/compilation.js')).privateRunnerEnvironment(session, compiler) }) });
			try { const result = await executor.judge(saved.problem, source); assert.strictEqual(result.compile.exitCode, 0, result.compile.stderr); assert.deepStrictEqual(result.samples.map(sample => sample.verdict), ['passed', 'passed']); }
			finally { executor.dispose(); }
			bound.isClosed = true; await action({ action: 'importCph' });
			assert.strictEqual(displayed.at(-1), source, 'closing the editor does not change the problem source selected by its current path');
			const moved = source + '.moved'; fs.renameSync(source, moved);
			for (const state of ['busy', 'dirty']) {
				busy = state === 'busy'; dirty = state === 'dirty';
				await assert.rejects(action({ action: 'importCph' }), state === 'busy' ? /busy/ : /Save the edited samples/);
				assert.strictEqual(fs.existsSync(source), false, 'refused imports cannot recreate missing source files');
			}
			busy = false; dirty = false;
			const previous = fs.readFileSync(saved.metadataPath);
			replace = false;
			await action({ action: 'importCph' });
			assert.strictEqual(fs.readFileSync(source, 'utf8'), '', 'a missing target is recreated without following the renamed solution');
			assert.strictEqual(fs.readFileSync(moved, 'utf8'), solution);
			assert.deepStrictEqual(fs.readFileSync(saved.metadataPath), previous, 'declining replacement preserves the exact record');
			replace = true;

			const fresh = path.join(root, 'direct-first-' + ref.site); fs.mkdirSync(fresh);
			const directFirst = new ImportController({ workspaceFolders: () => [fresh], selectFolder: async () => assert.fail(), requestWorkspace: async () => assert.fail(),
				confirmReplacement: async () => true, showProblem: async () => undefined, sources: async () => shared, resolveDestination });
			const first = await directFirst.import(JSON.stringify(payload), url, browserImportTarget(url, () => directories, adapters));
			const firstSource = first!.problem.srcPath; assert.strictEqual(fs.readFileSync(firstSource, 'utf8'), '');
			fs.writeFileSync(firstSource, solution);
			const getSecond = new OjImportController(adapters, { folders: () => [fresh], directories: () => directories, byContest: () => false,
				...sharedHost(shared),
				open: async (sourceUri: string, body: unknown) => panels.open(body, sourceUri, document(fileURLToPath(sourceUri))) });
			assert.strictEqual(fileURLToPath((await getSecond.import(value))!.sourceUri), firstSource);
			currentRoot = fresh;
			await captures.at(-1)!.action({ action: 'importCph' });
			assert.strictEqual(displayed.at(-1), firstSource); assert.strictEqual(fs.readFileSync(firstSource, 'utf8'), solution);
			assert.deepStrictEqual(fs.readdirSync(path.dirname(firstSource)).sort(), ['.cph', path.basename(firstSource)].sort());
			directFirst.dispose(); getSecond.dispose();
		}
		importer.dispose(); panels.dispose(); captures.forEach(capture => capture.dispose());
	} finally { Module._load = load; subscriptions.forEach(value => value.dispose()); }
});

test('contest grouping shares exact source across CPH-first, Get-first, renamed contests and setting changes', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-oj-contest-workflow-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const { companionContestTitle } = require(path.join(oj, 'importTarget.js'));
	const shared: SourcePreparationApi = createSourceServiceFixture();
	const url = 'https://ac.nowcoder.com/acm/contest/5657/A', adapter = adapters[2], ref = adapter.resolve(url);
	let byContest = true, title = '河北科技师范学院训练赛';
	const body = () => ({ ref, contestTitle: title, title: 'A+B', bodies: [{ locale: 'zh-CN', sections: [] }], samples: [{ input: '1 2\n', output: '3\n' }], limits: [], interactive: false });
	const payload = () => JSON.stringify({ name: 'A+B', group: 'NowCoder - ' + title, url, timeLimit: 1000, memoryLimit: 256, interactive: false, tests: [{ input: '1 2', output: '3' }], batch: { id: 'one', size: 1 }, input: { type: 'stdin' }, output: { type: 'stdout' }, testType: 'single' });
	for (const firstKind of ['get', 'cph']) {
		const folder = path.join(root, firstKind); fs.mkdirSync(folder);
		const target = (json: string) => browserImportTarget(url, () => directories, adapters, { root: folder, byContest, contestTitle: companionContestTitle(json, ref) });
		const get = new OjImportController(adapters, { ...sharedHost(shared), folders: () => [folder], directories: () => directories, byContest: () => byContest, open: async () => { } });
		const cph = new ImportController({ workspaceFolders: () => [folder], selectFolder: async () => assert.fail(), requestWorkspace: async () => assert.fail(), confirmReplacement: async () => false, showProblem: async () => { }, sources: async () => shared, resolveDestination: async (_folder, problem) => sourceTarget(target(JSON.stringify(problem))) });
		const cphImport = () => cph.import(payload(), url, target(payload()));
		const first = firstKind === 'get' ? fileURLToPath((await get.import(body()))!.sourceUri) : (await cphImport())!.problem.srcPath;
		assert.strictEqual(first, path.join(folder, 'nowcoder', title + '_5657', '5657_a.cpp'));
		fs.writeFileSync(first, 'user solution');
		assert.strictEqual((await cphImport())!.problem.srcPath, first);
		assert.strictEqual(fileURLToPath((await get.import(body()))!.sourceUri), first);
		title = '新比赛名';
		assert.strictEqual((await cphImport())!.problem.srcPath, first);
		assert.strictEqual(fileURLToPath((await get.import(body()))!.sourceUri), first);
		byContest = false;
		const flat = path.join(folder, 'nowcoder', '5657_a.cpp');
		assert.strictEqual((await cphImport())!.problem.srcPath, flat);
		assert.strictEqual(fileURLToPath((await get.import(body()))!.sourceUri), flat);
		assert.notStrictEqual(flat, first);
		assert.strictEqual(fs.readFileSync(first, 'utf8'), 'user solution');
		assert.strictEqual(fs.readFileSync(flat, 'utf8'), '');
		assert.ok(new ProblemStore(path.dirname(first)).load(first));
		assert.ok(new ProblemStore(path.dirname(flat)).load(flat));
		get.dispose(); cph.dispose(); byContest = true; title = '河北科技师范学院训练赛';
	}
});

test('concurrent Get and CPH contest imports reject immediately and retry reuses the published source', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-oj-contest-concurrent-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const url = 'https://ac.nowcoder.com/acm/contest/5657/A', ref = adapters[2].resolve(url);
	const body = { ref, contestTitle: 'New title', title: 'A+B', bodies: [{ locale: 'en', sections: [] }], samples: [], limits: [], interactive: false };
	const payload = JSON.stringify({ name: 'A+B', group: 'NowCoder - Old title', url, timeLimit: 1000, memoryLimit: 256, interactive: false, tests: [], batch: { id: 'one', size: 1 }, input: { type: 'stdin' }, output: { type: 'stdout' }, testType: 'single' });
	let resume!: () => void, planned!: () => void;
	const shared: SourcePreparationApi = createSourceServiceFixture();
	const ready = new Promise<void>(resolve => { planned = resolve; });
	const cph = new ImportController({ workspaceFolders: () => [root], selectFolder: async () => assert.fail(), requestWorkspace: async () => assert.fail(), confirmReplacement: async () => false, showProblem: async () => { }, sources: async () => shared, resolveDestination: async () => {
		const target = browserImportTarget(url, () => directories, adapters, { root, byContest: true, contestTitle: 'Old title' });
		planned(); await new Promise<void>(resolve => { resume = resolve; }); return sourceTarget(target);
	} });
	let failOpen = true;
	const get = new OjImportController(adapters, { ...sharedHost(shared), folders: () => [root], directories: () => directories, byContest: () => true, open: async () => { if (failOpen) { throw new Error('view failed'); } } });
	const pending = cph.import(payload, url, browserImportTarget(url, () => directories, adapters));
	await ready;
	try { await assert.rejects(get.import(body), /busy|active|occupied|import/i); }
	finally { resume(); await pending; }
	await assert.rejects(get.import(body), /view failed/);
	failOpen = false;
	const imported = await get.import(body); assert.ok(imported);
	assert.strictEqual(fileURLToPath(imported.sourceUri), path.join(root, 'nowcoder', 'old title_5657', '5657_a.cpp'));
	assert.deepStrictEqual(fs.readdirSync(path.join(root, 'nowcoder')).sort(), ['.oj-connect', 'old title_5657']);
	get.dispose(); cph.dispose();
});
