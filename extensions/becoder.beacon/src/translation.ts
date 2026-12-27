/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import type { StatementTranslationPhase, StatementTranslationTicket, StatementVersion } from 'becoder-oj-connect';
import type { Connection, TranslationConnection } from './connection';
import type { generateTranslationBatch, TranslationRequestDiagnostic } from './modelProvider';
import { applyStatementTranslation, estimateTranslationTokens, prepareStatementTranslation, translationBatches, translationPayload, validateTranslationPart, TranslationValidationError, type TranslationFailureDetail, type TranslationBatch, type TranslationPart, type TranslationRepair } from './translationContent';
import { translationSystemPrompt } from './translationPrompts';
import { translateMicrosoftStatement, type MicrosoftTranslationOptions } from './microsoftTranslation';

export const translationConcurrency = 2;
export interface TranslationDiagnostic {
	stage: 'prepared' | 'request' | 'validated' | 'failed' | 'retry';
	elapsedMs: number;
	batches?: number;
	parts?: number;
	batch?: number;
	estimatedInputTokens?: number;
	request?: TranslationRequestDiagnostic;
	failure?: TranslationFailureDetail | { code: string };
	failureStage?: 'prepare' | 'request' | 'parse' | 'part' | 'retry' | 'document';
}
export interface TranslationOptions {
	generate?: typeof generateTranslationBatch;
	microsoft?: Pick<MicrosoftTranslationOptions, 'fetch'>;
	diagnostic?(value: TranslationDiagnostic): void;
	retry?(signal: AbortSignal): Promise<boolean>;
}

/** One pending user decision per active ticket; task cancellation owns cleanup. */
export class TranslationRetryGate {
	private readonly pending = new Map<string, () => void>();
	constructor(private readonly currentConnection: () => TranslationConnection, private readonly validateTask?: (id: string) => Promise<void>) { }
	wait(id: string, connection: TranslationConnection, signal: AbortSignal): Promise<boolean> {
		signal.throwIfAborted();
		if (this.pending.has(id)) { throw new Error('statement-translation-busy'); }
		const snapshot = JSON.stringify(connection);
		return new Promise((resolve, reject) => {
			let resuming = false;
			const cleanup = () => { signal.removeEventListener('abort', cancel); if (this.pending.get(id) === resume) { this.pending.delete(id); } };
			const cancel = () => { cleanup(); reject(signal.reason); };
			const resume = () => {
				if (resuming) { return; } resuming = true;
				void (async () => {
					try {
						await this.validateTask?.(id); signal.throwIfAborted();
						try { if (JSON.stringify(this.currentConnection()) !== snapshot) { throw new Error('translation-model-changed'); } }
						catch { throw new Error('translation-model-changed'); }
						resolve(true);
					} catch (error) { reject(error); }
					finally { cleanup(); }
				})();
			};
			this.pending.set(id, resume);
			signal.addEventListener('abort', cancel, { once: true }); if (signal.aborted) { cancel(); }
		});
	}
	resume(id: string): void { this.pending.get(id)?.(); }
}

export function parseTranslationParts(text: string, parts: readonly TranslationPart[]): readonly TranslationPart[] {
	const trimmed = text.trim(), fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
	let value: { parts?: unknown };
	try { value = JSON.parse(fenced ? fenced[1] : trimmed); } catch { throw new TranslationValidationError({ code: 'translation-invalid-output', issue: 'json' }); }
	const expected = new Set(parts.map(part => part.id)), seen = new Set<string>();
	if (!value || Object.keys(value).length !== 1 || !Array.isArray(value.parts) || value.parts.length !== expected.size || value.parts.some(part => {
		if (!part || Object.keys(part).length !== 2 || typeof part.id !== 'string' || !expected.has(part.id) || seen.has(part.id) || typeof part.text !== 'string') { return true; }
		seen.add(part.id); return false;
	})) { throw new TranslationValidationError({ code: 'translation-invalid-output', issue: 'parts' }); }
	return value.parts;
}

const recoverable = new Set(['translation-invalid-output', 'translation-incomplete', 'translation-protected-content', 'translation-invalid-structure', 'translation-missing-prose', 'translation-truncated', 'translation-empty-response', 'translation-network', 'translation-stream-timeout', 'translation-response-timeout', 'translation-unavailable']);
const failureCode = (error: unknown) => error instanceof Error ? error.message.split(':', 1)[0] : '';
function failureDetail(error: unknown): TranslationDiagnostic['failure'] {
	const code = failureCode(error);
	return error instanceof TranslationValidationError ? error.detail : { code: recoverable.has(code) || ['translation-authentication', 'translation-quota', 'translation-rate-limit', 'translation-capacity', 'translation-timeout', 'translation-model-changed', 'translation-request-rejected', 'translation-thinking-unsupported', 'statement-translation-owner'].includes(code) ? code : 'translation-service-failed' };
}
async function retryDecision(decide: NonNullable<TranslationOptions['retry']>, signal: AbortSignal): Promise<boolean> {
	signal.throwIfAborted();
	let abort!: () => void;
	try {
		return await Promise.race([decide(signal), new Promise<never>((_resolve, reject) => {
			abort = () => reject(signal.reason); signal.addEventListener('abort', abort, { once: true });
			if (signal.aborted) { abort(); }
		})]);
	} finally { signal.removeEventListener('abort', abort); }
}

function requestPayload(batch: TranslationBatch, ticket: StatementTranslationTicket, connection: Connection, repair?: TranslationRepair): string {
	if (!repair) { return translationPayload(batch, ticket.source); }
	const fits = (payload: string) => {
		const input = estimateTranslationTokens(translationSystemPrompt + payload) + 128;
		return input <= (connection.capabilities?.maxInputTokens ?? 24576) && input + batch.maxOutputTokens <= (connection.capabilities?.contextWindow ?? 32768);
	};
	const complete = translationPayload(batch, ticket.source, repair);
	if (fits(complete)) { return complete; }
	// The rejected output is optional context. Keep the exact reasons even when
	// a malformed/oversized response would consume the correction's input budget.
	const reasons = translationPayload(batch, ticket.source, { previous: '', failures: repair.failures });
	if (!fits(reasons)) { throw new Error('translation-capacity'); }
	return reasons;
}

export async function translateStatement(ticket: StatementTranslationTicket, connection: TranslationConnection, signal: AbortSignal, progress: (completed: number, total: number, phase?: StatementTranslationPhase) => void, options: TranslationOptions = {}): Promise<StatementVersion> {
	signal.throwIfAborted();
	if (connection.provider === 'microsoft') {
		return translateMicrosoftStatement(ticket, signal, progress, { ...options.microsoft, diagnostic: event => options.diagnostic?.(event) });
	}
	const controller = new AbortController(), requestSignal = AbortSignal.any([signal, controller.signal]);
	const timeout = setTimeout(() => controller.abort(new Error('translation-timeout')), 180000), started = performance.now();
	const diagnostic = (value: Omit<TranslationDiagnostic, 'elapsedMs'>) => { try { options.diagnostic?.({ ...value, elapsedMs: Math.round(performance.now() - started) }); } catch { /* Diagnostics cannot fail a translation. */ } };
	let failureStage: TranslationDiagnostic['failureStage'] = 'prepare';
	try {
		const generate = options.generate ?? (await import('./modelProvider')).generateTranslationBatch;
		requestSignal.throwIfAborted();
		const prepared = prepareStatementTranslation(ticket.source, ticket.targetLanguage), batches = translationBatches(prepared, connection);
		const verified = new Map<string, TranslationPart>(), repairs = new Map<string, TranslationRepair>();
		const completed = () => batches.filter(batch => batch.parts.every(part => verified.has(part.id))).length;
		progress(0, batches.length, 'waiting'); diagnostic({ stage: 'prepared', batches: batches.length, parts: prepared.parts.length });
		for (let attempt = 0; ; attempt++) {
			const pending = batches.flatMap(batch => {
				const parts = batch.parts.filter(part => !verified.has(part.id));
				const protectedContent = Object.fromEntries(Object.entries(batch.protected).filter(([key]) => parts.some(part => part.text.includes(key))));
				return parts.length ? [{ ...batch, parts, protected: protectedContent }] : [];
			});
			const round = new AbortController(), roundSignal = AbortSignal.any([requestSignal, round.signal]);
			let next = 0, receiving = false;
			let failedAt: { stage: TranslationDiagnostic['failureStage']; batch: number } | undefined;
			let contentFailure: { error: TranslationValidationError; stage: TranslationDiagnostic['failureStage']; batch: number } | undefined;
			const worker = async () => {
				while (next < pending.length) {
					roundSignal.throwIfAborted();
					const batch = pending[next++];
					let stage: TranslationDiagnostic['failureStage'] = 'request';
					let text: string | undefined;
					try {
						const payload = requestPayload(batch, ticket, connection, repairs.get(batch.id));
						text = await generate({ ...connection, parameters: { ...connection.parameters, maxOutputTokens: batch.maxOutputTokens } }, translationSystemPrompt, payload, roundSignal, undefined, {
							onActivity: () => { if (!receiving && !roundSignal.aborted) { receiving = true; progress(completed(), batches.length, 'receiving'); } },
							diagnostic: request => diagnostic({ stage: 'request', batch: Number(batch.id), estimatedInputTokens: estimateTranslationTokens(translationSystemPrompt + payload), request })
						});
						roundSignal.throwIfAborted(); stage = 'parse';
						const value = parseTranslationParts(text, batch.parts);
						stage = 'part';
						let failed: unknown;
						const invalid: TranslationPart[] = [], failures: TranslationFailureDetail[] = [];
						for (const part of value) {
							try { verified.set(part.id, validateTranslationPart(prepared, part)); }
							catch (error) {
								failed ??= error; invalid.push(part);
								if (error instanceof TranslationValidationError) { failures.push(error.detail); }
							}
						}
						if (failed) { repairs.set(batch.id, { previous: JSON.stringify({ parts: invalid }), failures }); throw failed; }
						repairs.delete(batch.id);
						progress(completed(), batches.length, 'receiving');
					} catch (error) {
						if (!roundSignal.aborted && error instanceof TranslationValidationError && (stage === 'parse' || stage === 'part')) {
							if (stage === 'parse') { repairs.set(batch.id, { previous: text ?? '', failures: [error.detail] }); }
							contentFailure ??= { error, stage, batch: Number(batch.id) };
							// A bad part does not invalidate independent in-flight work.
							// Finish this round before offering the one user-owned recovery.
							continue;
						}
						failedAt ??= { stage, batch: Number(batch.id) }; round.abort(error); throw error;
					}
				}
			};
			failureStage = 'request';
			const workers = Array.from({ length: Math.min(translationConcurrency, pending.length) }, worker);
			try {
				await Promise.all(workers);
				if (contentFailure) { failedAt = contentFailure; throw contentFailure.error; }
			}
			catch (error) {
				round.abort(error); await Promise.allSettled(workers); requestSignal.throwIfAborted();
				failureStage = failedAt?.stage;
				if (attempt !== 0 || !options.retry || !recoverable.has(failureCode(error))) { throw error; }
				diagnostic({ stage: 'retry', failure: failureDetail(error), failureStage, batch: failedAt?.batch, parts: prepared.parts.length - verified.size });
				failureStage = 'retry';
				progress(completed(), batches.length, 'retry');
				if (!await retryDecision(options.retry, requestSignal)) { failureStage = failedAt?.stage; throw error; }
				requestSignal.throwIfAborted(); progress(completed(), batches.length, 'waiting'); continue;
			} finally { round.abort(); }
			requestSignal.throwIfAborted(); progress(completed(), batches.length, 'validating'); failureStage = 'document';
			const translated = applyStatementTranslation(prepared, [...verified.values()]); diagnostic({ stage: 'validated' }); return translated;
		}
	} catch (error) {
		// Only the caller's signal denotes cancellation; provider aborts may be real failures.
		const failure = signal.aborted ? { code: 'cancelled' } : failureDetail(controller.signal.aborted ? controller.signal.reason : error);
		diagnostic({ stage: 'failed', failure, failureStage }); signal.throwIfAborted();
		if (controller.signal.aborted) { throw controller.signal.reason; }
		if (error instanceof Error && (error.message.startsWith('translation-') || error.message === 'statement-translation-owner')) { throw error; }
		throw new Error('translation-service-failed', { cause: error });
	} finally { clearTimeout(timeout); controller.abort(); }
}
