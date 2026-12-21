/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ISourceSnapshot, ProblemRef, ProblemDocument, ProblemReadOptions, LanguageOption, SubmissionProgress, SubmissionOutcome, LoginSummary, RecordRef, RecordSnapshot } from 'becoder-oj-connect';

export interface SubmissionSession {
	readonly languages: readonly LanguageOption[];
	readonly hasDraft: boolean;
	send(input: { snapshot: ISourceSnapshot; languageId: string; replaceDraft: boolean }, progress: (value: SubmissionProgress) => void, signal: AbortSignal): Promise<SubmissionOutcome>;
	cancel(): Promise<void>;
	dispose(): Promise<void>;
}

/** Only a user-initiated Codeforces check may ask the accounts view to offer verification. */
export type LoginRefreshResult = LoginSummary | { readonly site: 'codeforces'; readonly state: 'unknown'; readonly needsVerification: true };

export interface OjAdapter {
	readonly site: 'luogu' | 'atcoder' | 'nowcoder' | 'codeforces' | 'lanqiao';
	resolve(input: string): ProblemRef | undefined;
	fileName(problem: ProblemRef): string;
	readProblem(problem: ProblemRef, signal: AbortSignal, options?: ProblemReadOptions): Promise<ProblemDocument>;
	loginSummary(signal: AbortSignal): Promise<LoginSummary>;
	refreshLogin?(signal: AbortSignal): Promise<LoginRefreshResult>;
	prepare(problem: ProblemRef, sourceUri: string, signal: AbortSignal): Promise<SubmissionSession>;
	readRecord(record: RecordRef, signal: AbortSignal): Promise<RecordSnapshot>;
	reconcile(attemptId: string, signal: AbortSignal): Promise<SubmissionOutcome>;
}
