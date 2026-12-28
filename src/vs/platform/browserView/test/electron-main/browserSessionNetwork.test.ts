/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { session } from 'electron';
import type { AddressInfo } from 'net';
import { DeferredPromise } from '../../../../base/common/async.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { BrowserSessionNetwork } from '../../electron-main/browserSessionNetwork.js';
import { fetchSubmissionPage } from '../../electron-main/ojSubmissionRead.js';

const cancelled = { kind: 'not-sent', reason: 'cancelled' } as const;

function recordingNetwork(onStep?: (step: string) => Promise<void>) {
	const calls: string[] = [];
	const record = async (step: string) => {
		calls.push(step);
		await onStep?.(step);
	};
	return {
		calls,
		forceReloadProxyConfig: () => record('proxy'),
		clearHostResolverCache: () => record('dns'),
		closeAllConnections: () => record('connections'),
		clearStorageData: () => record('storage'),
		clearCache: () => record('cache'),
		clearData: () => record('data'),
	};
}

suite('BrowserSessionNetwork', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('submission read recovery rejects writes before dispatch and never retries certificate failures', async () => {
		let calls = 0;
		const session = { fetch: async () => { calls++; throw new Error('net::ERR_CERT_AUTHORITY_INVALID'); } };
		const signal = new AbortController().signal;
		await assert.rejects(fetchSubmissionPage(session, 'https://oj.invalid/', { method: 'POST', signal }), /invalid-submission-read/);
		await assert.rejects(fetchSubmissionPage(session, 'https://oj.invalid/', { body: 'data', signal }), /invalid-submission-read/);
		assert.strictEqual(calls, 0);
		await assert.rejects(fetchSubmissionPage(session, 'https://oj.invalid/', { signal }), /ERR_CERT_AUTHORITY_INVALID/);
		assert.strictEqual(calls, 1);
	});

	test('submission reads keep their isolated proxy on a gateway retry and respect refusals', async () => {
		const { createServer } = await import('http');
		const requests: string[] = [];
		const proxy = createServer((request, response) => {
			requests.push(`${request.method} ${request.url}`);
			if (request.url?.endsWith('/wait')) { response.writeHead(503, { 'Retry-After': '60' }); }
			else if (request.url?.endsWith('/denied')) { response.writeHead(403); }
			else { response.writeHead(requests.length === 1 ? 502 : 200); }
			response.end('fixture');
		});
		const isolated = session.fromPartition(generateUuid());
		try {
			await new Promise<void>((resolve, reject) => proxy.once('error', reject).listen(0, '127.0.0.1', resolve));
			await isolated.setProxy({ mode: 'fixed_servers', proxyRules: `127.0.0.1:${(proxy.address() as AddressInfo).port}` });
			const base = 'http://oj.invalid/';
			for (const [path, status] of [['form', 200], ['wait', 503], ['denied', 403]] as const) {
				const response = await fetchSubmissionPage(isolated, base + path, { signal: AbortSignal.timeout(4000), cache: 'no-store', redirect: 'error' });
				assert.strictEqual(response.status, status);
				await response.text();
			}
			assert.deepStrictEqual(requests, ['form', 'form', 'wait', 'denied'].map(path => `GET ${base}${path}`));
		} finally {
			await isolated.closeAllConnections();
			proxy.close();
		}
	});

	test('only the owning window can end a preparation and closing a window releases only its own preparations', async () => {
		const owner = new BrowserSessionNetwork();
		const network = recordingNetwork();
		const first = owner.begin('global', 1);
		owner.end(2, first);
		owner.end(1, 'unknown');
		assert.strictEqual(await owner.reconnect('global', network), 'submitting');
		const second = owner.begin('global', 2);
		owner.end(1, first);
		owner.end(1, first);
		assert.strictEqual(owner.state('global'), 'submitting');
		owner.begin('global', 1);
		owner.begin('global', 1);
		owner.begin('workspace', 1);
		owner.stop(1);
		assert.strictEqual(owner.state('workspace'), 'ready');
		assert.strictEqual(await owner.reconnect('global', network), 'submitting');
		owner.end(2, second);
		assert.strictEqual(owner.state('global'), 'ready');
		assert.deepStrictEqual(network.calls, []);
	});

	test('reserves before the first network call, rejects competing work without replay and leaves other sessions usable', async () => {
		const owner = new BrowserSessionNetwork();
		const gate = new DeferredPromise<void>();
		const network = recordingNetwork(async step => {
			if (step === 'proxy') {
				assert.strictEqual(owner.state('global'), 'reconnecting');
				await gate.p;
			}
		});
		const reconnect = owner.reconnect('global', network);
		assert.deepStrictEqual(network.calls, ['proxy']);
		assert.throws(() => owner.begin('global', 2), /oj-connect-network-reconnecting/);
		let sends = 0;
		const blocked = await owner.send('global', async () => { sends++; return cancelled; });
		assert.deepStrictEqual(blocked, { kind: 'not-sent', reason: 'oj-connect-network-reconnecting' });
		assert.strictEqual(await owner.reconnect('global', network), 'reconnecting');
		const independent = owner.begin('workspace', 2);
		assert.deepStrictEqual(await owner.send('workspace', async () => cancelled), cancelled);
		owner.end(2, independent);
		assert.strictEqual(await owner.reconnect('workspace', recordingNetwork()), 'completed');
		assert.deepStrictEqual(network.calls, ['proxy']);
		await gate.complete();
		assert.strictEqual(await reconnect, 'completed');
		assert.strictEqual(owner.state('global'), 'ready');
		assert.strictEqual(sends, 0);
		assert.deepStrictEqual(network.calls, ['proxy', 'dns', 'connections']);
	});

	test('cancelling preparations cannot reconnect until the last native send settles', async () => {
		const owner = new BrowserSessionNetwork();
		const network = recordingNetwork();
		const first = owner.begin('global', 1);
		owner.begin('global', 2);
		const gate = new DeferredPromise<void>();
		const pending = owner.send('global', async () => { await gate.p; return cancelled; });
		const other = owner.send('global', async () => cancelled);
		owner.end(1, first);
		owner.stop(2);
		assert.deepStrictEqual(await other, cancelled);
		assert.strictEqual(await owner.reconnect('global', network), 'submitting');
		await gate.complete();
		assert.deepStrictEqual(await pending, cancelled);
		assert.strictEqual(owner.state('global'), 'ready');
		assert.deepStrictEqual(network.calls, []);
		assert.strictEqual(await owner.reconnect('global', network), 'completed');
	});

	test('a native send blocks reentrant reconnect and releases its reservation on failure', async () => {
		const owner = new BrowserSessionNetwork();
		const network = recordingNetwork();
		await assert.rejects(owner.send('global', async () => {
			assert.strictEqual(await owner.reconnect('global', network), 'submitting');
			throw new Error('native send failed');
		}), /native send failed/);
		assert.deepStrictEqual(network.calls, []);
		assert.strictEqual(await owner.reconnect('global', network), 'completed');
	});

	test('each failed network step stops immediately, returns only the phase and unlocks the session', async () => {
		const owner = new BrowserSessionNetwork();
		const steps = ['proxy', 'dns', 'connections'];
		for (const [index, failure] of steps.entries()) {
			const network = recordingNetwork(async step => {
				if (step === failure) { throw new Error('private network details'); }
			});
			assert.strictEqual(await owner.reconnect('global', network), failure);
			assert.deepStrictEqual(network.calls, steps.slice(0, index + 1));
			assert.strictEqual(owner.state('global'), 'ready');
			assert.deepStrictEqual(await owner.send('global', async () => cancelled), cancelled);
		}
	});
});
