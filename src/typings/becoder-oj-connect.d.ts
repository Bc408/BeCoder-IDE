/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** BeCoder-internal command DTOs. Types only; not a public vscode API. */
declare module 'becoder-oj-connect' {
	import type { SourceImportLease } from 'becoder-source';
	export type SiteId = 'luogu' | 'codeforces' | 'atcoder' | 'lanqiao' | 'nowcoder';
	export interface ISourceSnapshot { uri: string; fileName: string; version: number; family: 'c' | 'cpp'; source: string }
	export interface ProblemRef { readonly site: SiteId; readonly nativeId: string; readonly url: string }
	export interface ProblemImportSettings { readonly byContest: boolean; readonly directories: Readonly<Record<SiteId, string>> }
	/** Extension-host-only ownership of a workspace lease acquired before browser parsing. */
	export interface BrowserImportLease extends SourceImportLease { readonly signal: AbortSignal }
	export type ProblemResolution = { kind: 'problem'; problem: ProblemRef } | { kind: 'inputRequired'; site?: SiteId } | { kind: 'unsupported'; site: SiteId };
	export interface ProblemReadOptions { readonly family: 'c' | 'cpp' }
	export interface ILanqiaoPrepared { readonly handle: string; readonly languages: readonly LanguageOption[]; readonly hasDraft: boolean }
	export interface ILanqiaoSourcePayload { readonly source: string; readonly fileName: string; readonly languageId: string }
	/** Memory-only milestones of an active send; never a verified record or a send capability. */
	export interface ILanqiaoProgress { readonly phase: 'sending' | 'judging' | 'confirming'; readonly attemptId?: string; readonly groups?: RecordSnapshot['groups'] }
	export type AtCoderSubmissionPhase = 'verifying' | 'sending' | 'confirming';
	export interface SubmissionEvaluation { readonly phase: 'preparing' | AtCoderSubmissionPhase | ILanqiaoProgress['phase']; readonly attemptId?: string; readonly problem: ProblemRef; readonly language?: string; readonly codeLength: string; readonly groups?: RecordSnapshot['groups'] }
	export interface Section { readonly heading?: string; readonly format: 'markdown' | 'html'; readonly content: string; readonly kind?: 'notes' | 'sample-explanation'; readonly sampleIndex?: number }
	export interface ProblemDocument {
		readonly ref: ProblemRef; readonly title: string;
		readonly contestTitle?: string;
		readonly difficulty?: { readonly label: string; readonly color?: string };
		readonly tags?: readonly { readonly label: string; readonly color?: string }[];
		readonly bodies: readonly { readonly locale: string; readonly title?: string; readonly origin?: StatementOrigin; readonly sections: readonly Section[] }[];
		readonly samples: readonly { readonly input: string; readonly output: string }[];
		readonly limits: readonly { readonly label: string; readonly value: string }[];
		readonly interactive: boolean;
		readonly languages?: readonly LanguageOption[];
		readonly languageError?: 'unavailable' | 'login-required';
	}
	export type StatementLanguage = 'zh-CN' | 'en';
	export type StatementTranslationPhase = 'waiting' | 'receiving' | 'validating' | 'saving' | 'retry';
	export type StatementOrigin = 'site' | 'translation';
	export type StatementContent = Pick<ProblemDocument, 'ref' | 'title' | 'bodies' | 'samples' | 'limits' | 'interactive' | 'difficulty' | 'tags'>;
	export interface StatementVersion {
		readonly language: StatementLanguage;
		readonly title: string;
		readonly sections: readonly Section[];
		readonly origin: StatementOrigin;
	}
	export type StatementRead = Omit<StatementContent, 'title' | 'bodies'> & { readonly version: StatementVersion };
	export interface StatementTranslationTicket { readonly id: string; readonly source: StatementRead; readonly targetLanguage: StatementLanguage }
	export interface LanguageOption { readonly id: string; readonly label: string; readonly family: 'c' | 'cpp' }
	export interface LanguageCatalogue { readonly languages: readonly LanguageOption[]; readonly languageError?: 'unavailable' | 'login-required' }
	export interface RecordRef { readonly problem: ProblemRef; readonly id: string; readonly url: string }
	export interface RecordSnapshot {
		readonly ref: RecordRef; readonly phase: 'queued' | 'judging' | 'finished' | 'unknown';
		readonly problemTitle?: string; readonly problemDifficulty?: ProblemDocument['difficulty'];
		readonly rawStatus: string; readonly language?: string; readonly owner?: string; readonly score?: string;
		readonly time?: string; readonly memory?: string; readonly compileMessage?: string;
		readonly submittedAt?: string; readonly codeLength?: string; readonly source?: string; readonly compileSucceeded?: boolean;
		readonly testCaseSummary?: { readonly passed: number; readonly total: number };
		readonly groups?: readonly { readonly name: string; readonly rows: readonly (readonly string[])[] }[];
		readonly sourceVerification: 'matched' | 'mismatch' | 'unavailable' | 'not-checked';
		readonly pollAfterMs?: number;
	}
	export interface SubmissionProgress { readonly phase: 'preparing' | 'interaction' | 'sending' | 'confirming'; readonly message: string; readonly evaluation?: SubmissionEvaluation }
	export type SubmissionOutcome = { readonly kind: 'record'; readonly record: RecordRef; readonly observed?: { readonly attemptId: string; readonly snapshot: RecordSnapshot } }
		| { readonly kind: 'not-sent'; readonly reason: string }
		| { readonly kind: 'rejected'; readonly reason: string }
		| { readonly kind: 'unconfirmed'; readonly problem: ProblemRef; readonly message: string; readonly attemptId: string };
	export interface LoginSummary { readonly site: SiteId; readonly state: 'signed-in' | 'signed-out' | 'unknown' | 'unavailable'; readonly label?: string; readonly profileUrl?: string }
	export interface ILuoguPrepared { readonly handle: string; readonly languages: readonly LanguageOption[]; readonly hasDraft: boolean }
	export interface ILuoguSourcePayload { readonly source: string; readonly fileName: string; readonly languageId: string }
	export interface INowcoderPrepared { readonly handle: string; readonly languages: readonly LanguageOption[]; readonly hasDraft: boolean }
	export interface INowcoderSourcePayload { readonly source: string; readonly fileName: string; readonly languageId: string }
	export interface ICodeforcesPrepared { readonly handle: string; readonly languages: readonly LanguageOption[]; readonly hasDraft: boolean }
	export interface ICodeforcesSourcePayload { readonly source: string; readonly fileName: string; readonly languageId: string }
	export interface IAtCoderPageRef { handle: string; url: string }
	export interface IAtCoderTaskForm { languages: { id: string; label: string }[]; hasDraft: boolean }
	export interface IAtCoderSourcePayload { source: string; fileName: string; languageId: string; replaceDraft: boolean }
	export interface IAtCoderShortcutResult { url?: string; id?: string; status: string; score?: string; owner?: string; verified: boolean; stopped?: boolean }
	export interface IAtCoderBridge {
		openTask(taskURL: string, sourceUri: string): Promise<IAtCoderPageRef>;
		inspectTask(page: IAtCoderPageRef): Promise<IAtCoderTaskForm>;
		cancel(page: IAtCoderPageRef): Promise<void>;
		release(page: IAtCoderPageRef): Promise<void>;
	}
}
