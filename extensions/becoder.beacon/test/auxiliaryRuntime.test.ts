/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { AuxiliaryRuntime, type AuxiliaryHost } from '../src/auxiliaryRuntime';
import type { AuxView } from '../src/auxiliaryProtocol';

const quote = { kind: 'quote', question: 'original', answer: 'complete answer', selection: 'selected' } as const;
const diagnostic = { kind: 'diagnostic', documentId: 'private-path', version: 7, language: 'cpp', code: 'first\npassword=hidden\nlast', message: 'expected semicolon', range: { startLine: 0, startColumn: 1, endLine: 0, endColumn: 2 } } as const;
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(overrides: Partial<AuxiliaryHost> = {}) {
	let view: AuxView;
	const calls: string[] = [], translations: string[] = [];
	const runtime = new AuxiliaryRuntime({
		lookup: async () => ({ kind: 'unavailable' }),
		project(value) { view = value; },
		close() {},
		settings() {},
		selectModel() {},
		readScope: async () => ({ runtimeBusy: false, collectionPending: false }),
		model: () => async function* (messages) { calls.push(JSON.stringify(messages)); yield 'answer'; },
		connection: () => ({ provider: 'microsoft', baseURL: '', model: '', parameters: {} }),
		translate: async text => { translations.push(text); return '译文'; }, ...overrides
	});
	const act = (type: string, tabId: string, fields = {}) => runtime.action({ instance: runtime.instance, type, tabId, ...fields });
	const send = (id: string, text: string, draftRevision = 1) => {
		act('draft', id, { draftRevision, text }); act('send', id, { draftRevision, text });
	};
	return { runtime, calls, translations, act, send, view: () => view, tab: (id: string) => view.tabs.find(tab => tab.id === id)! };
}

test('quote opens without a request, competing tab is rejected before async gate and never replays', async () => {
	const held = Promise.withResolvers<void>();
	const f = fixture({ readScope: async () => { await held.promise; return { runtimeBusy: false, collectionPending: false }; } });
	const a = f.runtime.open(quote, 1), b = f.runtime.open(quote, 2);
	assert.notEqual(a, b);
	assert.equal(f.calls.length, 0);
	f.send(a, 'follow'); f.send(b, 'keep'); f.act('draft', a, { draftRevision: 2, text: 'newer' });
	assert.equal(f.tab(b).busy, false); assert.equal(f.tab(b).draft, 'keep');
	assert.ok(f.tab(b).notice);
	held.resolve(); await tick();
	assert.equal(f.calls.length, 1);
	for (const word of ['original', 'complete answer', 'selected', 'follow']) { assert.ok(f.calls[0].includes(word)); }
	assert.equal(f.tab(a).draft, 'newer'); assert.equal(f.view().activeId, b); assert.equal(f.tab(a).unread, true);
	f.runtime.dispose();
});

test('word never auto-translates, explicit fallback keeps identity and Microsoft does not use the model gate', async () => {
	const f = fixture({ readScope: async () => ({ collectionPending: true, runtimeBusy: false }) });
	const id = f.runtime.open({ kind: 'word', word: 'graph', raw: '“Graph”' }, 1);
	await tick();
	assert.equal(f.tab(id).plain, true); assert.deepEqual(f.translations, []);
	f.act('translatePlain', id); await tick();
	assert.deepEqual(f.translations, ['“Graph”']); assert.equal(f.tab(id).kind, 'translation');
	f.send(id, 'question'); await tick();
	assert.match(f.tab(id).notice!, /Saving user activity/); assert.equal(f.tab(id).draft, 'question'); assert.deepEqual(f.calls, []);
	f.runtime.dispose();
});

test('diagnostic and related locations are one-based only in the model projection', async () => {
	const inputs: string[] = [];
	const f = fixture({ model: analyze => {
		assert.ok(analyze);
		return async function* (messages) { inputs.push(messages[0].text); yield 'analysis'; };
	} });
	const id = f.runtime.open({ ...diagnostic, related: [{ message: 'first use', range: diagnostic.range }] }, 1);
	await tick(); f.send(id, 'why?'); await tick();
	assert.equal(inputs.length, 2);
	for (const text of inputs) {
		const value = JSON.parse(text.split('\n')[1]);
		assert.deepEqual(value.range, { startLine: 1, startColumn: 2, endLine: 1, endColumn: 3 });
		assert.deepEqual(value.related[0].range, value.range);
		assert.equal(value.error, diagnostic.message);
	}
	assert.equal(diagnostic.range.startLine, 0);
	f.runtime.dispose();
});

test('closing one tab cancels only its request, closing the panel cancels every remaining task', async () => {
	const signals: AbortSignal[] = [], done = Promise.withResolvers<void>();
	const f = fixture({ translate: async (_, __, signal) => { signals.push(signal); await done.promise; return 'late'; } });
	const ids = ['first', 'second', 'third'].map((raw, i) => f.runtime.open({ kind: 'translation', raw }, i + 1));
	await tick();
	f.act('closeTab', ids[1]);
	assert.deepEqual(signals.map(s => s.aborted), [false, true, false]);
	const revision = f.view().revision;
	f.runtime.dispose(); done.resolve(); await tick();
	assert.ok(signals.every(s => s.aborted));
	assert.equal(f.view().revision, revision);
});

test('dirty edit cancels only the initial analysis, never sends file identity and never publishes a late chunk', async () => {
	let invalidate!: () => void, disposed = 0, body = '';
	const held = Promise.withResolvers<void>();
	const f = fixture({ model: () => async function* (messages) { body = JSON.stringify(messages); yield 'before'; await held.promise; yield 'late'; } });
	const id = f.runtime.open(diagnostic, 1, { isCurrent: () => true, onInvalidate: callback => { invalidate = callback; return { dispose() { disposed++; } }; } });
	await tick(); invalidate(); held.resolve(); await tick();
	assert.equal(f.tab(id).stale, true); assert.equal(disposed, 1); assert.match(body, /first.*last/); assert.doesNotMatch(body, /private-path|hidden/);
	assert.equal(f.tab(id).messages.at(-1)?.text, 'before'); assert.ok(!f.tab(id).retry); assert.equal(f.tab(id).busy, false);
	f.runtime.dispose();
});

test('stop and retry isolate late aborts, disposal aborts all active work', async () => {
	const signals: AbortSignal[] = [], held = Promise.withResolvers<void>();
	const f = fixture({ model: () => async function* (_, signal) { signals.push(signal); yield 'partial'; await held.promise; yield 'done'; } });
	const id = f.runtime.open(quote, 1); f.send(id, 'message'); await tick();
	f.act('stop', id, { generation: f.tab(id).generation }); assert.equal(signals[0].aborted, true); assert.equal(f.tab(id).messages.at(-1)?.text, 'partial');
	f.act('retry', id); await tick(); assert.equal(signals.length, 2);
	f.runtime.dispose(); assert.equal(signals[1].aborted, true); held.resolve(); await tick();
});

test('a blocked retry preserves previous output and a stale stop cannot abort a later generation', async () => {
	let pending = false;
	const signals: AbortSignal[] = [], held = Promise.withResolvers<void>();
	const f = fixture({ readScope: async () => ({ runtimeBusy: false, collectionPending: pending }),
		model: () => async function* (_, signal) { signals.push(signal); yield 'partial'; await held.promise; yield 'final'; } });
	const id = f.runtime.open(quote, 1); f.send(id, 'first');
	assert.equal(f.tab(id).busy, false);
	await tick();
	const generation = f.tab(id).generation;
	f.act('stop', id, { generation });
	pending = true; f.act('retry', id); await tick();
	assert.deepEqual(f.tab(id).messages.map(item => item.text), ['first', 'partial']);
	assert.ok(f.tab(id).retry);
	pending = false; f.act('retry', id); await tick();
	f.act('stop', id, { generation });
	assert.equal(signals.length, 2); assert.equal(signals[1].aborted, false);
	held.resolve(); await tick();
	assert.equal(f.tab(id).messages.at(-1)?.text, 'partialfinal');
	f.runtime.dispose();
});

test('quoted secrets are redacted before material is serialized', async () => {
	const f = fixture();
	const id = f.runtime.open({ ...quote, answer: 'const password = "quoted_marker";\nvisible' }, 1);
	f.send(id, 'why'); await tick();
	assert.match(f.calls[0], /visible/); assert.doesNotMatch(f.calls[0], /quoted_marker/);
	f.runtime.dispose();
});

test('a second invalidation while checking admission fails closed without replay', async () => {
	const first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>();
	let reads = 0;
	const f = fixture({ readScope: async () => {
		const read = ++reads;
		if (read === 1) { await first.promise; }
		if (read === 3) { await second.promise; }
		return { runtimeBusy: read === 4, collectionPending: false };
	} });
	const id = f.runtime.open(quote, 1); f.send(id, 'keep me');
	await f.runtime.refresh(); first.resolve(); await tick();
	await f.runtime.refresh(); second.resolve(); await tick();
	await f.runtime.refresh(); await tick();
	assert.equal(f.calls.length, 0); assert.equal(f.tab(id).draft, 'keep me');
	assert.ok(f.tab(id).notice); assert.equal(f.tab(id).busy, false);
	f.runtime.dispose();
});

const leaves = { kind: 'word', raw: '“Leaves”', word: 'leaves' } as const;
const candidates = ['leaf', 'leave'].map((word, i) => ({
	id: word, relations: [i ? 'thirdPerson' : 'plural'], card: {
		word, senses: [{ id: `${word}.g1`, pos: i ? 'v.' : 'n.', text: i ? 'OTHER_CARD' : 'TREE_CARD', sourceIds: ['B'] }],
		sources: [{ id: 'B', title: 'BeCoder' }]
	}
}));

test('rejects stale views without changing draft and only projects one card', async () => {
	const f = fixture({ lookup: async () => ({ kind: 'hit', candidates }) });
	const id = f.runtime.open(leaves, 1);
	await tick();
	const { listRevision } = f.tab(id).wordChoice!;
	assert.equal(f.tab(id).dictionary?.word, 'leaf');
	assert.doesNotMatch(JSON.stringify(f.view()), /OTHER_CARD/);
	f.act('draft', id, { text: '保留', draftRevision: 1 });
	for (const invalid of [{ index: -1 }, { index: 0.5 }, { index: 2 }, { listRevision: listRevision + 1 }, { instance: 'other' }]) {
		f.act('selectWord', id, { index: 1, listRevision, ...invalid });
	}
	assert.equal(f.tab(id).wordChoice?.index, 0);
	for (const index of [1, 0, 1]) {
		f.act('selectWord', id, { index, listRevision });
		assert.equal(f.tab(id).dictionary?.word, candidates[index].id);
	}
	assert.equal(f.tab(id).wordChoice?.selectionRevision, 3);
	for (const fields of [{}, { wordIndex: 0, listRevision }, { wordIndex: 1, listRevision: listRevision + 1 }]) {
		f.act('send', id, { text: '保留', draftRevision: 1, ...fields });
	}
	f.act('translatePlain', id); await tick();
	assert.deepEqual([f.tab(id).draft, f.calls, f.translations], ['保留', [], []]);
	f.runtime.dispose();
});

test('freezes each question before gate, across a failed stream, retry and later questions', async () => {
	const gate = Promise.withResolvers<void>(), requests: string[][] = [];
	const f = fixture({ lookup: async () => ({ kind: 'hit', candidates }),
		readScope: async () => { await gate.promise; return { runtimeBusy: false, collectionPending: false }; },
		model: () => async function* (messages) {
			requests.push(messages.map(m => m.text));
			yield 'partial';
			if (requests.length === 1) { throw new Error('failed'); }
		} });
	const id = f.runtime.open(leaves, 1); await tick();
	const { listRevision } = f.tab(id).wordChoice!;
	const ask = (text: string, draftRevision: number, wordIndex: number) => {
		f.act('draft', id, { text, draftRevision });
		f.act('send', id, { text, draftRevision, wordIndex, listRevision });
	};
	ask('first', 1, 0);
	f.act('selectWord', id, { index: 1, listRevision });
	f.act('draft', id, { text: 'new', draftRevision: 2 });
	gate.resolve(); await tick();
	assert.equal(f.tab(id).messages[0].headword, 'leaf');
	assert.equal(f.tab(id).retry, true);
	f.act('retry', id); await tick();
	assert.deepEqual(requests[0], requests[1]);
	assert.match(requests[0][0], /TREE_CARD/); assert.doesNotMatch(requests[0][0], /OTHER_CARD|sourceIds|listRevision/);
	assert.equal(f.tab(id).draft, 'new');
	ask('next', 3, 1); await tick();
	assert.match(requests[2][0], /TREE_CARD/); assert.match(requests[2][2], /OTHER_CARD/);
	assert.deepEqual(f.tab(id).messages.filter(m => m.role === 'user').map(m => m.headword), ['leaf', 'leave']);
	f.runtime.dispose();
});

test('fallback requires a click; a closed lookup cannot replace its sibling', async () => {
	const pending = Promise.withResolvers<void>();
	const signals: AbortSignal[] = [];
	const f = fixture({ lookup: async (_, signal) => {
		signals.push(signal);
		if (signals.length === 1) { await pending.promise; return { kind: 'hit', candidates }; }
		return { kind: 'miss' };
	} });
	const id = f.runtime.open(leaves, 1), next = f.runtime.open(leaves, 2);
	f.act('closeTab', id); await tick();
	assert.deepEqual(signals.map(s => s.aborted), [true, false]);
	const revision = f.view().revision; pending.resolve(); await tick();
	assert.equal(f.view().revision, revision);
	assert.match(f.tab(next).notice!, /No reliable/);
	assert.deepEqual([f.calls, f.translations], [[], []]);
	f.act('translatePlain', next); f.act('translatePlain', next); await tick();
	assert.deepEqual(f.translations, [leaves.raw]);
	f.runtime.dispose();
});

test('stopping a dictionary read cancels only that generation and retry replaces it', async () => {
	const held = Promise.withResolvers<void>();
	let firstSignal: AbortSignal | undefined;
	const f = fixture({ lookup: async (_, signal) => {
		if (!firstSignal) { firstSignal = signal; await held.promise; return { kind: 'miss' }; }
		return { kind: 'hit', candidates };
	} });
	const id = f.runtime.open(leaves, 1);
	assert.equal(f.tab(id).busy, true);
	f.act('stop', id, { generation: f.tab(id).generation });
	assert.ok(firstSignal?.aborted && f.tab(id).retry && !f.tab(id).plain);
	f.act('retry', id); await tick();
	held.resolve(); await tick();
	assert.equal(f.tab(id).dictionary?.word, 'leaf');
	assert.deepEqual([f.calls, f.translations], [[], []]);
	f.runtime.dispose();
});

test('dictionary lookup and switching remain local while another tab owns the model', async () => {
	const held = Promise.withResolvers<void>();
	const f = fixture({ lookup: async () => ({ kind: 'hit', candidates }), readScope: async () => {
		await held.promise; return { runtimeBusy: false, collectionPending: false };
	} });
	f.send(f.runtime.open(quote, 1), 'occupy');
	const id = f.runtime.open(leaves, 2); await tick();
	const { listRevision } = f.tab(id).wordChoice!;
	f.act('selectWord', id, { index: 1, listRevision });
	assert.equal(f.tab(id).dictionary?.word, 'leave');
	f.act('draft', id, { text: 'not queued', draftRevision: 1 });
	f.act('send', id, { text: 'not queued', draftRevision: 1, wordIndex: 1, listRevision });
	held.resolve(); await tick();
	assert.equal(f.calls.length, 1); assert.equal(f.tab(id).draft, 'not queued');
	assert.deepEqual(f.translations, []);
	f.runtime.dispose();
});

test('a streaming question keeps its redacted headword after a switch, stop and retry', async () => {
	const held = Promise.withResolvers<void>();
	const inputs: string[] = [];
	const cards = structuredClone(candidates);
	cards[0].card.senses[0].text += ' password="never-send"';
	const f = fixture({ lookup: async () => ({ kind: 'hit', candidates: cards }), model: () => async function* (messages) {
		inputs.push(messages[0].text);
		yield 'partial';
		if (inputs.length === 1) { await held.promise; yield 'late'; }
	} });
	const id = f.runtime.open(leaves, 1); await tick();
	const { listRevision } = f.tab(id).wordChoice!;
	f.act('draft', id, { text: 'why?', draftRevision: 1 });
	f.act('send', id, { text: 'why?', draftRevision: 1, wordIndex: 0, listRevision });
	await tick();
	f.act('selectWord', id, { index: 1, listRevision });
	assert.equal(f.tab(id).busy, true);
	assert.deepEqual(f.tab(id).messages.map(m => m.headword), ['leaf', 'leaf']);
	f.act('stop', id, { generation: f.tab(id).generation });
	f.act('retry', id); await tick();
	held.resolve(); await tick();
	assert.equal(inputs.length, 2); assert.equal(inputs[0], inputs[1]);
	assert.match(inputs[0], /TREE_CARD/); assert.doesNotMatch(inputs[0], /OTHER_CARD|never-send|sourceIds/);
	assert.equal(f.tab(id).dictionary?.word, 'leave');
	assert.equal(f.tab(id).messages.at(-1)?.text, 'partial');
	f.runtime.dispose();
});

test('failed regular translation is only retried explicitly and preserves the draft', async () => {
	let unavailable = true;
	const f = fixture({ connection: () => {
		if (unavailable) { throw new Error('settings-not-ready'); }
		return { provider: 'microsoft', baseURL: '', model: '', parameters: {} };
	} });
	const id = f.runtime.open(leaves, 1); await tick();
	f.send(id, 'draft');
	assert.deepEqual(f.calls, []);
	f.act('translatePlain', id); await tick();
	assert.ok(f.tab(id).retry && f.tab(id).settings);
	unavailable = false;
	f.act('translatePlain', id); await tick();
	assert.deepEqual(f.translations, []);
	f.act('retry', id); await tick();
	assert.deepEqual(f.translations, [leaves.raw]);
	assert.equal(f.tab(id).draft, 'draft');
	f.runtime.dispose();
});

test('rejected draft cannot replace a visible retry or its partial answer', async () => {
	const inputs: string[] = [];
	let available = true;
	const f = fixture({ lookup: async () => ({ kind: 'hit', candidates }), model: () => {
		if (!available) { throw new Error('unavailable'); }
		return async function* (messages) {
			inputs.push(messages[0].text);
			if (inputs.length > 1) { throw new Error('auxiliary-context-capacity'); }
			yield 'partial A'; throw new Error('failed');
		};
	} });
	const id = f.runtime.open(leaves, 1); await tick();
	const { listRevision } = f.tab(id).wordChoice!;
	const ask = (text: string, draftRevision: number, wordIndex: number) => {
		f.act('draft', id, { text, draftRevision });
		f.act('send', id, { text, draftRevision, wordIndex, listRevision });
	};
	ask('A', 1, 0); await tick();
	f.act('selectWord', id, { index: 1, listRevision });
	available = false; ask('deleted B', 2, 1); await tick();
	assert.deepEqual(f.tab(id).messages.map(m => m.text), ['A', 'partial A']);
	available = true; ask('over budget', 4, 1); await tick();
	assert.equal(f.tab(id).draft, 'over budget');
	assert.deepEqual(f.tab(id).messages.map(m => m.text), ['A', 'partial A']);
	assert.ok(f.tab(id).retry);
	f.act('draft', id, { text: 'C', draftRevision: 5 });
	f.act('retry', id); await tick();
	assert.equal(inputs.length, 3); assert.equal(inputs[2], inputs[0]);
	assert.equal(f.tab(id).draft, 'C');
	assert.deepEqual(f.tab(id).messages.map(m => m.text), ['A', 'partial A']);
	assert.ok(f.tab(id).retry);
	f.runtime.dispose();
});

for (const provider of ['microsoft', 'deepseek'] as const) {
	test(`explicit ${provider} fallback ignores cancelled and closed generations`, async () => {
		const pending = Promise.withResolvers<string>();
		const calls: { text: string; signal: AbortSignal }[] = [];
		const f = fixture({
			connection: () => ({ provider, baseURL: '', model: '', parameters: {} }),
			translate: async (text, _, signal) => {
				calls.push({ text, signal });
				if (calls.length === 1) { return pending.promise; }
				if (calls.length === 2) { throw new Error('service-failed'); }
				return 'latest';
			}
		});
		const id = f.runtime.open(leaves, 1); await tick();
		f.act('draft', id, { text: 'keep', draftRevision: 1 });
		f.act('translatePlain', id); await tick();
		f.act('stop', id, { generation: f.tab(id).generation });
		assert.ok(calls[0].signal.aborted && f.tab(id).retry);
		const tryFollowUp = () => f.act('send', id, { text: 'keep', draftRevision: 1 });
		tryFollowUp(); await tick();
		assert.ok(f.tab(id).retry && !f.calls.length);
		f.act('retry', id); await tick();
		tryFollowUp(); await tick();
		assert.ok(f.tab(id).retry && !f.calls.length);
		f.act('retry', id); await tick();
		assert.equal(f.tab(id).messages[0].text, 'latest');
		assert.equal(f.tab(id).draft, 'keep');
		assert.deepEqual(calls.map(c => c.text), [leaves.raw, leaves.raw, leaves.raw]);
		tryFollowUp(); await tick();
		assert.equal(f.calls.length, 1);
		assert.match(f.calls[0], /latest/);
		f.act('closeTab', id); const revision = f.view().revision;
		pending.resolve('stale'); await tick();
		assert.equal(f.view().revision, revision);
	});
}
