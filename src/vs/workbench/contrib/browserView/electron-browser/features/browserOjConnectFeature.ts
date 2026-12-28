/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// eslint-disable-next-line local/code-import-patterns -- BeCoder's internal type-only extension bridge contract.
import type { IAtCoderPageRef, IAtCoderSourcePayload, RecordRef, RecordSnapshot, ProblemRef, ProblemReadOptions, ILuoguSourcePayload, INowcoderSourcePayload, ICodeforcesSourcePayload, ILanqiaoSourcePayload, LoginSummary, SubmissionOutcome } from 'becoder-oj-connect';
import { LanqiaoBridgeController, assertLanqiaoProblem, lanqiaoRecord } from '../../../../../platform/browserView/common/lanqiaoBridge.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { hasKey } from '../../../../../base/common/types.js';
import { timeout } from '../../../../../base/common/async.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ProxyChannel } from '../../../../../base/parts/ipc/common/ipc.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IMainProcessService } from '../../../../../platform/ipc/common/mainProcessService.js';
import { BrowserViewStorageScope, IBrowserViewService, ipcBrowserViewChannelName } from '../../../../../platform/browserView/common/browserView.js';
import { AtCoderBridgeController, AtCoderPageGeneration } from '../../../../../platform/browserView/common/atcoderBridge.js';
import { NowcoderBridgeController, assertNowcoderProblem } from '../../../../../platform/browserView/common/nowcoderBridge.js';
import { CodeforcesBridgeController, assertCodeforcesProblem } from '../../../../../platform/browserView/common/codeforcesBridge.js';
import { LuoguBridgeController, assertLuoguProblem } from '../../../../../platform/browserView/common/luoguBridge.js';
import type { BrowserEditorInput } from '../../common/browserEditorInput.js';
import { type IBrowserViewModel, IBrowserViewWorkbenchService } from '../../common/browserView.js';
import { atCoderTask, atCoderSubmitURL } from '../../../../../platform/browserView/common/atcoderWorkflow.js';
import { IEditorService, SIDE_GROUP } from '../../../../services/editor/common/editorService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';

function submissionPageURL(target: ProblemRef | RecordRef): string {
	if (!target || typeof target !== 'object') { throw new Error('oj-connect-problem-route'); }
	if (hasKey(target, { problem: true })) {
		if (typeof target.problem?.nativeId !== 'string') { throw new Error('lanqiao-invalid-record'); }
		const record = lanqiaoRecord(target.problem, target.id);
		if (target.url !== record.url) { throw new Error('lanqiao-invalid-record'); }
		return record.url;
	}
	if (target.site === 'lanqiao' && typeof target.nativeId === 'string') {
		assertLanqiaoProblem(target);
		return target.url;
	}
	if (target.site === 'codeforces' && typeof target.nativeId === 'string') {
		assertCodeforcesProblem(target);
		const [contest, index] = target.nativeId.split('/');
		return `https://codeforces.com/contest/${contest}/submit?problemIndex=${index}`;
	}
	if (target.site === 'atcoder' && typeof target.url === 'string' && target.url.length <= 2048) {
		const task = atCoderTask(target.url);
		if (task && target.nativeId === `${task.contestId}/${task.taskId}` && target.url === `https://atcoder.jp/contests/${task.contestId}/tasks/${task.taskId}`) {
			return atCoderSubmitURL(target.url);
		}
	}
	throw new Error('oj-connect-problem-route');
}

/** Fixed operations only. The command service supplies this window, never an extension-supplied window ID. */
export class BrowserOjConnectContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.ojConnect';
	private bridge: AtCoderBridgeController;
	private luoguBridge: LuoguBridgeController;
	private nowcoderBridge: NowcoderBridgeController;
	private codeforcesBridge: CodeforcesBridgeController;
	private lanqiaoBridge: LanqiaoBridgeController;
	constructor(
		@IEditorService editors: IEditorService,
		@IBrowserViewWorkbenchService browsers: IBrowserViewWorkbenchService,
		@ICommandService _commands: ICommandService,
		@IMainProcessService mainProcess: IMainProcessService,
		@IExtensionService extensions: IExtensionService,
	) {
		super();
		const service = ProxyChannel.toService<IBrowserViewService>(mainProcess.getChannel(ipcBrowserViewChannelName));
		const owner = mainWindow.vscodeWindowId;
		const generations = new AtCoderPageGeneration();
		const taskListeners = this._register(new DisposableMap<string>());
		const accountRefreshSites = new Set<LoginSummary['site']>();
		let accountRefresh: ReturnType<typeof setTimeout> | undefined;
		const refreshAccounts = (site: LoginSummary['site']) => {
			accountRefreshSites.add(site);
			if (accountRefresh) { clearTimeout(accountRefresh); }
			accountRefresh = setTimeout(() => {
				accountRefresh = undefined;
				const sites = [...accountRefreshSites];
				accountRefreshSites.clear();
				if (active()) { void _commands.executeCommand('becoder.ojConnect.refreshAccounts', { sites, manual: false }).catch(() => undefined); }
			}, 250);
		};
		this._register(toDisposable(() => { if (accountRefresh) { clearTimeout(accountRefresh); } accountRefreshSites.clear(); }));
		const pendingOrigins = this._register(new DisposableMap<IBrowserViewModel>());
		const siteViews = new Map<string, BrowserEditorInput>();
		const ownedInputs = new Set<BrowserEditorInput>();
		const findTask = (viewId: string) => [...ownedInputs].find(input => input.isTaskOnly && input.model?.id === viewId && !input.isDisposed());
		const reveal = (input: BrowserEditorInput) => editors.openEditor(input, { pinned: true }, SIDE_GROUP);
		let preparationEpoch = 0;
		let lifecycleEpoch = 0;
		const assertLifecycle = (epoch: number) => { if (epoch !== lifecycleEpoch) { throw new Error('oj-connect-stopped'); } };
		let preparationController = new AbortController();
		const cancelPreparation = () => {
			preparationEpoch++; preparationController.abort(); preparationController = new AbortController();
			void service.cancelOjPreparations(owner).catch(() => undefined);
		};
		const recordScopes = new Map<string, BrowserViewStorageScope>();
		// Bind accepted record URLs and unconfirmed attempt IDs to their native session.
		const luoguSessions = new Map<string, string>();
		const rememberLuogu = (outcome: SubmissionOutcome, sessionId: string) => {
			if (outcome.kind === 'record') { luoguSessions.set(outcome.record.url, sessionId); }
			else if (outcome.kind === 'unconfirmed') { luoguSessions.set(outcome.attemptId, sessionId); }
			return outcome;
		};
		const nowcoderSessions = new Map<string, string>();
		const rememberNowcoder = (outcome: SubmissionOutcome, sessionId: string) => {
			if (outcome.kind === 'record') { nowcoderSessions.set(outcome.record.url, sessionId); }
			else if (outcome.kind === 'unconfirmed') { nowcoderSessions.set(outcome.attemptId, sessionId); }
			return outcome;
		};
		const codeforcesSessions = new Map<string, string>();
		const lanqiaoSessions = new Map<string, string>();
		let lanqiaoEpoch = 0;
		const lanqiaoLoginReads = new Map<string, { cancelled: boolean }>();
		const cancelLanqiaoLogin = (requestId: string) => {
			if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(requestId)) { throw new Error('oj-login-request-id'); }
			const read = lanqiaoLoginReads.get(requestId);
			if (!read) { return Promise.resolve(); }
			read.cancelled = true; return service.cancelOjLoginRead(owner, requestId);
		};
		const stopLanqiaoLogins = () => {
			for (const requestId of lanqiaoLoginReads.keys()) { void cancelLanqiaoLogin(requestId).catch(() => undefined); }
			lanqiaoLoginReads.clear();
		};
		const rememberLanqiao = (outcome: SubmissionOutcome, sessionId: string) => {
			if (outcome.kind === 'record') { lanqiaoSessions.set(outcome.record.url, sessionId); }
			else if (outcome.kind === 'unconfirmed') { lanqiaoSessions.set(outcome.attemptId, sessionId); }
			return outcome;
		};
		const rememberCodeforces = (outcome: SubmissionOutcome, sessionId: string) => {
			if (outcome.kind === 'record') { codeforcesSessions.set(outcome.record.url, sessionId); }
			else if (outcome.kind === 'unconfirmed') { codeforcesSessions.set(outcome.attemptId, sessionId); }
			return outcome;
		};
		const recordLifetimes = new Map<string, AbortController>();
		const recordLifetime = (record: RecordRef) => {
			let controller = recordLifetimes.get(record.url);
			if (!controller) { controller = new AbortController(); recordLifetimes.set(record.url, controller); }
			return controller.signal;
		};
		const stopRecord = (record: RecordRef) => { recordLifetimes.get(record.url)?.abort(new Error('oj-connect-stopped')); recordLifetimes.delete(record.url); finishedRecords.delete(record.url); };
		const stopRecords = () => { for (const controller of recordLifetimes.values()) { controller.abort(new Error('oj-connect-stopped')); } recordLifetimes.clear(); };
		const assertRecord = (epoch: number, signal: AbortSignal) => { assertLifecycle(epoch); signal.throwIfAborted(); };
		const recordCancellations = new Map<string, Promise<void>>();
		const attemptScopes = new Map<string, BrowserViewStorageScope>();
		const attemptTimers = new Set<ReturnType<typeof setTimeout>>();
		this._register(toDisposable(() => { for (const timer of attemptTimers) { clearTimeout(timer); } attemptTimers.clear(); }));
		const busyViews = new Map<string, number>();
		const openingInputs = new Map<BrowserEditorInput, number>();
		const openingScopes = new WeakMap<BrowserEditorInput, BrowserViewStorageScope>();
		const finishedRecords = new Map<string, RecordSnapshot>();
		const closeIdle = () => {
			for (const input of ownedInputs) {
				const id = input.model?.id;
				if (openingInputs.has(input)) { continue; }
				if (id && (busyViews.has(id) || [...siteViews.values()].includes(input))) { continue; }
				if (!editors.editors.includes(input)) { input.dispose(); ownedInputs.delete(input); }
			}
		};
		const retain = (id: string) => { busyViews.set(id, (busyViews.get(id) ?? 0) + 1); };
		const release = (page: { viewId: string }) => {
			const count = (busyViews.get(page.viewId) ?? 0) - 1;
			if (count > 0) { busyViews.set(page.viewId, count); } else { busyViews.delete(page.viewId); }
			closeIdle();
		};
		const finishRead = (snapshot: RecordSnapshot, epoch: number) => {
			assertLifecycle(epoch);
			if (snapshot.phase === 'finished') { finishedRecords.set(snapshot.ref.url, snapshot); closeIdle(); }
			return snapshot;
		};
		const remember = (outcome: SubmissionOutcome, scope: BrowserViewStorageScope): SubmissionOutcome => {
			if (outcome.kind === 'record') { recordScopes.set(outcome.record.url, scope); }
			else if (outcome.kind === 'unconfirmed' && !attemptScopes.has(outcome.attemptId)) {
				attemptScopes.set(outcome.attemptId, scope);
				const timer = setTimeout(() => { attemptTimers.delete(timer); attemptScopes.delete(outcome.attemptId); closeIdle(); }, 600000);
				attemptTimers.add(timer);
			}
			return outcome;
		};
		const reconciled = (outcome: SubmissionOutcome, attemptId: string) => {
			const scope = attemptScopes.get(attemptId);
			if (scope === undefined) { throw new Error('oj-connect-session-scope-changed'); }
			remember(outcome, scope);
			if (outcome.kind !== 'unconfirmed') { attemptScopes.delete(attemptId); closeIdle(); }
			return outcome;
		};
		const canonical = (value: string) => { const url = new URL(value); url.hash = ''; return url.href; };
		const originOf = (value: string) => { try { return new URL(value).origin; } catch { return ''; } };
		const active = () => !!extensions.getExtensionsStatus()['becoder.oj-connect']?.activationStarted;
		this._register(service.onDidChangeOjSession(event => {
			if (event.windowId === owner) {
				if (!event.summaryOnly && (event.site === 'luogu' || event.site === 'nowcoder' || event.site === 'codeforces')) { for (const [url, record] of finishedRecords) { if (record.ref.problem.site === event.site) { finishedRecords.delete(url); } } }
				refreshAccounts(event.site);
			}
		}));
		// Ordinary tabs observe account transitions only. A lazy tab may first resolve at about:blank.
		const sessionWatches = new WeakMap<IBrowserViewModel, Promise<void>>();
		const watchSession = (model: IBrowserViewModel) => {
			const existing = sessionWatches.get(model);
			if (existing) { return existing; }
			const watch = service.watchOjSession(model.id, owner).catch(error => { sessionWatches.delete(model); throw error; });
			sessionWatches.set(model, watch);
			return watch;
		};
		const accountOrigins = new Set(['https://www.luogu.com.cn', 'https://atcoder.jp', 'https://ac.nowcoder.com', 'https://www.nowcoder.com', 'https://codeforces.com']);
		const observeOrigin = (model: IBrowserViewModel) => {
			if (!accountOrigins.has(originOf(model.url))) { return; }
			void watchSession(model).then(() => pendingOrigins.deleteAndDispose(model), () => undefined);
		};
		const watchBrowsers = () => {
			const live = new Set<IBrowserViewModel>();
			for (const input of browsers.getKnownBrowserViews().values()) {
				const model = input.model;
				if (input.isDisposed() || !model || model.storageScope === BrowserViewStorageScope.Ephemeral) { continue; }
				live.add(model);
				if (sessionWatches.has(model)) { continue; }
				if (!pendingOrigins.has(model)) { pendingOrigins.set(model, model.onDidNavigate(() => observeOrigin(model))); }
				observeOrigin(model);
			}
			for (const model of pendingOrigins.keys()) { if (!live.has(model)) { pendingOrigins.deleteAndDispose(model); } }
		};
		if (browsers.onDidChangeBrowserViews) { this._register(browsers.onDidChangeBrowserViews(watchBrowsers)); }
		watchBrowsers();
		const openPage = async (url: string, signal?: AbortSignal, scope?: BrowserViewStorageScope, mode: 'reuse' | 'fresh' | 'task' | 'account' = 'reuse', waitForLoad = true): Promise<BrowserEditorInput> => {
			const epoch = lifecycleEpoch;
			if (!active()) { throw new Error('oj-connect-extension-unavailable'); }
			if (scope !== undefined && await browsers.resolveStorageScope() !== scope) { throw new Error('oj-connect-session-scope-changed'); }
			const origin = new URL(url).origin;
			const candidates = mode !== 'reuse' ? [] : [...browsers.getKnownBrowserViews().values()].filter(item => {
				const storageScope = item.model?.storageScope ?? openingScopes.get(item);
				return !item.isDisposed() && storageScope !== BrowserViewStorageScope.Ephemeral && (scope === undefined || storageScope === scope)
					&& !!item.url && URL.parse(item.url)?.origin === origin && canonical(item.url) === canonical(url);
			});
			const preferred = siteViews.get(origin);
			if (candidates.length > 1 && !candidates.includes(preferred!)) { throw new Error('oj-connect-browser-ambiguous'); }
			let input = candidates.includes(preferred!) ? preferred : candidates[0];
			if (!input) {
				assertLifecycle(epoch);
				signal?.throwIfAborted();
				// Ephemeral tabs have intentionally isolated sessions. Never silently open a fresh account.
				if (preferred?.model && !preferred.isDisposed() && preferred.model.storageScope === BrowserViewStorageScope.Ephemeral) { throw new Error('Open the target problem in the existing temporary browser session first.'); }
				input = browsers.getOrCreateLazy(generateUuid(), mode === 'task' || mode === 'account' ? { url, isTaskOnly: true } : { url }); ownedInputs.add(input);
				if (scope !== undefined) { openingScopes.set(input, scope); }
			}
			openingInputs.set(input, (openingInputs.get(input) ?? 0) + 1);
			try {
				let abort: (() => void) | undefined;
				try {
					signal?.throwIfAborted();
					await Promise.race([input.resolve(), new Promise<never>((_resolve, reject) => { abort = () => reject(signal?.reason); signal?.addEventListener('abort', abort, { once: true }); })]);
				} finally { if (abort) { signal?.removeEventListener('abort', abort); } }
				const started = Date.now();
				while (Date.now() - started < 20000) {
					assertLifecycle(epoch);
					signal?.throwIfAborted();
					if (!active() || input.isDisposed()) { throw new Error('oj-connect-stopped'); }
					if (input.model && (!waitForLoad || !input.model.loading && originOf(input.model.url) === origin)) {
						if (input.model.storageScope === BrowserViewStorageScope.Ephemeral) { throw new Error('OJ Connect requires a persistent browser session.'); }
						if (scope !== undefined && input.model.storageScope !== scope) { throw new Error('oj-connect-session-scope-changed'); }
						// A one-shot login check is not an ordinary tab. Its header is read directly,
						// never published as the latest user page or as an account-change event.
						if (mode !== 'account') { await watchSession(input.model); }
						assertLifecycle(epoch); signal?.throwIfAborted();
						if (mode === 'reuse') { siteViews.set(origin, input); }
						retain(input.model.id); return input;
					}
					await timeout(100);
				}
				throw new Error('oj-connect-page-not-ready');
			} finally {
				const count = openingInputs.get(input)! - 1;
				if (count) { openingInputs.set(input, count); } else { openingInputs.delete(input); openingScopes.delete(input); }
				closeIdle();
			}
		};
		const luoguSessionId = async () => {
			if (!active()) { throw new Error('oj-connect-extension-unavailable'); }
			return service.openLuoguSession(owner, await browsers.resolveStorageScope());
		};
		const nowcoderSessionId = async () => {
			if (!active()) { throw new Error('oj-connect-extension-unavailable'); }
			return service.openNowcoderSession(owner, await browsers.resolveStorageScope());
		};
		const codeforcesSessionId = async () => {
			if (!active()) { throw new Error('oj-connect-extension-unavailable'); }
			return service.openCodeforcesSession(owner, await browsers.resolveStorageScope());
		};
		const lanqiaoSessionId = async () => {
			if (!active()) { throw new Error('oj-connect-extension-unavailable'); }
			return service.openLanqiaoSession(owner, await browsers.resolveStorageScope());
		};
		const closeVerification = async (input: BrowserEditorInput) => {
			const opened = editors.findEditors(input.resource).filter(item => item.editor === input);
			if (opened.length) { await editors.closeEditors(opened); }
		};
		const requestVerification = async (id: string, handle: string) => {
			const input = findTask(id);
			const current = () => !!input && active() && findTask(id) === input && this.bridge.progressHandle(id) === handle;
			let shown = false;
			try {
				if (!input || !current() || await _commands.executeCommand('_becoder.ojConnect.atcoder.verify') !== true || !current()) { return; }
				if (await browsers.resolveStorageScope() !== input.model?.storageScope || !current()) { return; }
				await reveal(input);
				shown = current() && editors.editors.includes(input);
				if (!shown) { await closeVerification(input); }
			} finally { await service.answerAtCoderVerification(id, owner, shown); }
		};
		this._register(service.onDidChangeAtCoderSubmission(event => {
			if (event.windowId !== owner || !active()) { return; }
			const handle = this.bridge.progressHandle(event.viewId);
			if (!handle) { return; }
			if (event.phase === 'verification-request') { void requestVerification(event.viewId, handle).catch(() => undefined); }
			else { void _commands.executeCommand('_becoder.ojConnect.atcoder.progress', handle, event.phase).catch(() => undefined); }
		}));
		this._register(service.onDidRequireLuoguCaptcha(event => {
			if (event.windowId !== owner || !active()) { return; }
			void _commands.executeCommand<string | undefined>('_becoder.ojConnect.luogu.askCaptcha', event.image, event.requestId)
				.then(answer => service.answerLuoguCaptcha(owner, event.requestId, answer), () => service.answerLuoguCaptcha(owner, event.requestId, undefined)).catch(() => undefined);
		}));
		this._register(service.onDidCancelLuoguCaptcha(event => {
			if (event.windowId === owner) { void _commands.executeCommand('_becoder.ojConnect.luogu.cancelCaptcha', event.requestId).catch(() => undefined); }
		}));
		this._register(CommandsRegistry.registerCommand('_becoder.ojConnect.luogu.getCaptcha', (_accessor, requestId: string) => service.getLuoguCaptcha(owner, requestId)));
		const readProblem = async (problem: ProblemRef, site: 'luogu' | 'atcoder' | 'nowcoder' | 'codeforces' | 'lanqiao', rawRequestId?: string, options?: ProblemReadOptions) => {
			if (problem?.site !== site) { throw new Error('oj-connect-problem-route'); }
			const requestId = rawRequestId ?? generateUuid();
			if (site === 'nowcoder') { assertNowcoderProblem(problem); return service.readOjProblem(await nowcoderSessionId(), owner, problem, requestId); }
			if (site === 'lanqiao') { assertLanqiaoProblem(problem); if (!options || !['c', 'cpp'].includes(options.family)) { throw new Error('lanqiao-source-family'); } }
			else if (site === 'codeforces') { assertCodeforcesProblem(problem); }
			else if (site === 'luogu') { assertLuoguProblem(problem); }
			else { const task = atCoderTask(problem.url); if (!task || problem.nativeId !== task.contestId + '/' + task.taskId) { throw new Error('oj-connect-problem-route'); } }
			if (site === 'luogu') { return service.readOjProblem(await luoguSessionId(), owner, problem, requestId); }
			const epoch = lifecycleEpoch, scope = await browsers.resolveStorageScope(); assertLifecycle(epoch);
			if (!active()) { throw new Error('oj-connect-extension-unavailable'); }
			const document = await service.readOjStatement(owner, scope, problem, requestId, options);
			const currentScope = await browsers.resolveStorageScope(); assertLifecycle(epoch); if (!active() || currentScope !== scope) { throw new Error('oj-connect-session-scope-changed'); }
			return document;
		};
		let accountCheck: { requestId: string; controller: AbortController } | undefined;
		let verificationScope: BrowserViewStorageScope | undefined;
		const stopAccountCheck = () => {
			verificationScope = undefined;
			accountCheck?.controller.abort();
			accountCheck = undefined;
		};
		if (browsers.onDidChangeStorageScope) { this._register(browsers.onDidChangeStorageScope(stopAccountCheck)); }
		this._register(toDisposable(stopAccountCheck));
		const refreshCodeforcesLogin = async (requestId: string) => {
			if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(requestId)) { throw new Error('oj-login-request-id'); }
			if (accountCheck) { throw new Error('oj-login-request-busy'); }
			const controller = new AbortController(), signal = controller.signal;
			accountCheck = { requestId, controller };
			const current = () => {
				signal.throwIfAborted();
				if (!active()) { throw new Error('oj-connect-stopped'); }
			};
			try {
				current(); const scope = await browsers.resolveStorageScope(); current();
				const sessionId = await service.openCodeforcesSession(owner, scope); current();
				const summary = await service.readOjLogin(sessionId, owner, 'codeforces', requestId, true); current();
				if (await browsers.resolveStorageScope() !== scope) { throw new Error('oj-connect-session-scope-changed'); }
				current();
				if (summary.state !== 'unknown' || !summary.needsVerification) {
					if (summary.state !== 'unknown') { verificationScope = undefined; }
					return summary;
				}
				// Only manual refresh can initiate this bounded, non-interactive homepage visit.
				const timer = setTimeout(() => controller.abort(), 20000);
				try {
					const input = await openPage('https://codeforces.com/', signal, scope, 'account', false);
					const viewId = input.model!.id;
					const close = () => {
						if (ownedInputs.delete(input) && !input.isDisposed()) { input.dispose(); }
					};
					signal.addEventListener('abort', close, { once: true });
					try {
						current();
						const result = await service.readCodeforcesLoginPage(viewId, owner, sessionId); current();
						if (await browsers.resolveStorageScope() !== scope) { throw new Error('oj-connect-session-scope-changed'); }
						current();
						verificationScope = result.needsVerification ? scope : undefined;
						return result;
					} finally { signal.removeEventListener('abort', close); release({ viewId }); }
				} finally { clearTimeout(timer); }
			} finally { if (accountCheck?.controller === controller) { accountCheck = undefined; } }
		};
		const loginSummary = async (site: 'luogu' | 'atcoder' | 'nowcoder' | 'codeforces' | 'lanqiao', requestId = generateUuid()): Promise<LoginSummary> => {
			if (site === 'lanqiao') {
				if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(requestId)) { throw new Error('oj-login-request-id'); }
				if (lanqiaoLoginReads.has(requestId)) { throw new Error('oj-login-request-busy'); }
				const read = { cancelled: false }, epoch = lifecycleEpoch, sessionEpoch = lanqiaoEpoch;
				lanqiaoLoginReads.set(requestId, read);
				const current = () => { assertLifecycle(epoch); if (read.cancelled || sessionEpoch !== lanqiaoEpoch || lanqiaoLoginReads.get(requestId) !== read || !active()) { throw new Error('lanqiao-login-cancelled'); } };
				try {
					current(); const scope = await browsers.resolveStorageScope(); current();
					const id = await service.openLanqiaoSession(owner, scope); current();
					const result = await service.readOjLogin(id, owner, site, requestId); current();
					const currentScope = await browsers.resolveStorageScope(); current();
					if (currentScope !== scope) { throw new Error('oj-connect-session-scope-changed'); }
					return result;
				} finally { if (lanqiaoLoginReads.get(requestId) === read) { lanqiaoLoginReads.delete(requestId); } }
			}
			if (site === 'codeforces') {
				const summary = await service.readOjLogin(await codeforcesSessionId(), owner, site);
				if (summary.state !== 'unknown') { verificationScope = undefined; }
				return summary;
			}
			if (site === 'nowcoder') { return service.readOjLogin(await nowcoderSessionId(), owner, site); }
			if (site === 'luogu') { return service.readOjLogin(await luoguSessionId(), owner, site); }
			try { return await service.readAtCoderLogin(owner, await browsers.resolveStorageScope()); }
			catch { return { site, state: 'unknown' }; }
		};
		// A prepared form owns its network lease across compiler and draft prompts. The
		// native transaction independently protects any work still settling after cancel.
		const submissionLeases = new WeakMap<object, { token: string; scope: BrowserViewStorageScope; cancelled: boolean }>();
		const prepareSubmission = async <T extends object>(open: (scope: BrowserViewStorageScope) => Promise<T>): Promise<T> => {
			const epoch = preparationEpoch, scope = await browsers.resolveStorageScope();
			const current = () => {
				if (epoch !== preparationEpoch || !active()) { throw new Error('oj-connect-stopped'); }
			};
			current();
			const token = await service.beginOjSubmission(owner, scope);
			try {
				current();
				const page = await open(scope);
				submissionLeases.set(page, { token, scope, cancelled: false });
				return page;
			} catch (error) {
				await service.endOjSubmission(owner, token).catch(() => undefined);
				throw error;
			}
		};
		// A cancellation can arrive while resolving the current browser scope, before native dispatch.
		const cancelSubmission = (page: object) => {
			const lease = submissionLeases.get(page);
			if (lease) { lease.cancelled = true; }
		};
		const submissionScope = (page: object, epoch: number) => {
			assertLifecycle(epoch);
			const lease = submissionLeases.get(page);
			if (!lease || lease.cancelled || !active()) { throw new Error('oj-connect-stopped'); }
			return lease.scope;
		};
		const releaseSubmission = (page: object) => {
			const lease = submissionLeases.get(page);
			if (lease) {
				submissionLeases.delete(page);
				void service.endOjSubmission(owner, lease.token).catch(() => undefined);
			}
		};
		const createBridge = () => new AtCoderBridgeController({
			newHandle: generateUuid,
			isPageCurrent: page => { const model = findTask(page.viewId)?.model; return !!model && canonical(model.url) === atCoderSubmitURL(page.url) && generations.isCurrent(page); },
			openTask: url => prepareSubmission(async scope => {
				const epoch = preparationEpoch;
				const submitURL = atCoderSubmitURL(url);
				const input = await openPage(submitURL, preparationController.signal, scope, 'task', false);
				const page = { viewId: input.model!.id };
				try {
					await service.prepareAtCoderTask(page.viewId, owner, url);
					const model = input.model!;
					if (/^\/login(?:$|\/)/.test(new URL(model.url).pathname)) { throw new Error('atcoder-login-required'); }
					if (canonical(model.url) !== submitURL) { throw new Error('oj-connect-page-changed'); }
					const listeners = new DisposableStore();
					taskListeners.set(model.id, listeners);
					listeners.add(model.onDidNavigate(() => generations.didNavigate(model.id)));
					listeners.add(model.onDidClose(() => generations.didNavigate(model.id)));
					listeners.add(toDisposable(() => generations.release(model.id)));
					const current = generations.capture({ viewId: model.id, url });
					if (epoch !== preparationEpoch || input.isDisposed() || input.model !== model || canonical(model.url) !== submitURL || !generations.isCurrent(current)) { throw new Error('oj-connect-page-changed'); }
					return current;
				} catch (error) { taskListeners.deleteAndDispose(page.viewId); release(page); throw error; }
			}),
			inspectTask: page => service.prepareAtCoderTask(page.viewId, owner, page.url),
			sendAndConfirm: async (page, payload) => {
				const epoch = lifecycleEpoch, scope = await browsers.resolveStorageScope();
				const input = findTask(page.viewId), model = input?.model;
				if (!input || submissionScope(page, epoch) !== scope || scope === BrowserViewStorageScope.Ephemeral || model?.storageScope !== scope) {
					return { kind: 'not-sent', reason: 'oj-connect-session-scope-changed' };
				}
				if (!generations.isCurrent(page) || canonical(model.url) !== atCoderSubmitURL(page.url)) { return { kind: 'not-sent', reason: 'oj-connect-page-changed' }; }
				const outcome = await service.sendAndConfirmAtCoderTask(page.viewId, owner, page.url, payload).finally(async () => {
					if (!input.isDisposed() && editors.editors.includes(input)) { await closeVerification(input).catch(() => undefined); }
				});
				assertLifecycle(epoch);
				remember(outcome, scope);
				return outcome;
			},
			readRecord: async record => {
				const epoch = lifecycleEpoch;
				const cached = finishedRecords.get(record.url);
				const scope = recordScopes.get(record.url);
				if (scope === undefined) { throw new Error('oj-connect-session-scope-changed'); }
				const signal = recordLifetime(record);
				await recordCancellations.get(record.url);
				if (await browsers.resolveStorageScope() !== scope) { throw new Error('oj-connect-session-scope-changed'); }
				assertRecord(epoch, signal);
				if (cached) { return cached; }
				const snapshot = await service.readAtCoderRecord(scope, owner, record);
				assertRecord(epoch, signal);
				return finishRead(snapshot, epoch);
			},
			reconcile: async attemptId => {
				const epoch = lifecycleEpoch;
				if (await browsers.resolveStorageScope() !== attemptScopes.get(attemptId)) { throw new Error('oj-connect-session-scope-changed'); }
				const outcome = await service.reconcileAtCoderAttempt(attemptId, owner);
				assertLifecycle(epoch); reconciled(outcome, attemptId);
				return outcome;
			},
			cancel: page => { cancelSubmission(page); return service.cancelAtCoderTask(page.viewId, owner); },
			release: page => { taskListeners.deleteAndDispose(page.viewId); releaseSubmission(page); release(page); }
		});
		const createLuoguBridge = () => new LuoguBridgeController({
			newHandle: generateUuid,
			isCurrent: () => active(),
			open: problem => prepareSubmission(async scope => {
				const epoch = preparationEpoch, id = await service.openLuoguSession(owner, scope);
				const form = await service.prepareLuoguTask(id, owner, problem);
				if (epoch !== preparationEpoch || !active()) { throw new Error('oj-connect-stopped'); }
				return { viewId: id, url: 'https://www.luogu.com.cn/', ownerKey: form.ownerKey, languages: form.languages };
			}),
			release: releaseSubmission,
			send: async (page, problem, payload, requestId) => {
				const epoch = lifecycleEpoch, scope = await browsers.resolveStorageScope();
				if (submissionScope(page, epoch) !== scope) { return { kind: 'not-sent', reason: 'oj-connect-session-scope-changed' }; }
				const outcome = await service.submitLuoguTask(page.viewId, owner, problem, payload, page.ownerKey, requestId);
				assertLifecycle(epoch);
				return rememberLuogu(outcome, page.viewId);
			},
			cancel: (page, requestId) => { cancelSubmission(page); return service.cancelLuoguTask(page.viewId, owner, requestId); },
			readRecord: async record => {
				const epoch = lifecycleEpoch;
				const id = luoguSessions.get(record.url);
				if (id === undefined) { throw new Error('oj-connect-session-scope-changed'); }
				const signal = recordLifetime(record);
				await recordCancellations.get(record.url);
				assertRecord(epoch, signal);
				if (await luoguSessionId() !== id) { throw new Error('oj-connect-session-scope-changed'); }
				assertRecord(epoch, signal);
				const cached = finishedRecords.get(record.url); if (cached) { return cached; }
				const snapshot = await service.readLuoguRecord(id, owner, record);
				assertRecord(epoch, signal);
				return finishRead(snapshot, epoch);
			},
			reconcile: async attemptId => {
				const epoch = lifecycleEpoch, id = luoguSessions.get(attemptId);
				if (id === undefined || await luoguSessionId() !== id) { throw new Error('oj-connect-session-scope-changed'); }
				const outcome = await service.reconcileLuoguAttempt(attemptId, owner);
				assertLifecycle(epoch);
				rememberLuogu(outcome, id);
				if (outcome.kind !== 'unconfirmed') { luoguSessions.delete(attemptId); }
				return outcome;
			}
		});
		const createNowcoderBridge = () => new NowcoderBridgeController({
			newHandle: generateUuid,
			isCurrent: () => active(),
			open: problem => prepareSubmission(async scope => {
				const epoch = preparationEpoch, id = await service.openNowcoderSession(owner, scope);
				const form = await service.prepareNowcoderTask(id, owner, problem);
				if (epoch !== preparationEpoch || !active()) { throw new Error('oj-connect-stopped'); }
				return { viewId: id, url: 'https://ac.nowcoder.com/', ownerKey: form.ownerKey, languages: form.languages };
			}),
			release: releaseSubmission,
			send: async (page, problem, payload, requestId) => {
				const epoch = lifecycleEpoch;
				if (await nowcoderSessionId() !== page.viewId) { throw new Error('oj-connect-session-scope-changed'); }
				submissionScope(page, epoch);
				const outcome = await service.submitNowcoderTask(page.viewId, owner, problem, payload, page.ownerKey, requestId);
				assertLifecycle(epoch);
				return rememberNowcoder(outcome, page.viewId);
			},
			cancel: (page, requestId) => { cancelSubmission(page); return service.cancelNowcoderTask(page.viewId, owner, requestId); },
			readRecord: async record => {
				const epoch = lifecycleEpoch;
				const id = nowcoderSessions.get(record.url);
				if (id === undefined) { throw new Error('oj-connect-session-scope-changed'); }
				const signal = recordLifetime(record);
				await recordCancellations.get(record.url);
				assertRecord(epoch, signal);
				if (await nowcoderSessionId() !== id) { throw new Error('oj-connect-session-scope-changed'); }
				assertRecord(epoch, signal);
				const cached = finishedRecords.get(record.url); if (cached) { return cached; }
				const snapshot = await service.readNowcoderRecord(id, owner, record);
				assertRecord(epoch, signal);
				return finishRead(snapshot, epoch);
			},
			reconcile: async attemptId => {
				const epoch = lifecycleEpoch, id = nowcoderSessions.get(attemptId);
				if (id === undefined || await nowcoderSessionId() !== id) { throw new Error('oj-connect-session-scope-changed'); }
				const outcome = await service.reconcileNowcoderAttempt(id, owner, attemptId);
				assertLifecycle(epoch);
				rememberNowcoder(outcome, id);
				if (outcome.kind !== 'unconfirmed') { nowcoderSessions.delete(attemptId); }
				return outcome;
			}
		});
		const createCodeforcesBridge = () => new CodeforcesBridgeController({
			newHandle: generateUuid,
			isCurrent: () => active(),
			open: problem => prepareSubmission(async scope => {
				const epoch = preparationEpoch, id = await service.openCodeforcesSession(owner, scope);
				const form = await service.prepareCodeforcesTask(id, owner, problem);
				if (epoch !== preparationEpoch || !active()) { throw new Error('oj-connect-stopped'); }
				if (await codeforcesSessionId() !== id) { throw new Error('oj-connect-session-scope-changed'); }
				if (epoch !== preparationEpoch || !active()) { throw new Error('oj-connect-stopped'); }
				return { viewId: id, url: 'https://codeforces.com/', ownerKey: form.ownerKey, languages: form.languages };
			}),
			release: releaseSubmission,
			send: async (page, problem, payload, requestId, signal) => {
				const epoch = lifecycleEpoch;
				if (await codeforcesSessionId() !== page.viewId) { throw new Error('oj-connect-session-scope-changed'); }
				signal.throwIfAborted();
				assertLifecycle(epoch);
				const outcome = await service.submitCodeforcesTask(page.viewId, owner, problem, payload, page.ownerKey, requestId);
				assertLifecycle(epoch);
				return rememberCodeforces(outcome, page.viewId);
			},
			cancel: (page, requestId) => service.cancelCodeforcesTask(page.viewId, owner, requestId),
			readRecord: async record => {
				const epoch = lifecycleEpoch, id = codeforcesSessions.get(record.url);
				if (id === undefined) { throw new Error('oj-connect-session-scope-changed'); }
				const signal = recordLifetime(record);
				await recordCancellations.get(record.url);
				assertRecord(epoch, signal);
				if (await codeforcesSessionId() !== id) { throw new Error('oj-connect-session-scope-changed'); }
				assertRecord(epoch, signal);
				const cached = finishedRecords.get(record.url); if (cached) { return cached; }
				const snapshot = await service.readCodeforcesRecord(id, owner, record);
				assertRecord(epoch, signal);
				return finishRead(snapshot, epoch);
			},
			reconcile: async attemptId => {
				const epoch = lifecycleEpoch, id = codeforcesSessions.get(attemptId);
				if (id === undefined || await codeforcesSessionId() !== id) { throw new Error('oj-connect-session-scope-changed'); }
				assertLifecycle(epoch);
				const outcome = await service.reconcileCodeforcesAttempt(id, owner, attemptId);
				assertLifecycle(epoch);
				rememberCodeforces(outcome, id);
				if (outcome.kind !== 'unconfirmed') { codeforcesSessions.delete(attemptId); }
				return outcome;
			}
		});
		const createLanqiaoBridge = () => new LanqiaoBridgeController({
			newHandle: generateUuid,
			isCurrent: page => active() && page.generation === lanqiaoEpoch,
			open: problem => prepareSubmission(async scope => {
				const preparation = preparationEpoch, epoch = lifecycleEpoch, context = lanqiaoEpoch, id = await service.openLanqiaoSession(owner, scope);
				const form = await service.prepareLanqiaoTask(id, owner, problem);
				assertLifecycle(epoch);
				if (preparation !== preparationEpoch || context !== lanqiaoEpoch || !active() || await lanqiaoSessionId() !== id) { await service.releaseLanqiaoPreparation(id, owner, form.ownerKey).catch(() => undefined); throw new Error('oj-connect-session-scope-changed'); }
				return { viewId: id, url: 'https://www.lanqiao.cn/', generation: context, ownerKey: form.ownerKey, languages: form.languages };
			}),
			send: async (page, problem, payload, requestId, signal) => {
				const epoch = lifecycleEpoch;
				if (await lanqiaoSessionId() !== page.viewId) { throw new Error('oj-connect-session-scope-changed'); }
				signal.throwIfAborted(); assertLifecycle(epoch);
				if (page.generation !== lanqiaoEpoch) { throw new Error('oj-connect-session-scope-changed'); }
				const outcome = await service.submitLanqiaoTask(page.viewId, owner, problem, payload, page.ownerKey, requestId);
				assertLifecycle(epoch); if (page.generation !== lanqiaoEpoch || await lanqiaoSessionId() !== page.viewId) { throw new Error('oj-connect-session-scope-changed'); } assertLifecycle(epoch); return rememberLanqiao(outcome, page.viewId);
			},
			cancel: (page, requestId) => service.cancelLanqiaoTask(page.viewId, owner, requestId),
			readProgress: async (page, requestId) => {
				const epoch = lifecycleEpoch;
				if (page.generation !== lanqiaoEpoch || await lanqiaoSessionId() !== page.viewId) { return undefined; }
				assertLifecycle(epoch);
				const value = await service.readLanqiaoProgress(page.viewId, owner, requestId);
				assertLifecycle(epoch);
				return page.generation === lanqiaoEpoch && await lanqiaoSessionId() === page.viewId ? value : undefined;
			},
			release: page => { releaseSubmission(page); void service.releaseLanqiaoPreparation(page.viewId, owner, page.ownerKey).catch(() => undefined); },
			readRecord: async record => {
				const epoch = lifecycleEpoch, context = lanqiaoEpoch, id = lanqiaoSessions.get(record.url), signal = recordLifetime(record);
				if (id === undefined || await lanqiaoSessionId() !== id) { throw new Error('oj-connect-session-scope-changed'); }
				await recordCancellations.get(record.url); assertRecord(epoch, signal);
				const snapshot = await service.readLanqiaoRecord(id, owner, record); assertRecord(epoch, signal); if (context !== lanqiaoEpoch || await lanqiaoSessionId() !== id) { throw new Error('oj-connect-session-scope-changed'); } assertRecord(epoch, signal); return snapshot;
			},
			reconcile: async attemptId => {
				const epoch = lifecycleEpoch, context = lanqiaoEpoch, id = lanqiaoSessions.get(attemptId);
				if (id === undefined || await lanqiaoSessionId() !== id) { throw new Error('oj-connect-session-scope-changed'); }
				assertLifecycle(epoch); const outcome = await service.reconcileLanqiaoAttempt(id, owner, attemptId); assertLifecycle(epoch); if (context !== lanqiaoEpoch || await lanqiaoSessionId() !== id) { throw new Error('oj-connect-session-scope-changed'); }
				rememberLanqiao(outcome, id); if (outcome.kind !== 'unconfirmed') { lanqiaoSessions.delete(attemptId); } return outcome;
			}
		});
		this.lanqiaoBridge = createLanqiaoBridge();
		const resetLanqiao = () => { lanqiaoEpoch++; stopLanqiaoLogins(); const previous = this.lanqiaoBridge; lanqiaoSessions.clear(); this.lanqiaoBridge = createLanqiaoBridge(); void previous.dispose(); };
		if (browsers.onDidChangeStorageScope) { this._register(browsers.onDidChangeStorageScope(() => { void service.cancelLanqiaoOperations(owner).catch(() => undefined); resetLanqiao(); })); }
		this._register(toDisposable(() => { stopLanqiaoLogins(); lanqiaoSessions.clear(); void this.lanqiaoBridge.dispose(); }));
		this.codeforcesBridge = createCodeforcesBridge();
		this.luoguBridge = createLuoguBridge();
		this.nowcoderBridge = createNowcoderBridge();
		this.bridge = createBridge();
		const closeBackground = () => { for (const input of ownedInputs) { if (!editors.editors.includes(input)) { input.dispose(); } } ownedInputs.clear(); };
		const reset = () => { lifecycleEpoch++; stopAccountCheck(); preparationEpoch++; resetLanqiao(); stopRecords(); recordScopes.clear(); luoguSessions.clear(); nowcoderSessions.clear(); codeforcesSessions.clear(); attemptScopes.clear(); finishedRecords.clear(); busyViews.clear(); const previous = this.bridge, luogu = this.luoguBridge, nowcoder = this.nowcoderBridge, codeforces = this.codeforcesBridge; this.bridge = createBridge(); this.luoguBridge = createLuoguBridge(); this.nowcoderBridge = createNowcoderBridge(); this.codeforcesBridge = createCodeforcesBridge(); void codeforces.dispose(); void nowcoder.dispose(); void previous.dispose(); void luogu.dispose(); void service.cancelOjOperations(owner).catch(() => undefined); closeBackground(); };
		this._register(extensions.onWillStop(reset));
		this._register(extensions.onDidChangeExtensions(event => { if (event.removed.some(item => item.identifier.value.toLowerCase() === 'becoder.oj-connect')) { reset(); } }));
		this._register(extensions.onDidChangeExtensionsStatus(ids => {
			if (ids.some(id => id.value.toLowerCase() === 'becoder.oj-connect') && !extensions.getExtensionsStatus()['becoder.oj-connect']?.activationStarted) { reset(); }
		}));
		this._register(toDisposable(() => { lifecycleEpoch++; stopRecords(); recordScopes.clear(); luoguSessions.clear(); nowcoderSessions.clear(); codeforcesSessions.clear(); attemptScopes.clear(); void this.bridge.dispose(); void this.luoguBridge.dispose(); void this.nowcoderBridge.dispose(); void this.codeforcesBridge.dispose(); void service.cancelOjOperations(owner).catch(() => undefined); closeBackground(); }));
		const luoguPrefix = '_becoder.ojConnect.luogu.';
		const releaseLuoguRecord = (record: RecordRef): Promise<void> => {
			stopRecord(record);
			const id = luoguSessions.get(record.url);
			if (id === undefined) { return Promise.resolve(); }
			const previous = recordCancellations.get(record.url);
			const pending = (async () => {
				await previous;
				await service.updateLuoguSession(id, owner, 'releaseLuoguRecord', record);
			})();
			recordCancellations.set(record.url, pending);
			return pending.finally(() => { if (recordCancellations.get(record.url) === pending) { recordCancellations.delete(record.url); } });
		};
		this._register(CommandsRegistry.registerCommand(luoguPrefix + 'cancelRecord', (_accessor, record: RecordRef) => releaseLuoguRecord(record)));
		const nowcoderPrefix = '_becoder.ojConnect.nowcoder.';
		const releaseNowcoderRecord = (record: RecordRef): Promise<void> => {
			stopRecord(record);
			const id = nowcoderSessions.get(record.url);
			if (id === undefined) { return Promise.resolve(); }
			const previous = recordCancellations.get(record.url);
			const pending = (async () => {
				await previous;
				await service.releaseNowcoderRecord(id, owner, record);
			})();
			recordCancellations.set(record.url, pending);
			return pending.finally(() => { if (recordCancellations.get(record.url) === pending) { recordCancellations.delete(record.url); } });
		};
		this._register(CommandsRegistry.registerCommand(nowcoderPrefix + 'cancelRecord', (_accessor, record: RecordRef) => releaseNowcoderRecord(record)));
		const codeforcesPrefix = '_becoder.ojConnect.codeforces.';
		const releaseCodeforcesRecord = (record: RecordRef): Promise<void> => {
			stopRecord(record);
			const id = codeforcesSessions.get(record.url);
			if (id === undefined) { return Promise.resolve(); }
			const previous = recordCancellations.get(record.url);
			const pending = (async () => { await previous; await service.releaseCodeforcesRecord(id, owner, record); })();
			recordCancellations.set(record.url, pending);
			return pending.finally(() => { if (recordCancellations.get(record.url) === pending) { recordCancellations.delete(record.url); } });
		};
		this._register(CommandsRegistry.registerCommand(codeforcesPrefix + 'cancelRecord', (_accessor, record: RecordRef) => releaseCodeforcesRecord(record)));
		const lanqiaoPrefix = '_becoder.ojConnect.lanqiao.';
		const releaseLanqiaoRecord = async (record: RecordRef) => {
			stopRecord(record); const id = lanqiaoSessions.get(record.url); if (id === undefined) { return; }
			const previous = recordCancellations.get(record.url);
			const pending = (async () => { await previous; await service.releaseLanqiaoRecord(id, owner, record); })();
			recordCancellations.set(record.url, pending);
			try { await pending; } finally { if (recordCancellations.get(record.url) === pending) { recordCancellations.delete(record.url); } }
		};
		this._register(CommandsRegistry.registerCommand(lanqiaoPrefix + 'cancelRecord', (_accessor, record: RecordRef) => releaseLanqiaoRecord(record)));
		this._register(CommandsRegistry.registerCommand(lanqiaoPrefix + 'prepare', (_accessor, problem: ProblemRef, uri: string) => this.lanqiaoBridge.prepare(problem, uri)));
		this._register(CommandsRegistry.registerCommand(lanqiaoPrefix + 'send', (_accessor, handle: string, payload: ILanqiaoSourcePayload) => this.lanqiaoBridge.send(handle, payload)));
		this._register(CommandsRegistry.registerCommand(lanqiaoPrefix + 'readProgress', (_accessor, handle: string) => this.lanqiaoBridge.readProgress(handle)));
		this._register(CommandsRegistry.registerCommand(lanqiaoPrefix + 'cancel', (_accessor, handle: string) => this.lanqiaoBridge.cancel(handle)));
		this._register(CommandsRegistry.registerCommand(lanqiaoPrefix + 'release', (_accessor, handle: string) => this.lanqiaoBridge.release(handle)));
		this._register(CommandsRegistry.registerCommand(lanqiaoPrefix + 'readRecord', (_accessor, record: RecordRef) => this.lanqiaoBridge.readRecord(record)));
		this._register(CommandsRegistry.registerCommand(lanqiaoPrefix + 'reconcile', (_accessor, id: string) => this.lanqiaoBridge.reconcile(id)));
		this._register(CommandsRegistry.registerCommand(lanqiaoPrefix + 'cancelPreparation', cancelPreparation));
		this._register(CommandsRegistry.registerCommand(lanqiaoPrefix + 'readProblem', (_accessor, problem: ProblemRef, requestId: string, options: ProblemReadOptions) => readProblem(problem, 'lanqiao', requestId, options)));
		this._register(CommandsRegistry.registerCommand(lanqiaoPrefix + 'cancelStatementRead', (_accessor, id: string) => service.cancelOjStatementRead(owner, id)));
		this._register(CommandsRegistry.registerCommand(lanqiaoPrefix + 'loginSummary', (_accessor, requestId?: string) => loginSummary('lanqiao', requestId)));
		this._register(CommandsRegistry.registerCommand(lanqiaoPrefix + 'cancelLoginSummary', (_accessor, requestId: string) => cancelLanqiaoLogin(requestId)));
		this._register(CommandsRegistry.registerCommand('_becoder.ojConnect.openSubmissionPage', async (_accessor, target: ProblemRef | RecordRef) => {
			const url = submissionPageURL(target);
			const epoch = lifecycleEpoch, scope = await browsers.resolveStorageScope();
			assertLifecycle(epoch);
			if (scope === BrowserViewStorageScope.Ephemeral) { throw new Error('OJ Connect requires a persistent browser session.'); }
			// Even an exact URL match may be a draft or a stalled verification document.
			const input = await openPage(url, undefined, scope, 'fresh', false);
			const viewId = input.model!.id;
			try { await reveal(input); } finally { release({ viewId }); }
		}));
		this._register(CommandsRegistry.registerCommand(lanqiaoPrefix + 'login', async () => {
			await lanqiaoSessionId();
			const input = await openPage('https://passport.lanqiao.cn/login/', undefined, await browsers.resolveStorageScope(), 'reuse', false);
			try { await reveal(input); } finally { release({ viewId: input.model!.id }); }
		}));
		this._register(CommandsRegistry.registerCommand('_becoder.ojConnect.releaseRecord', async (_accessor, record: RecordRef) => {
			if (record?.problem.site === 'lanqiao') { await releaseLanqiaoRecord(record); }
			else if (record?.problem.site === 'luogu') { await releaseLuoguRecord(record); }
			else if (record?.problem.site === 'nowcoder') { await releaseNowcoderRecord(record); }
			else if (record?.problem.site === 'codeforces') { await releaseCodeforcesRecord(record); }
			else if (record) {
				stopRecord(record);
				const scope = recordScopes.get(record.url);
				if (scope !== undefined) {
					const pending = service.releaseAtCoderRecord(scope, owner, record);
					recordCancellations.set(record.url, pending);
					try { await pending; } finally { if (recordCancellations.get(record.url) === pending) { recordCancellations.delete(record.url); } }
				}
			}
		}));
		for (const site of ['luogu', 'atcoder', 'nowcoder', 'codeforces'] as const) {
			const origin = site === 'luogu' ? 'https://www.luogu.com.cn' : site === 'nowcoder' ? 'https://www.nowcoder.com' : site === 'codeforces' ? 'https://codeforces.com' : 'https://atcoder.jp';
			this._register(CommandsRegistry.registerCommand('_becoder.ojConnect.' + site + '.login', async () => {
				// Explicit login is interactive: show the browser while the website loads.
				// Background problem and submission operations still require a ready document.
				const input = await openPage(origin + (site === 'luogu' ? '/auth/login' : site === 'nowcoder' ? '/login?callBack=' + encodeURIComponent('https://ac.nowcoder.com/') : site === 'codeforces' ? '/enter' : '/login'), undefined, await browsers.resolveStorageScope(), 'reuse', false);
				try { await reveal(input); } finally { release({ viewId: input.model!.id }); }
			}));
		}
		this._register(CommandsRegistry.registerCommand(luoguPrefix + 'cancelPreparation', cancelPreparation));
		this._register(CommandsRegistry.registerCommand('_becoder.ojConnect.atcoder.cancelPreparation', cancelPreparation));
		this._register(CommandsRegistry.registerCommand(luoguPrefix + 'prepare', (_accessor, problem: ProblemRef, sourceUri: string) => this.luoguBridge.prepare(problem, sourceUri)));
		this._register(CommandsRegistry.registerCommand(luoguPrefix + 'send', (_accessor, handle: string, payload: ILuoguSourcePayload) => this.luoguBridge.send(handle, payload)));
		this._register(CommandsRegistry.registerCommand(luoguPrefix + 'cancel', (_accessor, handle: string) => this.luoguBridge.cancel(handle)));
		this._register(CommandsRegistry.registerCommand(luoguPrefix + 'release', (_accessor, handle: string) => this.luoguBridge.release(handle)));
		this._register(CommandsRegistry.registerCommand(luoguPrefix + 'readRecord', (_accessor, record: RecordRef) => this.luoguBridge.readRecord(record)));
		this._register(CommandsRegistry.registerCommand(luoguPrefix + 'reconcile', (_accessor, attemptId: string) => this.luoguBridge.reconcile(attemptId)));
		this._register(CommandsRegistry.registerCommand(luoguPrefix + 'readProblem', (_accessor, problem: ProblemRef, requestId?: string) => readProblem(problem, 'luogu', requestId)));
		this._register(CommandsRegistry.registerCommand(luoguPrefix + 'cancelStatementRead', (_accessor, requestId: string) => service.cancelOjStatementRead(owner, requestId)));
		this._register(CommandsRegistry.registerCommand(luoguPrefix + 'loginSummary', () => loginSummary('luogu')));
		this._register(CommandsRegistry.registerCommand(nowcoderPrefix + 'cancelPreparation', cancelPreparation));
		this._register(CommandsRegistry.registerCommand(nowcoderPrefix + 'prepare', (_accessor, problem: ProblemRef, sourceUri: string) => this.nowcoderBridge.prepare(problem, sourceUri)));
		this._register(CommandsRegistry.registerCommand(nowcoderPrefix + 'send', (_accessor, handle: string, payload: INowcoderSourcePayload) => this.nowcoderBridge.send(handle, payload)));
		this._register(CommandsRegistry.registerCommand(nowcoderPrefix + 'cancel', (_accessor, handle: string) => this.nowcoderBridge.cancel(handle)));
		this._register(CommandsRegistry.registerCommand(nowcoderPrefix + 'release', (_accessor, handle: string) => this.nowcoderBridge.release(handle)));
		this._register(CommandsRegistry.registerCommand(nowcoderPrefix + 'readRecord', (_accessor, record: RecordRef) => this.nowcoderBridge.readRecord(record)));
		this._register(CommandsRegistry.registerCommand(nowcoderPrefix + 'reconcile', (_accessor, attemptId: string) => this.nowcoderBridge.reconcile(attemptId)));
		this._register(CommandsRegistry.registerCommand(nowcoderPrefix + 'readProblem', (_accessor, problem: ProblemRef, requestId?: string) => readProblem(problem, 'nowcoder', requestId)));
		this._register(CommandsRegistry.registerCommand(nowcoderPrefix + 'cancelStatementRead', (_accessor, requestId: string) => service.cancelOjStatementRead(owner, requestId)));
		this._register(CommandsRegistry.registerCommand(nowcoderPrefix + 'loginSummary', () => loginSummary('nowcoder')));
		this._register(CommandsRegistry.registerCommand(codeforcesPrefix + 'cancelPreparation', cancelPreparation));
		this._register(CommandsRegistry.registerCommand(codeforcesPrefix + 'prepare', (_accessor, problem: ProblemRef, sourceUri: string) => this.codeforcesBridge.prepare(problem, sourceUri)));
		this._register(CommandsRegistry.registerCommand(codeforcesPrefix + 'send', (_accessor, handle: string, payload: ICodeforcesSourcePayload) => this.codeforcesBridge.send(handle, payload)));
		this._register(CommandsRegistry.registerCommand(codeforcesPrefix + 'cancel', (_accessor, handle: string) => this.codeforcesBridge.cancel(handle)));
		this._register(CommandsRegistry.registerCommand(codeforcesPrefix + 'release', (_accessor, handle: string) => this.codeforcesBridge.release(handle)));
		this._register(CommandsRegistry.registerCommand(codeforcesPrefix + 'readRecord', (_accessor, record: RecordRef) => this.codeforcesBridge.readRecord(record)));
		this._register(CommandsRegistry.registerCommand(codeforcesPrefix + 'reconcile', (_accessor, attemptId: string) => this.codeforcesBridge.reconcile(attemptId)));
		this._register(CommandsRegistry.registerCommand(codeforcesPrefix + 'readProblem', (_accessor, problem: ProblemRef, requestId?: string) => readProblem(problem, 'codeforces', requestId)));
		this._register(CommandsRegistry.registerCommand(codeforcesPrefix + 'refreshLogin', (_accessor, requestId: string) => refreshCodeforcesLogin(requestId)));
		this._register(CommandsRegistry.registerCommand(codeforcesPrefix + 'cancelLoginRefresh', (_accessor, requestId: string) => {
			if (accountCheck && requestId === accountCheck.requestId) { stopAccountCheck(); }
		}));
		this._register(CommandsRegistry.registerCommand(codeforcesPrefix + 'verifyLogin', async () => {
			const scope = verificationScope;
			if (scope === undefined || !active()) { return; }
			verificationScope = undefined;
			const input = await openPage('https://codeforces.com/', undefined, scope, 'fresh', false);
			const viewId = input.model!.id;
			try { await reveal(input); } finally { release({ viewId }); }
		}));
		this._register(CommandsRegistry.registerCommand(codeforcesPrefix + 'loginSummary', () => loginSummary('codeforces')));
		this._register(CommandsRegistry.registerCommand('_becoder.ojConnect.atcoder.readProblem', (_accessor, problem: ProblemRef, requestId?: string) => readProblem(problem, 'atcoder', requestId)));
		this._register(CommandsRegistry.registerCommand('_becoder.ojConnect.atcoder.cancelStatementRead', (_accessor, requestId: string) => service.cancelOjStatementRead(owner, requestId)));
		this._register(CommandsRegistry.registerCommand(codeforcesPrefix + 'cancelStatementRead', (_accessor, requestId: string) => service.cancelOjStatementRead(owner, requestId)));
		for (const site of ['atcoder', 'codeforces', 'lanqiao'] as const) {
			const languagePrefix = '_becoder.ojConnect.' + site + '.';
			this._register(CommandsRegistry.registerCommand(languagePrefix + 'cancelLanguageRead', (_accessor, requestId: string) => service.cancelOjLanguageRead(owner, requestId)));
			this._register(CommandsRegistry.registerCommand(languagePrefix + 'readLanguages', async (_accessor, problem: ProblemRef, requestId: string) => {
				if (problem?.site !== site || !active()) { throw new Error('oj-connect-problem-route'); }
				const epoch = lifecycleEpoch, scope = await browsers.resolveStorageScope();
				assertLifecycle(epoch);
				const result = await service.readOjLanguages(owner, scope, problem, requestId);
				assertLifecycle(epoch);
				if (await browsers.resolveStorageScope() !== scope) { throw new Error('oj-connect-session-scope-changed'); }
				return result;
			}));
		}
		this._register(CommandsRegistry.registerCommand('_becoder.ojConnect.atcoder.loginSummary', () => loginSummary('atcoder')));
		const prefix = '_becoder.ojConnect.atcoder.';
		this._register(CommandsRegistry.registerCommand(prefix + 'openTask', (_accessor, url: string, uri: string) => this.bridge.openTask(url, uri)));
		this._register(CommandsRegistry.registerCommand(prefix + 'inspectTask', (_accessor, page: IAtCoderPageRef) => this.bridge.inspectTask(page)));
		this._register(CommandsRegistry.registerCommand(prefix + 'sendAndConfirm', (_accessor, page: IAtCoderPageRef, payload: IAtCoderSourcePayload) => this.bridge.sendAndConfirm(page, payload)));
		this._register(CommandsRegistry.registerCommand(prefix + 'readRecord', (_accessor, record: RecordRef) => this.bridge.readRecord(record)));
		this._register(CommandsRegistry.registerCommand(prefix + 'reconcile', (_accessor, attemptId: string) => this.bridge.reconcile(attemptId)));
		this._register(CommandsRegistry.registerCommand(prefix + 'cancel', (_accessor, page: IAtCoderPageRef) => this.bridge.cancel(page)));
		this._register(CommandsRegistry.registerCommand(prefix + 'release', (_accessor, page: IAtCoderPageRef) => this.bridge.release(page)));
	}
}

registerWorkbenchContribution2(BrowserOjConnectContribution.ID, BrowserOjConnectContribution, WorkbenchPhase.BlockRestore);
