/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import type { StatementTranslationPhase, StatementTranslationTicket, StatementVersion } from 'becoder-oj-connect';
import { applyStatementTranslation, prepareStatementTranslation, validateTranslationPart, TranslationValidationError, type PreparedTranslationContent, type TranslationFailureDetail, type TranslationPart } from './translationContent';

export interface MicrosoftTranslationDiagnostic {
	stage: 'prepared' | 'request' | 'validated' | 'failed';
	elapsedMs: number;
	batches?: number;
	parts?: number;
	batch?: number;
	items?: number;
	status?: number;
	responseBytes?: number;
	failure?: { code: string; issue?: string; numericReason?: TranslationFailureDetail['numericReason']; partId?: string; expectedTokens?: number; actualTokens?: number };
	failureStage?: 'prepare' | 'request' | 'parse' | 'part' | 'document';
}
export interface MicrosoftTranslationOptions {
	fetch?: typeof globalThis.fetch;
	diagnostic?(value: MicrosoftTranslationDiagnostic): void;
}
interface Piece { partId: string; text: string; separator: string }
interface ProseRun { prefix: string; suffix: string; pieces: Piece[] }
interface PartPlan { id: string; spans: (string | ProseRun)[] }
interface Batch { id: number; pieces: Piece[] }
type Diagnostic = (value: Omit<MicrosoftTranslationDiagnostic, 'elapsedMs'>) => void;
// These are local conservative limits, not advertised service capacities. No
// protected markers/values, samples, limits, user code or chat context go on wire.
const maximumItemCharacters = 4000, maximumBatchCharacters = 12000, maximumBatchItems = 24, maximumPieces = 512;
const maximumResponseBytes = 1024 * 1024, requestTimeoutMs = 30000, taskTimeoutMs = 180000, concurrency = 2;
const knownFailures = new Set(['translation-invalid-source', 'translation-invalid-output', 'translation-incomplete', 'translation-protected-content', 'translation-invalid-structure', 'translation-missing-prose', 'translation-empty-response', 'translation-network', 'translation-response-timeout', 'translation-timeout', 'translation-authentication', 'translation-quota', 'translation-rate-limit', 'translation-capacity', 'translation-request-rejected', 'translation-unavailable', 'translation-too-large', 'translation-service-failed']);

function safeFailure(error: unknown): NonNullable<MicrosoftTranslationDiagnostic['failure']> {
	if (error instanceof TranslationValidationError) {
		const { code, issue, numericReason, partId, expectedTokens, actualTokens } = error.detail;
		return { code, issue, numericReason, partId, expectedTokens, actualTokens };
	}
	const code = error instanceof Error ? error.message.split(':', 1)[0] : '';
	return { code: knownFailures.has(code) ? code : error instanceof Error && error.name === 'AbortError' ? 'cancelled' : 'translation-service-failed' };
}
const monthNames = 'January February March April May June July August September October November December'.split(' ');
const countNames = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
const chineseNumbers = '零 一 二 三 四 五 六 七 八 九 十 十一 十二'.split(' ');

// Match each digit run to a distinct word of the same kind in this piece.
// Unmatched digits stay visible to the strict final validator.
function normalizeChineseNumber(source: string, text: string): string {
	if (!/[0-9]/.test(text)) { return text; }
	const words = source.match(/\b[a-z]+\b/gi) ?? [];
	const months = words.filter(word => monthNames.includes(word));
	const counts = words.map(word => word.toLowerCase()).filter(word => countNames.includes(word));
	const compound = /\b(?:thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)\b/i.test(source);
	if (/[.+−＋－-]\s*\d/u.test(text)) { return text; }
	return text.replace(/(?<![\p{Nd}a-zA-Z])[0-9]+(?=\s*([月个扇本条次种组位张只台颗件名座棵辆双对]))/gu, (digits, unit) => {
		if (!/^(?:[0-9]|1[0-2])$/.test(digits)) { return digits; }
		const value = Number(digits);
		if (unit === '月') {
			if (!value || months.shift() !== monthNames[value - 1]) { return digits; }
		} else if (compound || counts.shift() !== countNames[value]) { return digits; }
		return chineseNumbers[value];
	});
}

/** Prose-only whitespace cuts retain the source separator and never cut a Unicode point. */
function splitPart(part: TranslationPart): Piece[] {
	const pieces: Piece[] = [];
	let start = 0;
	while (start < part.text.length) {
		let cursor = start, size = 0, boundary: { start: number; end: number } | undefined;
		while (cursor < part.text.length) {
			const character = String.fromCodePoint(part.text.codePointAt(cursor)!);
			const cost = character.length;
			if (size + cost > maximumItemCharacters) { break; }
			if (/[ \t]/.test(character) && cursor > start) {
				let end = cursor + 1;
				while (end < part.text.length && /[ \t]/.test(part.text[end])) { end++; }
				if (!boundary || boundary.end <= cursor) { boundary = { start: cursor, end }; }
			}
			size += cost; cursor += character.length;
		}
		if (cursor < part.text.length && (!boundary || !part.text.slice(start, boundary.start).trim())) { throw new Error('translation-capacity'); }
		const end = cursor === part.text.length ? cursor : boundary!.start, next = cursor === part.text.length ? cursor : boundary!.end;
		const text = part.text.slice(start, end);
		pieces.push({ partId: part.id, text, separator: part.text.slice(end, next) });
		if (pieces.length > maximumPieces) { throw new Error('translation-capacity'); }
		start = next;
	}
	return pieces;
}
function prepareBatches(parts: readonly TranslationPart[]): { batches: Batch[]; plans: PartPlan[] } {
	const plans: PartPlan[] = [], batches: Batch[] = [];
	let current: Piece[] = [], size = 0, count = 0;
	const finish = () => { if (current.length) { batches.push({ id: batches.length + 1, pieces: current }); current = []; size = 0; } };
	for (const part of parts) {
		const spans: PartPlan['spans'] = []; plans.push({ id: part.id, spans });
		for (const raw of part.text.split(/(__BC(?:\d+_)*\d+__)/g)) {
			const letters = [...raw.matchAll(/\p{L}\p{M}*/gu)];
			if (/^__BC(?:\d+_)*\d+__$/.test(raw) || !letters.length) { spans.push(raw); continue; }
			// Traditional translation operates on the editable DOM-like text runs.
			// Keep every immutable atom and surrounding separator in host order.
			// NMT never sees a formula placeholder that it could remove or reorder.
			const first = letters[0].index, last = letters.at(-1)!, end = last.index + last[0].length;
			const split = splitPart({ id: part.id, text: raw.slice(first, end) });
			spans.push({ prefix: raw.slice(0, first), suffix: raw.slice(end), pieces: split }); count += split.length;
			if (count > maximumPieces) { throw new Error('translation-capacity'); }
			for (const piece of split) {
				if (current.length && (current.length >= maximumBatchItems || size + piece.text.length > maximumBatchCharacters)) { finish(); }
				current.push(piece); size += piece.text.length;
			}
		}
	}
	finish(); return { batches, plans };
}
async function abortable<T>(start: () => Promise<T>, signal: AbortSignal): Promise<T> {
	signal.throwIfAborted();
	let abort!: () => void;
	try {
		return await Promise.race([start(), new Promise<never>((_resolve, reject) => {
			abort = () => reject(signal.reason); signal.addEventListener('abort', abort, { once: true });
			if (signal.aborted) { abort(); }
		})]);
	} finally { signal.removeEventListener('abort', abort); }
}
function httpFailure(status: number): Error {
	if (status === 401 || status === 403) { return new Error('translation-authentication'); }
	if (status === 402) { return new Error('translation-quota'); }
	if (status === 429) { return new Error('translation-rate-limit'); }
	if (status === 413 || status === 414) { return new Error('translation-capacity'); }
	return new Error(status >= 500 ? 'translation-unavailable' : 'translation-request-rejected');
}
async function readResponse(response: Response, signal: AbortSignal): Promise<{ text: string; bytes: number }> {
	if (Number(response.headers.get('Content-Length')) > maximumResponseBytes) { void response.body?.cancel().catch(() => {}); throw new Error('translation-too-large'); }
	if (!response.body) { throw new Error('translation-empty-response'); }
	const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true });
	let text = '', bytes = 0, complete = false;
	try {
		for (;;) {
			const item = await abortable(() => reader.read(), signal);
			if (item.done) { complete = true; break; }
			bytes += item.value.byteLength;
			if (bytes > maximumResponseBytes) { throw new Error('translation-too-large'); }
			try { text += decoder.decode(item.value, { stream: true }); } catch { throw new Error('translation-invalid-output'); }
		}
		try { text += decoder.decode(); } catch { throw new Error('translation-invalid-output'); }
		if (!text.trim()) { throw new Error('translation-empty-response'); }
		return { text, bytes };
	} catch (error) {
		signal.throwIfAborted();
		if (error instanceof Error && knownFailures.has(error.message)) { throw error; }
		throw new Error('translation-network');
	} finally {
		if (!complete) { void reader.cancel().catch(() => {}); }
		reader.releaseLock();
	}
}
async function requestBatch(batch: Batch, from: string | undefined, to: string, signal: AbortSignal, fetcher: typeof globalThis.fetch, diagnostic: Diagnostic, receiving: () => void): Promise<string> {
	const controller = new AbortController(), requestSignal = AbortSignal.any([signal, controller.signal]);
	const timeout = setTimeout(() => controller.abort(new Error('translation-response-timeout')), requestTimeoutMs);
	let status: number | undefined, responseBytes: number | undefined;
	try {
		requestSignal.throwIfAborted();
		let result: Response;
		try {
			const source = from ? 'from=' + from + '&' : '';
			result = await abortable(() => fetcher('https://edge.microsoft.com/translate/translatetext?' + source + 'to=' + to + '&isEnterpriseClient=false', {
				method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit', redirect: 'error', body: JSON.stringify(batch.pieces.map(piece => piece.text)), signal: requestSignal
			}), requestSignal);
		} catch {
			requestSignal.throwIfAborted(); throw new Error('translation-network');
		}
		requestSignal.throwIfAborted(); status = result.status;
		if (!result.ok) { void result.body?.cancel().catch(() => {}); throw httpFailure(status); }
		receiving(); const body = await readResponse(result, requestSignal); responseBytes = body.bytes;
		diagnostic({ stage: 'request', batch: batch.id, items: batch.pieces.length, status, responseBytes }); return body.text;
	} catch (error) {
		const failure = requestSignal.aborted ? requestSignal.reason : error;
		diagnostic({ stage: 'request', batch: batch.id, items: batch.pieces.length, status, responseBytes, failure: safeFailure(failure), failureStage: 'request' }); throw failure;
	} finally { clearTimeout(timeout); controller.abort(); }
}
function parseResponse(text: string, batch: Batch, to: string): string[] {
	let value: unknown;
	try { value = JSON.parse(text); } catch { throw new TranslationValidationError({ code: 'translation-invalid-output', issue: 'json' }); }
	if (!Array.isArray(value) || value.length !== batch.pieces.length || value.some(item => !item || !Array.isArray(item.translations) || item.translations.length !== 1 || item.translations[0]?.to !== to || typeof item.translations[0]?.text !== 'string')) { throw new TranslationValidationError({ code: 'translation-invalid-output', issue: 'parts' }); }
	if (value.some(item => !item.translations[0].text.trim())) { throw new Error('translation-empty-response'); }
	return value.map(item => item.translations[0].text);
}

/** Selections can contain any language. Do not declare all non-Chinese prose to be English. */
export function translateMicrosoftText(prepared: PreparedTranslationContent, target: 'en' | 'zh-CN', signal: AbortSignal, request: typeof fetch): Promise<string> {
	return translateMicrosoft(() => ({
		prepared, from: undefined, to: target === 'en' ? 'en' : 'zh-Hans', finish: parts => parts[0].text
	}), signal, () => {}, { fetch: request });
}

export async function translateMicrosoftStatement(ticket: StatementTranslationTicket, signal: AbortSignal, progress: (completed: number, total: number, phase?: StatementTranslationPhase) => void, options: MicrosoftTranslationOptions = {}): Promise<StatementVersion> {
	return translateMicrosoft(() => {
		const prepared = prepareStatementTranslation(ticket.source, ticket.targetLanguage);
		const from = ticket.source.version.language === 'en' ? 'en' : 'zh-Hans', to = ticket.targetLanguage === 'en' ? 'en' : 'zh-Hans';
		return { prepared, from, to, finish: parts => applyStatementTranslation(prepared, parts) };
	}, signal, progress, options);
}

/** Owns both the 180-second task deadline and each 30-second request/body deadline. */
async function translateMicrosoft<T>(
	prepare: () => { prepared: PreparedTranslationContent; from?: string; to: string; finish(parts: TranslationPart[]): T },
	signal: AbortSignal, progress: (completed: number, total: number, phase?: StatementTranslationPhase) => void, options: MicrosoftTranslationOptions
): Promise<T> {
	signal.throwIfAborted();
	const controller = new AbortController(), taskSignal = AbortSignal.any([signal, controller.signal]), started = performance.now();
	const timeout = setTimeout(() => controller.abort(new Error('translation-timeout')), taskTimeoutMs);
	const diagnostic: Diagnostic = value => { try { options.diagnostic?.({ ...value, elapsedMs: Math.round(performance.now() - started) }); } catch { /* Diagnostics cannot fail a translation. */ } };
	let failureStage: MicrosoftTranslationDiagnostic['failureStage'] = 'prepare';
	try {
		const { prepared, from, to, finish } = prepare(), { batches, plans } = prepareBatches(prepared.parts);
		const values = new Map<Piece, string>(), round = new AbortController(), requestSignal = AbortSignal.any([taskSignal, round.signal]);
		let next = 0, completed = 0, receiving = false, failedAt: MicrosoftTranslationDiagnostic['failureStage'];
		progress(0, batches.length, 'waiting'); diagnostic({ stage: 'prepared', batches: batches.length, parts: prepared.parts.length });
		const worker = async () => {
			while (next < batches.length) {
				requestSignal.throwIfAborted(); const batch = batches[next++];
				let stage: MicrosoftTranslationDiagnostic['failureStage'] = 'request';
				try {
					const text = await requestBatch(batch, from, to, requestSignal, options.fetch ?? globalThis.fetch, diagnostic, () => {
						if (!receiving && !requestSignal.aborted) { receiving = true; progress(completed, batches.length, 'receiving'); }
					});
					requestSignal.throwIfAborted(); stage = 'parse';
					const translated = parseResponse(text, batch, to);
					stage = 'part'; batch.pieces.forEach((piece, index) => {
						if (!/\p{L}/u.test(translated[index])) { throw new TranslationValidationError({ code: 'translation-missing-prose', issue: 'missing-prose', partId: piece.partId }); }
						// Target-language spacing may be required beside host-owned atoms.
						values.set(piece, to === 'zh-Hans' ? normalizeChineseNumber(piece.text, translated[index]) : translated[index]);
					});
					completed++; progress(completed, batches.length, 'receiving');
				} catch (error) { failedAt ??= stage; round.abort(error); throw error; }
			}
		};
		const workers = Array.from({ length: Math.min(concurrency, batches.length) }, worker);
		try { await Promise.all(workers); }
		catch (error) { round.abort(error); await Promise.allSettled(workers); taskSignal.throwIfAborted(); failureStage = failedAt; throw error; }
		finally { round.abort(); }
		taskSignal.throwIfAborted(); progress(completed, batches.length, 'validating'); failureStage = 'part';
		const verified = plans.map(plan => validateTranslationPart(prepared, { id: plan.id, text: plan.spans.map(span => typeof span === 'string' ? span : span.prefix + span.pieces.map(piece => values.get(piece)! + piece.separator).join('') + span.suffix).join('') }));
		failureStage = 'document'; const translated = finish(verified);
		taskSignal.throwIfAborted(); diagnostic({ stage: 'validated' }); return translated;
	} catch (error) {
		const failure = taskSignal.aborted ? taskSignal.reason : error;
		diagnostic({ stage: 'failed', failure: safeFailure(failure), failureStage }); signal.throwIfAborted();
		if (controller.signal.aborted) { throw controller.signal.reason; }
		if (failure instanceof Error && knownFailures.has(failure.message.split(':', 1)[0])) { throw failure; }
		throw new Error('translation-service-failed');
	} finally { clearTimeout(timeout); controller.abort(); }
}
