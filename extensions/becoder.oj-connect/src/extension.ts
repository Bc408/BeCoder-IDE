/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { fileURLToPath } from 'url';
import * as path from 'path';
import { randomUUID, createHash } from 'crypto';
import * as vscode from 'vscode';
import type { IBeaconAcquisition, IBeaconCollectionScope } from 'becoder-beacon';
import { toBeaconProblemRecord, toBeaconVerdictRecord } from './beaconRecords';
import { resolveBeaconProblemId } from './browserProblem';
import { StatementCacheClient } from './statementCache';
import type { StatementTranslationTicket, StatementVersion } from 'becoder-oj-connect';
import type { BeCoderIdeApi, SourceImportLease } from 'becoder-source';
import { CommandBrowserHost, CommandLuoguHost, CommandNowcoderHost, CommandCodeforcesHost, CommandLanqiaoHost } from './browserHost';
import { LanqiaoAdapter } from './adapters/lanqiao/adapter';
import { AtCoderAdapter } from './adapters/atcoder/adapter';
import { CodeforcesAdapter } from './adapters/codeforces/adapter';
import { NowcoderAdapter } from './adapters/nowcoder/adapter';
import { LuoguAdapter } from './adapters/luogu/adapter';
import { SubmissionController } from './workflowController';
import { ImportController, browserImportTarget } from './importController';
import { readDirectories, readImportSettings, type ProblemImportSettings, type SiteId } from './settings';
import { resolveProblem, sameProblem, type ProblemResolution } from './problemResolver';
import { ProblemPanel } from './views/problemPanel';
import { RecordPanel } from './views/recordPanel';
import { LoginView } from './views/loginView';
import { sites as accountSites } from './views/loginModel';
import { LuoguCaptcha } from './views/luoguCaptcha';
import { cphSamples } from './cphHost';
import { companionContestTitle, problemImportTarget } from './importTarget';
import { OperationError } from './operationError';
import { isCodeforcesAccessError, lanqiaoRecovery, notifyError, siteNames, userError } from './messages';
import { OjPreferences } from './preferences';
import { readPresentation, type ImportPresentation, type RecordPresentation, type SourceLayout } from './presentation';
import { validateLanguageCatalogue, validateProblemRef, validateOutcome, type LanguageCatalogue, type ProblemRef, type ProblemDocument, type RecordRef, type RecordSnapshot, type SubmissionOutcome, type ISourceSnapshot } from './domain';

export async function readProblemLanguages(problem: ProblemRef, signal: AbortSignal): Promise<LanguageCatalogue> {
	if (signal.aborted) { throw new Error('oj-connect-operation-cancelled'); }
	if (problem.site !== 'atcoder' && problem.site !== 'codeforces' && problem.site !== 'lanqiao') { return { languages: [], languageError: 'unavailable' }; }
	const command = '_becoder.ojConnect.' + problem.site;
	const requestId = randomUUID();
	let abort!: () => void;
	try {
		return await new Promise<LanguageCatalogue>((resolve, reject) => {
			abort = () => {
				void vscode.commands.executeCommand(command + '.cancelLanguageRead', requestId).then(undefined, () => undefined);
				reject(new Error('oj-connect-operation-cancelled'));
			};
			signal.addEventListener('abort', abort, { once: true });
			void vscode.commands.executeCommand(command + '.readLanguages', problem, requestId).then(raw => {
				if (signal.aborted) { return; }
				try { resolve(validateLanguageCatalogue(raw, problem.site)); } catch (error) { reject(error); }
			}, reject);
		});
	} finally { signal.removeEventListener('abort', abort); }
}

let controller: SubmissionController | undefined;
export async function activate(context: vscode.ExtensionContext) {
	const configuration = () => vscode.workspace.getConfiguration('becoder.ojConnect');
	const preferences = new OjPreferences({
		get: <T>(key: string) => configuration().get<T>(key),
		update: (key, value) => configuration().update(key, value, vscode.ConfigurationTarget.Global)
	});
	const execute = async (command: string, ...args: unknown[]) => vscode.commands.executeCommand(command, ...args);
	const translationProgress = new Map<string, (completed: number, total: number, phase?: 'waiting' | 'receiving' | 'validating' | 'saving' | 'retry') => void>();
	const translationRequests = new Map<AbortSignal, string>();
	let translationLog: vscode.OutputChannel | undefined;
	const logTranslation = (value: object) => {
		if (!translationLog) { translationLog = vscode.window.createOutputChannel(vscode.l10n.t('OJ Connect Translation')); context.subscriptions.push(translationLog); }
		translationLog.appendLine(JSON.stringify(value));
	};
	context.subscriptions.push(vscode.commands.registerCommand('_becoder.ojConnect.translationProgress', (value: { requestId: string; completed: number; total: number; phase?: 'waiting' | 'receiving' | 'validating' | 'saving' | 'retry' }) => {
		if (value && Number.isSafeInteger(value.completed) && Number.isSafeInteger(value.total) && value.completed >= 0 && value.total >= value.completed && (value.phase === undefined || ['waiting', 'receiving', 'validating', 'saving', 'retry'].includes(value.phase))) { translationProgress.get(value.requestId)?.(value.completed, value.total, value.phase); }
	}));
	const statements = new StatementCacheClient((operation, input) => execute('_becoder.ojConnect.statementCache', operation, input), async (ticket: StatementTranslationTicket, signal, progress) => {
		const requestId = ticket.id, started = performance.now(); translationProgress.set(requestId, progress);
		translationRequests.set(signal, requestId);
		const cancel = () => { void execute('_becoder.beacon.cancelProblemTranslation', requestId).catch(() => { }); };
		signal.addEventListener('abort', cancel, { once: true });
		try {
			const beacon = vscode.extensions.getExtension('becoder.beacon');
			if (!beacon) { throw new Error('translation-model-unavailable'); }
			await beacon.activate(); signal.throwIfAborted();
			logTranslation({ ticketId: requestId, stage: 'activated', elapsedMs: Math.round(performance.now() - started) });
			return await vscode.commands.executeCommand<StatementVersion>('_becoder.beacon.translateProblem', ticket, requestId) as StatementVersion;
		} finally { signal.removeEventListener('abort', cancel); translationProgress.delete(requestId); if (translationRequests.get(signal) === requestId) { translationRequests.delete(signal); } }
	}, logTranslation);
	const collectionScope = async (): Promise<IBeaconCollectionScope | undefined> => {
		try { return await vscode.commands.executeCommand<IBeaconCollectionScope>('_becoder.beacon.context', 'captureCollectionScope'); }
		catch { void vscode.window.showWarningMessage(vscode.l10n.t('Beacon could not prepare this activity context. The requested OJ action will continue.')); return undefined; }
	};
	const beginCollection = (scope: IBeaconCollectionScope | undefined, sourceUri: string) => {
		let source: string | undefined;
		try { if (sourceUri.startsWith('file:')) { source = fileURLToPath(sourceUri); } } catch { /* Adaptation reports an invalid source inside the collection lifetime. */ }
		// Register immediately, before a synchronous observation returns to its UI owner.
		return vscode.commands.executeCommand<string | undefined>('_becoder.beacon.context', 'beginCollection', { collectionScope: scope, ...(source ? { source } : {}) }).then(handle => ({ ok: true as const, handle }), (error: unknown) => ({ ok: false as const, error }));
	};
	const completeCollection = async (started: ReturnType<typeof beginCollection>, publish: () => Promise<unknown>) => {
		const result = await started;
		if (!result.ok) { throw result.error; }
		if (!result.handle) { return; }
		let failure: { error: unknown } | undefined;
		try { await publish(); }
		catch (error) { failure = { error }; }
		finally {
			try { await execute('_becoder.beacon.context', 'endCollection', { handle: result.handle }); }
			catch (error) { failure ??= { error: new Error('beacon-record-publication-uncertain', { cause: error }) }; }
		}
		if (failure) { throw failure.error; }
	};
	const reportCollectionFailure = (kind: 'problem' | 'verdict', error: unknown) => {
		const message = error instanceof Error ? error.message : String(error);
		const notice = message.includes('beacon-record-publication-uncertain')
			? kind === 'problem' ? vscode.l10n.t('The problem was opened, but Beacon could not confirm whether its context was saved.') : vscode.l10n.t('The submission continues, but Beacon could not confirm whether its context was saved.')
			: message.includes('too-large')
				? kind === 'problem' ? vscode.l10n.t('The problem was opened, but its context exceeded the Beacon capacity limit and was not saved.') : vscode.l10n.t('The submission continues, but its context exceeded the Beacon capacity limit and was not saved.')
				: kind === 'problem' ? vscode.l10n.t('The problem was opened, but Beacon could not save its context.') : vscode.l10n.t('The submission continues, but Beacon could not save its context.');
		void vscode.window.showWarningMessage(notice);
	};
	const publishAcquiredProblem = async (document: ProblemDocument, sourceUri: string, viewedAt: number, trigger: IBeaconAcquisition['trigger'], scope: IBeaconCollectionScope | undefined): Promise<void> => {
		const behavior = scope ? completeCollection(beginCollection(scope, sourceUri), async () => execute('_becoder.beacon.context', 'captureProblemRecord', { record: toBeaconProblemRecord(document, sourceUri, viewedAt), collectionScope: scope })).catch(error => reportCollectionFailure('problem', error)) : Promise.resolve();
		if (trigger === 'get-problem') {
			try { await statements.publishAcquired(document); }
			catch (error) {
				void vscode.window.showWarningMessage(error instanceof Error && error.message === 'statement-cache-publication-uncertain'
					? vscode.l10n.t('The problem was opened, but its statement cache save could not be confirmed. Reopen the problem to check before trying again.')
					: vscode.l10n.t('The problem was opened, but its statement could not be saved to the application cache.'));
			}
		}
		await behavior;
	};
	const mismatchNotices = new Set<string>();
	context.subscriptions.push({ dispose: () => mismatchNotices.clear() });
	const createOjCapture = (sourceUri: string, inputScope: IBeaconCollectionScope | undefined, attemptId?: string) => {
		const scope = inputScope ? { slot: inputScope.slot, root: inputScope.root, workspaceIdentity: inputScope.workspaceIdentity, rootSelectionEpoch: inputScope.rootSelectionEpoch } : undefined;
		// Repeated delivery within this observation is idempotent; a later read is new evidence.
		const observationId = attemptId ?? randomUUID();
		const publishedRecords = new Set<string>();
		let tail = Promise.resolve(), failed = false;
		const enqueue = (operation: () => Promise<unknown>) => {
			if (!scope) { return; }
			tail = tail.then(operation).then(() => undefined).catch(error => { if (!failed) { failed = true; reportCollectionFailure('verdict', error); } });
		};
		return {
			accept: (record: RecordSnapshot) => {
				if (record.sourceVerification === 'mismatch') {
					const ref = record.ref;
					const key = JSON.stringify([observationId, ref.problem.site, ref.problem.nativeId, ref.id, ref.url]);
					if (!mismatchNotices.has(key)) {
						mismatchNotices.add(key);
						void vscode.window.showWarningMessage(vscode.l10n.t('Source mismatch: the record source differs from the submitted source. This verdict was not saved to Beacon.'));
					}
					return;
				}
				if (!scope || failed || record.phase !== 'finished') { return; }
				const started = beginCollection(scope, sourceUri);
				let snapshot: RecordSnapshot | undefined, snapshotFailure: { error: unknown } | undefined;
				try { snapshot = structuredClone(record); } catch (error) { snapshotFailure = { error }; }
				enqueue(() => completeCollection(started, async () => {
					if (failed) { return; }
					if (snapshotFailure) { throw snapshotFailure.error; }
					const record = toBeaconVerdictRecord(snapshot!, sourceUri || undefined); if (!record) { return; }
					const key = createHash('sha256').update(JSON.stringify([scope, snapshot])).digest('hex');
					if (publishedRecords.has(key)) { return; }
					await execute('_becoder.beacon.context', 'captureVerdict', { record, collectionScope: scope });
					publishedRecords.add(key);
				}));
			},
			finish: async () => { await tail; }
		};
	};
	const publishObservedRecord = (record: RecordSnapshot, sourceUri: string, scope: IBeaconCollectionScope | undefined, attemptId: string): void => {
		const capture = createOjCapture(sourceUri, scope, attemptId);
		capture.accept(record);
		void capture.finish().catch(error => reportCollectionFailure('verdict', error));
	};
	const captcha = new LuoguCaptcha(async requestId => vscode.commands.executeCommand<string>('_becoder.ojConnect.luogu.getCaptcha', requestId));
	context.subscriptions.push(captcha,
		vscode.commands.registerCommand('_becoder.ojConnect.luogu.askCaptcha', (image: string, requestId: string) => captcha.ask(image, requestId)),
		vscode.commands.registerCommand('_becoder.ojConnect.luogu.cancelCaptcha', (requestId: string) => captcha.cancel(requestId))
	);
	context.subscriptions.push(vscode.commands.registerCommand('_becoder.ojConnect.atcoder.verify', async () => {
		const show = vscode.l10n.t('Complete Site Verification');
		return await vscode.window.showWarningMessage(vscode.l10n.t('AtCoder needs verification. Show the current page to verify and continue this submission automatically. Do not submit manually.'), show, vscode.l10n.t('Cancel')) === show;
	}));
	const atCoder = new AtCoderAdapter(new CommandBrowserHost(execute));
	context.subscriptions.push(vscode.commands.registerCommand('_becoder.ojConnect.atcoder.progress', (handle: string, phase: unknown) => atCoder.updateProgress(handle, phase)));
	const adapters = [new LuoguAdapter(new CommandLuoguHost(execute)), atCoder, new NowcoderAdapter(new CommandNowcoderHost(execute)), new CodeforcesAdapter(new CommandCodeforcesHost(execute)), new LanqiaoAdapter(new CommandLanqiaoHost(execute))];
	const directories = () => {
		const setting = vscode.workspace.getConfiguration('becoder.ojConnect').inspect('directories');
		return readDirectories(setting?.globalValue ?? setting?.defaultValue);
	};
	const workspaceRoot = (filePath: string) => vscode.workspace.getWorkspaceFolder(vscode.Uri.file(filePath))?.uri.fsPath;
	const singleFolder = () => {
		if (!vscode.workspace.isTrusted) { throw new Error(vscode.l10n.t('Trust this workspace before importing a problem.')); }
		const folders = vscode.workspace.workspaceFolders ?? [];
		if (!folders.length) { throw new Error(vscode.l10n.t('Open a folder before importing a problem.')); }
		if (vscode.workspace.workspaceFile || folders.length !== 1 || folders[0].uri.scheme !== 'file') { throw new Error('oj-connect-single-folder-required'); }
		return folders[0].uri.fsPath;
	};
	type AssociationPhase = 'beforeCreate' | 'existing';
	type AssociationCheck = { kind: 'missing' | 'invalid' | 'unreadable' } | { kind: 'valid'; url: string; local: boolean; revision: string };
	type AssociationOperation = 'get' | 'view' | 'import' | 'submit';
	type AssociationState = 'missing' | 'invalid' | 'unreadable' | 'local' | 'same' | 'other' | 'unknown';
	interface CphApi {
		acquireImportLease(root: string): Promise<SourceImportLease>;
		inspectSourceAssociation(sourceUri: string, phase: AssociationPhase): Promise<AssociationCheck>;
		importSamplesForSource(sourceUri: string, problem: ReturnType<typeof cphSamples>, signal: AbortSignal, lease?: SourceImportLease): Promise<unknown>;
		withoutSourceFollowing<T>(operation: () => Promise<T>): Promise<T>;
		assertImportAvailable(): void;
	}
	const cphApi = async () => {
		const cph = vscode.extensions.getExtension<CphApi>('becoder.cph');
		if (!cph) { throw new Error(vscode.l10n.t('The problem import service is unavailable.')); }
		return cph.activate();
	};
	const associationError = (operation: AssociationOperation, reason: string) => operation === 'submit'
		? new OperationError('prepare', 'not-sent', reason) : new Error(reason);
	const assertAllowed = (operation: AssociationOperation, state: AssociationState, independentlyIdentified: boolean): void => {
		if (state === 'other') { throw associationError(operation, 'oj-connect-source-conflict'); }
		if (state === 'invalid' || state === 'unreadable') {
			if (operation === 'get' || operation === 'view' && independentlyIdentified) { return; }
			throw associationError(operation, 'oj-connect-cph-' + state);
		}
		if (state === 'unknown' && operation === 'submit') {
			throw associationError(operation, vscode.l10n.t('OJ Connect cannot submit the problem saved for this source. Open its official page to submit.'));
		}
		if (state === 'unknown' && operation === 'import') { throw associationError(operation, 'oj-connect-cph-unknown'); }
	};
	// Only an exact record can identify a source. An unknown external site is not proof of a mismatch.
	const checkAssociation = async (sourceUri: string, phase: AssociationPhase, operation: AssociationOperation, target?: ProblemRef, resolution?: ProblemResolution): Promise<{ problem?: ProblemRef; browserUrl?: string }> => {
		let record: AssociationCheck;
		try { record = await (await cphApi()).inspectSourceAssociation(sourceUri, phase); }
		catch (error) {
			if (error instanceof Error && error.name === 'AbortError') { throw error; }
			throw associationError(operation, 'oj-connect-cph-check-failed');
		}
		const independent = !!target || resolution?.kind === 'problem';
		if (record.kind !== 'valid' || record.local) {
			assertAllowed(operation, record.kind === 'valid' ? 'local' : record.kind, independent);
			return {};
		}
		let url: URL | undefined;
		try { url = new URL(record.url); } catch { /* A malformed saved URL is not a filename or a problem number. */ }
		const safeUrl = url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
		const linked = safeUrl ? adapters.map(adapter => adapter.resolve(record.url)).find(value => !!value) : undefined;
		if (!linked) {
			assertAllowed(operation, 'unknown', independent);
			if (operation === 'view' && !safeUrl) { throw new Error(vscode.l10n.t('Invalid problem URL.')); }
			return { browserUrl: record.url };
		}
		const conflict = (target && !sameProblem(target, linked)) || (resolution?.kind === 'problem' && !sameProblem(resolution.problem, linked));
		assertAllowed(operation, conflict ? 'other' : 'same', independent);
		return { problem: linked };
	};
	const openInBrowser = async (url: string) => { await vscode.commands.executeCommand('workbench.action.browser.open', { url, openToSide: true }); };
	const login = new LoginView(context, adapters, execute, openInBrowser, site => problems?.refreshLanguages(site));
	context.subscriptions.push(login, vscode.window.registerWebviewViewProvider('becoder.ojConnect.accounts', login));
	type Pending = {
		outcome: Extract<SubmissionOutcome, { kind: 'unconfirmed' }>;
		sourceUri: string;
		scope?: IBeaconCollectionScope;
		label: string;
		queries: number;
		query?: Promise<void>;
		record?: RecordRef;
		initial?: RecordSnapshot;
		resolved?: boolean;
		onRecord?: (record: RecordRef, initial?: RecordSnapshot) => void;
		isOpen?: () => boolean;
		onPresentation?: (layout: SourceLayout) => void;
		onUnavailable?: (message: string) => void;
	};
	let pending: Pending | undefined, attemptNumber = 0;
	const newPending = (outcome: Pending['outcome'], sourceUri: string, scope?: IBeaconCollectionScope): Pending => ({
		outcome, sourceUri, scope, queries: 0, label: siteNames()[outcome.problem.site] + ' ' + outcome.problem.nativeId + ' · ' + vscode.l10n.t('Attempt {0}', ++attemptNumber)
	});
	// A preview can resolve its receipt while the sending session is still being released.
	const previewAttempts = new WeakMap<Pending['outcome'], Pending>();
	const records = new RecordPanel(context, adapters, openInBrowser, async record => { await execute('_becoder.ojConnect.releaseRecord', record); }, (outcome, sourceUri, onRecord, isOpen, scope, onPresentation, onUnavailable) => {
		const value: Pending = { ...newPending(outcome, sourceUri, scope), onRecord, isOpen, onPresentation, onUnavailable };
		previewAttempts.set(outcome, value);
		pending = value;
		return () => continueQuery(value, true);
	}, (_ref, sourceUri, scope, attemptId) => createOjCapture(sourceUri, scope, attemptId), (sourceUri, value) => prepareLayout(sourceUri, presentation(value)));
	const presentation = (input?: unknown): ImportPresentation => {
		const value = readPresentation(input);
		return { ...value, statementOnLeft: value.statementOnLeft ?? vscode.workspace.getConfiguration('becoder.ojConnect').get<boolean>('statementOnLeft', false) === true };
	};
	const prepareLayout = async (sourceUri: string, value: ImportPresentation): Promise<SourceLayout> => vscode.commands.executeCommand<SourceLayout>('_becoder.ojConnect.prepareLayout', { sourceUri, ...value });
	const readLayout = async (sourceUri: string, value: ImportPresentation): Promise<SourceLayout> => vscode.commands.executeCommand<SourceLayout>('_becoder.ojConnect.readLayout', { sourceUri, ...value });
	const sourceApi = async () => {
		const ide = vscode.extensions.getExtension<BeCoderIdeApi>('becoder.becoder-setup');
		if (!ide) { throw new Error(vscode.l10n.t('The problem import service is unavailable.')); }
		return (await ide.activate()).sources;
	};
	const captureRecordPresentation = (sourceUri?: string): RecordPresentation => {
		const value = presentation();
		// Dispatch before even resolving the statement's source. A slow or unavailable
		// layout service cannot delay submission or turn it into an active navigation.
		const recordLayout = execute('_becoder.ojConnect.captureRecordLayout', { sourceUri, statementOnLeft: value.statementOnLeft })
			.then(id => typeof id === 'string' ? id : '', () => '');
		return { ...value, recordLayout };
	};
	const releaseRecordPresentation = (value: RecordPresentation) => {
		// Covers cancellation, no-send and an already mounted/closed preview. The
		// one-shot native open and release are ordered on the same extension host.
		void value.recordLayout?.then(async id => { if (id) { await execute('_becoder.ojConnect.releaseRecordLayout', id); } }).catch(() => undefined);
	};
	const openRecord = async (record: RecordRef, sourceUri: string, scope?: IBeaconCollectionScope, attemptId?: string, value?: RecordPresentation, initial?: RecordSnapshot) => {
		// The official receipt remains useful when its original local source was removed.
		await records.open(record, sourceUri, scope, attemptId, value ?? { recordLayout: Promise.resolve('') }, initial);
	};
	const requestProblem = async (fileName: string, site?: SiteId): Promise<ProblemRef | undefined> => {
		const candidates = adapters.filter(adapter => !site || adapter.site === site);
		const resolve = (value: string) => { const found = candidates.map(adapter => adapter.resolve(value)).filter((item): item is ProblemRef => !!item); return found.length === 1 ? found[0] : undefined; };
		const value = await vscode.window.showInputBox({ prompt: vscode.l10n.t('Problem number or official URL for {0}{1}', fileName, site ? ' (' + site + ')' : ''), validateInput: value => resolve(value) ? undefined : vscode.l10n.t('Enter a matching problem number or an official Luogu/AtCoder/Codeforces/Nowcoder/Lanqiao URL.') });
		return value === undefined ? undefined : resolve(value);
	};
	controller = new SubmissionController({
		adapters, directories, workspaceRoot, requestProblem,
		onLanguages: (problem, options) => problems.updateLanguages(problem, options),
		chooseLanguage: async (options, fileName, site, problem) => {
			const selected = await vscode.window.showQuickPick(options, { title: vscode.l10n.t('Submit {0} to {1}', fileName, site) });
			if (selected) { await problems.updateLanguage(problem, options, selected.id); }
			return selected?.id;
		},
		confirmDraft: async fileName => {
			const replace = vscode.l10n.t('Replace Webpage Draft');
			return await vscode.window.showWarningMessage(vscode.l10n.t('Replace the code already in the webpage with {0}?', fileName), { modal: true }, replace) === replace;
		},
		// Status does not steal editor focus or promise to withdraw a sent solution.
		runWithProgress: async (fileName, operation) => {
			const status = vscode.window.createStatusBarItem();
			try {
				status.text = '$(sync~spin) ' + vscode.l10n.t('OJ Connect: submitting {0}', fileName);
				status.show();
				return await operation(value => {
					if (value.evaluation?.phase === 'verifying') { status.tooltip = vscode.l10n.t('Waiting for site verification…'); }
					else if (value.evaluation?.phase === 'preparing') { status.tooltip = vscode.l10n.t('Preparing submission…'); }
					else { status.tooltip = value.phase === 'sending' || value.phase === 'interaction' ? vscode.l10n.t('Submitting code.') : value.evaluation ? vscode.l10n.t('Reading the current submission result…') : value.message; }
				});
			} finally { status.dispose(); }
		}, openRecord, beginEvaluation: (value, sourceUri, scope, layout) => records.beginEvaluation(value, sourceUri, scope, layout),
		onRecord: publishObservedRecord
	}, preferences);
	const snapshot = (document: vscode.TextDocument): ISourceSnapshot => {
		if (!vscode.workspace.isTrusted || document.uri.scheme !== 'file' || !['c', 'cpp'].includes(document.languageId)) { throw new Error(vscode.l10n.t('Focus a C/C++ source in a trusted local workspace.')); }
		return { uri: document.uri.toString(), fileName: path.basename(document.uri.fsPath), version: document.version, family: document.languageId as 'c' | 'cpp', source: document.getText() };
	};

	const finishQuery = (value: Pending) => {
		value.resolved = true;
		if (pending === value) { pending = undefined; }
	};
	const queryNotice = (value: Pending, error: unknown = 'oj-connect-receipt-unconfirmed') => {
		const generation = value.queries;
		const current = () => !value.resolved && value.queries === generation;
		const problem = value.outcome.problem;
		if (problem.site === 'nowcoder' && !value.record) {
			// Without a submission ID the site provides no unique read-only lookup.
			void notifyError('nowcoder-receipt-unconfirmed', { level: 'warning', queryLabel: value.label, openBrowser: () => openInBrowser(problem.url), current });
		} else if (problem.site === 'codeforces' && !value.record && isCodeforcesAccessError(error)) {
			void notifyError(error, { level: 'warning', unconfirmed: true, queryLabel: value.label, openBrowser: () => openInBrowser(problem.url), query: () => continueQuery(value), current });
		} else if (problem.site === 'lanqiao') {
			void notifyError(lanqiaoRecovery(error, !!value.record), { queryLabel: value.label, submissionPage: value.record ?? value.outcome.problem, current });
		} else {
			const reason = problem.site === 'luogu' && !value.record && error === 'oj-connect-receipt-unconfirmed' ? 'luogu-receipt-unconfirmed' : error;
			void notifyError(reason, { level: 'warning', queryLabel: value.label, query: () => continueQuery(value), current });
		}
	};
	const continueQuery = async (value = pending, presentationOwned = false): Promise<void> => {
		if (!value || value.resolved) { return; }
		if (value.query) { return value.query; }
		// A query begun from a visible preview stays owned by it, even if closed while awaiting.
		// A fresh explicit query after closure keeps the original command's open-record behavior.
		const onRecord = value.isOpen?.() ? value.onRecord : undefined;
		const display = onRecord ? presentation() : captureRecordPresentation(value.sourceUri);
		// Once a query starts it owns recovery notices, even if it finishes before session release.
		value.queries++;
		value.query = (async () => {
			try {
				if (onRecord && !presentationOwned) {
					const layout = await prepareLayout(value.sourceUri, display).catch(() => undefined);
					if (layout && value.isOpen?.()) { value.onPresentation?.(layout); }
				}
				const adapter = adapters.find(item => item.site === value.outcome.problem.site)!;
				const outcome = validateOutcome(value.record ? { kind: 'record', record: value.record } : await adapter.reconcile(value.outcome.attemptId, new AbortController().signal));
				if (outcome.kind === 'record') {
					if (!sameProblem(outcome.record.problem, value.outcome.problem) || outcome.record.problem.url !== value.outcome.problem.url
						|| outcome.observed && outcome.observed.attemptId !== value.outcome.attemptId) { throw new Error('oj-connect-invalid-receipt'); }
					value.record = outcome.record;
					value.initial = outcome.observed?.snapshot ?? value.initial;
					if (outcome.observed) { try { publishObservedRecord(outcome.observed.snapshot, value.sourceUri, value.scope, outcome.observed.attemptId); } catch { /* Storage cannot undo a confirmed query. */ } }
					if (onRecord) { onRecord(outcome.record, value.initial); }
					else { await openRecord(outcome.record, value.sourceUri, value.scope, value.outcome.attemptId, display, value.initial); }
					finishQuery(value);
				} else { queryNotice(value, outcome.kind === 'unconfirmed' && isCodeforcesAccessError(outcome.message) ? outcome.message : undefined); }
			} catch (error) {
				const site = value.outcome.problem.site;
				if (!value.record && error instanceof Error && [site + '-attempt-unavailable', site + '-attempt-unowned', site + '-invalid-attempt'].includes(error.message)) {
					finishQuery(value);
					value.onUnavailable?.(userError('oj-connect-attempt-unavailable'));
					void notifyError('oj-connect-attempt-unavailable', { level: 'warning', queryLabel: value.label, submissionPage: site === 'lanqiao' ? value.outcome.problem : undefined });
				} else { queryNotice(value, error); }
			}
		})();
		try { await value.query; }
		finally { value.query = undefined; releaseRecordPresentation(display); }
	};
	let preparingSubmission = false;
	const submitDocument = async (source: vscode.TextDocument | (() => Promise<vscode.TextDocument | undefined>), problem?: ProblemRef) => {
		if (preparingSubmission) { throw new OperationError('prepare', 'not-sent', 'A submission is already in progress.'); }
		const owner = controller!;
		owner.assertAvailable();
		const value = captureRecordPresentation(typeof source === 'function' ? undefined : source.uri.toString());
		try { await submitWithPresentation(owner, source, value, problem); }
		finally { releaseRecordPresentation(value); }
	};
	const submitWithPresentation = async (owner: SubmissionController, source: vscode.TextDocument | (() => Promise<vscode.TextDocument | undefined>), value: RecordPresentation, problem?: ProblemRef) => {
		let input: ISourceSnapshot, site: SiteId | undefined, scope: IBeaconCollectionScope | undefined;
		let submission: ReturnType<SubmissionController['submit']>;
		// Claim the window before statement lookup. Shortcuts snapshot synchronously at invocation.
		preparingSubmission = true;
		try {
			const document = typeof source === 'function' ? await source() : source;
			if (!document || owner !== controller) { return; }
			input = snapshot(document);
			const root = workspaceRoot(document.uri.fsPath);
			const assertWorkspace = () => {
				if (!vscode.workspace.isTrusted || workspaceRoot(document.uri.fsPath) !== root) {
					throw associationError('submit', vscode.l10n.t('The selected workspace changed.'));
				}
			};
			const resolution = resolveProblem(document.uri.fsPath, directories(), adapters, root);
			const association = await checkAssociation(input.uri, 'existing', 'submit', problem, resolution);
			problem ??= association.problem;
			scope = await collectionScope();
			site = problem?.site ?? (resolution.kind === 'problem' ? resolution.problem.site : resolution.site);
			// The controller takes ownership synchronously; layout and notification waits remain independent.
			assertWorkspace();
			submission = owner.submit(input, problem, scope, value, resolved => { problem = resolved; site = resolved.site; }, async resolved => {
				assertWorkspace();
				await checkAssociation(input.uri, 'existing', 'submit', resolved, resolution);
				assertWorkspace();
			});
		} finally { preparingSubmission = false; }
		const manualPage = (reason: string) => {
			if (problem?.site === 'codeforces' && (reason === 'codeforces-nonliteral-token' || isCodeforcesAccessError(reason))) { return problem; }
			if (problem?.site === 'atcoder' && ['atcoder-browser-verification-required', 'atcoder-form-timeout', 'atcoder-history-unavailable'].includes(reason)) { return problem; }
			return undefined;
		};
		let outcome: Awaited<ReturnType<SubmissionController['submit']>>;
		try { outcome = await submission; }
		catch (error) {
			if (!(error instanceof OperationError) || error.delivery !== 'not-sent' || !manualPage(error.message)) { throw error; }
			outcome = { kind: 'not-sent', reason: error.message };
		} finally {
			const failure = outcome?.kind === 'not-sent' ? outcome.reason : outcome?.kind === 'unconfirmed' ? outcome.message : undefined;
			if (site && !(site === 'codeforces' && failure && isCodeforcesAccessError(failure))) { void login.refresh({ sites: [site] }); }
		}
		if (outcome?.kind === 'not-sent') {
			const page = manualPage(outcome.reason);
			void notifyError(outcome.reason, { level: 'information', notSent: true, queryLabel: page?.nativeId, submissionPage: page });
		}
		else if (outcome?.kind === 'rejected') { void notifyError(outcome.reason, { level: 'warning' }); }
		else if (outcome?.kind === 'unconfirmed') {
			const value = previewAttempts.get(outcome) ?? newPending(outcome, input.uri, scope);
			if (value.queries) { return; }
			pending = value;
			queryNotice(value, isCodeforcesAccessError(outcome.message) ? outcome.message : undefined);
		}
	};
	const problems = new ProblemPanel(context, {
		preparePresentation: readLayout,
		loadLanguages: readProblemLanguages,
		mergeStatement: document => statements.merge(document),
		translateStatement: (source, target, signal, progress) => statements.translate(source, target, signal, progress),
		retryTranslation: async (_ref, _target, signal) => {
			const requestId = translationRequests.get(signal);
			if (requestId && !signal.aborted) { await execute('_becoder.beacon.retryProblemTranslation', requestId); }
		},
		preferredLanguage: (site, family) => controller!.preferredLanguage(site, family),
		selectLanguage: (site, family, languageId) => controller!.selectLanguage(site, family, languageId),
		resolveSource: async (document, assertCurrent) => {
			const root = singleFolder(), settings = importSettings(), signal = new AbortController().signal;
			const check = () => { assertCurrent(); if (singleFolder() !== root) { throw new Error('The selected workspace changed.'); } };
			check();
			const adapter = adapters.find(adapter => adapter.site === document.ref.site)!;
			const named = problemImportTarget(document.ref, settings.directories[document.ref.site], adapter.fileName(document.ref), { root, byContest: settings.byContest, contestTitle: document.contestTitle, readOnly: true });
			const target = { directories: [named.directory, ...(named.subdirectory ? [named.subdirectory] : [])], stem: named.fileName.slice(0, -4) };
			const sources = await sourceApi(); check();
			const sourceUri = await sources.locateSource({
				root, target, signal, assertCurrent: check,
				assertAssociation: async (uri, phase) => { check(); await checkAssociation(uri, phase, 'submit', document.ref); check(); }
			});
			if (!sourceUri) { throw new Error('oj-connect-source-missing'); }
			const source = await vscode.workspace.openTextDocument(vscode.Uri.parse(sourceUri)); check();
			if (source.isClosed) { throw new Error('oj-connect-source-missing'); }
			return source;
		},
		submit: (resolveSource, document) => submitDocument(resolveSource, document.ref),
		importCph: async (document, assertCurrent) => {
			const cph = await cphApi(); assertCurrent(); cph.assertImportAvailable();
			const value = presentation(), settings = importSettings();
			const scope = await collectionScope(); assertCurrent();
			return importer.withPreparedSource('import', document, settings, { kind: 'problem', ...value }, new AbortController().signal, assertCurrent, async ({ sourceUri }, lease) => {
				const imported = await cph.importSamplesForSource(sourceUri, cphSamples(document), new AbortController().signal, lease);
				assertCurrent(); lease.assertCurrent();
				if (imported) { await publishAcquiredProblem(document, sourceUri, Date.now(), 'import-cph', scope); }
				assertCurrent(); lease.assertCurrent();
				return readLayout(sourceUri, value);
			});
		},
		openLink: openInBrowser
	}, preferences);
	const importSettings = () => readImportSettings({ byContest: vscode.workspace.getConfiguration('becoder.ojConnect').get<unknown>('groupByContest', true) === true, directories: directories() });
	const resolveImportTarget = (url: string, json: string, root: string, snapshot: unknown, signal: AbortSignal, assertCurrent: () => void) => {
		assertCurrent(); signal.throwIfAborted();
		if (!vscode.workspace.isTrusted || !vscode.workspace.workspaceFolders?.some(folder => folder.uri.scheme === 'file' && folder.uri.fsPath === root)) { throw new Error(vscode.l10n.t('The selected workspace changed.')); }
		const settings = readImportSettings(snapshot);
		const ref = adapters.map(adapter => adapter.resolve(url)).find(value => !!value);
		if (!ref) { throw new Error(vscode.l10n.t('The problem import destination is no longer available.')); }
		try {
			const contestTitle = companionContestTitle(json, ref), adapter = adapters.find(adapter => adapter.site === ref.site)!;
			const named = problemImportTarget(ref, settings.directories[ref.site], adapter.fileName(ref), { root, signal, byContest: settings.byContest, contestTitle });
			assertCurrent(); signal.throwIfAborted();
			return { directories: [named.directory, ...(named.subdirectory ? [named.subdirectory] : [])], stem: named.fileName.slice(0, -4) };
		}
		catch (error) { if (error instanceof Error && error.name !== 'AbortError') { error.message = userError(error); } throw error; }
	};
	const importer = new ImportController(adapters, {
		folders: () => (vscode.workspace.isTrusted ? vscode.workspace.workspaceFolders ?? [] : []).filter(folder => folder.uri.scheme === 'file').map(folder => folder.uri.fsPath), directories,
		byContest: () => importSettings().byContest,
		sources: sourceApi,
		acquireLease: async root => (await cphApi()).acquireImportLease(root),
		withoutSourceFollowing: async operation => (await cphApi()).withoutSourceFollowing(operation),
		assertAssociation: async (sourceUri, problem, operation, phase) => { await checkAssociation(sourceUri, phase, operation, problem); },
		open: async (sourceUri, document, signal, value) => {
			signal.throwIfAborted();
			const root = singleFolder(), source = await vscode.workspace.openTextDocument(vscode.Uri.parse(sourceUri));
			const assertCurrent = () => { signal.throwIfAborted(); if (singleFolder() !== root || source.isClosed) { throw new Error('The selected workspace changed.'); } };
			assertCurrent();
			await checkAssociation(sourceUri, 'existing', 'get', document.ref);
			assertCurrent();
			await problems.open(document, sourceUri, source, () => { assertCurrent(); return true; }, value);
		},
		acquired: async (document, sourceUri, acquisition) => { if (acquisition) { await publishAcquiredProblem(document, sourceUri, Date.now(), acquisition.trigger, acquisition.scope); } }
	});
	context.subscriptions.push(problems, records, importer,
		vscode.workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('becoder.ojConnect')) { problems.refreshPreferences(event.affectsConfiguration('becoder.ojConnect.atcoder.statementLanguage')); }
			if (event.affectsConfiguration('workbench.browser.dataStorage')) { void login.refresh({ reset: true }); }
		}),
		vscode.workspace.onDidGrantWorkspaceTrust(() => { void login.refresh({ reset: true }); })
	);
	const guard = (action: () => Promise<unknown>) => async () => {
		try { await action(); }
		catch (error) {
			if (error instanceof OperationError && error.record) { await openRecord(error.record, ''); return; }
			await notifyError(error);
		}
	};
	const currentDocument = () => { const document = vscode.window.activeTextEditor?.document; if (!document) { throw new Error(vscode.l10n.t('Focus the C/C++ source editor.')); } return document; };
	let problemRead: AbortController | undefined;
	let browserGetRequest: string | undefined;
	context.subscriptions.push({ dispose: () => { problemRead?.abort(); problemRead = undefined; } });
	if (vscode.workspace.onDidChangeWorkspaceFolders) { context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => { if (browserGetRequest) { importer.endBrowserGet(browserGetRequest); browserGetRequest = undefined; } })); }
	context.subscriptions.push(
		vscode.commands.registerCommand('_becoder.ojConnect.beginBrowserGet', async (requestId: string) => {
			if (!(vscode.workspace.workspaceFolders?.length)) {
				const open = vscode.l10n.t('Open Folder');
				if (await vscode.window.showInformationMessage(vscode.l10n.t('Open a folder before importing a problem.'), open) === open) { await execute('workbench.action.files.openFolder'); }
				return false;
			}
			try { singleFolder(); importer.beginBrowserGet(requestId); browserGetRequest = requestId; return true; }
			catch (error) { throw new Error(userError(error)); }
		}),
		vscode.commands.registerCommand('_becoder.ojConnect.endBrowserGet', (requestId: string) => { importer.endBrowserGet(requestId); if (browserGetRequest === requestId) { browserGetRequest = undefined; } }),
		vscode.commands.registerCommand('becoder.ojConnect.submit', guard(async () => submitDocument(currentDocument()))),
		vscode.commands.registerCommand('becoder.ojConnect.showProblem', guard(async () => {
			const source = currentDocument(), input = snapshot(source), value = presentation();
			const panelCurrent = problems.captureRequest();
			problemRead?.abort();
			const read = new AbortController(); problemRead = read;
			let ref: ProblemRef | undefined;
			const current = () => problemRead === read && !read.signal.aborted && !source.isClosed && source.uri.toString() === input.uri && vscode.window.activeTextEditor?.document === source && panelCurrent(ref);
			const openBrowser = async (url: string) => {
				if (!current()) { return; }
				if (ref) {
					await checkAssociation(input.uri, 'existing', 'view', ref);
					if (!current()) { return; }
				}
				await vscode.commands.executeCommand('_becoder.ojConnect.openBrowserForSource', { sourceUri: input.uri, url, ...value });
			};
			try {
				const resolution = resolveProblem(source.uri.fsPath, directories(), adapters, workspaceRoot(source.uri.fsPath));
				const association = await checkAssociation(input.uri, 'existing', 'view', undefined, resolution);
				if (!current()) { return; }
				if (association.browserUrl) { await openBrowser(association.browserUrl); return; }
				if (association.problem) { ref = association.problem; }
				else {
					if (resolution.kind === 'unsupported') { throw new Error(vscode.l10n.t('The {0} adapter is not available yet.', resolution.site)); }
					ref = resolution.kind === 'problem' ? resolution.problem : await requestProblem(input.fileName, resolution.site);
				}
				if (!ref || !current()) { return; }
				const problem = ref;
				const scope = await collectionScope();
				if (!current()) { return; }
				let document: ProblemDocument;
				try { document = await adapters.find(item => item.site === problem.site)!.readProblem(problem, read.signal, { family: input.family }); }
				catch (error) {
					if (!current()) { return; }
					const reason = error instanceof Error ? error.message : String(error);
					if (/^(?:nowcoder-unsupported-(?:problem|contest)|codeforces-practice-unavailable|lanqiao-unsupported-problem|statement-language-unavailable)$/.test(reason)) { await openBrowser(problem.url); return; }
					await notifyError(error, { level: 'warning', openBrowser: () => openBrowser(problem.url), current });
					return;
				}
				if (!current()) { return; }
				await prepareLayout(input.uri, value);
				if (!current()) { return; }
				await checkAssociation(input.uri, 'existing', 'view', problem, resolution);
				if (!current()) { return; }
				const publishing = publishAcquiredProblem(document, input.uri, Date.now(), 'get-problem', scope);
				try { if (current()) { await problems.open(document, input.uri, source, current, value); } }
				finally { await publishing; }
			} catch (error) { if (current()) { throw error; } }
			finally { if (problemRead === read) { problemRead = undefined; } }
		})),
		vscode.commands.registerCommand('_becoder.ojConnect.importTarget', (url: unknown, json?: unknown, snapshot?: unknown) => {
			if (typeof url !== 'string') { return undefined; }
			const ref = adapters.map(adapter => adapter.resolve(url)).find(value => !!value);
			if (!ref) { return undefined; }
			const settings = snapshot === undefined ? importSettings() : readImportSettings(snapshot);
			const target = browserImportTarget(url, () => ({ ...settings.directories }), adapters, { byContest: settings.byContest, contestTitle: companionContestTitle(json, ref) });
			return target && { ...target, settings };
		}),
		vscode.commands.registerCommand('_becoder.ojConnect.cancelBrowserImport', (requestId: string) => importer.cancel(requestId)),
		vscode.commands.registerCommand('_becoder.ojConnect.importFromBrowser', async (document: ProblemDocument, requestId?: string, acquisition?: IBeaconAcquisition, snapshot?: ProblemImportSettings, suppliedPresentation?: ImportPresentation) => {
			if (!vscode.workspace.isTrusted) { throw new Error(vscode.l10n.t('Trust this workspace before importing a problem.')); }
			const settings = snapshot === undefined ? importSettings() : readImportSettings(snapshot), value = presentation(suppliedPresentation);
			try { return await importer.import(document, requestId, acquisition ?? { scope: await collectionScope(), trigger: 'get-problem' }, settings, value); }
			catch (error) { if (error instanceof Error && error.name !== 'AbortError') { error.message = userError(error); } throw error; }
		}),
		vscode.commands.registerCommand('_becoder.ojConnect.captureImportedProblem', async (sourcePath: string, pageUrl: string, acquisition: IBeaconAcquisition) => {
			if (!acquisition?.scope || !vscode.workspace.isTrusted) { return; }
			const problem = adapters.map(adapter => adapter.resolve(pageUrl)).find(ref => !!ref);
			if (!problem) { return; }
			try {
				const document = await adapters.find(adapter => adapter.site === problem.site)!.readProblem(problem, new AbortController().signal, { family: path.extname(sourcePath).toLowerCase() === '.c' ? 'c' : 'cpp' });
				await publishAcquiredProblem(document, vscode.Uri.file(sourcePath).toString(), Date.now(), acquisition.trigger, acquisition.scope);
			} catch { void vscode.window.showWarningMessage(vscode.l10n.t('Samples were imported, but Beacon could not acquire the full problem statement.')); }
		}),
		vscode.commands.registerCommand('becoder.ojConnect.continueQuery', guard(continueQuery)),
		vscode.commands.registerCommand('becoder.ojConnect.refreshAccounts', (input?: unknown) => {
			if (input === undefined) { return login.refresh({ manual: true }); }
			if (!input || typeof input !== 'object' || Array.isArray(input)) { return; }
			const request = input as { sites?: unknown; manual?: unknown };
			if (!Array.isArray(request.sites) || !request.sites.length || !request.sites.every((site): site is SiteId => accountSites.includes(site))) { return; }
			if (request.manual !== undefined && typeof request.manual !== 'boolean') { return; }
			return login.refresh({ sites: [...new Set(request.sites)], manual: request.manual === true });
		})
	);
	return {
		resolveImportTarget,
		captureProblemSelection: (captureId: string, includeStatement = false) => problems.captureProblemSelection(captureId, includeStatement),
		readCachedBeaconProblem: (ref: ProblemRef, language: import('becoder-oj-connect').StatementLanguage) => statements.read(ref, language),
		resolveBeaconProblemId,
		readBeaconProblem: async (input: ProblemRef, signal: AbortSignal, options?: { family?: 'c' | 'cpp' }) => {
			const ref = validateProblemRef(input);
			return adapters.find(adapter => adapter.site === ref.site)!.readProblem(ref, signal, { family: options?.family ?? 'cpp' });
		}
	};
}

export async function deactivate(): Promise<void> { await controller?.dispose(); controller = undefined; }
