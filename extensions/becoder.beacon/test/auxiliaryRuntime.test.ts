/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { randomUUID } from 'node:crypto';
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
		prepareTranslation: async () => {},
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

test('unavailable dictionary never auto-translates, explicit fallback keeps identity and Microsoft does not use the model gate', async () => {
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

test('web quote uses immutable preview offsets and sends only the selected semantic text', async () => {
	const f = fixture();
	const selection = 'Proof\n\n\\(a_i\\)';
	const blocks = [{ kind: 'heading' as const, start: 0, end: 5 }];
	const id = f.runtime.open({ kind: 'quote', selection, blocks }, 1);
	blocks[0].end = 3;
	assert.equal(f.tab(id).blocks?.[0].end, 5);
	assert.equal(f.calls.length, 0);
	f.send(id, 'why'); await tick();
	const [message] = JSON.parse(f.calls[0]);
	assert.deepEqual(JSON.parse(message.text.split('\n')[1]), { selection });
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

test('regenerate replaces the selected branch once, retaining its prefix, source and unsent draft', async () => {
	const f = fixture();
	const id = f.runtime.open(quote, 1);
	for (const [i, text] of ['first', 'second', 'discarded'].entries()) { f.send(id, text, i + 1); await tick(); }
	f.act('draft', id, { text: 'second', draftRevision: 4 });
	const { generation, messages } = f.tab(id);
	const action = { index: 1, generation };
	const other = f.runtime.open(quote, 2);
	f.act('regenerate', id, action);
	f.act('select', id);
	for (const index of [-1, 0.5, 3, '1']) { f.act('regenerate', id, { index, generation }); }
	f.act('regenerate', id, { ...action, generation: generation - 1 });
	assert.equal(f.tab(id).generation, generation);
	f.act('regenerate', id, action);
	f.act('regenerate', id, action);
	f.send(other, 'busy'); await tick();
	f.act('regenerate', id, action); await tick();
	assert.equal(f.calls.length, 4);
	assert.equal(f.calls[3], f.calls[1]);
	assert.equal(f.tab(id).draft, 'second');
	assert.deepEqual(f.tab(id).messages.map(m => m.text), ['first', 'answer', 'second', 'answer']);
	assert.equal(f.tab(id).messages[1].createdAt, messages[1].createdAt);
	assert.ok(Number.isFinite(f.tab(id).messages[3].createdAt));
	assert.equal(f.tab(other).draft, 'busy');
	f.runtime.dispose();
});

test('stopping regeneration before its first visible output preserves the branch and ignores late chunks', async () => {
	const held = Promise.withResolvers<void>();
	let calls = 0;
	const f = fixture({ model: () => async function* () {
		if (++calls <= 2) { yield 'original'; return; }
		yield '  ';
		await held.promise;
		yield 'late';
	} });
	const id = f.runtime.open(quote, 1);
	f.send(id, 'first'); await tick(); f.send(id, 'second', 2); await tick();
	const original = f.tab(id).messages;
	f.act('regenerate', id, { index: 0, generation: f.tab(id).generation }); await tick();
	assert.equal(f.tab(id).busy, true);
	assert.deepEqual(f.tab(id).messages, original);
	f.act('draft', id, { text: 'next', draftRevision: 3 });
	f.act('stop', id, { generation: f.tab(id).generation });
	held.resolve(); await tick();
	assert.equal(f.tab(id).busy, false);
	assert.equal(f.tab(id).retry, false);
	assert.deepEqual(f.tab(id).messages, original);
	assert.equal(f.tab(id).draft, 'next');
	f.runtime.dispose();
});

test('regeneration keeps an interrupted follow-up until a nonblank replacement arrives', async () => {
	let calls = 0;
	const held = Promise.withResolvers<void>();
	const f = fixture({ model: () => async function* () {
		switch (++calls) {
			case 1: yield 'original'; return;
			case 2: yield 'partial'; throw new Error('offline');
			case 3: yield '  '; return;
			default: yield '  '; yield 'new'; await held.promise; yield ' answer';
		}
	} });
	const id = f.runtime.open(quote, 1);
	f.send(id, 'first'); await tick(); f.send(id, 'interrupted', 2); await tick();
	const original = f.tab(id).messages;
	const regenerate = () => f.act('regenerate', id, { index: 0, generation: f.tab(id).generation });
	regenerate(); await tick();
	assert.deepEqual(f.tab(id).messages, original);
	assert.equal(f.tab(id).retry, true);
	regenerate(); await tick();
	assert.deepEqual(f.tab(id).messages.map(m => m.text), ['first', '  new']);
	assert.equal(f.tab(id).retry, false);
	held.resolve(); await tick();
	assert.deepEqual(f.tab(id).messages.map(m => m.text), ['first', '  new answer']);
	f.runtime.dispose();
});

test('regeneration preserves existing messages on a blocked gate and pre-output failure', async () => {
	let blocked = false, calls = 0;
	const f = fixture({ readScope: async () => ({ runtimeBusy: blocked, collectionPending: false }),
		model: () => async function* () { if (++calls > 1) { throw new Error('offline'); } yield 'analysis'; } });
	const id = f.runtime.open(diagnostic, 1); await tick();
	const original = f.tab(id).messages;
	assert.ok(original[0].createdAt);
	for (blocked of [true, false]) {
		f.act('regenerate', id, { index: 0, generation: f.tab(id).generation }); await tick();
		assert.deepEqual(f.tab(id).messages, original);
		assert.ok(f.tab(id).notice);
		assert.equal(f.tab(id).retry, false);
	}
	assert.equal(calls, 2);
	f.runtime.dispose();
});

test('regenerate keeps the original word snapshot and only regenerates follow-ups on translations', async () => {
	const f = fixture({ lookup: async () => ({ kind: 'hit', candidates }) });
	const id = f.runtime.open(leaves, 1); await tick();
	const { listRevision } = f.tab(id).wordChoice!;
	f.act('draft', id, { text: 'meaning', draftRevision: 1 });
	f.act('send', id, { text: 'meaning', draftRevision: 1, wordIndex: 0, listRevision }); await tick();
	f.act('selectWord', id, { index: 1, listRevision });
	f.act('regenerate', id, { index: 0, generation: f.tab(id).generation }); await tick();
	assert.equal(f.calls[1], f.calls[0]);
	assert.equal(f.tab(id).messages[1].headword, 'leaf');
	const next = f.runtime.open({ kind: 'translation', raw: 'original' }, 2); await tick();
	f.send(next, 'question'); await tick();
	for (const index of [0, 1]) { f.act('regenerate', next, { index, generation: f.tab(next).generation }); await tick(); }
	assert.equal(f.calls.length, 4);
	assert.equal(f.calls[3], f.calls[2]);
	assert.deepEqual(f.translations, ['original']);
	assert.equal(f.tab(next).messages[0].createdAt, undefined);
	f.runtime.dispose();
});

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

test('a miss translates once in place; a closed lookup cannot replace its sibling', async () => {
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
	assert.equal(f.tab(next).notice, undefined);
	assert.equal(f.tab(next).kind, 'translation');
	assert.deepEqual(f.tab(next).messages, [{ role: 'assistant', turnIndex: 0, text: '译文', headword: undefined }]);
	assert.deepEqual([f.calls, f.translations], [[], [leaves.raw]]);
	f.act('translatePlain', next); f.act('translatePlain', next); await tick();
	assert.deepEqual(f.translations, [leaves.raw]);
	f.runtime.dispose();
});

test('a cold miss waits for settings, not for a second click; closing or stopping cancels the handoff', async () => {
	const ready = Promise.withResolvers<void>();
	const word = { kind: 'word', word: 'description', raw: 'Description' } as const;
	const f = fixture({ lookup: async () => ({ kind: 'miss' }), prepareTranslation: () => ready.promise });
	const id = f.runtime.open(word, 1), closed = f.runtime.open(word, 2), stopped = f.runtime.open(word, 3);
	await tick();
	assert.deepEqual(f.translations, []);
	f.act('closeTab', closed);
	f.act('stop', stopped, { generation: f.tab(stopped).generation });
	ready.resolve(); await tick();
	assert.deepEqual(f.translations, [word.raw]);
	assert.equal(f.tab(id).source, word.raw);
	assert.equal(f.tab(id).kind, 'translation');
	assert.equal(f.view().activeId, stopped);
	assert.ok(f.tab(stopped).retry && f.tab(id).unread);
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
	test(`automatic ${provider} fallback ignores cancelled and closed generations`, async () => {
		const pending = Promise.withResolvers<string>();
		const calls: { text: string; signal: AbortSignal }[] = [];
		const f = fixture({
			lookup: async () => ({ kind: 'miss' }),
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

function capture(f: ReturnType<typeof fixture>, part: 'source' | 'card' | number, text: string, revision = f.view().revision) {
	const id = randomUUID();
	f.act('captureSelection', f.view().activeId, { revision, captureId: id, part, text });
	assert.equal(f.runtime.captureSelection('wrong'), undefined);
	const result = f.runtime.captureSelection(id);
	assert.equal(f.runtime.captureSelection(id), undefined);
	return result;
}

test('main draft only takes a quote fragment, without inheriting its question, answer or prior context', async () => {
	const f = fixture();
	const parent = f.runtime.open(quote, 1);
	f.send(parent, 'private question'); await tick();
	const id = randomUUID();
	f.act('captureSelection', parent, { revision: f.view().revision, captureId: id, part: 0, text: 'ans' });
	const selection = f.runtime.captureQuoteText(id)!;
	assert.equal(selection.contents, 'ans');
	assert.equal(selection.isCurrent(), true);
	assert.deepEqual(Object.keys(selection).sort(), ['contents', 'isCurrent']);
	assert.equal(f.runtime.captureSelection(id), undefined);
	const other = f.runtime.open({ kind: 'translation', raw: 'original' }, 2); await tick();
	assert.equal(selection.isCurrent(), false);
	const second = randomUUID();
	f.act('captureSelection', other, { revision: f.view().revision, captureId: second, part: 'source', text: 'original' });
	assert.equal(f.runtime.captureQuoteText(second), undefined);
	assert.equal(f.runtime.captureSelection(second)?.contents, 'original');
	f.runtime.dispose();
});

test('internal quote is one-shot, opens a fresh tab and sends only the selected completed turn', async () => {
	const f = fixture();
	const parent = f.runtime.open(quote, 1);
	f.send(parent, 'first question'); await tick();
	f.send(parent, 'second question', 2); await tick();
	f.act('draft', parent, { text: 'unsent', draftRevision: 3 });
	assert.deepEqual(f.tab(parent).messages.map(m => m.turnIndex), [undefined, 0, undefined, 1]);
	const selected = capture(f, 1, 'ans')!;
	assert.deepEqual(selected.material, { kind: 'quote', selection: 'ans', question: 'second question', answer: 'answer' });
	assert.equal(selected.isCurrent(), true);
	const child = f.runtime.open(selected.material, 2);
	assert.equal(selected.isCurrent(), false);
	assert.equal(f.view().activeId, child);
	assert.equal(f.tab(parent).draft, 'unsent');
	assert.deepEqual(f.tab(child).messages, []);
	assert.equal(f.calls.length, 2);
	assert.deepEqual(capture(f, 'source', 'an')!.material, { kind: 'quote', selection: 'an' });
	f.send(child, 'explain'); await tick();
	assert.match(f.calls[2], /second question/);
	assert.doesNotMatch(f.calls[2], /original|first question|unsent/);
	f.runtime.dispose();
});

test('translation and diagnostic references isolate displayed content from source code and other turns', async () => {
	const f = fixture();
	const translation = f.runtime.open({ kind: 'translation', raw: 'original text' }, 1); await tick();
	for (const part of ['source', 0] as const) {
		const selected = capture(f, part, 'text')!;
		assert.equal(selected.contents, 'text');
		assert.deepEqual(selected.material, { kind: 'quote', selection: 'text', context: JSON.stringify({ original: 'original text', translation: '译文' }) });
	}
	const selection = capture(f, 0, '译')!;
	const id = f.runtime.open(diagnostic, 2); await tick();
	assert.equal(selection.isCurrent(), false);
	const analysis = capture(f, 0, 'ans')!;
	assert.deepEqual(analysis.material, { kind: 'quote', selection: 'ans', context: 'answer' });
	const next = f.runtime.open(analysis.material, 3);
	assert.equal(f.tab(next).source, 'ans');
	f.send(next, 'detail'); await tick();
	assert.match(f.calls[1], /answer/);
	assert.doesNotMatch(f.calls[1], /first|hidden|private-path|semicolon/);
	f.act('select', id);
	const current = capture(f, 0, 'ans')!;
	f.act('closeTab', id);
	assert.equal(current.isCurrent(), false);
	f.act('select', translation);
	assert.equal(selection.isCurrent(), false);
	f.runtime.dispose();
});

test('a capture cannot outlive a headword switch, a newer menu, a tab round trip or disposal', async () => {
	const f = fixture({ lookup: async () => ({ kind: 'hit', candidates }) });
	const other = f.runtime.open(quote, 1);
	const id = f.runtime.open(leaves, 2); await tick();
	const { listRevision } = f.tab(id).wordChoice!;
	const before = f.view().revision;
	const card = capture(f, 'card', 'TREE')!;
	assert.match(JSON.stringify(card.material), /TREE_CARD/);
	assert.doesNotMatch(JSON.stringify(card.material), /OTHER_CARD|sources|sourceIds|BeCoder/);
	f.act('selectWord', id, { index: 1, listRevision });
	f.act('selectWord', id, { index: 0, listRevision });
	assert.equal(card.isCurrent(), false);
	assert.equal(capture(f, 'card', 'old', before), undefined);
	const newer = capture(f, 'card', 'tree')!;
	f.act('clearSelection', id);
	assert.equal(newer.isCurrent(), false);
	const latest = capture(f, 'card', 'tree')!;
	f.act('select', other); f.act('select', id);
	assert.equal(latest.isCurrent(), false);
	const last = capture(f, 'card', 'tree')!;
	f.runtime.dispose();
	assert.equal(last.isCurrent(), false);
});

test('cannot reference partial answers or use stale captures after a change of generation', async () => {
	const f = fixture({ model: () => async function* () { yield 'partial'; throw new Error('failed'); } });
	const id = f.runtime.open({ kind: 'quote', selection: 'only' }, 1);
	const initial = capture(f, 'source', 'on')!;
	f.send(id, 'question'); await tick();
	assert.equal(initial.isCurrent(), false);
	assert.equal(f.tab(id).messages.at(-1)?.turnIndex, undefined);
	assert.equal(capture(f, 0, 'partial'), undefined);
	assert.equal(capture(f, 'card', 'unknown'), undefined);
	assert.equal(capture(f, 'source', '  '), undefined);
	f.runtime.dispose();
});

const contestCards = candidates.map(({ card, ...rest }) => ({ ...rest, card: { ...card,
	contest: [{ id: 'c', text: 'LOCAL_' + card.word, sourceIds: ['C'] }], sources: [...card.sources, { id: 'C', title: 'Contest' }]
} }));
const remote = (word: string) => ({ kind: 'hit' as const, entry: {
	word, senses: [{ pos: 'n.', text: 'REMOTE_ONLY_' + word }], examples: [], forms: [], phrases: []
} });

test('preview: selecting an English word looks up general meanings immediately and keeps them out of follow-ups', async () => {
	const network: string[] = [];
	const f = fixture({ lookup: async () => ({ kind: 'hit', candidates: contestCards }),
		dictionary: { async lookup(word) { network.push(word); return remote(word); } } });
	const id = f.runtime.open(leaves, 1); await tick();
	assert.equal(f.tab(id).general?.status, 'hit');
	assert.equal(f.tab(id).dictionary?.contestWord, 'leaf');
	assert.deepEqual(f.tab(id).dictionary?.sources.map(item => item.id), ['C']);
	assert.doesNotMatch(JSON.stringify(f.tab(id)), /TREE_CARD|OTHER_CARD/);
	assert.deepEqual(network, ['leaves']); assert.deepEqual(f.translations, []);
	assert.equal(capture(f, 'card', 'REMOTE_ONLY_leaves'), undefined);
	assert.equal(capture(f, 'source', 'REMOTE_ONLY_leaves'), undefined);
	const local = capture(f, 'card', 'LOCAL_leaf');
	assert.ok(local); assert.doesNotMatch(JSON.stringify(local.material), /REMOTE_ONLY|TREE_CARD/);
	f.act('draft', id, { text: 'why?', draftRevision: 1 });
	f.act('send', id, { text: 'why?', draftRevision: 1, listRevision: f.tab(id).wordChoice!.listRevision, wordIndex: 0 }); await tick();
	assert.match(f.calls[0], /LOCAL_leaf/); assert.doesNotMatch(f.calls[0], /REMOTE_ONLY|TREE_CARD|OTHER_CARD/);
	assert.equal(capture(f, 0, 'REMOTE_ONLY_leaves'), undefined);
	f.runtime.dispose();
});

test('preview: online-first results are visible and local retry does not send the word again', async () => {
	const held = Promise.withResolvers<void>();
	let reads = 0, requests = 0;
	const f = fixture({ lookup: async () => {
		if (!reads++) { await held.promise; return { kind: 'unavailable' }; }
		return { kind: 'hit', candidates: contestCards };
	}, dictionary: { async lookup(word) { requests++; return remote(word); } } });
	const id = f.runtime.open(leaves, 1); await tick();
	assert.ok(f.tab(id).busy && f.tab(id).dictionary && f.tab(id).general?.entry);
	const before = capture(f, 'card', 'leaves')!;
	held.resolve(); await tick();
	assert.equal(before.isCurrent(), false);
	assert.equal(f.tab(id).general?.localError, true);
	f.act('retryDictionary', id); await tick();
	assert.equal(f.tab(id).general?.localError, false); assert.equal(requests, 1);
	assert.equal(f.tab(id).dictionary?.contestWord, 'leaf');
	assert.deepEqual(f.translations, []); f.runtime.dispose();
});

test('preview: only two definite misses translate the original once, after both lookups finish', async () => {
	for (const kind of ['miss', 'quota', 'auth', 'forbidden', 'changed', 'storage', 'timeout', 'invalid', 'unavailable', 'rate'] as const) {
		const held = Promise.withResolvers<void>();
		const f = fixture({ lookup: async () => { await held.promise; return { kind: 'miss' }; },
			dictionary: { async lookup() { return { kind }; } } });
		const id = f.runtime.open(leaves, 1); await tick();
		assert.deepEqual(f.translations, []);
		held.resolve(); await tick();
		assert.deepEqual(f.translations, kind === 'miss' ? [leaves.raw] : []);
		f.act('translatePlain', id); f.act('translatePlain', id); await tick();
		assert.deepEqual(f.translations, [leaves.raw]); assert.equal(f.tab(id).kind, 'translation');
		assert.equal(f.tab(id).general, undefined); f.runtime.dispose();
	}
});

test('preview: late replies cannot overwrite a reselected spelling, stopped lookup, retry or closed tab', async () => {
	const requests: { word: string; signal: AbortSignal; done: () => void }[] = [];
	const f = fixture({ lookup: async () => ({ kind: 'hit', candidates: contestCards }),
		dictionary: { async lookup(word, signal) {
			const held = Promise.withResolvers<void>();
			const n = requests.push({ word, signal, done: held.resolve });
			await held.promise; return remote(word + n);
		} } });
	const id = f.runtime.open(leaves, 1); await tick();
	const listRevision = f.tab(id).wordChoice!.listRevision;
	const select = (index: number) => f.act('selectWord', id, { index, listRevision });
	f.act('draft', id, { text: 'keep', draftRevision: 1 });
	select(1); select(0);
	assert.deepEqual(requests.map(r => r.word), ['leaves', 'leaf', 'leaves']);
	assert.deepEqual(requests.map(r => r.signal.aborted), [true, true, false]);
	requests[2].done(); await tick(); requests[0].done(); requests[1].done(); await tick();
	assert.equal(f.tab(id).general?.entry?.word, 'leaves3');
	select(2); assert.equal(f.tab(id).general?.entry, undefined);
	f.act('stop', id, { generation: f.tab(id).generation }); requests[3].done(); await tick();
	assert.equal(f.tab(id).general?.stopped, true); assert.equal(f.tab(id).retry, false);
	assert.equal(f.tab(id).dictionary?.word, 'leave'); assert.equal(f.tab(id).draft, 'keep');
	f.act('retryDictionary', id); f.act('closeTab', id); const revision = f.view().revision;
	requests[4].done(); await tick(); assert.ok(requests[4].signal.aborted); assert.equal(f.view().revision, revision);
	assert.deepEqual(f.translations, []);
});
