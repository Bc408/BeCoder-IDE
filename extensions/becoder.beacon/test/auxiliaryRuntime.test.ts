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
	const id = f.runtime.open({ kind: 'word', word: 'graph', raw: '“Graph”', dictionary: 'unavailable', contestFirst: true }, 1);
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
