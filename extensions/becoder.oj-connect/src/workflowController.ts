/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { fileURLToPath } from 'url';
import { type ISourceSnapshot, type ProblemRef, type LanguageOption, type SubmissionProgress, type SubmissionEvaluation, type SubmissionOutcome, type RecordRef, type RecordSnapshot, validateProblemRef, validateRecordRef, validateOutcome } from './domain';
import type { OjAdapter, SubmissionSession } from './adapters/adapter';
import { resolveProblem } from './problemResolver';
import type { SiteDirectories, SiteId } from './settings';
import { OperationError } from './operationError';
import { defaultLanguage, type OjPreferences } from './preferences';
import { resolveCompiler } from './compilerCatalogue';
import type { IBeaconCollectionScope } from 'becoder-beacon';
import { readPresentation, type ImportPresentation } from './presentation';

export interface SubmissionHost {
	readonly adapters: readonly OjAdapter[];
	directories(): SiteDirectories;
	workspaceRoot?(filePath: string): string | undefined;
	requestProblem(fileName: string, site?: SiteId): Promise<ProblemRef | undefined>;
	chooseLanguage(options: readonly LanguageOption[], fileName: string, site: SiteId, problem: ProblemRef): Promise<string | undefined>;
	onLanguages?(problem: ProblemRef, options: readonly LanguageOption[]): void;
	confirmDraft(fileName: string): Promise<boolean>;
	runWithProgress<T>(fileName: string, operation: (progress: (value: SubmissionProgress) => void) => Promise<T>): Promise<T>;
	openRecord(record: RecordRef, sourceUri: string, scope?: IBeaconCollectionScope, attemptId?: string, presentation?: ImportPresentation, initial?: RecordSnapshot): Promise<void>;
	/** Returning false from finish means the preview owns presentation; do not reopen it later. */
	beginEvaluation?(value: SubmissionEvaluation, sourceUri: string, scope?: IBeaconCollectionScope, presentation?: ImportPresentation): { update(value: SubmissionEvaluation): void; finish(outcome?: SubmissionOutcome): boolean | void };
	onEvaluation?(attemptId: string, evaluation: SubmissionEvaluation, sourceUri: string, scope: IBeaconCollectionScope | undefined): void;
	onRecord?(record: RecordSnapshot, sourceUri: string, scope: IBeaconCollectionScope | undefined, attemptId: string): void | PromiseLike<void>;
	onEvaluationEnd?(attemptId: string): void | PromiseLike<void>;
}
interface Request { controller: AbortController; session?: SubmissionSession; cancellation?: Promise<void>; cleanup?: Promise<void> }

function observe(operation: () => void | PromiseLike<void>): void {
	try { void Promise.resolve(operation()).catch(() => undefined); }
	catch { /* Fact storage and its cleanup do not control delivery or presentation. */ }
}

export class SubmissionController {
	private active: Request | undefined;
	private disposed = false;
	constructor(private readonly host: SubmissionHost, private readonly preferences: OjPreferences) { }
	preferredLanguage(site: SiteId, family: 'c' | 'cpp'): string | undefined { return this.preferences.language(site, family); }
	async selectLanguage(site: SiteId, family: 'c' | 'cpp', languageId: string): Promise<void> { await this.preferences.selectLanguage(site, family, languageId); }
	assertAvailable(): void {
		if (this.disposed) { throw new OperationError('prepare', 'not-sent', 'OJ Connect is stopped.'); }
		if (this.active) { throw new OperationError('prepare', 'not-sent', 'A submission is already in progress.'); }
	}
	async submit(input: ISourceSnapshot, explicitProblem?: ProblemRef, scope?: IBeaconCollectionScope, suppliedPresentation?: ImportPresentation, onProblemResolved?: (problem: ProblemRef) => void, verifyBeforeSend?: (problem: ProblemRef) => Promise<void>): Promise<SubmissionOutcome | undefined> {
		this.assertAvailable();
		const snapshot = Object.freeze({ ...input, source: input.source.replace(/\r\n/g, '\n') });
		const presentation = suppliedPresentation === undefined ? undefined : readPresentation(suppliedPresentation);
		if (!['c', 'cpp'].includes(snapshot.family) || !snapshot.source.trim() || !Number.isSafeInteger(snapshot.version)) { throw new OperationError('prepare', 'not-sent', 'Select a nonempty C/C++ source document.'); }
		const filePath = fileURLToPath(snapshot.uri);
		const request: Request = { controller: new AbortController() };
		const signal = request.controller.signal;
		let evaluation: ReturnType<NonNullable<SubmissionHost['beginEvaluation']>> | undefined;
		let sendStarted = false;
		const attempts = new Set<string>();
		this.active = request;
		try {
			const resolution = explicitProblem ? { kind: 'problem' as const, problem: validateProblemRef(explicitProblem) } : resolveProblem(filePath, this.host.directories(), this.host.adapters, this.host.workspaceRoot?.(filePath));
			if (resolution.kind === 'unsupported') { throw new OperationError('prepare', 'not-sent', 'This site is not available: ' + resolution.site); }
			const problem = resolution.kind === 'problem' ? resolution.problem : await this.host.requestProblem(snapshot.fileName, resolution.site);
			signal.throwIfAborted();
			if (!problem) { return undefined; }
			validateProblemRef(problem);
			onProblemResolved?.(problem);
			const adapter = this.host.adapters.find(candidate => candidate.site === problem.site);
			if (!adapter) { throw new OperationError('prepare', 'not-sent', 'This site is not available: ' + problem.site); }
			return await this.host.runWithProgress(snapshot.fileName, async progress => {
				request.session = await adapter.prepare(problem, snapshot.uri, progress, signal);
				signal.throwIfAborted();
				const session = request.session;
				this.host.onLanguages?.(problem, session.languages);
				signal.throwIfAborted();
				const options = session.languages.filter(option => option.family === snapshot.family);
				if (!options.length) { throw new OperationError('prepare', 'not-sent', 'No matching language is currently available.'); }
				const saved = this.preferredLanguage(adapter.site, snapshot.family);
				let languageId = resolveCompiler(adapter.site, snapshot.family, saved, options);
				if (saved === undefined && !this.preferences.hasLanguagePreference(adapter.site, snapshot.family)) { languageId = defaultLanguage(options, snapshot.family, adapter.site)?.id; }
				if (!options.some(option => option.id === languageId)) { languageId = await this.host.chooseLanguage(options, snapshot.fileName, adapter.site, problem); }
				signal.throwIfAborted();
				if (!languageId) { return undefined; }
				if (languageId.startsWith('catalogue:') || !options.some(option => option.id === languageId)) { throw new OperationError('prepare', 'not-sent', 'The selected language is no longer available.'); }
				const replaceDraft = session.hasDraft ? await this.host.confirmDraft(snapshot.fileName) : false;
				signal.throwIfAborted();
				if (session.hasDraft && !replaceDraft) { return undefined; }
				if (this.preferredLanguage(adapter.site, snapshot.family) !== languageId) { await this.selectLanguage(adapter.site, snapshot.family, languageId); }
				signal.throwIfAborted();
				// Preparation, language selection and draft confirmation may all outlive a source association.
				if (verifyBeforeSend) { await verifyBeforeSend(problem); signal.throwIfAborted(); }
				let outcome: SubmissionOutcome;
				let revealRecord = true;
				try {
					sendStarted = true;
					outcome = await session.send({ snapshot, languageId, replaceDraft }, value => {
						try { progress(value); } catch { /* Display updates cannot interrupt fact observation. */ }
						const next: SubmissionEvaluation | undefined = value.evaluation ?? (value.phase === 'sending' || value.phase === 'confirming' ? {
							problem, phase: value.phase, language: options.find(option => option.id === languageId)!.label, codeLength: new TextEncoder().encode(snapshot.source).length + ' B'
						} : undefined);
						if (signal.aborted || this.disposed || !next || next.problem.url !== problem.url || next.problem.site !== problem.site || next.problem.nativeId !== problem.nativeId) { return; }
						if (next.attemptId && next.phase !== 'preparing') {
							attempts.add(next.attemptId);
							try { this.host.onEvaluation?.(next.attemptId, next, snapshot.uri, scope); } catch { /* Fact observation does not control delivery or presentation. */ }
						}
						try {
							if (evaluation) { evaluation.update(next); }
							else { evaluation = this.host.beginEvaluation?.(next, snapshot.uri, scope, presentation); }
						} catch { /* A preview failure cannot interrupt an already dispatched submission. */ }
					}, signal);
					outcome = validateOutcome(outcome);
					if (outcome.kind === 'record' && outcome.observed) {
						try {
							const record = validateRecordRef(outcome.record);
							if (record.problem.url === problem.url && record.problem.nativeId === problem.nativeId && outcome.observed.snapshot.ref.url === record.url) {
								const observed = outcome.observed;
								observe(() => this.host.onRecord?.(observed.snapshot, snapshot.uri, scope, observed.attemptId));
							}
						} catch { /* Already acquired facts are independent of preview ownership and storage failures. */ }
					}
					try { revealRecord = evaluation?.finish(outcome) !== false; } catch { /* The formal receipt remains authoritative if its preview closed. */ }
					evaluation = undefined;
				}
				catch (error) {
					if (error instanceof OperationError) {
						if (error.delivery === 'not-sent') {
							try { evaluation?.finish({ kind: 'not-sent', reason: error.message }); } catch { /* Cleanup must still preserve the original delivery failure. */ }
							evaluation = undefined;
						}
						throw error;
					}
					throw new OperationError('send', 'unconfirmed', error instanceof Error ? error.message : String(error));
				}
				// Stopping cannot discard an accepted record or an unresolved sent attempt.
				if (this.disposed) { return undefined; }
				if (outcome.kind === 'not-sent') { signal.throwIfAborted(); }
				if (outcome.kind === 'record') {
					const record = validateRecordRef(outcome.record);
					if (record.problem.url !== problem.url || record.problem.nativeId !== problem.nativeId) { throw new OperationError('confirm', 'unconfirmed', 'The returned record belongs to a different problem.'); }
					// A confirmed receipt no longer needs the sending page or submission lock.
					await this.releaseSession(request);
					if (this.active === request) { this.active = undefined; }
					if (this.disposed || !revealRecord) { return outcome; }
					try { await this.host.openRecord(record, snapshot.uri, scope, outcome.observed?.attemptId, presentation, outcome.observed?.snapshot); }
					catch (error) { throw new OperationError('track', 'record', error instanceof Error ? error.message : String(error), record); }
				} else if (outcome.kind === 'unconfirmed') {
					if (validateProblemRef(outcome.problem).url !== problem.url || !outcome.attemptId) { throw new OperationError('confirm', 'unconfirmed', 'The submission receipt could not be confirmed.'); }
				} else if (outcome.kind !== 'not-sent' && outcome.kind !== 'rejected') { throw new OperationError('confirm', 'unconfirmed', 'The submission receipt could not be confirmed.'); }
				return outcome;
			});
		} catch (error) {
			if (error instanceof OperationError && error.delivery === 'record') { throw error; }
			if (signal.aborted || this.disposed) { return undefined; }
			if (!sendStarted && !(error instanceof OperationError)) { throw new OperationError('prepare', 'not-sent', error instanceof Error ? error.message : String(error)); }
			throw error;
		} finally {
			for (const attemptId of attempts) { observe(() => this.host.onEvaluationEnd?.(attemptId)); }
			try { evaluation?.finish(); } catch { /* Cleanup must still release the one-use sending session. */ }
			try {
				if (request.session) {
					if (signal.aborted) { await this.cancelSession(request).catch(() => undefined); }
					await this.releaseSession(request);
				}
			} finally { if (this.active === request) { this.active = undefined; } }
		}
	}
	async cancel(): Promise<void> {
		const request = this.active;
		if (!request) { return; }
		request.controller.abort();
		if (request.session) { await this.cancelSession(request); }
	}
	private cancelSession(request: Request): Promise<void> { return request.cancellation ??= request.session!.cancel(); }
	private releaseSession(request: Request): Promise<void> { return request.cleanup ??= request.session!.dispose().catch(() => undefined); }
	async dispose(): Promise<void> { this.disposed = true; await this.cancel(); }
}
