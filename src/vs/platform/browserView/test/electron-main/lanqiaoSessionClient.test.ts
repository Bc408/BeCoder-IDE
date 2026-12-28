/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { EventEmitter } from 'events';
import * as sinon from 'sinon';
import { LanqiaoSessionClient } from '../../electron-main/lanqiaoSessionClient.js';
import { createLanqiaoTransport, LanqiaoRequestError, type LanqiaoOperation, type LanqiaoResponse } from '../../electron-main/lanqiaoTransport.js';
import { lanqiaoFixtureProblem as problem, lanqiaoFixtureData, lanqiaoFixtureHTML, lanqiaoFixtureRuntime, lanqiaoFixtureApplication, lanqiaoFixtureLanguages } from './lanqiaoFixtures.js';

// eslint-disable-next-line local/code-ensure-no-disposables-leak-in-test -- Fixture clients disposed in teardown.
suite('Lanqiao Session ownership', () => {
	const clients: LanqiaoSessionClient[] = [];
	teardown(() => { clients.splice(0).forEach(client => client.dispose()); });
	function fixture() {
		let changed!: () => void, account = 12, status = 200, accountReads = 0, rotating = 0;
		const calls: LanqiaoOperation[] = [];
		let reply: ((operation: LanqiaoOperation, signal: AbortSignal) => Promise<LanqiaoResponse>) | undefined;
		const client = new LanqiaoSessionClient({
			onSessionChange(listener) { changed = listener; return { dispose() { } }; }, transport: {
				async request(operation, signal) {
					calls.push(operation); if (reply) { return reply(operation, signal); }
					if (operation.kind === 'account') { accountReads++; if (rotating > 0) { rotating--; changed(); } return { status, body: JSON.stringify({ id: account, name: 'Student' }) }; }
					if (operation.kind === 'problem') { return { status: 200, body: JSON.stringify(lanqiaoFixtureData) }; }
					if (operation.kind === 'catalogue-page') { return { status: 200, body: lanqiaoFixtureHTML }; }
					if (operation.kind === 'catalogue-asset') { return { status: 200, body: operation.url.endsWith('1111111.js') ? lanqiaoFixtureRuntime : operation.url.endsWith('2222222.js') ? lanqiaoFixtureApplication : lanqiaoFixtureLanguages }; }
					throw new Error('unexpected-operation');
				}
			}
		}); clients.push(client);
		return { client, calls, change: () => changed(), account: (id: number) => { account = id; changed(); }, rotate: (count: number) => { rotating = count; }, status: (value: number) => { status = value; }, reads: () => accountReads, reply: (value: typeof reply) => { reply = value; } };
	}
	test('login waiters share only an active read and cancel independently', async () => {
		const f = fixture(), a = new AbortController(), b = new AbortController();
		let finish!: (value: LanqiaoResponse) => void, aborts = 0;
		f.reply(async (_operation, signal) => new Promise(resolve => { finish = resolve; signal.addEventListener('abort', () => { aborts++; }, { once: true }); }));
		const first = f.client.loginSummary(a.signal), second = f.client.loginSummary(b.signal);
		assert.strictEqual(f.calls.length, 1);
		const stopped = assert.rejects(first); a.abort(); await stopped;
		assert.strictEqual(aborts, 0, 'one waiter must not cancel another');
		finish({ status: 200, body: '{"id":12}' }); assert.strictEqual((await second).state, 'signed-in');
		const c = new AbortController(), third = f.client.loginSummary(c.signal);
		assert.strictEqual(f.calls.length, 2, 'completed reads are never cached');
		const oldFinish = finish, cancelled = assert.rejects(third); c.abort(); await cancelled;
		assert.strictEqual(aborts, 1, 'the last waiter cancels the native request');
		const fourth = f.client.loginSummary(new AbortController().signal);
		assert.strictEqual(f.calls.length, 3);
		oldFinish({ status: 200, body: '{"id":99}' });
		finish({ status: 200, body: '{"id":12}' }); assert.strictEqual((await fourth).state, 'signed-in');
	});
	test('first credential writes recheck identity once and continuous rotation fails closed', async () => {
		const f = fixture(); f.rotate(1);
		assert.strictEqual((await f.client.loginSummary(new AbortController().signal)).state, 'signed-in');
		assert.strictEqual(f.reads(), 2);
		f.rotate(3);
		assert.strictEqual((await f.client.loginSummary(new AbortController().signal)).state, 'unknown');
		assert.strictEqual(f.reads(), 4);
	});
	test('a new credential revision cannot join an older login read and its cleanup cannot retire the new read', async () => {
		const f = fixture(), replies: ((value: LanqiaoResponse) => void)[] = [];
		f.reply(async () => new Promise(resolve => { replies.push(resolve); }));
		const first = f.client.loginSummary(new AbortController().signal);
		f.change();
		const second = f.client.loginSummary(new AbortController().signal);
		assert.strictEqual(f.calls.length, 2);
		replies[0]({ status: 200, body: '{"id":12}' });
		for (let i = 0; i < 20; i++) { await Promise.resolve(); }
		assert.strictEqual(f.calls.length, 3, 'the older read must recheck the new revision');
		replies[2]({ status: 200, body: '{"id":12}' });
		assert.strictEqual((await first).state, 'signed-in');
		const third = f.client.loginSummary(new AbortController().signal);
		assert.strictEqual(f.calls.length, 3, 'older cleanup must preserve the active new read');
		replies[1]({ status: 200, body: '{"id":12}' });
		assert.strictEqual((await second).state, 'signed-in');
		assert.strictEqual((await third).state, 'signed-in');
	});
	test('authentication failure differs from unavailable identity', async () => {
		const f = fixture(); f.status(401);
		assert.strictEqual((await f.client.loginSummary(new AbortController().signal)).state, 'signed-out');
		f.status(403); assert.strictEqual((await f.client.loginSummary(new AbortController().signal)).state, 'unknown');
	});
	test('statement and current compiler reads do not prepare or navigate and preserve family', async () => {
		const f = fixture(), signal = new AbortController().signal;
		assert.strictEqual((await f.client.readProblem(problem, { family: 'c' }, signal)).limits[0].value, '2 s');
		assert.strictEqual((await f.client.readLanguages(problem, signal))[0].id, 'cpp');
		assert.ok(f.calls.every(op => !['source', 'report', 'records'].includes(op.kind)));
		assert.strictEqual(f.calls.filter(op => op.kind === 'account').length, 0);
	});
	test('caller cancellation and disposal cannot deliver late statements', async () => {
		for (const stop of ['cancel', 'dispose']) {
			const f = fixture(), controller = new AbortController();
			let finish!: (value: LanqiaoResponse) => void;
			f.reply(async () => new Promise(resolve => { finish = resolve; }));
			const pending = f.client.readProblem(problem, { family: 'cpp' }, controller.signal);
			await Promise.resolve();
			if (stop === 'cancel') { controller.abort(); } else { f.client.dispose(); }
			finish({ status: 200, body: JSON.stringify(lanqiaoFixtureData) });
			await assert.rejects(pending);
		}
	});
});

// eslint-disable-next-line local/code-ensure-no-disposables-leak-in-test -- Transaction clients disposed in teardown.
suite('Lanqiao one-source one-report transaction', () => {
	const clients: LanqiaoSessionClient[] = [];
	teardown(() => { clients.splice(0).forEach(client => client.dispose()); });
	const id = '6aff1ff717e87398a15a4abf';
	const payload = { source: 'int main(){}\r\n', fileName: '254.cpp', languageId: 'cpp' };
	function fixture(nativePause = false, traceFailure = false) {
		let clock = 0, sourcePosts = 0, reportPosts = 0, account = 12, mode = 'ok', changed!: () => void;
		let afterExecution: (() => void) | undefined;
		let detailReads = 0;
		const operations: string[] = [];
		const delays: number[] = [];
		const traces: { event: string; details: Record<string, string | number | boolean> }[] = [];
		let intercept: ((operation: LanqiaoOperation, signal: AbortSignal) => LanqiaoResponse | undefined | Promise<LanqiaoResponse | undefined>) | undefined;
		let onPause: ((ms: number) => void) | undefined;
		const client = new LanqiaoSessionClient({
			trace(event, details) { traces.push({ event, details }); if (traceFailure) { throw new Error('private diagnostic failure'); } },
			onSessionChange(listener) { changed = listener; return { dispose() { } }; },
			transport: {
				async request(operation, signal, dispatch) {
					operations.push(operation.kind); signal.throwIfAborted(); dispatch?.();
					const replacement = await intercept?.(operation, signal); if (replacement) { return replacement; }
					if (operation.kind === 'account') { return { status: 200, body: JSON.stringify({ id: account }) }; }
					if (operation.kind === 'problem') { return { status: 200, body: JSON.stringify(lanqiaoFixtureData) }; }
					if (operation.kind === 'catalogue-page') { return { status: 200, body: lanqiaoFixtureHTML }; }
					if (operation.kind === 'catalogue-asset') { return { status: 200, body: operation.url.endsWith('1111111.js') ? lanqiaoFixtureRuntime : operation.url.endsWith('2222222.js') ? lanqiaoFixtureApplication : lanqiaoFixtureLanguages }; }
					if (operation.kind === 'source') {
						sourcePosts++; assert.strictEqual(operation.source, payload.source); assert.strictEqual(operation.language, 'cpp');
						if (mode === 'source-lost') { throw new Error('network lost'); }
						return { status: mode === 'source-redirect' ? 307 : 200, body: JSON.stringify({ submission_url: 'https://opcenter.lanqiao.cn/api/v1/evaluation/questions/43756/submissions/' + id + '/?is_submit=true&judge_client=2', judge_client: 2 }) };
					}
					if (operation.kind === 'execute') { afterExecution?.(); return { status: 200, body: JSON.stringify({ code: 0, data: { execute_status: mode === 'execution-timeout' ? 1 : 2 } }) }; }
					if (operation.kind === 'report') { reportPosts++; assert.strictEqual(operation.id, id); if (mode === 'report-lost') { throw new Error('lost report'); } return { status: 200, body: JSON.stringify({ status: 'AC', test_cases: [{ status: true, millisecond: 0, memory: 0, result: 'hidden input and answer' }] }) }; }
					if (operation.kind === 'records') { return { status: 200, body: JSON.stringify({ results: sourcePosts === 0 && mode !== 'old-id' ? [] : [{ submission_id: id, language: 'cpp' }] }) }; }
					if (operation.kind === 'record') {
						detailReads++;
						if (mode === 'initial-404' && detailReads === 1 || mode === 'no-detail') { return { status: 404, body: '{}' }; }
						return { status: 200, body: JSON.stringify({ submission_id: id, problem_id: mode === 'wrong-problem' ? 255 : 254, language: mode === 'wrong-language' ? 'c' : 'cpp', content: mode === 'wrong-source' ? 'int main(){} \n' : 'int main(){}\n', status: 'AC', elapsed_time: 0, memory: 0, pass_sample: '1 / 1' }) };
					}
					throw new Error('unexpected-operation');
				}
			},
			now: () => clock, pause: nativePause ? undefined : async (ms, signal) => { delays.push(ms); clock += ms; onPause?.(ms); signal.throwIfAborted(); }
		}); clients.push(client);
		return { client, operations, delays, traces, intercept: (value: typeof intercept) => { intercept = value; }, onPause: (value: typeof onPause) => { onPause = value; }, advance: (ms: number) => { clock += ms; }, now: () => clock, rotate: () => changed(), mode: (value: string) => { mode = value; }, sourcePosts: () => sourcePosts, reportPosts: () => reportPosts, account: (value: number) => { account = value; changed(); }, afterExecution: (value: () => void) => { afterExecution = value; } };
	}
	test('identified proxy failures recover once on preparation and polling GETs only', async () => {
		for (const persistent of [false, true]) {
			const f = fixture(), signal = new AbortController().signal;
			let lists = 0, polls = 0;
			f.intercept(operation => {
				if (operation.kind === 'records' && !lists++) { throw new LanqiaoRequestError('records', 'proxy', true, undefined, 'ERR_PROXY_CONNECTION_FAILED'); }
				if (operation.kind === 'execute' && (++polls === 1 || persistent)) { throw new LanqiaoRequestError('execute', 'proxy', true, undefined, 'ERR_TUNNEL_CONNECTION_FAILED'); }
				return undefined;
			});
			const prepared = await f.client.prepare(problem, signal);
			assert.strictEqual(lists, 2);
			assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'proxy', signal)).kind, persistent ? 'unconfirmed' : 'record');
			assert.strictEqual(polls, 2); assert.strictEqual(f.sourcePosts(), 1); assert.strictEqual(f.reportPosts(), persistent ? 0 : 1);
		}
	});
	test('slow responses count towards the poll interval and never trigger a burst', async () => {
		const f = fixture(), signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
		let polls = 0;
		f.intercept(operation => {
			if (operation.kind === 'source') { f.advance(750); }
			if (operation.kind === 'execute' && !polls++) {
				f.advance(4000);
				return { status: 200, body: JSON.stringify({ data: { execute_status: 1 } }) };
			}
			return undefined;
		});
		assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'slow', signal)).kind, 'record');
		assert.deepStrictEqual(f.delays, [2250, 1000]);
		assert.strictEqual(f.sourcePosts(), 1); assert.strictEqual(f.reportPosts(), 1);
	});
	test('safe diagnostics omit request content and a failing sink cannot affect dispatch or cleanup', async () => {
		for (const throws of [false, true]) {
			const f = fixture(false, throws), signal = new AbortController().signal;
			const prepared = await f.client.prepare(problem, signal);
			let failed = false;
			f.intercept(operation => { if (operation.kind === 'execute' && !failed) { failed = true; throw new Error('private-cookie=SECRET https://private.example/'); } return undefined; });
			assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'private-attempt', signal)).kind, 'unconfirmed');
			assert.strictEqual((await f.client.reconcile('private-attempt', signal)).kind, 'record');
			assert.strictEqual(f.sourcePosts(), 1); assert.strictEqual(f.reportPosts(), 0);
			assert.ok(f.traces.some(value => value.event === 'operation-failed' && value.details.operation === 'execute'));
			assert.deepStrictEqual(f.traces.filter(value => value.event === 'send-right-consumed').map(value => value.details.operation), ['source']);
			assert.doesNotMatch(JSON.stringify(f.traces), /SECRET|private|int main|43756|6aff1ff|https:\/\//);
			assert.doesNotThrow(() => f.client.dispose());
		}
	});
	test('a new client with the same account cannot restore old preparations, sends or record permits', async () => {
		const signal = new AbortController().signal;
		for (const mode of ['prepared', 'source-lost', 'ok']) {
			const old = fixture(), prepared = await old.client.prepare(problem, signal);
			old.mode(mode);
			const result = mode === 'prepared' ? undefined : await old.client.send(problem, payload, prepared.ownerKey, 'old-process', signal);
			old.client.dispose();
			const fresh = fixture();
			assert.strictEqual((await fresh.client.loginSummary(signal)).state, 'signed-in');
			await assert.rejects(fresh.client.reconcile('old-process', signal));
			assert.strictEqual((await fresh.client.send(problem, payload, prepared.ownerKey, 'old-process', signal)).kind, 'not-sent');
			if (result?.kind === 'record') { await assert.rejects(fresh.client.readRecord(result.record, signal)); }
			assert.strictEqual(fresh.sourcePosts(), 0); assert.strictEqual(fresh.reportPosts(), 0);
			assert.deepStrictEqual(fresh.operations, ['account'], 'reopening can read login but cannot resume a send');
		}
	});
	test('disposing during a retry delay cancels the wait immediately', async () => {
		const timer = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }), f = fixture(true);
		try {
			const signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
			f.intercept(operation => { if (operation.kind === 'execute') { throw new LanqiaoRequestError('execute', 'transient-network', true); } return undefined; });
			let settled = false;
			const result = f.client.send(problem, payload, prepared.ownerKey, 'dispose-delay', signal).then(() => { settled = true; }, () => { settled = true; });
			await timer.tickAsync(3000); f.client.dispose();
			for (let i = 0; i < 40; i++) { await Promise.resolve(); }
			assert.ok(settled, 'disposal must cancel the retry timer without waiting for its timeout');
			await result; assert.strictEqual(timer.countTimers(), 0);
		} finally { f.client.dispose(); timer.restore(); }
	});
	test('remaining round time aborts a hanging native read before its single-request timeout', async () => {
		const timer = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }), f = fixture();
		try {
			const signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
			let aborted = false;
			f.afterExecution(() => f.advance(116000));
			f.intercept((operation, readSignal) => {
				if (operation.kind === 'account' && f.now() >= 119000) { return new Promise(() => { readSignal.addEventListener('abort', () => { aborted = true; }, { once: true }); }); }
				return undefined;
			});
			const result = f.client.send(problem, payload, prepared.ownerKey, 'remaining-time', signal);
			await timer.tickAsync(999); assert.strictEqual(aborted, false);
			await timer.tickAsync(1); assert.strictEqual(aborted, true);
			assert.strictEqual((await result).kind, 'unconfirmed'); assert.strictEqual(f.reportPosts(), 0); assert.strictEqual(timer.countTimers(), 0);
		} finally { f.client.dispose(); timer.restore(); }
	});
	test('transient allowed reads recover twice with one retry owner and preserve single sends', async () => {
		for (const kind of ['account', 'execute', 'record', 'records'] as const) {
			const f = fixture(), signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
			let failures = 0;
			f.intercept(operation => { if (operation.kind === kind && failures < 2) { failures++; throw new LanqiaoRequestError(kind, 'transient-network', true); } return undefined; });
			const outcome = await f.client.send(problem, payload, prepared.ownerKey, 'retry-' + kind, signal);
			assert.strictEqual(outcome.kind, 'record', kind);
			assert.strictEqual(failures, 2); assert.deepStrictEqual(f.delays.filter(ms => ms < 3000), [1000, 2000]);
			assert.strictEqual(f.sourcePosts(), 1); assert.strictEqual(f.reportPosts(), 1);
		}
	});
	test('an interrupted first execution read recovers the same ID without logging the URL or replaying a write', async () => {
		const f = fixture(), signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
		const reads: string[] = [];
		const factory = (() => {
			const req = Object.assign(new EventEmitter(), {
				abort() { }, setHeader() { },
				end() { queueMicrotask(() => req.emit('error', new Error('net::ERR_HTTP2_PROTOCOL_ERROR https://secret.example/'))); }
			});
			return req as unknown as Electron.ClientRequest;
		}) as typeof import('electron').net.request;
		const transport = createLanqiaoTransport({} as Electron.Session, factory);
		f.intercept((operation, signal) => {
			if (operation.kind === 'execute') {
				reads.push(operation.url);
				if (reads.length === 1) { return transport.request(operation, signal); }
			}
			return undefined;
		});
		assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'private-attempt', signal)).kind, 'record');
		assert.strictEqual(reads.length, 2);
		assert.strictEqual(reads[0], reads[1]);
		assert.ok(reads[0].includes('/' + id + '/'));
		assert.deepStrictEqual(f.delays, [3000, 1000]);
		assert.strictEqual(f.sourcePosts(), 1); assert.strictEqual(f.reportPosts(), 1);
		assert.ok(f.traces.some(({ event, details }) => event === 'operation-failed' && details.networkCode === 'ERR_HTTP2_PROTOCOL_ERROR' && details.dispatchReached && !details.responseReceived));
		assert.deepStrictEqual(f.traces.filter(t => t.event === 'read-recovery').map(t => t.details), [{ operation: 'execute', retries: 1, result: 'recovered' }]);
		assert.doesNotMatch(JSON.stringify(f.traces), /secret|private|int main|43756|6aff1ff|https:\/\//i);
	});
	test('transient errors on source or report never grant a second write', async () => {
		for (const kind of ['source', 'report'] as const) {
			const f = fixture(), signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
			f.intercept(operation => {
				if (operation.kind === kind) { throw new LanqiaoRequestError(kind, 'transient-network', true, undefined, 'ERR_NAME_NOT_RESOLVED'); }
				return undefined;
			});
			const result = await f.client.send(problem, payload, prepared.ownerKey, 'write-' + kind, signal);
			assert.strictEqual(result.kind, kind === 'source' ? 'unconfirmed' : 'record');
			assert.deepStrictEqual(f.operations.filter(op => op === 'source' || op === 'report'), kind === 'source' ? ['source'] : ['source', 'report']);
			assert.ok(!f.traces.some(t => t.event === 'read-recovery'));
		}
	});
	test('read timeouts and HTTP 5xx share the same two recoveries', async () => {
		const f = fixture(), signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
		let reads = 0;
		f.intercept(operation => { if (operation.kind === 'execute') { reads++; if (reads === 1) { return { status: 503, body: '{}' }; } if (reads === 2) { throw new LanqiaoRequestError('execute', 'timeout', true); } } return undefined; });
		assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'retry-http', signal)).kind, 'record');
		assert.strictEqual(reads, 3); assert.deepStrictEqual(f.delays, [3000, 1000, 2000]);
	});
	test('persistent failure exits the outer round and reconciliation remains read only', async () => {
		const f = fixture(), signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
		let reads = 0;
		f.intercept(operation => { if (operation.kind === 'execute') { reads++; throw new LanqiaoRequestError('execute', 'transient-network', true); } return undefined; });
		assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'persistent', signal)).kind, 'unconfirmed');
		assert.strictEqual(reads, 3); assert.deepStrictEqual(f.delays, [3000, 1000, 2000]);
		assert.deepStrictEqual(f.traces.filter(t => t.event === 'read-recovery').map(t => t.details), [{ operation: 'execute', retries: 2, result: 'failed' }]);
		f.intercept(undefined); assert.strictEqual((await f.client.reconcile('persistent', signal)).kind, 'record');
		assert.strictEqual(f.sourcePosts(), 1); assert.strictEqual(f.reportPosts(), 0);
	});
	test('credential rotation and network recovery share three physical account reads', async () => {
		const f = fixture(), signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
		let reads = 0;
		f.intercept(operation => {
			if (operation.kind !== 'account') { return undefined; }
			reads++;
			if (reads === 2) { f.rotate(); return { status: 200, body: '{"id":12}' }; }
			throw new LanqiaoRequestError('account', 'transient-network', true);
		});
		assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'rotate-retry', signal)).kind, 'not-sent');
		assert.strictEqual(reads, 3); assert.strictEqual(f.sourcePosts(), 0);
	});
	test('deadline forbids another dispatch or backoff beyond the round budget', async () => {
		const f = fixture(), signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
		let reads = 0;
		f.intercept(operation => { if (operation.kind === 'execute') { reads++; f.advance(116000); throw new LanqiaoRequestError('execute', 'transient-network', true); } return undefined; });
		assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'deadline', signal)).kind, 'unconfirmed');
		assert.strictEqual(reads, 1); assert.ok(f.now() <= 120000); assert.strictEqual(f.reportPosts(), 0);
	});
	test('cancellation during either retry delay prevents later GETs and POSTs', async () => {
		for (const delay of [1000, 2000]) {
			const f = fixture(), controller = new AbortController(), prepared = await f.client.prepare(problem, controller.signal);
			let reads = 0;
			f.intercept(operation => { if (operation.kind === 'execute') { reads++; throw new LanqiaoRequestError('execute', 'transient-network', true); } return undefined; });
			f.onPause(ms => { if (ms === delay) { controller.abort(); } });
			assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'cancel-delay', controller.signal)).kind, 'unconfirmed');
			assert.deepStrictEqual(f.traces.filter(t => t.event === 'read-recovery').map(t => t.details), [{ operation: 'execute', retries: delay === 1000 ? 0 : 1, result: 'cancelled' }]);
			assert.strictEqual(reads, delay === 1000 ? 1 : 2); assert.strictEqual(f.sourcePosts(), 1); assert.strictEqual(f.reportPosts(), 0);
		}
	});
	test('nonrecoverable reads never retry or reinterpret identity and structure failures', async () => {
		for (const failure of [401, 403, 429, 'unknown', 'invalid-response', 'json', 'cancelled', 'certificate', 'tls', 'proxy', 'blocked', 'connection'] as const) {
			const f = fixture(), signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
			let reads = 0;
			f.intercept(operation => {
				if (operation.kind !== 'execute') { return undefined; } reads++;
				if (typeof failure === 'number') { return { status: failure, body: '{}' }; }
				if (failure === 'json') { return { status: 200, body: 'not-json' }; }
				if (failure === 'unknown') { throw new Error('unclassified'); }
				throw new LanqiaoRequestError('execute', failure, true);
			});
			assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'permanent', signal)).kind, 'unconfirmed');
			assert.strictEqual(reads, 1); assert.deepStrictEqual(f.delays, [3000]); assert.strictEqual(f.reportPosts(), 0);
		}
	});
	test('malformed official lists exit the round while valid missing records keep the existing polling interval', async () => {
		for (const body of [{}, { results: 'invalid' }, { results: Array(101).fill({ submission_id: id, language: 'cpp' }) }]) {
			const f = fixture(), signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
			let reads = 0;
			f.intercept(operation => { if (operation.kind === 'records') { reads++; return { status: 200, body: JSON.stringify(body) }; } return undefined; });
			assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'invalid-list', signal)).kind, 'unconfirmed');
			assert.strictEqual(reads, 1, 'invalid list structure must not become a pending-record polling loop');
			assert.deepStrictEqual(f.delays, [3000]); assert.strictEqual(f.sourcePosts(), 1); assert.strictEqual(f.reportPosts(), 1);
		}
		const f = fixture(), signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
		let reads = 0;
		f.intercept(operation => { if (operation.kind === 'records' && ++reads === 1) { return { status: 200, body: '{"results":[]}' }; } return undefined; });
		assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'pending-list', signal)).kind, 'record');
		assert.strictEqual(reads, 2); assert.deepStrictEqual(f.delays, [3000, 2000]);
	});
	test('denied HTTP headers followed by a broken body cannot gain network recovery', async () => {
		for (const status of [401, 403, 429]) {
			let dispatches = 0;
			const factory = (() => {
				dispatches++;
				const req = new EventEmitter() as EventEmitter & { end(): void; abort(): void; setHeader(): void };
				req.abort = () => { }; req.setHeader = () => { };
				req.end = () => queueMicrotask(() => {
					const response = Object.assign(new EventEmitter(), { statusCode: status });
					req.emit('response', response); response.emit('error', new Error('net::ERR_CONNECTION_RESET'));
				});
				return req as unknown as Electron.ClientRequest;
			}) as typeof import('electron').net.request;
			const transport = createLanqiaoTransport({} as Electron.Session, factory);
			const f = fixture(), signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
			f.intercept((operation, signal) => operation.kind === 'execute' ? transport.request(operation, signal) : undefined);
			assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'denied-headers', signal)).kind, 'unconfirmed');
			assert.strictEqual(dispatches, 1); assert.deepStrictEqual(f.delays, [3000]); assert.strictEqual(f.reportPosts(), 0);
			assert.ok(f.traces.some(value => value.event === 'operation-failed' && value.details.operation === 'execute' && value.details.responseReceived === true));
			assert.ok(f.traces.some(value => value.event === 'operation-response' && value.details.operation === 'execute' && value.details.status === status));
		}
	});
	test('source and report are consumed once before dispatch, and provisional execution becomes a matched formal receipt', async () => {
		const f = fixture(), signal = new AbortController().signal;
		const prepared = await f.client.prepare(problem, signal);
		const first = f.client.send(problem, payload, prepared.ownerKey, 'attempt', signal);
		assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'duplicate', signal)).kind, 'not-sent');
		const result = await first; assert.strictEqual(result.kind, 'record');
		assert.strictEqual(f.sourcePosts(), 1); assert.strictEqual(f.reportPosts(), 1);
		assert.ok(f.operations.indexOf('report') > f.operations.indexOf('execute'));
		if (result.kind === 'record') {
			const value = await f.client.readRecord(result.record, signal);
			assert.strictEqual(value.sourceVerification, 'matched'); assert.strictEqual(value.time, '0 ms');
			assert.deepStrictEqual(value.groups?.[0].rows, [['1', 'AC', '0 ms', '0 kb']]);
			assert.ok(!JSON.stringify(value).includes('hidden input'));
			f.client.releaseRecord(result.record);
			assert.strictEqual((await f.client.readRecord(result.record, signal)).groups, undefined);
			assert.strictEqual(f.reportPosts(), 1);
		}
	});
	test('local progress shows execution before formal receipt without granting record access or making requests', async () => {
		const f = fixture(), signal = new AbortController().signal;
		assert.strictEqual(f.client.readProgress('attempt'), undefined);
		const prepared = await f.client.prepare(problem, signal);
		let observed = false;
		f.afterExecution(() => {
			const before = f.operations.length;
			assert.deepStrictEqual(f.client.readProgress('attempt'), { phase: 'judging', attemptId: 'attempt' });
			assert.strictEqual(f.client.readProgress('other'), undefined);
			assert.strictEqual(f.operations.length, before, 'progress reads are memory-only');
			observed = true;
		});
		assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'attempt', signal)).kind, 'record');
		assert.ok(observed);
		assert.strictEqual(f.client.readProgress('attempt'), undefined, 'completed sends cannot leak retained progress');
		assert.strictEqual(f.sourcePosts(), 1); assert.strictEqual(f.reportPosts(), 1);
	});
	test('accepted sends and reconciliation return the already verified snapshot and native attempt', async () => {
		for (const reconcile of [false, true]) {
			const f = fixture(), signal = new AbortController().signal;
			if (reconcile) { f.mode('no-detail'); }
			const prepared = await f.client.prepare(problem, signal);
			let outcome = await f.client.send(problem, payload, prepared.ownerKey, 'native-attempt', signal);
			if (reconcile) { assert.strictEqual(outcome.kind, 'unconfirmed'); f.mode('ok'); outcome = await f.client.reconcile('native-attempt', signal); }
			assert.strictEqual(outcome.kind, 'record');
			const operations = [...f.operations];
			const observed = Reflect.get(outcome, 'observed');
			assert.strictEqual(observed?.attemptId, 'native-attempt');
			assert.strictEqual(observed.snapshot.sourceVerification, 'matched');
			assert.strictEqual(observed.snapshot.source, 'int main(){}\n');
			assert.strictEqual(observed.snapshot.rawStatus, 'AC');
			assert.deepStrictEqual(observed.snapshot.groups?.[0].rows, [['1', 'AC', '0 ms', '0 kb']]);
			assert.deepStrictEqual(f.operations, operations);
			assert.strictEqual(f.sourcePosts(), 1); assert.strictEqual(f.reportPosts(), 1);
		}
	});
	test('credential changes hide progress until the current account has been checked', async () => {
		const f = fixture(), signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
		f.afterExecution(() => {
			f.account(13);
			assert.strictEqual(f.client.readProgress('attempt'), undefined);
		});
		await assert.rejects(f.client.send(problem, payload, prepared.ownerKey, 'attempt', signal), /lanqiao-session-changed/);
		assert.strictEqual(f.reportPosts(), 0);
	});
	test('source loss and redirects stay unconfirmed without scanning the latest AC or resending', async () => {
		for (const mode of ['source-lost', 'source-redirect']) {
			const f = fixture(); f.mode(mode); const signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
			const listsBeforeSend = f.operations.filter(kind => kind === 'records').length;
			assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'attempt', signal)).kind, 'unconfirmed');
			assert.strictEqual((await f.client.reconcile('attempt', signal)).kind, 'unconfirmed');
			assert.strictEqual(f.sourcePosts(), 1); assert.strictEqual(f.reportPosts(), 0); assert.strictEqual(f.operations.filter(kind => kind === 'records').length, listsBeforeSend);
		}
	});
	test('cancel before report and execution timeout never start report during continued GET-only reconciliation', async () => {
		for (const mode of ['cancel', 'execution-timeout']) {
			const f = fixture(), controller = new AbortController();
			if (mode === 'cancel') { f.afterExecution(() => controller.abort()); } else { f.mode(mode); }
			const prepared = await f.client.prepare(problem, controller.signal);
			assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'attempt', controller.signal)).kind, 'unconfirmed');
			await f.client.reconcile('attempt', new AbortController().signal);
			assert.strictEqual(f.sourcePosts(), 1); assert.strictEqual(f.reportPosts(), 0);
		}
	});
	test('lost report and transient404 may confirm only via matching official details', async () => {
		for (const mode of ['report-lost', 'initial-404']) {
			const f = fixture(); f.mode(mode); const signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
			const result = await f.client.send(problem, payload, prepared.ownerKey, 'attempt', signal);
			assert.strictEqual(result.kind, 'record'); assert.strictEqual(f.sourcePosts(), 1); assert.strictEqual(f.reportPosts(), 1);
		}
	});
	test('wrong problem, token or exact normalized source cannot be recognized as this receipt', async () => {
		for (const mode of ['wrong-problem', 'wrong-language', 'wrong-source']) {
			const f = fixture(); f.mode(mode); const signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
			assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'attempt', signal)).kind, 'unconfirmed');
			assert.strictEqual(f.sourcePosts(), 1); assert.strictEqual(f.reportPosts(), 1);
		}
	});
	test('a changed account invalidates a preparation and a fresh client cannot restore an old attempt', async () => {
		const f = fixture(), signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
		f.account(13);
		const result = await f.client.send(problem, payload, prepared.ownerKey, 'old', signal).catch(() => undefined);
		assert.notStrictEqual(result?.kind, 'record'); assert.strictEqual(f.sourcePosts(), 0);
		await assert.rejects(fixture().client.reconcile('old', signal));
	});
	test('a source response pointing at an existing record cannot claim the earlier accepted solution', async () => {
		const f = fixture(); f.mode('old-id'); const signal = new AbortController().signal, prepared = await f.client.prepare(problem, signal);
		assert.strictEqual((await f.client.send(problem, payload, prepared.ownerKey, 'old-record', signal)).kind, 'unconfirmed');
		assert.strictEqual((await f.client.reconcile('old-record', signal)).kind, 'unconfirmed');
		assert.strictEqual(f.reportPosts(), 0);
	});
});
