/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { fileURLToPath } from 'url';
import { type ISourceSnapshot, type ProblemRef, type LanguageOption, type SubmissionProgress, type SubmissionEvaluation, type SubmissionOutcome, type RecordRef, type RecordSnapshot, validateProblemRef, validateOutcome } from './domain';
import type { OjAdapter, SubmissionSession } from './adapters/adapter';
import { resolveProblem, sameProblem } from './problemResolver';
import type { SiteDirectories, SiteId } from './settings';
import { OperationError } from './operationError';
import { defaultLanguage, type OjPreferences } from './preferences';
import { resolveCompiler } from './compilerCatalogue';
import type { IBeaconCollectionScope } from 'becoder-beacon';
import { readRecordPresentation, type RecordPresentation } from './presentation';

export interface SubmissionHost {
	readonly adapters: readonly OjAdapter[];
	directories(): SiteDirectories;
	workspaceRoot?(filePath: string): string | undefined;
	requestProblem(fileName: string, site?: SiteId): Promise<ProblemRef | undefined>;
	chooseLanguage(options: readonly LanguageOption[], fileName: string, site: SiteId, problem: ProblemRef): Promise<string | undefined>;
	onLanguages?(problem: ProblemRef, options: readonly LanguageOption[]): void;
	confirmDraft(fileName: string): Promise<boolean>;
	runWithProgress<T>(fileName: string, operation: (progress: (value: SubmissionProgress) => void) => Promise<T>): Promise<T>;
	openRecord(record: RecordRef, sourceUri: string, scope?: IBeaconCollectionScope, attemptId?: string, presentation?: RecordPresentation, initial?: RecordSnapshot): Promise<void>;
	/** Returning false from finish means the preview owns presentation; do not reopen it later. */
	beginEvaluation?(value: SubmissionEvaluation, sourceUri: string, scope?: IBeaconCollectionScope, presentation?: RecordPresentation): { update(value: SubmissionEvaluation): void; finish(outcome?: SubmissionOutcome): boolean | void };
	onRecord?(record: RecordSnapshot, sourceUri: string, scope: IBeaconCollectionScope | undefined, attemptId: string): void | PromiseLike<void>;
}
interface Request { controller: AbortController; session?: SubmissionSession; cancellation?: Promise<void>; cleanup?: Promise<void> }

function observe(operation: () => void | PromiseLike<void>): void {
	try { void Promise.resolve(operation()).catch(() => undefined); }
	catch { /* Fact storage does not control delivery or presentation. */ }
}

export class SubmissionController {
	private active: Request | undefined;
	private readonly compilerWrites = new Map<string, { id: string; done: Promise<void> }>();
	private disposed = false;
	constructor(private readonly host: SubmissionHost, private readonly preferences: OjPreferences) { }
	preferredLanguage(site: SiteId, family: 'c' | 'cpp'): string | undefined { return this.preferences.language(site, family); }
	async selectLanguage(site: SiteId, family: 'c' | 'cpp', languageId: string): Promise<void> {
		const key = site + '.' + family;
		const writing = this.compilerWrites.get(key);
		if (writing?.id === languageId) { return writing.done; }
		if (writing) { throw new Error('Still saving the compiler selection. Try again when it finishes.'); }
		const done = this.preferences.selectLanguage(site, family, languageId)
			.catch(() => { throw new Error('oj-connect-compiler-save-failed'); })
			.finally(() => this.compilerWrites.delete(key));
		this.compilerWrites.set(key, { id: languageId, done });
		return done;
	}
	assertAvailable(): void {
		if (this.disposed) { throw new OperationError('prepare', 'not-sent', 'OJ Connect is stopped.'); }
		if (this.active) { throw new OperationError('prepare', 'not-sent', 'A submission is already in progress.'); }
	}
	async submit(input: ISourceSnapshot, explicitProblem?: ProblemRef, scope?: IBeaconCollectionScope, suppliedPresentation?: RecordPresentation, onProblemResolved?: (problem: ProblemRef) => void, verifyBeforeSend?: (problem: ProblemRef) => Promise<void>): Promise<SubmissionOutcome | undefined> {
		this.assertAvailable();
		const snapshot = Object.freeze({ ...input, source: input.source.replace(/\r\n/g, '\n') });
		const presentation = suppliedPresentation === undefined ? undefined : readRecordPresentation(suppliedPresentation);
		if (!['c', 'cpp'].includes(snapshot.family) || !snapshot.source.trim() || !Number.isSafeInteger(snapshot.version)) { throw new OperationError('prepare', 'not-sent', 'Select a nonempty C/C++ source document.'); }
		const filePath = fileURLToPath(snapshot.uri);
		const request: Request = { controller: new AbortController() };
		const signal = request.controller.signal;
		let evaluation: ReturnType<NonNullable<SubmissionHost['beginEvaluation']>> | undefined;
		let sendStarted = false;
		this.active = request;
		try {
			const resolution = explicitProblem ? { kind: 'problem' as const, problem: validateProblemRef(explicitProblem) } : resolveProblem(filePath, this.host.directories(), this.host.adapters, this.host.workspaceRoot?.(filePath));
			if (resolution.kind === 'unsupported') { throw new OperationError('prepare', 'not-sent', 'This site is not available: ' + resolution.site); }
			const problem = resolution.kind === 'problem' ? resolution.problem : await this.host.requestProblem(snapshot.fileName, resolution.site);
			signal.throwIfAborted();
			if (!problem) { return undefined; }
			validateProblemRef(problem);
			onProblemResolved?.(problem);
			const compilerKey = problem.site + '.' + snapshot.family;
			const checkCompiler = () => {
				if (this.compilerWrites.has(compilerKey)) { throw new OperationError('prepare', 'not-sent', 'Still saving the compiler selection. Try again when it finishes.'); }
				return this.preferredLanguage(problem.site, snapshot.family);
			};
			checkCompiler();
			const adapter = this.host.adapters.find(candidate => candidate.site === problem.site);
			if (!adapter) { throw new OperationError('prepare', 'not-sent', 'This site is not available: ' + problem.site); }
			return await this.host.runWithProgress(snapshot.fileName, async progress => {
				request.session = await adapter.prepare(problem, snapshot.uri, signal);
				signal.throwIfAborted();
				const session = request.session;
				const saved = checkCompiler();
				this.host.onLanguages?.(problem, session.languages);
				signal.throwIfAborted();
				const options = session.languages.filter(option => option.family === snapshot.family);
				if (!options.length) { throw new OperationError('prepare', 'not-sent', 'No matching language is currently available.'); }
				let languageId = resolveCompiler(adapter.site, snapshot.family, saved, options);
				if (saved === undefined && !this.preferences.hasLanguagePreference(adapter.site, snapshot.family)) { languageId = defaultLanguage(options, snapshot.family, adapter.site)?.id; }
				if (!options.some(option => option.id === languageId)) { languageId = await this.host.chooseLanguage(options, snapshot.fileName, adapter.site, problem); }
				signal.throwIfAborted();
				if (!languageId) { return undefined; }
				if (languageId.startsWith('catalogue:') || !options.some(option => option.id === languageId)) { throw new OperationError('prepare', 'not-sent', 'The selected language is no longer available.'); }
				const replaceDraft = session.hasDraft ? await this.host.confirmDraft(snapshot.fileName) : false;
				signal.throwIfAborted();
				if (session.hasDraft && !replaceDraft) { return undefined; }
				const current = this.preferredLanguage(adapter.site, snapshot.family);
				if (current !== saved && current !== languageId) { throw new OperationError('prepare', 'not-sent', 'The compiler selection changed. Check the compiler and submit again.'); }
				// A live catalogue can already be saving the same verified numeric ID.
				if (current !== languageId || this.compilerWrites.has(compilerKey)) { await this.selectLanguage(adapter.site, snapshot.family, languageId); }
				const selected = checkCompiler();
				signal.throwIfAborted();
				// Preparation, language selection and draft confirmation may all outlive a source association.
				if (verifyBeforeSend) { await verifyBeforeSend(problem); signal.throwIfAborted(); }
				if (checkCompiler() !== selected) { throw new OperationError('prepare', 'not-sent', 'The compiler selection changed. Check the compiler and submit again.'); }
				let outcome: SubmissionOutcome;
				let revealRecord = true;
				try {
					sendStarted = true;
					outcome = await session.send({ snapshot, languageId, replaceDraft }, value => {
						try { progress(value); } catch { /* Display updates cannot interrupt delivery. */ }
						const next: SubmissionEvaluation | undefined = value.evaluation ?? (value.phase === 'sending' || value.phase === 'confirming' ? {
							problem, phase: value.phase, language: options.find(option => option.id === languageId)!.label, codeLength: Buffer.byteLength(snapshot.source) + ' B'
						} : undefined);
						if (signal.aborted || this.disposed || !next || next.problem.url !== problem.url || next.problem.site !== problem.site || next.problem.nativeId !== problem.nativeId) { return; }
						try {
							if (evaluation) { evaluation.update(next); }
							else { evaluation = this.host.beginEvaluation?.(next, snapshot.uri, scope, presentation); }
						} catch { /* A preview failure cannot interrupt an already dispatched submission. */ }
					}, signal);
					outcome = validateOutcome(outcome);
					// A valid receipt for a different problem must never reach the preview or pending-query owner.
					const target = outcome.kind === 'record' ? outcome.record.problem : outcome.kind === 'unconfirmed' ? outcome.problem : undefined;
					if (target && (!sameProblem(target, problem) || target.url !== problem.url)) {
						throw new OperationError('confirm', 'unconfirmed', outcome.kind === 'record' ? 'The returned record belongs to a different problem.' : 'The submission receipt could not be confirmed.');
					}
					if (outcome.kind === 'record' && outcome.observed) {
						const observed = outcome.observed;
						observe(() => this.host.onRecord?.(observed.snapshot, snapshot.uri, scope, observed.attemptId));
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
					const record = outcome.record;
					// A confirmed receipt no longer needs the sending page or submission lock.
					await this.releaseSession(request);
					if (this.active === request) { this.active = undefined; }
					if (this.disposed || !revealRecord) { return outcome; }
					try { await this.host.openRecord(record, snapshot.uri, scope, outcome.observed?.attemptId, presentation, outcome.observed?.snapshot); }
					catch (error) { throw new OperationError('track', 'record', error instanceof Error ? error.message : String(error), record); }
				}
				return outcome;
			});
		} catch (error) {
			if (error instanceof OperationError && error.delivery === 'record') { throw error; }
			if (signal.aborted || this.disposed) { return undefined; }
			if (!sendStarted && !(error instanceof OperationError)) { throw new OperationError('prepare', 'not-sent', error instanceof Error ? error.message : String(error)); }
			throw error;
		} finally {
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
