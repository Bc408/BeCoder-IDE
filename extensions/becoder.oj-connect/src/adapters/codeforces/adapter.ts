/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ICodeforcesPrepared, ICodeforcesSourcePayload } from 'becoder-oj-connect';
import { type ProblemRef, type ProblemDocument, type RecordRef, type RecordSnapshot, type LoginSummary, type SubmissionOutcome, validateProblemRef, validateRecord, validateRecordRef } from '../../domain';
import type { LoginRefreshResult, OjAdapter, SubmissionSession } from '../adapter';
import { prepareSubmissionSession } from '../submissionSession';
import { codeforcesProblem } from './task';

export interface CodeforcesHost {
	cancelPreparation?(): Promise<void>;
	prepare(problem: ProblemRef, sourceUri: string): Promise<ICodeforcesPrepared>;
	send(handle: string, payload: ICodeforcesSourcePayload): Promise<SubmissionOutcome>;
	cancel(handle: string): Promise<void>;
	release(handle: string): Promise<void>;
	readProblem(problem: ProblemRef, signal?: AbortSignal): Promise<ProblemDocument>;
	loginSummary(): Promise<LoginSummary>;
	refreshLogin?(signal: AbortSignal): Promise<LoginRefreshResult>;
	readRecord(record: RecordRef): Promise<RecordSnapshot>;
	cancelRecord?(record: RecordRef): Promise<void>;
	reconcile(attemptId: string): Promise<SubmissionOutcome>;
}

export class CodeforcesAdapter implements OjAdapter {
	readonly site = 'codeforces';
	constructor(private readonly host: CodeforcesHost) { }
	resolve(input: string): ProblemRef | undefined { return codeforcesProblem(input); }
	private problem(problem: ProblemRef): void { if (validateProblemRef(problem).site !== 'codeforces') { throw new Error('Codeforces received a different site.'); } }
	fileName(problem: ProblemRef): string { this.problem(problem); return problem.nativeId.replace('/', '_').toLowerCase() + '.cpp'; }
	async readProblem(problem: ProblemRef, signal: AbortSignal): Promise<ProblemDocument> { signal.throwIfAborted(); this.problem(problem); const document = await this.host.readProblem(problem, signal); signal.throwIfAborted(); return document; }
	async loginSummary(signal: AbortSignal): Promise<LoginSummary> { signal.throwIfAborted(); return this.host.loginSummary(); }
	async refreshLogin(signal: AbortSignal): Promise<LoginRefreshResult> {
		signal.throwIfAborted();
		if (!this.host.refreshLogin) { return { site: this.site, state: 'unknown' }; }
		const result = await this.host.refreshLogin(signal);
		signal.throwIfAborted();
		return result;
	}
	async readRecord(record: RecordRef, signal: AbortSignal): Promise<RecordSnapshot> {
		signal.throwIfAborted(); this.problem(record.problem); validateRecordRef(record);
		const cancel = () => { void this.host.cancelRecord?.(record).catch(() => undefined); };
		signal.addEventListener('abort', cancel, { once: true });
		try { const value = validateRecord(await this.host.readRecord(record)); signal.throwIfAborted(); return value; }
		finally { signal.removeEventListener('abort', cancel); }
	}
	async reconcile(attemptId: string, signal: AbortSignal): Promise<SubmissionOutcome> { signal.throwIfAborted(); return this.host.reconcile(attemptId); }
	async prepare(problem: ProblemRef, sourceUri: string, signal: AbortSignal): Promise<SubmissionSession> {
		this.problem(problem);
		return prepareSubmissionSession(signal, {
			acquire: () => this.host.prepare(problem, sourceUri),
			cancelPreparation: () => this.host.cancelPreparation?.() ?? Promise.resolve(),
			cancel: prepared => this.host.cancel(prepared.handle),
			release: prepared => this.host.release(prepared.handle),
			inspect: async prepared => ({
				languages: prepared.languages, hasDraft: prepared.hasDraft,
				sendingProgress: () => ({ phase: 'sending', message: 'Submitting to Codeforces.' }),
				send: input => this.host.send(prepared.handle, { source: input.snapshot.source, fileName: input.snapshot.fileName, languageId: input.languageId })
			})
		});
	}
}
