/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { suite, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { AuxiliaryTasks, type AuxKey, type AuxMaterial } from '../src/auxiliaryTasks';

const quote = { kind: 'quote', question: 'why?', answer: 'the full answer', selection: 'answer' } as const;
const translation = { kind: 'translation', raw: 'a graph', source: 'pdf', page: 2 } as const;
const word = { kind: 'word', raw: '“Graph”', word: 'graph' } as const;

suite('Beacon temporary auxiliary tasks', () => {
	test('same material twice opens independent idle tabs and does not request anything', () => {
		const tasks = new AuxiliaryTasks('window');
		const first = tasks.openTask(quote, 1);
		const second = tasks.openTask(quote, 2);
		assert.equal(tasks.tabs.length, 2);
		assert.notEqual(first, second);
		const [a, b] = tasks.tabs;
		assert.notEqual(a.taskId, b.taskId);
		assert.deepEqual(tasks.tabs.map(tab => tab.intent), [1, 2]);
		assert.deepEqual(a.material, quote);
		assert.deepEqual([a.status, a.key, a.kind, a.generation], ['idle', undefined, undefined, 0]);
		a.draft = 'keep';
		a.draftRevision++;
		a.anchor = 42;
		a.unread = true;
		a.turns.push({ question: 'local', answer: 'only here' });
		assert.deepEqual([b.draft, b.draftRevision, b.anchor, b.unread, b.turns], ['', 0, 0, false, []]);
		assert.equal(tasks.get(first)?.draft, 'keep');
	});

	test('only the four material shapes are retained, with immutable nested snapshots', () => {
		const tasks = new AuxiliaryTasks('window');
		const range = { startLine: 0, startColumn: 1, endLine: 0, endColumn: 2 };
		const diagnostic = {
			kind: 'diagnostic' as const, documentId: 'local', version: 4, language: 'cpp', code: '  unsaved\n',
			message: 'error', range, related: [{ message: 'note', range, documentId: 'other' }]
		};
		for (const material of [quote, translation, word, diagnostic, { kind: 'quote', selection: 'text' } as const,
			{ kind: 'quote', selection: 'statement', context: 'visible problem' } as const]) {
			const id = tasks.openTask({ ...material, ...{ apiKey: 'excluded', history: ['excluded'] } }, 1);
			const stored = tasks.get(id)!.material;
			assert.deepEqual(stored, material);
			assert.ok(Object.isFrozen(stored));
		}
		const stored = tasks.tabs[3].material;
		assert.ok(stored.kind === 'diagnostic');
		range.startColumn = 99;
		diagnostic.related[0].message = 'replaced';
		assert.equal(stored.range.startColumn, 1);
		assert.equal(stored.related?.[0].message, 'note');
		assert.equal(stored.related?.[0].range.startColumn, 1);
		assert.ok(Object.isFrozen(stored.range) && Object.isFrozen(stored.related) && Object.isFrozen(stored.related?.[0]) && Object.isFrozen(stored.related?.[0].range));
	});

	test('unknown or malformed material is refused before a tab is registered', () => {
		const tasks = new AuxiliaryTasks('window');
		for (const invalid of [null, { kind: 'command' }, { ...quote, selection: '   ' }, { ...translation, page: -1 },
			{ ...quote, answer: undefined }, { ...quote, question: undefined }, { ...quote, context: ' ' },
			{ ...word, word: '' }, { ...quote, answer: { key: 'not text' } }, { kind: 'diagnostic', code: 'partial' }]) {
			assert.throws(() => tasks.openTask(invalid as AuxMaterial, 1), TypeError);
		}
		assert.deepEqual(tasks.tabs, []);
	});

	test('stop A, retry B, then late chunks, failure and finally A cannot retire B', async () => {
		const tasks = new AuxiliaryTasks('window');
		const id = tasks.openTask(quote, 1);
		const task = tasks.get(id)!;
		task.draft = 'not sent';
		const old = tasks.begin(id, 'model')!;
		assert.ok(old);
		const signal = tasks.signal(old)!;
		let acceptedOnAbort: boolean | undefined;
		signal.addEventListener('abort', () => { acceptedOnAbort = tasks.accepts(old); });
		const gate = Promise.withResolvers<void>();
		const late = gate.promise.then(() => {
			assert.equal(tasks.append(old, 'late'), false);
			tasks.finish(old, 'failed');
		}).finally(() => tasks.stop(old));
		assert.equal(tasks.append(old, 'partial'), true);
		tasks.stop({ ...old });
		assert.equal(acceptedOnAbort, false);
		assert.ok(signal.aborted);
		assert.equal(tasks.signal(old), undefined);
		assert.deepEqual([task.status, task.output, task.draft, task.key, task.kind], ['stopped', 'partial', 'not sent', undefined, undefined]);
		const next = tasks.begin(id, 'model')!;
		assert.deepEqual(next, { ...old, generation: old.generation + 1 });
		tasks.append(next, 'new');
		gate.resolve();
		await late;
		assert.equal(tasks.accepts(old), false);
		assert.equal(tasks.accepts(next), true);
		assert.equal(tasks.signal(next)?.aborted, false);
		assert.deepEqual([task.status, task.output, task.draft], ['running', 'new', 'not sent']);
	});

	test('parallel tasks require all four key fields, not just a current generation', () => {
		const tasks = new AuxiliaryTasks('window');
		const a = tasks.begin(tasks.openTask(quote, 1), 'model')!;
		const b = tasks.begin(tasks.openTask(translation, 2), 'microsoft')!;
		const c = tasks.begin(tasks.openTask(word, 3), 'dictionary')!;
		assert.ok(a && b && c);
		assert.deepEqual(tasks.tabs.map(tab => tab.kind), ['model', 'microsoft', 'dictionary']);
		assert.equal(tasks.begin(a.tabId, 'model'), undefined);
		assert.equal(tasks.begin(b.tabId, 'model'), undefined);
		assert.equal(tasks.accepts({ ...a }), true);
		const mismatches: AuxKey[] = [{ ...a, instance: 'other' }, { ...a, tabId: b.tabId }, { ...a, taskId: c.taskId }, { ...a, generation: a.generation + 1 }];
		for (const key of mismatches) {
			assert.equal(tasks.accepts(key), false);
			assert.equal(tasks.signal(key), undefined);
			assert.equal(tasks.append(key, 'wrong'), false);
			tasks.stop(key);
			tasks.finish(key);
		}
		assert.ok([a, b, c].every(key => tasks.accepts(key)));
		const signal = tasks.signal(b)!;
		let aborts = 0;
		signal.addEventListener('abort', () => { aborts++; });
		tasks.closeTab(b.tabId);
		tasks.closeTab(b.tabId);
		tasks.stop(b);
		assert.equal(aborts, 1);
		assert.equal(tasks.begin(b.tabId, 'microsoft'), undefined);
		assert.deepEqual(tasks.tabs.map(tab => tab.key), [a, c]);
		assert.ok(tasks.accepts(a) && tasks.accepts(c));
	});

	test('failure and completion retain output without aborting or leaving a stoppable request', () => {
		const tasks = new AuxiliaryTasks('window');
		const id = tasks.openTask(translation, 1);
		for (const status of ['failed', 'completed'] as const) {
			const key = tasks.begin(id, 'microsoft')!;
			assert.ok(key);
			const signal = tasks.signal(key)!;
			tasks.append(key, 'a');
			tasks.append(key, 'b');
			tasks.finish({ ...key }, status === 'failed' ? status : undefined);
			tasks.finish(key, 'failed');
			tasks.stop(key);
			assert.equal(signal.aborted, false);
			assert.equal(tasks.signal(key), undefined);
			assert.equal(tasks.append(key, 'late'), false);
			const task = tasks.get(id)!;
			assert.deepEqual([task.status, task.output, task.key, task.kind], [status, 'ab', undefined, undefined]);
		}
	});

	test('close during open, then reopen: a late callback cannot reach the new instance', async () => {
		const old = new AuxiliaryTasks('old');
		const key = old.begin(old.openTask(word, 1), 'dictionary')!;
		assert.ok(key);
		const gate = Promise.withResolvers<void>();
		const ready = gate.promise.then(() => old.append(key, 'late'));
		old.closeTab(key.tabId);
		old.dispose();
		const current = new AuxiliaryTasks('new');
		const next = current.begin(current.openTask(word, 2), 'dictionary')!;
		gate.resolve();
		assert.equal(await ready, false);
		assert.equal(old.accepts(key), false);
		assert.equal(current.accepts(key), false);
		current.finish(key);
		assert.equal(current.accepts(next), true);
		assert.equal(current.get(next.tabId)?.output, '');
	});

	test('dispose retires all tabs before synchronous cancellation and is idempotent', () => {
		const tasks = new AuxiliaryTasks('window');
		const a = tasks.begin(tasks.openTask(quote, 1), 'model')!;
		const b = tasks.begin(tasks.openTask(word, 2), 'dictionary')!;
		assert.ok(a && b);
		tasks.openTask(translation, 3);
		const visibleDuringAbort: number[] = [];
		for (const key of [a, b]) {
			tasks.signal(key)!.addEventListener('abort', () => {
				visibleDuringAbort.push(tasks.tabs.length);
				tasks.dispose();
			});
		}
		tasks.dispose();
		tasks.dispose();
		assert.deepEqual(visibleDuringAbort, [0, 0]);
		assert.deepEqual(tasks.tabs, []);
		assert.equal(tasks.get(a.tabId), undefined);
		assert.equal(tasks.signal(b), undefined);
		assert.equal(tasks.begin(a.tabId, 'model'), undefined);
		assert.throws(() => tasks.openTask(quote, 4));
	});
});
