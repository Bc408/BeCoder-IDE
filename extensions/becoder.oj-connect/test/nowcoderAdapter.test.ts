/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { test } from 'node:test';
import { NowcoderAdapter, type NowcoderHost } from '../src/adapters/nowcoder/adapter';
import { nowcoderProblem } from '../src/adapters/nowcoder/task';
import type { RecordRef, RecordSnapshot } from '../src/domain';

test('cancelling a pending Nowcoder record read cancels that exact native record and rejects late data', async () => {
	const record: RecordRef = { problem: nowcoderProblem('18204')!, id: '22', url: 'https://ac.nowcoder.com/acm/contest/view-submission?submissionId=22' };
	const cancelled: RecordRef[] = [];
	let finish!: (value: RecordSnapshot) => void;
	const host = { readRecord: () => new Promise<RecordSnapshot>(resolve => { finish = resolve; }), cancelRecord: async (ref: RecordRef) => { cancelled.push(ref); } } as unknown as NowcoderHost;
	const controller = new AbortController();
	const reading = new NowcoderAdapter(host).readRecord(record, controller.signal);
	controller.abort();
	finish({ ref: record, phase: 'finished', rawStatus: 'AC', sourceVerification: 'not-checked' });
	await assert.rejects(reading, error => error === controller.signal.reason);
	assert.deepStrictEqual(cancelled, [record]);
});

test('completed and already aborted Nowcoder record reads do not cancel native tracking', async () => {
	const record: RecordRef = { problem: nowcoderProblem('18204')!, id: '22', url: 'https://ac.nowcoder.com/acm/contest/view-submission?submissionId=22' };
	const snapshot: RecordSnapshot = { ref: record, phase: 'finished', rawStatus: 'AC', sourceVerification: 'not-checked' };
	let reads = 0, cancels = 0;
	const host = { readRecord: async () => { reads++; return snapshot; }, cancelRecord: async () => { cancels++; } } as unknown as NowcoderHost;
	const adapter = new NowcoderAdapter(host), controller = new AbortController();
	assert.strictEqual((await adapter.readRecord(record, controller.signal)).rawStatus, 'AC');
	controller.abort();
	await assert.rejects(adapter.readRecord(record, controller.signal), error => error === controller.signal.reason);
	assert.strictEqual(reads, 1);
	assert.strictEqual(cancels, 0);
});

test('Nowcoder session sends its exact snapshot through an opaque lease and releases once', async () => {
	const problem = nowcoderProblem('18204')!;
	let sends = 0, releases = 0;
	const host: NowcoderHost = {
		prepare: async () => ({ handle: 'opaque', languages: [{ id: '2', label: 'C++20 O2', family: 'cpp' }], hasDraft: false }),
		send: async (handle, payload) => { assert.strictEqual(handle, 'opaque'); assert.strictEqual(payload.source, 'chosen source\n'); sends++; return { kind: 'record', record: { problem, id: '22', url: 'https://ac.nowcoder.com/acm/contest/view-submission?submissionId=22' } }; },
		cancel: async () => undefined, release: async () => { releases++; },
		readProblem: async () => { throw new Error('unused'); }, readRecord: async () => { throw new Error('unused'); },
		loginSummary: async () => ({ site: 'nowcoder', state: 'unknown' }), reconcile: async () => { throw new Error('unused'); }
	};
	const adapter = new NowcoderAdapter(host), signal = new AbortController().signal;
	const session = await adapter.prepare(problem, 'file:///18204.cpp', () => undefined, signal);
	const input = { snapshot: { uri: 'file:///18204.cpp', fileName: '18204.cpp', family: 'cpp' as const, version: 1, source: 'chosen source\n' }, languageId: '2', replaceDraft: false };
	assert.strictEqual((await session.send(input, () => undefined, signal)).kind, 'record');
	await assert.rejects(session.send(input, () => undefined, signal), /consumed/);
	await session.dispose(); await session.dispose(); assert.strictEqual(sends, 1); assert.strictEqual(releases, 1);
});

function lifecycleFixture() {
	const problem = nowcoderProblem('18204')!;
	const outcome = { kind: 'record' as const, record: { problem, id: '22', url: 'https://ac.nowcoder.com/acm/contest/view-submission?submissionId=22' } };
	const prepared = { handle: 'opaque', url: problem.url, languages: [{ id: '2', label: 'C++17', family: 'cpp' as const }], hasDraft: false };
	const calls = { acquires: 0, sends: 0, cancels: 0, releases: 0 };
	const host: NowcoderHost = {
		prepare: async () => { calls.acquires++; return prepared; },
		send: async () => { calls.sends++; return outcome; },
		cancel: async () => { calls.cancels++; }, release: async () => { calls.releases++; },
		readProblem: async () => { throw new Error('unused'); }, readRecord: async () => { throw new Error('unused'); },
		loginSummary: async () => ({ site: problem.site, state: 'unknown' }), reconcile: async () => outcome
	};
	const input = { snapshot: { uri: 'file:///solution.cpp', fileName: 'solution.cpp', version: 1, family: 'cpp' as const, source: 'int main() {}' }, languageId: '2', replaceDraft: false };
	return { host, prepared, calls, outcome, problem, input, adapter: new NowcoderAdapter(host) };
}

for (const operation of ['cancel', 'dispose'] as const) {
	test('repeated cancellation and disposal share the pending promise: ' + operation, async () => {
		const f = lifecycleFixture(), gate = Promise.withResolvers<void>();
		const session = await f.adapter.prepare(f.problem, f.input.snapshot.uri, () => undefined, new AbortController().signal);
		const method = operation === 'cancel' ? 'cancel' : 'release';
		let calls = 0, settled = false;
		f.host[method] = () => { calls++; return gate.promise; };
		const first = session[operation](), second = session[operation]();
		void first.then(() => { settled = true; }, () => { settled = true; });
		try {
			assert.strictEqual(first, second);
			await Promise.resolve();
			assert.strictEqual(settled, false);
			assert.strictEqual(calls, 1);
		} finally { gate.resolve(); await Promise.allSettled([first, second]); await session.dispose(); }
	});
	for (const synchronous of [false, true]) {
		test('failed cleanup remains one waitable result: ' + operation + ', synchronous=' + synchronous, async () => {
			const f = lifecycleFixture(), failure = new Error('cleanup failed');
			const session = await f.adapter.prepare(f.problem, f.input.snapshot.uri, () => undefined, new AbortController().signal);
			const method = operation === 'cancel' ? 'cancel' : 'release';
			let calls = 0, first: Promise<void> | undefined;
			f.host[method] = () => { calls++; if (synchronous) { throw failure; } return Promise.reject(failure); };
			try {
				assert.doesNotThrow(() => { first = session[operation](); });
				const rejection = assert.rejects(first!, error => error === failure);
				const second = session[operation](); void second.catch(() => undefined);
				assert.strictEqual(second, first);
				await rejection;
				const third = session[operation](); void third.catch(() => undefined);
				assert.strictEqual(third, first);
				assert.strictEqual(calls, 1);
			} finally { await first?.catch(() => undefined); await session.dispose().catch(() => undefined); }
		});
	}
}

for (const action of ['abort', 'cancel', 'dispose'] as const) {
	test('initial progress cancellation prevents native dispatch: ' + action, async () => {
		const f = lifecycleFixture(), controller = new AbortController();
		const session = await f.adapter.prepare(f.problem, f.input.snapshot.uri, () => undefined, controller.signal);
		let cleanup: Promise<void> | undefined;
		try {
			await assert.rejects(session.send(f.input, () => {
				if (action === 'abort') { controller.abort(); } else { cleanup = session[action](); void cleanup.catch(() => undefined); }
			}, controller.signal));
			assert.strictEqual(f.calls.sends, 0);
		} finally { await cleanup; await session.dispose(); }
		assert.strictEqual(f.calls.releases, 1);
	});
}

test('progress errors cannot lose an official receipt', async () => {
	const f = lifecycleFixture(), signal = new AbortController().signal;
	const session = await f.adapter.prepare(f.problem, f.input.snapshot.uri, () => undefined, signal);
	try {
		assert.deepStrictEqual(await session.send(f.input, () => { throw new Error('display failed'); }, signal), f.outcome);
		assert.strictEqual(f.calls.sends, 1);
	} finally { await session.dispose(); }
});

test('reentrant progress cannot duplicate delivery', async () => {
	const f = lifecycleFixture(), signal = new AbortController().signal;
	const session = await f.adapter.prepare(f.problem, f.input.snapshot.uri, () => undefined, signal);
	let reentrant: Promise<unknown> | undefined;
	try {
		assert.deepStrictEqual(await session.send(f.input, () => {
			reentrant = session.send(f.input, () => undefined, signal);
			void reentrant.catch(() => undefined);
		}, signal), f.outcome);
		await assert.rejects(reentrant!);
		assert.strictEqual(f.calls.sends, 1);
	} finally { await session.dispose(); }
});

test('late preparation retains its release boundary and pre-aborted preparation acquires nothing', async () => {
	const f = lifecycleFixture(), controller = new AbortController();
	controller.abort();
	await assert.rejects(f.adapter.prepare(f.problem, f.input.snapshot.uri, () => undefined, controller.signal), error => error === controller.signal.reason);
	assert.strictEqual(f.calls.acquires, 0);
	const gate = Promise.withResolvers<typeof f.prepared>(), next = new AbortController();
	f.host.prepare = () => gate.promise;
	const preparing = f.adapter.prepare(f.problem, f.input.snapshot.uri, () => undefined, next.signal);
	const rejected = assert.rejects(preparing, error => error === next.signal.reason);
	try { next.abort(); } finally { gate.resolve(f.prepared); await rejected; }
	assert.strictEqual(f.calls.releases, 1);
	assert.strictEqual(f.calls.sends, 0);
});
