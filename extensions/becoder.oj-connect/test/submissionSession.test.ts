/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { getEventListeners } from 'events';
import { test } from 'node:test';
import { createSubmissionSession } from '../src/adapters/submissionSession';
import type { SubmissionSession } from '../src/adapters/adapter';

const input = { snapshot: { uri: 'file:///solution.cpp', fileName: 'solution.cpp', version: 1, family: 'cpp' as const, source: 'int main() {}' }, languageId: 'cpp', replaceDraft: false };
function fixture() {
	let sends = 0;
	const session = createSubmissionSession({
		languages: [], hasDraft: false, sendingProgress: () => ({ phase: 'sending', message: 'Sending.' }),
		send: async () => { sends++; return { kind: 'not-sent', reason: 'test' }; }, cancel: async () => undefined, release: async () => undefined
	});
	return { session, sends: () => sends };
}

for (const action of ['cancel', 'dispose'] as const) {
	test(action + ' immediately prevents subsequent send', async () => {
		const f = fixture();
		const cleanup = f.session[action]();
		await assert.rejects(f.session.send(input, () => undefined, new AbortController().signal), /consumed/);
		assert.strictEqual(f.sends(), 0);
		await cleanup;
	});
	test(action + ' caches its promise before a synchronous throw or reentrant call', async () => {
		let nested: Promise<void> | undefined, calls = 0;
		const failure = new Error('cleanup failed');
		const operation = () => { calls++; nested = session[action](); throw failure; };
		const session: SubmissionSession = createSubmissionSession({
			languages: [], hasDraft: false, sendingProgress: () => ({ phase: 'sending', message: '' }),
			send: async () => ({ kind: 'not-sent', reason: 'test' }), cancel: action === 'cancel' ? operation : async () => undefined, release: action === 'dispose' ? operation : async () => undefined
		});
		const first = session[action]();
		await assert.rejects(first, error => error === failure);
		assert.strictEqual(first, nested);
		assert.strictEqual(first, session[action]());
		assert.strictEqual(calls, 1);
	});
}

test('send settlement removes its abort listener and suppresses late progress', async () => {
	const controller = new AbortController(), values: unknown[] = [];
	let report!: Parameters<SubmissionSession['send']>[1], cancels = 0;
	const session = createSubmissionSession({
		languages: [], hasDraft: false, sendingProgress: () => ({ phase: 'sending', message: 'initial' }),
		send: async (_input, progress) => { report = progress; return { kind: 'not-sent', reason: 'test' }; },
		cancel: async () => { cancels++; }, release: async () => undefined
	});
	await session.send(input, value => { values.push(value); }, controller.signal);
	assert.strictEqual(getEventListeners(controller.signal, 'abort').length, 0);
	report({ phase: 'confirming', message: 'late' }); controller.abort();
	assert.strictEqual(values.length, 1);
	assert.strictEqual(cancels, 0);
});

test('dispose removes the send listener before a pending release finishes', async () => {
	const controller = new AbortController(), sending = Promise.withResolvers<{ kind: 'not-sent'; reason: string }>(), releasing = Promise.withResolvers<void>();
	const session = createSubmissionSession({
		languages: [], hasDraft: false, sendingProgress: () => ({ phase: 'sending', message: '' }),
		send: () => sending.promise, cancel: async () => undefined, release: () => releasing.promise
	});
	const pending = session.send(input, () => undefined, controller.signal);
	assert.strictEqual(getEventListeners(controller.signal, 'abort').length, 1);
	const cleanup = session.dispose();
	try { assert.strictEqual(getEventListeners(controller.signal, 'abort').length, 0); }
	finally { sending.resolve({ kind: 'not-sent', reason: 'test' }); releasing.resolve(); await pending; await cleanup; }
});
