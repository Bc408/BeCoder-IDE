/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { test } from 'node:test';
import { openAccount, loginRows, mergeLoginRow, sites } from '../src/views/loginModel';
import type { OjAdapter } from '../src/adapters/adapter';
import { loginContent } from '../src/views/loginContent';

const defaultWorkspace = { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }), onDidChangeConfiguration: () => ({ dispose() { } }) };

test('fast login probes publish before slow Lanqiao and failures remain unknown', async () => {
	const pending = Promise.withResolvers<import('../src/domain').LoginSummary>(), updates: unknown[] = [];
	const adapters = sites.map(site => ({ site, loginSummary: async () => site === 'lanqiao' ? pending.promise : site === 'atcoder' ? Promise.reject(new Error('offline')) : { site, state: 'signed-in' } })) as unknown as OjAdapter[];
	const reading = Reflect.apply(loginRows, undefined, [adapters, new AbortController().signal, (row: unknown) => updates.push(row)]);
	try {
		await new Promise(resolve => setImmediate(resolve));
		assert.strictEqual(updates.length, 4);
		assert.ok(updates.some(row => Reflect.get(row as object, 'site') === 'atcoder' && Reflect.get(row as object, 'state') === 'unknown' && Reflect.get(row as object, 'checkState') === 'failed'));
	} finally { pending.resolve({ site: 'lanqiao', state: 'signed-in' }); await reading; }
});

test('ACM checkbox follows all accounts, sends a boolean action and updates without replacing focused controls', () => {
	const { JSDOM } = require('jsdom');
	const names = { luogu: 'Luogu', atcoder: 'AtCoder', codeforces: 'Codeforces', nowcoder: 'Nowcoder', lanqiao: 'Lanqiao' };
	const icons = Object.fromEntries(sites.map(site => [site, 'https://local.test/' + site + '.png'])) as typeof names;
	for (const enabled of [false, true]) {
		const messages: unknown[] = [];
		const dom = new JSDOM(loginContent(sites.map(site => ({ site, state: 'signed-out', checkState: 'complete' })), names, { 'signed-in': 'Signed in', 'signed-out': 'Signed out', unknown: 'Unknown', unavailable: 'Unavailable' }, icons, 'https://local.test', 'test-nonce', { enabled, label: 'ACM <Mode>' }, { enabled: !enabled, label: 'Contests <Folders>' }), { runScripts: 'dangerously', beforeParse(window: any) { window.acquireVsCodeApi = () => ({ postMessage: (value: unknown) => messages.push(value) }); } });
		try {
			const document = dom.window.document;
			const checkbox = document.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
			assert.ok(checkbox, 'the sidebar exposes the native ACM checkbox');
			assert.strictEqual(checkbox.checked, enabled);
			assert.strictEqual(checkbox.closest('label')?.textContent, 'ACM <Mode>', 'the accessible label is escaped');
			const gap = document.querySelector('[data-site="lanqiao"]')!.nextElementSibling as HTMLElement;
			assert.strictEqual(gap.getAttribute('aria-hidden'), 'true');
			assert.strictEqual(gap.nextElementSibling, checkbox.closest('label'), 'a blank account row separates Lanqiao from the mode');
			assert.strictEqual(dom.window.getComputedStyle(gap).height, '30px');
			messages.length = 0;
			checkbox.focus(); checkbox.click();
			assert.strictEqual(JSON.stringify(messages), JSON.stringify([{ action: 'setAcmMode', enabled: !enabled }]));
			dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { acmMode: enabled } }));
			assert.strictEqual(checkbox.checked, enabled, 'host state restores or synchronizes the native checkbox');
			assert.strictEqual(document.activeElement, checkbox);
			assert.strictEqual(messages.length, 1, 'host updates do not emit another setting write');
			const account = document.querySelector('[data-site="atcoder"] button') as HTMLButtonElement;
			account.focus();
			dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { acmMode: !enabled, rows: [{ site: 'atcoder', state: 'signed-in', text: 'Signed in · user' }] } }));
			assert.strictEqual(document.activeElement, account);
			account.click();
			assert.strictEqual(JSON.stringify(messages.at(-1)), '{"site":"atcoder"}');
			const contests = document.querySelector('.group-by-contest input') as HTMLInputElement;
			assert.strictEqual(contests.checked, !enabled);
			assert.strictEqual(contests.closest('label')?.textContent, 'Contests <Folders>');
			contests.focus(); contests.click();
			assert.strictEqual(JSON.stringify(messages.at(-1)), JSON.stringify({ action: 'setGroupByContest', enabled }));
			dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { groupByContest: !enabled } }));
			assert.strictEqual(contests.checked, !enabled);
			assert.strictEqual(document.activeElement, contests);
			assert.strictEqual(messages.length, 3, 'host synchronization must not send another preference action');
		} finally { dom.window.close(); }
	}
});

async function withAcmSettings(initial: unknown, run: (fixture: {
	resolve: (newWindow?: boolean) => { document: Document; send: (message: unknown) => void; posts: any[]; dispose: () => void };
	change: (value: unknown, key?: string) => void;
	writes: { section: string; key: string; value: unknown; target: unknown }[];
	errors: string[];
	commands: string[];
	fail: (error: Error) => void;
	delay: () => { started: Promise<void>; release: () => void };
}) => Promise<void>): Promise<void> {
	const Module = require('module'), original = Module._load, { JSDOM } = require('jsdom');
	const listeners = new Set<(event: { affectsConfiguration: (key: string) => boolean }) => void>();
	const writes: { section: string; key: string; value: unknown; target: unknown }[] = [], errors: string[] = [], commands: string[] = [], doms: any[] = [];
	const values: Record<string, unknown> = { acmMode: initial };
	let failure: Error | undefined, pending: { wait: Promise<void>; started: () => void } | undefined;
	const change = (next: unknown, key = 'becoder.ojConnect.acmMode') => { values[key.slice('becoder.ojConnect.'.length)] = next; for (const listener of listeners) { listener({ affectsConfiguration: candidate => candidate === key }); } };
	const mock = {
		l10n: { t: (text: string, ...args: unknown[]) => text.replace(/\{(\d+)\}/g, (_match: string, index: string) => String(args[Number(index)])) },
		Uri: { joinPath: () => ({ toString: () => 'https://local.test/icon.png' }) },
		ConfigurationTarget: { Global: 1 },
		workspace: {
			getConfiguration: (section: string) => ({ get: (key: string, fallback: unknown) => section === 'becoder.ojConnect' ? values[key] ?? fallback : fallback, update: async (key: string, next: unknown, target: unknown) => { writes.push({ section, key, value: next, target }); const held = pending; pending = undefined; if (held) { held.started(); await held.wait; } if (failure) { throw failure; } change(next, section + '.' + key); } }),
			onDidChangeConfiguration: (listener: (event: { affectsConfiguration: (key: string) => boolean }) => void) => { listeners.add(listener); return { dispose: () => listeners.delete(listener) }; }
		},
		window: { showErrorMessage: async (text: string) => { errors.push(text); } }
	};
	Module._load = function (id: string, ...args: unknown[]) { return id === 'vscode' ? mock : original.call(this, id, ...args); };
	delete require.cache[require.resolve('../src/views/loginView')];
	let login: import('../src/views/loginView').LoginView | undefined;
	const peers: import('../src/views/loginView').LoginView[] = [];
	try {
		const { LoginView } = require('../src/views/loginView');
		login = new LoginView({ extensionUri: {} }, [], async (command: string) => { commands.push(command); }, async () => undefined);
		await run({
			resolve: (newWindow = false) => {
				const owner = newWindow ? new LoginView({ extensionUri: {} }, [], async () => undefined, async () => undefined) : login!;
				if (newWindow) { peers.push(owner); }
				let receive!: (message: unknown) => void, dispose!: () => void;
				let dom: any = null;
				const posts: any[] = [], disposable = () => ({ dispose() { } });
				const view = { visible: true, webview: { options: {}, html: '', cspSource: 'https://local.test', asWebviewUri: (uri: unknown) => uri, postMessage: async (message: unknown) => { posts.push(message); dom?.window.dispatchEvent(new dom.window.MessageEvent('message', { data: message })); return true; }, onDidReceiveMessage: (listener: typeof receive) => { receive = listener; return disposable(); } }, onDidChangeVisibility: disposable, onDidDispose: (listener: () => void) => { dispose = listener; return disposable(); } };
				owner.resolveWebviewView(view as unknown as import('vscode').WebviewView);
				dom = new JSDOM(view.webview.html, { runScripts: 'dangerously', beforeParse(window: any) { window.acquireVsCodeApi = () => ({ postMessage: receive }); } });
				doms.push(dom);
				return { document: dom.window.document, send: receive, posts, dispose };
			}, change, writes, errors, commands, fail: error => { failure = error; }, delay: () => {
				let release!: () => void, signalStarted!: () => void;
				const started = new Promise<void>(resolve => { signalStarted = resolve; });
				pending = { wait: new Promise<void>(resolve => { release = resolve; }), started: signalStarted };
				return { started, release };
			}
		});
	} finally { login?.dispose(); for (const peer of peers) { peer.dispose(); } for (const dom of doms) { dom.window.close(); } Module._load = original; delete require.cache[require.resolve('../src/views/loginView')]; }
}

test('ACM selection saves globally, synchronizes live settings and reconstructs from the current preference', async () => {
	await withAcmSettings(undefined, async fixture => {
		const first = fixture.resolve(), checkbox = first.document.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
		assert.ok(checkbox, 'ACM defaults to a visible unchecked native control');
		assert.strictEqual(checkbox.checked, false);
		const otherWindow = fixture.resolve(true), otherCheckbox = otherWindow.document.querySelector('input[type="checkbox"]') as HTMLInputElement;
		checkbox.focus(); checkbox.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual(fixture.writes, [{ section: 'becoder.ojConnect', key: 'acmMode', value: true, target: 1 }]);
		assert.strictEqual(checkbox.checked, true);
		assert.strictEqual(otherCheckbox.checked, true, 'the setting event synchronizes a separate window controller');
		assert.strictEqual(first.document.activeElement, checkbox);
		assert.strictEqual(first.posts.at(-1).acmMode, true);
		const count = first.posts.length;
		fixture.change(true, 'editor.fontSize');
		assert.strictEqual(first.posts.length, count, 'unrelated configuration does not refresh the accounts');
		fixture.change(false);
		assert.strictEqual(checkbox.checked, false, 'an external settings or other-window event updates the open sidebar');
		assert.strictEqual(otherCheckbox.checked, false);
		fixture.change(true);
		first.dispose();
		const recreated = fixture.resolve();
		assert.strictEqual((recreated.document.querySelector('input[type="checkbox"]') as HTMLInputElement).checked, true);
		recreated.send({ ready: true });
		assert.strictEqual(recreated.posts.at(-1).acmMode, true);
		const disposedPosts = first.posts.length;
		fixture.change(false);
		assert.strictEqual((recreated.document.querySelector('input[type="checkbox"]') as HTMLInputElement).checked, false);
		assert.strictEqual(first.posts.length, disposedPosts, 'the old view no longer receives configuration changes');
		assert.deepStrictEqual(fixture.errors, []);
	});
});

test('failed ACM persistence restores the actual setting and reports the existing user-facing error', async () => {
	await withAcmSettings(true, async fixture => {
		const view = fixture.resolve(), checkbox = view.document.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
		assert.ok(checkbox);
		assert.strictEqual(checkbox.checked, true);
		fixture.fail(new Error('atcoder-login-required'));
		checkbox.focus(); checkbox.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.strictEqual(checkbox.checked, true, 'the UI cannot claim an unsaved preference');
		assert.strictEqual(view.document.activeElement, checkbox);
		assert.deepStrictEqual(fixture.errors, ['OJ Connect: Sign in to AtCoder from the OJ Connect sidebar.']);
	});
});

test('ACM host messages accept only the exact action and boolean payload', async () => {
	await withAcmSettings(false, async fixture => {
		const view = fixture.resolve();
		for (const message of [null, [], { action: 'setAcmMode' }, { enabled: true }, { action: 'setAcmMode', enabled: 'true' }, { action: 'setAcmMode', enabled: 1 }, { action: 'other', enabled: true }, { action: 'setAcmMode', enabled: true, site: 'luogu' }, { action: 'setAcmMode', enabled: true, ready: true }, { action: 'setAcmMode', enabled: true, extra: false }]) { view.send(message); }
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual(fixture.writes, []);
		assert.deepStrictEqual(fixture.commands, []);
		view.send({ action: 'setAcmMode', enabled: true });
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual(fixture.writes, [{ section: 'becoder.ojConnect', key: 'acmMode', value: true, target: 1 }]);
	});
});

test('contest folders default on and preserve an explicit personal false', async () => {
	for (const enabled of [undefined, false, true]) {
		await withAcmSettings(false, async fixture => {
			if (enabled !== undefined) { fixture.change(enabled, 'becoder.ojConnect.groupByContest'); }
			const view = fixture.resolve(), checkbox = view.document.querySelector('.group-by-contest input') as HTMLInputElement | null;
			assert.ok(checkbox, 'the sidebar exposes the contest-directory preference');
			assert.strictEqual(checkbox.checked, enabled ?? true);
			assert.strictEqual(checkbox.closest('label')?.textContent, 'Create Subfolders for Contests');
			assert.strictEqual(view.document.querySelector('.acm-mode')?.nextElementSibling, checkbox.closest('label'), 'the matching option follows ACM Mode immediately');
			const mode = view.document.querySelector('.acm-mode')!;
			assert.strictEqual(view.document.defaultView!.getComputedStyle(checkbox.closest('label')!).display, view.document.defaultView!.getComputedStyle(mode).display);
			view.send({ ready: true });
			assert.strictEqual(view.posts.at(-1).groupByContest, enabled ?? true);
			assert.deepStrictEqual(fixture.writes, [], 'default-on must not rewrite an explicit preference');
		});
	}
});

test('contest and reading-side preference writes remain independent while one setting is pending', async () => {
	await withAcmSettings(false, async fixture => {
		const view = fixture.resolve(), held = fixture.delay();
		view.send({ action: 'setGroupByContest', enabled: false });
		await held.started;
		view.send({ action: 'setStatementOnLeft', enabled: true });
		await new Promise(resolve => setImmediate(resolve));
		assert.deepStrictEqual(fixture.writes.map(({ key, value }) => ({ key, value })), [{ key: 'groupByContest', value: false }, { key: 'statementOnLeft', value: true }]);
		view.send({ action: 'setGroupByContest', enabled: true });
		held.release();
		await new Promise(resolve => setImmediate(resolve));
		assert.deepStrictEqual(fixture.writes.map(({ key, value }) => ({ key, value })), [{ key: 'groupByContest', value: false }, { key: 'statementOnLeft', value: true }, { key: 'groupByContest', value: true }]);
		assert.strictEqual((view.document.querySelector('.group-by-contest input') as HTMLInputElement).checked, true);
		assert.strictEqual((view.document.querySelector('.statement-on-left input') as HTMLInputElement).checked, true);
		assert.deepStrictEqual(fixture.errors, []);
	});
});

test('contest selection saves globally and native changes update both controls without replacing focus', async () => {
	await withAcmSettings(false, async fixture => {
		const view = fixture.resolve(), checkbox = view.document.querySelector('.group-by-contest input') as HTMLInputElement | null;
		assert.ok(checkbox);
		const peer = fixture.resolve(true), peerCheckbox = peer.document.querySelector('.group-by-contest input') as HTMLInputElement;
		checkbox.focus(); checkbox.click();
		await new Promise(resolve => setImmediate(resolve));
		assert.deepStrictEqual(fixture.writes, [{ section: 'becoder.ojConnect', key: 'groupByContest', value: false, target: 1 }]);
		assert.strictEqual(checkbox.checked, false);
		assert.strictEqual(peerCheckbox.checked, false);
		fixture.change(true, 'becoder.ojConnect.acmMode');
		fixture.change(true, 'becoder.ojConnect.groupByContest');
		assert.strictEqual((view.document.querySelector('.acm-mode input') as HTMLInputElement).checked, true);
		assert.strictEqual(checkbox.checked, true);
		assert.strictEqual(view.document.activeElement, checkbox);
		assert.strictEqual(view.document.querySelector('.group-by-contest input'), checkbox);
		assert.strictEqual(view.posts.at(-1).groupByContest, true);
		assert.strictEqual(view.posts.at(-1).acmMode, true);
		view.dispose();
		const recreated = fixture.resolve();
		assert.strictEqual((recreated.document.querySelector('.group-by-contest input') as HTMLInputElement).checked, true);
		assert.deepStrictEqual(fixture.errors, []);
	});
});

test('contest-directory host messages reject extra keys and non-boolean payloads', async () => {
	await withAcmSettings(false, async fixture => {
		const view = fixture.resolve();
		for (const message of [null, [], { action: 'setGroupByContest' }, { enabled: false }, { action: 'setGroupByContest', enabled: 'false' }, { action: 'setGroupByContest', enabled: 0 }, { action: 'setGroupByContest', enabled: false, site: 'luogu' }, { action: 'setGroupByContest', enabled: false, ready: true }, { action: 'setGroupByContest', enabled: false, extra: false }]) { view.send(message); }
		await new Promise(resolve => setImmediate(resolve));
		assert.deepStrictEqual(fixture.writes, []);
		assert.deepStrictEqual(fixture.commands, []);
		view.send({ action: 'setGroupByContest', enabled: false });
		await new Promise(resolve => setImmediate(resolve));
		assert.deepStrictEqual(fixture.writes, [{ section: 'becoder.ojConnect', key: 'groupByContest', value: false, target: 1 }]);
	});
});

test('failed contest-directory persistence shows its reason and restores the actual host preference', async () => {
	await withAcmSettings(false, async fixture => {
		const view = fixture.resolve(), checkbox = view.document.querySelector('.group-by-contest input') as HTMLInputElement | null;
		assert.ok(checkbox);
		const held = fixture.delay();
		fixture.fail(new Error('atcoder-login-required'));
		checkbox.focus(); checkbox.click();
		await held.started;
		fixture.change(false, 'becoder.ojConnect.groupByContest');
		held.release();
		await new Promise(resolve => setImmediate(resolve));
		assert.strictEqual(checkbox.checked, false, 'failure restores the current host value rather than the initial snapshot');
		assert.strictEqual(view.posts.at(-1).groupByContest, false);
		assert.strictEqual(view.document.activeElement, checkbox);
		assert.deepStrictEqual(fixture.errors, ['OJ Connect: Sign in to AtCoder from the OJ Connect sidebar.']);
	});
});

test('rapid setting toggles cannot let an older asynchronous write overwrite the latest intent', async () => {
	await withAcmSettings(false, async fixture => {
		const view = fixture.resolve(), held = fixture.delay();
		assert.ok(view.document.querySelector('.group-by-contest input'));
		view.send({ action: 'setGroupByContest', enabled: false });
		await held.started;
		view.send({ action: 'setGroupByContest', enabled: true });
		view.send({ action: 'setGroupByContest', enabled: false });
		view.send({ action: 'setGroupByContest', enabled: true });
		await new Promise(resolve => setImmediate(resolve));
		try { assert.strictEqual(fixture.writes.length, 1, 'only the first asynchronous configuration write may run until it settles'); }
		finally { held.release(); }
		await new Promise(resolve => setImmediate(resolve));
		assert.deepStrictEqual(fixture.writes.map(write => write.value), [false, true]);
		assert.strictEqual(view.posts.at(-1).groupByContest, true);
		assert.strictEqual((view.document.querySelector('.group-by-contest input') as HTMLInputElement).checked, true);
	});
});

test('statement side defaults off, follows contest folders, and never infers a preference from the old panel location', async () => {
	for (const value of [undefined, false, true, 'true', 1]) {
		await withAcmSettings(false, async fixture => {
			fixture.change('one', 'becoder.ojConnect.panelLocation');
			if (value !== undefined) { fixture.change(value, 'becoder.ojConnect.statementOnLeft'); }
			const view = fixture.resolve(), checkbox = view.document.querySelector('.statement-on-left input') as HTMLInputElement | null;
			assert.ok(checkbox, 'the sidebar exposes the statement-side preference');
			assert.strictEqual(checkbox.checked, value === true);
			assert.strictEqual(checkbox.closest('label')?.textContent, 'Show Statement on the Left');
			assert.strictEqual(view.document.querySelector('.group-by-contest')?.nextElementSibling, checkbox.closest('label'));
			assert.strictEqual(view.document.defaultView!.getComputedStyle(checkbox.closest('label')!).display, 'flex');
			view.send({ ready: true });
			assert.strictEqual(view.posts.at(-1).statementOnLeft, value === true);
			assert.deepStrictEqual(fixture.writes, [], 'reading a preference does not migrate or rewrite settings');
		});
	}
});

test('statement side saves globally and native changes synchronize open controls without navigation or focus changes', async () => {
	await withAcmSettings(false, async fixture => {
		const view = fixture.resolve(), checkbox = view.document.querySelector('.statement-on-left input') as HTMLInputElement | null;
		assert.ok(checkbox);
		const peer = fixture.resolve(true), peerCheckbox = peer.document.querySelector('.statement-on-left input') as HTMLInputElement;
		checkbox.focus(); checkbox.click();
		await new Promise(resolve => setImmediate(resolve));
		assert.deepStrictEqual(fixture.writes, [{ section: 'becoder.ojConnect', key: 'statementOnLeft', value: true, target: 1 }]);
		assert.strictEqual(checkbox.checked, true);
		assert.strictEqual(peerCheckbox.checked, true);
		fixture.change(false, 'becoder.ojConnect.statementOnLeft');
		assert.strictEqual(checkbox.checked, false);
		assert.strictEqual(peerCheckbox.checked, false);
		assert.strictEqual(view.document.activeElement, checkbox);
		assert.strictEqual(view.document.querySelector('.statement-on-left input'), checkbox, 'synchronization preserves the actual control');
		assert.deepStrictEqual(fixture.commands, [], 'changing the preference never performs an editor action');
		assert.strictEqual(fixture.writes.length, 1, 'native synchronization never echoes another write');
		fixture.change(true, 'becoder.ojConnect.statementOnLeft');
		view.dispose();
		const recreated = fixture.resolve();
		assert.strictEqual((recreated.document.querySelector('.statement-on-left input') as HTMLInputElement).checked, true);
		assert.deepStrictEqual(fixture.errors, []);
	});
});

test('statement-side messages accept only the exact action with a boolean value', async () => {
	await withAcmSettings(false, async fixture => {
		const view = fixture.resolve();
		for (const message of [null, [], { action: 'setStatementOnLeft' }, { enabled: true }, { action: 'setStatementOnLeft', enabled: 'true' }, { action: 'setStatementOnLeft', enabled: 1 }, { action: 'setStatementOnLeft', enabled: true, site: 'luogu' }, { action: 'setStatementOnLeft', enabled: true, ready: true }, { action: 'setStatementOnLeft', enabled: true, extra: false }]) { view.send(message); }
		await new Promise(resolve => setImmediate(resolve));
		assert.deepStrictEqual(fixture.writes, []);
		assert.deepStrictEqual(fixture.commands, []);
		view.send({ action: 'setStatementOnLeft', enabled: true });
		await new Promise(resolve => setImmediate(resolve));
		assert.deepStrictEqual(fixture.writes, [{ section: 'becoder.ojConnect', key: 'statementOnLeft', value: true, target: 1 }]);
	});
});

test('failed statement-side persistence restores the current host value and reports the existing error', async () => {
	await withAcmSettings(false, async fixture => {
		const view = fixture.resolve(), checkbox = view.document.querySelector('.statement-on-left input') as HTMLInputElement | null;
		assert.ok(checkbox);
		const held = fixture.delay();
		fixture.fail(new Error('atcoder-login-required'));
		checkbox.focus(); checkbox.click();
		await held.started;
		fixture.change(true, 'becoder.ojConnect.statementOnLeft');
		held.release();
		await new Promise(resolve => setImmediate(resolve));
		assert.strictEqual(checkbox.checked, true);
		assert.strictEqual(view.posts.at(-1).statementOnLeft, true);
		assert.strictEqual(view.document.activeElement, checkbox);
		assert.deepStrictEqual(fixture.errors, ['OJ Connect: Sign in to AtCoder from the OJ Connect sidebar.']);
	});
});

test('rapid statement-side clicks persist the latest intent after the active write settles', async () => {
	await withAcmSettings(false, async fixture => {
		const view = fixture.resolve(), checkbox = view.document.querySelector('.statement-on-left input') as HTMLInputElement | null;
		assert.ok(checkbox);
		const held = fixture.delay();
		checkbox.focus(); checkbox.click();
		await held.started;
		checkbox.click(); checkbox.click(); checkbox.click();
		await new Promise(resolve => setImmediate(resolve));
		try { assert.strictEqual(fixture.writes.length, 1, 'configuration writes cannot overlap'); }
		finally { held.release(); }
		await new Promise(resolve => setImmediate(resolve));
		assert.deepStrictEqual(fixture.writes, [
			{ section: 'becoder.ojConnect', key: 'statementOnLeft', value: true, target: 1 },
			{ section: 'becoder.ojConnect', key: 'statementOnLeft', value: false, target: 1 }
		]);
		assert.strictEqual(checkbox.checked, false);
		assert.strictEqual(view.posts.at(-1).statementOnLeft, false);
		assert.strictEqual(view.document.activeElement, checkbox);
	});
});

test('account HTML has isolated name buttons, inert states, local icons and live updates', () => {
	const { JSDOM } = require('jsdom');
	const rows = sites.map(site => ({ site, checkState: 'complete' as const, state: site === 'luogu' ? 'signed-in' as const : site === 'codeforces' ? 'unavailable' as const : 'signed-out' as const, label: site === 'luogu' ? '<script>unsafe</script>' : undefined }));
	const names = { luogu: 'Luogu', atcoder: 'AtCoder', codeforces: 'Codeforces', nowcoder: 'Nowcoder', lanqiao: 'Lanqiao' };
	const icons = Object.fromEntries(sites.map(site => [site, 'https://local.test/' + site + '.png'])) as typeof names;
	const html = loginContent(rows, names, { 'signed-in': 'Signed in', 'signed-out': 'Signed out', unknown: 'Unknown', unavailable: 'Unavailable' }, icons, 'https://local.test', 'test-nonce');
	const messages: unknown[] = [];
	const dom = new JSDOM(html, { runScripts: 'dangerously', beforeParse(window: any) { window.acquireVsCodeApi = () => ({ postMessage: (value: unknown) => messages.push(value) }); } });
	try {
		const document = dom.window.document;
		assert.strictEqual(document.querySelectorAll('button').length, 5);
		assert.strictEqual(document.querySelectorAll('script').length, 1, 'account labels cannot inject markup');
		assert.strictEqual(JSON.stringify(messages.shift()), '{"ready":true}', 'each recreated webview requests the current summary');
		for (const element of document.querySelectorAll('.status, img, .account')) { (element as HTMLElement).click(); }
		assert.deepStrictEqual(messages, [], 'only a site name can navigate');
		(document.querySelector('[data-site="codeforces"] button') as HTMLButtonElement).click();
		assert.deepStrictEqual(messages, [], 'unconnected sites stay inert');
		const button = document.querySelector('[data-site="atcoder"] button') as HTMLButtonElement;
		button.focus(); button.click();
		assert.strictEqual(JSON.stringify(messages), '[{"site":"atcoder"}]');
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { rows: [{ site: 'atcoder', state: 'signed-in', text: 'Signed in · user' }] } }));
		assert.strictEqual(document.querySelector('[data-site="atcoder"]')?.getAttribute('data-state'), 'signed-in');
		assert.strictEqual(document.querySelector('[data-site="atcoder"] .status')?.textContent, 'Signed in · user');
		assert.strictEqual(document.activeElement, button, 'summary refresh does not rebuild the focused button');
	} finally { dom.window.close(); }
});
test('all five sites share localized sign-in text and preserve the original account name', () => {
	const { JSDOM } = require('jsdom');
	const names = { luogu: 'Luogu', atcoder: 'AtCoder', codeforces: 'Codeforces', nowcoder: 'Nowcoder', lanqiao: 'Lanqiao' };
	const icons = Object.fromEntries(sites.map(site => [site, 'https://local.test/' + site + '.png'])) as typeof names;
	for (const signedIn of ['Signed in', '已登录']) {
		for (const label of ['选手 <Name> & "007"', undefined]) {
			const rows = sites.map(site => ({ site, state: 'signed-in' as const, checkState: 'complete' as const, label }));
			const dom = new JSDOM(loginContent(rows, names, { 'signed-in': signedIn, 'signed-out': 'Signed out', unknown: 'Unknown', unavailable: 'Unavailable' }, icons, 'https://local.test', 'test-nonce'));
			try {
				const expected = label ? signedIn + ' · ' + label : signedIn;
				for (const site of sites) {
					const row = dom.window.document.querySelector('[data-site="' + site + '"]');
					assert.strictEqual(row.querySelector('.identity').textContent, expected);
					assert.strictEqual(row.querySelector('.status').title, expected);
					assert.strictEqual(row.querySelector('.confirmation'), null);
				}
			} finally { dom.window.close(); }
		}
	}
});

test('login summaries keep failures unknown and unsupported sites unavailable', async () => {
	const rows = await loginRows([{ site: 'luogu', loginSummary: async () => ({ site: 'luogu', state: 'signed-in', label: 'User' }) }, { site: 'atcoder', loginSummary: async () => { throw new Error('offline'); } }] as unknown as OjAdapter[], new AbortController().signal);
	assert.deepStrictEqual(rows.map(row => [row.site, row.state]), [['luogu', 'signed-in'], ['atcoder', 'unknown'], ['codeforces', 'unavailable'], ['nowcoder', 'unavailable'], ['lanqiao', 'unavailable']]);
});

test('account actions route supported states to their fixed native site commands before refreshing', async () => {
	for (const [site, state, command] of [
		['luogu', 'signed-out', '_becoder.ojConnect.luogu.login'],
		['luogu', 'unknown', '_becoder.ojConnect.luogu.login'],
		['luogu', 'signed-in', 'https://www.luogu.com.cn/user/123'],
		['atcoder', 'signed-out', '_becoder.ojConnect.atcoder.login'],
		['atcoder', 'unknown', '_becoder.ojConnect.atcoder.login'],
		['atcoder', 'signed-in', 'https://atcoder.jp/users/test_user'],
		['nowcoder', 'signed-out', '_becoder.ojConnect.nowcoder.login'],
		['nowcoder', 'unknown', '_becoder.ojConnect.nowcoder.login'],
		['nowcoder', 'signed-in', 'https://ac.nowcoder.com/acm/contest/profile/123'],
		['lanqiao', 'signed-out', '_becoder.ojConnect.lanqiao.login'],
		['lanqiao', 'unknown', '_becoder.ojConnect.lanqiao.login'],
		['lanqiao', 'signed-in', '_becoder.ojConnect.lanqiao.login']
	] as const) {
		const events: string[] = [];
		assert.strictEqual(await openAccount({ site, state, profileUrl: command.startsWith('https:') ? command : undefined }, async command => { events.push(command); }, async () => { events.push('refresh'); }, async url => { events.push(url); }), true);
		assert.deepStrictEqual(events, [command, 'refresh']);
	}
});

test('unavailable rows have no account action', async () => {
	for (const site of ['luogu', 'atcoder', 'codeforces', 'nowcoder', 'lanqiao'] as const) {
		for (const state of ['unavailable'] as const) {
			const events: string[] = [];
			assert.strictEqual(await openAccount({ site, state }, async command => { events.push(command); }, async () => { events.push('refresh'); }, async url => { events.push(url); }), false);
			assert.deepStrictEqual(events, []);
		}
	}
});

test('missing or unsafe profile uses the official login route and preserves its redirect behavior', async () => {
	for (const profileUrl of [undefined, 'https://evil.example/user/123', 'https://www.luogu.com.cn/user/name', 'https://www.luogu.com.cn/user/123?redirect=evil']) {
		const events: string[] = [];
		await openAccount({ site: 'luogu', state: 'signed-in', profileUrl }, async command => { events.push(command); }, async () => { events.push('refresh'); }, async url => { events.push(url); });
		assert.deepStrictEqual(events, ['_becoder.ojConnect.luogu.login', 'refresh']);
	}
});

test('failed account navigation refreshes the real summary and preserves the native failure', async () => {
	const failure = new Error('website unavailable'), events: string[] = [];
	await assert.rejects(openAccount({ site: 'luogu', state: 'signed-out' }, async () => { events.push('login'); throw failure; }, async () => { events.push('refresh'); }, async () => undefined), error => error === failure);
	assert.deepStrictEqual(events, ['login', 'refresh']);
});

test('a late account check cannot replace newer state or post after view disposal', async () => {
	const Module = require('module'), original = Module._load;
	const disposable = () => ({ dispose() { } });
	const mock = { l10n: { t: (text: string) => text }, Uri: { joinPath: () => ({ toString: () => 'https://local.test/icon.png' }) }, workspace: defaultWorkspace };
	Module._load = function (id: string, ...args: unknown[]) { return id === 'vscode' ? mock : original.call(this, id, ...args); };
	let login: import('../src/views/loginView').LoginView | undefined;
	try {
		const { LoginView } = require('../src/views/loginView');
		const reads: ((value: unknown) => void)[] = [], posts: any[] = [];
		const adapters = [{ site: 'luogu', loginSummary: () => new Promise(resolve => reads.push(resolve)) }] as unknown as OjAdapter[];
		let message!: (value: unknown) => void;
		const view = { visible: true, webview: { options: {}, html: '', cspSource: 'https://local.test', asWebviewUri: (uri: unknown) => uri, postMessage: async (value: unknown) => { posts.push(value); return true; }, onDidReceiveMessage: (listener: typeof message) => { message = listener; return disposable(); } }, onDidChangeVisibility: disposable, onDidDispose: disposable };
		login = new LoginView({ extensionUri: {} }, adapters, async () => undefined, async () => undefined);
		login!.resolveWebviewView(view as unknown as import('vscode').WebviewView);
		assert.strictEqual(posts.at(-1).rows[0].checkState, 'checking', 'checking is visible before any result');
		const current = login!.refresh();
		for (let i = 0; i < 10; i++) { void login!.refresh(); }
		assert.strictEqual(reads.length, 1, 'a burst shares the current round');
		reads[0]({ site: 'luogu', state: 'signed-in', label: 'new-user' }); await current;
		await new Promise(resolve => setImmediate(resolve));
		assert.strictEqual(reads.length, 2, 'the whole burst starts only one trailing round');
		reads[1]({ site: 'luogu', state: 'signed-in', label: 'new-user' }); await new Promise(resolve => setImmediate(resolve));
		message({ ready: true });
		assert.strictEqual(posts.at(-1).rows[0].state, 'signed-in', 'a recreated DOM receives the latest summary');
		const count = posts.length;
		login!.dispose();
		reads[1]({ site: 'luogu', state: 'signed-out' }); await new Promise(resolve => setTimeout(resolve, 0));
		assert.strictEqual(posts.length, count, 'obsolete completion cannot overwrite or contact a disposed view');
	} finally { login?.dispose(); Module._load = original; }
});

test('changing account scope clears the old identity immediately and rejects the obsolete read', async () => {
	const Module = require('module'), original = Module._load;
	const disposable = () => ({ dispose() { } });
	const mock = { l10n: { t: (text: string) => text }, Uri: { joinPath: () => ({ toString: () => 'https://local.test/icon.png' }) }, workspace: defaultWorkspace };
	Module._load = function (id: string, ...args: unknown[]) { return id === 'vscode' ? mock : original.call(this, id, ...args); };
	let login: import('../src/views/loginView').LoginView | undefined;
	try {
		const { LoginView } = require('../src/views/loginView');
		const reads: { finish: (value: unknown) => void; signal: AbortSignal }[] = [], posts: any[] = [], commands: string[] = [];
		const adapters = [{ site: 'luogu', loginSummary: (signal: AbortSignal) => new Promise(resolve => reads.push({ finish: resolve, signal })) }] as unknown as OjAdapter[];
		let message!: (value: unknown) => void;
		const view = { visible: true, webview: { options: {}, html: '', cspSource: 'https://local.test', asWebviewUri: (uri: unknown) => uri, postMessage: async (value: unknown) => { posts.push(value); return true; }, onDidReceiveMessage: (listener: typeof message) => { message = listener; return disposable(); } }, onDidChangeVisibility: disposable, onDidDispose: disposable };
		login = new LoginView({ extensionUri: {} }, adapters, async (command: string) => { commands.push(command); }, async (url: string) => { commands.push(url); });
		login!.resolveWebviewView(view as unknown as import('vscode').WebviewView);
		reads[0].finish({ site: 'luogu', state: 'signed-in', label: 'old-user', profileUrl: 'https://www.luogu.com.cn/user/123' });
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.match(posts.at(-1).rows[0].text, /old-user/);
		const obsolete = login!.refresh();
		const current = login!.refresh({ reset: true });
		assert.strictEqual(reads[1].signal.aborted, true);
		assert.strictEqual(posts.at(-1).rows[0].state, 'unknown');
		assert.doesNotMatch(posts.at(-1).rows[0].text, /old-user/);
		assert.strictEqual(posts.at(-1).rows.find((row: any) => row.site === 'lanqiao').state, 'unavailable');
		reads[1].finish({ site: 'luogu', state: 'signed-in', label: 'obsolete-user' }); await obsolete;
		assert.strictEqual(posts.at(-1).rows[0].state, 'unknown', 'old scope cannot restore its identity');
		reads[2].finish({ site: 'luogu', state: 'signed-out' }); await current;
		message({ site: 'luogu' });
		assert.deepStrictEqual(commands, ['_becoder.ojConnect.luogu.login'], 'cleared profile cannot open the old account');
	} finally { login?.dispose(); Module._load = original; }
});

test('registered accounts are clickable before their first login check completes', () => {
	const Module = require('module'), original = Module._load;
	const disposable = () => ({ dispose() { } });
	const mock = { l10n: { t: (text: string) => text }, Uri: { joinPath: () => ({ toString: () => 'https://local.test/icon.png' }) }, workspace: defaultWorkspace };
	Module._load = function (id: string, ...args: unknown[]) { return id === 'vscode' ? mock : original.call(this, id, ...args); };
	let login: import('../src/views/loginView').LoginView | undefined;
	try {
		const { LoginView } = require('../src/views/loginView'), { JSDOM } = require('jsdom');
		const adapters = ['luogu', 'atcoder', 'nowcoder', 'codeforces'].map(site => ({ site, loginSummary: async () => ({ site, state: 'unknown' }) })) as unknown as OjAdapter[];
		const view = { webview: { options: {}, html: '', cspSource: 'https://local.test', asWebviewUri: (uri: unknown) => uri, postMessage: async () => true, onDidReceiveMessage: disposable }, onDidChangeVisibility: disposable, onDidDispose: disposable };
		login = new LoginView({ extensionUri: {} }, adapters, async () => undefined, async () => undefined);
		login!.resolveWebviewView(view as unknown as import('vscode').WebviewView);
		const dom = new JSDOM(view.webview.html);
		try {
			for (const site of ['luogu', 'atcoder', 'nowcoder', 'codeforces']) {
				const row = dom.window.document.querySelector(`[data-site="${site}"]`)!;
				assert.strictEqual(row.dataset.state, 'unknown');
				assert.strictEqual(row.querySelector('button')!.disabled, false);
			}
			assert.strictEqual(dom.window.document.querySelector('[data-site="lanqiao"] button')!.disabled, true);
		} finally { dom.window.close(); }
	} finally { login?.dispose(); Module._load = original; }
});

test('only a current transition to signed-in refreshes the matching compiler panels', async () => {
	const Module = require('module'), original = Module._load;
	Module._load = function (id: string, ...args: unknown[]) { return id === 'vscode' ? { l10n: { t: (value: string) => value } } : original.call(this, id, ...args); };
	let login: import('../src/views/loginView').LoginView | undefined;
	try {
		const { LoginView } = require('../src/views/loginView');
		const sites: string[] = [];
		let state = 'signed-out';
		const adapters = [{ site: 'atcoder', loginSummary: async () => ({ site: 'atcoder', state }) }] as unknown as OjAdapter[];
		login = new LoginView({}, adapters, async () => undefined, async () => undefined, (site: string) => { sites.push(site); });
		await login!.refresh(); assert.deepStrictEqual(sites, []);
		state = 'signed-in'; await login!.refresh(); assert.deepStrictEqual(sites, ['atcoder']);
		await login!.refresh(); assert.deepStrictEqual(sites, ['atcoder'], 'unchanged account refreshes do not restart catalogue requests');
		state = 'signed-out'; await login!.refresh();
		state = 'signed-in'; await login!.refresh(); assert.deepStrictEqual(sites, ['atcoder', 'atcoder']);
	} finally { login?.dispose(); Module._load = original; }
});

test('same-session refresh retains the last confirmed account through failures and replaces it on logout or account change', async () => {
	const Module = require('module'), original = Module._load, modulePath = require.resolve('../src/views/loginView');
	delete require.cache[modulePath];
	const disposable = () => ({ dispose() { } });
	Module._load = function (id: string, ...args: unknown[]) { return id === 'vscode' ? { l10n: { t: (value: string) => value }, workspace: defaultWorkspace, Uri: { joinPath: () => ({ toString: () => 'https://local.test/icon.png' }) } } : original.call(this, id, ...args); };
	let login: import('../src/views/loginView').LoginView | undefined;
	try {
		const { LoginView } = require('../src/views/loginView');
		const reads: ReturnType<typeof Promise.withResolvers<any>>[] = [], posts: any[] = [], signedIn: string[] = [];
		const adapters = [{ site: 'luogu', loginSummary: () => { const read = Promise.withResolvers<any>(); reads.push(read); return read.promise; } }] as unknown as OjAdapter[];
		const view = { webview: { options: {}, html: '', cspSource: 'https://local.test', asWebviewUri: (uri: unknown) => uri, postMessage: async (value: unknown) => { posts.push(value); return true; }, onDidReceiveMessage: disposable }, onDidChangeVisibility: disposable, onDidDispose: disposable };
		login = new LoginView({ extensionUri: {} }, adapters, async () => undefined, async () => undefined, (site: string) => signedIn.push(site));
		login!.resolveWebviewView(view as unknown as import('vscode').WebviewView);
		reads[0].resolve({ site: 'luogu', state: 'signed-in', label: 'Alice', profileUrl: 'https://www.luogu.com.cn/user/1' });
		await new Promise(resolve => setImmediate(resolve));
		const checking = login!.refresh();
		assert.strictEqual(posts.at(-1).rows[0].text, 'Signed in · Alice', 'background checking retains the complete confirmed identity');
		reads[1].reject(new Error('offline')); await checking;
		assert.strictEqual(posts.at(-1).rows[0].text, 'Signed in · Alice');
		assert.ok(!Object.hasOwn(posts.at(-1).rows[0], 'badge'));
		assert.match(posts.at(-1).rows[0].title, /Alice\nLast confirmed: .+\nShowing the last confirmed account/);
		assert.strictEqual(posts.at(-1).rows[0].checkState, 'failed');
		const recovering = login!.refresh();
		assert.strictEqual(posts.at(-1).rows[0].text, 'Signed in · Alice');
		assert.match(posts.at(-1).rows[0].title, /Last confirmed:/, 'retry keeps the tooltip until a real result arrives');
		reads[2].resolve({ site: 'luogu', state: 'signed-in', label: 'Alice', profileUrl: 'https://www.luogu.com.cn/user/1' }); await recovering;
		assert.strictEqual(posts.at(-1).rows[0].title, 'Signed in · Alice');
		assert.deepStrictEqual(signedIn, ['luogu'], 'a transient failure does not restart signed-in work');
		const switching = login!.refresh();
		reads[3].resolve({ site: 'luogu', state: 'signed-in', label: 'Bob', profileUrl: 'https://www.luogu.com.cn/user/2' }); await switching;
		assert.doesNotMatch(posts.at(-1).rows[0].text, /Alice/);
		assert.match(posts.at(-1).rows[0].text, /Bob/);
		assert.deepStrictEqual(signedIn, ['luogu', 'luogu'], 'a different confirmed account refreshes its compiler panels');
		const logout = login!.refresh(); reads[4].resolve({ site: 'luogu', state: 'signed-out' }); await logout;
		assert.doesNotMatch(posts.at(-1).rows[0].text, /Alice|Bob/);
		const failedLogout = login!.refresh(); reads[5].reject(new Error('offline')); await failedLogout;
		assert.doesNotMatch(posts.at(-1).rows[0].text, /Alice|Bob/, 'a later failure cannot resurrect a logged-out identity');
		assert.strictEqual(posts.at(-1).rows[0].text, 'Temporarily unable to confirm', 'a failed check cannot confirm a previous logout');
	} finally { login?.dispose(); Module._load = original; delete require.cache[modulePath]; }
});

const verification = { site: 'codeforces', state: 'unknown', needsVerification: true } as const;
const account = { site: 'codeforces', state: 'signed-in', label: 'Alice' } as const;
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

async function withCodeforcesLogin(run: (fixture: {
	login: import('../src/views/loginView').LoginView;
	reads: { manual: boolean; signal: AbortSignal; resolve: (value: unknown) => void }[];
	notices: ReturnType<typeof Promise.withResolvers<string | undefined>>[];
	commands: unknown[][];
	updates: { text: string; title: string; checkState: string }[];
	progress: string[];
	release: () => void;
}) => Promise<void>): Promise<void> {
	const Module = require('module'), original = Module._load, modulePath = require.resolve('../src/views/loginView');
	delete require.cache[modulePath];
	const disposable = () => ({ dispose() { } });
	const notices: ReturnType<typeof Promise.withResolvers<string | undefined>>[] = [], commands: unknown[][] = [], progress: string[] = [];
	const mock = {
		l10n: { t: (value: string) => value === 'Go to Verification' ? '前往验证' : value }, workspace: defaultWorkspace, Uri: { joinPath: () => ({ toString: () => 'https://local.test/icon.png' }) },
		window: {
			withProgress: async (_options: unknown, work: () => Promise<void>) => { progress.push('start'); await work(); progress.push('end'); },
			showWarningMessage: (message: string, ...actions: string[]) => {
				assert.match(message, /Codeforces/);
				assert.deepStrictEqual(actions, ['前往验证']);
				const pending = Promise.withResolvers<string | undefined>();
				notices.push(pending);
				return pending.promise;
			}
		}
	};
	Module._load = function (id: string, ...args: unknown[]) { return id === 'vscode' ? mock : original.call(this, id, ...args); };
	let login: import('../src/views/loginView').LoginView | undefined;
	try {
		const { LoginView } = require('../src/views/loginView');
		const reads: { manual: boolean; signal: AbortSignal; resolve: (value: unknown) => void }[] = [];
		const read = (manual: boolean, signal: AbortSignal) => new Promise(resolve => reads.push({ manual, signal, resolve }));
		const adapter = { site: 'codeforces', loginSummary: (signal: AbortSignal) => read(false, signal), refreshLogin: (signal: AbortSignal) => read(true, signal) } as unknown as OjAdapter;
		const updates: { text: string; title: string; checkState: string }[] = [];
		let release!: () => void;
		const view = {
			webview: { options: {}, html: '', cspSource: 'https://local.test', asWebviewUri: (uri: unknown) => uri, postMessage: async ({ rows }: { rows: typeof updates }) => { updates.push(rows[sites.indexOf('codeforces')]); return true; }, onDidReceiveMessage: disposable },
			onDidChangeVisibility: disposable, onDidDispose: (listener: () => void) => { release = listener; return disposable(); }
		};
		login = new LoginView({ extensionUri: {} }, [adapter], async (...args: unknown[]) => { commands.push(args); }, async () => assert.fail('only the dedicated command may open verification'));
		login!.resolveWebviewView(view as unknown as import('vscode').WebviewView);
		await run({ login: login!, reads, notices, commands, updates, progress, release });
	} finally { login?.dispose(); Module._load = original; delete require.cache[modulePath]; }
}

test('manual clicks merge behind an automatic read without promoting it or repeating a manual check', async () => {
	await withCodeforcesLogin(async ({ login, reads, notices, commands, updates, progress }) => {
		reads[0].resolve(account); await flush();
		const background = login.refresh();
		void login.refresh();
		const clicks = [login.refresh({ manual: true }), login.refresh({ manual: true })];
		void login.refresh();
		assert.deepStrictEqual(reads.map(read => read.manual), [false, false]);
		reads[1].resolve(verification); await background;
		assert.strictEqual(notices.length, 0, 'an automatic response cannot prompt, even with a verification field');
		assert.deepStrictEqual(reads.map(read => read.manual), [false, false, true]);
		assert.strictEqual(updates.at(-1)!.checkState, 'checking');
		const hover = updates.at(-1)!.title;
		assert.match(hover, /Alice\nLast confirmed: .+\nShowing the last confirmed account/);
		clicks.push(login.refresh({ manual: true }));
		assert.deepStrictEqual(progress, ['start']);
		reads[2].resolve(verification); await Promise.all(clicks);
		assert.deepStrictEqual(progress, ['start', 'end'], 'progress ends before the user chooses an action');
		assert.strictEqual(reads.length, 3);
		assert.strictEqual(updates.at(-1)!.text, 'Signed in · Alice');
		assert.strictEqual(updates.at(-1)!.title, hover, 'manual failure preserves the same confirmation time');
		assert.ok(updates.every(row => !Object.hasOwn(row, 'badge') && !Object.hasOwn(row, 'needsVerification')));
		assert.strictEqual(notices.length, 1);
		const repeated = login.refresh({ manual: true });
		reads[3].resolve(verification); await repeated;
		assert.strictEqual(notices.length, 1, 'an outstanding notice is reused');
		assert.strictEqual(commands.length, 0);
		notices[0].resolve('前往验证'); await flush();
		assert.deepStrictEqual(commands, [['_becoder.ojConnect.codeforces.verifyLogin']]);
		assert.strictEqual(reads.length, 4, 'opening the site relies on the native account-change event');
	});
});

test('a real account event during a manual check stays automatic and does not extend manual progress', async () => {
	await withCodeforcesLogin(async ({ login, reads, notices, progress }) => {
		reads[0].resolve(account); await flush();
		const first = login.refresh({ manual: true });
		void login.refresh({ sites: ['codeforces'], manual: false });
		const duplicate = login.refresh({ manual: true });
		reads[1].resolve(account); await Promise.all([first, duplicate]);
		assert.deepStrictEqual(progress, ['start', 'end']);
		assert.deepStrictEqual(reads.map(read => read.manual), [false, true, false]);
		reads[2].resolve(verification); await flush();
		assert.strictEqual(notices.length, 0);
		assert.strictEqual(reads.length, 3);
	});
});

test('a normal unknown result, an automatic retry and a dismissed notification never open verification', async () => {
	await withCodeforcesLogin(async ({ login, reads, notices, commands, updates }) => {
		reads[0].resolve(verification); await flush();
		const manual = login.refresh({ manual: true });
		reads[1].resolve({ site: 'codeforces', state: 'unknown' }); await manual;
		assert.strictEqual(notices.length, 0);
		assert.strictEqual(updates.at(-1)!.title, 'Temporarily unable to confirm');
		const retry = login.refresh({ manual: true });
		reads[2].resolve(verification); await retry;
		notices[0].resolve(undefined); await flush();
		const automatic = login.refresh({ sites: ['codeforces'] });
		reads[3].resolve(verification); await automatic;
		assert.deepStrictEqual(reads.map(read => read.manual), [false, true, true, false]);
		assert.strictEqual(notices.length, 1);
		assert.strictEqual(commands.length, 0);
	});
});

test('confirmed results, scope changes and disposal invalidate old verification choices without clearing a newer notice', async () => {
	for (const event of ['signed-in', 'signed-out', 'reset', 'release', 'dispose']) {
		await withCodeforcesLogin(async ({ login, reads, notices, commands, release }) => {
			reads[0].resolve(account); await flush();
			const first = login.refresh({ manual: true });
			reads[1].resolve(verification); await first;
			if (event === 'release') { release(); }
			else if (event === 'dispose') { login.dispose(); }
			else {
				const fresh = event === 'reset' ? login.refresh({ reset: true, manual: true }) : login.refresh();
				assert.strictEqual(reads[2].manual, false);
				reads[2].resolve(event === 'reset' ? verification : { ...account, state: event }); await fresh;
				const again = login.refresh({ manual: true });
				reads[3].resolve(verification); await again;
				assert.strictEqual(notices.length, 2);
			}
			notices[0].resolve('前往验证'); await flush();
			assert.strictEqual(commands.length, 0, event);
			if (notices[1]) {
				notices[1].resolve('前往验证'); await flush();
				assert.deepStrictEqual(commands, [['_becoder.ojConnect.codeforces.verifyLogin']]);
			}
		});
	}
});

test('a detached manual read cannot reintroduce an identity, prompt or trailing check', async () => {
	for (const event of ['reset', 'release', 'dispose']) {
		await withCodeforcesLogin(async ({ login, reads, notices, updates, release }) => {
			reads[0].resolve(account); await flush();
			const manual = login.refresh({ manual: true });
			void login.refresh({ sites: ['codeforces'] });
			if (event === 'reset') {
				const fresh = login.refresh({ reset: true });
				assert.doesNotMatch(updates.at(-1)!.title, /Alice/);
				reads[2].resolve({ site: 'codeforces', state: 'signed-out' }); await fresh;
			} else if (event === 'release') { release(); }
			else { login.dispose(); }
			assert.strictEqual(reads[1].signal.aborted, true);
			await manual;
			const count = updates.length;
			reads[1].resolve(verification); await flush();
			assert.strictEqual(updates.length, count);
			assert.strictEqual(notices.length, 0);
			assert.strictEqual(reads.length, event === 'reset' ? 3 : 2);
		});
	}
});

test('a slow site does not hold a new check for a completed site and targeted refresh leaves other sites alone', async () => {
	const Module = require('module'), original = Module._load, modulePath = require.resolve('../src/views/loginView');
	delete require.cache[modulePath];
	Module._load = function (id: string, ...args: unknown[]) { return id === 'vscode' ? { l10n: { t: (value: string) => value } } : original.call(this, id, ...args); };
	let login: import('../src/views/loginView').LoginView | undefined;
	try {
		const { LoginView } = require('../src/views/loginView');
		const reads = { luogu: [] as ReturnType<typeof Promise.withResolvers<any>>[], lanqiao: [] as ReturnType<typeof Promise.withResolvers<any>>[] };
		const adapters = (['luogu', 'lanqiao'] as const).map(site => ({ site, loginSummary: () => { const read = Promise.withResolvers<any>(); reads[site].push(read); return read.promise; } })) as unknown as OjAdapter[];
		login = new LoginView({}, adapters, async () => undefined, async () => undefined);
		const first = login!.refresh();
		reads.luogu[0].resolve({ site: 'luogu', state: 'signed-in', label: 'Alice' });
		await new Promise(resolve => setImmediate(resolve));
		const targeted = Reflect.apply(login!.refresh, login, [{ sites: ['luogu'] }]);
		assert.strictEqual(reads.luogu.length, 2, 'a completed site rechecks while Lanqiao is still pending');
		assert.strictEqual(reads.lanqiao.length, 1, 'targeting Luogu cannot schedule a Lanqiao check');
		reads.luogu[1].resolve({ site: 'luogu', state: 'signed-out' });
		await targeted;
		reads.lanqiao[0].resolve({ site: 'lanqiao', state: 'signed-out' });
		await first;
		await new Promise(resolve => setImmediate(resolve));
		assert.strictEqual(reads.lanqiao.length, 1);
	} finally { login?.dispose(); Module._load = original; delete require.cache[modulePath]; }
});

test('manual refresh exposes view progress until its probes finish', async () => {
	const Module = require('module'), original = Module._load, modulePath = require.resolve('../src/views/loginView');
	delete require.cache[modulePath];
	const read = Promise.withResolvers<any>(), events: unknown[] = [];
	Module._load = function (id: string, ...args: unknown[]) { return id === 'vscode' ? { l10n: { t: (value: string) => value }, window: { withProgress: async (options: unknown, work: () => Promise<void>) => { events.push(options); await work(); events.push('finished'); } } } : original.call(this, id, ...args); };
	let login: import('../src/views/loginView').LoginView | undefined;
	try {
		const { LoginView } = require('../src/views/loginView');
		login = new LoginView({}, [{ site: 'luogu', loginSummary: () => read.promise }] as unknown as OjAdapter[], async () => undefined, async () => undefined);
		const current = Reflect.apply(login!.refresh, login, [{ manual: true }]);
		assert.deepStrictEqual(events, [{ location: { viewId: 'becoder.ojConnect.accounts' } }]);
		read.resolve({ site: 'luogu', state: 'signed-out' });
		await current;
		assert.deepStrictEqual(events, [{ location: { viewId: 'becoder.ojConnect.accounts' } }, 'finished']);
	} finally { login?.dispose(); Module._load = original; delete require.cache[modulePath]; }
});

test('retrying an initial failed check keeps the uncertainty visible until a real result arrives', async () => {
	const Module = require('module'), original = Module._load, modulePath = require.resolve('../src/views/loginView');
	delete require.cache[modulePath];
	const disposable = () => ({ dispose() { } });
	Module._load = function (id: string, ...args: unknown[]) { return id === 'vscode' ? { l10n: { t: (value: string) => value }, workspace: defaultWorkspace, Uri: { joinPath: () => ({ toString: () => 'https://local.test/icon.png' }) } } : original.call(this, id, ...args); };
	let login: import('../src/views/loginView').LoginView | undefined;
	try {
		const { LoginView } = require('../src/views/loginView');
		const reads: ReturnType<typeof Promise.withResolvers<any>>[] = [], posts: any[] = [];
		login = new LoginView({ extensionUri: {} }, [{ site: 'luogu', loginSummary: () => { const read = Promise.withResolvers<any>(); reads.push(read); return read.promise; } }] as unknown as OjAdapter[], async () => undefined, async () => undefined);
		const view = { webview: { options: {}, html: '', cspSource: 'https://local.test', asWebviewUri: (uri: unknown) => uri, postMessage: async (value: unknown) => { posts.push(value); return true; }, onDidReceiveMessage: disposable }, onDidChangeVisibility: disposable, onDidDispose: disposable };
		login!.resolveWebviewView(view as unknown as import('vscode').WebviewView);
		assert.strictEqual(posts.at(-1).rows[0].text, 'Checking…');
		reads[0].reject(new Error('offline'));
		await new Promise(resolve => setImmediate(resolve));
		assert.strictEqual(posts.at(-1).rows[0].text, 'Temporarily unable to confirm');
		const retry = login!.refresh();
		assert.strictEqual(posts.at(-1).rows[0].text, 'Temporarily unable to confirm', 'a retry alone cannot clear a failed check');
		reads[1].resolve({ site: 'luogu', state: 'signed-out' }); await retry;
		assert.strictEqual(posts.at(-1).rows[0].text, 'Signed out');
	} finally { login?.dispose(); Module._load = original; delete require.cache[modulePath]; }
});

test('all five sites keep confirmed identity through an unknown read and drop it on logout', async () => {
	for (const site of sites) {
		const read = async (state: string) => (await loginRows([{ site, loginSummary: async () => ({ site, state, label: 'Alice', profileUrl: 'https://example.invalid/' }) }] as unknown as OjAdapter[], new AbortController().signal, undefined, [site]))[0];
		const unknown = await read('unknown');
		assert.deepStrictEqual(unknown, { site, state: 'unknown', checkState: 'failed' });
		const signedIn = await read('signed-in');
		assert.ok(Number.isFinite(signedIn.lastConfirmedAt));
		const failed = mergeLoginRow(signedIn, unknown);
		assert.deepStrictEqual(failed, { ...signedIn, checkState: 'failed', unconfirmed: true });
		assert.deepStrictEqual(mergeLoginRow(failed, unknown), failed, 'repeated failures never advance the confirmation time');
		assert.deepStrictEqual(mergeLoginRow(failed, signedIn), signedIn);
		const switched = { ...signedIn, label: 'Bob', lastConfirmedAt: signedIn.lastConfirmedAt! + 1000 };
		assert.deepStrictEqual(mergeLoginRow(failed, switched), switched);
		const signedOut = mergeLoginRow(failed, await read('signed-out'));
		assert.deepStrictEqual(signedOut, { site, state: 'signed-out', checkState: 'complete' });
		assert.deepStrictEqual(mergeLoginRow(signedOut, unknown), { ...unknown, unconfirmed: true }, site + ': do not preserve signed-out after a failed check');
		assert.deepStrictEqual(mergeLoginRow(signedOut, signedIn), signedIn);
	}
});

test('only a manual Codeforces read may request a notice, and the hint never enters the displayed row', async () => {
	for (const source of ['automatic', 'manual'] as const) {
		const requests: string[] = [], prompts: string[] = [];
		const adapters = sites.map(site => ({
			site,
			loginSummary: async () => { requests.push(site); return { ...verification, site }; },
			refreshLogin: async () => { requests.push('manual:' + site); return { ...verification, site }; }
		})) as unknown as OjAdapter[];
		const rows = await loginRows(adapters, new AbortController().signal, (row, prompt) => { if (prompt) { prompts.push(row.site); } }, sites, source);
		assert.deepStrictEqual(requests, sites.map(site => source === 'manual' && site === 'codeforces' ? 'manual:' + site : site));
		assert.deepStrictEqual(prompts, source === 'manual' ? ['codeforces'] : []);
		assert.ok(rows.every(row => row.checkState === 'failed' && !Object.hasOwn(row, 'needsVerification')));
	}
});

test('a new account event during a merged check is not dropped', async () => {
	const Module = require('module'), original = Module._load, modulePath = require.resolve('../src/views/loginView');
	delete require.cache[modulePath];
	Module._load = function (id: string, ...args: unknown[]) { return id === 'vscode' ? { l10n: { t: (value: string) => value } } : original.call(this, id, ...args); };
	let login: import('../src/views/loginView').LoginView | undefined;
	try {
		const { LoginView } = require('../src/views/loginView');
		const reads: ReturnType<typeof Promise.withResolvers<any>>[] = [];
		login = new LoginView({}, [{ site: 'luogu', loginSummary: () => { const read = Promise.withResolvers<any>(); reads.push(read); return read.promise; } }] as unknown as OjAdapter[], async () => undefined, async () => undefined);
		const first = login!.refresh();
		void login!.refresh(); void login!.refresh();
		reads[0].resolve({ site: 'luogu', state: 'signed-out' }); await first;
		await new Promise(resolve => setImmediate(resolve));
		assert.strictEqual(reads.length, 2, 'the initial burst only schedules one merged check');
		const second = login!.refresh();
		reads[1].resolve({ site: 'luogu', state: 'signed-out' }); await second;
		await new Promise(resolve => setImmediate(resolve));
		assert.strictEqual(reads.length, 3, 'a later real event must survive even when another merged check was in flight');
	} finally { login?.dispose(); Module._load = original; delete require.cache[modulePath]; }
});

test('account rows expose checking independently and reveal the full last confirmation only in the tooltip and accessible description', () => {
	const { JSDOM } = require('jsdom');
	const names = { luogu: 'Luogu', atcoder: 'AtCoder', codeforces: 'Codeforces', nowcoder: 'Nowcoder', lanqiao: 'Lanqiao' };
	const icons = Object.fromEntries(sites.map(site => [site, 'https://local.test/' + site + '.png'])) as typeof names;
	const lastConfirmedAt = new Date(2026, 0, 2, 15, 4, 5).getTime();
	const rows = sites.map(site => ({ site, state: 'signed-in' as const, label: 'LongAccountName', checkState: site === 'atcoder' ? 'checking' as const : 'failed' as const, lastConfirmedAt, unconfirmed: true }));
	const dom = new JSDOM(loginContent(rows, names, { 'signed-in': 'Signed in', 'signed-out': 'Signed out', unknown: 'Not checked', unavailable: 'Unavailable' }, icons, 'https://local.test', 'nonce'), { runScripts: 'dangerously', beforeParse(window: any) { window.acquireVsCodeApi = () => ({ postMessage() { } }); } });
	try {
		const document = dom.window.document as Document;
		assert.strictEqual(document.querySelector('.confirmation'), null);
		for (const site of sites) {
			const row = document.querySelector(`[data-site="${site}"]`)!;
			const status = row.querySelector<HTMLElement>('.status')!, button = row.querySelector('button')!;
			assert.strictEqual(status.textContent, 'Signed in · LongAccountName');
			assert.strictEqual(status.title, `Signed in · LongAccountName\nLast confirmed: ${new Date(lastConfirmedAt).toLocaleString()}\nShowing the last confirmed account. Could not verify it this time.`);
			assert.strictEqual(button.getAttribute('aria-describedby'), status.id);
			assert.strictEqual(status.getAttribute('aria-label'), (site === 'atcoder' ? 'Checking… ' : '') + status.title);
			assert.strictEqual(status.getAttribute('aria-busy'), String(site === 'atcoder'));
			assert.strictEqual(status.querySelector('.spinner')!.getAttribute('aria-hidden'), 'true');
		}
		const button = document.querySelector<HTMLButtonElement>('[data-site="atcoder"] button')!;
		button.focus();
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { rows: [{ site: 'atcoder', state: 'signed-in', checkState: 'complete', text: 'Signed in · Bob', title: 'Signed in · Bob' }] } }));
		const status = document.querySelector<HTMLElement>('[data-site="atcoder"] .status')!;
		assert.strictEqual(status.textContent, 'Signed in · Bob');
		assert.strictEqual(status.title, 'Signed in · Bob');
		assert.strictEqual(status.getAttribute('aria-label'), status.title);
		assert.strictEqual(status.getAttribute('aria-busy'), 'false');
		assert.strictEqual(document.activeElement, button);
	} finally { dom.window.close(); }
});
