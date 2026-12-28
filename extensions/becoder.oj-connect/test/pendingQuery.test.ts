/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { test, type TestContext } from 'node:test';
import type { ProblemDocument, ProblemRef, RecordRef, RecordSnapshot, SubmissionOutcome } from '../src/domain';
import type { SiteDirectories } from '../src/settings';
import type { RecordPresentation } from '../src/presentation';
import type { RecordCapture } from '../src/views/recordPanel';
import type { IBeaconCollectionScope, IBeaconRecordWrite } from 'becoder-beacon';
import { toBeaconVerdictRecord } from '../src/beaconRecords';
import type { ProblemActions } from '../src/views/problemPanel';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import type { StatementRead, StatementTranslationTicket, StatementVersion } from 'becoder-oj-connect';
import type { SourcePreparationApi } from 'becoder-source';

function deferred<T>() {
	let resolve!: (value: T) => void, reject!: (error: Error) => void;
	const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
	return { promise, resolve, reject };
}

test('continued receipt query adopts the record before publication settles', async t => {
	const publication = deferred<void>(), f = await fixture(t, true, { scope: { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'root', rootSelectionEpoch: 1 }, publication });
	let settled = false;
	const submitting = f.submit(); await f.settle(); f.notices[0].resolve(undefined); await submitting;
	const querying = f.query().then(() => { settled = true; });
	try {
		await f.settle(); f.queries[0].result.resolve(f.record('a'.repeat(24))); await f.settle();
		assert.strictEqual(f.previews[0].adopted.length, 1);
		assert.strictEqual(settled, true); assert.strictEqual(f.collections.size, 1);
		await f.query(); assert.strictEqual(f.queries.length, 1); assert.strictEqual(f.sentInputs.length, 1);
	} finally { publication.resolve(); await querying; await f.settle(); }
	assert.strictEqual(f.collections.size, 0); assert.strictEqual(f.captures.length, 1);
});

test('accepted verdict and scope are independent snapshots', async t => {
	const scope = { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'root', rootSelectionEpoch: 1 }, originalScope = { ...scope };
	const publication = deferred<void>(), f = await fixture(t, true, { scope, publication });
	const first = f.record('a'.repeat(24)).observed!.snapshot;
	const second = { ...f.record('b'.repeat(24)).observed!.snapshot, groups: [{ name: 'tests', rows: [['1', 'AC']] }] };
	const copy = structuredClone(second), changed = { ...copy, rawStatus: 'WA' }, capture = f.captureRecord(first);
	try {
		capture.accept(first); await f.settle();
		scope.root = 'C:/changed'; scope.rootSelectionEpoch = 2;
		capture.accept(second); capture.accept(structuredClone(copy));
		second.rawStatus = 'WA'; second.groups[0].rows[0][1] = 'WA'; Object.assign(second.ref.problem, { nativeId: '999' });
		capture.accept(changed);
		assert.deepStrictEqual(f.collectionEvents.filter(event => event.operation === 'begin').map(event => (event.input as { collectionScope: IBeaconCollectionScope }).collectionScope), [originalScope, originalScope, originalScope, originalScope]);
	} finally { publication.resolve(); await capture.finish(); }
	assert.strictEqual(f.captures.length, 3);
	assert.deepStrictEqual(f.captures[1], { record: toBeaconVerdictRecord(copy, 'file:///C:/practice/lanqiao/254.cpp', Date.parse(f.captures[1].record.observedAt)), collectionScope: originalScope });
	assert.deepStrictEqual(f.captures[2], { record: toBeaconVerdictRecord(changed, 'file:///C:/practice/lanqiao/254.cpp', Date.parse(f.captures[2].record.observedAt)), collectionScope: originalScope });
	const next = f.captureRecord(copy); next.accept(copy); await next.finish();
	assert.deepStrictEqual(f.captures.at(-1)!.collectionScope, scope);
	assert.strictEqual(f.collections.size, 0);
});

test('snapshot failure releases its registered collection without escaping accept', async t => {
	const f = await fixture(t, true, { scope: { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'root', rootSelectionEpoch: 1 } });
	const snapshot = Object.assign(f.record('a'.repeat(24)).observed!.snapshot, { uncloneable: () => undefined }), capture = f.captureRecord(snapshot);
	assert.doesNotThrow(() => capture.accept(snapshot));
	assert.strictEqual(f.collections.size, 1);
	await capture.finish();
	assert.strictEqual(f.collections.size, 0); assert.strictEqual(f.captures.length, 0); assert.strictEqual(f.warnings.length, 1);
	assert.deepStrictEqual(f.collectionEvents.map(event => event.operation), ['begin', 'end']);
});

async function fixture(t: TestContext, lanqiao = false, options: { scope?: IBeaconCollectionScope; scopeError?: boolean; importRoot?: string; confirmedSend?: boolean; release?: ReturnType<typeof deferred<void>>; failCapture?: boolean; captureError?: string; endError?: string; sourceUri?: string; sourcePath?: string; workspaceRoot?: string; directories?: Partial<SiteDirectories>; outside?: boolean; statementPublication?: ReturnType<typeof deferred<void>>; statementError?: string; publication?: ReturnType<typeof deferred<void>>; verification?: RecordSnapshot['sourceVerification']; association?: string; hasDraft?: boolean; recordState?: 'invalid' | 'unreadable' | 'local'; associationPending?: ReturnType<typeof deferred<{ url: string } | undefined>> } = {}) {
	const Module = require('module'), original = Module._load;
	const commands = new Map<string, (...args: any[]) => Promise<any>>();
	let problemActions!: ProblemActions;
	const imports: unknown[] = [];
	const inspections: { sourceUri: string; phase: 'beforeCreate' | 'existing' }[] = [];
	const notices: (ReturnType<typeof deferred<string | undefined>> & { message: string; actions: string[] })[] = [];
	const warnings: string[] = [], information: string[] = [];
	const errors: string[] = [], prepared: ProblemRef[] = [], sentInputs: unknown[] = [];
	const queries: { attemptId: string; result: ReturnType<typeof deferred<SubmissionOutcome>> }[] = [];
	const opened: { record: RecordRef; sourceUri: string }[] = [];
	const recordPresentations: RecordPresentation[] = [], previewPresentations: RecordPresentation[] = [];
	const recordLayouts: unknown[] = [], releasedLayouts: unknown[] = [];
	const reads: ReturnType<typeof deferred<ProblemDocument>>[] = [], shown: ProblemDocument[] = [], problemDisplayCollections: number[] = [];
	const problemPanels = new Map<string, object>();
	const problem = lanqiao ? { site: 'lanqiao' as const, nativeId: '254', url: 'https://www.lanqiao.cn/problems/254/learning/' } : { site: 'luogu' as const, nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' };
	const previews: { closed: boolean; adopted: RecordRef[]; layout?: unknown }[] = [];
	const captures: { record: IBeaconRecordWrite<'verdict'>; collectionScope: IBeaconCollectionScope }[] = [];
	const problemCaptures: { record: IBeaconRecordWrite<'problem'>; collectionScope: IBeaconCollectionScope }[] = [];
	const statements: ProblemDocument[] = [];
	const translationJobs: { ticket: StatementTranslationTicket; reject(error: Error): void }[] = [], translationRetries: string[] = [];
	const browsers: unknown[] = [], readTargets: unknown[] = [];
	const revealedSources: unknown[] = [];
	const readLayouts: unknown[] = [];
	const layouts: unknown[] = [], displayedLayouts: unknown[] = [], presentationOrder: string[] = [];
	let statementOnLeft = false, blockedSamples = false;
	const collections = new Set<string>(), collectionEvents: { operation: string; input: unknown }[] = [];
	let collectionId = 0;
	let captureRecord!: (ref: RecordRef, sourceUri: string, scope?: IBeaconCollectionScope, attemptId?: string) => RecordCapture;
	let attempts = 0, missingSource = false, failRecordOpen = false;
	const disposable = () => ({ dispose() { } });
	const sourcePath = options.sourcePath ?? (lanqiao ? 'C:/practice/lanqiao/254.cpp' : 'C:/practice/luogu/P1001.cpp');
	let sourceText = options.importRoot ? '' : 'int main() {}';
	const source = { uri: { scheme: 'file', fsPath: sourcePath, toString: () => options.sourceUri ?? (options.importRoot ? pathToFileURL(sourcePath).href : 'file:///' + sourcePath) }, languageId: 'cpp', version: 1, isDirty: false, isClosed: false, getText: () => sourceText };
	let beforeSourceLayout: ((document: typeof source) => void) | undefined;
	const openedDocuments = new Map<string, typeof source>();
	const visibleEditors: { document: typeof source; viewColumn: number }[] = [];
	const nativeSnippetCalls: { sourceUri: string; column: number; created: boolean }[] = [];
	const uri = (value: string) => ({ scheme: 'file', fsPath: fileURLToPath(value), toString: () => value });
	const record = (id: string): Extract<SubmissionOutcome, { kind: 'record' }> => {
		const ref = { problem, id, url: lanqiao ? 'https://www.lanqiao.cn/problems/254/submissions/' + id + '/' : 'https://www.luogu.com.cn/record/' + id };
		return { kind: 'record', record: ref, ...(lanqiao ? { observed: { attemptId: 'attempt-1', snapshot: { ref, phase: 'finished' as const, rawStatus: 'AC', sourceVerification: options.verification ?? 'matched' } } } : {}) };
	};
	const vscode = {
		extensions: { getExtension: (id: string) => ({ activate: async () => id === 'becoder.becoder-setup' ? { sources: shared } : {
			acquireImportLease: async (root: string) => ({ root, assertCurrent() { }, async release() { } }),
			importSamplesForSource: async (sourceUri: string, problem: unknown) => { presentationOrder.push('cph'); imports.push({ sourceUri, problem }); return true; },
			withoutSourceFollowing: async <T>(operation: () => Promise<T>) => operation(), assertImportAvailable: () => { if (blockedSamples) { throw new Error('unsaved-samples'); } },
			inspectSourceAssociation: async (sourceUri: string, phase: 'beforeCreate' | 'existing') => {
				inspections.push({ sourceUri, phase });
				if (options.recordState === 'invalid' || options.recordState === 'unreadable') { return { kind: options.recordState }; }
				const url = options.associationPending ? (await options.associationPending.promise)?.url : options.association;
				return url ? { kind: 'valid', url, local: options.recordState === 'local', revision: 'original' } : { kind: 'missing' };
			}
		} }) },
		Position: class { constructor(readonly line: number, readonly character: number) { } }, SnippetString: class { constructor(readonly value: string) { } },
		ConfigurationTarget: { Global: 1 },
		EventEmitter: class { event = disposable; fire() { } dispose() { } },
		l10n: { t: (value: string, ...args: string[]) => value.replace('{0}', args[0]) },
		Uri: { parse: uri, file: (fsPath: string) => ({ scheme: 'file', fsPath, toString: () => options.importRoot ? pathToFileURL(fsPath).href : 'file:///' + fsPath }) }, ViewColumn: { One: 1 },
		commands: {
			registerCommand: (id: string, action: (...args: any[]) => Promise<any>) => { commands.set(id, action); return disposable(); }, executeCommand: async (id: string, ...args: unknown[]) => {
				if (id === '_becoder.ojConnect.captureRecordLayout') { recordLayouts.push(args[0]); return 'record-' + recordLayouts.length; }
				if (id === '_becoder.ojConnect.releaseRecordLayout') { releasedLayouts.push(args[0]); return; }
				if (id === '_becoder.ojConnect.prepareLayout') {
					layouts.push(structuredClone(args[0])); presentationOrder.push('prepare');
					const value = args[0] as { sourceUri: string; statementOnLeft?: boolean }, sourceColumn = value.statementOnLeft ? 2 : 1;
					const document = value.sourceUri === source.uri.toString() ? source : openedDocuments.get(path.resolve(fileURLToPath(value.sourceUri))) ?? source;
					visibleEditors.splice(0, visibleEditors.length, { document, viewColumn: sourceColumn });
					beforeSourceLayout?.(document);
					return { sourceColumn, readingColumn: value.statementOnLeft ? 1 : 2 };
				}
				if (id === '_becoder.ojConnect.readLayout') {
					if (!layouts.length) { throw new Error('The source editor layout changed.'); }
					readLayouts.push(structuredClone(args[0])); presentationOrder.push('read-layout');
					const value = args[0] as { statementOnLeft?: boolean };
					return { sourceColumn: value.statementOnLeft ? 2 : 1, readingColumn: value.statementOnLeft ? 1 : 2 };
				}
				if (id === 'workbench.action.browser.open') { browsers.push(args[0]); return; }
				if (id === '_becoder.ojConnect.openBrowserForSource' || id === '_becoder.ojConnect.openSubmissionPage') { browsers.push(args[0]); return; }
				if (id === 'workbench.action.browser.open') { browsers.push(args[0]); return undefined; }
				if (id === '_becoder.ojConnect.statementCache') {
					if (args[0] === 'publishAcquired') { statements.push(structuredClone((args[1] as { document: ProblemDocument }).document)); await options.statementPublication?.promise; if (options.statementError) { throw new Error(options.statementError); } }
					if (args[0] === 'acquireTranslation') { const input = args[1] as { source: StatementRead; target: 'en' | 'zh-CN' }; return { id: 'ticket-' + (translationJobs.length + 1), source: input.source, targetLanguage: input.target }; }
					return undefined;
				}
				if (id === '_becoder.beacon.translateProblem') { return new Promise<StatementVersion>((_resolve, reject) => translationJobs.push({ ticket: args[0] as StatementTranslationTicket, reject })); }
				if (id === '_becoder.beacon.retryProblemTranslation') { translationRetries.push(String(args[0])); return; }
				if (id === '_becoder.beacon.cancelProblemTranslation') { translationJobs.find(job => job.ticket.id === args[0])?.reject(new Error('cancelled')); return; }
				if (id === '_becoder.beacon.context') {
					if (args[0] === 'captureCollectionScope') { if (options.scopeError) { throw new Error('scope capture unavailable'); } return options.scope; }
					if (args[0] === 'beginCollection') {
						collectionEvents.push({ operation: 'begin', input: structuredClone(args[1]) });
						if (!options.scope || options.outside) { return undefined; }
						const handle = 'collection-' + ++collectionId; collections.add(handle); return handle;
					}
					if (args[0] === 'endCollection') { const input = args[1] as { handle: string }; collectionEvents.push({ operation: 'end', input }); assert.ok(collections.delete(input.handle), 'release the owned collection exactly once'); if (options.endError) { throw new Error(options.endError); } return; }
					if (args[0] === 'captureVerdict' || args[0] === 'captureProblemRecord') {
						await options.publication?.promise;
						if (options.failCapture || options.captureError) { throw new Error(options.captureError ?? 'disk unavailable'); }
						if (args[0] === 'captureVerdict') { captures.push(structuredClone(args[1]) as typeof captures[number]); }
						else { problemCaptures.push(structuredClone(args[1]) as typeof problemCaptures[number]); }
					}
					return undefined;
				}
				if (id === '_becoder.cph.importSamplesForSource') { presentationOrder.push('cph'); if (blockedSamples) { throw new Error('unsaved-samples'); } imports.push(args[0]); return true; }
				if (id.endsWith('.prepare')) { prepared.push(args[0] as ProblemRef); return { handle: 'prepared', languages: [{ id: lanqiao ? 'cpp' : '27', family: 'cpp', label: lanqiao ? 'C++（g++17）' : 'C++' }], hasDraft: !!options.hasDraft }; }
				if (id.endsWith('.send')) { sentInputs.push(args[1]); attempts++; if (options.confirmedSend) { previews.at(-1)!.closed = true; return record('a'.repeat(24)); } return { kind: 'unconfirmed', problem: prepared.at(-1) ?? problem, attemptId: 'attempt-' + attempts, message: 'Connection lost' }; }
				if (id.endsWith('.release')) { await options.release?.promise; return; }
				if (id.endsWith('.reconcile')) { const result = deferred<SubmissionOutcome>(); queries.push({ attemptId: String(args[0]), result }); return result.promise; }
				if (id.endsWith('.readProblem')) { readTargets.push(args[0]); const result = deferred<ProblemDocument>(); reads.push(result); return result.promise; }
				if (id.endsWith('.loginSummary')) { return { site: id.includes('.luogu.') ? 'luogu' : 'atcoder', state: 'unknown' }; }
				return undefined;
			}
		},
		workspace: { get textDocuments() { return [source, ...openedDocuments.values()]; }, isTrusted: true, workspaceFolders: options.importRoot ? [{ uri: { scheme: 'file', fsPath: options.importRoot } }] : [], getWorkspaceFolder: () => options.workspaceRoot || options.importRoot ? { uri: { scheme: 'file', fsPath: options.workspaceRoot ?? options.importRoot } } : undefined, getConfiguration: () => ({ inspect: (key: string) => ({ globalValue: key === 'directories' ? options.directories : key === 'becoder.templateEnabled' ? true : key === 'becoder.template' ? { body: '// native template\n$0' } : undefined }), get: (key: string) => key === 'directories' ? options.directories : key === 'statementOnLeft' ? statementOnLeft : undefined, update: async () => { } }), onDidChangeConfiguration: () => ({ dispose() { } }), onDidGrantWorkspaceTrust: () => ({ dispose() { } }), openTextDocument: async (requested: ReturnType<typeof uri>) => {
			if (missingSource) { throw new Error('source-removed'); }
			if (!options.importRoot) { return source; }
			if (path.resolve(requested.fsPath) === path.resolve(sourcePath) && !source.isClosed) { return source; }
			const key = path.resolve(requested.fsPath), existing = openedDocuments.get(key);
			if (existing && !existing.isClosed) { return existing; }
			const contents = fs.readFileSync(requested.fsPath, 'utf8');
			const opened = { ...source, uri: requested, isClosed: false, languageId: path.extname(requested.fsPath).toLowerCase() === '.c' ? 'c' : 'cpp', getText: () => contents };
			openedDocuments.set(key, opened); return opened;
		} },
		window: {
			visibleTextEditors: visibleEditors,
			activeTextEditor: { document: source, viewColumn: 1 },
			registerWebviewViewProvider: disposable,
			createStatusBarItem: () => ({ show() { }, dispose() { } }),
			createOutputChannel: () => ({ appendLine() { }, dispose() { } }),
			showQuickPick: async (options: unknown[]) => options[0], showTextDocument: async (document: typeof source, options?: { viewColumn?: number }) => {
				const viewColumn = options?.viewColumn ?? 1;
				const editor = { document, viewColumn, insertSnippet: async () => { nativeSnippetCalls.push({ sourceUri: document.uri.toString(), column: viewColumn, created: true }); return true; } };
				visibleEditors.splice(0, visibleEditors.length, editor); return editor;
			},
			showWarningMessage: (message: string, ...actions: string[]) => { if (!actions.length) { warnings.push(message); return Promise.resolve(undefined); } const notice = Object.assign(deferred<string | undefined>(), { message, actions }); notices.push(notice); return notice.promise; },
			showErrorMessage: async (message: string) => { errors.push(message); return undefined; },
			showInformationMessage: async (message: string) => { information.push(message); return undefined; }
		}
	};
	const { createSourceServiceFixture } = require(path.resolve(__dirname, '../../../becoder.setup/out-test/test/sourceServiceFixture.js'));
	const shared: SourcePreparationApi = createSourceServiceFixture({ api: vscode });
	const extensionPath = require.resolve('../src/extension'), messagesPath = require.resolve('../src/messages'); delete require.cache[extensionPath]; delete require.cache[messagesPath];
	Module._load = function (id: string, ...args: unknown[]) {
		if (id === 'vscode') { return vscode; }
		if (id === './views/recordPanel') { return { RecordPanel: class {
			constructor(_context: unknown, _adapters: unknown, _link: unknown, _release: unknown, private queryPending: (outcome: Extract<SubmissionOutcome, { kind: 'unconfirmed' }>, sourceUri: string, adopt: (record: RecordRef) => void, isOpen: () => boolean, scope?: IBeaconCollectionScope, onPresentation?: (layout: unknown) => void) => () => Promise<void>, capture: typeof captureRecord) { captureRecord = capture; }
			async open(record: RecordRef, sourceUri: string, _scope: unknown, _attemptId: unknown, presentation: RecordPresentation) { if (failRecordOpen) { failRecordOpen = false; throw new Error('panel-open-failed'); } recordPresentations.push(presentation); opened.push({ record, sourceUri }); }
			dispose() { }
			beginEvaluation(_value: unknown, sourceUri: string, scope: IBeaconCollectionScope | undefined, presentation: RecordPresentation) {
				previewPresentations.push(presentation);
				const preview: typeof previews[number] = { closed: false, adopted: [] }; previews.push(preview);
				return { update() { }, finish: (outcome?: SubmissionOutcome) => {
					if (outcome?.kind === 'unconfirmed') { this.queryPending(outcome, sourceUri, record => { if (!preview.closed) { preview.adopted.push(record); } }, () => !preview.closed, scope, layout => { if (!preview.closed) { preview.layout = layout; } }); }
					return false;
				} };
			}
		} }; }
		if (id === './views/problemPanel') { return { ProblemPanel: class {
			constructor(_context: unknown, private actions: ProblemActions) { problemActions = actions; }
			captureRequest(problem?: ProblemRef) {
				const entries = new Map(problemPanels);
				return (current = problem) => !current || !entries.has(current.url) || problemPanels.get(current.url) === entries.get(current.url);
			}
			async open(document: ProblemDocument, sourceUri: string, _source: unknown, current: () => boolean, presentation: Parameters<NonNullable<ProblemActions['preparePresentation']>>[1]) {
				const layout = await this.actions.preparePresentation?.(sourceUri, presentation);
				if (!current()) { return; }
				if (!problemPanels.has(document.ref.url)) { problemPanels.set(document.ref.url, {}); }
				presentationOrder.push('problem'); displayedLayouts.push(layout); problemDisplayCollections.push(collections.size); shown.push(document);
			}
			updateLanguages() { } updateLanguage() { } refreshLanguages() { } refreshPreferences() { } dispose() { problemPanels.clear(); }
		} }; }
		return original.call(this, id, ...args);
	};
	const subscriptions: { dispose(): void }[] = [];
	const extension = require('../src/extension'); const api = await extension.activate({ subscriptions, globalState: { get: () => undefined, update: async () => { } } });
	t.after(async () => { await extension.deactivate(); subscriptions.forEach(value => value.dispose()); Module._load = original; delete require.cache[extensionPath]; delete require.cache[messagesPath]; });
	return {
		queries, opened, recordPresentations, previewPresentations, recordLayouts, releasedLayouts, notices, warnings, information, errors, prepared, sentInputs, previews, captures, problemCaptures, collections, collectionEvents, imports, inspections, statements, api, nativeSnippetCalls,
		captureRecord: (snapshot: RecordSnapshot, attemptId?: string, sourceUri = source.uri.toString()) => captureRecord(snapshot.ref, sourceUri, options.scopeError ? undefined : options.scope, attemptId),
		importCph: (document: ProblemDocument) => problemActions.importCph(document, () => { }),
		resolveSource: (document: ProblemDocument) => problemActions.resolveSource!(document, () => { }),
		importResolvedCph: async (document: ProblemDocument) => {
			await problemActions.importCph(document, () => { });
			return (await problemActions.resolveSource(document, () => { })).uri.toString();
		},
		beginGet: (requestId: string) => commands.get('_becoder.ojConnect.beginBrowserGet')!(requestId),
		endGet: (requestId: string) => commands.get('_becoder.ojConnect.endBrowserGet')!(requestId),
		setFolders: (folders: string[]) => { vscode.workspace.workspaceFolders = folders.map(fsPath => ({ uri: { scheme: 'file', fsPath } })); },
		setTrusted: (trusted: boolean) => { vscode.workspace.isTrusted = trusted; },
		translate: (source: StatementRead, signal: AbortSignal) => problemActions.translateStatement!(source, 'zh-CN', signal, () => { }),
		retryTranslation: (source: StatementRead, signal: AbortSignal) => (problemActions.retryTranslation as (ref: ProblemRef, target: 'zh-CN', signal: AbortSignal) => Promise<void>)(source.ref, 'zh-CN', signal),
		translationJobs, translationRetries,
		submitProblem: (document: ProblemDocument) => problemActions.submit(async () => source as unknown as import('vscode').TextDocument, document),
		importBrowser: (document: ProblemDocument, presentation?: unknown) => commands.get('_becoder.ojConnect.importFromBrowser')!(document, undefined, undefined, undefined, presentation),
		removeSource: () => { missingSource = true; },
		failRecordOpen: () => { failRecordOpen = true; },
		closePreview: (index = previews.length - 1) => { previews[index].closed = true; },
		reads, shown, browsers, readTargets, revealedSources, problemDisplayCollections, showProblem: () => commands.get('becoder.ojConnect.showProblem')!(),
		closeProblem: () => { problemPanels.clear(); },
		closeSource: () => { source.isClosed = true; },
		focusOtherSource: () => { vscode.window.activeTextEditor = { document: { ...source }, viewColumn: 1 }; },
		layouts, readLayouts, displayedLayouts, presentationOrder, setStatementOnLeft: (value: boolean) => { statementOnLeft = value; },
		setSourceInitiallyDirty: () => { source.isDirty = true; },
		setBeforeSourceLayout: (callback: (document: { isDirty: boolean; version: number }) => void) => { beforeSourceLayout = callback; },
		blockSamples: () => { blockedSamples = true; },
		editSource: (text: string) => { sourceText = text; source.version++; },
		dispose: () => subscriptions.forEach(value => value.dispose()),
		problemDocument: (title: string): ProblemDocument => ({ ref: problem, title, interactive: false, bodies: [{ locale: 'zh-CN', sections: [{ format: 'markdown', content: title }] }], samples: [], limits: [], languages: [] }),
		submit: () => commands.get('becoder.ojConnect.submit')!(),
		query: () => commands.get('becoder.ojConnect.continueQuery')!(),
		settle: () => new Promise<void>(resolve => setImmediate(resolve)),
		record
	};
}

for (const extension of ['c', 'cpp', 'cc', 'cxx']) {
		test(`browser CPH naming leaves existing .${extension} source lookup to the shared service`, async t => {
		const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oj-browser-cph-target-')));
		t.after(() => fs.rmSync(root, { recursive: true, force: true }));
		const folder = path.join(root, 'luogu'); fs.mkdirSync(folder);
		const source = path.join(folder, 'p1001.' + extension); fs.writeFileSync(source, 'user solution');
		const f = await fixture(t, false, { importRoot: root });
		const target = f.api.resolveImportTarget('https://www.luogu.com.cn/problem/P1001', '{}', root, { byContest: false, directories: { luogu: 'luogu', atcoder: 'atcoder', codeforces: 'codeforces', nowcoder: 'nowcoder', lanqiao: 'lanqiao' } }, new AbortController().signal, () => { });
		assert.deepStrictEqual(target, { directories: ['luogu'], stem: 'p1001' });
		assert.deepStrictEqual(fs.readdirSync(folder), [path.basename(source)]); assert.strictEqual(fs.readFileSync(source, 'utf8'), 'user solution');
	});
}

test('browser CPH target returns naming data without selecting an ambiguous source', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oj-browser-cph-ambiguous-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const folder = path.join(root, 'codeforces', 'cf_4'); fs.mkdirSync(folder, { recursive: true });
	fs.writeFileSync(path.join(folder, '4_a.c'), 'C'); fs.writeFileSync(path.join(folder, '4_a.cpp'), 'C++');
	const f = await fixture(t, false, { importRoot: root });
	assert.deepStrictEqual(f.api.resolveImportTarget('https://codeforces.com/contest/4/problem/A', '{}', root, { byContest: true, directories: { luogu: 'luogu', atcoder: 'atcoder', codeforces: 'codeforces', nowcoder: 'nowcoder', lanqiao: 'lanqiao' } }, new AbortController().signal, () => { }), { directories: ['codeforces', 'cf_4'], stem: '4_a' });
	assert.deepStrictEqual(fs.readdirSync(folder).sort(), ['4_a.c', '4_a.cpp']);
});

test('translation retry retains its exact request when another panel starts the same target from revised source', async t => {
	const f = await fixture(t);
	const ref = { site: 'luogu' as const, nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' };
	const source: StatementRead = { ref, version: { title: 'Original', language: 'en', origin: 'site', sections: [{ format: 'markdown', content: 'First source' }] }, samples: [], limits: [], interactive: false };
	const revised: StatementRead = { ...source, version: { ...source.version, sections: [{ format: 'markdown', content: 'Revised source' }] } };
	const oldRequest = new AbortController(), newRequest = new AbortController();
	const oldTranslation = f.translate(source, oldRequest.signal), oldRejected = assert.rejects(oldTranslation);
	await f.settle();
	const newTranslation = f.translate(revised, newRequest.signal), newRejected = assert.rejects(newTranslation);
	await f.settle();
	try {
		assert.strictEqual(f.translationJobs.length, 2);
		await f.retryTranslation(source, oldRequest.signal);
		assert.deepStrictEqual(f.translationRetries, ['ticket-1'], 'the old panel must never resume the new revision');
		oldRequest.abort(); await oldRejected;
		await f.retryTranslation(revised, newRequest.signal);
		assert.deepStrictEqual(f.translationRetries, ['ticket-1', 'ticket-2'], 'old cleanup must retain the new request');
		await f.retryTranslation(source, oldRequest.signal);
		assert.deepStrictEqual(f.translationRetries, ['ticket-1', 'ticket-2'], 'a cancelled request cannot retry');
	} finally { oldRequest.abort(); newRequest.abort(); await Promise.all([oldRejected, newRejected]); }
});

test('shortcut uses the actual workspace site before a colliding contest folder', async t => {
	const f = await fixture(t, false, { sourcePath: 'C:/workspace/atcoder/abc386/abc386_a.cpp', workspaceRoot: 'C:/workspace', directories: { codeforces: 'abc386' } });
	const ref = { site: 'atcoder', nativeId: 'abc386/abc386_a', url: 'https://atcoder.jp/contests/abc386/tasks/abc386_a' };
	const opening = f.showProblem(); await f.settle();
	assert.deepStrictEqual(f.readTargets, [ref]);
	f.reads[0].resolve({ ...f.problemDocument('A'), ref: { ...ref, site: 'atcoder' } }); await opening;
});

test('shortcut captures the side and prepares a reading group before statement open', async t => {
	const f = await fixture(t);
	f.setStatementOnLeft(true);
	const opening = f.showProblem(); await f.settle();
	f.setStatementOnLeft(false);
	f.reads[0].resolve(f.problemDocument('statement')); await opening;
	assert.deepStrictEqual(f.layouts, [{ sourceUri: 'file:///C:/practice/luogu/P1001.cpp', statementOnLeft: true }]);
	assert.deepStrictEqual(f.readLayouts, [{ sourceUri: 'file:///C:/practice/luogu/P1001.cpp', statementOnLeft: true }]);
	assert.deepStrictEqual(f.displayedLayouts, [{ sourceColumn: 2, readingColumn: 1 }]);
	assert.ok(f.presentationOrder.indexOf('read-layout') < f.presentationOrder.indexOf('problem'));
});

test('browser Get prepares the originating reading pair before showing the imported source', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-browser-pair-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const f = await fixture(t, false, { importRoot: root });
	await f.importBrowser(f.problemDocument('Get'), { readingGroupId: 7, statementOnLeft: true });
	assert.strictEqual(f.layouts.length, 1);
	assert.deepStrictEqual(f.layouts[0], { sourceUri: pathToFileURL(path.join(root, 'luogu', 'p1001.cpp')).href, readingGroupId: 7, statementOnLeft: true });
	assert.strictEqual(f.presentationOrder[0], 'prepare', 'a premature source show would hide the retained browser');
	assert.strictEqual(f.displayedLayouts.length, 1);
});

test('Get command without a folder offers guidance and ends without reading or creating a source', async t => {
	const f = await fixture(t);
	assert.strictEqual(await f.beginGet('without-folder'), false);
	assert.deepStrictEqual(f.information, ['Open a folder before importing a problem.']);
	assert.deepStrictEqual(f.readTargets, []); assert.deepStrictEqual(f.imports, []); assert.deepStrictEqual(f.layouts, []);
});

test('Get command rejects untrusted and multiple-folder windows before importing', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-get-preconditions-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const f = await fixture(t, false, { importRoot: root });
	f.setTrusted(false); await assert.rejects(f.beginGet('untrusted'), /trust/i);
	f.setTrusted(true); f.setFolders([root, path.join(root, 'another')]);
	await assert.rejects(f.beginGet('multi-root'), /single|folder/i);
	assert.deepStrictEqual(fs.readdirSync(root), []); assert.deepStrictEqual(f.readTargets, []); assert.deepStrictEqual(f.layouts, []);
});

test('Get preflight ignores CPH draft state while its explicit sample import remains blocked', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-get-cph-independent-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const f = await fixture(t, false, { importRoot: root }); f.blockSamples();
	assert.strictEqual(await f.beginGet('get-during-cph-draft'), true); await f.endGet('get-during-cph-draft');
		await assert.rejects(f.importCph(f.problemDocument('Samples')), /unsaved-samples/);
	assert.deepStrictEqual(fs.readdirSync(root), []); assert.deepStrictEqual(f.imports, []);
});

test('statement actions and Get refuse ambiguous sources before reading any associations', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oj-ambiguous-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const folder = path.join(root, 'luogu'); fs.mkdirSync(folder);
	const sourcePath = path.join(folder, 'p1001.cpp');
	fs.writeFileSync(sourcePath, 'C++'); fs.writeFileSync(path.join(folder, 'p1001.c'), 'C');
	const f = await fixture(t, false, { importRoot: root, sourcePath, association: 'https://www.luogu.com.cn/problem/P1001' });
	const problem = f.problemDocument('P1001');
	await assert.rejects(f.importBrowser(problem), /Multiple .* sources/);
	await assert.rejects(f.importCph(problem), /source-ambiguous/);
	await assert.rejects(f.resolveSource(problem), /source-ambiguous/);
	assert.deepStrictEqual(f.inspections, []);
	assert.deepStrictEqual([f.layouts.length, f.imports.length, f.prepared.length, f.sentInputs.length], [0, 0, 0, 0]);
	f.editSource('int main() { return 0; }'); f.setSourceInitiallyDirty();
	const submitting = f.submit(); await f.settle(); f.notices[0]?.resolve(undefined); await submitting;
	assert.deepStrictEqual(f.inspections, Array(2).fill({ sourceUri: pathToFileURL(sourcePath).href, phase: 'existing' }));
	assert.strictEqual(f.sentInputs.length, 1, 'the shortcut uses the current document');
	assert.strictEqual((f.sentInputs[0] as { source: string }).source, 'int main() { return 0; }');
	assert.strictEqual(fs.readFileSync(sourcePath, 'utf8'), 'C++');
});

test('an orphan official conflict stops Get and statement import before source creation', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oj-orphan-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const sourcePath = path.join(root, 'luogu', 'p1001.cpp');
	fs.mkdirSync(path.dirname(sourcePath));
	const f = await fixture(t, false, { importRoot: root, association: 'https://www.luogu.com.cn/problem/P1002' });
	const problem = f.problemDocument('P1001');
	await assert.rejects(f.importBrowser(problem), /conflict|different problem/i);
	await assert.rejects(f.importCph(problem), /source-conflict/);
	assert.deepStrictEqual(f.inspections, Array(2).fill({ sourceUri: pathToFileURL(sourcePath).href, phase: 'beforeCreate' }));
	assert.strictEqual(fs.existsSync(sourcePath), false);
	assert.deepStrictEqual([f.layouts.length, f.imports.length, f.nativeSnippetCalls.length], [0, 0, 0]);
});

for (const state of ['invalid', 'unreadable'] as const) {
	test('an ' + state + ' record permits independent Get and view but stops sample writes and both submissions', async t => {
		const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oj-bad-record-')));
		t.after(() => fs.rmSync(root, { recursive: true, force: true }));
		const sourcePath = path.join(root, 'luogu', 'p1001.cpp');
		fs.mkdirSync(path.dirname(sourcePath));
		const f = await fixture(t, false, { importRoot: root, sourcePath, recordState: state });
		const problem = f.problemDocument('P1001');
		await assert.rejects(f.importCph(problem), /cph-(invalid|unreadable)/);
		assert.strictEqual(fs.existsSync(sourcePath), false);
		await f.importBrowser(problem);
		assert.deepStrictEqual(f.inspections.map(x => x.phase), ['beforeCreate', 'beforeCreate', 'existing', 'existing']);
		assert.strictEqual(f.shown.length, 1);
		const viewing = f.showProblem(); await f.settle(); f.reads[0].resolve(problem); await viewing;
		assert.strictEqual(f.shown.length, 2);
		await assert.rejects(f.importCph(problem), /cph-(invalid|unreadable)/);
		for (const action of [() => f.resolveSource(problem), () => f.submitProblem(problem)]) {
			await assert.rejects(action(), { delivery: 'not-sent', message: 'oj-connect-cph-' + state });
		}
		await f.submit();
		assert.match(f.errors[0], /^No code was submitted: .*CPH/);
		assert.deepStrictEqual([f.imports.length, f.prepared.length, f.sentInputs.length], [0, 0, 0]);
	});
}

test('a changed association during statement loading prevents display and collection', async t => {
	const options = { association: 'https://www.luogu.com.cn/problem/P1001', scope: { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'root', rootSelectionEpoch: 1 } };
	const f = await fixture(t, false, options);
	const reading = f.showProblem(); await f.settle();
	options.association = 'https://www.luogu.com.cn/problem/P1002';
	f.reads[0].resolve(f.problemDocument('P1001')); await reading;
	assert.deepStrictEqual([f.shown.length, f.problemCaptures.length, f.statements.length, f.browsers.length], [0, 0, 0, 0]);
	assert.match(f.errors[0], /conflict/i);
});

test('a damaged record without an independent identity does not open a guessed problem', async t => {
	const f = await fixture(t, false, { sourcePath: 'C:/practice/solution.cpp', recordState: 'invalid' });
	await f.showProblem();
	assert.match(f.errors[0], /CPH.*damaged/);
	assert.deepStrictEqual([f.reads.length, f.browsers.length, f.shown.length], [0, 0, 0]);
});

test('a CPH-only link does not block Get or prove a conflict, but cannot authorize replacement or submission', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oj-other-site-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const sourcePath = path.join(root, 'luogu', 'p1001.cpp');
	const f = await fixture(t, false, { importRoot: root, sourcePath, association: 'https://www.acwing.com/problem/content/1/' });
	const problem = f.problemDocument('P1001');
	await f.importBrowser(problem);
	assert.strictEqual(f.shown.length, 1);
	await assert.rejects(f.importCph(problem), /oj-connect-cph-unknown/);
	await assert.rejects(f.resolveSource(problem), { delivery: 'not-sent', message: /cannot submit/ });
	assert.deepStrictEqual([f.imports.length, f.prepared.length, f.sentInputs.length], [0, 0, 0]);
});

test('a local CPH path leaves official identity to the source filename', async t => {
	const sourcePath = 'C:/practice/luogu/P1001.cpp';
	const f = await fixture(t, false, { sourcePath, association: sourcePath, recordState: 'local' });
	const viewing = f.showProblem(); await f.settle(); f.reads[0].resolve(f.problemDocument('P1001')); await viewing;
	const submitting = f.submit(); await f.settle(); f.notices[0]?.resolve(undefined); await submitting;
	assert.strictEqual(f.shown.length, 1); assert.strictEqual(f.sentInputs.length, 1);
	assert.deepStrictEqual(f.errors, []); assert.deepStrictEqual(f.browsers, []);
});

test('actual panel source resolution reports missing source without writes and creates only on explicit import', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-panel-source-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const sourcePath = path.join(root, 'luogu', 'p1001.cpp'), f = await fixture(t, false, { importRoot: root, sourcePath });
	await assert.rejects(f.resolveSource(f.problemDocument('P1001')), /source-missing/);
	assert.deepStrictEqual(fs.readdirSync(root), []);
	await f.importCph(f.problemDocument('P1001'));
	const source = await f.resolveSource(f.problemDocument('P1001'));
	assert.strictEqual(source.uri.fsPath, sourcePath); assert.strictEqual(fs.existsSync(sourcePath), true);
	assert.deepStrictEqual(fs.readdirSync(root), ['luogu']); assert.deepStrictEqual(fs.readdirSync(path.dirname(sourcePath)), ['p1001.cpp']);
	f.closeSource(); fs.writeFileSync(sourcePath, '// disk after close');
	const reopened = await f.resolveSource(f.problemDocument('P1001'));
	assert.notStrictEqual(reopened, source); assert.strictEqual(reopened.isClosed, false); assert.strictEqual(reopened.getText(), '// disk after close');
	assert.deepStrictEqual(f.prepared, []); assert.strictEqual(f.layouts.length, 1);
});

test('structured statement sample import prepares its pair and ends focused on its original source', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-sample-layout-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const f = await fixture(t, false, { importRoot: root });
	f.setStatementOnLeft(true);
	const layout = await f.importCph(f.problemDocument('Samples'));
	assert.deepStrictEqual(f.layouts, [{ sourceUri: pathToFileURL(path.join(root, 'luogu', 'p1001.cpp')).href, statementOnLeft: true }]);
	assert.deepStrictEqual(layout, { sourceColumn: 2, readingColumn: 1 });
	assert.deepStrictEqual(f.presentationOrder, ['prepare', 'cph', 'read-layout'], 'shared preparation completes before samples use its source');
	assert.deepStrictEqual(f.revealedSources, [], 'the extension must not reuse a numeric source column after native group moves');
});

for (const action of ['get', 'panel-cph'] as const) {
	test(`${action} initializes the cursor only for its newly created source in the prepared column`, async t => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-template-cursor-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
		const f = await fixture(t, false, { importRoot: root }); f.setStatementOnLeft(true);
		const document = f.problemDocument('A - B - C');
		const first = action === 'get' ? (await f.importBrowser(document)).sourceUri : await f.importResolvedCph(document);
		assert.deepStrictEqual(f.nativeSnippetCalls, [{ sourceUri: first, column: 2, created: true }]);
		if (action === 'get') { assert.deepStrictEqual(f.imports, []); }
		if (action === 'get') { await f.importBrowser(document); } else { await f.importResolvedCph(document); }
		assert.strictEqual(f.nativeSnippetCalls.length, 1, 'a reused source never enters cursor initialization');
		assert.deepStrictEqual(f.revealedSources, [], 'snippet initialization uses the prepared editor without refocusing');
	});
	for (const changed of ['edited and saved', 'initially dirty then saved'] as const) {
		test(`${action} keeps cursor initialization ineligible after the new source is ${changed} during layout`, async t => {
			const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-template-edited-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
			const f = await fixture(t, false, { importRoot: root });
			if (changed === 'initially dirty then saved') { f.setSourceInitiallyDirty(); }
			f.setBeforeSourceLayout(document => { if (changed === 'edited and saved') { document.version++; } document.isDirty = false; });
			const document = f.problemDocument('Edited source');
			if (action === 'get') { await f.importBrowser(document); } else { await f.importResolvedCph(document); }
			assert.deepStrictEqual(f.nativeSnippetCalls, [], 'saving must not restore permission to initialize a user-modified document');
		});
	}
}

test('structured sample refusal preserves the existing editor layout before any source focus', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-sample-refusal-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const f = await fixture(t, false, { importRoot: root }); f.blockSamples();
	await assert.rejects(f.importCph(f.problemDocument('Samples')), /unsaved-samples/);
	assert.deepStrictEqual(f.layouts, []);
	assert.deepStrictEqual(f.revealedSources, []);
});

test('capture precedes asynchronous source checks and survives a later source and side change', async t => {
	const associationPending = deferred<{ url: string } | undefined>();
	const f = await fixture(t, true, { associationPending });
	const submitting = f.submit(); await f.settle();
	assert.deepStrictEqual(f.recordLayouts, [{ sourceUri: 'file:///C:/practice/lanqiao/254.cpp', statementOnLeft: false }]);
	assert.strictEqual(f.sentInputs.length, 0);
	f.focusOtherSource(); f.setStatementOnLeft(true); associationPending.resolve(undefined);
	await f.settle(); f.notices[0].resolve(undefined); await submitting;
	assert.strictEqual(await f.previewPresentations[0].recordLayout, 'record-1');
	assert.strictEqual(f.previewPresentations[0].statementOnLeft, false);
	assert.deepStrictEqual(f.releasedLayouts, ['record-1']);
	assert.deepStrictEqual(f.layouts, [], 'no active source preparation on a submission');
});

test('explicit continue query repositions its owning pending preview using the current side preference', async t => {
	const f = await fixture(t, true);
	const submitting = f.submit(); await f.settle();
	f.notices[0].resolve(undefined); await submitting;
	f.setStatementOnLeft(true);
	const querying = f.query(); await f.settle();
	assert.deepStrictEqual(f.layouts.at(-1), { sourceUri: 'file:///C:/practice/lanqiao/254.cpp', statementOnLeft: true });
	assert.deepStrictEqual(f.previews[0].layout, { sourceColumn: 2, readingColumn: 1 });
	f.queries[0].result.resolve(f.record('6aff1ff717e87398a15a4abf')); await querying;
});

test('an explicit query retains its side preference while reconciling a closed preview', async t => {
	const f = await fixture(t, true);
	const submitting = f.submit(); await f.settle(); f.notices[0].resolve(undefined); await submitting;
	f.previews[0].closed = true;
	const querying = f.query(); await f.settle();
	assert.deepStrictEqual(f.layouts, [], 'a closed preview must not refocus the editor before a receipt exists');
	f.setStatementOnLeft(true);
	f.queries[0].result.resolve(f.record('6aff1ff717e87398a15a4abf')); await querying;
	assert.strictEqual(f.recordPresentations[0].statementOnLeft, false, 'changing the setting while waiting applies only to the next explicit action');
	assert.strictEqual(await f.recordPresentations[0].recordLayout, 'record-2', 'a receipt uses the query capture, not the expired submission capture');
	assert.deepStrictEqual(f.releasedLayouts, ['record-1', 'record-2']);
	assert.deepStrictEqual(f.layouts, []);
});

test('draft confirmation rechecks the exact source before sending', async t => {
	for (const change of ['conflict', 'untrusted', 'other root'] as const) {
		await t.test(change, async child => {
			const options = { hasDraft: true, association: 'https://www.luogu.com.cn/problem/P1001', workspaceRoot: 'C:/workspace' };
			const f = await fixture(child, false, options);
			const submitting = f.submit(); await f.settle();
			assert.match(f.notices[0].message, /Replace the code/);
			if (change === 'conflict') { options.association = 'https://www.luogu.com.cn/problem/P1002'; }
			if (change === 'untrusted') { f.setTrusted(false); }
			if (change === 'other root') { options.workspaceRoot = 'C:/other'; }
			f.notices[0].resolve('Replace Webpage Draft'); await f.settle();
			f.notices[1]?.resolve(undefined); await submitting;
			assert.deepStrictEqual(f.sentInputs, []);
			assert.match(f.errors[0], /^No code was submitted:/);
		});
	}
});

test('Get rejects a newly conflicting association after layout and before opening the statement', async t => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oj-layout-')));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const sourcePath = path.join(root, 'luogu', 'p1001.cpp');
	fs.mkdirSync(path.dirname(sourcePath)); fs.writeFileSync(sourcePath, 'keep this solution');
	const options = { importRoot: root, sourcePath, association: 'https://www.luogu.com.cn/problem/P1001' };
	const f = await fixture(t, false, options);
	f.setBeforeSourceLayout(() => { options.association = 'https://www.luogu.com.cn/problem/P1002'; });
	await assert.rejects(f.importBrowser(f.problemDocument('P1001')), /conflict|different problem/i);
	assert.deepStrictEqual([f.shown.length, f.problemCaptures.length, f.imports.length], [0, 0, 0]);
	assert.strictEqual(fs.readFileSync(sourcePath, 'utf8'), 'keep this solution');
});

test('submit shortcut confirms the matching saved association and keeps the original source snapshot during lookup', async t => {
	const associationPending = deferred<{ url: string } | undefined>();
	const f = await fixture(t, false, { associationPending });
	const submitting = f.submit(); await f.settle();
	f.editSource('changed during association lookup');
	associationPending.resolve({ url: 'https://www.luogu.com.cn/problem/P1001' }); await f.settle();
	assert.deepStrictEqual(f.prepared, [{ site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }]);
	assert.strictEqual((f.sentInputs[0] as { source: string }).source, 'int main() {}');
	f.notices[0].resolve(undefined); await submitting;
});

test('unsupported saved submission associations never fall back to a misleading source filename', async t => {
	for (const association of ['https://www.acwing.com/problem/content/1/', 'https://user:secret@www.luogu.com.cn/problem/P1002', 'not a URL']) {
		await t.test(association, async child => {
			const f = await fixture(child, false, { association });
			const submitting = f.submit(); await f.settle();
			assert.deepStrictEqual(f.prepared, []);
			assert.deepStrictEqual(f.sentInputs, []);
			assert.strictEqual(f.errors.length, 1);
			await submitting;
		});
	}
});

test('explicit statement submission rejects a conflicting saved source association before preparing or sending', async t => {
	const f = await fixture(t, false, { association: 'https://www.luogu.com.cn/problem/P1002' });
	const submitting = f.submitProblem(f.problemDocument('P1001'));
	const rejected = assert.rejects(submitting, /oj-connect-source-conflict/);
	await f.settle();
	f.notices[0]?.resolve(undefined);
	await rejected;
	assert.deepStrictEqual(f.recordLayouts, [{ sourceUri: undefined, statementOnLeft: false }]);
	assert.deepStrictEqual(f.releasedLayouts, ['record-1'], 'a refused submission retires its placement');
	assert.deepStrictEqual(f.prepared, []);
	assert.deepStrictEqual(f.sentInputs, []);
});

test('shortcut opens a CPH-only imported problem in the integrated browser without a model or statement read', async t => {
	const url = 'https://www.acwing.com/problem/content/1/';
	const f = await fixture(t, false, { association: url });
	const opening = f.showProblem(); await f.settle();
	assert.deepStrictEqual(f.browsers, [{ sourceUri: 'file:///C:/practice/luogu/P1001.cpp', url, statementOnLeft: false }]);
	assert.deepStrictEqual(f.reads, []);
	await opening;
});

test('look and submit shortcuts reject a saved CPH URL conflicting with the source filename', async t => {
	const ref = { site: 'nowcoder' as const, nativeId: 'contest/5657/A', url: 'https://ac.nowcoder.com/acm/contest/5657/A' };
	const f = await fixture(t, false, { association: ref.url });
	await f.showProblem(); await f.submit();
	assert.deepStrictEqual(f.readTargets, []); assert.deepStrictEqual(f.prepared, []); assert.deepStrictEqual(f.sentInputs, []);
	assert.deepStrictEqual(f.shown, []); assert.deepStrictEqual(f.browsers, []);
	assert.strictEqual(f.errors.length, 2);
	assert.ok(f.errors.every(message => /conflict/i.test(message)));
	assert.match(f.errors[1], /^No code was submitted:/);
});

test('shortcut opens an explicitly unsupported statement in the browser and retains source content', async t => {
	const url = 'https://ac.nowcoder.com/acm/contest/5657/A';
	const sourcePath = 'C:/practice/nowcoder/5657_a.cpp';
	const f = await fixture(t, false, { association: url, sourcePath });
	const opening = f.showProblem(); await f.settle();
	f.reads[0].reject(new Error('nowcoder-unsupported-contest')); await opening;
	assert.deepStrictEqual(f.browsers, [{ sourceUri: 'file:///' + sourcePath, url, statementOnLeft: false }]);
	assert.deepStrictEqual(f.shown, []);
});

test('shortcut opens a source-provided unsupported statement language in the browser', async t => {
	const f = await fixture(t);
	const opening = f.showProblem(); await f.settle();
	f.reads[0].reject(new Error('statement-language-unavailable')); await f.settle();
	assert.deepStrictEqual(f.browsers, [{ sourceUri: 'file:///C:/practice/luogu/P1001.cpp', url: 'https://www.luogu.com.cn/problem/P1001', statementOnLeft: false }]);
	assert.deepStrictEqual(f.notices, []); await opening;
});

test('shortcut temporary failure offers browser recovery only after the user chooses it', async t => {
	const f = await fixture(t);
	const opening = f.showProblem(); await f.settle();
	f.reads[0].reject(new Error('Connection lost')); await f.settle();
	assert.strictEqual(f.notices.length, 1);
	assert.deepStrictEqual(f.browsers, []);
	f.notices[0].resolve('Open in Integrated Browser'); await opening;
	assert.deepStrictEqual(f.browsers, [{ sourceUri: 'file:///C:/practice/luogu/P1001.cpp', url: 'https://www.luogu.com.cn/problem/P1001', statementOnLeft: false }]);
});

test('shortcut closing a source prevents a late association from opening a browser', async t => {
	const associationPending = deferred<{ url: string } | undefined>();
	const f = await fixture(t, false, { associationPending });
	const opening = f.showProblem(); await f.settle(); f.closeSource();
	associationPending.resolve({ url: 'https://www.acwing.com/problem/content/1/' }); await f.settle();
	assert.deepStrictEqual(f.browsers, []); assert.deepStrictEqual(f.reads, []);
	assert.deepStrictEqual(f.revealedSources, [], 'the closed source must not be reopened');
	assert.deepStrictEqual(f.shown, []); await opening;
});

test('shortcut browser recovery from an older failure cannot replace a newer successful request', async t => {
	const f = await fixture(t);
	const first = f.showProblem(); await f.settle();
	f.reads[0].reject(new Error('Connection lost')); await f.settle();
	assert.strictEqual(f.notices.length, 1);
	const second = f.showProblem(); await f.settle();
	f.reads[1].resolve(f.problemDocument('current')); await second;
	f.notices[0].resolve('Open in Integrated Browser'); await first;
	assert.deepStrictEqual(f.browsers, []);
	assert.deepStrictEqual(f.shown.map(document => document.title), ['current']);
});

test('shortcut closing a source while its statement loads prevents late publication', async t => {
	const f = await fixture(t);
	const opening = f.showProblem(); await f.settle(); f.closeSource();
	f.reads[0].resolve(f.problemDocument('late')); await opening;
	assert.deepStrictEqual(f.shown, []); assert.deepStrictEqual(f.statements, []);
});

test('shortcut statement completion cannot steal focus after another source becomes active', async t => {
	const f = await fixture(t);
	const opening = f.showProblem(); await f.settle();
	f.focusOtherSource(); f.reads[0].resolve(f.problemDocument('loaded')); await opening;
	assert.deepStrictEqual(f.revealedSources, [], 'the newer source keeps editor focus');
	assert.deepStrictEqual(f.browsers, []); assert.deepStrictEqual(f.shown, []);
});

test('Get publishes the application statement without a Beacon root while model reads and sample import stay read only', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-cache-readonly-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const f = await fixture(t, false, { importRoot: root }), document = f.problemDocument('A+B');
	const getting = f.showProblem(); await f.settle(); f.reads[0].resolve(document); await getting;
	assert.deepStrictEqual(f.statements, [document]); assert.deepStrictEqual(f.problemCaptures, []);
	await f.importCph(document);
	const fetching = f.api.readBeaconProblem(document.ref, new AbortController().signal); await f.settle(); f.reads[1].resolve(document); await fetching;
	assert.strictEqual(f.statements.length, 1);
});

test('Get registers behavior collection before a slow application cache write', async t => {
	const statementPublication = deferred<void>(), publication = deferred<void>();
	const f = await fixture(t, false, { scope: { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'root', rootSelectionEpoch: 1 }, statementPublication, publication });
	const getting = f.showProblem(); await f.settle(); f.reads[0].resolve(f.problemDocument('A+B')); await f.settle();
	const active = f.collections.size;
	statementPublication.resolve(); publication.resolve(); await getting;
	assert.strictEqual(active, 1, 'behavior collection must cover the entire pending publication');
	assert.strictEqual(f.collections.size, 0);
});

test('Get distinguishes an uncertain cache publication from a definite save failure while keeping the statement', async t => {
	for (const statementError of ['statement-cache-publication-uncertain', 'statement-cache-write-failed']) {
		const f = await fixture(t, false, { statementError }), document = f.problemDocument('A+B');
		const getting = f.showProblem(); await f.settle(); f.reads[0].resolve(document); await getting;
		assert.deepStrictEqual(f.shown, [document]);
		assert.deepStrictEqual(f.warnings, [statementError === 'statement-cache-publication-uncertain'
			? 'The problem was opened, but its statement cache save could not be confirmed. Reopen the problem to check before trying again.'
			: 'The problem was opened, but its statement could not be saved to the application cache.']);
	}
});

for (const scopeError of [false, true]) {
	for (const action of ['get', 'import-cph', 'import-browser', 'submit-final']) {
		test(`OJ scope capture ${scopeError ? 'failure' : 'undefined'} preserves ${action} with one action notification`, async t => {
			const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-scope-'));
			t.after(() => fs.rmSync(root, { recursive: true, force: true }));
			const f = await fixture(t, true, { scopeError, importRoot: root, confirmedSend: true });
			if (action === 'submit-final') { f.editSource('int main() {}'); }
			for (const count of [1, 2]) {
				const document = f.problemDocument('A+B');
				if (action === 'get') {
					const reading = f.showProblem(); await f.settle();
					if (scopeError) { assert.equal(f.warnings[count - 1], 'Beacon could not prepare this activity context. The requested OJ action will continue.'); }
					f.reads[count - 1].resolve(document); await reading; assert.equal(f.shown.length, count);
				}
				if (action === 'import-cph') { await f.importCph(document); assert.equal(f.imports.length, count); }
				if (action === 'import-browser') { const imported = await f.importBrowser(document); assert.equal(fs.existsSync(fileURLToPath(imported.sourceUri)), true); assert.equal(f.shown.length, count); }
				if (action === 'submit-final') {
					await f.submit();
					const snapshot = f.record('a'.repeat(24)).observed!.snapshot, capture = f.captureRecord(snapshot, 'attempt-1');
					capture.accept({ ...snapshot, phase: 'judging' }); capture.accept(snapshot); capture.accept(snapshot); await capture.finish();
					assert.equal(f.previews.length, count); assert.equal(f.notices.length, 0); assert.equal(f.queries.length, 0);
				}
				assert.equal(f.warnings.length, scopeError ? count : 0);
			}
			if (scopeError) { assert.equal(f.warnings[0], 'Beacon could not prepare this activity context. The requested OJ action will continue.'); }
			assert.deepStrictEqual(f.captures, []); assert.deepStrictEqual(f.problemCaptures, []); assert.equal(f.collections.size, 0);
		});
	}
}

test('a completed verdict begins collection synchronously and releases only after publication', async t => {
	const scope = { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'root', rootSelectionEpoch: 1 };
	const publication = deferred<void>(), f = await fixture(t, true, { scope, publication });
	const snapshot = f.record('a'.repeat(24)).observed!.snapshot, capture = f.captureRecord(snapshot);
	capture.accept({ ...snapshot, phase: 'queued' }); capture.accept({ ...snapshot, phase: 'judging' });
	assert.strictEqual(f.collections.size, 0, 'remote judging has no record ready to publish');
	capture.accept(snapshot);
	assert.strictEqual(f.collections.size, 1, 'accept registers before its asynchronous publication tail');
	assert.deepStrictEqual(f.collectionEvents[0], { operation: 'begin', input: { collectionScope: scope, source: 'C:\\practice\\lanqiao\\254.cpp' } });
	await f.settle(); assert.strictEqual(f.captures.length, 0); assert.strictEqual(f.collections.size, 1);
	publication.resolve(); await capture.finish();
	assert.strictEqual(f.captures.length, 1); assert.strictEqual(f.collections.size, 0);
	assert.deepStrictEqual(f.collectionEvents.map(event => event.operation), ['begin', 'end']);
});

test('verdict adaptation failure is covered and reported once without escaping accept', async t => {
	const f = await fixture(t, true, { scope: { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'root', rootSelectionEpoch: 1 } });
	const snapshot = f.record('a'.repeat(24)).observed!.snapshot;
	const capture = f.captureRecord(snapshot, 'bad-uri', 'file:///C:/practice/%invalid.cpp');
	assert.doesNotThrow(() => capture.accept(snapshot));
	assert.strictEqual(f.collections.size, 1);
	assert.doesNotThrow(() => capture.accept(structuredClone(snapshot)));
	assert.strictEqual(f.collections.size, 2, 'every registered duplicate must release even after the first adaptation fails');
	await capture.finish();
	assert.strictEqual(f.collections.size, 0); assert.deepStrictEqual(f.captures, []);
	assert.deepStrictEqual(f.collectionEvents.map(event => event.operation), ['begin', 'begin', 'end', 'end']);
	assert.strictEqual(f.warnings.length, 1); assert.match(f.warnings[0], /submission.*Beacon.*context/i);
});

for (const [captureError, expected] of [['beacon-record-publication-uncertain', /could not confirm.*saved/i], ['beacon-run-record-too-large', /capacity limit/i], ['disk unavailable', /could not save/i]] as const) {
	test('verdict publication reports ' + captureError + ' once and releases collection', async t => {
		const f = await fixture(t, true, { scope: { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'root', rootSelectionEpoch: 1 }, captureError });
		const snapshot = f.record('a'.repeat(24)).observed!.snapshot, capture = f.captureRecord(snapshot);
		capture.accept(snapshot); capture.accept(structuredClone(snapshot)); await capture.finish();
		assert.strictEqual(f.collections.size, 0); assert.deepStrictEqual(f.captures, []);
		assert.deepStrictEqual(f.collectionEvents.map(event => event.operation), ['begin', 'begin', 'end', 'end']);
		assert.strictEqual(f.warnings.length, 1); assert.match(f.warnings[0], expected);
		if (captureError === 'beacon-record-publication-uncertain') { assert.doesNotMatch(f.warnings[0], /could not save|not saved/i); }
	});
}

for (const outside of [false, true]) {
	test('verdict skips intentionally ineligible collection ' + (outside ? 'outside root' : 'without root'), async t => {
		const scope = outside ? { slot: 'chosen', root: 'C:/elsewhere', workspaceIdentity: 'root', rootSelectionEpoch: 1 } : undefined;
		const f = await fixture(t, true, { scope, outside, failCapture: true });
		const snapshot = f.record('a'.repeat(24)).observed!.snapshot, capture = f.captureRecord(snapshot);
		capture.accept(snapshot); await capture.finish();
		assert.deepStrictEqual(f.captures, []); assert.deepStrictEqual(f.warnings, []); assert.strictEqual(f.collections.size, 0);
		assert.deepStrictEqual(f.collectionEvents, outside ? [{ operation: 'begin', input: { collectionScope: scope, source: 'C:\\practice\\lanqiao\\254.cpp' } }] : []);
	});
}

test('a final verdict without a local source preserves null path under the original scope', async t => {
	const scope = { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'root', rootSelectionEpoch: 1 };
	const f = await fixture(t, true, { scope });
	const snapshot = f.record('a'.repeat(24)).observed!.snapshot, capture = f.captureRecord(snapshot, 'source-unavailable', '');
	capture.accept(snapshot); await capture.finish();
	assert.deepStrictEqual(f.collectionEvents[0], { operation: 'begin', input: { collectionScope: scope } });
	assert.strictEqual(f.captures.length, 1); assert.strictEqual(f.captures[0].record.filePath, null);
	assert.strictEqual(f.collections.size, 0); assert.deepStrictEqual(f.warnings, []);
});

test('duplicate final observations release all collection handles and publish once', async t => {
	const publication = deferred<void>(), f = await fixture(t, true, { scope: { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'root', rootSelectionEpoch: 1 }, publication });
	const snapshot = f.record('a'.repeat(24)).observed!.snapshot, capture = f.captureRecord(snapshot);
	capture.accept(snapshot); capture.accept(structuredClone(snapshot));
	assert.strictEqual(f.collections.size, 2);
	await f.settle(); assert.strictEqual(f.captures.length, 0); assert.strictEqual(f.collections.size, 2);
	publication.resolve(); await capture.finish();
	assert.strictEqual(f.captures.length, 1); assert.strictEqual(f.collections.size, 0); assert.deepStrictEqual(f.warnings, []);
	assert.deepStrictEqual(f.collectionEvents.map(event => event.operation), ['begin', 'begin', 'end', 'end']);
	assert.notStrictEqual((f.collectionEvents[2].input as { handle: string }).handle, (f.collectionEvents[3].input as { handle: string }).handle);
});

test('completed problem publication holds collection through the save and preserves opened content', async t => {
	const scope = { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'root', rootSelectionEpoch: 1 };
	const publication = deferred<void>(), f = await fixture(t, false, { scope, publication });
	const reading = f.showProblem(); await f.settle(); assert.strictEqual(f.collections.size, 0);
	f.reads[0].resolve(f.problemDocument('A+B')); await f.settle();
	assert.strictEqual(f.collections.size, 1); assert.deepStrictEqual(f.shown.map(document => document.title), ['A+B']);
	assert.deepStrictEqual(f.problemDisplayCollections, [1], 'collection starts before displaying the acquired problem');
	publication.resolve(); await reading;
	assert.strictEqual(f.collections.size, 0); assert.strictEqual(f.problemCaptures.length, 1); assert.deepStrictEqual(f.warnings, []);
});

test('a successful publication with an unconfirmed lifecycle end reports uncertainty without appending again', async t => {
	const f = await fixture(t, true, { scope: { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'root', rootSelectionEpoch: 1 }, endError: 'connection closed' });
	const snapshot = f.record('a'.repeat(24)).observed!.snapshot, capture = f.captureRecord(snapshot);
	capture.accept(snapshot); capture.accept(structuredClone(snapshot)); await capture.finish();
	assert.strictEqual(f.captures.length, 1); assert.strictEqual(f.collections.size, 0);
	assert.strictEqual(f.warnings.length, 1); assert.match(f.warnings[0], /could not confirm.*saved/i);
	assert.doesNotMatch(f.warnings[0], /could not save|not saved/i);
});

test('problem adaptation failures finish their collection and preserve the displayed problem', async t => {
	const f = await fixture(t, false, { scope: { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'root', rootSelectionEpoch: 1 }, sourceUri: 'file:///C:/practice/%invalid.cpp' });
	const reading = f.showProblem(); await f.settle(); f.reads[0].resolve(f.problemDocument('A+B')); await reading;
	assert.deepStrictEqual(f.collectionEvents.map(event => event.operation), ['begin', 'end']);
	assert.strictEqual(f.collections.size, 0); assert.deepStrictEqual(f.problemCaptures, []);
	assert.deepStrictEqual(f.shown.map(document => document.title), ['A+B']);
	assert.strictEqual(f.warnings.length, 1); assert.match(f.warnings[0], /problem.*Beacon.*context/i);
});

for (const hasScope of [false, true]) {
	test('mismatch warns once across native observations and panel polls ' + (hasScope ? 'with collection scope' : 'without a Beacon root'), async t => {
		const scope = hasScope ? { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'root', rootSelectionEpoch: 1 } : undefined;
		const f = await fixture(t, true, { scope, confirmedSend: true, verification: 'mismatch' });
		await f.submit();
		assert.strictEqual(f.warnings.length, 1, 'the native receipt reports mismatch even if its preview closed');
		assert.match(f.warnings[0], /source mismatch/i);
		const snapshot = f.record('a'.repeat(24)).observed!.snapshot;
		const panel = f.captureRecord(snapshot, 'attempt-1');
		panel.accept({ ...snapshot, phase: 'judging' }); panel.accept(snapshot); panel.accept(structuredClone(snapshot));
		await panel.finish();
		assert.strictEqual(f.warnings.length, 1, 'polls and the panel share the original attempt notification');
		assert.deepStrictEqual(f.captures, [], 'rejected observations never reach Store, so cannot replace an old record');
		const next = f.captureRecord(snapshot, 'attempt-2'); next.accept(snapshot); await next.finish();
		assert.strictEqual(f.warnings.length, 2, 'an independent observation may report its own mismatch');
		const other = f.record('b'.repeat(24)).observed!.snapshot;
		const otherPanel = f.captureRecord(other, 'attempt-2'); otherPanel.accept(other); await otherPanel.finish();
		assert.strictEqual(f.warnings.length, 3, 'a distinct record is not hidden by the same attempt key');
	});
}

test('all other final verification states publish normally after a rejected mismatch', async t => {
	const scope = { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'root', rootSelectionEpoch: 1 };
	const f = await fixture(t, true, { scope });
	const snapshot = { ...f.record('a'.repeat(24)).observed!.snapshot, sourceVerification: 'mismatch' as const };
	const capture = f.captureRecord(snapshot, 'attempt-1'); capture.accept(snapshot); await capture.finish();
	assert.strictEqual(f.captures.length, 0);
	for (const sourceVerification of ['matched', 'not-checked', 'unavailable'] as const) {
		capture.accept({ ...snapshot, phase: 'judging', sourceVerification });
		capture.accept({ ...snapshot, sourceVerification }); await capture.finish();
	}
	assert.deepStrictEqual(f.captures.map(value => value.record.submission.sourceVerification), ['matched', 'not-checked', 'unavailable']);
	assert.strictEqual(f.warnings.length, 1, 'mismatch is a normal skip and never turns into a storage failure');
});

test('a new verdict observation is published after the previous record has left the recent queue', async t => {
	const f = await fixture(t, true, { scope: { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'root', rootSelectionEpoch: 1 } });
	const first = f.record('1'.repeat(24)).observed!.snapshot;
	const original = f.captureRecord(first);
	original.accept(first); original.accept(structuredClone(first)); await original.finish();
	assert.strictEqual(f.captures.length, 1, 'one observation delivers its terminal result once');
	for (let index = 2; index <= 21; index++) {
		const snapshot = f.record(index.toString().padStart(24, '0')).observed!.snapshot;
		const capture = f.captureRecord(snapshot); capture.accept(snapshot); await capture.finish();
	}
	const revisited = f.captureRecord(first); revisited.accept(structuredClone(first)); await revisited.finish();
	assert.strictEqual(f.captures.length, 22, 'a later independent observation must enter the queue again');
	assert.strictEqual(f.captures.at(-1)!.record.submission.id, first.ref.id);
});

test('a closed preview still publishes the native receipt with its original collection scope', async t => {
	const scope = { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'original-root', rootSelectionEpoch: 1 };
	const f = await fixture(t, true, { scope, confirmedSend: true });
	await f.submit();
	assert.strictEqual(f.captures.length, 1);
	assert.deepStrictEqual(f.captures[0], { record: toBeaconVerdictRecord(f.record('a'.repeat(24)).observed!.snapshot, 'file:///C:/practice/lanqiao/254.cpp', Date.parse(f.captures[0].record.observedAt)), collectionScope: scope });
	assert.deepStrictEqual(f.opened, []);
	assert.deepStrictEqual(f.queries, []);
});

test('failed native receipt storage cannot reopen a closed preview or query again', async t => {
	const f = await fixture(t, true, { scope: { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'root', rootSelectionEpoch: 1 }, confirmedSend: true, failCapture: true });
	await f.submit();
	assert.deepStrictEqual(f.captures, []);
	assert.deepStrictEqual(f.opened, []);
	assert.deepStrictEqual(f.queries, []);
});

test('a query closed during reconciliation publishes its already acquired snapshot under the original scope', async t => {
	const scope = { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'original-root', rootSelectionEpoch: 1 };
	const options = { scope };
	const f = await fixture(t, true, options);
	const submitting = f.submit(); await f.settle(); f.notices[0].resolve(undefined); await submitting;
	const query = f.query(); await f.settle(); f.previews[0].closed = true;
	options.scope = { ...scope, workspaceIdentity: 'new-root', rootSelectionEpoch: 2 };
	f.queries[0].result.resolve(f.record('b'.repeat(24))); await query;
	assert.strictEqual(f.captures.length, 1);
	assert.deepStrictEqual(f.captures[0].collectionScope, scope);
	assert.deepStrictEqual(f.opened, []);
	assert.strictEqual(f.queries.length, 1);
});

test('a confirmed receipt for a closed preview still opens after its source is removed without another query or send', async t => {
	const f = await fixture(t);
	const submitting = f.submit(); await f.settle(); f.notices[0].resolve(undefined); await submitting;
	f.closePreview(); f.removeSource();
	const query = f.query(); await f.settle(); f.queries[0].result.resolve(f.record('33')); await query;
	assert.deepStrictEqual(f.opened.map(value => value.record.id), ['33']);
	await f.query();
	assert.deepStrictEqual(f.queries.map(value => value.attemptId), ['attempt-1']);
});

test('a failed record panel can retry the confirmed receipt without reconciling or resending', async t => {
	const f = await fixture(t);
	const submitting = f.submit(); await f.settle(); f.notices[0].resolve(undefined); await submitting;
	f.closePreview(); f.failRecordOpen();
	const query = f.query(); await f.settle(); f.queries[0].result.resolve(f.record('44')); await query;
	await f.query();
	assert.deepStrictEqual(f.opened.map(value => value.record.id), ['44']);
	assert.deepStrictEqual(f.queries.map(value => value.attemptId), ['attempt-1']);
});

test('a later problem read owns the panel when responses complete in reverse order', async t => {
	const f = await fixture(t);
	const first = f.showProblem(); await f.settle();
	const second = f.showProblem(); await f.settle();
	f.reads[1].resolve(f.problemDocument('new')); await second;
	f.reads[0].resolve(f.problemDocument('old')); await first;
	assert.deepStrictEqual(f.shown.map(value => value.title), ['new']);
});

test('disposing the extension drops a late problem read', async t => {
	const f = await fixture(t);
	const read = f.showProblem(); await f.settle(); f.dispose();
	f.reads[0].resolve(f.problemDocument('late')); await read;
	assert.deepStrictEqual(f.shown, []);
});

test('closing an existing problem while its association loads prevents a late reopen but allows a new request', async t => {
	const options: { associationPending?: ReturnType<typeof deferred<{ url: string } | undefined>> } = {};
	const f = await fixture(t, false, options);
	const initial = f.showProblem(); await f.settle();
	f.reads[0].resolve(f.problemDocument('initial')); await initial;
	options.associationPending = deferred<{ url: string } | undefined>();
	const reading = f.showProblem(); await f.settle();
	f.closeProblem(); options.associationPending.resolve(undefined); await reading;
	assert.deepStrictEqual(f.shown.map(value => value.title), ['initial']);
	assert.strictEqual(f.reads.length, 1, 'a closed request cannot begin a delayed website read');
	options.associationPending = undefined;
	const next = f.showProblem(); await f.settle();
	f.reads[1].resolve(f.problemDocument('new request')); await next;
	assert.deepStrictEqual(f.shown.map(value => value.title), ['initial', 'new request']);
});

test('a receipt confirmed during session release cannot become pending again', async t => {
	const release = deferred<void>();
	const f = await fixture(t, false, { release });
	const submitting = f.submit(); await f.settle();
	try {
		const query = f.query(); await f.settle();
		assert.strictEqual(f.queries.length, 1);
		f.queries[0].result.resolve(f.record('44')); await query;
		assert.deepStrictEqual(f.previews[0].adopted, [f.record('44').record]);
	} finally { release.resolve(); await f.settle(); f.notices[0]?.resolve(undefined); await submitting; }
	assert.deepStrictEqual(f.notices.map(item => item.message), []);
	await f.query();
	assert.strictEqual(f.queries.length, 1);
	assert.strictEqual(f.sentInputs.length, 1);
});

for (const result of ['failed', 'unconfirmed'] as const) {
	test('a query that remains ' + result + ' during session release owns the only recovery notification', async t => {
		const release = deferred<void>();
		const f = await fixture(t, false, { release });
		const submitting = f.submit(); await f.settle();
		try {
			const query = f.query(); await f.settle();
			const first = f.queries[0];
			if (result === 'failed') { first.result.reject(new Error('offline')); }
			else { first.result.resolve({ kind: 'unconfirmed', problem: f.prepared[0], attemptId: first.attemptId, message: 'pending' }); }
			await query;
		} finally { release.resolve(); await submitting; }
		assert.deepStrictEqual(f.notices.map(item => item.actions), [['Continue Querying']]);
		f.notices[0].resolve('Continue Querying'); await f.settle();
		assert.deepStrictEqual(f.queries.map(item => item.attemptId), ['attempt-1', 'attempt-1']);
		f.queries[1].result.resolve(f.record('44')); await f.settle();
		assert.deepStrictEqual(f.previews[0].adopted, [f.record('44').record]);
		assert.strictEqual(f.sentInputs.length, 1);
	});
}

test('an old receipt query cannot clear a newer pending attempt', async t => {
	const f = await fixture(t);
	const first = f.submit(); await f.settle(); f.notices[0].resolve(undefined); await first;
	f.closePreview();
	const querying = f.query(); await f.settle();
	const second = f.submit(); await f.settle(); f.notices[1].resolve(undefined); await second;
	f.closePreview();
	f.queries[0].result.resolve(f.record('11')); await querying;
	const latest = f.query(); await f.settle();
	assert.deepStrictEqual(f.queries.map(query => query.attemptId), ['attempt-1', 'attempt-2']);
	f.queries[1].result.resolve(f.record('22')); await latest;
	assert.deepStrictEqual(f.opened.map(value => value.record.id), ['11', '22']);
});

test('a lost Nowcoder receipt directs the user to the original problem without a blind lookup or resend', async t => {
	const f = await fixture(t, false, { sourcePath: 'C:/practice/nowcoder/18204.cpp' });
	await f.submit(); await f.settle();
	assert.deepStrictEqual(f.notices[0].actions, ['Open in Integrated Browser']);
	assert.match(f.notices[0].message, /submission history/i);
	f.notices[0].resolve('Open in Integrated Browser'); await f.settle();
	assert.deepStrictEqual(f.browsers, [{ url: 'https://ac.nowcoder.com/acm/problem/18204', openToSide: true }]);
	assert.strictEqual(f.queries.length, 0);
	assert.strictEqual(f.sentInputs.length, 1);
});

test('each receipt notification queries its own attempt', async t => {
	const f = await fixture(t);
	const first = f.submit(); await f.settle();
	const second = f.submit(); await f.settle();
	assert.notStrictEqual(f.notices[0].message, f.notices[1].message, 'the host merges identical notifications even when callbacks differ');
	assert.match(f.notices[0].message, /P1001/);
	assert.match(f.notices[0].message, /open.*new.*record.*integrated browser/i);
	assert.doesNotMatch(f.notices[0].message, /attempt-1|C:/);
	f.notices[0].resolve('Continue Querying'); await f.settle();
	assert.strictEqual(f.queries[0].attemptId, 'attempt-1');
	f.queries[0].result.resolve(f.record('11')); await first;
	f.notices[1].resolve('Continue Querying'); await f.settle();
	assert.strictEqual(f.queries[1].attemptId, 'attempt-2');
	f.queries[1].result.resolve(f.record('22')); await second;
});

test('a same-problem observation for another attempt cannot adopt the panel or publish a verdict', async t => {
	const f = await fixture(t, true, { scope: { slot: 'chosen', root: 'C:/practice', workspaceIdentity: 'root', rootSelectionEpoch: 1 } });
	await f.submit();
	const querying = f.query(); await f.settle();
	const other = f.record('b'.repeat(24));
	f.queries[0].result.resolve({ ...other, observed: { ...other.observed!, attemptId: 'other-attempt' } });
	await querying;
	assert.strictEqual(f.previews[0].adopted.length, 0);
	assert.strictEqual(f.captures.length, 0);
	assert.match(f.notices.at(-1)!.message, /Could not confirm this submission/);
	assert.deepStrictEqual(f.notices.at(-1)!.actions, ['Open Official Submission Page']);
	const retry = f.query(); await f.settle();
	f.queries[1].result.resolve(f.record('a'.repeat(24))); await retry;
	assert.strictEqual(f.previews[0].adopted.length, 1);
	assert.strictEqual(f.sentInputs.length, 1);
});

test('a permanently unavailable receipt ends only its own query and retires its previous notification', async t => {
	const f = await fixture(t);
	await f.submit();
	const querying = f.query(); await f.settle();
	await f.submit();
	f.queries[0].result.reject(new Error('luogu-attempt-unavailable')); await querying;
	assert.match(f.warnings.at(-1)!, /submission history/i);
	assert.doesNotMatch(f.warnings.at(-1)!, /no code was submitted|continue querying/i);
	f.notices[0].resolve('Continue Querying'); await f.settle();
	const latest = f.query(); await f.settle();
	assert.deepStrictEqual(f.queries.map(query => query.attemptId), ['attempt-1', 'attempt-2']);
	f.queries[1].result.resolve(f.record('22')); await latest;
	await f.query(); assert.strictEqual(f.queries.length, 2);
	assert.strictEqual(f.sentInputs.length, 2);
});

test('signing in keeps a manual continuation for the same receipt and never auto-queries', async t => {
	const f = await fixture(t);
	await f.submit(); f.notices[0].resolve('Continue Querying'); await f.settle();
	f.queries[0].result.reject(new Error('luogu-login-required')); await f.settle();
	assert.deepStrictEqual(f.notices[1].actions, ['Sign In', 'Continue Querying']);
	f.notices[1].resolve('Sign In'); await f.settle();
	assert.strictEqual(f.queries.length, 1);
	assert.deepStrictEqual(f.notices[2].actions, ['Continue Querying']);
	f.notices[2].resolve('Continue Querying'); await f.settle();
	assert.deepStrictEqual(f.queries.map(query => query.attemptId), ['attempt-1', 'attempt-1']);
	f.queries[1].result.resolve(f.record('11')); await f.settle();
	assert.deepStrictEqual(f.previews[0].adopted, [f.record('11').record]);
	assert.strictEqual(f.sentInputs.length, 1);
});

test('overlapping queries for one closed preview share a single reconciliation and record open', async t => {
	const f = await fixture(t);
	const submitting = f.submit(); await f.settle(); f.notices[0].resolve(undefined); await submitting;
	f.closePreview();
	const first = f.query(), second = f.query(); await f.settle();
	assert.strictEqual(f.queries.length, 1);
	f.queries[0].result.resolve(f.record('11')); await Promise.all([first, second]);
	assert.strictEqual(f.opened.length, 1);
});

test('a failed reconciliation for a closed preview can be retried without sending code again', async t => {
	const f = await fixture(t);
	const submitting = f.submit(); await f.settle(); f.notices[0].resolve(undefined); await submitting;
	f.closePreview();
	const first = f.query(); await f.settle(); f.queries[0].result.reject(new Error('offline')); await first;
	assert.deepStrictEqual(f.notices.at(-1)!.actions, ['Continue Querying'], 'a failed query keeps a notification recovery route');
	f.notices.at(-1)!.resolve('Continue Querying'); await f.settle();
	assert.deepStrictEqual(f.queries.map(query => query.attemptId), ['attempt-1', 'attempt-1']);
	f.queries[1].result.resolve(f.record('11')); await f.settle();
	assert.strictEqual(f.opened.length, 1);
	assert.strictEqual(f.sentInputs.length, 1);
});

test('Lanqiao opens the original submission page without polling or resending, while explicit queries remain available', async t => {
	const f = await fixture(t, true);
	await f.submit();
	assert.deepStrictEqual(f.notices[0].actions, ['Open Official Submission Page']);
	assert.match(f.notices[0].message, /Lanqiao 254.*submission history/);
	assert.doesNotMatch(f.notices[0].message, /continue querying|no code was submitted/i);
	f.focusOtherSource(); f.notices[0].resolve('Open Official Submission Page'); await f.settle();
	assert.deepStrictEqual(f.browsers, [f.prepared[0]]);
	assert.strictEqual(f.queries.length, 0);
	const first = f.query(); await f.settle();
	f.queries[0].result.resolve({ kind: 'unconfirmed', problem: f.prepared[0], attemptId: 'attempt-1', message: 'lanqiao-receipt-unconfirmed' });
	await first;
	assert.deepStrictEqual(f.notices[1].actions, ['Open Official Submission Page']);
	const second = f.query(); await f.settle();
	assert.deepStrictEqual(f.queries.map(query => query.attemptId), ['attempt-1', 'attempt-1']);
	f.queries[1].result.resolve(f.record('a'.repeat(24))); await second;
	f.notices[1].resolve('Open Official Submission Page'); await f.settle();
	assert.strictEqual(f.browsers.length, 1, 'a confirmed receipt retires the old action');
	assert.strictEqual(f.sentInputs.length, 1);
	assert.strictEqual(f.previews[0].adopted.length, 1);
});

test('expired Lanqiao attempts retire querying and still point to the original problem', async t => {
	const f = await fixture(t, true);
	await f.submit();
	const query = f.query(); await f.settle();
	f.queries[0].result.reject(new Error('lanqiao-attempt-unavailable')); await query;
	assert.deepStrictEqual(f.notices[1].actions, ['Open Official Submission Page']);
	assert.match(f.notices[1].message, /no longer be verified.*submission history/);
	f.notices[1].resolve('Open Official Submission Page'); await f.settle();
	await f.query();
	assert.deepStrictEqual(f.browsers, [f.prepared[0]]);
	assert.deepStrictEqual([f.queries.length, f.sentInputs.length], [1, 1]);
});

test('Lanqiao login failure offers only sign-in and does not restart a query', async t => {
	const f = await fixture(t, true);
	await f.submit();
	const query = f.query(); await f.settle();
	f.queries[0].result.reject(new Error('lanqiao-login-required')); await query;
	assert.deepStrictEqual(f.notices[1].actions, ['Sign In']);
	f.notices[1].resolve('Sign In'); await f.settle();
	assert.deepStrictEqual([f.notices.length, f.queries.length, f.sentInputs.length, f.browsers.length], [2, 1, 1, 0]);
});

test('a query started before closing the pending preview cannot reopen it on a late receipt', async t => {
	const f = await fixture(t, true);
	const submitting = f.submit(); await f.settle(); f.notices[0].resolve(undefined); await submitting;
	const query = f.query(); await f.settle(); f.previews[0].closed = true;
	f.queries[0].result.resolve(f.record('a'.repeat(24))); await query;
	assert.deepStrictEqual(f.previews[0].adopted, []); assert.deepStrictEqual(f.opened, []);
});

test('an explicit query started after closing the preview still opens the confirmed record', async t => {
	const f = await fixture(t, true);
	const submitting = f.submit(); await f.settle(); f.notices[0].resolve(undefined); await submitting;
	f.previews[0].closed = true;
	const query = f.query(); await f.settle(); f.queries[0].result.resolve(f.record('b'.repeat(24))); await query;
	assert.deepStrictEqual(f.previews[0].adopted, []); assert.strictEqual(f.opened.length, 1);
});
