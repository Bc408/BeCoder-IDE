/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { CodeforcesSessionClient } from '../../electron-main/codeforcesSessionClient.js';
import { cfProblem, cfForm, cfHeader, cfList, cfRow } from './codeforcesFixtures.js';

// eslint-disable-next-line local/code-ensure-no-disposables-leak-in-test -- Fixture clients are disposed by teardown.
suite('Codeforces Session ownership and confirmation', () => {
	const clients: CodeforcesSessionClient[] = [];
	const signal = () => new AbortController().signal;
	const payload = { source: 'int main(){}\r\n', languageId: '89', fileName: '4_a.cpp' };
	teardown(() => { clients.splice(0).forEach(client => client.dispose()); });
	function fixture(traceFailure = false) {
		const traces: { event: string; details: Record<string, string | number | boolean> }[] = [];
		let posted = 0, sourceReads = 0, owner = 'fixture', after = '', before = '', status = 302, location = 'https://codeforces.com/contest/4/my', responseBody = '', recordSource = payload.source.replace(/\r\n/g, '\n'), formHtml = cfForm, changed!: () => void;
		let onGet: ((url: string) => Promise<void>) | undefined, challenge = false, lostReceipt = false, readFailure = false, nextPage = '', contestRows: string | undefined;
		const listPages = new Map<number, string>();
		let protocol: Record<string, unknown> = {};
		const client = new CodeforcesSessionClient({
			trace: (event, details) => { traces.push({ event, details }); if (traceFailure) { throw new Error('diagnostic sink unavailable'); } },
			onSessionChange: listener => { changed = listener; return { dispose() { } }; }, getSigningCookie: async () => 'fixture-cookie',
			fetch: async (url, init) => {
				await onGet?.(url);
				if (url === 'https://codeforces.com/') { return challenge ? new Response('Just a moment', { status: 403 }) : new Response(cfHeader.replaceAll('fixture</a>', owner + '</a>').replaceAll('/profile/fixture', '/profile/' + owner)); }
				if (url.includes('/submit?')) { return new Response(formHtml); }
				if (url.includes('/my')) {
					const page = Number(/\/page\/(\d+)$/.exec(url)?.[1] ?? 1);
					return new Response((posted && listPages.get(page) || cfList(posted ? after : before, posted ? nextPage : '', contestRows)).replaceAll('/profile/fixture', '/profile/' + owner));
				}
				if (url.endsWith('/data/submitSource')) { sourceReads++; if (readFailure) { throw new Error('offline'); } assert.strictEqual(new URLSearchParams(String(init.body)).has('source'), false); const id = new URLSearchParams(String(init.body)).get('submissionId'); return Response.json({ waiting: 'false', compilationError: 'false', source: recordSource, verdict: '<b>Accepted</b>', href: '/contest/4/submission/' + id, ...protocol }); }
				throw new Error('unexpected fixed request');
			},
			post: async (_url, init) => { posted++; assert.strictEqual(new URLSearchParams(init.body).get('source'), payload.source); after ||= cfRow('21'); if (lostReceipt) { throw new Error('network'); } return { status, location, body: responseBody }; }
		}); clients.push(client);
		return { client, traces, posts: () => posted, reads: () => sourceReads, result: (value: Record<string, unknown>) => { protocol = value; }, owner: (value: string) => { owner = value; }, form: (value: string) => { formHtml = value; }, list: (value: string, prior = '') => { after = value; before = prior; }, contest: (value: string) => { contestRows = value; }, source: (value: string) => { recordSource = value; }, receipt: (code: number, url = location, body = '') => { status = code; location = url; responseBody = body; }, changed: () => changed(), hold: (callback: (url: string) => Promise<void>) => { onGet = callback; }, challenge: (value: boolean) => { challenge = value; }, loseReceipt: () => { lostReceipt = true; }, failRead: (value: boolean) => { readFailure = value; }, pages: (value: string) => { nextPage = value; }, page: (page: number, html: string) => { listPages.set(page, html); } };
	}
	test('account checks distinguish challenges from denials and recover only from verified headers', async () => {
		const traces: Record<string, string | number | boolean>[] = [];
		const responses = [
			new Response('private body', { status: 403, headers: { 'cf-mitigated': 'challenge' } }),
			new Response('private body', { status: 403 }),
			Response.redirect('https://private.invalid/?secret=1'),
			new Response('<title>Just a moment...</title>'),
			new Response('<div>private body</div>'),
			new Response(cfHeader),
			new Response(cfHeader.replaceAll('fixture', 'second')),
			new Response('<div id="header"><a href="/enter">Enter</a><a href="/register">Register</a></div>')
		];
		const client = new CodeforcesSessionClient({
			trace: (event, details) => traces.push({ event, ...details }),
			onSessionChange: () => ({ dispose() { } }), getSigningCookie: async () => undefined,
			fetch: async () => responses.shift()!, post: async () => assert.fail('no submission')
		});
		clients.push(client);
		const unknown = { site: 'codeforces', state: 'unknown' };
		assert.deepStrictEqual(await client.login(signal()), unknown);
		assert.deepStrictEqual(await client.login(signal()), unknown);
		assert.deepStrictEqual(await client.login(signal()), unknown);
		assert.deepStrictEqual(await client.login(signal()), unknown);
		assert.deepStrictEqual(await client.login(signal()), unknown);
		assert.strictEqual((await client.login(signal())).label, 'fixture');
		assert.strictEqual((await client.login(signal())).label, 'second');
		assert.strictEqual((await client.login(signal())).state, 'signed-out');
		assert.deepStrictEqual(traces.filter(t => t.event === 'account-response-rejected').map(t => [t.status, t.redirect, t.challenge]), [[403, false, true], [403, false, false], [302, true, false]]);
		assert.ok(traces.some(t => t.event === 'parse-failed' && t.reason === 'codeforces-account-unknown'));
		assert.doesNotMatch(JSON.stringify(traces), /private|secret|fixture|second/);
	});
	test('only an explicit website challenge allows a manual check to request a browser visit', async () => {
		const responses = [
			new Response('denied', { status: 403 }),
			new Response('checking', { status: 403, headers: { 'cf-mitigated': 'challenge' } }),
			new Response('<title>Just a moment...</title>'),
			new Response('malformed'),
			new Response(cfHeader)
		];
		const client = new CodeforcesSessionClient({
			onSessionChange: () => ({ dispose() { } }), getSigningCookie: async () => undefined,
			fetch: async () => responses.shift()!, post: async () => assert.fail('no submission')
		});
		clients.push(client);
		const unknown = { site: 'codeforces', state: 'unknown' };
		assert.deepStrictEqual(await client.login(signal(), true), unknown);
		assert.deepStrictEqual(await client.login(signal(), true), { ...unknown, needsVerification: true });
		assert.deepStrictEqual(await client.login(signal(), true), { ...unknown, needsVerification: true });
		assert.deepStrictEqual(await client.login(signal(), true), unknown);
		assert.strictEqual((await client.login(signal(), true)).label, 'fixture');
	});
	test('a new client with the same account cannot restore old preparation or attempt permits', async () => {
		const old = fixture(), prepared = await old.client.prepare(cfProblem, signal());
		const result = await old.client.submit(cfProblem, payload, prepared.ownerKey, 'old-process', signal());
		assert.strictEqual(result.kind, 'record'); old.client.dispose();
		const fresh = fixture();
		assert.strictEqual((await fresh.client.login(signal())).state, 'signed-in');
		await assert.rejects(fresh.client.reconcile('old-process', signal()), /attempt-unowned/);
		assert.strictEqual((await fresh.client.submit(cfProblem, payload, prepared.ownerKey, 'old-process', signal())).kind, 'not-sent');
		if (result.kind === 'record') { await assert.rejects(fresh.client.readRecord(result.record, signal())); }
		assert.strictEqual(fresh.posts(), 0);
	});
	test('cancelling during form recovery cannot start a second request', async () => {
		const f = fixture(), controller = new AbortController();
		let reads = 0;
		f.hold(async url => {
			if (url.includes('/submit?')) {
				reads++;
				setImmediate(() => controller.abort());
				throw new Error('net::ERR_CONNECTION_RESET');
			}
		});
		await assert.rejects(f.client.prepare(cfProblem, controller.signal), /codeforces-operation-cancelled/);
		assert.strictEqual(reads, 1); assert.strictEqual(f.posts(), 0);
	});
	test('only transient form GETs recover once and a stable failure stops before posting', async () => {
		for (const persistent of [false, true]) {
			const f = fixture();
			let reads = 0;
			f.hold(async url => {
				if (url.includes('/submit?') && (++reads === 1 || persistent)) { throw new Error('net::ERR_PROXY_CONNECTION_FAILED'); }
			});
			const prepared = f.client.prepare(cfProblem, signal());
			if (persistent) { await assert.rejects(prepared, /ERR_PROXY_CONNECTION_FAILED/); }
			else { assert.strictEqual((await prepared).ownerKey, 'fixture'); }
			assert.strictEqual(reads, 2);
			assert.strictEqual(f.posts(), 0);
		}
	});
	test('a successful form GET is followed by a separate safe parse failure and no source POST', async () => {
		const f = fixture();
		f.form(cfForm + '<script>window._ftaa=secretTokenFromCookie("SECRET")</script>');
		await assert.rejects(f.client.prepare(cfProblem, signal()), /codeforces-nonliteral-token/);
		assert.ok(f.traces.some(value => value.event === 'operation-complete' && value.details.phase === 'submit-form'));
		assert.ok(f.traces.some(value => value.event === 'parse-failed' && value.details.phase === 'submit-form' && value.details.reason === 'codeforces-nonliteral-token'));
		assert.doesNotMatch(JSON.stringify(f.traces), /SECRET|secretTokenFromCookie|fixture-cookie/);
		assert.strictEqual(f.posts(), 0);
	});
	for (const unavailable of ['submit-form', 'submission-list'] as const) {
		test('preparation reports confirmed logout after an earlier ' + unavailable + ' transport failure', async () => {
			let posts = 0;
			const client = new CodeforcesSessionClient({
				onSessionChange: () => ({ dispose() { } }), getSigningCookie: async () => undefined,
				fetch: async url => {
					if (url === 'https://codeforces.com/') { return new Response(cfHeader); }
					if (url.includes('/submit?') === (unavailable === 'submit-form')) { throw new Error('offline'); }
					await new Promise<void>(resolve => setImmediate(resolve));
					return new Response('<html><body><div id="header"><a href="/enter">Enter</a><a href="/register">Register</a></div></body></html>');
				},
				post: async () => { posts++; return { status: 500, body: '' }; }
			}); clients.push(client);
			assert.strictEqual((await client.login(signal())).state, 'signed-in');
			await assert.rejects(client.prepare(cfProblem, signal()), { message: 'codeforces-login-required' });
			assert.strictEqual((await client.submit(cfProblem, payload, 'fixture', 'logged-out', signal())).kind, 'not-sent');
			assert.strictEqual(posts, 0);
		});
	}
	test('preparation keeps transport and verification failures distinct from confirmed logout', async () => {
		for (const [html, message] of [['<title>Just a moment...</title>', 'codeforces-browser-verification-required'], ['<html><body>Unknown website response</body></html>', 'codeforces-account-unknown']] as const) {
			const f = fixture(); f.form(html);
			await assert.rejects(f.client.prepare(cfProblem, signal()), { message });
			assert.strictEqual(f.posts(), 0);
		}
		const f = fixture(); f.hold(async () => { throw new Error('offline'); });
		await assert.rejects(f.client.prepare(cfProblem, signal()), { message: 'offline' });
		assert.strictEqual(f.posts(), 0);
	});
	for (const cause of ['caller', 'session'] as const) {
		test('late logout evidence from a ' + cause + '-cancelled preparation cannot replace cancellation', async () => {
			let entered!: () => void, release!: (response: Response) => void, changed!: () => void, identities = 0;
			const started = new Promise<void>(resolve => { entered = resolve; });
			const held = new Promise<Response>(resolve => { release = resolve; });
			const client = new CodeforcesSessionClient({
				onSessionChange: listener => { changed = listener; return { dispose() { } }; }, onIdentityChange: () => { identities++; },
				getSigningCookie: async () => undefined, post: async () => { assert.fail('cancelled preparation cannot send source'); },
				fetch: async url => {
					if (url === 'https://codeforces.com/') { return new Response(cfHeader); }
					if (url.includes('/submit?')) { entered(); return held; }
					throw new Error('offline');
				}
			}); clients.push(client);
			await client.login(signal());
			const controller = new AbortController();
			const rejected = assert.rejects(client.prepare(cfProblem, controller.signal), { message: cause === 'caller' ? 'codeforces-operation-cancelled' : 'codeforces-session-changed' });
			await started;
			if (cause === 'caller') { controller.abort(); } else { changed(); }
			release(new Response('<html><body><div id="header"><a href="/enter">Enter</a><a href="/register">Register</a></div></body></html>'));
			await rejected;
			assert.strictEqual(identities, 0, 'obsolete login evidence cannot publish an identity change');
		});
	}
	test('reads only current C/C++ form options without preparing a submission or reading account history', async () => {
		const f = fixture(), requests: string[] = [];
		f.hold(async url => { requests.push(url); });
		assert.deepStrictEqual(await f.client.readLanguages(cfProblem, signal()), [
			{ id: '89', label: 'GNU G++20 13.2 (64 bit, winlibs)', family: 'cpp' },
			{ id: '43', label: 'GNU GCC C11 5.1.0', family: 'c' }
		]);
		assert.deepStrictEqual(requests, ['https://codeforces.com/contest/4/submit?problemIndex=A']);
		assert.strictEqual(f.posts(), 0); assert.strictEqual(f.reads(), 0);
		assert.deepStrictEqual(await f.client.submit(cfProblem, payload, 'fixture', 'catalog-is-readonly', signal()), { kind: 'not-sent', reason: 'codeforces-session-changed' });
		assert.strictEqual(f.posts(), 0, 'reading the catalogue must not create a source-send permit');
	});
	test('readonly language options reject cancellation, invalidation and changed account generations', async () => {
		for (const cause of ['caller', 'session', 'dispose', 'identity'] as const) {
			const f = fixture(), controller = new AbortController();
			await f.client.readLanguages(cfProblem, signal());
			if (cause === 'identity') {
				f.form(cfForm.replaceAll('/profile/fixture', '/profile/other').replace('fixture</a>', 'other</a>'));
				await assert.rejects(f.client.readLanguages(cfProblem, signal()), /codeforces-session-changed/);
			} else {
				let entered!: () => void, release!: () => void;
				const started = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
				f.hold(async () => { entered(); await held; });
				const rejected = assert.rejects(f.client.readLanguages(cfProblem, controller.signal));
				await started;
				if (cause === 'caller') { controller.abort(); }
				else if (cause === 'session') { f.changed(); }
				else { f.client.dispose(); }
				await rejected; release();
			}
			assert.strictEqual(f.posts(), 0);
		}
	});
	test('readonly language options report actual login and unavailable form failures without inventing options', async () => {
		const f = fixture();
		f.form('<html><body><div id="header"><a href="/enter">Enter</a><a href="/register">Register</a></div></body></html>');
		await assert.rejects(f.client.readLanguages(cfProblem, signal()), /codeforces-login-required/);
		f.form('<title>Just a moment...</title>');
		await assert.rejects(f.client.readLanguages(cfProblem, signal()));
		assert.strictEqual(f.posts(), 0);
	});
	test('readonly catalogues tolerate normal fallback token scripts without creating a submission permit', async () => {
		const f = fixture();
		f.form(cfForm.replace('</script>', `if (!window._ftaa) { window._ftaa = initialize(); } if (!window._bfaa) { window._bfaa = fallback; }</script>`));
		assert.strictEqual((await f.client.readLanguages(cfProblem, signal())).length, 2);
		assert.strictEqual((await f.client.submit(cfProblem, payload, 'fixture', 'fallback-readonly', signal())).kind, 'not-sent');
		assert.strictEqual(f.posts(), 0);
	});
	test('native failures expose only fixed safe diagnostics instead of account URLs or raw error messages', async () => {
		for (const [message, failureClass] of [
			['net::ERR_CONNECTION_RESET at https://private.invalid/?secret=value', 'net::ERR_CONNECTION_RESET'],
			['Redirect was cancelled for https://private.invalid/?secret=value', 'redirect-cancelled'],
			['private account and error body', 'request-failed']
		]) {
			const f = fixture(); f.hold(async () => { throw new Error(message); });
			await assert.rejects(f.client.readLanguages(cfProblem, signal()));
			assert.strictEqual(f.traces.find(value => value.event === 'operation-failed')?.details.failureClass, failureClass);
			assert.doesNotMatch(JSON.stringify(f.traces), /private|secret|https:\/\//);
		}
	});
	const pendingRow = cfRow('21').replace('<td>Accepted</td>', '<td waiting="true">Running on test 1</td>').replace('15 ms', '0 ms').replace('256 KB', '0 KB');
	const terminalRow = cfRow('21').replace('15 ms', '937 ms').replace('256 KB', '16 KB');
	test('unchanged verified waiting rows reduce detail reads and back off until progress or release', async () => {
		const f = fixture(); f.list(pendingRow); f.result({ waiting: 'true', verdict: 'Running on test 1' });
		const form = await f.client.prepare(cfProblem, signal()), receipt = await f.client.submit(cfProblem, payload, form.ownerKey, 'slow', signal());
		if (receipt.kind !== 'record') { assert.fail('expected record'); }
		const read = () => f.client.readRecord(receipt.record, signal());
		const delays = [];
		for (let i = 0; i < 6; i++) { delays.push((await read()).pollAfterMs); }
		assert.deepStrictEqual(delays, [2000, 2000, 4000, 4000, 6000, 6000]);
		assert.strictEqual(f.reads(), 3, 'refresh detail periodically even with a stale list');
		f.list(pendingRow.replace('test 1', 'test 2')); f.result({ waiting: 'true', verdict: 'Running on test 2', 'verdict#1': 'OK' });
		const next = await read(); assert.strictEqual(next.rawStatus, 'Running on test 2'); assert.strictEqual(next.pollAfterMs, 2000);
		assert.strictEqual(next.groups?.[0].rows[0][1], 'OK'); assert.strictEqual(f.reads(), 4);
		await read(); f.client.releaseRecord(receipt.record);
		assert.strictEqual((await read()).pollAfterMs, 2000); assert.strictEqual(f.reads(), 6);
		await read(); f.list(terminalRow); f.result({ verdict: 'Accepted' });
		assert.strictEqual((await read()).phase, 'finished'); assert.strictEqual(f.posts(), 1);
	});
	test('form and list distinguish access failures, verification and redirects without leaking responses', async () => {
		for (const [status, challenge, message] of [[403, false, 'codeforces-access-denied'], [429, false, 'codeforces-rate-limited'], [403, true, 'codeforces-browser-verification-required'], [302, false, 'codeforces-redirect']] as const) {
			const traces: Record<string, unknown>[] = [];
			let calls = 0;
			const client = new CodeforcesSessionClient({
				onSessionChange: () => ({ dispose() { } }), getSigningCookie: async () => undefined,
				trace: (event, details) => traces.push({ event, ...details }), post: async () => assert.fail('no submission'),
				fetch: async () => { calls++; return new Response('private body', { status, headers: challenge ? { 'cf-mitigated': 'challenge' } : {} }); }
			}); clients.push(client);
			await assert.rejects(client.prepare(cfProblem, signal()), { message });
			assert.strictEqual(calls, 2);
			assert.deepStrictEqual(traces.filter(t => t.status === status).map(t => t.phase).sort(), ['submission-list', 'submit-form']);
			assert.doesNotMatch(JSON.stringify(traces), /private|https:|fixture/);
		}
		const f = fixture(); f.hold(async () => { throw new Error('Redirect was cancelled for https://private.invalid'); });
		await assert.rejects(f.client.prepare(cfProblem, signal()), { message: 'codeforces-redirect' });
	});
	test('a list redirect is not hidden by a concurrent form transport failure', async () => {
		const f = fixture();
		f.hold(async url => { throw new Error(url.includes('/my') ? 'Redirect was cancelled' : 'offline'); });
		await assert.rejects(f.client.prepare(cfProblem, signal()), { message: 'codeforces-redirect' });
		assert.strictEqual(f.posts(), 0);
	});
	test('an access refusal after dispatch remains unconfirmed and never posts again', async () => {
		const f = fixture(); f.receipt(429);
		const form = await f.client.prepare(cfProblem, signal()), result = await f.client.submit(cfProblem, payload, form.ownerKey, 'limited', signal());
		if (result.kind !== 'unconfirmed') { assert.fail('cannot assume rejection'); }
		assert.strictEqual(result.message, 'codeforces-rate-limited'); assert.strictEqual(f.reads(), 0); assert.strictEqual(f.posts(), 1);
	});
	test('retains testcase peak memory through cached and fresh record reads without resending', async () => {
		const f = fixture(); f.list(terminalRow.replace('16 KB', '0 KB'));
		f.result({ 'verdict#1': 'OK', 'memoryConsumed#1': 20480, 'verdict#2': 'OK', 'memoryConsumed#2': 4096 });
		const form = await f.client.prepare(cfProblem, signal()), outcome = await f.client.submit(cfProblem, payload, form.ownerKey, 'testcase-memory', signal());
		if (outcome.kind !== 'record') { assert.fail('formal receipt required'); }
		for (let read = 0; read < 2; read++) {
			const value = await f.client.readRecord(outcome.record, signal());
			assert.strictEqual(value.memory, '20480 B'); assert.strictEqual(value.time, '937 ms');
			assert.strictEqual(value.sourceVerification, 'matched'); assert.strictEqual(f.posts(), 1);
		}
	});
	test('retains testcase peak memory when the terminal list stays pending or its refresh fails', async () => {
		for (const offline of [false, true]) {
			const f = fixture(); f.list(pendingRow);
			f.result({ 'verdict#1': 'OK', 'memoryConsumed#1': 20480 });
			const form = await f.client.prepare(cfProblem, signal()), outcome = await f.client.submit(cfProblem, payload, form.ownerKey, 'stale-memory', signal());
			if (outcome.kind !== 'record') { assert.fail('formal receipt required'); }
			let lists = 0; f.hold(async url => { if (url.endsWith('/my') && ++lists === 2 && offline) { throw new Error('offline'); } });
			const value = await f.client.readRecord(outcome.record, signal());
			assert.strictEqual(value.memory, '20480 B'); assert.strictEqual(value.time, undefined);
			assert.strictEqual(lists, 2); assert.strictEqual(f.posts(), 1);
		}
	});
	test('refreshes the initial confirmed result resources from the newly read terminal list', async () => {
		const f = fixture(); f.list(pendingRow);
		const form = await f.client.prepare(cfProblem, signal()), outcome = await f.client.submit(cfProblem, payload, form.ownerKey, 'initial-resources', signal());
		assert.strictEqual(outcome.kind, 'record'); if (outcome.kind !== 'record') { return; }
		f.list(terminalRow);
		const value = await f.client.readRecord(outcome.record, signal());
		assert.strictEqual(value.time, '937 ms'); assert.strictEqual(value.memory, '16 KB');
		assert.strictEqual(f.posts(), 1); assert.strictEqual(f.reads(), 1);
	});
	test('rereads the same record list once when the detail reaches terminal after a waiting list', async () => {
		const f = fixture(); f.list(pendingRow); f.result({ waiting: 'true', verdict: 'Running on test 1' });
		const form = await f.client.prepare(cfProblem, signal()), outcome = await f.client.submit(cfProblem, payload, form.ownerKey, 'terminal-resources', signal());
		assert.strictEqual(outcome.kind, 'record'); if (outcome.kind !== 'record') { return; }
		assert.strictEqual((await f.client.readRecord(outcome.record, signal())).phase, 'judging');
		f.result({ waiting: 'false', verdict: 'Accepted' }); let listReads = 0;
		f.hold(async url => { if (url.endsWith('/my')) { listReads++; } if (url.endsWith('/data/submitSource')) { f.list(terminalRow); } });
		const value = await f.client.readRecord(outcome.record, signal());
		assert.strictEqual(value.phase, 'finished'); assert.strictEqual(value.time, '937 ms'); assert.strictEqual(value.memory, '16 KB');
		assert.strictEqual(listReads, 2); assert.strictEqual(f.posts(), 1); assert.strictEqual(value.sourceVerification, 'matched');
	});
	test('preserves the final verdict and omits resources when the final list remains stale or fails', async () => {
		for (const offline of [false, true]) {
			const f = fixture(); f.list(pendingRow);
			const form = await f.client.prepare(cfProblem, signal()), outcome = await f.client.submit(cfProblem, payload, form.ownerKey, 'missing-resources', signal());
			assert.strictEqual(outcome.kind, 'record'); if (outcome.kind !== 'record') { return; }
			let lists = 0; f.hold(async url => { if (url.endsWith('/my') && ++lists === 2 && offline) { throw new Error('offline'); } });
			const value = await f.client.readRecord(outcome.record, signal());
			assert.strictEqual(value.phase, 'finished'); assert.strictEqual(value.time, undefined); assert.strictEqual(value.memory, undefined);
			assert.strictEqual(f.posts(), 1); assert.ok(lists <= 2, 'resource reads cannot loop');
		}
	});
	test('resource refresh cannot swallow cancellation or account changes', async () => {
		for (const cause of ['caller', 'session', 'identity', 'logout'] as const) {
			const f = fixture(); f.list(pendingRow);
			const form = await f.client.prepare(cfProblem, signal()), outcome = await f.client.submit(cfProblem, payload, form.ownerKey, 'resource-boundary', signal());
			if (outcome.kind !== 'record') { assert.fail('formal receipt required'); }
			const controller = new AbortController(); let lists = 0;
			f.hold(async url => {
				if (!url.endsWith('/my') || ++lists !== 2) { return; }
				if (cause === 'caller') { controller.abort(); }
				else if (cause === 'session') { f.changed(); }
				else if (cause === 'identity') { f.owner('other'); }
				else { f.page(1, cfList(pendingRow).replace(cfHeader, '<div id="header"><a href="/enter">Enter</a><a href="/register">Register</a></div>')); }
			});
			await assert.rejects(f.client.readRecord(outcome.record, controller.signal));
			assert.strictEqual(f.posts(), 1); assert.strictEqual(lists, 2);
		}
	});
	const duplicateError = '<span class="error for__source">You have submitted exactly the same code before</span>';
	const duplicateBody = cfForm.replace('<textarea name="source"></textarea>', '<textarea name="source">int main(){}</textarea>' + duplicateError);
	test('an explicit duplicate rejection ends the attempt without selecting an old AC or offering reconciliation', async () => {
		const f = fixture(); f.list(cfRow('20'), cfRow('20')); f.receipt(200, '', duplicateBody);
		const form = await f.client.prepare(cfProblem, signal());
		assert.deepStrictEqual(await f.client.submit(cfProblem, payload, form.ownerKey, 'duplicate', signal()), { kind: 'rejected', reason: 'codeforces-duplicate-source' });
		assert.strictEqual(f.posts(), 1); assert.strictEqual(f.reads(), 0);
		await assert.rejects(f.client.reconcile('duplicate', signal()), /attempt-unowned/);
		const diagnostic = f.traces.find(value => value.event === 'submit-response');
		assert.deepStrictEqual(diagnostic?.details, { status: 200, category: 'duplicate-source' });
		assert.ok(!JSON.stringify(f.traces).includes('int main'));
		f.receipt(302, 'https://codeforces.com/contest/4/my');
		const next = await f.client.prepare(cfProblem, signal());
		f.list(cfRow('21'));
		assert.strictEqual((await f.client.submit(cfProblem, payload, next.ownerKey, 'next', signal())).kind, 'record', 'rejection releases the sending lock');
		assert.strictEqual(f.posts(), 2);
	});
	test('unknown, incomplete, foreign or quoted duplicate errors stay unconfirmed and never resend', async () => {
		for (const [status, body] of [
			[403, duplicateBody], [200, cfForm], [200, duplicateBody.replace('</html>', '')],
			[200, duplicateBody.replace('/profile/fixture', '/profile/other')],
			[200, duplicateBody.replace('/contest/4/submit?', '/contest/5/submit?')],
			[200, duplicateBody.replace('value="A" selected', 'value="B" selected')],
			[200, cfForm.replace('<textarea name="source"></textarea>', '<textarea name="source">' + duplicateError + '</textarea>')],
			[200, cfForm.replace('</body>', duplicateError + '</body>')],
			[200, duplicateBody.replace('You have submitted exactly the same code before', 'Unknown error')]
		] as const) {
			const f = fixture(); f.receipt(status, '', body);
			const form = await f.client.prepare(cfProblem, signal());
			assert.strictEqual((await f.client.submit(cfProblem, payload, form.ownerKey, 'unknown', signal())).kind, 'unconfirmed');
			assert.strictEqual((await f.client.reconcile('unknown', signal())).kind, 'record');
			assert.strictEqual(f.posts(), 1);
		}
	});
	for (const cause of ['session', 'dispose', 'caller'] as const) {
		test('reports ' + cause + ' cancellation separately while preparation GETs are pending', async () => {
			const f = fixture(), controller = new AbortController();
			let entered = 0, start!: () => void, release!: () => void;
			const started = new Promise<void>(resolve => { start = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
			f.hold(async () => { if (++entered === 2) { start(); } await held; });
			const pending = f.client.prepare(cfProblem, controller.signal);
			const expected = cause === 'session' ? 'codeforces-session-changed' : cause === 'dispose' ? 'codeforces-session-stopped' : 'codeforces-operation-cancelled';
			const rejected = assert.rejects(pending, { message: expected });
			await started;
			if (cause === 'session') { f.changed(); } else if (cause === 'dispose') { f.client.dispose(); } else { controller.abort(new Error('private caller details')); }
			try {
				await rejected;
				const failures = f.traces.filter(value => value.event === 'operation-failed');
				assert.deepStrictEqual(failures.map(value => value.details.phase).sort(), ['submission-list', 'submit-form']);
				assert.ok(failures.every(value => value.details.reason === expected));
				assert.strictEqual(f.posts(), 0);
				assert.ok(!JSON.stringify(f.traces).includes('private caller details'));
			} finally { release(); }
		});
	}
	test('a failing diagnostic sink cannot change submission, invalidation or disposal', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }), f = fixture(true);
		let release!: () => void;
		try {
			const form = await f.client.prepare(cfProblem, signal());
			assert.strictEqual((await f.client.submit(cfProblem, payload, form.ownerKey, 'trace-failure', signal())).kind, 'record');
			assert.strictEqual(f.posts(), 1);
			let entered = 0, start!: () => void;
			const started = new Promise<void>(resolve => { start = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
			f.hold(async () => { if (++entered === 2) { start(); } await held; });
			const rejected = assert.rejects(f.client.prepare(cfProblem, signal()), { message: 'codeforces-session-changed' });
			await started; f.changed(); await rejected;
			assert.strictEqual(clock.countTimers(), 0);
			assert.doesNotThrow(() => f.client.dispose());
		} finally { release?.(); try { f.client.dispose(); } finally { clock.restore(); } }
	});
	test('reports a bounded network timeout instead of a user cancellation', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }), f = fixture();
		let release!: () => void;
		const held = new Promise<void>(resolve => { release = resolve; });
		f.hold(async () => held);
		try {
			let settled = false;
			const rejected = assert.rejects(f.client.prepare(cfProblem, signal()), { message: 'codeforces-request-timeout' }).then(() => { settled = true; });
			await clock.tickAsync(14999); assert.strictEqual(settled, false);
			await clock.tickAsync(1); await rejected;
			assert.strictEqual(f.posts(), 0);
			assert.ok(f.traces.some(value => value.event === 'operation-failed' && value.details.reason === 'codeforces-request-timeout'));
		} finally { release(); clock.restore(); }
	});
	test('traces the native request phases without source, account or form secrets', async () => {
		const f = fixture(), form = await f.client.prepare(cfProblem, signal());
		assert.strictEqual((await f.client.submit(cfProblem, payload, form.ownerKey, 'trace', signal())).kind, 'record');
		const phases = new Set(f.traces.filter(value => value.event === 'operation-start').map(value => value.details.phase));
		assert.deepStrictEqual([...phases].sort(), ['account', 'source-post', 'submission-list', 'submission-source', 'submit-form']);
		const serialized = JSON.stringify(f.traces);
		for (const secret of [payload.source.trim(), 'fixture-cookie', 'fixture-csrf', 'fixture-ftaa', 'fixture-bfaa', '/profile/fixture', 'csrf_token=']) { assert.ok(!serialized.includes(secret), 'native diagnostics must omit credentials and source'); }
		assert.ok(f.traces.filter(value => value.event === 'operation-complete').every(value => typeof value.details.elapsedMs === 'number'));
	});
	test('prepares, reconciles and reads results when CF also renders contest history', async () => {
		const f = fixture(); f.contest(cfRow('20')); f.list(cfRow('21'));
		const prepared = await f.client.prepare(cfProblem, signal()); f.loseReceipt();
		assert.strictEqual((await f.client.submit(cfProblem, payload, prepared.ownerKey, 'two-tables', signal())).kind, 'unconfirmed');
		const outcome = await f.client.reconcile('two-tables', signal());
		assert.strictEqual(outcome.kind, 'record'); assert.strictEqual(f.posts(), 1); assert.strictEqual(f.reads(), 1);
		if (outcome.kind === 'record') {
			assert.strictEqual(outcome.record.id, '21');
			assert.strictEqual((await f.client.readRecord(outcome.record, signal())).sourceVerification, 'matched');
		}
	});
	test('confirms GCC 14 msys2 submissions instead of leaving an accepted source unconfirmed', async () => {
		const f = fixture();
		f.form(cfForm.replace('GNU G++20 13.2 (64 bit, winlibs)', 'GNU G++23 14.2 (64 bit, msys2)'));
		f.list(cfRow('21', 'C++23 (GCC 14-64, msys2)'));
		const prepared = await f.client.prepare(cfProblem, signal());
		const result = await f.client.submit(cfProblem, payload, prepared.ownerKey, 'msys2', signal());
		assert.strictEqual(result.kind, 'record');
		assert.strictEqual(f.posts(), 1);
		assert.strictEqual(f.reads(), 1);
		if (result.kind === 'record') { assert.strictEqual((await f.client.readRecord(result.record, signal())).sourceVerification, 'matched'); }
	});
	test('old contest history cannot hide another exact source match on the next practice page', async () => {
		const f = fixture(); f.contest(cfRow('20'));
		f.page(1, cfList(cfRow('23'), '<a href="/contest/4/my/page/2">2</a>', cfRow('20')));
		f.page(2, cfList(cfRow('22'), '', cfRow('20')));
		const form = await f.client.prepare(cfProblem, signal());
		assert.strictEqual((await f.client.submit(cfProblem, payload, form.ownerKey, 'two-table-ambiguity', signal())).kind, 'unconfirmed');
		assert.strictEqual(f.reads(), 2, 'both new matching submissions must be checked');
		assert.strictEqual(f.posts(), 1);
	});
	test('finds the unique new receipt beyond an independently old contest table', async () => {
		const f = fixture(); f.contest(cfRow('20'));
		f.page(1, cfList(cfRow('23').replace('/problem/A', '/problem/B'), '<a href="/contest/4/my/page/2">2</a>', cfRow('20')));
		f.page(2, cfList(cfRow('22'), '', cfRow('20')));
		const form = await f.client.prepare(cfProblem, signal());
		const outcome = await f.client.submit(cfProblem, payload, form.ownerKey, 'two-table-next-page', signal());
		assert.strictEqual(outcome.kind, 'record');
		if (outcome.kind === 'record') { assert.strictEqual(outcome.record.id, '22'); }
		assert.strictEqual(f.posts(), 1); assert.strictEqual(f.reads(), 1);
	});
	test('stops at the source boundary once every table has reached old history', async () => {
		const f = fixture(); f.contest(cfRow('20'));
		f.page(1, cfList(cfRow('23') + cfRow('19'), '<a href="/contest/4/my/page/2">2</a>', cfRow('20')));
		f.hold(async url => { assert.ok(!url.endsWith('/page/2'), 'older pages do not need another request'); });
		const form = await f.client.prepare(cfProblem, signal());
		const outcome = await f.client.submit(cfProblem, payload, form.ownerKey, 'two-table-boundary', signal());
		assert.strictEqual(outcome.kind, 'record');
		if (outcome.kind === 'record') { assert.strictEqual(outcome.record.id, '23'); }
		assert.strictEqual(f.posts(), 1); assert.strictEqual(f.reads(), 1);
	});
	test('accepts genuine empty history, confirms exact CRLF source and reuses initial result', async () => {
		const f = fixture(), form = await f.client.prepare(cfProblem, signal());
		const result = await f.client.submit(cfProblem, payload, form.ownerKey, 'one', signal());
		assert.strictEqual(result.kind, 'record'); assert.strictEqual(f.posts(), 1); assert.strictEqual(f.reads(), 1);
		if (result.kind === 'record') { const snapshot = await f.client.readRecord(result.record, signal()); assert.strictEqual(snapshot.rawStatus, 'Accepted'); assert.strictEqual(snapshot.sourceVerification, 'matched'); assert.strictEqual(snapshot.owner, undefined); assert.strictEqual(snapshot.codeLength, undefined); assert.strictEqual(f.reads(), 1); }
		assert.strictEqual((await f.client.submit(cfProblem, payload, form.ownerKey, 'again', signal())).kind, 'not-sent'); assert.strictEqual(f.posts(), 1);
	});
	test('excludes old records and never selects one of multiple exact same-source candidates', async () => {
		const f = fixture(); f.list(cfRow('23') + cfRow('22') + cfRow('20'), cfRow('20'));
		const form = await f.client.prepare(cfProblem, signal()), result = await f.client.submit(cfProblem, payload, form.ownerKey, 'ambiguous', signal());
		assert.strictEqual(result.kind, 'unconfirmed'); assert.strictEqual(f.reads(), 2);
		const again = await f.client.reconcile('ambiguous', signal()); assert.strictEqual(again.kind, 'unconfirmed'); assert.strictEqual(f.posts(), 1);
	});
	test('source mismatch and unknown redirect cannot report record or trigger resend', async () => {
		for (const mode of ['source', '307', '308', 'foreign']) {
			const f = fixture(); if (mode === 'source') { f.source('int main() {}\n'); } else { f.receipt(mode === 'foreign' ? 302 : Number(mode), mode === 'foreign' ? 'https://evil.invalid/' : undefined); }
			const form = await f.client.prepare(cfProblem, signal());
			const result = await f.client.submit(cfProblem, payload, form.ownerKey, mode, signal());
			if (result.kind !== 'unconfirmed') { assert.fail('cannot confirm this receipt'); }
			assert.strictEqual(result.message, mode === 'source' ? 'codeforces-receipt-unconfirmed' : 'codeforces-redirect');
			assert.strictEqual(f.posts(), 1);
		}
	});
	test('account change, cancellation and late preparation never dispatch', async () => {
		const f = fixture(), form = await f.client.prepare(cfProblem, signal()); f.owner('other');
		assert.strictEqual((await f.client.submit(cfProblem, payload, form.ownerKey, 'changed', signal())).kind, 'not-sent'); assert.strictEqual(f.posts(), 0);
		const g = fixture(), controller = new AbortController(); let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
		g.hold(async () => held); const pending = g.client.prepare(cfProblem, controller.signal); controller.abort(); release(); await assert.rejects(pending); assert.strictEqual(g.posts(), 0);
	});
	test('retains identity on challenges and invalidates explicit session changes', async () => {
		const f = fixture(), form = await f.client.prepare(cfProblem, signal()); f.challenge(true); assert.strictEqual((await f.client.login(signal())).state, 'unknown'); f.challenge(false);
		assert.strictEqual((await f.client.submit(cfProblem, payload, form.ownerKey, 'after-challenge', signal())).kind, 'record');
		const again = await f.client.prepare(cfProblem, signal()); f.changed();
		assert.strictEqual((await f.client.submit(cfProblem, payload, again.ownerKey, 'changed', signal())).kind, 'not-sent'); assert.strictEqual(f.posts(), 1);
	});
	test('lost receipt or failed confirmation can only be reconciled through reads', async () => {
		for (const mode of ['receipt', 'read']) {
			const f = fixture(), form = await f.client.prepare(cfProblem, signal()); if (mode === 'receipt') { f.loseReceipt(); } else { f.failRead(true); }
			assert.strictEqual((await f.client.submit(cfProblem, payload, form.ownerKey, mode, signal())).kind, 'unconfirmed'); f.failRead(false);
			assert.strictEqual((await f.client.reconcile(mode, signal())).kind, 'record'); assert.strictEqual(f.posts(), 1);
		}
	});
	test('bounded pagination never chooses a candidate while unseen rows remain', async () => {
		const f = fixture(); f.list(cfRow('21')); f.pages('<a href="/contest/4/my/page/9">9</a>');
		const form = await f.client.prepare(cfProblem, signal()); assert.strictEqual((await f.client.submit(cfProblem, payload, form.ownerKey, 'pages', signal())).kind, 'unconfirmed'); assert.strictEqual(f.reads(), 0); assert.strictEqual(f.posts(), 1);
	});
	test('current account is verified before returning even a cached initial result', async () => {
		const f = fixture(), form = await f.client.prepare(cfProblem, signal()), result = await f.client.submit(cfProblem, payload, form.ownerKey, 'cached', signal());
		assert.strictEqual(result.kind, 'record'); f.owner('other');
		if (result.kind === 'record') { await assert.rejects(f.client.readRecord(result.record, signal()), /session/); }
	});
	test('later results retain official metadata and use refreshed terminal resources', async () => {
		const f = fixture(), form = await f.client.prepare(cfProblem, signal()), result = await f.client.submit(cfProblem, payload, form.ownerKey, 'metadata', signal());
		if (result.kind !== 'record') { assert.fail('formal receipt required'); }
		await f.client.readRecord(result.record, signal()); f.list(cfRow('21').replace('15 ms', '31 ms'));
		const snapshot = await f.client.readRecord(result.record, signal()); assert.strictEqual(snapshot.problemTitle, 'Watermelon'); assert.strictEqual(snapshot.submittedAt, 'Nov/18/2026 12:00'); assert.strictEqual(snapshot.time, '31 ms');
	});
	test('bounded record history never permanently prevents further submissions', async () => {
		const f = fixture();
		for (let n = 30; n < 96; n++) {
			f.list(cfRow(String(n - 1)), cfRow(String(n - 1)));
			const form = await f.client.prepare(cfProblem, signal()); f.list(cfRow(String(n)), cfRow(String(n - 1)));
			const result = await f.client.submit(cfProblem, payload, form.ownerKey, String(n), signal()); assert.strictEqual(result.kind, 'record', 'submission ' + n);
			if (result.kind === 'record') { f.client.releaseRecord(result.record); }
		}
		assert.strictEqual(f.posts(), 66);
	});
});
