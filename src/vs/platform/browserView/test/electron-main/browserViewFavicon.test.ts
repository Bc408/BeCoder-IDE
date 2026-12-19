/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { EventEmitter } from 'events';
import { BrowserView } from '../../electron-main/browserView.js';
import { BrowserViewFavicon } from '../../electron-main/browserViewFavicon.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';

suite('Browser favicon ownership', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	function fixture(fetch: (url: string) => Promise<Response>, onChange?: () => void) {
		let page = 'https://example.com/first', disposed = false;
		const updates: unknown[] = [], history: unknown[] = [];
		const contents = Object.assign(new EventEmitter(), { ipc: new EventEmitter(), getURL: () => page, isDestroyed: () => disposed, session: { fetch } });
		const cache = new Map<string, Promise<string>>();
		// Register the production listeners without constructing an unrelated native window.
		const view = Object.assign(Object.create(BrowserView.prototype), {
			_view: { webContents: contents }, _faviconRequestCache: cache, _faviconRequestVersion: 0,
			_favicon: new BrowserViewFavicon(page, favicon => { updates.push({ favicon }); onChange?.(); }),
			_isDisposed: false,
			_currentHistoryHandle: { update: (value: unknown) => history.push(value) },
			session: { trust: { installCertErrorHandler() { } } }
		});
		view.setupEventListeners();
		const update = (urls: string[]) => contents.listeners('page-favicon-updated')[0](undefined, urls);
		return { update, updates, history, cache, reload: () => contents.emit('will-navigate', { url: page }), navigate: () => { page = 'https://example.com/second'; }, dispose: () => { disposed = true; view._isDisposed = true; } };
	}

	function deferred<T>() {
		let resolve!: (value: T) => void;
		return { promise: new Promise<T>(accept => { resolve = accept; }), resolve: (value: T) => resolve(value) };
	}

	test('a late old favicon cannot replace the latest event or its history', async () => {
		const old = deferred<Response>();
		const f = fixture(async () => old.promise);
		const first = f.update(['https://example.com/old.png']);
		await f.update(['data:image/png;base64,bmV3']);
		old.resolve(new Response('old', { headers: { 'Content-Type': 'image/png' } })); await first;
		assert.deepStrictEqual(f.updates, [{ favicon: 'data:image/png;base64,bmV3' }]);
		assert.deepStrictEqual(f.history, f.updates);
	});

	test('navigation or disposal drops an outstanding favicon', async () => {
		for (const action of ['navigate', 'dispose'] as const) {
			const result = deferred<Response>(), f = fixture(async () => result.promise);
			const updating = f.update(['https://example.com/icon.png']); f[action]();
			result.resolve(new Response('icon', { headers: { 'Content-Type': 'image/png' } })); await updating;
			assert.deepStrictEqual(f.updates, []); assert.deepStrictEqual(f.history, []);
		}
	});

	test('same-URL navigation invalidates a failed request before trying another candidate', async () => {
		const result = deferred<Response>();
		const requests: string[] = [];
		const f = fixture(async url => { requests.push(url); return result.promise; });
		const first = 'https://example.com/old.png';
		const updating = f.update([first, 'https://example.com/other.png']);
		f.reload();
		result.resolve(new Response('', { status: 503 }));
		await updating;
		assert.deepStrictEqual({ requests, updates: f.updates, history: f.history }, { requests: [first], updates: [], history: [] });
	});

	test('synchronous navigation from the change event cannot write into the new history entry', async () => {
		const f = fixture(async () => new Response(), () => f.navigate());
		const favicon = 'data:image/png;base64,bmV3';
		await f.update([favicon]);
		assert.deepStrictEqual(f.updates, [{ favicon }]);
		assert.deepStrictEqual(f.history, []);
	});

	test('a failed request can recover on a later event', async () => {
		let calls = 0;
		const f = fixture(async () => ++calls === 1 ? new Response('', { status: 503 }) : new Response('icon', { headers: { 'Content-Type': 'image/png' } }));
		await f.update(['https://example.com/icon.png']); await f.update(['https://example.com/icon.png']);
		assert.strictEqual(calls, 2); assert.strictEqual(f.updates.length, 1);
	});

	test('distinct icons have bounded cache retention and repeated icons reuse their request', async () => {
		let calls = 0;
		const f = fixture(async () => { calls++; return new Response('icon', { headers: { 'Content-Type': 'image/png' } }); });
		for (let i = 0; i < 100; i++) { await f.update(['https://example.com/' + i + '.png']); }
		assert.ok(f.cache.size <= 32);
		await f.update(['https://example.com/99.png']);
		assert.strictEqual(calls, 100);
	});
});

suite('BrowserViewFavicon', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const url = 'http://127.0.0.1:8123/';
	const originalFavicon = 'data:image/svg+xml;base64,original';
	const failedUrl = 'http://favicon-recovery-test.invalid/';

	test('reports no cross-host error favicon and restores it on return without another favicon update', () => {
		const changes: (string | undefined)[] = [];
		const favicon = new BrowserViewFavicon(url, value => changes.push(value));
		favicon.update(originalFavicon);
		const original = favicon.value;
		favicon.didFailLoad(failedUrl);
		const failed = favicon.value;

		const errorPageUpdate = favicon.update(undefined);
		favicon.didNavigate(url);
		const recovered = favicon.value;
		favicon.didNavigate(url);
		const reloaded = favicon.value;

		assert.deepStrictEqual({ original, failed, errorPageUpdate, recovered, reloaded, changes }, {
			original: originalFavicon,
			failed: undefined,
			errorPageUpdate: false,
			recovered: originalFavicon,
			reloaded: originalFavicon,
			changes: [originalFavicon, undefined, originalFavicon],
		});
	});

	test('retains the document favicon across repeated failed loads', () => {
		const favicon = new BrowserViewFavicon(url, () => { });
		favicon.update(originalFavicon);
		favicon.didFailLoad(failedUrl);
		favicon.didFailLoad('http://another-failed-host.invalid/');
		const failed = favicon.value;
		favicon.didNavigate(url);

		assert.deepStrictEqual({ failed, recovered: favicon.value }, { failed: undefined, recovered: originalFavicon });
	});

	test('clears the retained icon on successful cross-host navigation', () => {
		const changes: (string | undefined)[] = [];
		const favicon = new BrowserViewFavicon(url, value => changes.push(value));
		favicon.update(originalFavicon);
		favicon.didFailLoad(failedUrl);
		const otherUrl = 'https://example.com/';
		favicon.didNavigate(otherUrl);
		const otherHost = favicon.value;
		favicon.update('other favicon');
		const updated = favicon.value;
		favicon.didNavigate(url);

		assert.deepStrictEqual({ otherHost, updated, returned: favicon.value, changes }, {
			otherHost: undefined,
			updated: 'other favicon',
			returned: undefined,
			changes: [originalFavicon, undefined, 'other favicon', undefined],
		});
	});

	test('clears the displayed icon on direct successful cross-host navigation', () => {
		const changes: (string | undefined)[] = [];
		const favicon = new BrowserViewFavicon(url, value => changes.push(value));
		favicon.update(originalFavicon);
		favicon.didNavigate('https://example.com/');

		assert.deepStrictEqual({ value: favicon.value, changes }, {
			value: undefined,
			changes: [originalFavicon, undefined],
		});
	});

	test('preserves same-host favicons across navigation and load failures', () => {
		const changes: (string | undefined)[] = [];
		const favicon = new BrowserViewFavicon(url, value => changes.push(value));
		favicon.update(originalFavicon);
		favicon.didNavigate(`${url}next`);
		const navigated = favicon.value;
		favicon.didFailLoad(`${url}unavailable`);
		const failed = favicon.value;
		favicon.didNavigate(url);

		assert.deepStrictEqual({ navigated, failed, recovered: favicon.value, changes }, {
			navigated: originalFavicon,
			failed: originalFavicon,
			recovered: originalFavicon,
			changes: [originalFavicon],
		});
	});

	test('preserves the document favicon across a same-document URL change', () => {
		const favicon = new BrowserViewFavicon(url, () => { });
		favicon.update(originalFavicon);
		favicon.didNavigate(url + '#section');

		assert.strictEqual(favicon.value, originalFavicon);
	});

	test('does not restore a favicon that was removed by the successful document', () => {
		const changes: (string | undefined)[] = [];
		const favicon = new BrowserViewFavicon(url, value => changes.push(value));
		favicon.update(originalFavicon);
		favicon.update(undefined);
		favicon.didFailLoad(failedUrl);
		favicon.didNavigate(url);

		assert.deepStrictEqual({ value: favicon.value, changes }, { value: undefined, changes: [originalFavicon, undefined] });
	});
});
