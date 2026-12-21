/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Actual main-service methods under Electron. Local fixtures only; no live site or submission.
const { app, session, BrowserWindow, WebContentsView } = require('electron');
const path = require('node:path');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const root = path.resolve(__dirname, '..');
const audit = process.env.BECODER_OJ_CONNECT_HOST_AUDIT || path.join(root, 'tmp/oj-connect-audit/codeforces-native');
app.setPath('userData', path.join(audit, 'host-profile'));
app.whenReady().then(async () => {
	try {
		global._VSCODE_PRODUCT_JSON = require(path.join(root, 'product.json'));
		global._VSCODE_PACKAGE_JSON = require(path.join(root, 'package.json'));
		const { BrowserViewMainService } = require(path.join(audit, 'main.cjs'));
		const { CodeforcesSessionClient, cfForm, cfList } = require(path.join(audit, 'client-fixtures.cjs'));
		let cancelled = false, disposed = false, reconciles = 0;
		const host = {
			codeforcesClients: new Map(), codeforcesRequests: new Map(), ojReads: new Map(), cancelledOjLanguageReads: new Set(), cancelledOjStatementReads: new Set(),
			browserViews: new Map(), onDidCreateBrowserView: () => ({ dispose() { } }), _onDidInvalidateBrowserOjProblem: { fire() { } },
			windowsMainService: { getWindowById: id => id === 1 ? { openedWorkspace: { id: 'fixture' } } : undefined }
		};
		for (const name of ['codeforcesClient', 'prepareCodeforcesTask', 'submitCodeforcesTask', 'cancelCodeforcesTask', 'readCodeforcesRecord', 'releaseCodeforcesRecord', 'reconcileCodeforcesAttempt', 'readBrowserOjProblem', 'releaseBrowserOjProblem', 'readOjLanguages', 'cancelOjLanguageRead']) {
			host[name] = BrowserViewMainService.prototype[name];
		}
		const problem = { site: 'codeforces', nativeId: '4/A', url: 'https://codeforces.com/contest/4/problem/A' };
		const payload = { source: 'int main(){}', languageId: '54', fileName: '4_a.cpp' };
		const record = { problem, id: '22', url: 'https://codeforces.com/contest/4/submission/22' };
		const languageOptions = [{ id: '89', label: 'GNU G++20 13.2 (64 bit, winlibs)', family: 'cpp' }];
		let languageFailure, holdLanguages, languageReads = 0, languageSessions = 0;
		const client = {
			readLanguages: async (target, signal) => { languageReads++; assert.equal(target.url, problem.url); await holdLanguages?.(signal); signal.throwIfAborted(); if (languageFailure) { throw new Error(languageFailure); } return languageOptions; },
			prepare: async (_, signal) => { signal.throwIfAborted(); return { ownerKey: 'tourist', languages: [], hasDraft: false }; },
			submit: async (_, __, ___, ____, signal) => new Promise(resolve => { signal.addEventListener('abort', () => { cancelled = true; resolve({ kind: 'unconfirmed', problem, attemptId: 'once', message: 'uncertain' }); }); }),
			reconcile: async (attemptId, signal) => { signal.throwIfAborted(); assert.equal(attemptId, 'once'); reconciles++; return { kind: 'record', record }; },
			readRecord: async () => ({ ref: record, rawStatus: 'Accepted' }), releaseRecord: () => { }, dispose: () => { disposed = true; }
		};
		host.codeforcesClients.set('1:global', { windowId: 1, scope: 'global', session: { id: 'global', storageScope: 'global' }, client });
		host.codeforcesClients.set('1:workspace:other', { windowId: 1, session: { id: 'workspace:other', storageScope: 'workspace' }, client });
		await assert.rejects(host.prepareCodeforcesTask('workspace:other', 1, problem), /owner/);
		host.codeforcesClients.delete('1:workspace:other');
		await assert.rejects(host.prepareCodeforcesTask('global', 2, problem), /owner/);
		assert.equal((await host.prepareCodeforcesTask('global', 1, problem)).ownerKey, 'tourist');
		const sending = host.submitCodeforcesTask('global', 1, problem, payload, 'tourist', 'once');
		await assert.rejects(host.submitCodeforcesTask('global', 1, problem, payload, 'tourist', 'twice'), /busy/);
		await host.cancelCodeforcesTask('global', 1, 'other'); assert.equal(cancelled, false);
		await host.cancelCodeforcesTask('global', 1, 'once'); assert.equal((await sending).kind, 'unconfirmed');
		assert.equal((await host.reconcileCodeforcesAttempt('global', 1, 'once')).kind, 'record'); assert.equal(reconciles, 1);
		await assert.rejects(host.reconcileCodeforcesAttempt('global', 2, 'once'), /owner/);
		assert.equal(host.codeforcesRequests.size, 0);
		let actual = 'https://codeforces.com/problemset/problem/4/A?locale=en', parsed = 0;
		const readEvents = new EventEmitter(), readCookies = new EventEmitter(), readContents = { getURL: () => actual, isDestroyed: () => false, isLoading: () => false };
		const readView = {
			owner: { mainWindowId: 1 }, session: { id: 'global', storageScope: 'global', electronSession: { cookies: readCookies } }, getWebContentsView: () => ({ webContents: readContents }),
			onDidClose: listener => { readEvents.on('close', listener); return { dispose() { readEvents.removeListener('close', listener); } }; },
			onDidNavigate: listener => { readEvents.on('navigate', listener); return { dispose() { readEvents.removeListener('navigate', listener); } }; },
			onDidChangeLoadingState: listener => { readEvents.on('loading', listener); return { dispose() { readEvents.removeListener('loading', listener); } }; }
		};
		host._getBrowserView = () => readView;
		host.resolveBrowserProblem = require(path.join(root, 'extensions/becoder.oj-connect/out/browserProblem.js')).browserProblem;
		host.readStatementDocument = async (boundSession, target, signal, current) => {
			assert.equal(boundSession, readView.session); signal.throwIfAborted(); current();
			parsed++; return { ref: target, title: target.site === 'atcoder' ? 'Product' : 'Watermelon' };
		};
		host.openCodeforcesSession = async (owner, scope) => { languageSessions++; assert.equal(owner, 1); assert.equal(scope, 'global'); return 'global'; };
		const statement = await host.readBrowserOjProblem('view', 1, problem, 'cf-statement');
		assert.equal(statement.title, 'Watermelon'); assert.equal(parsed, 1);
		assert.equal(statement.languages, undefined, 'the statement does not wait for compiler HTTP'); assert.equal(languageReads, 0);
		await host.releaseBrowserOjProblem(1, 'cf-statement');
		assert.equal(host.ojReads.size, 0); assert.deepEqual(readEvents.eventNames(), []);
		const readSession = { id: 'global', storageScope: 'global' }; host.ojSession = () => readSession;
		assert.deepEqual((await host.readOjLanguages(1, 'global', problem, 'catalogue-1')).languages, languageOptions);
		actual = 'https://codeforces.com/group/private/contest/4/problem/A';
		await assert.rejects(host.readBrowserOjProblem('view', 1, problem, 'cf-changed'), /changed|route/); assert.equal(parsed, 1);
		actual = problem.url; await assert.rejects(host.readBrowserOjProblem('view', 2, problem, 'cf-owner'), /owner/); assert.equal(parsed, 1);
		for (const [failure, expected] of [['offline', 'unavailable'], ['codeforces-login-required', 'login-required']]) {
			languageFailure = failure;
			const result = await host.readOjLanguages(1, 'global', problem, 'catalogue-failure');
			assert.deepEqual(result.languages, []); assert.equal(result.languageError, expected);
		}
		languageFailure = 'codeforces-session-changed';
		await assert.rejects(host.readOjLanguages(1, 'global', problem, 'catalogue-changed'), /session-changed/);
		languageFailure = undefined;
		let entered; const started = new Promise(resolve => { entered = resolve; });
		holdLanguages = signal => new Promise((_, reject) => { entered(); signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
		const rejected = assert.rejects(host.readOjLanguages(1, 'global', problem, 'cancel-read'), /cancel/);
		await started; await host.cancelOjLanguageRead(1, 'cancel-read'); await rejected;
		holdLanguages = undefined;
		await host.cancelOjLanguageRead(1, 'early-cancel');
		await assert.rejects(host.readOjLanguages(1, 'global', problem, 'early-cancel'), /cancel/);
		assert.equal(host.ojReads.size, 0, 'catalogue cancellation does not leak requests');
		const atcoder = { site: 'atcoder', nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' };
		const catalogueCalls = { reads: languageReads, sessions: languageSessions };
		actual = atcoder.url;
		assert.equal((await host.readBrowserOjProblem('view', 1, atcoder, 'at-statement')).title, 'Product');
		assert.deepEqual({ reads: languageReads, sessions: languageSessions }, catalogueCalls, 'AtCoder keeps its existing reader without creating a CF session or requesting a CF form');
		await host.releaseBrowserOjProblem(1, 'at-statement');
		assert.equal(host.ojReads.size, 0); assert.deepEqual(readEvents.eventNames(), []); assert.equal(readCookies.listenerCount('changed'), 0);
		actual = problem.url;
		const catalogueSession = session.fromPartition('oj-readonly-catalogue-fixture');
		let atcoderMode = 'form';
		const electronNet = require('electron').net, originalNativeRequest = electronNet.request;
		electronNet.request = options => {
			assert.equal(options.method, 'GET'); assert.equal(options.url, 'https://atcoder.jp/contests/abc086/submit?taskScreenName=abc086_a'); assert.equal(options.session, catalogueSession);
			const request = new EventEmitter(); request.abort = () => { }; request.setHeader = () => { };
			request.end = () => queueMicrotask(() => {
				if (atcoderMode === 'login') { request.emit('redirect', 302, 'GET', 'https://atcoder.jp/login?continue=fixture'); return; }
				const response = new EventEmitter(); response.statusCode = 200; request.emit('response', response);
				response.emit('data', Buffer.from('<html><body><form action="/contests/abc086/submit" method="post"><input name="data.TaskScreenName" value="abc086_a"><select><option value="6001">C++23 (GCC 15.2)</option><option value="6002">C23 (GCC 14)</option><option value="9000">Python</option></select></form></body></html>')); response.emit('end');
			}); return request;
		};
		const atcoderSession = { ...readSession, electronSession: catalogueSession }; host.ojSession = () => atcoderSession;
		const atcoderOptions = await host.readOjLanguages(1, 'global', atcoder, 'atcoder-options');
		assert.deepEqual(atcoderOptions.languages.map(option => option.id), ['6001', '6002'], 'real native GET parses compiler choices from the separate contest submit form');
		atcoderMode = 'login';
		assert.equal((await host.readOjLanguages(1, 'global', atcoder, 'atcoder-login')).languageError, 'login-required');
		electronNet.request = originalNativeRequest; host.ojSession = () => readSession;
		assert.equal(disposed, false);
		let preparationCancelled = false;
		host.ojReads.set('preparation', { windowId: 1, operation: 'prepareCodeforces', cancel() { preparationCancelled = true; } });
		await BrowserViewMainService.prototype.cancelOjPreparations.call(host, 2); assert.equal(preparationCancelled, false);
		await BrowserViewMainService.prototype.cancelOjPreparations.call(host, 1); assert.equal(preparationCancelled, true);
		for (const name of ['lanqiaoRequests', 'lanqiaoClients', 'nowcoderRequests', 'nowcoderClients', 'nowcoderAttempts', 'atCoderAccounts', 'atCoderAccountReads', 'luoguRequests', 'luoguClients', 'atCoderRequests', 'atCoderRecords', 'atCoderAttempts', 'luoguAttempts']) { host[name] = new Map(); }
		await BrowserViewMainService.prototype.cancelOjOperations.call(host, 1);
		assert.equal(disposed, true); assert.equal(host.codeforcesClients.size, 0);
		await assert.rejects(host.prepareCodeforcesTask('global', 1, problem), /owner/);
		const cookies = new EventEmitter(), sessionEvents = [], watchers = new Map(); let navigate;
		let signingStarted, finishSigning, posts = 0;
		const watchedClient = new CodeforcesSessionClient({
			fetch: async url => new Response(url.endsWith('/') ? '<div id="header"><div class="lang-chooser"><a href="/profile/fixture">fixture</a><a href="/logout">Logout</a></div></div>' : url.includes('/submit?') ? cfForm : cfList()),
			getSigningCookie: () => new Promise(resolve => { finishSigning = resolve; signingStarted(); }),
			post: async () => { posts++; return { status: 200 }; }, onSessionChange: () => ({ dispose() { } })
		});
		const watcherHost = {
			_getBrowserView: () => ({
				owner: { mainWindowId: 1 }, session: { id: 'global' }, getWebContentsView: () => ({ webContents: { getURL: () => 'https://codeforces.com/', session: { cookies } } }),
				onDidNavigate(listener) { navigate = listener; return { dispose() { } }; }, onDidClose: () => ({ dispose() { } })
			}),
			ojReads: new Map(), ojSessionWatchers: watchers, codeforcesClients: new Map([['1:global', { windowId: 1, session: { id: 'global' }, client: watchedClient }]]), invalidateCodeforcesSession: BrowserViewMainService.prototype.invalidateCodeforcesSession, _onDidChangeOjSession: { fire: event => sessionEvents.push(event) }
		};
		try {
			await BrowserViewMainService.prototype.watchOjSession.call(watcherHost, 'view', 1);
			await BrowserViewMainService.prototype.watchOjSession.call(watcherHost, 'view', 1);
			assert.equal(cookies.listenerCount('changed'), 1);
			cookies.emit('changed', {}, { domain: '.codeforces.com', name: 'JSESSIONID', value: 'rotated' }, 'overwrite', true);
			cookies.emit('changed', {}, { domain: '.codeforces.com', name: 'JSESSIONID', value: 'rotated' }, 'explicit', false);
			assert.equal(sessionEvents.length, 0);
			navigate({ url: 'https://codeforces.com/enter' }); navigate({ url: 'https://codeforces.com/' }); navigate({ url: 'https://codeforces.com/' });
			assert.deepEqual(sessionEvents, [{ windowId: 1, site: 'codeforces' }, { windowId: 1, site: 'codeforces' }]);
			for (const route of ['enter', '', 'logout', '']) {
				await watchedClient.prepare(problem, new AbortController().signal);
				const started = new Promise(resolve => { signingStarted = resolve; });
				const sending = watchedClient.submit(problem, { ...payload, languageId: '89' }, 'fixture', 'navigation-' + sessionEvents.length, new AbortController().signal);
				await started; navigate({ url: 'https://codeforces.com/' + route }); finishSigning('fixture-signing-cookie');
				assert.equal((await sending).kind, 'not-sent', 'explicit account navigation invalidates the native generation before a delayed signing cookie returns');
				assert.equal(posts, 0, 'no source POST follows an account navigation');
			}
		} finally { watchedClient.dispose(); for (const watcher of watchers.values()) { watcher.dispose(); } }
		assert.equal(cookies.listenerCount('changed'), 0);
		const native = session.fromPartition('codeforces-host-fixture');
		let owner = 'fixture', accountReads = 0, challenge = false, identityChanges = 0, stallAccounts = false;
		const pendingBodies = [];
		let header = '';
		native.protocol.handle('https', request => {
			if (request.url === 'https://codeforces.com/profile/visitor') {
				return new Response('<title>visitor</title>' + header + '<main><a href="/profile/visitor">visitor</a></main>', { headers: { 'Content-Type': 'text/html' } });
			}
			assert.equal(request.url, 'https://codeforces.com/'); accountReads++;
			if (stallAccounts) { return new Response(new ReadableStream({ start(controller) { pendingBodies.push(controller); } })); }
			if (challenge) { return new Response('Denied', { status: 403, headers: { 'cf-mitigated': 'challenge' } }); }
			return new Response(owner
				? `<div id="header"><div class="lang-chooser"><a href="/profile/${owner}">${owner}</a><a href="/logout">Logout</a></div></div>`
				: '<div id="header"><a href="/enter">Enter</a><a href="/register">Register</a></div>');
		});
		const browserSession = {
			id: 'global', storageScope: 'global', electronSession: {
				cookies: native.cookies, fetch: (url, init) => native.fetch(url, { ...init, bypassCustomProtocolHandlers: false })
			}, connectStorage() { }
		};
		const nativeTraces = [];
		const nativeEvents = [];
		const nativeHost = {
			ojReads: new Map(), codeforcesClients: new Map(), windowsMainService: { getWindowById: id => [1, 2, 3].includes(id) ? { openedWorkspace: { id: 'fixture' } } : undefined },
			logService: { info(...args) { nativeTraces.push(args); } },
			instantiationService: { createInstance: () => browserSession }, environmentMainService: {}, applicationStorageMainService: {}, _ensureWindowCloseSubscription() { },
			_onDidChangeOjSession: { fire(event) { assert.equal(event.site, 'codeforces'); nativeEvents.push(event); identityChanges++; } }
		};
		for (const name of ['ojSession', 'openCodeforcesSession', 'codeforcesClient', 'readOjLogin', 'readCodeforcesLoginPage', 'invalidateCodeforcesSession']) { nativeHost[name] = BrowserViewMainService.prototype[name]; }
		try {
			await assert.rejects(nativeHost.openCodeforcesSession(99, 'global'), /owner/);
			await assert.rejects(nativeHost.openCodeforcesSession(1, 'ephemeral'), /persistent/);
			const id = await nativeHost.openCodeforcesSession(1, 'global');
			assert.equal(await nativeHost.openCodeforcesSession(1, 'global'), id);
			assert.equal(nativeHost.codeforcesClients.size, 1);
			const summaries = await Promise.all(Array.from({ length: 8 }, () => nativeHost.readOjLogin(id, 1, 'codeforces')));
			assert.equal(accountReads, 1, 'concurrent sidebar reads share the native account operation');
			assert.ok(summaries.every(summary => summary.state === 'signed-in' && summary.label === 'fixture'));
			assert.ok(nativeTraces.some(([prefix, event, details]) => prefix === '[OJ Connect CF]' && event === 'operation-complete' && details.windowId === 1 && details.phase === 'account'));
			await assert.rejects(nativeHost.readOjLogin(id, 2, 'codeforces'), /owner/);
			for (const value of ['rotated-one', 'rotated-two']) { await native.cookies.set({ url: 'https://codeforces.com/', name: 'JSESSIONID', value }); }
			assert.equal((await nativeHost.readOjLogin(id, 1, 'codeforces')).label, 'fixture');
			assert.equal(identityChanges, 0, 'ordinary cookie writes do not imply an account change');
			challenge = true; assert.equal((await nativeHost.readOjLogin(id, 1, 'codeforces')).state, 'unknown');
			assert.deepEqual(await nativeHost.readOjLogin(id, 1, 'codeforces', 'manual', true), { site: 'codeforces', state: 'unknown', needsVerification: true });
			assert.equal(identityChanges, 0, 'a challenge does not imply logout');
			challenge = false; owner = 'other';
			assert.equal((await nativeHost.readOjLogin(id, 1, 'codeforces')).label, 'other'); assert.equal(identityChanges, 1);
			owner = ''; assert.equal((await nativeHost.readOjLogin(id, 1, 'codeforces')).state, 'signed-out'); assert.equal(identityChanges, 2);
			assert.ok(nativeTraces.some(([, event, details]) => event === 'session-invalidated' && details.reason === 'identity-change'));
			await nativeHost.openCodeforcesSession(2, 'global');
			await nativeHost.readOjLogin(id, 2, 'codeforces');
			const isolatedClient = new CodeforcesSessionClient({ fetch: async () => new Response(stallAccounts ? new ReadableStream({ start(controller) { pendingBodies.push(controller); } }) : '<div id="header"><a href="/enter">Enter</a><a href="/register">Register</a></div>'), getSigningCookie: async () => undefined, post: async () => { throw new Error('No source POST in login fixture'); }, onSessionChange: () => ({ dispose() { } }) });
			nativeHost.codeforcesClients.set('3:workspace:fixture', { windowId: 3, session: { id: 'workspace:fixture', storageScope: 'workspace' }, client: isolatedClient });
			nativeEvents.length = 0; owner = 'shared';
			assert.equal((await nativeHost.readOjLogin(id, 1, 'codeforces')).label, 'shared', 'broadcast does not invalidate the successful source account read');
			assert.deepEqual(nativeEvents, [{ windowId: 1, site: 'codeforces' }, { windowId: 2, site: 'codeforces' }], 'verified identity changes refresh a peer with no browser tab, and isolate other workspaces');
			assert.equal((await nativeHost.readOjLogin(id, 2, 'codeforces')).label, 'shared');
			assert.equal(nativeEvents.length, 2, 'the peer refresh cannot cause an identity refresh loop');
			// Exercise the production isolated-world reader against a real (offline) Electron document.
			const tab = new WebContentsView({ webPreferences: { session: native, sandbox: true } });
			const webContents = tab.webContents;
			const view = {
				owner: { mainWindowId: 1 }, session: browserSession, getWebContentsView: () => tab, getState: () => ({}),
				onDidClose: () => ({ dispose() { } }),
				onDidNavigate(listener) {
					const notify = (_event, url, main = true) => { if (main) { listener({ url }); } };
					webContents.on('did-navigate', notify);
					webContents.on('did-navigate-in-page', notify);
					return { dispose() { webContents.off('did-navigate', notify); webContents.off('did-navigate-in-page', notify); } };
				}
			};
			nativeHost._getBrowserView = () => view;
			nativeHost.ojSessionWatchers = new Map();
			const profile = 'https://codeforces.com/profile/visitor';
			const showHeader = async html => {
				header = html;
				await webContents.loadURL(profile);
				await webContents.executeJavaScriptInIsolatedWorld(1007, [{ code: 'void 0' }]);
				return nativeHost.readOjLogin(id, 1, 'codeforces');
			};
			const signedInHeader = '<div id="header"><div class="lang-chooser"><a href="/profile/reader">reader</a><a href="/logout">Logout</a></div></div>';
			const signedOutHeader = '<div id="header"><a href="/enter">Enter</a><a href="/register">Register</a></div>';
			const decorated = '<div id="header"><div class="lang-chooser"><a href="/profile/reader"><b>reader</b> (me)</a><a href="/profile/reader">*</a></div></div>';
			const updateHeader = async html => {
				await webContents.executeJavaScript(`document.querySelector('#header').outerHTML = ${JSON.stringify(html)}; void 0`);
				return nativeHost.readOjLogin(id, 1, 'codeforces');
			};
			try {
				challenge = true; nativeEvents.length = 0;
				// A task-only page observes the regular header without becoming a user tab or an identity event.
				const listeners = () => ['destroyed', 'did-start-navigation', 'did-navigate', 'dom-ready', 'did-stop-loading', 'did-fail-load'].map(name => webContents.listenerCount(name));
				const baseline = listeners();
				const visit = () => nativeHost.readCodeforcesLoginPage('fixture', 1, id);
				await assert.rejects(nativeHost.readCodeforcesLoginPage('fixture', 2, id), /owner/);
				await assert.rejects(nativeHost.readCodeforcesLoginPage('fixture', 1, 'workspace:fixture'), /owner/);
				header = '<form id="challenge-form"></form>';
				await webContents.loadURL(profile);
				const waiting = visit();
				await assert.rejects(visit(), /busy/);
				await webContents.executeJavaScriptInIsolatedWorld(1007, [{ code: 'void 0' }]);
				header = signedInHeader;
				await webContents.loadURL(profile);
				assert.equal((await waiting).label, 'reader');
				assert.deepEqual(listeners(), baseline);
				assert.equal((await nativeHost.readOjLogin(id, 1, 'codeforces')).state, 'unknown');
				header = signedOutHeader;
				await webContents.loadURL(profile);
				assert.equal((await visit()).state, 'signed-out');
				header = '<form id="challenge-form"></form>';
				await webContents.loadURL(profile);
				assert.deepEqual(await visit(), { site: 'codeforces', state: 'unknown', needsVerification: true }, 'a persistent website challenge offers an explicit visit');
				assert.deepEqual(listeners(), baseline);
				const cancelled = visit();
				nativeHost.ojReads.get('cf-account-page:1').cancel();
				assert.deepEqual(await cancelled, { site: 'codeforces', state: 'unknown' });
				assert.deepEqual(listeners(), baseline);
				assert.equal(nativeHost.ojReads.size, 0);
				assert.deepEqual(nativeEvents, []);
				await BrowserViewMainService.prototype.watchOjSession.call(nativeHost, 'fixture', 1);
				assert.equal((await showHeader('')).state, 'unknown', 'the profile URL, title and body are not identity evidence');
				assert.equal((await showHeader(decorated.replace('/profile/reader', '/profile/another'))).state, 'unknown', 'different owners are ambiguous');
				assert.equal((await showHeader(signedOutHeader.replace('</div>', '<a href="/profile/reader">reader</a></div>'))).state, 'unknown', 'conflicting login controls');
				assert.deepEqual(await showHeader(signedInHeader), { site: 'codeforces', state: 'signed-in', label: 'reader', profileUrl: 'https://codeforces.com/profile/reader' });
				assert.equal((await showHeader(signedInHeader)).label, 'reader');
				assert.deepEqual(nativeEvents, [{ windowId: 1, site: 'codeforces', summaryOnly: true }], 'ordinary navigation with the same header does not refresh or invalidate submissions');
				assert.equal((await nativeHost.readOjLogin(id, 2, 'codeforces')).state, 'unknown', 'no other window can borrow this tab');
				assert.equal((await nativeHost.readOjLogin(id, 1, 'codeforces', 'manual', true)).label, 'reader', 'an available account header wins before a new visit');
				assert.equal((await showHeader('<form id="challenge-form"></form>')).state, 'unknown');
				assert.equal((await showHeader(signedInHeader)).label, 'reader');
				assert.equal(nativeEvents.length, 2, 'completing verification refreshes the same signed-in account');
				assert.equal((await showHeader(signedInHeader.replaceAll('reader', 'other'))).label, 'other');
				assert.equal((await showHeader(signedOutHeader)).state, 'signed-out');
				const beforeRefresh = nativeEvents.length;
				assert.equal((await updateHeader(signedInHeader)).label, 'reader', 'a sidebar refresh rereads the same document after login');
				assert.equal((await updateHeader('<div id="header"></div>')).state, 'unknown', 'missing controls do not confirm an old account');
				assert.equal((await updateHeader(decorated)).label, 'reader', 'the unique profile, not its markup or a logout URL, identifies the account');
				assert.equal((await updateHeader(signedOutHeader)).state, 'signed-out', 'a same-document logout discards the profile');
				assert.equal(nativeEvents.length, beforeRefresh, 'manual fallback reads cannot schedule their own refresh');
				assert.equal((await showHeader(decorated)).label, 'reader');
				assert.equal((await showHeader(signedInHeader)).label, 'reader');
				await webContents.executeJavaScript('history.pushState(null, "", "/enter")');
				assert.equal((await updateHeader(signedOutHeader)).state, 'signed-out', 'account navigation within a document still permits a fresh check');
				await webContents.executeJavaScript('history.pushState(null, "", "/profile/visitor")');
				assert.equal((await updateHeader(decorated)).label, 'reader');
				// Block just one header read until the tab has navigated to a different document.
				const originalRead = webContents.executeJavaScriptInIsolatedWorld;
				const startedRead = Promise.withResolvers(), delayedRead = Promise.withResolvers();
				webContents.executeJavaScriptInIsolatedWorld = () => {
					webContents.executeJavaScriptInIsolatedWorld = originalRead;
					startedRead.resolve();
					return delayedRead.promise;
				};
				const stale = nativeHost.readOjLogin(id, 1, 'codeforces');
				await startedRead.promise;
				assert.equal((await showHeader(signedOutHeader)).state, 'signed-out');
				delayedRead.resolve({ handle: 'reader' });
				assert.equal((await stale).state, 'unknown', 'an old document cannot overwrite the new login state');
				for (const reason of ['missing-header', 'missing-controls', 'conflicting-controls', 'superseded']) {
					assert.ok(nativeTraces.some(([, event, details]) => event === 'account-display' && details.reason === reason), reason);
				}
				assert.equal((await showHeader(signedInHeader)).label, 'reader');
				challenge = false;
				assert.equal((await nativeHost.readOjLogin(id, 1, 'codeforces')).label, 'shared', 'native evidence wins without changing the submission identity');
				challenge = true;
				assert.equal((await nativeHost.readOjLogin(id, 1, 'codeforces')).state, 'unknown', 'a superseded page cannot revive an old identity');
				assert.equal((await showHeader(signedInHeader)).label, 'reader');
			} finally {
				nativeHost.ojSessionWatchers.get('fixture')?.dispose();
				webContents.close();
			}
			assert.equal((await nativeHost.readOjLogin(id, 1, 'codeforces')).state, 'unknown', 'closed tabs cannot supply fresh evidence');
			challenge = false;
			stallAccounts = true;
			const pendingPeer = nativeHost.readOjLogin(id, 2, 'codeforces'), pendingIsolated = nativeHost.readOjLogin('workspace:fixture', 3, 'codeforces');
			await new Promise(resolve => setImmediate(resolve));
			nativeHost.invalidateCodeforcesSession('global', 1);
			assert.equal((await pendingPeer).state, 'unknown', 'account navigation invalidates peer reads from the previous identity');
			for (const body of pendingBodies) { try { body.enqueue(new TextEncoder().encode('<div id="header"><a href="/enter">Enter</a><a href="/register">Register</a></div>')); body.close(); } catch { /* An invalidated response may already have been cancelled. */ } }
			assert.equal((await pendingIsolated).state, 'signed-out', 'another Session account read is not cancelled');
			for (const name of ['lanqiaoRequests', 'lanqiaoClients', 'codeforcesRequests', 'nowcoderRequests', 'nowcoderClients', 'nowcoderAttempts', 'atCoderAccounts', 'atCoderAccountReads', 'luoguRequests', 'luoguClients', 'ojReads', 'atCoderRequests', 'atCoderRecords', 'atCoderAttempts', 'luoguAttempts']) { nativeHost[name] = new Map(); }
			await BrowserViewMainService.prototype.cancelOjOperations.call(nativeHost, 2);
			nativeEvents.length = 0; nativeHost.invalidateCodeforcesSession('global', 1);
			assert.deepEqual(nativeEvents, [{ windowId: 1, site: 'codeforces' }], 'a closed window is not notified');
			assert.doesNotMatch(JSON.stringify(nativeTraces), /fixture|rotated-one|rotated-two|reader|visitor|https:\/\//);
			assert.equal(BrowserWindow.getAllWindows().length, 0);
			console.log('Codeforces native host passed: fixed source identity, window ownership, busy/cancel, readonly reconcile, active CPH route, shared persistent Session, deduped login, rotation, challenge, shared identity refresh without loops, pending peer read invalidation, workspace isolation and closed window release.');
		} finally { for (const entry of nativeHost.codeforcesClients.values()) { entry.client.dispose(); } }
	} catch (error) { console.error(error.stack); process.exitCode = 1; }
	finally { app.exit(process.exitCode || 0); }
});
