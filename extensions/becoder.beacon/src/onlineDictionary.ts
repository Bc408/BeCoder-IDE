/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'node:crypto';

export interface OnlineEntry {
	word: string;
	ukIpa?: string;
	usIpa?: string;
	senses: { pos: string; text: string }[];
	forms: { name: string; value: string }[];
	phrases: { en: string; zh: string }[];
	examples: { en: string; zh: string }[];
}
export type OnlineResult = { kind: 'hit'; entry: OnlineEntry } | { kind: 'miss' | 'auth' | 'forbidden' | 'quota' | 'rate' | 'timeout' | 'unavailable' | 'invalid' };

type Attempt = OnlineResult | { kind: 'empty' };
type Limit = { kind: 'quota' | 'rate'; until: number } | { kind: 'busy'; signal: AbortSignal };
const transports = new WeakMap<typeof fetch, Map<string, Limit>>();
const endpoint = 'https://uapis.cn/api/v1/dictionary/lookup';
const maxBytes = 256 * 1024;
const invalid = Symbol('invalid dictionary response');

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}
function record(value: unknown): Record<string, unknown> {
	if (!isRecord(value)) { throw invalid; }
	return value;
}
function plainText(value: unknown, limit: number): string | undefined {
	if (typeof value !== 'string' || value.length > limit || /[\p{Cc}\p{Cf}\p{Cs}<>]|(?:https?:\/\/|javascript:|data:)|\]\s*\(/iu.test(value)) { return undefined; }
	return value.trim();
}
function coreText(value: unknown, limit: number): string {
	const result = plainText(value, limit);
	if (result === undefined) { throw invalid; }
	return result;
}

// The byte cap bounds the input. Limit displayed rows after filtering, not the provider's array length.
function optionalRows<T>(value: unknown, limit: number, project: (row: Record<string, unknown>) => T | undefined): T[] {
	const result: T[] = [];
	if (!Array.isArray(value)) { return result; }
	for (const row of value) {
		if (!isRecord(row)) { continue; }
		const item = project(row);
		if (item === undefined) { continue; }
		result.push(item);
		if (result.length === limit) { break; }
	}
	return result;
}
function bilingual(source: unknown, translation: unknown) {
	const en = plainText(source, 1024), zh = plainText(translation, 1024);
	return en && zh && /[a-z]/i.test(en) && /\p{Script=Han}/u.test(zh) ? { en, zh } : undefined;
}
function pronunciation(value: unknown): string | undefined {
	return isRecord(value) ? plainText(value.text, 128) : undefined;
}

function parseEntry(body: Record<string, unknown>, query: string): Attempt {
	const data = record(body.entry);
	if (body.found !== true || data.language !== 'en' || typeof data.word !== 'string' || !/^[a-zA-Z]{1,64}$/.test(data.word)) { throw invalid; }
	const forms = optionalRows(data.word_forms, 32, row => {
		const name = plainText(row.name, 64), value = plainText(row.value, 128);
		return name && value ? { name, value } : undefined;
	});
	if (data.word.toLowerCase() !== query && !forms.some(form => form.value.toLowerCase() === query)) { throw invalid; }
	const entry: OnlineEntry = {
		word: data.word, senses: [], forms,
		phrases: optionalRows(data.phrases, 64, row => bilingual(row.phrase, row.meaning)),
		examples: optionalRows(data.examples, 32, row => bilingual(row.source, row.translation))
	};
	if (isRecord(data.phonetics)) {
		const phonetics = data.phonetics;
		const uk = pronunciation(phonetics.uk), us = pronunciation(phonetics.us);
		if (uk) { entry.ukIpa = uk; }
		if (us) { entry.usIpa = us; }
	}
	const definitions = data.definitions === undefined ? [] : data.definitions;
	if (!Array.isArray(definitions) || definitions.length > 64) { throw invalid; }
	for (const definition of definitions) {
		const row = record(definition);
		const meaning = coreText(row.meaning, 2048);
		const pos = row.part_of_speech === undefined ? '' : coreText(row.part_of_speech, 32);
		if (!/\p{Script=Han}/u.test(meaning)) { continue; }
		const prefix = /^(n|v|vi|vt|adj|adv|prep|pron|conj|interj|art|num|aux|int|det)\.\s*/i.exec(meaning);
		if (prefix && (!pos || pos === prefix[1] + '.')) {
			entry.senses.push({ pos: prefix[1] + '.', text: meaning.slice(prefix[0].length) });
		} else {
			entry.senses.push({ pos, text: meaning });
		}
	}
	return entry.senses.length ? { kind: 'hit', entry } : { kind: 'empty' };
}

async function readBody(response: Response, signal: AbortSignal): Promise<Record<string, unknown>> {
	if (!response.body || Number(response.headers.get('Content-Length')) > maxBytes) {
		void response.body?.cancel().catch(() => {});
		throw invalid;
	}
	const reader = response.body.getReader();
	const cancel = () => { void reader.cancel().catch(() => {}); };
	signal.addEventListener('abort', cancel, { once: true });
	const decoder = new TextDecoder('utf-8', { fatal: true });
	let bytes = 0, json = '';
	try {
		for (;;) {
			const item = await reader.read();
			signal.throwIfAborted();
			if (item.done) { break; }
			bytes += item.value.byteLength;
			if (bytes > maxBytes) { cancel(); throw invalid; }
			try { json += decoder.decode(item.value, { stream: true }); } catch { cancel(); throw invalid; }
		}
		try { return record(JSON.parse(json + decoder.decode())); } catch { throw invalid; }
	} finally {
		signal.removeEventListener('abort', cancel);
		reader.releaseLock();
	}
}

function retryTime(header: string | null, reset: unknown): number {
	if (header && /^\d+$/.test(header)) {
		const until = Date.now() + Number(header) * 1000;
		if (Number.isSafeInteger(until)) { return until; }
	}
	if (header && new Date(header).toUTCString() === header) { return Date.parse(header); }
	if (typeof reset === 'string' && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(reset)) { return Date.parse(reset); }
	return 0;
}

/** The caller owns identity changes and the fixed example word for a connection test. */
export async function lookupOnline(word: string, key: string | undefined, signal: AbortSignal, testOnly = false, fetcher: typeof fetch = fetch): Promise<OnlineResult> {
	signal.throwIfAborted();
	if (!/^(?:[a-z]{2,64}|[ai])$/.test(word)) { return { kind: 'invalid' }; }
	if (key !== undefined && !/^[!-~]{1,4096}$/.test(key)) { return { kind: 'auth' }; }

	// No queue or replay. A cancelled request immediately yields its slot to a new selection.
	const identity = key === undefined ? 'guest' : createHash('sha256').update(key).digest('hex');
	const limits = transports.get(fetcher) ?? new Map<string, Limit>();
	transports.set(fetcher, limits);
	for (const [id, limit] of limits) {
		if (limit.kind === 'busy' ? limit.signal.aborted : limit.until <= Date.now()) { limits.delete(id); }
	}
	const limit = limits.get(identity);
	if (limit) { return { kind: limit.kind === 'busy' ? 'rate' : limit.kind }; }

	const timer = new AbortController();
	const requestSignal = AbortSignal.any([signal, timer.signal]);
	const timeout = setTimeout(() => timer.abort(), 5000);
	const slot: Limit = { kind: 'busy', signal: requestSignal };
	limits.set(identity, slot);
	const aborted = new Promise<void>(resolve => {
		requestSignal.addEventListener('abort', () => resolve(), { once: true });
	});
	async function request(local: boolean): Promise<Attempt> {
		requestSignal.throwIfAborted();
		const url = `${endpoint}?word=${word}${local ? '&engine=local' : ''}`;
		const response = await Promise.race([aborted, fetcher(url, {
			method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', signal: requestSignal,
			headers: key === undefined ? {} : { Authorization: `Bearer ${key}` }
		})]);
		requestSignal.throwIfAborted();
		if (!response) { throw invalid; }
		const status = response.status;
		if (status !== 200 && status !== 404 && status !== 429 && status !== 402) {
			void response.body?.cancel().catch(() => {});
			if (status === 401) { return { kind: 'auth' }; }
			if (status === 403) { return { kind: 'forbidden' }; }
			return { kind: 'unavailable' };
		}
		if (status === 429 || status === 402) {
			const body = await readBody(response, requestSignal).catch(() => undefined);
			requestSignal.throwIfAborted();
			const code = typeof body?.code === 'string' ? body.code : body?.error;
			const kind = status === 402 || code === 'VISITOR_MONTHLY_QUOTA_EXHAUSTED' ? 'quota' : 'rate';
			const until = retryTime(response.headers.get('Retry-After'), body?.reset_at);
			if (until > Date.now()) { limits.set(identity, { kind, until }); }
			return { kind };
		}
		const body = await readBody(response, requestSignal);
		if (status === 404) { return { kind: body.code === 'WORD_NOT_FOUND' ? 'miss' : 'unavailable' }; }
		return parseEntry(body, word);
	}
	try {
		const first = await request(true);
		requestSignal.throwIfAborted();
		if (first.kind !== 'empty' && first.kind !== 'miss') { return first; }
		if (testOnly) { return { kind: 'unavailable' }; }
		const second = await request(false);
		requestSignal.throwIfAborted();
		if (second.kind === 'empty' || (second.kind === 'miss' && first.kind !== 'miss')) { return { kind: 'unavailable' }; }
		return second;
	} catch (error) {
		signal.throwIfAborted();
		if (timer.signal.aborted) { return { kind: 'timeout' }; }
		return { kind: error === invalid ? 'invalid' : 'unavailable' };
	} finally {
		if (limits.get(identity) === slot) { limits.delete(identity); }
		clearTimeout(timeout);
		timer.abort();
	}
}
