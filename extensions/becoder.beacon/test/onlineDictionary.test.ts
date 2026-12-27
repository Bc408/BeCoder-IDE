/* Copyright (c) BeCoder contributors. Licensed under MIT. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lookupOnline } from '../src/onlineDictionary';

const signal = new AbortController().signal;
const sampleKey = 'synthetic-test-token';
const hit = (fields: Record<string, unknown> = {}) => Response.json({
	found: true, entry: { word: 'flim', language: 'en', definitions: [{ meaning: '微光' }], ...fields }
});
const miss = () => Response.json({ code: 'WORD_NOT_FOUND' }, { status: 404 });
const empty = () => hit({ definitions: [] });
function fixture(...responses: Response[]) {
	const calls: { url: string; init?: RequestInit }[] = [];
	const fetcher: typeof fetch = async (url, init) => {
		calls.push({ url: String(url), init });
		const response = responses.shift();
		if (!response) { throw new Error('Unexpected request'); }
		return response;
	};
	return { calls, fetcher };
}

test('guest requests only the normalized word; projects independent plain-text fields and ignores audio and English definitions', async () => {
	const { calls, fetcher } = fixture(hit({
		phonetics: { uk: { text: 'flɪm', audio: 'https://example.invalid/audio' } },
		definitions: [{ part_of_speech: 'n.', meaning: '微光' }, { meaning: 'v. 闪一下' }, { meaning: '合成词' }],
		english_definitions: [{ part_of_speech: 'adv.', definition: 'unrelated' }],
		word_forms: [{ name: '复数', value: 'flims' }], phrases: [{ phrase: 'one flim', meaning: '一点微光' }],
		examples: [{ source: 'A flim fades.', translation: '微光渐暗。' }]
	}));
	assert.deepEqual(await lookupOnline('flim', undefined, signal, false, fetcher), { kind: 'hit', entry: {
		word: 'flim', ukIpa: 'flɪm', senses: [{ pos: 'n.', text: '微光' }, { pos: 'v.', text: '闪一下' }, { pos: '', text: '合成词' }],
		forms: [{ name: '复数', value: 'flims' }], phrases: [{ en: 'one flim', zh: '一点微光' }], examples: [{ en: 'A flim fades.', zh: '微光渐暗。' }]
	} });
	assert.equal(calls.length, 1);
	const { url, init } = calls[0];
	assert.equal(url, 'https://uapis.cn/api/v1/dictionary/lookup?word=flim&engine=local');
	assert.equal(init?.method, 'GET'); assert.equal(init?.redirect, 'error'); assert.equal(init?.credentials, 'omit');
	assert.equal(init?.referrerPolicy, 'no-referrer'); assert.equal(init?.body, undefined);
	assert.deepEqual([...new Headers(init?.headers)], []);
});

test('only a definite miss or well-formed entry without Chinese senses permits one same-identity default lookup', async () => {
	for (const first of [miss(), empty(), hit({ definitions: undefined }), hit({ definitions: [{ meaning: 'only English' }], phonetics: { uk: { text: 'old' } } })]) {
		const { calls, fetcher } = fixture(first, hit({ phonetics: { us: { text: 'flɪm' } } }));
		assert.deepEqual(await lookupOnline('flim', sampleKey, signal, false, fetcher), { kind: 'hit', entry: {
			word: 'flim', usIpa: 'flɪm', senses: [{ pos: '', text: '微光' }], forms: [], phrases: [], examples: []
		} });
		assert.deepEqual(calls.map(c => c.url), ['https://uapis.cn/api/v1/dictionary/lookup?word=flim&engine=local', 'https://uapis.cn/api/v1/dictionary/lookup?word=flim']);
		assert.equal(calls[0].init?.signal, calls[1].init?.signal);
		for (const { init } of calls) { assert.deepEqual([...new Headers(init?.headers)], [['authorization', `Bearer ${sampleKey}`]]); }
	}
});

test('only two explicit misses yield miss; never repeat a connection test or hide a fallback failure', async () => {
	for (const [first, second, expected] of [[miss(), miss(), 'miss'], [miss(), empty(), 'unavailable'], [empty(), miss(), 'unavailable'], [empty(), empty(), 'unavailable'], [miss(), new Response(null, { status: 403 }), 'forbidden']] as const) {
		const { calls, fetcher } = fixture(first, second);
		assert.deepEqual(await lookupOnline('flim', undefined, signal, false, fetcher), { kind: expected });
		assert.equal(calls.length, 2);
	}
	for (const first of [miss(), empty()]) {
		const { calls, fetcher } = fixture(first);
		await lookupOnline('flim', sampleKey, signal, true, fetcher);
		assert.equal(calls.length, 1);
	}
});

test('rejects invalid queries and credentials locally without becoming a guest', async () => {
	const { calls, fetcher } = fixture();
	for (const word of ['', 'x', 'a b', 'flim&key=abc', '路径', 'a'.repeat(65), 'one\n']) {
		assert.deepEqual(await lookupOnline(word, undefined, signal, false, fetcher), { kind: 'invalid' });
	}
	for (const key of ['', ' ', 'token\r\nOther: value']) {
		assert.deepEqual(await lookupOnline('flim', key, signal, false, fetcher), { kind: 'auth' });
	}
	assert.equal(calls.length, 0);
});

test('a well-formed entry survives missing, non-Chinese, invisible and unsafe optional rows', async () => {
	const badPairs = [null, {}, { en: 'alone' }, { zh: '缺项' }, { en: 123, zh: '错型' }, { en: 'flim', zh: 'English only' },
		{ en: 'flim\u200b', zh: '零宽' }, { en: 'flim', zh: '异常\u202e' }, { en: 'flim', zh: '微\ufeff光' },
		{ en: '<img src=x>', zh: '图片' }, { en: 'flim', zh: '[链接](https://example.invalid)' },
		{ en: 'javascript:alert(0)', zh: '脚本' }, { en: 'flim', zh: '字'.repeat(2048) }];
	const { calls, fetcher } = fixture(hit({
		phonetics: { uk: { text: 5 }, us: { text: 'flɪm' } },
		word_forms: [null, { name: '复数', value: 'flims\u200d' }, { name: '过去式', value: 'flimmed' }],
		phrases: [...badPairs.map(p => p && { phrase: p.en, meaning: p.zh }), { phrase: 'one flim', meaning: '一点微光' }],
		examples: [...badPairs.map(p => p && { source: p.en, translation: p.zh }), { source: 'A flim fades.', translation: '微光渐暗。' }]
	}));
	assert.deepEqual(await lookupOnline('flim', undefined, signal, false, fetcher), { kind: 'hit', entry: {
		word: 'flim', usIpa: 'flɪm', senses: [{ pos: '', text: '微光' }], forms: [{ name: '过去式', value: 'flimmed' }],
		phrases: [{ en: 'one flim', zh: '一点微光' }], examples: [{ en: 'A flim fades.', zh: '微光渐暗。' }]
	} });
	assert.equal(calls.length, 1);
});

test('large optional collections are capped after filtering, not rejected or counted against core senses', async () => {
	const lines = Array.from({ length: 100 }, (_, i) => ({ en: `flim ${i}`, zh: `微光 ${i}` }));
	const { calls, fetcher } = fixture(hit({
		phrases: [null, ...lines.map(pair => ({ phrase: pair.en, meaning: pair.zh }))],
		examples: [{}, ...lines.map(pair => ({ source: pair.en, translation: pair.zh }))]
	}));
	const result = await lookupOnline('flim', undefined, signal, false, fetcher);
	assert.ok(result.kind === 'hit'); assert.equal(calls.length, 1);
	assert.deepEqual(result.entry.phrases, lines.slice(0, 64));
	assert.deepEqual(result.entry.examples, lines.slice(0, 32));
});

test('all optional fields may be absent or unusable, including on the default engine', async () => {
	const { calls, fetcher } = fixture(miss(), hit({
		phonetics: { uk: { text: '\u200b' }, us: { audio: 'not returned' } }, word_forms: null,
		examples: [{ source: 'flim' }], phrases: [{ phrase: 'flim', meaning: 'only English' }]
	}));
	assert.deepEqual(await lookupOnline('flim', undefined, signal, false, fetcher), { kind: 'hit', entry: {
		word: 'flim', senses: [{ pos: '', text: '微光' }], forms: [], phrases: [], examples: []
	} });
	assert.equal(calls.length, 2);
});

test('malformed core content and unproven headwords remain invalid and cannot cause a second request', async () => {
	for (const response of [new Response('not JSON'), Response.json({ code: 'WORD_NOT_FOUND' }), Response.json({ found: false }),
		Response.json({ found: true, entry: [] }), hit({ language: 'fr' }), hit({ word: 'other' }),
		hit({ word: 'other', word_forms: [{ name: '复数\u200b', value: 'flim' }] }),
		hit({ definitions: 'invalid' }), hit({ definitions: [null] }), hit({ definitions: [{ meaning: 123 }] }),
		hit({ definitions: [{ meaning: '<b>异常</b>' }] }), hit({ definitions: [{ meaning: '字'.repeat(8192) }] }),
		hit({ definitions: [{ meaning: '释义\u0000' }] }), hit({ definitions: [{ meaning: '[链接](https://example.invalid)' }] })]) {
		const { calls, fetcher } = fixture(response);
		assert.deepEqual(await lookupOnline('flim', undefined, signal, false, fetcher), { kind: 'invalid' });
		assert.equal(calls.length, 1);
	}
});

test('neither a generic 404 nor another business code proves a miss', async () => {
	for (const response of [new Response(null, { status: 404 }), Response.json({ code: 'OTHER' }, { status: 404 })]) {
		const { calls, fetcher } = fixture(response);
		const result = await lookupOnline('flim', undefined, signal, false, fetcher);
		assert.ok(result.kind === 'invalid' || result.kind === 'unavailable');
		assert.equal(calls.length, 1);
	}
});

test('a different headword requires an explicit form and keeps its own spelling', async () => {
	const { fetcher } = fixture(hit({ word_forms: [{ name: '复数', value: 'flims' }] }));
	const result = await lookupOnline('flims', undefined, signal, false, fetcher);
	assert.ok(result.kind === 'hit'); assert.equal(result.entry.word, 'flim');
});

test('isolates HTTP failures, quota and untrusted network exceptions; never retries with a different identity', async () => {
	for (const [status, code, kind] of [[401, '', 'auth'], [403, '', 'forbidden'], [402, '', 'quota'], [429, 'VISITOR_MONTHLY_QUOTA_EXHAUSTED', 'quota'], [429, 'RATE_LIMITED', 'rate'], [502, 'WORD_NOT_FOUND', 'unavailable']] as const) {
		const { calls, fetcher } = fixture(Response.json({ code, message: sampleKey }, { status }));
		assert.deepEqual(await lookupOnline('flim', sampleKey, signal, false, fetcher), { kind });
		assert.equal(calls.length, 1);
	}
	assert.deepEqual(await lookupOnline('flim', sampleKey, signal, false, async () => { throw new Error(sampleKey); }), { kind: 'unavailable' });
});

test('honors Retry-After without a queue or replay and without blocking a different identity', async t => {
	t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
	const { calls, fetcher } = fixture(new Response(null, { status: 429, headers: { 'Retry-After': '2' } }), hit(), hit());
	const query = (key?: string) => lookupOnline('flim', key, signal, false, fetcher);
	assert.deepEqual(await query(), { kind: 'rate' });
	assert.deepEqual(await query(), { kind: 'rate' });
	assert.equal((await query(sampleKey)).kind, 'hit');
	t.mock.timers.tick(2000); assert.equal(calls.length, 2);
	assert.equal((await query()).kind, 'hit'); assert.equal(calls.length, 3);
});

test('caps decompressed bytes while streaming, cancels the reader and rejects invalid UTF-8', async () => {
	let cancelled = false;
	const body = new ReadableStream<Uint8Array>({
		start(controller) { controller.enqueue(new Uint8Array(256 * 1024).fill(32)); controller.enqueue(new Uint8Array([32])); },
		cancel() { cancelled = true; }
	});
	for (const response of [new Response(body), new Response(new Uint8Array([255]))]) {
		const { fetcher, calls } = fixture(response);
		assert.deepEqual(await lookupOnline('flim', undefined, signal, false, fetcher), { kind: 'invalid' });
		assert.equal(calls.length, 1);
	}
	assert.equal(cancelled, true);
});

test('cancellation stops pending reads and prevents fallback even if the transport ignores abort', async () => {
	const controller = new AbortController();
	let cancelled = false;
	const { fetcher, calls } = fixture(new Response(new ReadableStream({ cancel() { cancelled = true; } })));
	const run = () => lookupOnline('flim', undefined, controller.signal, false, fetcher);
	const pending = run(); await new Promise(resolve => setImmediate(resolve)); controller.abort();
	await assert.rejects(pending, { name: 'AbortError' });
	await assert.rejects(run(), { name: 'AbortError' });
	assert.equal(cancelled, true); assert.equal(calls.length, 1);
});

test('one five-second deadline covers both engines even with an unresponsive fetcher', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let calls = 0;
	const pending = lookupOnline('flim', undefined, signal, false, async () => {
		if (++calls === 1) { t.mock.timers.tick(4000); return miss(); }
		return new Promise<Response>(() => {});
	});
	await new Promise(resolve => setImmediate(resolve)); assert.equal(calls, 2);
	t.mock.timers.tick(1000);
	assert.deepEqual(await pending, { kind: 'timeout' });
});

test('sync fetch failures never leak a thrown value or leave the transport busy', async () => {
	let calls = 0;
	const fetcher: typeof fetch = () => { calls++; throw new Error(sampleKey); };
	for (let i = 0; i < 2; i++) {
		assert.deepEqual(await lookupOnline('flim', sampleKey, signal, false, fetcher), { kind: 'unavailable' });
	}
	assert.equal(calls, 2);
});

test('same-identity overlap is rejected immediately; cancellation frees the slot before the old call settles', async () => {
	const controller = new AbortController();
	let calls = 0;
	const fetcher: typeof fetch = async () => ++calls === 1 ? new Promise<Response>(() => {}) : hit();
	const query = (current: AbortSignal) => lookupOnline('flim', sampleKey, current, false, fetcher);
	const pending = query(controller.signal);
	assert.deepEqual(await query(signal), { kind: 'rate' }); assert.equal(calls, 1);
	controller.abort();
	const next = query(signal);
	await assert.rejects(pending, { name: 'AbortError' });
	assert.equal((await next).kind, 'hit'); assert.equal(calls, 2);
});

test('quota reset and HTTP date are honored; invalid retry metadata does not create a cooldown', async t => {
	const now = Date.UTC(2026, 0, 1);
	t.mock.timers.enable({ apis: ['Date'], now });
	const { calls, fetcher } = fixture(
		Response.json({ code: 429, error: 'VISITOR_MONTHLY_QUOTA_EXHAUSTED', reset_at: new Date(now + 1000).toISOString() }, { status: 429 }),
		new Response(null, { status: 429, headers: { 'Retry-After': new Date(now + 2000).toUTCString() } }),
		new Response(null, { status: 429, headers: { 'Retry-After': '-1' } }), hit()
	);
	const query = () => lookupOnline('flim', undefined, signal, false, fetcher);
	for (const kind of ['quota', 'rate']) {
		assert.deepEqual(await query(), { kind }); assert.deepEqual(await query(), { kind });
		t.mock.timers.tick(1000);
	}
	assert.deepEqual(await query(), { kind: 'rate' }); assert.equal((await query()).kind, 'hit');
	assert.equal(calls.length, 4);
});

test('cancellation on a miss suppresses the default engine; normalized single letters and the 64-letter boundary are allowed', async () => {
	const controller = new AbortController();
	let calls = 0;
	const fetcher: typeof fetch = async () => { calls++; controller.abort(); return miss(); };
	await assert.rejects(lookupOnline('flim', undefined, controller.signal, false, fetcher), { name: 'AbortError' });
	assert.equal(calls, 1);
	for (const word of ['a', 'i', 'a'.repeat(64)]) {
		assert.equal((await lookupOnline(word, undefined, signal, false, async () => hit({ word }))).kind, 'hit');
	}
});
