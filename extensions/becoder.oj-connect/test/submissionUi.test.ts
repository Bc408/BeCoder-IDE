/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { test, type TestContext } from 'node:test';
import type { ProblemActions } from '../src/views/problemPanel';
import type { PanelAction } from '../src/views/model';
import type { SubmissionOutcome } from '../src/domain';

async function submissionFixture(t: TestContext, options: {
	lookup?: () => Promise<void>;
	association?: () => Promise<{ url: string } | undefined>;
	scope?: () => Promise<undefined>;
	send?: () => Promise<SubmissionOutcome>;
	openRecord?: () => Promise<void>;
	notice?: () => Promise<string | undefined>;
} = {}) {
	const Module = require('module'), original = Module._load;
	const moduleRoot = require('path').dirname(require.resolve('../src/extension')) + require('path').sep;
	const cached = Object.entries(require.cache).filter(([key]) => key.startsWith(moduleRoot));
	for (const [key] of cached) { delete require.cache[key]; }
	const commands = new Map<string, () => Promise<void>>(), sent: string[] = [], notices: string[] = [];
	let associationReads = 0, scopeReads = 0;
	let actions!: ProblemActions, receive!: (action: PanelAction) => Promise<void>, closeStatement!: () => void;
	const disposable = () => ({ dispose() { } });
	const source = { uri: { scheme: 'file', fsPath: 'C:/practice/luogu/P1001.cpp', toString: () => 'file:///C:/practice/luogu/P1001.cpp' }, languageId: 'cpp', version: 1, getText: () => 'int main() {}' };
	const record = { problem: { site: 'luogu' as const, nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, id: '123', url: 'https://www.luogu.com.cn/record/123' };
	const notify = async (message: string) => { notices.push(message); return options.notice?.(); };
	const mock = {
		extensions: { getExtension: () => ({ activate: async () => ({ inspectSourceAssociation: async () => {
			associationReads++;
			const association = await options.association?.();
			return association ? { kind: 'valid', url: association.url, local: false, revision: 'original' } : { kind: 'missing' };
		} }) }) },
		env: { language: 'en' },
		Uri: { parse: (value: string) => ({ fsPath: source.uri.fsPath, toString: () => value }), file: (fsPath: string) => ({ scheme: 'file', fsPath, toString: () => 'file:///' + fsPath }) },
		ConfigurationTarget: { Global: 1 },
		l10n: { t: (value: string, ...args: string[]) => value.replace('{0}', args[0]) },
		commands: {
			registerCommand: (id: string, action: () => Promise<void>) => { commands.set(id, action); return disposable(); },
			executeCommand: async (id: string, ...args: unknown[]) => {
				if (id === '_becoder.beacon.context' && args[0] === 'captureCollectionScope') { scopeReads++; return options.scope?.(); }
				if (id.endsWith('.prepare')) { return { handle: 'prepared', languages: [{ id: '27', family: 'cpp', label: 'C++23' }], hasDraft: false }; }
				if (id.endsWith('.send')) { sent.push((args[1] as { fileName: string }).fileName); return options.send?.() ?? { kind: 'record', record }; }
				return undefined;
			}
		},
		workspace: { isTrusted: true, getWorkspaceFolder: () => undefined, getConfiguration: () => ({ get: () => undefined, inspect: () => undefined, update: async () => { } }), onDidChangeConfiguration: disposable, onDidGrantWorkspaceTrust: disposable },
		window: {
			activeTextEditor: { document: source }, registerWebviewViewProvider: disposable,
			createStatusBarItem: () => ({ show() { }, dispose() { } }),
			showWarningMessage: notify, showInformationMessage: notify, showErrorMessage: notify,
			showQuickPick: async (values: unknown[]) => values[0]
		}
	};
	Module._load = function (id: string, ...args: unknown[]) {
		if (id === 'vscode') { return mock; }
		if (id === './views/recordPanel') { return { RecordPanel: class { async open() { await options.openRecord?.(); } dispose() { } } }; }
		if (id === './views/problemPanel') { return { ProblemPanel: class { constructor(_context: unknown, owner: ProblemActions) { actions = owner; } updateLanguages() { } async updateLanguage() { } dispose() { } } }; }
		if (id === './webview') { return { labels: () => ({}), Panel: class {
			constructor(_context: unknown, readonly state: object, action: typeof receive, onClose: () => void) { receive = action; closeStatement = onClose; }
			update(value: object) { Object.assign(this.state, value); }
			dispose() { }
		} }; }
		if (id === './views/loginView') { return { LoginView: class { async refresh() { } dispose() { } } }; }
		return original.call(this, id, ...args);
	};
	const subscriptions: { dispose(): void }[] = [];
	const extension = require('../src/extension');
	t.after(async () => {
		await extension.deactivate(); subscriptions.forEach(value => value.dispose()); Module._load = original;
		for (const key of Object.keys(require.cache)) { if (key.startsWith(moduleRoot)) { delete require.cache[key]; } }
		for (const [key, value] of cached) { require.cache[key] = value; }
	});
	await extension.activate({ subscriptions, globalState: { get: () => undefined, update: async () => { } } });
	const { ProblemPanel } = require('../src/views/problemPanel');
	const panels = new ProblemPanel({}, { ...actions, preparePresentation: undefined, resolveSource: async (_document: unknown, assertCurrent: () => void) => { await options.lookup?.(); assertCurrent(); return source; } });
	subscriptions.push(panels);
	await panels.open({ ref: record.problem, title: 'P1001', bodies: [], samples: [], limits: [], interactive: false }, source.uri.toString(), source);
	return { sent, notices, record, closeStatement, click: () => receive({ action: 'submit' }), submit: () => commands.get('becoder.ojConnect.submit')!(), associationReads: () => associationReads, scopeReads: () => scopeReads, settle: () => new Promise<void>(resolve => setImmediate(resolve)) };
}

test('statement lookup owns the submission before a shortcut or another click can overtake it', async t => {
	const lookup = Promise.withResolvers<void>();
	let reads = 0;
	const f = await submissionFixture(t, { lookup: async () => { if (++reads === 1) { await lookup.promise; } } });
	const first = f.click(); await f.settle();
	try {
		await f.submit();
		assert.deepStrictEqual(f.sent, []);
		await assert.rejects(f.click(), /already in progress/);
		assert.strictEqual(reads, 1);
		assert.strictEqual(f.associationReads(), 0);
	} finally { lookup.resolve(); await first; }
	assert.deepStrictEqual(f.sent, ['P1001.cpp']);
});

test('a statement click during shortcut delivery cannot wait for a lookup and send later', async t => {
	const sending = Promise.withResolvers<SubmissionOutcome>();
	let lookups = 0;
	const f = await submissionFixture(t, { lookup: async () => { lookups++; }, send: () => sending.promise });
	const first = f.submit(); await f.settle();
	try { await assert.rejects(f.click(), /already in progress/); }
	finally { sending.resolve({ kind: 'record', record: f.record }); await first; }
	assert.strictEqual(lookups, 0);
	assert.deepStrictEqual(f.sent, ['P1001.cpp']);
});

test('closing a statement during source lookup cancels quietly and releases the next submission', async t => {
	const lookup = Promise.withResolvers<void>();
	const f = await submissionFixture(t, { lookup: () => lookup.promise });
	const first = f.click(); await f.settle();
	f.closeStatement(); lookup.resolve();
	await first;
	assert.deepStrictEqual(f.sent, []);
	assert.strictEqual(f.associationReads(), 0);
	await f.submit();
	assert.deepStrictEqual(f.sent, ['P1001.cpp']);
});

test('a failed statement lookup releases preparation for the next explicit action', async t => {
	const f = await submissionFixture(t, { lookup: async () => { throw new Error('oj-connect-source-missing'); } });
	await assert.rejects(f.click(), /source-missing/);
	await f.submit();
	assert.deepStrictEqual(f.sent, ['P1001.cpp']);
});

for (const waiting of ['association', 'scope', 'verification', 'sending'] as const) {
	test('overlapping shortcut during ' + waiting + ' is rejected immediately and cannot send later', async t => {
		const first = Promise.withResolvers<undefined>();
		let associationReads = 0;
		const f = await submissionFixture(t, {
			association: async () => {
				const phase = ++associationReads === 1 ? 'association' : 'verification';
				if (waiting === phase) { return first.promise; }
				return undefined;
			},
			scope: async () => waiting === 'scope' ? first.promise : undefined,
			send: async () => { if (waiting === 'sending') { await first.promise; } return { kind: 'record', record: f.record }; }
		});
		const originalSubmission = f.submit(); await f.settle();
		const readsBeforeOverlap = f.associationReads();
		let overlapSettled = false;
		const overlap = f.submit().then(() => { overlapSettled = true; }); await f.settle();
		const rejectedWhileWaiting = overlapSettled;
		const readsDuringOverlap = f.associationReads();
		first.resolve(undefined); await Promise.all([originalSubmission, overlap]);
		assert.strictEqual(readsDuringOverlap, readsBeforeOverlap, 'rejection happens before another association read');
		assert.deepStrictEqual(f.sent, ['P1001.cpp'], 'a rejected overlapping shortcut must never become a later send');
		assert.deepStrictEqual(f.notices, ['No code was submitted: A submission is already in progress.']);
		assert.strictEqual(rejectedWhileWaiting, true, 'the overlapping shortcut ends before the current request is released');
		assert.strictEqual(f.associationReads(), 2, 'only the original submission checks before preparation and before sending');
		assert.strictEqual(f.scopeReads(), 1, 'rejection happens before another collection scope read');
	});
}

test('a changed browser scope reports the unsent result and asks the user to check the account', async t => {
	const f = await submissionFixture(t, { send: async () => ({ kind: 'not-sent', reason: 'oj-connect-session-scope-changed' }) });
	await f.submit();
	assert.deepStrictEqual(f.notices, ['No code was submitted: Browser storage has changed. Check the current account before continuing.']);
});

test('a later shortcut cannot overtake the original association read', async t => {
	const association = Promise.withResolvers<undefined>();
	let reads = 0;
	const f = await submissionFixture(t, { association: async () => ++reads === 1 ? association.promise : undefined });
	const first = f.submit(); await f.settle();
	const second = f.submit(); await f.settle();
	const sentBeforeOriginalReady = [...f.sent];
	association.resolve(undefined); await Promise.all([first, second]);
	assert.deepStrictEqual(sentBeforeOriginalReady, [], 'a newer shortcut cannot bypass the first request during preparation');
	assert.deepStrictEqual(f.sent, ['P1001.cpp']);
});

test('an association failure releases preparation ownership for a new shortcut', async t => {
	let reads = 0;
	const f = await submissionFixture(t, { association: async () => { if (++reads === 1) { throw new Error('association-unavailable'); } return undefined; } });
	await f.submit();
	assert.deepStrictEqual(f.sent, []);
	assert.match(f.notices[0], /^No code was submitted: .*local CPH association/);
	await f.submit();
	assert.deepStrictEqual(f.sent, ['P1001.cpp']);
});

test('a pending receipt notification leaves statement controls and the submission lock available', async t => {
	const notice = Promise.withResolvers<string | undefined>();
	const f = await submissionFixture(t, {
		send: async () => ({ kind: 'unconfirmed', problem: f.record.problem, attemptId: 'attempt-' + f.sent.length, message: 'pending' }),
		notice: () => notice.promise
	});
	let firstSettled = false;
	const first = f.click().then(() => { firstSettled = true; }); await f.settle();
	const second = f.submit(); await f.settle();
	const sentWhileNoticeOpen = [...f.sent], firstWaiting = !firstSettled;
	notice.resolve(undefined); await Promise.all([first, second]);
	assert.strictEqual(firstWaiting, false, 'the statement action must respond before the notification is dismissed');
	assert.deepStrictEqual(sentWhileNoticeOpen, ['P1001.cpp', 'P1001.cpp']);
	assert.strictEqual(f.notices.length, 2, 'each unresolved sent attempt keeps its own notification');
});

test('a confirmed record layout wait does not hold the released submission lock', async t => {
	const layout = Promise.withResolvers<void>();
	let opens = 0, firstSettled = false;
	const f = await submissionFixture(t, { openRecord: async () => { if (++opens === 1) { await layout.promise; } } });
	const first = f.submit().then(() => { firstSettled = true; }); await f.settle();
	const second = f.submit(); await f.settle();
	const sentWhileLayoutWaits = [...f.sent], firstWaiting = !firstSettled;
	layout.resolve(); await Promise.all([first, second]);
	assert.strictEqual(firstWaiting, true);
	assert.deepStrictEqual(sentWhileLayoutWaits, ['P1001.cpp', 'P1001.cpp']);
	assert.deepStrictEqual(f.notices, []);
});

test('background compiler commands cancel promptly and ignore a late catalogue response', async () => {
	const Module = require('module'), original = Module._load;
	const loaded = new Set(Object.keys(require.cache));
	const modulePath = require.resolve('../src/extension'); delete require.cache[modulePath];
	const calls: { command: string; args: unknown[]; resolve: (value: unknown) => void }[] = [];
	const mock = {
		commands: {
			executeCommand: (command: string, ...args: unknown[]) => {
				if (command.endsWith('.cancelLanguageRead')) { calls.push({ command, args, resolve() { } }); return Promise.resolve(); }
				return new Promise(resolve => { calls.push({ command, args, resolve }); });
			}
		}
	};
	Module._load = function (id: string, ...args: unknown[]) { return id === 'vscode' ? mock : original.call(this, id, ...args); };
	try {
		const { readProblemLanguages } = require('../src/extension');
		for (const site of ['atcoder', 'codeforces']) {
			const problem = { site, nativeId: 'fixture', url: 'https://example.org/fixture' };
			const abort = new AbortController();
			const reading = readProblemLanguages(problem, abort.signal);
			const request = calls.at(-1)!;
			assert.strictEqual(request.command, '_becoder.ojConnect.' + site + '.readLanguages');
			assert.strictEqual(request.args[0], problem);
			assert.match(String(request.args[1]), /^[a-f0-9-]{36}$/i);
			const rejected = assert.rejects(reading, /cancelled/);
			abort.abort(); await rejected;
			assert.strictEqual(calls.at(-1)!.command, '_becoder.ojConnect.' + site + '.cancelLanguageRead');
			assert.deepStrictEqual(calls.at(-1)!.args, [request.args[1]]);
			request.resolve({ languages: [{ id: '23', label: 'C++23', family: 'cpp' }] }); await Promise.resolve();
			const count = calls.length;
			await assert.rejects(readProblemLanguages(problem, abort.signal), /cancelled/);
			assert.strictEqual(calls.length, count, 'an already cancelled read cannot start a host request');
			const ready = new AbortController(), completed = readProblemLanguages(problem, ready.signal);
			const catalogue = { languages: [{ id: '23', label: 'C++23', family: 'cpp' }] };
			calls.at(-1)!.resolve(catalogue); assert.deepStrictEqual(await completed, catalogue);
			const after = calls.length; ready.abort();
			assert.strictEqual(calls.length, after, 'completed reads remove their cancellation listener');
			const invalid = readProblemLanguages(problem, new AbortController().signal);
			calls.at(-1)!.resolve({ languages: [{ id: 'bad', label: 'Python', family: 'python' }] });
			await assert.rejects(invalid, /invalid/);
		}
	} finally {
		Module._load = original;
		for (const key of Object.keys(require.cache)) { if (!loaded.has(key)) { delete require.cache[key]; } }
		delete require.cache[modulePath];
	}
});

test('shortcut sends with noncancelable status and preserves the manual verification fallback', async () => {
	const Module = require('module'), original = Module._load;
	const commands = new Map<string, (...args: unknown[]) => Promise<void>>(), locations: number[] = [];
	let shown = false, disposed = false;
	const configurationWrites: unknown[][] = [], legacyReads: string[] = [];
	let entered!: () => void, finish!: (value: unknown) => void;
	const sending = new Promise<void>(resolve => { entered = resolve; });
	const cancelled: unknown[][] = [];
	const warnings: string[] = [];
	const errors: string[] = [];
	const notices: { message: string; actions: string[] }[] = [], nativeActions: string[] = [];
	let chooseAction: string | undefined, prepareFailure: string | undefined;
	let selectedProblem: string | undefined;
	const openedRecords: unknown[] = [];
	let problemFailure = 'lanqiao-login-required';
	const browserSources: { url: string }[] = [];
	const submissionPages: unknown[] = [];
	let atCoderSends = 0;
	const status = { text: '', tooltip: '', command: '', show: () => { shown = true; }, dispose: () => { disposed = true; } };
	const disposable = () => ({ dispose() { } });
	let configurationChanged!: (event: { affectsConfiguration: (section: string) => boolean }) => void;
	let trustGranted!: () => void;
	let login!: { refresh: (options?: { reset?: boolean; sites?: readonly string[]; manual?: boolean }) => Promise<void> };
	const source = { uri: { scheme: 'file', fsPath: 'C:/practice/luogu/P1001.cpp', toString: () => 'file:///C:/practice/luogu/P1001.cpp' }, languageId: 'cpp', version: 1, getText: () => 'int main() {}' };
	const mock = {
		extensions: { getExtension: () => ({ activate: async () => ({ inspectSourceAssociation: async () => ({ kind: 'missing' }) }) }) },
		Uri: { file: (fsPath: string) => ({ scheme: 'file', fsPath, toString: () => 'file:///' + fsPath }) },
		ConfigurationTarget: { Global: 1 },
		EventEmitter: class { event = disposable; fire() { } dispose() { } },
		l10n: { t: (value: string, ...args: string[]) => value.replace('{0}', args[0]) }, ProgressLocation: { Window: 10, Notification: 15 },
		commands: {
			registerCommand: (id: string, fn: (...args: unknown[]) => Promise<void>) => { commands.set(id, fn); return disposable(); }, executeCommand: async (id: string, ...args: unknown[]) => {
				if (id.endsWith('.login') || id === 'workbench.action.browser.open') { nativeActions.push(id); return; }
				if (id === '_becoder.ojConnect.openBrowserForSource') { browserSources.push(args[0] as { url: string }); return; }
				if (id === '_becoder.ojConnect.openSubmissionPage') { submissionPages.push(args[0]); return; }
				if (id.endsWith('.openTask')) { if (prepareFailure) { throw new Error(prepareFailure); } return { handle: 'atcoder-page', url: args[0] }; }
				if (id.endsWith('.inspectTask')) { return { hasDraft: false, languages: [{ id: '6017', label: 'C++ 20 (gcc 12.2)' }] }; }
				if (id.endsWith('.sendAndConfirm')) { atCoderSends++; return { kind: 'not-sent', reason: 'atcoder-browser-verification-required' }; }
				if (id === '_becoder.ojConnect.lanqiao.readProblem') { assert.deepStrictEqual(args[2], { family: 'cpp' }); throw new Error(problemFailure); }
				if (id.endsWith('.prepare')) { if (prepareFailure) { throw new Error(prepareFailure); } return { handle: 'prepared', languages: [{ id: '27', family: 'cpp', label: 'C++' }], ownerKey: '123', hasDraft: false }; }
				if (id.endsWith('.send')) { entered(); return new Promise(resolve => { finish = resolve; }); }
				if (id.endsWith('.cancel')) { cancelled.push(args); finish({ kind: 'not-sent', reason: 'Verification cancelled.' }); }
				return undefined;
			}
		},
		workspace: { isTrusted: true, getWorkspaceFolder: () => undefined, getConfiguration: () => ({ get: () => undefined, inspect: () => undefined, update: async (...args: unknown[]) => { configurationWrites.push(args); } }), onDidChangeConfiguration: (listener: typeof configurationChanged) => { configurationChanged = listener; return disposable(); }, onDidGrantWorkspaceTrust: (listener: typeof trustGranted) => { trustGranted = listener; return disposable(); } },
		window: {
			createStatusBarItem: () => status,
			showWarningMessage: async (message: string, ...actions: string[]) => { warnings.push(message); notices.push({ message, actions }); const choice = chooseAction; chooseAction = undefined; return choice; },
			showInformationMessage: async () => undefined,
			showErrorMessage: async (message: string, ...actions: string[]) => { errors.push(message); notices.push({ message, actions }); const choice = chooseAction; chooseAction = undefined; return choice; },
			activeTextEditor: { document: source, viewColumn: 1 }, registerWebviewViewProvider: (_id: string, provider: typeof login) => { login = provider; return disposable(); },
			showQuickPick: async (options: unknown[]) => options[0],
			showInputBox: async () => selectedProblem,
			withProgress: async (options: { location: number }, operation: (progress: unknown, token: unknown) => Promise<void>) => {
				locations.push(options.location); return operation({ report() { } }, { onCancellationRequested: disposable });
			}
		}
	};
	Module._load = function (id: string, ...args: unknown[]) {
		if (id === 'vscode') { return mock; }
		if (id === './views/recordPanel') { return { RecordPanel: class { async open(record: unknown) { openedRecords.push(record); } dispose() { } } }; }
		return original.call(this, id, ...args);
	};
	try {
		const extension = require('../src/extension');
		const legacy = new Map([['atcoder.language.cpp', '6017']]);
		await extension.activate({ subscriptions: [], globalState: { get: (key: string) => { legacyReads.push(key); return legacy.get(key); }, update: async (key: string) => { legacy.delete(key); } } });
		assert.deepStrictEqual(configurationWrites, [], 'activation must not migrate old choices into current settings');
		assert.deepStrictEqual(legacyReads, [], 'activation must not read historical preferences');
		assert.strictEqual(legacy.get('atcoder.language.cpp'), '6017');
		assert.deepStrictEqual(warnings, []);
		const refresh = login.refresh.bind(login), resets: unknown[] = [];
		const captureRefresh = async (options: Parameters<typeof login.refresh>[0]) => { resets.push(options); };
		login.refresh = captureRefresh;
		configurationChanged({ affectsConfiguration: section => section === 'editor.fontSize' });
		assert.deepStrictEqual(resets, []);
		configurationChanged({ affectsConfiguration: section => section === 'workbench.browser.dataStorage' });
		assert.deepStrictEqual(resets, [{ reset: true }], 'storage scope changes must immediately invalidate account rows');
		trustGranted();
		assert.deepStrictEqual(resets, [{ reset: true }, { reset: true }], 'granting trust changes temporary scope to persistent scope');
		resets.length = 0;
		await commands.get('becoder.ojConnect.refreshAccounts')!({ sites: ['codeforces'], manual: false });
		assert.deepStrictEqual(resets, [{ sites: ['codeforces'], manual: false }], 'native account events refresh only their own site');
		await commands.get('becoder.ojConnect.refreshAccounts')!({ sites: ['untrusted-site'], manual: false });
		assert.strictEqual(resets.length, 1, 'malformed background requests cannot trigger unrelated account checks');
		await commands.get('becoder.ojConnect.refreshAccounts')!();
		assert.deepStrictEqual(resets.at(-1), { manual: true }, 'the public refresh action provides view progress');
		login.refresh = refresh;
		assert.ok(commands.has('_becoder.ojConnect.luogu.askCaptcha'), 'native verification must use the extension prompt');
		const submitting = commands.get('becoder.ojConnect.submit')!();
		await sending;
		assert.deepStrictEqual(locations, [], 'even Window progress creates a silent notification that can obscure the captcha');
		assert.strictEqual(shown, true);
		assert.strictEqual(disposed, false);
		assert.strictEqual(status.command, '', 'a sent submission cannot be withdrawn');
		assert.strictEqual(commands.has('becoder.ojConnect.stopSubmission'), false);
		finish({ kind: 'not-sent', reason: 'Verification cancelled.' });
		await submitting;
		assert.deepStrictEqual(cancelled, []);
		assert.strictEqual(disposed, true);
		disposed = false;
		const sendingAgain = new Promise<void>(resolve => { entered = resolve; });
		const limited = commands.get('becoder.ojConnect.submit')!();
		await sendingAgain;
		finish({ kind: 'not-sent', reason: 'luogu-browser-verification-required' });
		await limited;
		assert.deepStrictEqual(warnings, ['No code was submitted: Luogu requires manual verification. Open it in the built-in browser and complete verification manually.']);
		assert.strictEqual(disposed, true, 'bounded verification releases the shortcut status');
		warnings.length = 0;
		disposed = false;
		source.uri.fsPath = 'C:/practice/codeforces/4_a.cpp';
		source.uri.toString = () => 'file:///C:/practice/codeforces/4_a.cpp';
		const duplicateStarted = new Promise<void>(resolve => { entered = resolve; });
		const duplicate = commands.get('becoder.ojConnect.submit')!();
		await duplicateStarted;
		finish({ kind: 'rejected', reason: 'codeforces-duplicate-source' });
		await duplicate;
		assert.strictEqual(warnings.length, 1);
		assert.match(warnings[0], /Codeforces.*same code.*no new submission/i);
		assert.doesNotMatch(warnings[0], /unconfirmed|continue querying|operation stopped/i);
		assert.strictEqual(disposed, true);
		await commands.get('becoder.ojConnect.continueQuery')!();
		assert.strictEqual(warnings.length, 1, 'a rejected attempt must not install a pending receipt');
		assert.deepStrictEqual(errors, []);
		const active = mock.window.activeTextEditor;
		Object.assign(mock.window, { activeTextEditor: undefined });
		await commands.get('becoder.ojConnect.showProblem')!();
		assert.deepStrictEqual(errors.splice(0), ['OJ Connect: Focus the C/C++ source editor.']);
		Object.assign(mock.window, { activeTextEditor: active });
		warnings.length = 0;
		source.uri.fsPath = 'C:/practice/lanqiao/1.cpp';
		source.uri.toString = () => 'file:///C:/practice/lanqiao/1.cpp';
		chooseAction = 'Sign In';
		await commands.get('becoder.ojConnect.showProblem')!();
		assert.deepStrictEqual(errors, []);
		assert.deepStrictEqual(warnings, ['OJ Connect: Sign in to Lanqiao from the OJ Connect sidebar.']);
		assert.deepStrictEqual(notices.at(-1)!.actions, ['Sign In'], 'problem reads provide the same site login action as submissions');
		assert.strictEqual(nativeActions.at(-1), '_becoder.ojConnect.lanqiao.login');
		problemFailure = 'offline Cookie=SECRET'; chooseAction = 'Open in Integrated Browser';
		await commands.get('becoder.ojConnect.showProblem')!();
		assert.deepStrictEqual(notices.at(-1)!.actions, ['Open in Integrated Browser'], 'unknown problem failures retain the official problem fallback');
		assert.doesNotMatch(notices.at(-1)!.message, /SECRET|Sign in/i);
		assert.strictEqual(browserSources.length, 1);
		assert.strictEqual(browserSources[0].url, 'https://www.lanqiao.cn/problems/1/learning/');
		for (const [site, file, reason, name] of [
			['luogu', 'P1001', 'Sign in to Luogu in the browser.', 'Luogu'],
			['atcoder', 'abc086_a', 'atcoder-login-required', 'AtCoder'],
			['codeforces', '4_a', 'codeforces-login-required', 'Codeforces'],
			['nowcoder', '18204', 'nowcoder-login-required', 'Nowcoder'],
			['lanqiao', '1', 'lanqiao-login-required', 'Lanqiao']
		]) {
			source.uri.fsPath = `C:/practice/${site}/${file}.cpp`;
			source.uri.toString = () => 'file:///' + source.uri.fsPath;
			prepareFailure = reason; chooseAction = 'Sign In';
			await commands.get('becoder.ojConnect.submit')!();
			assert.ok(notices.at(-1)!.message.includes(name), `each confirmed login failure identifies ${site}: ${JSON.stringify(notices.at(-1))}`);
			assert.match(notices.at(-1)!.message, /^No code was submitted:/, 'preparation failures preserve their unsent context through the command guard');
			assert.deepStrictEqual(notices.at(-1)!.actions, ['Sign In']);
			assert.strictEqual(nativeActions.at(-1), `_becoder.ojConnect.${site}.login`);
		}
		prepareFailure = 'offline Cookie=SECRET'; await commands.get('becoder.ojConnect.submit')!();
		assert.deepStrictEqual(notices.at(-1)!.actions, [], 'unknown failures never claim a login cause');
		assert.doesNotMatch(notices.at(-1)!.message, /SECRET|Sign in/i);
		source.uri.fsPath = 'C:/practice/scratch.cpp';
		source.uri.toString = () => 'file:///' + source.uri.fsPath;
		selectedProblem = 'https://www.luogu.com.cn/problem/P1001';
		resets.length = 0; login.refresh = captureRefresh;
		prepareFailure = 'Sign in to Luogu in the browser.';
		await commands.get('becoder.ojConnect.submit')!();
		assert.deepStrictEqual(resets, [{ sites: ['luogu'] }], 'a manually selected site is refreshed after preparation rejects login');
		assert.deepStrictEqual(openedRecords, []);
		prepareFailure = undefined; resets.length = 0;
		const manualSending = new Promise<void>(resolve => { entered = resolve; });
		const manuallySubmitted = commands.get('becoder.ojConnect.submit')!();
		await manualSending;
		const problem = { site: 'luogu', nativeId: 'P1001', url: selectedProblem };
		const record = { problem, id: '123', url: 'https://www.luogu.com.cn/record/123' };
		finish({ kind: 'record', record }); await manuallySubmitted;
		assert.deepStrictEqual(openedRecords, [record]);
		assert.deepStrictEqual(resets, [{ sites: ['luogu'] }], 'a completed manually selected submission refreshes only its actual site');
		selectedProblem = 'https://atcoder.jp/contests/abc086/tasks/abc086_a';
		chooseAction = 'Open Official Submission Page';
		await commands.get('becoder.ojConnect.submit')!();
		assert.deepStrictEqual(notices.at(-1)!.actions, ['Open Official Submission Page']);
		assert.match(notices.at(-1)!.message, /abc086_a.*No code was submitted: AtCoder verification timed out/);
		assert.deepStrictEqual(submissionPages, [{ site: 'atcoder', nativeId: 'abc086/abc086_a', url: selectedProblem }]);
		assert.strictEqual(atCoderSends, 1, 'the manual handoff never resubmits code');
		prepareFailure = 'atcoder-form-timeout'; chooseAction = 'Open Official Submission Page';
		await commands.get('becoder.ojConnect.submit')!();
		assert.match(notices.at(-1)!.message, /No code was submitted.*AtCoder.*form/i);
		assert.strictEqual(submissionPages.length, 2);
		assert.strictEqual(atCoderSends, 1);
		selectedProblem = 'https://codeforces.com/contest/4/problem/A';
		prepareFailure = 'codeforces-nonliteral-token'; chooseAction = 'Open Official Submission Page';
		const before = notices.length;
		await commands.get('becoder.ojConnect.submit')!();
		assert.strictEqual(notices.length, before + 1);
		assert.deepStrictEqual(notices.at(-1)!.actions, ['Open Official Submission Page']);
		assert.match(notices.at(-1)!.message, /4\/A.*no source was sent/i);
		assert.doesNotMatch(notices.at(-1)!.message, /No code was submitted:/);
		for (const [reason, pattern] of [['codeforces-rate-limited', /429/], ['codeforces-access-denied', /403/], ['codeforces-redirect', /redirect/i], ['codeforces-browser-verification-required', /verification/]] as const) {
			resets.length = 0; prepareFailure = reason; chooseAction = 'Open Official Submission Page';
			await commands.get('becoder.ojConnect.submit')!();
			assert.match(notices.at(-1)!.message, pattern);
			assert.deepStrictEqual(notices.at(-1)!.actions, ['Open Official Submission Page']);
			assert.deepStrictEqual(resets, [], 'do not follow a refusal with an automatic account probe');
		}
		assert.deepStrictEqual(submissionPages.at(-1), { site: 'codeforces', nativeId: '4/A', url: selectedProblem });
		assert.deepStrictEqual(openedRecords, [record]);
		await extension.deactivate();
	} finally { Module._load = original; }
});

test('native failures retain the specific cause for submission diagnosis', () => {
	const Module = require('module'), original = Module._load;
	Module._load = function (id: string, ...args: unknown[]) { return id === 'vscode' ? { l10n: { t: (value: string, ...args: string[]) => value.replace('{0}', args[0]) } } : original.call(this, id, ...args); };
	try {
		delete require.cache[require.resolve('../src/messages')];
		const { userError } = require('../src/messages');
		assert.match(userError('oj-connect-operation-timeout'), /oj-connect-operation-timeout/);
		assert.match(userError('oj-connect-page-changed'), /oj-connect-page-changed/);
		assert.match(userError('oj-statement-timeout'), /website operation stopped.*oj-statement-timeout/);
		assert.strictEqual(userError('atcoder-login-required'), 'Sign in to AtCoder from the OJ Connect sidebar.');
		assert.strictEqual(userError('codeforces-login-required'), 'Sign in to Codeforces from the OJ Connect sidebar.');
		assert.strictEqual(userError('nowcoder-login-required'), 'Sign in to Nowcoder from the OJ Connect sidebar.');
		assert.strictEqual(userError('atcoder-browser-verification-required'), 'AtCoder verification timed out. Complete verification and submit manually in the built-in browser.');
		assert.match(userError('codeforces-login-required'), /Sign in to Codeforces/);
		assert.match(userError('codeforces-browser-verification-required'), /browser.*verification/);
		assert.match(userError('codeforces-practice-unavailable'), /ended public Codeforces/);
		assert.match(userError('codeforces-request-timeout'), /timed out.*connection/);
		assert.match(userError('codeforces-session-changed'), /session changed.*account status/);
		assert.match(userError('codeforces-session-stopped'), /connection stopped/);
		assert.match(userError('codeforces-operation-cancelled'), /was cancelled/);
		assert.match(userError('codeforces-nonliteral-token'), /preparation failed.*no source was sent/i);
		for (const secret of ['lanqiao-error Cookie=SECRET', 'codeforces-SECRET', '<html>SECRET</html>']) {
			assert.doesNotMatch(userError(new Error(secret)), /SECRET|Check login/);
		}
	} finally { Module._load = original; }
});
