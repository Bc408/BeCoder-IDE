/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { test } from 'node:test';
import { AtCoderAdapter, type AtCoderHost } from '../src/adapters/atcoder/adapter';
import { CommandBrowserHost } from '../src/browserHost';
import type { RecordSnapshot } from '../src/domain';

test('cancelling while login preparation is pending reaches the host without a page lease', async () => {
	let cancelled = 0, finish!: (value: { handle: string; url: string }) => void;
	const problem = { site: 'atcoder' as const, nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' };
	const host = { openTask: () => new Promise(resolve => { finish = resolve; }), cancelPreparation: async () => { cancelled++; }, release: async () => undefined } as unknown as AtCoderHost;
	const controller = new AbortController();
	const preparing = new AtCoderAdapter(host).prepare(problem, 'file:///solution.cpp', () => undefined, controller.signal);
	controller.abort(); await Promise.resolve();
	finish({ handle: 'late', url: problem.url }); await assert.rejects(preparing);
	assert.strictEqual(cancelled, 1);
});
import { atCoderProblem } from '../src/adapters/atcoder/task';
const problem = atCoderProblem('abc086_a.cpp')!;
test('AtCoder maps native languages and consumes an early confirmed receipt', async () => {
	let sent = 0, released = 0;
	const host: AtCoderHost = {
		openTask: async () => ({ handle: 'page', url: problem.url }), inspectTask: async () => ({ languages: [{ id: '6017', label: 'C++23' }, { id: '5001', label: 'C (GCC)' }], hasDraft: false }),
		sendAndConfirm: async (_page, payload) => { sent++; assert.strictEqual(payload.source, 'int main() {}\n'); return { kind: 'record', record: { problem, id: '11', url: 'https://atcoder.jp/contests/abc086/submissions/11' } }; },
		cancel: async () => undefined, release: async () => { released++; },
		readRecord: async ref => ({ ref, phase: 'queued', rawStatus: 'WJ', sourceVerification: 'matched' }),
		readProblem: async () => { throw new Error('unused'); }, loginSummary: async () => ({ site: 'atcoder', state: 'unknown' }), reconcile: async () => { throw new Error('unused'); }
	};
	const adapter = new AtCoderAdapter(host), signal = new AbortController().signal;
	const session = await adapter.prepare(problem, 'file:///solution.cpp', () => undefined, signal);
	assert.deepStrictEqual(session.languages.map(value => value.family), ['cpp', 'c']);
	const outcome = await session.send({ snapshot: { uri: 'file:///solution.cpp', fileName: 'abc086_a.cpp', version: 1, source: 'int main() {}\n', family: 'cpp' }, languageId: '6017', replaceDraft: false }, () => undefined, signal);
	assert.strictEqual(outcome.kind, 'record');
	if (outcome.kind === 'record') { assert.strictEqual((await adapter.readRecord(outcome.record, signal)).phase, 'queued'); }
	await assert.rejects(session.send({ snapshot: { uri: 'file:///solution.cpp', fileName: 'abc086_a.cpp', version: 1, source: 'int main() {}\n', family: 'cpp' }, languageId: '6017', replaceDraft: false }, () => undefined, signal), /consumed/);
	await session.dispose(); assert.strictEqual(sent, 1); assert.strictEqual(released, 1);
});

test('aborting an AtCoder record read releases the native record and waits for cleanup before retry', async () => {
	const record = { problem, id: '11', url: 'https://atcoder.jp/contests/abc086/submissions/11' };
	const snapshot: RecordSnapshot = { ref: record, phase: 'queued', rawStatus: 'WJ', sourceVerification: 'not-checked' };
	const reads: ((value: RecordSnapshot) => void)[] = [], released: unknown[][] = [];
	let finishRelease!: () => void;
	const host = new CommandBrowserHost(async (command, ...args) => {
		if (command === '_becoder.ojConnect.atcoder.readRecord') { return new Promise<RecordSnapshot>(resolve => { reads.push(resolve); }); }
		if (command === '_becoder.ojConnect.releaseRecord') { released.push(args); return new Promise<void>(resolve => { finishRelease = resolve; }); }
		throw new Error('unexpected command: ' + command);
	});
	const adapter = new AtCoderAdapter(host), controller = new AbortController();
	let settled = false;
	const reading = adapter.readRecord(record, controller.signal);
	const cancelled = assert.rejects(reading, /stopped/).then(() => { settled = true; });
	await new Promise<void>(resolve => setImmediate(resolve));
	controller.abort(new Error('stopped'));
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepStrictEqual(released, [[record]], 'abort must reach the existing native release command');
	reads[0](snapshot);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.strictEqual(settled, false, 'the cancelled read must await its cleanup');
	const retry = adapter.readRecord(record, new AbortController().signal);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.strictEqual(reads.length, 1, 'a delayed old release must finish before the new native read');
	finishRelease(); await cancelled;
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.strictEqual(reads.length, 2);
	reads[1](snapshot); assert.strictEqual((await retry).rawStatus, 'WJ');
});

test('a completed AtCoder record read removes its abort listener', async () => {
	const record = { problem, id: '11', url: 'https://atcoder.jp/contests/abc086/submissions/11' };
	const released: unknown[][] = [];
	const host = new CommandBrowserHost(async (command, ...args) => {
		if (command === '_becoder.ojConnect.atcoder.readRecord') { return { ref: record, phase: 'finished', rawStatus: 'AC', sourceVerification: 'not-checked' }; }
		if (command === '_becoder.ojConnect.releaseRecord') { released.push(args); return; }
		throw new Error('unexpected command: ' + command);
	});
	const controller = new AbortController();
	assert.strictEqual((await new AtCoderAdapter(host).readRecord(record, controller.signal)).rawStatus, 'AC');
	controller.abort(); await Promise.resolve();
	assert.deepStrictEqual(released, []);
});

test('cancellation during AtCoder inspection reaches the acquired page', async () => {
	const f = lifecycleFixture(), inspection = Promise.withResolvers<Awaited<ReturnType<AtCoderHost['inspectTask']>>>();
	const entered = Promise.withResolvers<void>(), controller = new AbortController();
	f.host.inspectTask = () => { entered.resolve(); return inspection.promise; };
	const preparing = f.adapter.prepare(f.problem, f.input.snapshot.uri, () => undefined, controller.signal);
	const rejected = assert.rejects(preparing, error => error === controller.signal.reason);
	try {
		await entered.promise;
		controller.abort(); await new Promise(resolve => setImmediate(resolve));
		assert.strictEqual(f.calls.cancels, 1);
	} finally { inspection.resolve(f.prepared); await rejected; }
	assert.strictEqual(f.calls.releases, 1);
	assert.strictEqual(f.calls.sends, 0);
});

test('preparation cleanup waits for resource cancellation and survives its rejection', async () => {
	const f = lifecycleFixture(), inspection = Promise.withResolvers<Awaited<ReturnType<AtCoderHost['inspectTask']>>>();
	const entered = Promise.withResolvers<void>(), cancellation = Promise.withResolvers<void>(), controller = new AbortController();
	void cancellation.promise.catch(() => undefined);
	f.host.inspectTask = () => { entered.resolve(); return inspection.promise; };
	f.host.cancel = () => { f.calls.cancels++; return cancellation.promise; };
	let settled = false;
	const preparing = f.adapter.prepare(f.problem, f.input.snapshot.uri, () => undefined, controller.signal);
	const rejected = assert.rejects(preparing, error => error === controller.signal.reason).then(() => { settled = true; });
	try {
		await entered.promise; controller.abort(); inspection.resolve(f.prepared);
		await new Promise(resolve => setImmediate(resolve));
		assert.strictEqual(f.calls.releases, 0);
		assert.strictEqual(settled, false);
	} finally { inspection.resolve(f.prepared); cancellation.reject(new Error('cancel failed')); await rejected; }
	assert.strictEqual(f.calls.cancels, 1);
	assert.strictEqual(f.calls.releases, 1);
});

test('inspection failure preserves the primary error when release rejects', async () => {
	const f = lifecycleFixture(), failure = new Error('inspection failed');
	f.host.inspectTask = async () => { throw failure; };
	f.host.release = async () => { f.calls.releases++; throw new Error('release failed'); };
	await assert.rejects(f.adapter.prepare(f.problem, f.input.snapshot.uri, () => undefined, new AbortController().signal), error => error === failure);
	assert.strictEqual(f.calls.releases, 1);
	f.host.openTask = async () => { throw failure; };
	await assert.rejects(f.adapter.prepare(f.problem, f.input.snapshot.uri, () => undefined, new AbortController().signal), error => error === failure);
	assert.strictEqual(f.calls.releases, 1, 'acquire rejection transfers no resource to release');
});

function lifecycleFixture() {
	const problem = atCoderProblem('abc086_a.cpp')!;
	const outcome = { kind: 'record' as const, record: { problem, id: '11', url: 'https://atcoder.jp/contests/abc086/submissions/11' } };
	const prepared = { handle: 'opaque', url: problem.url, languages: [{ id: '6017', label: 'C++17', family: 'cpp' as const }], hasDraft: false };
	const calls = { acquires: 0, sends: 0, cancels: 0, releases: 0 };
	const host: AtCoderHost = {
		openTask: async () => { calls.acquires++; return prepared; },
		inspectTask: async () => prepared,
		sendAndConfirm: async () => { calls.sends++; return outcome; },
		cancel: async () => { calls.cancels++; }, release: async () => { calls.releases++; },
		readProblem: async () => { throw new Error('unused'); }, readRecord: async () => { throw new Error('unused'); },
		loginSummary: async () => ({ site: problem.site, state: 'unknown' }), reconcile: async () => outcome
	};
	const input = { snapshot: { uri: 'file:///solution.cpp', fileName: 'solution.cpp', version: 1, family: 'cpp' as const, source: 'int main() {}' }, languageId: '6017', replaceDraft: false };
	return { host, prepared, calls, outcome, problem, input, adapter: new AtCoderAdapter(host) };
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
	f.host.openTask = () => gate.promise;
	const preparing = f.adapter.prepare(f.problem, f.input.snapshot.uri, () => undefined, next.signal);
	const rejected = assert.rejects(preparing, error => error === next.signal.reason);
	try { next.abort(); } finally { gate.resolve(f.prepared); await rejected; }
	assert.strictEqual(f.calls.releases, 1);
	assert.strictEqual(f.calls.sends, 0);
});
