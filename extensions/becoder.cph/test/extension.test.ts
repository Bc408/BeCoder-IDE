/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import { test } from 'node:test';
import { ProblemStore } from '../src/problemStore';
import { CphExecutionOptions } from '../src/execution';
import type { CphSampleProblem } from '../src/problem';
import { fileURLToPath, pathToFileURL } from 'url';
import type { SourceImportLease, SourcePreparationApi } from 'becoder-source';

test('extension command binds imports to trusted local workspace and disposes registrations', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-cph-host-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const commands = new Map<string, (...args: any[]) => any>();
	const opened: string[] = [];
	const revealed: string[] = [];
	const revealOptions: unknown[] = [];
	const layouts: unknown[] = [];
	const judgeFocusRequests: string[] = [];
	let focused = 'source';
	const delivered: unknown[] = [];
	const settings: Record<string, unknown> = {};
	const errors: string[] = [];
	let editorChange: (editor: unknown) => void = () => undefined;
	let documentClose: (document: any) => void = () => undefined;
	let provider: any;
	let edits = 0;
	let beforeOpen: (() => Promise<void>) | undefined, beforeReveal: (() => Promise<void>) | undefined, beforeEdit: (() => Promise<void>) | undefined, beforeLayout: (() => Promise<void>) | undefined;
	let initiallyDirty = false;
	let openedDocument: { isDirty: boolean; version: number } | undefined;
	const documents: any[] = [], visibleEditors: any[] = [];
	const snippets: string[] = [];
	const subscriptions: { dispose(): void }[] = [];
	const workspace = {
		textDocuments: documents,
		onDidCloseTextDocument: (listener: (document: any) => void) => { documentClose = listener; return { dispose() { } }; },
		getConfiguration: () => ({ get: (key: string, fallback: unknown) => settings[key] ?? fallback, inspect: (key: string) => ({ globalValue: settings[key] }) }),
		isTrusted: true,
		workspaceFolders: [{ uri: { scheme: 'file', fsPath: root } }],
		getWorkspaceFolder: () => ({ uri: { scheme: 'file', fsPath: root } }),
		onDidChangeTextDocument: () => ({ dispose() { } }),
		openTextDocument: async (uri: { fsPath: string }) => { opened.push(uri.fsPath); await beforeOpen?.(); const document = { uri, isDirty: initiallyDirty, isClosed: false, version: 1, getText: () => fs.readFileSync(uri.fsPath, 'utf8') }; documents.push(document); openedDocument = document; return document; }
	};
	const api = {
		workspace,
		extensions: { getExtension: (id: string) => { assert.strictEqual(id, 'becoder.becoder-setup'); return { activate: async () => ({ sources: shared }) }; } },
		EventEmitter: class {
			readonly event = () => undefined;
			fire(value: unknown) { delivered.push(value); }
			dispose() { }
		},
		commands: {
			registerCommand: (id: string, handler: (...args: any[]) => any) => {
				commands.set(id, handler);
				return { dispose: () => { commands.delete(id); } };
			},
			executeCommand: async (id: string, value?: unknown) => {
				if (id === '_becoder.ojConnect.prepareLayout' || id === '_becoder.ojConnect.readLayout') { layouts.push({ id, value }); await beforeLayout?.(); return { sourceColumn: 3, readingColumn: 2 }; }
				if (id === '_becoder.beacon.context') { return undefined; }
				assert.strictEqual(id, 'becoder.cph.judge.focus');
				judgeFocusRequests.push(id);
				if (!(value as { preserveFocus?: boolean })?.preserveFocus) { focused = 'judge'; }
				return undefined;
			}
		},
		window: {
			visibleTextEditors: visibleEditors,
			onDidChangeActiveTextEditor: (listener: (editor: unknown) => void) => { editorChange = listener; return { dispose() { } }; },
			registerWebviewViewProvider: (_id: string, value: unknown) => { provider = value; return { dispose() { } }; },
			showTextDocument: async (document: any, options: unknown) => { revealed.push(document.uri.fsPath); revealOptions.push(options); await beforeReveal?.(); const editor = { document, insertSnippet: async (snippet: { value: string }) => {
				edits++;
				snippets.push(snippet.value);
				document.version++; document.isDirty = true;
				await beforeEdit?.();
				return true;
			} }; visibleEditors.splice(0, visibleEditors.length, editor); return editor; },
			showErrorMessage: async (message: string) => { errors.push(message); },
			showWarningMessage: async () => undefined,
			showQuickPick: async () => assert.fail('a single root import must not prompt for a language'),
			showInformationMessage: async () => assert.fail('workspace already open')
		},
		Uri: { file: (fsPath: string) => ({ scheme: 'file', fsPath, toString: () => pathToFileURL(fsPath).href }), parse: (value: string) => ({ scheme: value.startsWith('file:') ? 'file' : 'https', fsPath: value.startsWith('file:') ? fileURLToPath(value) : value, toString: () => value }) },
		ViewColumn: { Beside: -2 },
		Position: class { constructor(public line: number, public character: number) { } },
		SnippetString: class { constructor(public value: string) { } },
		l10n: { t: (text: string) => text }
	};
	const entry = path.resolve(__dirname, '../src/extension.js');
	const nativeRequire = createRequire(entry);
	const exports: { activate?: (context: unknown) => unknown } = {};
	const wrapper = new vm.Script(`(function(require,exports){${fs.readFileSync(entry, 'utf8')}\n})`, { filename: entry }).runInThisContext();
	const mockRequire = (id: string): unknown => {
		if (id === 'vscode') { return api; }
		if (id === './judgeView') {
			const viewExports = {};
			const viewEntry = path.join(path.dirname(entry), id + '.js');
			new vm.Script(`(function(require,exports){${fs.readFileSync(viewEntry, 'utf8')}\n})`, { filename: viewEntry }).runInThisContext()(mockRequire, viewExports);
			return viewExports;
		}
		return nativeRequire(id);
	};
	wrapper(mockRequire, exports);
	const { createSourceServiceFixture } = require(path.resolve('extensions/becoder.setup/out-test/test/sourceServiceFixture.js'));
	const shared: SourcePreparationApi = createSourceServiceFixture({ api });
	const extension = exports.activate!({ subscriptions, extensionPath: path.resolve('extensions/becoder.cph'), globalStorageUri: { fsPath: path.join(root, 'storage') } }) as { inspectSourceAssociation(uri: string, phase: 'beforeCreate' | 'existing'): Promise<unknown>; readProblemAssociation?: (sourceUri: string) => Promise<{ url: string } | undefined>; acquireImportLease(folder: string): Promise<SourceImportLease>; importSamplesForSource(sourceUri: string, problem: CphSampleProblem, signal: AbortSignal, lease?: SourceImportLease): Promise<unknown> };
	t.after(() => subscriptions.forEach(disposable => disposable.dispose()));
	const importCommand = commands.get('_becoder.cph.importProblem')!;
	const command = async (...args: any[]) => {
		const requestId = args[3];
		if (requestId) { assert.strictEqual(await commands.get('_becoder.cph.beginBrowserImport')!(requestId), true); }
		try { return await importCommand(...args); }
		finally { if (requestId) { await commands.get('_becoder.cph.endBrowserImport')!(requestId); } }
	};
	const beginBrowserImport = commands.get('_becoder.cph.beginBrowserImport');
	assert.strictEqual(typeof beginBrowserImport, 'function', 'browser entry must reserve its actual root before parsing');
	assert.strictEqual(await beginBrowserImport!('early-browser'), true);
	await assert.rejects(extension.acquireImportLease(root), { code: 'busy' });
	await commands.get('_becoder.cph.endBrowserImport')!('early-browser');
	const url = 'https://codeforces.com/problemset/problem/1/A';
	const json = JSON.stringify({ name: 'A', group: 'CF', url, timeLimit: 1000, memoryLimit: 256, interactive: false,
		tests: [], input: { type: 'stdin' }, output: { type: 'stdout' }, testType: 'single', batch: { id: 'one', size: 1 } });
	workspace.isTrusted = false;
	await assert.rejects(beginBrowserImport!('untrusted'), /Trust this workspace/);
	await assert.rejects(command(json, url), /Trust this workspace/);
	await assert.rejects(extension.acquireImportLease(root));
	assert.deepStrictEqual(fs.readdirSync(root), []);
	workspace.isTrusted = true;
	await assert.rejects(importCommand(json, url, undefined, 'orphaned-request', { scope: undefined, trigger: 'import-cph' }), /no longer available/i);
	const releaseImport = await extension.acquireImportLease(root);
	await assert.rejects(extension.acquireImportLease(root), { code: 'busy' });
	await releaseImport.release();
	await assert.rejects(extension.acquireImportLease(path.dirname(root)));
	await assert.rejects(command({}, url), /Invalid problem/);
	await command(json, url);
	assert.strictEqual(opened.length, 1);
	assert.strictEqual(delivered.length, 1);
	assert.strictEqual(path.dirname(opened[0]), fs.realpathSync(root));
	assert.strictEqual(typeof extension.readProblemAssociation, 'function');
	await t.test('only an authorized exact record exposes a revision and URL to OJ', async () => {
		const uri = pathToFileURL(opened[0]).href;
		const store = new ProblemStore(path.dirname(opened[0])), snapshot = store.load(opened[0])!;
		assert.deepStrictEqual(await extension.inspectSourceAssociation(uri, 'existing'), { kind: 'valid', url, local: false, revision: snapshot.revision });
		await assert.rejects(extension.inspectSourceAssociation('https://example.com/problem', 'existing'), { code: 'unsafe-path' });
		const original = fs.readFileSync(snapshot.metadataPath);
		try {
			fs.writeFileSync(snapshot.metadataPath, '{');
			assert.deepStrictEqual(await extension.inspectSourceAssociation(uri, 'existing'), { kind: 'invalid' });
			await assert.rejects(command(json, url), /local CPH sample data is invalid/);
			await assert.rejects(extension.importSamplesForSource(uri, JSON.parse(json), new AbortController().signal), /local CPH sample data is invalid/);
			assert.strictEqual(fs.readFileSync(snapshot.metadataPath, 'utf8'), '{');
			assert.strictEqual(delivered.length, 1);
			assert.strictEqual(opened.length, 1);
		} finally { fs.writeFileSync(snapshot.metadataPath, original); }
	});
	const layoutsBeforeLoad = layouts.length;
	const judgeFocusBeforeImport = judgeFocusRequests.length;
	focused = 'source';
	beforeOpen = async () => { assert.strictEqual(layouts.length, layoutsBeforeLoad, 'load the source document before capturing current editor columns'); };
	try { await command(JSON.stringify({ ...JSON.parse(json), name: 'Browser Pair', url: 'https://example.com/pair' }), 'https://example.com/pair', undefined, 'paired-browser', { scope: undefined, trigger: 'import-cph' }, { readingGroupId: 7, statementOnLeft: true }); }
	finally { beforeOpen = undefined; }
	const expectedLayout = { sourceUri: require('url').pathToFileURL(opened.at(-1)!).href, readingGroupId: 7, statementOnLeft: true };
	assert.deepStrictEqual(layouts, [{ id: '_becoder.ojConnect.prepareLayout', value: expectedLayout }, { id: '_becoder.ojConnect.readLayout', value: expectedLayout }, { id: '_becoder.ojConnect.readLayout', value: expectedLayout }], 'source preparation owns layout writes and sample presentation only reads the prepared pair');
	assert.strictEqual(judgeFocusRequests.length, judgeFocusBeforeImport + 1, 'successful browser import shows the CPH sidebar while preserving source focus');
	assert.strictEqual(focused, 'source', 'showing browser import samples must preserve the prepared source focus');
	await commands.get('_becoder.cph.importSamplesForSource')!({ sourceUri: pathToFileURL(opened.at(-1)!).href, problem: { ...JSON.parse(json), url: 'https://example.com/pair', timeLimitMs: 1000, memoryLimitMiB: 256 } });
	assert.strictEqual(focused, 'source', 'statement sample import must also preserve the native snippet focus');
	await t.test('statement cancellation during child metadata admission prevents publication', async () => {
		const child = path.join(fs.realpathSync(root), 'cancelled-child'); fs.mkdirSync(child);
		const childSource = path.join(child, 'p1002.cpp'); fs.writeFileSync(childSource, '// keep');
		const leaseModule = nativeRequire('./workspaceLease') as typeof import('../src/workspaceLease');
		const acquire = leaseModule.acquireWorkspaceLease;
		let current = true;
		leaseModule.acquireWorkspaceLease = async folder => { const release = await acquire(folder); current = false; return release; };
		try {
			await assert.rejects(extension.importSamplesForSource(pathToFileURL(childSource).href, { ...JSON.parse(json), timeLimitMs: 1000, memoryLimitMiB: 256 }, new AbortController().signal, {
				root, assertCurrent: () => { if (!current) { throw new DOMException('Panel closed', 'AbortError'); } }, release: async () => assert.fail('the borrowed root belongs to the caller')
			}), { name: 'AbortError' });
			assert.deepStrictEqual(fs.readdirSync(path.join(child, '.cph')), [], 'a closed statement cannot publish samples after child admission');
			assert.strictEqual(fs.readFileSync(childSource, 'utf8'), '// keep');
		} finally { leaseModule.acquireWorkspaceLease = acquire; }
	});
	assert.deepStrictEqual(revealOptions.at(-1), { preview: false, viewColumn: 3, preserveFocus: true });
	assert.strictEqual((await extension.readProblemAssociation!('file://' + opened[0]))?.url, url, 'source URL is available without Beacon');
	workspace.isTrusted = false;
	assert.strictEqual(await extension.readProblemAssociation!('file://' + opened[0]), undefined);
	workspace.isTrusted = true;
	const local = path.join(root, 'local.cpp'); fs.writeFileSync(local, '');
	await new ProblemStore(root).createLocal(local);
	assert.strictEqual(await extension.readProblemAssociation!('file://' + local), undefined, 'local sample sets have no website to open');
	assert.strictEqual(await extension.readProblemAssociation!('https://example.com/problem'), undefined);
	settings['autoShowJudge'] = false;
	settings['becoder.templateEnabled'] = true;
	settings['becoder.template'] = { body: '// native template\n$0' };
	const next = { ...JSON.parse(json), name: 'B - Template', url: 'https://example.com/template' };
	await command(JSON.stringify(next), next.url);
	const source = path.join(fs.realpathSync(root), 'Template.cpp');
	assert.strictEqual(fs.readFileSync(source, 'utf8'), '', 'native insertion never actively saves the source');
	assert.deepStrictEqual(snippets, ['// native template\n$0']);
	await command(JSON.stringify(next), next.url);
	assert.strictEqual(snippets.length, 1, 'an existing source never receives the template');
	assert.strictEqual(errors.length, 0);
	editorChange({ document: { uri: { scheme: 'file', fsPath: source }, languageId: 'cpp' } });
	await new Promise(resolve => setImmediate(resolve));
	assert.strictEqual(provider.source, source, 'disabled auto-show still follows associated files');
	editorChange(undefined);
	await new Promise(resolve => setImmediate(resolve));
	assert.strictEqual(provider.source, source, 'CPH focus retains the source');
	editorChange({ document: { uri: { scheme: 'file', fsPath: path.join(root, 'notes.txt') }, languageId: 'plaintext' } });
	await new Promise(resolve => setImmediate(resolve));
	assert.strictEqual(provider.source, source, 'auxiliary editors retain the source');
	documentClose({ uri: { scheme: 'file', fsPath: source } });
	await new Promise(resolve => setImmediate(resolve));
	assert.strictEqual(provider.source, undefined, 'closing the associated source clears the panel');
	const unrelated = path.join(root, 'unrelated.cpp'); fs.writeFileSync(unrelated, '');
	editorChange({ document: { uri: { scheme: 'file', fsPath: unrelated }, languageId: 'cpp' } });
	await new Promise(resolve => setImmediate(resolve));
	assert.strictEqual(provider.source, undefined);

	for (const changed of ['edited and saved', 'initially dirty then saved'] as const) {
		await t.test(`browser import skips native snippet when its new source is ${changed} during layout`, async () => {
			const previousEdits = edits;
			initiallyDirty = changed === 'initially dirty then saved';
			beforeLayout = async () => {
				assert.ok(openedDocument);
				if (changed === 'edited and saved') { openedDocument.version++; }
				openedDocument.isDirty = false;
				fs.writeFileSync(opened.at(-1)!, '// user code\n$CURSOR_PLACEHOLDER');
			};
			const problem = { ...JSON.parse(json), name: changed, url: 'https://example.com/' + encodeURIComponent(changed) };
			try {
				await command(JSON.stringify(problem), problem.url, undefined, 'changed-' + changed, { scope: undefined, trigger: 'import-cph' }, { readingGroupId: 7, statementOnLeft: true });
				assert.strictEqual(edits, previousEdits);
				assert.strictEqual(fs.readFileSync(opened.at(-1)!, 'utf8'), '// user code\n$CURSOR_PLACEHOLDER');
			} finally { initiallyDirty = false; beforeLayout = undefined; }
		});
	}
	for (const phase of ['open', 'reveal', 'edit']) {
		await t.test('browser cancellation during delayed document ' + phase + ' prevents later focus and judge publication', async () => {
			let entered!: () => void, release!: () => void;
			const started = new Promise<void>(resolve => { entered = resolve; });
			const barrier = new Promise<void>(resolve => { release = resolve; });
			const hold = async () => { entered(); await barrier; };
			beforeOpen = phase === 'open' ? hold : undefined;
			beforeReveal = phase === 'reveal' ? hold : undefined;
			beforeEdit = phase === 'edit' ? hold : undefined;
			const previous = { delivered: delivered.length, revealed: revealed.length, edits, source: provider.source };
			const requestId = 'delayed-' + phase;
			const problem = { ...JSON.parse(json), name: 'Cancelled ' + phase, url: 'https://example.com/cancelled-' + phase };
			const pending = command(JSON.stringify(problem), problem.url, undefined, requestId, { scope: undefined, trigger: 'import-cph' });
			const cancelled = assert.rejects(pending, { name: 'AbortError' });
			await started;
			commands.get('_becoder.cph.cancelBrowserImport')!(requestId);
			release();
			try {
				await cancelled;
				assert.strictEqual(revealed.length, previous.revealed + (phase === 'open' ? 0 : 1), 'a cancelled document load must not initiate an editor reveal');
				assert.strictEqual(edits, previous.edits + (phase === 'edit' ? 1 : 0), 'a cancelled editor reveal must not initiate snippet insertion');
				assert.strictEqual(delivered.length, previous.delivered, 'cancelled imports must not publish their event');
				assert.strictEqual(provider.source, previous.source, 'the judge remains bound to its earlier source');
				assert.ok(fs.existsSync(opened.at(-1)!), 'the already imported source remains available');
			} finally { beforeOpen = undefined; beforeReveal = undefined; beforeEdit = undefined; }
		});
	}
	await t.test('browser import owns sample presentation while focusing the new source and closing the old source', async () => {
		await provider.openSource(source, false);
		const previousAutoShow = settings['autoShowJudge']; settings['autoShowJudge'] = true;
		const messages: any[] = [], previousFocusRequests = judgeFocusRequests.length;
		provider.view = { webview: { postMessage: async (message: unknown) => { messages.push(message); return true; } } };
		const problem = { ...JSON.parse(json), name: 'Owned Presentation', url: 'https://example.com/owned-presentation' };
		let focusedSource = '';
		beforeReveal = async () => {
			focusedSource = opened.at(-1)!;
			editorChange({ document: { uri: { scheme: 'file', fsPath: focusedSource }, languageId: 'cpp' } });
			documentClose({ uri: { scheme: 'file', fsPath: source } });
			await new Promise(resolve => setImmediate(resolve));
		};
		try {
			await command(JSON.stringify(problem), problem.url, undefined, 'owned-presentation', { scope: undefined, trigger: 'import-cph' }, { readingGroupId: 7, statementOnLeft: false });
			assert.strictEqual(provider.source, focusedSource);
			assert.strictEqual(provider.hasUnsavedEdits, false, 'the import cannot create its own pending sample-flush guard');
			assert.strictEqual(messages.some(message => message.command === 'requestSave'), false);
			assert.strictEqual(judgeFocusRequests.length, previousFocusRequests + 1);
		} finally { beforeReveal = undefined; provider.view = undefined; settings['autoShowJudge'] = previousAutoShow; }
	});
	await t.test('cancelling the final paired layout read cannot report browser import success', async () => {
		let entered!: () => void, release!: () => void;
		const started = new Promise<void>(resolve => { entered = resolve; });
		const barrier = new Promise<void>(resolve => { release = resolve; });
		const priorLayouts = layouts.length;
		beforeLayout = async () => { if (layouts.length === priorLayouts + 3) { entered(); await barrier; } };
		const problem = { ...JSON.parse(json), name: 'Final Reveal', url: 'https://example.com/final-reveal' };
		const pending = command(JSON.stringify(problem), problem.url, undefined, 'final-reveal', { scope: undefined, trigger: 'import-cph' }, { readingGroupId: 7, statementOnLeft: true });
		const cancelled = assert.rejects(pending, { name: 'AbortError' });
		await started;
		commands.get('_becoder.cph.cancelBrowserImport')!('final-reveal');
		release();
		try { await cancelled; } finally { beforeLayout = undefined; }
	});
	for (const disposable of subscriptions) { disposable.dispose(); }
	assert.strictEqual(commands.size, 0);
});

test('judge streams individual results, preserves other results through saves, and forwards shortcut drafts', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-cph-view-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const source = path.join(root, 'a.cpp'); fs.writeFileSync(source, '');
	const store = new ProblemStore(root);
	const local = await store.createLocal(source);
	const snapshot = await store.saveSamples(local, [{ id: 0, input: 'a', output: 'a' }, { id: 1, input: 'b', output: 'b' }]);
	const messages: any[] = [];
	const execution = { started: true, stdout: 'a', stderr: '', exitCode: 0, signal: null, timedOut: false, cancelled: false, outputLimitExceeded: false };
	const api = {
		workspace: { isTrusted: true, getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }), openTextDocument: async () => ({ save: async () => true }) },
		extensions: { getExtension: (id: string) => { assert.strictEqual(id, 'becoder.runner'); return { activate: async () => ({
			prepareCapturedCompilation: (source: string, output: string, session: string) => ({ compiler: 'shared-gcc', args: [source, output], environment: { TEMP: session } }),
			createInputSession: async (request: any) => ({ launch: { file: 'runner-owned-helper', args: [request.executable, request.inputPath] }, armStartupTimeout() {}, stop() {}, fail() {}, async result() { return { stopped: false }; }, async dispose() {} })
		}) }; } },
		commands: { executeCommand: async () => undefined },
		Uri: { file: (fsPath: string) => ({ fsPath }) },
		l10n: { t: (text: string) => text }
	};
	const entry = path.resolve(__dirname, '../src/judgeView.js');
	const nativeRequire = createRequire(entry);
	const exports: any = {};
	new vm.Script(`(function(require,exports){${fs.readFileSync(entry, 'utf8')}\n})`).runInThisContext()((id: string) => {
		if (id === 'vscode') { return api; }
		if (id === './execution') {
			return { CphExecutor: class {
				constructor(private readonly options: CphExecutionOptions) { }
				async judge(problem: any) {
					const plan = await this.options.prepareCompilation(source, 'private.exe', root);
					assert.strictEqual(plan.compiler, 'shared-gcc');
					assert.deepStrictEqual(plan.args, [source, 'private.exe']);
					const control = await this.options.createInputSession({ executable: 'private.exe', inputPath: 'input' }, { canResume: () => true, onFailure: () => assert.fail('No protocol runs in this view test.') });
					assert.deepStrictEqual(control.launch, { file: 'runner-owned-helper', args: ['private.exe', 'input'] });
					this.options.onCompileStarted?.(); this.options.onCompileFinished?.();
					const samples = problem.tests.map((_sample: unknown, index: number) => {
						this.options.onSampleStarted?.(index);
						this.options.onCheckerStarted?.();
						const result = { result: execution, verdict: 'passed' as const };
						this.options.onSampleFinished?.(index, result);
						return result;
					});
					assert.ok(messages.some(message => message.command === 'result'), 'results delivered before judge returns');
					assert.ok(messages.filter(message => message.command === 'result').every(message => message.result.time === undefined), 'missing durations must survive the host presentation');
					return { compile: execution, samples, error: 'Session cleanup failed.' };
				}
				cancel() { } dispose() { }
			} };
		}
		return nativeRequire(id);
	}, exports);
	const view = new exports.JudgeView({ extensionPath: root, globalStorageUri: { fsPath: root } });
	t.after(() => view.dispose());
	view.view = { webview: { postMessage: async (message: unknown) => { messages.push(message); return true; } } };
	await view.openSource(source, false);
	await view.receive({ command: 'run', revision: snapshot.revision, tests: snapshot.problem.tests });
	const latest = () => messages.filter(message => message.command === 'state').at(-1).state;
	assert.strictEqual(latest().cases.filter((item: any) => item.result?.pass).length, 2);
	assert.match(latest().message, /Session cleanup failed\./);
	const revision = latest().revision;
	await view.receive({ command: 'save', revision, tests: snapshot.problem.tests });
	await view.receive({ command: 'ready' });
	assert.strictEqual(latest().cases.filter((item: any) => item.result?.pass).length, 2);
	await view.receive({ command: 'run', id: 1, revision: latest().revision, tests: snapshot.problem.tests });
	assert.strictEqual(latest().cases.filter((item: any) => item.result?.pass).length, 2);
	assert.ok(messages.some(message => message.command === 'progress' && message.phase === 'checking' && message.id === 1));
	await view.receive({ command: 'dirty' });
	await view.runSource(source);
	assert.strictEqual(messages.at(-1).command, 'requestRun');
});

test('missing Runner input factory reports the localized dependency error', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-cph-input-api-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	let options!: CphExecutionOptions;
	let personalTime: number | undefined = 1234;
	const api = { workspace: { getConfiguration: () => ({ get: (key: string, fallback: unknown) => key === 'general.timeOut' ? 9999 : key === 'general.ignoreSTDERROR' ? false : fallback, inspect: () => ({ globalValue: personalTime, defaultValue: 3000, workspaceValue: 9999, workspaceFolderValue: 8888, globalLanguageValue: 7777 }) }) }, Uri: { file: (fsPath: string) => ({ fsPath }) }, extensions: { getExtension: () => ({ activate: async () => ({}) }) }, l10n: { t: (text: string) => text === 'BeCoder Runner input control is unavailable.' ? 'BeCoder Runner 输入控制服务不可用。' : text } };
	const entry = path.resolve(__dirname, '../src/judgeView.js');
	const nativeRequire = createRequire(entry);
	const exports: any = {};
	new vm.Script(`(function(require,exports){${fs.readFileSync(entry, 'utf8')}\n})`).runInThisContext()((id: string) => {
		if (id === 'vscode') { return api; }
		if (id === './execution') { return { CphExecutor: class { constructor(value: CphExecutionOptions) { options = value; } dispose() {} } }; }
		return nativeRequire(id);
	}, exports);
	const view = new exports.JudgeView({ extensionPath: root, globalStorageUri: { fsPath: root } });
	t.after(() => view.dispose());
	await assert.rejects(options.createInputSession({ executable: 'private.exe', inputPath: 'input' }, { canResume: () => true, onFailure() {} }), /BeCoder Runner 输入控制服务不可用/);
	assert.strictEqual(options.preferences!(path.join(root, 'a.cpp')).timeOut, 1234);
	assert.strictEqual(options.preferences!(path.join(root, 'a.cpp')).ignoreSTDERROR, false);
	personalTime = undefined;
	assert.strictEqual(options.preferences!(path.join(root, 'a.cpp')).timeOut, 3000);
});

test('stopping while the judge prepares prevents a queued run from reaching the executor', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-cph-stop-preparation-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const source = path.join(root, 'a.cpp'); fs.writeFileSync(source, '');
	const store = new ProblemStore(root);
	const local = await store.createLocal(source);
	const snapshot = await store.saveSamples(local, [{ id: 0, input: 'a', output: 'a' }]);
	const messages: any[] = [];
	let releaseRuntime!: () => void;
	let judgeCalls = 0;
	let cancelCalls = 0;
	const api = {
		workspace: { isTrusted: true, getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }), openTextDocument: async () => ({ save: async () => true }) },
		extensions: { getExtension: () => ({ activate: async () => ({}) }) },
		commands: { executeCommand: async (_id: string, operation: string) => {
			if (operation === 'beginRuntimeActivity') { return new Promise<string>(resolve => { releaseRuntime = () => resolve('runtime'); }); }
			return undefined;
		} },
		Uri: { file: (fsPath: string) => ({ fsPath }) },
		l10n: { t: (text: string) => text }
	};
	const entry = path.resolve(__dirname, '../src/judgeView.js');
	const nativeRequire = createRequire(entry);
	const exports: any = {};
	new vm.Script(`(function(require,exports){${fs.readFileSync(entry, 'utf8')}\n})`).runInThisContext()((id: string) => {
		if (id === 'vscode') { return api; }
		if (id === './execution') {
			return { CphExecutor: class {
				async judge() { judgeCalls++; throw new Error('executor must not start after prepare-phase stop'); }
				cancel() { cancelCalls++; }
				dispose() { }
			} };
		}
		return nativeRequire(id);
	}, exports);
	const view = new exports.JudgeView({ extensionPath: root, globalStorageUri: { fsPath: root } });
	t.after(() => view.dispose());
	view.view = { webview: { postMessage: async (message: unknown) => { messages.push(message); return true; } } };
	await view.openSource(source, false);
	const running = view.receive({ command: 'run', revision: snapshot.revision, tests: snapshot.problem.tests });
	await new Promise(resolve => setImmediate(resolve));
	await view.receive({ command: 'stop' });
	releaseRuntime();
	await running;
	assert.equal(cancelCalls, 1);
	assert.equal(judgeCalls, 0, 'stop during preparation must retire the request before execution');
	assert.ok(messages.some(message => message.command === 'failure'));
});
