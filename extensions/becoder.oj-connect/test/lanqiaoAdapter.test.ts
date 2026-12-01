/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { test } from 'node:test';
import { LanqiaoAdapter, type LanqiaoHost } from '../src/adapters/lanqiao/adapter';
import { CommandLanqiaoHost } from '../src/browserHost';
const problem = { site: 'lanqiao' as const, nativeId: '254', url: 'https://www.lanqiao.cn/problems/254/learning/' };
test('native receipt observations survive transport and adapter validation without another query', async () => {
	const record = { problem, id: '6aff1ff717e87398a15a4abf', url: 'https://www.lanqiao.cn/problems/254/submissions/6aff1ff717e87398a15a4abf/' };
	const observed = { attemptId: 'native-attempt', snapshot: { ref: record, phase: 'finished', rawStatus: 'AC', sourceVerification: 'unavailable' } };
	const calls: string[] = [];
	const host = new CommandLanqiaoHost(async command => {
		calls.push(command);
		if (command.endsWith('.prepare')) { return { handle: 'native-attempt', languages: [{ id: 'cpp', label: 'C++17', family: 'cpp' }], hasDraft: false }; }
		if (command.endsWith('.send') || command.endsWith('.reconcile')) { return { kind: 'record', record, observed }; }
		if (command.endsWith('.readProgress') || command.endsWith('.release')) { return undefined; }
		assert.fail('unexpected query: ' + command);
	});
	const adapter = new LanqiaoAdapter(host), signal = new AbortController().signal;
	const session = await adapter.prepare(problem, 'file:///lanqiao/254.cpp', () => { }, signal);
	const outcome = await session.send({ snapshot: { uri: 'file:///lanqiao/254.cpp', family: 'cpp', fileName: '254.cpp', version: 1, source: 'int main(){}' }, languageId: 'cpp', replaceDraft: false }, () => { }, signal);
	assert.deepStrictEqual(Reflect.get(outcome, 'observed'), observed);
	assert.deepStrictEqual(Reflect.get(await adapter.reconcile('native-attempt', signal), 'observed'), observed);
	assert.ok(calls.every(command => !/readRecord|loginSummary|readProblem/.test(command)));
	await session.dispose();
});
test('Lanqiao adapter carries source family and a fixed unsaved snapshot through its one-use session', async () => {
	const reads: string[] = [], sends: unknown[] = [], releases: string[] = [];
	const host: LanqiaoHost = {
		readProgress: async () => undefined,
		prepare: async () => ({ handle: 'lease', languages: [{ id: 'c', label: 'C（gcc8.3.0）', family: 'c' }], hasDraft: false }),
		send: async (handle, payload) => { sends.push({ handle, payload }); return { kind: 'unconfirmed', attemptId: handle, problem, message: 'lanqiao-receipt-unconfirmed' }; },
		cancel: async () => { }, release: async handle => { releases.push(handle); },
		readProblem: async (ref, _signal, options) => { reads.push(options.family); return { ref, title: 'A+B', bodies: [], samples: [], limits: [], interactive: false }; },
		loginSummary: async () => ({ site: 'lanqiao', state: 'signed-in' }),
		readRecord: async ref => ({ ref, phase: 'finished', rawStatus: 'AC', sourceVerification: 'matched' }),
		reconcile: async handle => ({ kind: 'unconfirmed', attemptId: handle, problem, message: 'lanqiao-receipt-unconfirmed' })
	};
	const adapter = new LanqiaoAdapter(host), signal = new AbortController().signal;
	assert.strictEqual(adapter.fileName(problem), '254.cpp');
	assert.strictEqual((await adapter.readProblem(problem, signal, { family: 'c' })).title, 'A+B');
	assert.deepStrictEqual(reads, ['c']);
	const session = await adapter.prepare(problem, 'file:///lanqiao/254.c', () => { }, signal);
	const snapshot = { uri: 'file:///lanqiao/254.c', family: 'c' as const, fileName: '254.c', version: 7, source: '  int main() {}\n' };
	await session.send({ snapshot, languageId: 'c', replaceDraft: false }, () => { }, signal);
	await assert.rejects(session.send({ snapshot, languageId: 'c', replaceDraft: false }, () => { }, signal));
	assert.deepStrictEqual(sends, [{ handle: 'lease', payload: { source: snapshot.source, fileName: '254.c', languageId: 'c' } }]);
	await session.dispose(); await session.dispose(); assert.deepStrictEqual(releases, ['lease']);
});

test('Lanqiao progress is delivered while send is pending and late local reads cannot revive it', async () => {
	let finish!: (value: Awaited<ReturnType<LanqiaoHost['send']>>) => void;
	let read!: () => void, late!: (value: Awaited<ReturnType<LanqiaoHost['readProgress']>>) => void;
	const reading = new Promise<void>(resolve => { read = resolve; });
	const host: LanqiaoHost = {
		prepare: async () => ({ handle: 'lease', languages: [{ id: 'cpp', label: 'C++（g++17）', family: 'cpp' }], hasDraft: false }),
		send: async () => new Promise(resolve => { finish = resolve; }),
		readProgress: async () => { read(); return new Promise(resolve => { late = resolve; }); },
		cancel: async () => { }, release: async () => { },
		readProblem: async ref => ({ ref, title: 'A+B', bodies: [], samples: [], limits: [], interactive: false }),
		loginSummary: async () => ({ site: 'lanqiao', state: 'signed-in' }),
		readRecord: async ref => ({ ref, phase: 'finished', rawStatus: 'AC', sourceVerification: 'matched' }),
		reconcile: async attemptId => ({ kind: 'unconfirmed', attemptId, problem, message: 'pending' })
	};
	const adapter = new LanqiaoAdapter(host), signal = new AbortController().signal;
	const session = await adapter.prepare(problem, 'file:///lanqiao/254.cpp', () => { }, signal);
	const updates: string[] = [];
	let delivered!: () => void;
	const confirming = new Promise<void>(resolve => { delivered = resolve; });
	const groups = [{ name: 'Test Cases', rows: [['1', 'AC', '1 ms', '0 kb']] }];
	const pending = session.send({ snapshot: { uri: 'file:///lanqiao/254.cpp', family: 'cpp', fileName: '254.cpp', version: 1, source: 'int main(){}' }, languageId: 'cpp', replaceDraft: false }, value => {
		updates.push(value.evaluation?.phase ?? 'missing');
		if (value.evaluation?.phase === 'confirming') { assert.deepStrictEqual(value.evaluation.groups, groups); delivered(); throw new Error('display failed'); }
	}, signal);
	await reading;
	assert.deepStrictEqual(updates, ['sending'], 'the shared view can open before execution or receipt finishes');
	let reads = 0;
	host.readProgress = async () => { if (++reads === 1) { throw new Error('local progress unavailable'); } return { phase: 'confirming', groups }; };
	late({ phase: 'judging' }); await confirming;
	assert.deepStrictEqual(updates, ['sending', 'judging', 'confirming'], 'real stages arrive while the sending promise is still pending');
	const readingAgain = new Promise<void>(resolve => { read = resolve; });
	host.readProgress = async () => { read(); return new Promise(resolve => { late = resolve; }); };
	await readingAgain;
	finish({ kind: 'unconfirmed', attemptId: 'lease', problem, message: 'pending' });
	await pending;
	late({ phase: 'judging' }); await Promise.resolve(); await Promise.resolve();
	assert.deepStrictEqual(updates, ['sending', 'judging', 'confirming'], 'a late read cannot overwrite the stopped view');
	await session.dispose();
});

function lifecycleFixture() {
	const problem = { site: 'lanqiao' as const, nativeId: '254', url: 'https://www.lanqiao.cn/problems/254/learning/' };
	const outcome = { kind: 'record' as const, record: { problem, id: '6aff1ff717e87398a15a4abf', url: 'https://www.lanqiao.cn/problems/254/submissions/6aff1ff717e87398a15a4abf/' } };
	const prepared = { handle: 'opaque', url: problem.url, languages: [{ id: 'cpp', label: 'C++17', family: 'cpp' as const }], hasDraft: false };
	const calls = { acquires: 0, sends: 0, cancels: 0, releases: 0 };
	const host: LanqiaoHost = {
		prepare: async () => { calls.acquires++; return prepared; },
		send: async () => { calls.sends++; return outcome; },
		readProgress: async () => undefined,
		cancel: async () => { calls.cancels++; }, release: async () => { calls.releases++; },
		readProblem: async () => { throw new Error('unused'); }, readRecord: async () => { throw new Error('unused'); },
		loginSummary: async () => ({ site: problem.site, state: 'unknown' }), reconcile: async () => outcome
	};
	const input = { snapshot: { uri: 'file:///solution.cpp', fileName: 'solution.cpp', version: 1, family: 'cpp' as const, source: 'int main() {}' }, languageId: 'cpp', replaceDraft: false };
	return { host, prepared, calls, outcome, problem, input, adapter: new LanqiaoAdapter(host) };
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
