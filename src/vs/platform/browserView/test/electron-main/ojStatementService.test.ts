/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { EventEmitter } from 'events';
import { Readable } from 'stream';
import { net } from 'electron';
import * as sinon from 'sinon';
import { Event, Emitter } from '../../../../base/common/event.js';
import { BrowserViewStorageScope } from '../../common/browserView.js';
import type { BrowserViewMainService } from '../../electron-main/browserViewMainService.js';
import { lanqiaoFixtureData } from './lanqiaoFixtures.js';

function cookieFixture() {
	let values: { domain: string; path: string; name: string; value: string }[] = [];
	const events = new EventEmitter();
	const cookies = Object.assign(events, { get: async () => values });
	return {
		cookies, change: (domain: string, name: string, value: string) => {
			values = values.filter(cookie => cookie.domain !== domain || cookie.name !== name);
			values.push({ domain, path: '/', name, value });
			events.emit('changed', {}, { domain, path: '/', name, value }, 'explicit', false);
		}, remove: (domain: string, name: string, cause = 'explicit') => {
			const cookie = values.find(value => value.domain === domain && value.name === name) ?? { domain, path: '/', name, value: '' };
			values = values.filter(value => value !== cookie);
			events.emit('changed', {}, cookie, cause, true);
		}
	};
}

function mainService(prototype: object, ports: Record<string, unknown>): BrowserViewMainService {
	return Object.assign(Object.create(prototype), { ojReads: new Map(), cancelledOjStatementReads: new Set(), atCoderAccounts: new Map(), atCoderAccountReads: new Map(), codeforcesClients: new Map(), browserViews: new Map(), onDidCreateBrowserView: Event.None, _onDidChangeOjSession: { fire() { } }, _onDidInvalidateBrowserOjProblem: { fire() { } } }, ports);
}

function releaseBrowserProblem(service: BrowserViewMainService, windowId: number, requestId: string): Promise<void> {
	return Reflect.get(service, 'releaseBrowserOjProblem').call(service, windowId, requestId);
}

// eslint-disable-next-line local/code-ensure-no-disposables-leak-in-test -- Inert service boundary fixtures.
suite('OJ statement ownership and cancellation', () => {
	for (const site of ['luogu', 'nowcoder'] as const) {
		const problem = site === 'luogu' ? { site, nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' } : { site, nativeId: 'problem/18204', url: 'https://ac.nowcoder.com/acm/problem/18204' };
		test(`${site} tool statement cancellation is isolated by window and request and retires late results`, async function () {
			if (process.type !== 'browser') { this.skip(); }
			const { BrowserViewMainService } = await import('../../electron-main/browserViewMainService.js');
			const reads: { signal: AbortSignal; reply: ReturnType<typeof Promise.withResolvers<{ ref: typeof problem }>> }[] = [];
			const client = { readProblem: (_problem: unknown, signal: AbortSignal) => { const reply = Promise.withResolvers<{ ref: typeof problem }>(); reads.push({ signal, reply }); return reply.promise; } };
			const service = mainService(BrowserViewMainService.prototype, { [site === 'luogu' ? 'luoguClient' : 'nowcoderClient']: () => client });
			const first = service.readOjProblem('session', 1, problem, 'read');
			const second = service.readOjProblem('session', 1, problem, 'other');
			const otherWindow = service.readOjProblem('session', 2, problem, 'read');
			const rejected = assert.rejects(first, /cancel/);
			try {
				await assert.rejects(service.readOjProblem('session', 1, problem, 'read'), /oj-statement-request-busy/);
				assert.strictEqual(reads.length, 3, 'a duplicate request must not reach the client or replace the original cancellation owner');
				await service.cancelOjStatementRead(1, 'read');
				assert.strictEqual(reads[0].signal.aborted, true, 'the native client must receive the owned cancellation signal');
				assert.strictEqual(reads[1].signal.aborted, false);
				assert.strictEqual(reads[2].signal.aborted, false);
				for (const read of reads) { read.reply.resolve({ ref: problem }); }
				await rejected;
				assert.deepStrictEqual(await second, { ref: problem });
				assert.deepStrictEqual(await otherWindow, { ref: problem });
				assert.strictEqual(Reflect.get(service, 'ojReads').size, 0);
			} finally {
				for (const read of reads) { read.reply.resolve({ ref: problem }); }
				await Promise.allSettled([rejected, second, otherWindow]);
			}
		});
		test(`${site} tool statement cancelled before registration never reaches the client`, async function () {
			if (process.type !== 'browser') { this.skip(); }
			const { BrowserViewMainService } = await import('../../electron-main/browserViewMainService.js');
			let reads = 0;
			const service = mainService(BrowserViewMainService.prototype, { [site === 'luogu' ? 'luoguClient' : 'nowcoderClient']: () => ({ readProblem: async () => { reads++; return { ref: problem }; } }) });
			await service.cancelOjStatementRead(1, 'before');
			await assert.rejects(service.readOjProblem('session', 1, problem, 'before'), /oj-statement-cancelled/);
			assert.strictEqual(reads, 0);
			assert.strictEqual(Reflect.get(service, 'ojReads').size, 0);
		});
		for (const ending of ['window', 'dispose'] as const) {
			test(`${site} pending tool statement is cancelled on ${ending}`, async function () {
				if (process.type !== 'browser') { this.skip(); }
				const { BrowserViewMainService } = await import('../../electron-main/browserViewMainService.js');
				const service = new BrowserViewMainService({} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
				let aborted = false;
				Object.assign(service, {
					[site === 'luogu' ? 'luoguClient' : 'nowcoderClient']: () => ({
						readProblem: (_problem: unknown, signal: AbortSignal) => new Promise((_resolve, reject) => {
							signal.addEventListener('abort', () => { aborted = true; reject(signal.reason); }, { once: true });
						})
					})
				});
				try {
					const rejected = assert.rejects(service.readOjProblem('session', 1, problem, 'closing'), /oj-statement-cancelled/);
					if (ending === 'window') { await service.cancelOjOperations(1); }
					else { service.dispose(); }
					await rejected;
					assert.strictEqual(aborted, true);
					assert.strictEqual(Reflect.get(service, 'ojReads').size, 0);
				} finally { service.dispose(); }
			});
		}
	}
	for (const ending of ['cancel', 'window', 'dispose'] as const) {
		test(`a completed browser Get retires its native guards on ${ending} without a renderer release`, async function () {
			if (process.type !== 'browser') { this.skip(); }
			const { BrowserViewMainService } = await import('../../electron-main/browserViewMainService.js');
			const credential = cookieFixture(), closed = new Emitter<void>();
			const problem = { site: 'atcoder' as const, nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' };
			const session = { id: 'ephemeral:original', electronSession: { cookies: credential.cookies } };
			const view = { owner: { mainWindowId: 1 }, session, onDidClose: closed.event, onDidNavigate: Event.None, onDidChangeLoadingState: Event.None, getWebContentsView: () => ({ webContents: { getURL: () => problem.url, isDestroyed: () => false, isLoading: () => false } }) };
			const service = new BrowserViewMainService({} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
			Object.assign(service, { _getBrowserView: () => view, resolveBrowserProblem: async () => problem, readStatementDocument: async () => ({ ref: problem }) });
			try {
				await service.readBrowserOjProblem('view', 1, problem, 'cleanup');
				assert.strictEqual(credential.cookies.listenerCount('changed'), 1);
				if (ending === 'cancel') { await service.cancelOjStatementRead(1, 'cleanup'); }
				else if (ending === 'window') { await service.cancelOjOperations(1); }
				else { service.dispose(); }
				assert.strictEqual(Reflect.get(service, 'ojReads').size, 0);
				assert.strictEqual(credential.cookies.listenerCount('changed'), 0);
				assert.strictEqual(closed.hasListeners(), false);
			} finally { service.dispose(); closed.dispose(); }
		});
	}
	test('duplicate request admission cannot retire the original browser Get guards', async function () {
		if (process.type !== 'browser') { this.skip(); }
		const { BrowserViewMainService } = await import('../../electron-main/browserViewMainService.js');
		const problem = { site: 'atcoder' as const, nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' };
		const session = { id: 'ephemeral:original', electronSession: { cookies: cookieFixture().cookies } };
		const view = { owner: { mainWindowId: 1 }, session, onDidClose: Event.None, onDidNavigate: Event.None, onDidChangeLoadingState: Event.None, getWebContentsView: () => ({ webContents: { getURL: () => problem.url, isDestroyed: () => false, isLoading: () => false } }) };
		let resolved!: () => void;
		const resolving = new Promise<void>(resolve => { resolved = resolve; });
		const service = mainService(BrowserViewMainService.prototype, { _getBrowserView: () => view, resolveBrowserProblem: async () => { await resolving; return problem; }, readStatementDocument: async () => ({ ref: problem }) });
		const reading = service.readBrowserOjProblem('view', 1, problem, 'duplicate');
		await assert.rejects(service.readBrowserOjProblem('view', 1, problem, 'duplicate'), /oj-statement-request-busy/);
		resolved(); await reading;
		assert.strictEqual(Reflect.get(service, 'ojReads').size, 1);
		await releaseBrowserProblem(service, 1, 'duplicate');
		assert.strictEqual(Reflect.get(service, 'ojReads').size, 0);
	});
	for (const site of ['luogu', 'nowcoder', 'lanqiao'] as const) {
		test(`${site} credentials still invalidate a completed Get before extension publication ends`, async function () {
			if (process.type !== 'browser') { this.skip(); }
			const { BrowserViewMainService } = await import('../../electron-main/browserViewMainService.js');
			const credential = cookieFixture(), invalidations: unknown[] = [];
			const domain = site === 'luogu' ? '.luogu.com.cn' : site === 'nowcoder' ? '.nowcoder.com' : '.lanqiao.cn', token = site === 'luogu' ? '_uid' : site === 'nowcoder' ? 'NOWCODERUID' : 'lqtoken';
			credential.change(domain, token, 'original');
			const problem = site === 'luogu' ? { site, nativeId: 'P2753', url: 'https://www.luogu.com.cn/problem/P2753' } : site === 'nowcoder' ? { site, nativeId: 'problem/18204', url: 'https://ac.nowcoder.com/acm/problem/18204' } : { site, nativeId: '254', url: 'https://www.lanqiao.cn/problems/254/learning/' };
			const fetch = async (url: string) => {
				if (url.includes('_contentOnly')) { return Response.json({ user: null, data: { problem: { pid: 'P2753', name: 'Letter Game', content: { locale: 'en', description: 'Find words.' }, samples: [['abc', 'abc']], acceptLanguages: [27] }, translations: {} } }); }
				if (url.endsWith('/_lfe/config')) { return Response.json({ CodeLanguage: { 27: { id: 27, name: 'C++20', fileExt: ['cpp'], canO2: false } } }); }
				if (url === problem.url) { return new Response(`<script>window.pageInfo={questionId:'235780',problemId:'18204',tagId:'4',codeJudgeType:'0',subTagId:'0',doneQuestionId:'18204'};</script><div class="terminal-topic-title">A+B</div><div class="subject-describe">Sum.</div>`); }
				throw new Error('unexpected read: ' + url);
			};
			const session = { id: 'ephemeral:original', storageScope: BrowserViewStorageScope.Ephemeral, electronSession: { cookies: credential.cookies, fetch } };
			const view = { owner: { mainWindowId: 1 }, session, onDidClose: Event.None, onDidNavigate: Event.None, onDidChangeLoadingState: Event.None, getWebContentsView: () => ({ webContents: { getURL: () => problem.url, isDestroyed: () => false, isLoading: () => false } }) };
			let invalidated!: () => void;
			const changed = new Promise<void>(resolve => { invalidated = resolve; });
			const service = mainService(BrowserViewMainService.prototype, { _getBrowserView: () => view, resolveBrowserProblem: async () => problem, fetchLuogu: (_session: unknown, url: string) => fetch(url), _onDidInvalidateBrowserOjProblem: { fire: (value: unknown) => { invalidations.push(value); invalidated(); } } });
			const request = site === 'lanqiao' ? sinon.stub(net, 'request').callsFake(() => {
				const req = Object.assign(new EventEmitter(), { setHeader() { }, abort() { }, end() { queueMicrotask(() => req.emit('response', Object.assign(Readable.from([Buffer.from(JSON.stringify(lanqiaoFixtureData))]), { statusCode: 200 }))); } });
				return req as unknown as ReturnType<typeof net.request>;
			}) : undefined;
			try {
				await service.readBrowserOjProblem('view', 1, problem, 'completed-get');
				assert.strictEqual(credential.cookies.listenerCount('changed'), 1);
				credential.change(domain, token, 'another'); await changed;
				assert.deepStrictEqual(invalidations, [{ windowId: 1, requestId: 'completed-get' }]);
				assert.strictEqual(Reflect.get(service, 'ojReads').size, 0);
				assert.strictEqual(credential.cookies.listenerCount('changed'), 0);
			} finally { await releaseBrowserProblem(service, 1, 'completed-get'); request?.restore(); }
		});
	}
	for (const site of ['atcoder', 'codeforces'] as const) {
		test(`${site} completed browser Get stays cancellable until its owner releases it`, async function () {
			if (process.type !== 'browser') { this.skip(); }
			const { BrowserViewMainService } = await import('../../electron-main/browserViewMainService.js');
			const problem = site === 'atcoder' ? { site, nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' } : { site, nativeId: '4/A', url: 'https://codeforces.com/contest/4/problem/A' };
			const credential = cookieFixture(), invalidations: unknown[] = [];
			const session = { id: 'ephemeral:original', storageScope: BrowserViewStorageScope.Ephemeral, electronSession: { cookies: credential.cookies } };
			const view = { owner: { mainWindowId: 1 }, session, onDidClose: Event.None, onDidNavigate: Event.None, onDidChangeLoadingState: Event.None, getWebContentsView: () => ({ webContents: { getURL: () => problem.url, isDestroyed: () => false, isLoading: () => false } }) };
			const service = mainService(BrowserViewMainService.prototype, { _getBrowserView: () => view, resolveBrowserProblem: async () => problem, readStatementDocument: async () => ({ ref: problem }), _onDidInvalidateBrowserOjProblem: { fire: (value: unknown) => invalidations.push(value) } });
			await service.readBrowserOjProblem('view', 1, problem, 'published');
			assert.strictEqual(Reflect.get(service, 'ojReads').size, 1, 'only the read operation finishes; the Get invalidation lease is retained');
			await releaseBrowserProblem(service, 2, 'published');
			assert.strictEqual(Reflect.get(service, 'ojReads').size, 1, 'another window cannot release the original Get');
			if (site === 'atcoder') {
				credential.change('.atcoder.jp', 'REVEL_SESSION', 'ordinary-rotation'); credential.remove('.atcoder.jp', 'REVEL_SESSION', 'overwrite');
				assert.deepStrictEqual(invalidations, [], 'ordinary AtCoder rotation does not mean logout');
				credential.remove('.atcoder.jp', 'REVEL_SESSION', 'expired');
			} else { Reflect.get(service, 'invalidateCodeforcesSession').call(service, session.id, 1); }
			assert.deepStrictEqual(invalidations, [{ windowId: 1, requestId: 'published' }]);
			await releaseBrowserProblem(service, 1, 'published'); await releaseBrowserProblem(service, 1, 'published');
			assert.strictEqual(Reflect.get(service, 'ojReads').size, 0);
			assert.strictEqual(credential.cookies.listenerCount('changed'), 0);
		});
		test(`${site} login navigation in a temporary Session's child cancels its pending browser Get`, async function () {
			if (process.type !== 'browser') { this.skip(); }
			const { BrowserViewMainService } = await import('../../electron-main/browserViewMainService.js');
			const problem = site === 'atcoder' ? { site, nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' } : { site, nativeId: '4/A', url: 'https://codeforces.com/contest/4/problem/A' };
			const session = { id: 'ephemeral:original', storageScope: BrowserViewStorageScope.Ephemeral, electronSession: { cookies: cookieFixture().cookies }, connectStorage() { } };
			const view = { owner: { mainWindowId: 1 }, session, onDidClose: Event.None, onDidNavigate: Event.None, onDidChangeLoadingState: Event.None, getWebContentsView: () => ({ webContents: { getURL: () => problem.url, isDestroyed: () => false, isLoading: () => false } }) };
			const navigation = new Emitter<{ url: string }>(), created = new Emitter<{ info: { id: string } }>();
			const child = { owner: { mainWindowId: 1 }, session, getURL: () => 'about:blank', onDidNavigate: navigation.event, onDidClose: Event.None };
			const service = mainService(BrowserViewMainService.prototype, { _getBrowserView: () => view, resolveBrowserProblem: async () => problem, onDidCreateBrowserView: created.event, _windowConfigurations: new Map(), instantiationService: { createInstance: () => child } });
			let started!: () => void, aborted = false;
			const ready = new Promise<void>(resolve => { started = resolve; });
			const request = sinon.stub(net, 'request').callsFake(() => {
				const req = Object.assign(new EventEmitter(), { setHeader() { }, abort() { aborted = true; }, end() { started(); } });
				return req as unknown as ReturnType<typeof net.request>;
			});
			try {
				const rejected = assert.rejects(service.readBrowserOjProblem('view', 1, problem, 'child-login'), /oj-statement-cancelled/);
				await ready;
				Reflect.get(service, 'createBrowserView').call(service, 'child', child.owner, session);
				created.fire({ info: { id: 'child' } });
				navigation.fire({ url: site === 'atcoder' ? 'https://atcoder.jp/login' : 'https://codeforces.com/enter' });
				assert.strictEqual(aborted, true, 'the shared temporary Session owns child login navigation');
				await rejected;
			} finally { await service.cancelOjStatementRead(1, 'child-login'); navigation.dispose(); created.dispose(); request.restore(); }
		});
		test(`${site} verified account invalidation cancels only the original Session's pending browser Get`, async function () {
			if (process.type !== 'browser') { this.skip(); }
			const { BrowserViewMainService } = await import('../../electron-main/browserViewMainService.js');
			const problem = site === 'atcoder' ? { site, nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' } : { site, nativeId: '4/A', url: 'https://codeforces.com/contest/4/problem/A' };
			const session = { id: 'ephemeral:original', storageScope: BrowserViewStorageScope.Ephemeral, electronSession: { cookies: cookieFixture().cookies } };
			const view = { owner: { mainWindowId: 1 }, session, onDidClose: Event.None, onDidNavigate: Event.None, onDidChangeLoadingState: Event.None, getWebContentsView: () => ({ webContents: { getURL: () => problem.url, isDestroyed: () => false, isLoading: () => false } }) };
			const invalidations: unknown[] = [];
			const service = mainService(BrowserViewMainService.prototype, {
				ojReads: new Map(), cancelledOjStatementReads: new Set(), atCoderAccounts: new Map(), atCoderAccountReads: new Map(), codeforcesClients: new Map(), _getBrowserView: () => view, resolveBrowserProblem: async () => problem,
				_onDidChangeOjSession: { fire() { } }, _onDidInvalidateBrowserOjProblem: { fire: (value: unknown) => invalidations.push(value) }
			}) as BrowserViewMainService;
			let started!: () => void, aborted = false;
			const ready = new Promise<void>(resolve => { started = resolve; });
			const request = sinon.stub(net, 'request').callsFake(() => {
				const req = Object.assign(new EventEmitter(), { setHeader() { }, abort() { aborted = true; }, end() { started(); } });
				return req as unknown as ReturnType<typeof net.request>;
			});
			const invalidate = (id: string) => site === 'atcoder' ? Reflect.get(service, 'invalidateAtCoderAccount').call(service, 1, id) : Reflect.get(service, 'invalidateCodeforcesSession').call(service, id, 1);
			try {
				const reading = service.readBrowserOjProblem('view', 1, problem, 'verified-account');
				const rejected = assert.rejects(reading, /oj-statement-cancelled/);
				await ready;
				invalidate('workspace:another');
				assert.strictEqual(aborted, false);
				invalidate(session.id);
				assert.strictEqual(aborted, true, 'a verified account change must abort the original browser read immediately');
				await rejected;
				assert.deepStrictEqual(invalidations, [{ windowId: 1, requestId: 'verified-account' }]);
			} finally { await service.cancelOjStatementRead(1, 'verified-account'); request.restore(); }
		});
	}
	for (const site of ['luogu', 'nowcoder', 'lanqiao'] as const) {
		for (const change of ['identity', 'unrelated', 'unchanged'] as const) {
			test(`${site} browser Get handles ${change} cookies during a pending response and retires its watcher`, async function () {
				if (process.type !== 'browser') { this.skip(); }
				const { BrowserViewMainService } = await import('../../electron-main/browserViewMainService.js');
				const credential = cookieFixture();
				const domain = site === 'luogu' ? '.luogu.com.cn' : site === 'nowcoder' ? '.nowcoder.com' : '.lanqiao.cn', token = site === 'luogu' ? '_uid' : site === 'nowcoder' ? 'NOWCODERUID' : 'lqtoken';
				credential.change(domain, token, 'original-account');
				const problem = site === 'luogu' ? { site, nativeId: 'P2753', url: 'https://www.luogu.com.cn/problem/P2753' } : site === 'nowcoder' ? { site, nativeId: 'problem/18204', url: 'https://ac.nowcoder.com/acm/problem/18204' } : { site, nativeId: '254', url: 'https://www.lanqiao.cn/problems/254/learning/' };
				let started!: () => void, finish!: () => void;
				const ready = new Promise<void>(resolve => { started = resolve; }), response = new Promise<void>(resolve => { finish = resolve; });
				const fetch = async (url: string) => {
					if (url.includes('_contentOnly') || url === problem.url) { started(); await response; }
					if (url.includes('_contentOnly')) { return Response.json({ user: null, data: { problem: { pid: 'P2753', name: 'Letter Game', content: { locale: 'en', description: 'Find words.' }, samples: [['abc', 'abc']], acceptLanguages: [27] }, translations: {} } }); }
					if (url.endsWith('/_lfe/config')) { return Response.json({ CodeLanguage: { 27: { id: 27, name: 'C++20', fileExt: ['cpp'], canO2: false } } }); }
					if (url === problem.url) { return new Response(`<script>window.pageInfo={questionId:'235780',problemId:'18204',tagId:'4',codeJudgeType:'0',subTagId:'0',doneQuestionId:'18204'};</script><script src="//static.nowcoder.com/acm/nowcoder/2.0.120/javascripts-acm/lib/env.js"></script><div class="terminal-topic-title">A+B</div><div class="subject-describe">Sum.</div>`); }
					if (url.endsWith('/env.js')) { return new Response(`({1:function(){var g=[{id:'2',lang:'C++',suffix:'cpp'}],x=[];window.location.host.includes('ac.nowcoder.com')&&(x=['2'],g[0].lang='C++23');}})`); }
					throw new Error('unexpected read: ' + url);
				};
				const session = { storageScope: BrowserViewStorageScope.Ephemeral, electronSession: { cookies: credential.cookies, fetch } };
				const view = { owner: { mainWindowId: 1 }, session, onDidClose: Event.None, onDidNavigate: Event.None, onDidChangeLoadingState: Event.None, getWebContentsView: () => ({ webContents: { getURL: () => problem.url, isDestroyed: () => false, isLoading: () => false } }) };
				const service = mainService(BrowserViewMainService.prototype, {
					ojReads: new Map(), cancelledOjStatementReads: new Set(), _getBrowserView: () => view, resolveBrowserProblem: async () => problem,
					fetchLuogu: (_session: unknown, url: string) => fetch(url)
				}) as BrowserViewMainService;
				const request = site === 'lanqiao' ? sinon.stub(net, 'request').callsFake(() => {
					const req = Object.assign(new EventEmitter(), {
						setHeader() { }, abort() { }, end() {
							started(); void response.then(() => { req.emit('response', Object.assign(Readable.from([Buffer.from(JSON.stringify(lanqiaoFixtureData))]), { statusCode: 200 })); });
						}
					});
					return req as unknown as ReturnType<typeof net.request>;
				}) : undefined;
				try {
					const reading = service.readBrowserOjProblem('view', 1, problem, 'identity-change');
					await ready;
					if (change === 'identity') { credential.change(domain, token, 'another-account'); }
					else if (change === 'unrelated') { credential.change(domain, 'color-theme', 'dark'); }
					else { credential.change(domain, token, 'original-account'); }
					finish();
					if (change === 'identity') { await assert.rejects(reading, /oj-statement-cancelled|oj-connect-session-scope-changed/); }
					else {
						assert.strictEqual((await reading).ref.nativeId, problem.nativeId);
						assert.strictEqual(credential.cookies.listenerCount('changed'), 1, 'the browser Get still owns credential invalidation after the document is read');
						await releaseBrowserProblem(service, 1, 'identity-change');
					}
					assert.strictEqual(credential.cookies.listenerCount('changed'), 0);
					assert.strictEqual(Reflect.get(service, 'ojReads').size, 0);
				} finally { request?.restore(); }
			});
		}
	}
	for (const site of ['luogu', 'nowcoder'] as const) {
		test(`${site} browser Get reads through its original temporary Session without opening a persistent client`, async function () {
			if (process.type !== 'browser') { this.skip(); }
			const { BrowserViewMainService } = await import('../../electron-main/browserViewMainService.js');
			const problem = site === 'luogu' ? { site, nativeId: 'P2753', url: 'https://www.luogu.com.cn/problem/P2753' } : { site, nativeId: 'problem/18204', url: 'https://ac.nowcoder.com/acm/problem/18204' };
			const requests: string[] = [];
			const electronSession = {
				cookies: cookieFixture().cookies, fetch: async (url: string, init: RequestInit) => {
					requests.push(url); assert.strictEqual(init.method ?? 'GET', 'GET');
					if (url.includes('_contentOnly')) { return Response.json({ user: null, data: { problem: { pid: 'P2753', name: 'Letter Game', content: { locale: 'en', description: 'Find words.' }, samples: [['abc', 'abc']], acceptLanguages: [27] }, translations: {} } }); }
					if (url.endsWith('/_lfe/config')) { return Response.json({ CodeLanguage: { 27: { id: 27, name: 'C++20', fileExt: ['cpp'], canO2: false } } }); }
					if (url === problem.url) { return new Response(`<script>window.pageInfo={questionId:'235780',problemId:'18204',tagId:'4',codeJudgeType:'0',subTagId:'0',doneQuestionId:'18204'};</script><script src="//static.nowcoder.com/acm/nowcoder/2.0.120/javascripts-acm/lib/env.js"></script><div class="terminal-topic-title">A+B</div><div class="subject-describe">Sum.</div>`); }
					if (url.endsWith('/env.js')) { return new Response(`({1:function(){var g=[{id:'2',lang:'C++',suffix:'cpp'}],x=[];window.location.host.includes('ac.nowcoder.com')&&(x=['2'],g[0].lang='C++23');}})`); }
					throw new Error('unexpected read: ' + url);
				}
			};
			const session = { id: 'temporary-view', storageScope: BrowserViewStorageScope.Ephemeral, electronSession };
			const view = { owner: { mainWindowId: 1 }, session, onDidClose: Event.None, onDidNavigate: Event.None, onDidChangeLoadingState: Event.None, getWebContentsView: () => ({ webContents: { getURL: () => problem.url, isDestroyed: () => false, isLoading: () => false } }) };
			const service = mainService(BrowserViewMainService.prototype, {
				ojReads: new Map(), cancelledOjStatementReads: new Set(), _getBrowserView: () => view, resolveBrowserProblem: async () => problem,
				fetchLuogu: async (actual: unknown, url: string, init: RequestInit) => { assert.strictEqual(actual, electronSession); return electronSession.fetch(url, init); },
				ojSession: () => { throw new Error('persistent Session must not be acquired'); }
			}) as BrowserViewMainService;
			const result = await service.readBrowserOjProblem('view', 1, problem, 'browser-get');
			assert.strictEqual(result.ref.nativeId, problem.nativeId);
			assert.strictEqual(result.title, site === 'luogu' ? 'P2753 Letter Game' : 'A+B');
			assert.strictEqual(requests.some(url => /ranking|global\/pc|submit/.test(url)), false, 'read-only Get does not acquire account or submission state');
			await releaseBrowserProblem(service, 1, 'browser-get');
			assert.strictEqual(Reflect.get(service, 'ojReads').size, 0);
		});
	}
	test('browser Get rejects a foreign window, changed problem or early cancellation before reading', async function () {
		if (process.type !== 'browser') { this.skip(); }
		const { BrowserViewMainService } = await import('../../electron-main/browserViewMainService.js');
		const problem = { site: 'luogu' as const, nativeId: 'P2753', url: 'https://www.luogu.com.cn/problem/P2753' };
		let owner = 2, actual = problem;
		const view = { owner: { get mainWindowId() { return owner; } }, session: {}, onDidClose: Event.None, onDidNavigate: Event.None, onDidChangeLoadingState: Event.None, getWebContentsView: () => ({ webContents: { getURL: () => actual.url, isDestroyed: () => false, isLoading: () => false } }) };
		const service = mainService(BrowserViewMainService.prototype, { ojReads: new Map(), cancelledOjStatementReads: new Set(), _getBrowserView: () => view, resolveBrowserProblem: async () => actual, fetchLuogu: () => assert.fail('no transport before ownership validation') }) as BrowserViewMainService;
		await assert.rejects(service.readBrowserOjProblem('view', 1, problem, 'foreign'), /oj-connect-owner/);
		owner = 1; actual = { ...problem, nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' };
		await assert.rejects(service.readBrowserOjProblem('view', 1, problem, 'changed'), /oj-connect-page-changed/);
		actual = problem; await service.cancelOjStatementRead(1, 'early');
		await assert.rejects(service.readBrowserOjProblem('view', 1, problem, 'early'), /oj-statement-cancelled/);
	});
	for (const site of ['luogu', 'nowcoder'] as const) {
		for (const cause of ['close', 'navigate', 'reload', 'request'] as const) {
			test(`${site} browser Get cancels ${cause} and retires its read-only client`, async function () {
				if (process.type !== 'browser') { this.skip(); }
				const { BrowserViewMainService } = await import('../../electron-main/browserViewMainService.js');
				const closed = new Emitter<void>(), navigated = new Emitter<void>(), loading = new Emitter<{ loading: boolean }>();
				try {
					const problem = site === 'luogu' ? { site, nativeId: 'P2753', url: 'https://www.luogu.com.cn/problem/P2753' } : { site, nativeId: 'problem/18204', url: 'https://ac.nowcoder.com/acm/problem/18204' };
					let started!: () => void, aborted = false;
					const ready = new Promise<void>(resolve => { started = resolve; });
					const fetch = async (_url: string, init: RequestInit): Promise<Response> => new Promise((_resolve, reject) => {
						init.signal!.addEventListener('abort', () => { aborted = true; reject(init.signal!.reason); }, { once: true }); started();
					});
					const session = { storageScope: BrowserViewStorageScope.Ephemeral, electronSession: { cookies: cookieFixture().cookies, fetch } };
					const view = { owner: { mainWindowId: 1 }, session, onDidClose: closed.event, onDidNavigate: navigated.event, onDidChangeLoadingState: loading.event, getWebContentsView: () => ({ webContents: { getURL: () => problem.url, isDestroyed: () => false, isLoading: () => false } }) };
					const service = mainService(BrowserViewMainService.prototype, { ojReads: new Map(), cancelledOjStatementReads: new Set(), _getBrowserView: () => view, resolveBrowserProblem: async () => problem, fetchLuogu: (_session: unknown, url: string, init: RequestInit) => fetch(url, init) }) as BrowserViewMainService;
					const rejected = assert.rejects(service.readBrowserOjProblem('view', 1, problem, 'browser-get'), /oj-statement-cancelled/);
					await ready;
					if (cause === 'close') { closed.fire(); }
					else if (cause === 'navigate') { navigated.fire(); }
					else if (cause === 'reload') { loading.fire({ loading: true }); }
					else { await service.cancelOjStatementRead(1, 'browser-get'); }
					await rejected;
					assert.strictEqual(aborted, true);
					assert.strictEqual(Reflect.get(service, 'ojReads').size, 0);
					assert.strictEqual(Reflect.get(service, 'cancelledOjStatementReads').size, 0);
					assert.strictEqual(closed.hasListeners(), false); assert.strictEqual(navigated.hasListeners(), false); assert.strictEqual(loading.hasListeners(), false);
				} finally { closed.dispose(); navigated.dispose(); loading.dispose(); }
			});
		}
	}
	test('cancellation before registration prevents any Session or transport acquisition', async function () {
		if (process.type !== 'browser') { this.skip(); }
		const { BrowserViewMainService } = await import('../../electron-main/browserViewMainService.js');
		let sessions = 0;
		const service = mainService(BrowserViewMainService.prototype, { ojReads: new Map(), cancelledOjStatementReads: new Set(), ojSession: () => { sessions++; throw new Error('unexpected Session'); } }) as BrowserViewMainService;
		await service.cancelOjStatementRead(1, 'request');
		await assert.rejects(service.readOjStatement(1, BrowserViewStorageScope.Global, { site: 'atcoder', nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' }, 'request'), /oj-statement-cancelled/);
		assert.strictEqual(sessions, 0);
		await assert.rejects(service.readOjStatement(1, BrowserViewStorageScope.Global, { site: 'atcoder', nativeId: 'abc086/abc086_a', url: 'https://other.invalid/task' }, 'invalid'), /oj-statement-target/); assert.strictEqual(sessions, 0);
	});
	test('browser Get retains its owner problem identity and original temporary Session without navigation', async function () {
		if (process.type !== 'browser') { this.skip(); }
		const { BrowserViewMainService } = await import('../../electron-main/browserViewMainService.js');
		const problem = { site: 'codeforces' as const, nativeId: '4/A', url: 'https://codeforces.com/contest/4/problem/A' }, calls: unknown[][] = [];
		let owner = 1, url = 'https://codeforces.com/problemset/problem/4/A?locale=en';
		const session = { id: 'ephemeral:original', storageScope: BrowserViewStorageScope.Ephemeral, electronSession: { cookies: cookieFixture().cookies } };
		const view = { owner: { get mainWindowId() { return owner; } }, session, onDidClose: Event.None, onDidNavigate: Event.None, onDidChangeLoadingState: Event.None, getWebContentsView: () => ({ webContents: { getURL: () => url, isDestroyed: () => false, isLoading: () => false } }) };
		const service = mainService(BrowserViewMainService.prototype, { ojReads: new Map(), cancelledOjStatementReads: new Set(), _getBrowserView: () => view, resolveBrowserProblem: async () => url.includes('/5/') ? { ...problem, nativeId: '5/A' } : problem, readStatementDocument: async (...args: unknown[]) => { calls.push(args); (args[3] as () => void)(); return { ref: problem, title: 'Watermelon', bodies: [], samples: [], limits: [], interactive: false }; } }) as BrowserViewMainService;
		await service.readBrowserOjProblem('view', 1, problem, 'browser-get'); assert.deepStrictEqual(calls[0].slice(0, 1), [session]);
		await releaseBrowserProblem(service, 1, 'browser-get');
		owner = 2; await assert.rejects(service.readBrowserOjProblem('view', 1, problem, 'foreign'), /oj-connect-owner/);
		owner = 1; url = 'https://codeforces.com/contest/5/problem/A'; await assert.rejects(service.readBrowserOjProblem('view', 1, problem, 'changed'), /oj-connect-page-changed/); assert.strictEqual(calls.length, 1);
	});
	test('browser navigation or closure promptly cancels only its own pending statement', async function () {
		if (process.type !== 'browser') { this.skip(); }
		const { BrowserViewMainService } = await import('../../electron-main/browserViewMainService.js');
		for (const cause of ['close', 'navigate']) {
			const closed = new Emitter<void>(), navigated = new Emitter<void>();
			try {
				const problem = { site: 'atcoder' as const, nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' };
				let cancellations = 0;
				const view = { owner: { mainWindowId: 1 }, session: { storageScope: BrowserViewStorageScope.Ephemeral, electronSession: { cookies: cookieFixture().cookies } }, onDidClose: closed.event, onDidNavigate: navigated.event, onDidChangeLoadingState: Event.None, getWebContentsView: () => ({ webContents: { getURL: () => problem.url, isDestroyed: () => false, isLoading: () => false } }) };
				let started!: () => void; const ready = new Promise<void>(resolve => { started = resolve; });
				const service = mainService(BrowserViewMainService.prototype, { ojReads: new Map(), cancelledOjStatementReads: new Set(), _getBrowserView: () => view, resolveBrowserProblem: async () => problem, readStatementDocument: async (_session: unknown, _problem: unknown, signal: AbortSignal) => { started(); return new Promise((_resolve, fail) => { signal.addEventListener('abort', () => { cancellations++; fail(signal.reason); }, { once: true }); }); } }) as BrowserViewMainService;
				const rejected = assert.rejects(service.readBrowserOjProblem('view', 1, problem, 'browser-get'), /oj-statement-cancelled/);
				await ready;
				if (cause === 'close') { closed.fire(); } else { navigated.fire(); }
				assert.strictEqual(cancellations, 1); await rejected;
				closed.fire(); navigated.fire(); assert.strictEqual(cancellations, 1, 'retired browser watchers cannot cancel another read');
			} finally { closed.dispose(); navigated.dispose(); }
		}
	});
});
