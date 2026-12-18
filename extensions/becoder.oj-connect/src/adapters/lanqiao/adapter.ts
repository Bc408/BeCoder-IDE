/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ProblemRef, ProblemDocument, ProblemReadOptions, RecordRef, RecordSnapshot, LoginSummary, SubmissionOutcome, SubmissionEvaluation, ILanqiaoPrepared, ILanqiaoSourcePayload, ILanqiaoProgress } from 'becoder-oj-connect';
import type { OjAdapter, SubmissionSession } from '../adapter';
import { prepareSubmissionSession } from '../submissionSession';
import { lanqiaoProblem } from './task';
import { validateProblem, validateProblemRef, validateRecord, validateRecordRef, validateLanguageCatalogue, validateOutcome } from '../../domain';
export interface LanqiaoHost {
	prepare(problem: ProblemRef, sourceUri: string): Promise<ILanqiaoPrepared>;
	send(handle: string, payload: ILanqiaoSourcePayload): Promise<SubmissionOutcome>;
	readProgress(handle: string): Promise<ILanqiaoProgress | undefined>;
	cancel(handle: string): Promise<void>;
	release(handle: string): Promise<void>;
	cancelPreparation?(): Promise<void>;
	readProblem(problem: ProblemRef, signal: AbortSignal, options: ProblemReadOptions): Promise<ProblemDocument>;
	loginSummary(signal?: AbortSignal): Promise<LoginSummary>;
	readRecord(record: RecordRef): Promise<RecordSnapshot>;
	cancelRecord?(record: RecordRef): Promise<void>;
	reconcile(attemptId: string): Promise<SubmissionOutcome>;
}
export class LanqiaoAdapter implements OjAdapter {
	readonly site = 'lanqiao';
	constructor(private readonly host: LanqiaoHost) { }
	resolve(input: string): ProblemRef | undefined { return lanqiaoProblem(input); }
	private problem(problem: ProblemRef): void { if (validateProblemRef(problem).site !== 'lanqiao') { throw new Error('lanqiao-problem-route'); } }
	fileName(problem: ProblemRef): string { this.problem(problem); return problem.nativeId + '.cpp'; }
	async readProblem(problem: ProblemRef, signal: AbortSignal, options: ProblemReadOptions = { family: 'cpp' }): Promise<ProblemDocument> {
		this.problem(problem); signal.throwIfAborted(); const value = validateProblem(await this.host.readProblem(problem, signal, options)); signal.throwIfAborted();
		if (value.ref.url !== problem.url) { throw new Error('lanqiao-problem-mismatch'); } return value;
	}
	async loginSummary(signal: AbortSignal): Promise<LoginSummary> { signal.throwIfAborted(); const value = await this.host.loginSummary(signal); signal.throwIfAborted(); return value; }
	async prepare(problem: ProblemRef, sourceUri: string, signal: AbortSignal): Promise<SubmissionSession> {
		this.problem(problem);
		let stopProgress: (() => void) | undefined;
		return prepareSubmissionSession(signal, {
			acquire: () => this.host.prepare(problem, sourceUri),
			cancelPreparation: () => this.host.cancelPreparation?.() ?? Promise.resolve(),
			cancel: prepared => { stopProgress?.(); return this.host.cancel(prepared.handle); },
			release: prepared => { stopProgress?.(); return this.host.release(prepared.handle); },
			inspect: async prepared => {
				const languages = validateLanguageCatalogue({ languages: prepared.languages }, 'lanqiao').languages;
				let details: Pick<SubmissionEvaluation, 'problem' | 'language' | 'codeLength'>;
				const evaluation = (input: Parameters<SubmissionSession['send']>[0]) => details ??= {
					problem, language: languages.find(option => option.id === input.languageId)!.label, codeLength: Buffer.byteLength(input.snapshot.source) + ' B'
				};
				const host = this.host;
				return {
					languages, hasDraft: false,
					sendingProgress: input => ({ phase: 'sending', message: 'Submitting to Lanqiao.', evaluation: { ...evaluation(input), phase: 'sending' } }),
					async send(input, progress, signal) {
						const submitted = evaluation(input);
						const reportProgress = (value: ILanqiaoProgress) => {
							progress({ phase: value.phase === 'sending' ? 'sending' : 'confirming', message: value.phase === 'sending' ? 'Submitting to Lanqiao.' : 'Waiting for the Lanqiao result.', evaluation: { ...submitted, ...value } });
						};
						let running = true, timer: ReturnType<typeof setTimeout> | undefined, previous = '';
						stopProgress = () => { running = false; clearTimeout(timer); };
						const readProgress = async () => {
							try {
								const value = await host.readProgress(prepared.handle);
								if (running && !signal.aborted && value) {
									const current = JSON.stringify(value);
									if (current !== previous) { previous = current; reportProgress(value); }
								}
							} catch { /* Display updates cannot change submission delivery or its receipt. */ }
							if (running && !signal.aborted) { timer = setTimeout(() => { void readProgress(); }, 250); }
						};
						try {
							const sending = host.send(prepared.handle, { source: input.snapshot.source, fileName: input.snapshot.fileName, languageId: input.languageId });
							void readProgress();
							return validateOutcome(await sending);
						} finally { stopProgress(); }
					}
				};
			}
		});
	}
	async readRecord(record: RecordRef, signal: AbortSignal): Promise<RecordSnapshot> {
		this.problem(record.problem); validateRecordRef(record); signal.throwIfAborted();
		const cancel = () => { void this.host.cancelRecord?.(record).catch(() => undefined); };
		signal.addEventListener('abort', cancel, { once: true });
		try { const value = validateRecord(await this.host.readRecord(record)); signal.throwIfAborted(); if (value.ref.url !== record.url) { throw new Error('lanqiao-record-mismatch'); } return value; }
		finally { signal.removeEventListener('abort', cancel); }
	}
	async reconcile(attemptId: string, signal: AbortSignal): Promise<SubmissionOutcome> { signal.throwIfAborted(); const value = validateOutcome(await this.host.reconcile(attemptId)); signal.throwIfAborted(); return value; }
}
