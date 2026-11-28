/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import type { StatementTranslationPhase, StatementTranslationTicket, StatementVersion } from 'becoder-oj-connect';
import type { Connection } from './connection';
import { generateTranslationBatch, type TranslationRequestDiagnostic } from './provider';
import { applyStatementTranslation, estimateTranslationTokens, prepareStatementTranslation, translationBatches, translationPayload, type TranslationBatchResult } from './translationContent';
import { translationSystemPrompt } from './translationPrompts';

export const translationConcurrency = 2;
export interface TranslationDiagnostic {
	stage: 'prepared' | 'request' | 'validated' | 'failed';
	elapsedMs: number;
	batches?: number;
	parts?: number;
	batch?: number;
	estimatedInputTokens?: number;
	request?: TranslationRequestDiagnostic;
}
export interface TranslationOptions {
	generate?: typeof generateTranslationBatch;
	diagnostic?(value: TranslationDiagnostic): void;
}

export async function translateStatement(ticket: StatementTranslationTicket, connection: Connection, signal: AbortSignal, progress: (completed: number, total: number, phase?: StatementTranslationPhase) => void, options: TranslationOptions = {}): Promise<StatementVersion> {
	signal.throwIfAborted();
	const controller = new AbortController(), requestSignal = AbortSignal.any([signal, controller.signal]);
	const timeout = setTimeout(() => controller.abort(new Error('translation-timeout')), 180000), started = performance.now();
	const diagnostic = (value: Omit<TranslationDiagnostic, 'elapsedMs'>) => { try { options.diagnostic?.({ ...value, elapsedMs: Math.round(performance.now() - started) }); } catch { /* Diagnostics cannot fail a translation. */ } };
	try {
		const prepared = prepareStatementTranslation(ticket.source, ticket.targetLanguage), batches = translationBatches(prepared, connection);
		const results: TranslationBatchResult[] = new Array(batches.length);
		let next = 0, completed = 0, receiving = false;
		progress(0, batches.length, 'waiting'); diagnostic({ stage: 'prepared', batches: batches.length, parts: prepared.parts.length });
		const worker = async () => {
			while (next < batches.length) {
				requestSignal.throwIfAborted();
				const index = next++, batch = batches[index], payload = translationPayload(batch, ticket.source);
				const text = await (options.generate ?? generateTranslationBatch)({ ...connection, parameters: { ...connection.parameters, maxOutputTokens: batch.maxOutputTokens } }, translationSystemPrompt, payload, requestSignal, undefined, {
					onActivity: () => { if (!receiving && !requestSignal.aborted) { receiving = true; progress(completed, batches.length, 'receiving'); } },
					diagnostic: request => diagnostic({ stage: 'request', batch: index + 1, estimatedInputTokens: estimateTranslationTokens(translationSystemPrompt + payload), request })
				});
				requestSignal.throwIfAborted();
				let value: { parts?: unknown };
				try { value = JSON.parse(text); } catch { throw new Error('translation-invalid-output'); }
				const expected = new Set(batch.parts.map(part => part.id)), seen = new Set<string>();
				if (!value || Object.keys(value).length !== 1 || !Array.isArray(value.parts) || value.parts.length !== expected.size || value.parts.some(part => {
					if (!part || Object.keys(part).length !== 2 || typeof part.id !== 'string' || !expected.has(part.id) || seen.has(part.id) || typeof part.text !== 'string') { return true; }
					seen.add(part.id); return false;
				})) { throw new Error('translation-invalid-output'); }
				results[index] = { id: batch.id, parts: value.parts };
				completed++; progress(completed, batches.length, 'receiving');
			}
		};
		const workers = Array.from({ length: Math.min(translationConcurrency, batches.length) }, worker);
		try { await Promise.all(workers); }
		catch (error) { controller.abort(error); await Promise.allSettled(workers); throw error; }
		requestSignal.throwIfAborted(); progress(completed, batches.length, 'validating');
		const translated = applyStatementTranslation(prepared, results); diagnostic({ stage: 'validated' }); return translated;
	} catch (error) {
		diagnostic({ stage: 'failed' }); signal.throwIfAborted();
		if (controller.signal.aborted) { throw controller.signal.reason; }
		if (error instanceof Error && error.message.startsWith('translation-')) { throw error; }
		throw new Error('translation-service-failed', { cause: error });
	} finally { clearTimeout(timeout); controller.abort(); }
}
