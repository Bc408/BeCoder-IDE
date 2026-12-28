/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { EventEmitter } from 'events';
import { createLanqiaoTransport, LanqiaoRequestError } from '../../electron-main/lanqiaoTransport.js';
import { lanqiaoFixtureProblem as problem } from './lanqiaoFixtures.js';

// eslint-disable-next-line local/code-ensure-no-disposables-leak-in-test -- Finite EventEmitter request doubles.
suite('Lanqiao fixed native operations', () => {
	test('network failures expose safe classification and the actual dispatch boundary', async () => {
		for (const mode of ['create', 'dispatch', 'response'] as const) {
			let calls = 0;
			const factory = (() => {
				calls++;
				if (mode === 'create') { throw new Error('Cookie=SECRET; source=SECRET'); }
				const req = new EventEmitter() as EventEmitter & { end(): void; abort(): void; setHeader(): void };
				req.abort = () => { }; req.setHeader = () => { };
				req.end = () => queueMicrotask(() => {
					if (mode === 'dispatch') { req.emit('error', new Error('net::ERR_CONNECTION_RESET Cookie=SECRET')); }
					else { const response = Object.assign(new EventEmitter(), { statusCode: 200 }); req.emit('response', response); response.emit('error', new Error('net::ERR_CONNECTION_CLOSED report=SECRET')); }
				});
				return req as unknown as Electron.ClientRequest;
			}) as typeof import('electron').net.request;
			await assert.rejects(createLanqiaoTransport({} as Electron.Session, factory).request({ kind: 'account' }, new AbortController().signal), error => {
				const failure = error as Error & { operation: string; failure: string; dispatchReached: boolean; responseStatus?: number };
				assert.strictEqual(failure.operation, 'account');
				assert.strictEqual(failure.failure, mode === 'create' ? 'other' : 'transient-network');
				assert.strictEqual(failure.dispatchReached, mode !== 'create');
				assert.strictEqual(failure.responseStatus, mode === 'response' ? 200 : undefined);
				assert.doesNotMatch(failure.message + JSON.stringify(failure), /SECRET/);
				return true;
			});
			assert.strictEqual(calls, 1, 'transport must never retry');
		}
	});
	test('only known network codes are retained, and permanent failures never gain retry rights', async () => {
		for (const [error, failure, code] of [
			[new Error('net::ERR_NAME_NOT_RESOLVED https://secret.example/'), 'transient-network', 'ERR_NAME_NOT_RESOLVED'],
			[Object.assign(new Error('secret body'), { code: 'ERR_CONNECTION_ABORTED' }), 'transient-network', 'ERR_CONNECTION_ABORTED'],
			[new Error('net::ERR_CONNECTION_TIMED_OUT'), 'timeout', 'ERR_CONNECTION_TIMED_OUT'],
			[Object.assign(new Error('request failed: net::ERR_CONNECTION_RESET'), { code: 'unrecognized' }), 'transient-network', 'ERR_CONNECTION_RESET'],
			[new Error('net::ERR_CERT_AUTHORITY_INVALID'), 'certificate', 'ERR_CERT_AUTHORITY_INVALID'],
			[new Error('net::ERR_PROXY_CONNECTION_FAILED'), 'proxy', 'ERR_PROXY_CONNECTION_FAILED'],
			[new Error('net::ERR_ABORTED'), 'cancelled', 'ERR_ABORTED'],
			[new Error('net::ERR_CONNECTION_RESET_SECRET'), 'other', undefined],
			[new Error('net::ERR_SECRET_COOKIE'), 'other', undefined],
		] as const) {
			const factory = (() => {
				const req = Object.assign(new EventEmitter(), { abort() { }, setHeader() { }, end() { throw error; } });
				return req as unknown as Electron.ClientRequest;
			}) as typeof import('electron').net.request;
			await assert.rejects(createLanqiaoTransport({} as Electron.Session, factory).request({ kind: 'account' }, new AbortController().signal), value => {
				assert.ok(value instanceof LanqiaoRequestError);
				assert.strictEqual(value.failure, failure);
				assert.strictEqual(value.networkCode, code);
				assert.strictEqual(value.dispatchReached, true);
				assert.doesNotMatch(value.message + JSON.stringify(value), /secret/i);
				return true;
			});
		}
	});
	test('a 503 with a cooldown or verification header stops without a retryable status', async () => {
		for (const header of ['retry-after', 'cf-mitigated']) {
			const factory = (() => {
				const req = Object.assign(new EventEmitter(), { abort() { }, setHeader() { }, end() {
					req.emit('response', Object.assign(new EventEmitter(), { statusCode: 503, headers: { [header]: ['SECRET'] } }));
				} });
				return req as unknown as Electron.ClientRequest;
			}) as typeof import('electron').net.request;
			await assert.rejects(createLanqiaoTransport({} as Electron.Session, factory).request({ kind: 'account' }, new AbortController().signal), error => {
				assert.ok(error instanceof LanqiaoRequestError);
				assert.strictEqual(error.failure, 'blocked');
				assert.strictEqual(error.responseStatus, 503);
				assert.doesNotMatch(JSON.stringify(error), /SECRET/);
				return true;
			});
		}
	});
	test('one source dispatch uses bound Session, manual redirects and original body', async () => {
		let calls = 0, sent = '', target: Electron.ClientRequestConstructorOptions | undefined;
		const session = {} as Electron.Session;
		const factory = ((options: Electron.ClientRequestConstructorOptions) => {
			target = options; calls++;
			const req = new EventEmitter() as EventEmitter & { end(body: string): void; abort(): void; setHeader(): void };
			req.setHeader = () => { }; req.abort = () => { };
			req.end = body => { sent = body; queueMicrotask(() => req.emit('redirect', 307, 'POST', 'https://evil.example')); };
			return req as unknown as Electron.ClientRequest;
		}) as typeof import('electron').net.request;
		const value = await createLanqiaoTransport(session, factory).request({ kind: 'source', problem, source: 'int main(){}\n', language: 'cpp' }, new AbortController().signal);
		assert.strictEqual(value.status, 307); assert.strictEqual(calls, 1);
		assert.strictEqual(target?.session, session); assert.strictEqual(target?.useSessionCookies, true); assert.strictEqual(target?.redirect, 'manual');
		assert.strictEqual(target?.url, 'https://www.lanqiao.cn/api/v2/problems/254/submit/');
		assert.deepStrictEqual(JSON.parse(sent), { language: 'cpp', submit_content: 'int main(){}\n', judge_client: 2, is_submit: true });
	});
	test('foreign targets, malformed operations and cancelled reads never reach native request', async () => {
		let calls = 0;
		const factory = (() => { calls++; throw new Error('unexpected-dispatch'); }) as typeof import('electron').net.request;
		const transport = createLanqiaoTransport({} as Electron.Session, factory);
		await assert.rejects(transport.request({ kind: 'catalogue-asset', url: 'https://evil.example/1111111.js' }, new AbortController().signal));
		await assert.rejects(transport.request({ kind: 'problem', problem: { ...problem, url: problem.url + '?contest_id=1' } }, new AbortController().signal));
		const stopped = new AbortController(); stopped.abort();
		await assert.rejects(transport.request({ kind: 'account' }, stopped.signal));
		assert.strictEqual(calls, 0);
	});
});
