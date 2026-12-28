/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { BrowserViewDialogs } from '../../electron-main/browserViewDialogs.js';
import { Event } from '../../../../base/common/event.js';
import { atCoderSubmitURL } from '../../common/atcoderWorkflow.js';
import { runAtCoderTransaction, type AtCoderTransactionPorts } from '../../electron-main/atcoderTransaction.js';

// eslint-disable-next-line local/code-ensure-no-disposables-leak-in-test -- No live browser events; each test checks transaction cleanup.
suite('AtCoder native submission progress', () => {
	const taskURL = 'https://atcoder.jp/contests/abc086/tasks/abc086_a';
	const payload = { source: 'int privateSource;', fileName: 'abc086_a.cpp', languageId: '6017', replaceDraft: false };
	const history = '<script>userScreenName="student";</script><table>Submission Time Code Size</table>';
	function fixture(execute: () => unknown) {
		const progress: string[] = [], throttle: boolean[] = [], attempts: boolean[] = [];
		const traces: Parameters<NonNullable<AtCoderTransactionPorts['trace']>>[] = [];
		const contents = {
			getURL: () => atCoderSubmitURL(taskURL), isDestroyed: () => false,
			getBackgroundThrottling: () => true, setBackgroundThrottling: (value: boolean) => throttle.push(value),
			session: { fetch: async () => new Response(history, { headers: { 'Content-Type': 'text/html' } }) },
			executeJavaScriptInIsolatedWorld: async () => execute()
		};
		const dialogs = new BrowserViewDialogs();
		const ports: AtCoderTransactionPorts = {
			view: { dialogs, owner: { mainWindowId: 1 }, onDidClose: Event.None, onDidNavigate: Event.None, getWebContentsView: () => ({ webContents: contents }) } as unknown as AtCoderTransactionPorts['view'],
			requests: new Map(), prepare: async () => undefined,
			onProgress: phase => progress.push(phase), onAttempt: attempt => attempts.push(!!attempt), trace: (...trace) => traces.push(trace)
		};
		return {
			ports, progress, attempts, traces, dialogs, contents,
			run: () => runAtCoderTransaction(ports, 'view', 1, taskURL, payload),
			assertReleased() {
				dialogs.dispose();
				assert.strictEqual(ports.requests.size, 0);
				assert.deepStrictEqual(throttle, [false, true]);
				assert.ok(!JSON.stringify(traces).includes(payload.source));
			}
		};
	}
	test('pre-dispatch diagnostics distinguish changed pages without logging arbitrary errors', async () => {
		for (const reason of ['atcoder-page-changed', payload.source]) {
			const f = fixture(() => true);
			f.ports.prepare = async () => { throw new Error(reason); };
			try {
				await f.run();
				assert.ok(f.traces.some(([phase]) => phase === (reason === payload.source ? 'pre-dispatch-failed' : reason)));
				assert.deepStrictEqual(f.attempts, []);
			} finally { f.assertReleased(); }
		}
	});
	test('an unreadable baseline is identified before sending and never exposes the response', async () => {
		const f = fixture(() => true);
		f.contents.session.fetch = async () => new Response(payload.source, { status: 403 });
		try {
			assert.strictEqual((await f.run()).status, 'atcoder-history-unavailable');
			assert.ok(f.traces.some(([phase]) => phase === 'atcoder-history-unavailable'));
			assert.deepStrictEqual(f.attempts, []);
		} finally { f.assertReleased(); }
	});
	test('a temporary tunnel failure while reading history recovers before a single submission', async () => {
		const replies = [true, { kind: 'not-sent', status: 'stopped' }];
		const f = fixture(() => replies.shift()), read = f.contents.session.fetch;
		let reads = 0;
		f.contents.session.fetch = async () => {
			if (!reads++) { throw new Error('net::ERR_TUNNEL_CONNECTION_FAILED'); }
			return read();
		};
		try {
			await f.run();
			assert.strictEqual(reads, 2);
			assert.deepStrictEqual(f.attempts, [true, false]);
		} finally { f.assertReleased(); }
	});
	test('verification may finish just before the 15 second deadline without preparing a second submission', async () => {
		const clock = sinon.useFakeTimers();
		try {
			const replies = [true, { kind: 'unknown' }];
			const f = fixture(() => Date.now() < 14900 ? false : replies.shift());
			const pending = f.run();
			await clock.tickAsync(14900);
			await pending;
			assert.deepStrictEqual(f.progress, ['verifying', 'sending', 'confirming']);
			assert.deepStrictEqual(f.attempts, [true]);
			f.assertReleased();
		} finally { clock.restore(); }
	});
	test('only an explicit reveal of this task can resume a timed out verification once', async () => {
		const clock = sinon.useFakeTimers();
		try {
			let resume!: (shown: boolean) => void, prompts = 0, ready = false;
			const f = fixture(() => ready ? true : false);
			f.ports.requestVerification = () => { prompts++; return new Promise(resolve => { resume = resolve; }); };
			const pending = f.run();
			await clock.tickAsync(14999);
			assert.strictEqual(prompts, 0);
			await clock.tickAsync(1);
			assert.strictEqual(prompts, 1);
			ready = true;
			await clock.tickAsync(300);
			assert.deepStrictEqual(f.attempts, []);
			resume(true);
			await clock.tickAsync(200);
			await pending;
			assert.deepStrictEqual(f.attempts, [true]);
			assert.strictEqual(clock.countTimers(), 0);
			f.assertReleased();
		} finally { clock.restore(); }
	});
	test('cancelling while the verification prompt is open ignores a late reveal', async () => {
		const clock = sinon.useFakeTimers();
		try {
			const f = fixture(() => false);
			let resume!: (shown: boolean) => void;
			f.ports.requestVerification = () => new Promise(resolve => { resume = resolve; });
			const pending = f.run();
			await clock.tickAsync(15000);
			f.ports.requests.get('view')!.abort(new Error('cancelled'));
			resume(true);
			assert.strictEqual((await pending).status, 'cancelled');
			assert.deepStrictEqual(f.attempts, []);
			f.assertReleased();
		} finally { clock.restore(); }
	});
	test('verification times out after 15 seconds without a send or duplicate waiting events', async () => {
		const clock = sinon.useFakeTimers();
		try {
			const f = fixture(() => false), pending = f.run();
			await clock.tickAsync(14999);
			assert.deepStrictEqual(f.progress, ['verifying']);
			assert.strictEqual(f.ports.requests.size, 1);
			await clock.tickAsync(1);
			assert.deepStrictEqual(await pending, { status: 'atcoder-browser-verification-required', verified: false, stopped: true });
			assert.deepStrictEqual(f.attempts, []);
			assert.deepStrictEqual(f.traces.find(([phase]) => phase === 'verification-timeout'), ['verification-timeout', 15000, 15000]);
			assert.strictEqual(clock.countTimers(), 0);
			f.assertReleased();
		} finally { clock.restore(); }
	});
	test('losing readiness at the final form check does not reset the verification deadline', async () => {
		const clock = sinon.useFakeTimers();
		try {
			const replies = [false, true, { kind: 'pending' }];
			const f = fixture(() => replies.shift() ?? false), pending = f.run();
			await clock.tickAsync(15000);
			assert.strictEqual(f.ports.requests.size, 0);
			assert.deepStrictEqual(await pending, { status: 'atcoder-browser-verification-required', verified: false, stopped: true });
			assert.deepStrictEqual(f.progress, ['verifying', 'sending', 'verifying']);
			assert.deepStrictEqual(f.attempts, [true, false]);
			assert.strictEqual(clock.countTimers(), 0);
			f.assertReleased();
		} finally { clock.restore(); }
	});
	test('a delayed form sends once and an uncertain response only enters confirmation', async () => {
		const clock = sinon.useFakeTimers();
		try {
			const replies = [false, false, true, { kind: 'unknown' }];
			const f = fixture(() => replies.shift()), pending = f.run();
			await clock.tickAsync(200);
			assert.deepStrictEqual(await pending, { status: 'unknown', verified: false });
			assert.deepStrictEqual(f.progress, ['verifying', 'sending', 'confirming']);
			assert.deepStrictEqual(f.attempts, [true]);
			assert.deepStrictEqual(f.traces.find(([phase]) => phase === 'verification-ready'), ['verification-ready', 200, 200]);
			assert.strictEqual(clock.countTimers(), 0);
			f.assertReleased();
		} finally { clock.restore(); }
	});
	test('a form that loses readiness before dispatch returns to verification and cancels cleanly', async () => {
		const clock = sinon.useFakeTimers();
		try {
			const replies = [true, { kind: 'pending' }];
			const f = fixture(() => replies.shift()), pending = f.run();
			await clock.tickAsync(10);
			assert.deepStrictEqual(f.progress, ['sending', 'verifying']);
			assert.deepStrictEqual(f.attempts, [true, false]);
			f.ports.requests.get('view')!.abort(new Error('cancelled'));
			assert.deepStrictEqual(await pending, { status: 'cancelled', verified: false, stopped: true });
			assert.strictEqual(clock.countTimers(), 0);
			f.assertReleased();
		} finally { clock.restore(); }
	});
	test('presentation and diagnostics failures do not interrupt a ready form', async () => {
		const replies = [true, { kind: 'unknown' }];
		const f = fixture(() => replies.shift());
		f.ports.onProgress = f.ports.trace = () => { throw new Error('display failed'); };
		assert.deepStrictEqual(await f.run(), { status: 'unknown', verified: false });
		assert.deepStrictEqual(f.attempts, [true]);
		f.assertReleased();
	});

	for (const afterSend of [false, true]) {
		test(`a page prompt ${afterSend ? 'during' : 'before'} dispatch stops a hidden task without answering or resending`, async () => {
			const clock = sinon.useFakeTimers();
			try {
				let calls = 0;
				const f = fixture(() => ++calls === 1 && afterSend ? true : new Promise(() => { }));
				const pending = f.run();
				await clock.tickAsync(1);
				const answers: boolean[] = [];
				f.dialogs.request({ type: 'confirm', origin: 'https://example.test' }, response => answers.push(response.accept));
				await clock.tickAsync(6001);
				assert.strictEqual(f.ports.requests.size, 0);
				assert.deepStrictEqual(await pending, { status: afterSend ? 'unknown' : 'atcoder-browser-verification-required', verified: false, stopped: true });
				assert.deepStrictEqual(f.attempts, afterSend ? [true] : []);
				assert.deepStrictEqual(answers, []);
				assert.strictEqual(calls, afterSend ? 2 : 1);
				f.assertReleased();
			} finally { clock.restore(); }
		});
	}
});
