/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { URI } from 'vscode-uri';
import type { PanelState, PanelAction } from '../src/views/model';

for (const phase of ['association', 'read', 'merge', 'layout'] as const) {
	test(`closing a statement during ${phase} prevents a late reopen but allows a new explicit request`, async () => {
		const Module = require('module'), original = Module._load;
		const entry = require.resolve('../src/views/problemPanel'); delete require.cache[entry];
		const created: { state: PanelState; close: () => void }[] = [];
		const event = () => ({ dispose() { } });
		Module._load = function (id: string, ...args: unknown[]) {
			if (id === 'vscode') { return { env: { language: 'en' }, Uri: URI, l10n: { t: (value: string) => value }, workspace: { onDidCloseTextDocument: event, onDidSaveTextDocument: event, onDidRenameFiles: event, onDidDeleteFiles: event } }; }
			if (id === './webview') { return { labels: () => ({}), Panel: class {
				constructor(_context: unknown, readonly state: PanelState, _receive: unknown, private readonly close: () => void) { created.push({ state, close }); }
				update(value: Partial<PanelState>) { Object.assign(this.state, value); }
				reveal() { }
				dispose() { this.close(); }
			} }; }
			return original.call(this, id, ...args);
		};
		try {
			const { ProblemPanel } = require('../src/views/problemPanel');
			const source = { uri: URI.file('C:/practice/luogu/P1001.cpp'), languageId: 'cpp', isClosed: false };
			const document = { ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [], samples: [], limits: [], interactive: false };
			let pause = false, entered!: () => void, release!: () => void;
			const reached = new Promise<void>(resolve => { entered = resolve; });
			const gate = new Promise<void>(resolve => { release = resolve; });
			const panels = new ProblemPanel({}, {
				preferredLanguage: () => undefined,
				mergeStatement: async () => { if (pause && phase === 'merge') { entered(); await gate; } return document; },
				preparePresentation: async () => { if (pause && phase === 'layout') { entered(); await gate; } return { sourceColumn: 1, readingColumn: 2 }; }
			});
			await panels.open(document, source.uri.toString(), source);
			pause = true;
			let pending: Promise<void>;
			if (phase === 'read' || phase === 'association') {
				const captured = panels.captureRequest(phase === 'association' ? undefined : document.ref);
				const current = () => captured(document.ref);
				pending = (async () => { entered(); await gate; await panels.open(document, source.uri.toString(), source, current); })();
			} else { pending = panels.open(document, source.uri.toString(), source); }
			await reached;
			created[0].close(); release(); await pending;
			assert.strictEqual(created.length, 1, 'the closed statement must stay closed');
			pause = false;
			await panels.open(document, source.uri.toString(), source);
			assert.strictEqual(created.length, 2, 'the next explicit request may open a new statement');
			panels.dispose();
		} finally { Module._load = original; delete require.cache[entry]; }
	});
}

test('a sample import cannot reveal an obsolete layout after the same panel is refreshed', async () => {
	const Module = require('module'), original = Module._load;
	const entry = require.resolve('../src/views/problemPanel'); delete require.cache[entry];
	let action!: (value: PanelAction) => Promise<void>;
	const reveals: number[] = [];
	const event = () => ({ dispose() { } });
	Module._load = function (id: string, ...args: unknown[]) {
		if (id === 'vscode') { return { env: { language: 'en' }, Uri: URI, l10n: { t: (value: string) => value }, workspace: { onDidCloseTextDocument: event, onDidSaveTextDocument: event, onDidRenameFiles: event, onDidDeleteFiles: event } }; }
		if (id === './webview') { return { labels: () => ({}), Panel: class {
			constructor(_context: unknown, readonly state: PanelState, receive: typeof action) { action = receive; }
			update(value: Partial<PanelState>) { Object.assign(this.state, value); }
			reveal(column: number) { reveals.push(column); } dispose() { }
		} }; }
		return original.call(this, id, ...args);
	};
	try {
		const { ProblemPanel } = require('../src/views/problemPanel');
		const source = { uri: URI.file('C:/practice/luogu/P1001.cpp'), languageId: 'cpp', isClosed: false };
		const document = { ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: [], samples: [], limits: [], interactive: false };
		let enter!: () => void, release!: () => void;
		const entered = new Promise<void>(resolve => { enter = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
		let assertCurrent!: () => void;
		const panels = new ProblemPanel({}, {
			preferredLanguage: () => undefined,
			preparePresentation: async () => ({ sourceColumn: 1, readingColumn: 2 }),
			importCph: async (problem: unknown, current: () => void) => {
				assert.deepStrictEqual(problem, document); assertCurrent = current; enter(); await gate;
				return { sourceColumn: 2, readingColumn: 1 };
			}
		});
		await panels.open(document, source.uri.toString(), source);
		const importing = action({ action: 'importCph' }); await entered;
		await panels.open({ ...document, title: 'refreshed' }, source.uri.toString(), source);
		assert.throws(assertCurrent, /cancelled/);
		const before = reveals.length; release(); await importing;
		assert.strictEqual(reveals.length, before);
		panels.dispose();
	} finally { Module._load = original; delete require.cache[entry]; }
});

for (const requestedAction of ['submit', 'importCph'] as const) {
	for (const change of ['background languages', 'prepared languages', 'reopen', 'close'] as const) {
		test(`${requestedAction} waiting for its source survives ${change} only while the same statement remains open`, async () => {
			const Module = require('module'), original = Module._load;
			const entry = require.resolve('../src/views/problemPanel'); delete require.cache[entry];
			let action!: (value: PanelAction) => Promise<void>, close!: () => void;
			let panelState!: PanelState;
			const event = () => ({ dispose() { } });
			Module._load = function (id: string, ...args: unknown[]) {
				if (id === 'vscode') { return { env: { language: 'en' }, Uri: URI, l10n: { t: (value: string) => value }, workspace: { onDidCloseTextDocument: event, onDidSaveTextDocument: event, onDidRenameFiles: event, onDidDeleteFiles: event } }; }
				if (id === './webview') { return { labels: () => ({}), Panel: class {
					constructor(_context: unknown, readonly state: PanelState, receive: typeof action, disposed: () => void) { panelState = this.state; action = receive; close = disposed; }
					update(value: Partial<PanelState>) { Object.assign(this.state, value); }
					reveal() { } dispose() { close(); }
				} }; }
				return original.call(this, id, ...args);
			};
			try {
				const { ProblemPanel } = require('../src/views/problemPanel');
				const source = { uri: URI.file('C:/practice/atcoder/abc086_a.cpp'), languageId: 'cpp', isClosed: false };
				const document = { ref: { site: 'atcoder', nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' }, title: 'Product', bodies: [], samples: [], limits: [], interactive: false };
				const languages = [{ id: '23', label: 'C++23', family: 'cpp' as const }];
				const read = Promise.withResolvers<{ languages: typeof languages }>();
				const reached = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
				let calls = 0;
				const panels = new ProblemPanel({}, {
					preferredLanguage: () => undefined,
					loadLanguages: () => read.promise,
					resolveSource: async () => { reached.resolve(); await gate.promise; return source; },
					submit: async (resolve: () => Promise<unknown>) => { if (await resolve()) { calls++; } },
					importCph: async (_problem: unknown, current: () => void) => {
						reached.resolve(); await gate.promise;
						try { current(); } catch { return; }
						calls++;
					}
				});
				try {
					await panels.open(document, source.uri.toString(), source);
					const previous = panelState.problem;
					const pending = action({ action: requestedAction }); await reached.promise;
					if (change === 'background languages') { read.resolve({ languages }); await new Promise(resolve => setImmediate(resolve)); }
					if (change === 'prepared languages') { panels.updateLanguages(document.ref, languages); }
					if (change === 'reopen') { await panels.open({ ...document, title: 'refreshed', languages }, source.uri.toString(), source); }
					if (change === 'close') { close(); }
					if (change !== 'close') { assert.notStrictEqual(panelState.problem, previous, 'the update must replace the document object'); }
					gate.resolve(); await pending;
					assert.strictEqual(calls, change === 'background languages' || change === 'prepared languages' ? 1 : 0);
				} finally { panels.dispose(); }
			} finally { Module._load = original; delete require.cache[entry]; }
		});
	}
}

test('problem locale changed while menu open: only the active statement revision can redeem a capture', async t => {
	const Module = require('module'), original = Module._load;
	const modules = [require.resolve('../src/views/problemPanel'), require.resolve('../src/views/webview')];
	for (const id of modules) { delete require.cache[id]; }
	let receive!: (message: unknown) => void, close!: () => void;
	let version: number;
	const requests: { request: string; captureId: string }[] = [];
	const disposable = { dispose() { } };
	const native = {
		active: true, visible: true, reveal() { }, dispose() { close(); },
		onDidDispose(callback: typeof close) { close = callback; return disposable; },
		webview: {
			asWebviewUri: (value: string) => value, cspSource: 'self',
			onDidReceiveMessage(callback: typeof receive) { receive = callback; return disposable; },
			async postMessage(message: { type: string; state: { selectionVersion: number }; request: string; captureId: string }) {
				if (message.type === 'state') { version = message.state.selectionVersion; }
				if (message.type === 'captureProblemSelection') { requests.push(message); }
				return true;
			}
		}
	};
	const vscode = {
		env: { language: 'en' }, Uri: { parse: URI.parse, joinPath: (...parts: string[]) => parts.join('/') }, ViewColumn: { Beside: -2 },
		l10n: { t: (value: string) => value }, window: { createWebviewPanel: () => native },
		workspace: { getConfiguration: () => ({ get: () => false }), onDidChangeConfiguration: () => disposable }
	};
	Module._load = function (id: string, ...args: unknown[]) { return id === 'vscode' ? vscode : original.call(this, id, ...args); };
	try {
		const { ProblemPanel } = require('../src/views/problemPanel');
		const panels = new ProblemPanel({ extensionUri: 'extension' }, { preferredLanguage: () => undefined });
		const source = { uri: URI.file('C:/practice/P1001.cpp'), languageId: 'cpp' };
		const document = { ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'A+B', bodies: ['en', 'zh-CN'].map(locale => ({ locale, sections: [] })), samples: [], limits: [], interactive: false };
		const open = () => panels.open(document, source.uri.toString(), source);
		const freeze = (captureId: string = randomUUID(), revision = version) => {
			receive({ type: 'problemSelectionFrozen', captureId, version: revision }); return captureId;
		};
		const capture = (id: string) => panels.captureProblemSelection(id);
		const reply = ({ request, captureId }: typeof requests[number], contents: string) => receive({ type: 'problemSelection', request, captureId, contents });
		const switchBack = () => { receive({ action: 'selectLocale', locale: 'zh-CN' }); receive({ action: 'selectLocale', locale: 'en' }); };
		await open(); receive({ action: 'ready' });
		const revision = version!, old = freeze(); switchBack();
		assert.notStrictEqual(version!, revision, 'returning to the same locale must retire the original menu');
		assert.strictEqual(await capture(old), undefined);
		assert.strictEqual(await capture(freeze(old, revision)), undefined, 'late notice from the previous rendering');
		const refreshed = freeze(); await open(); assert.strictEqual(await capture(refreshed), undefined);
		const reloaded = freeze(); receive({ action: 'ready' }); assert.strictEqual(await capture(reloaded), undefined);
		native.active = false; assert.strictEqual(await capture(freeze()), undefined); native.active = true;
		assert.strictEqual(requests.length, 0);
		const first = capture(freeze()), secondId = freeze(), second = capture(secondId);
		assert.strictEqual(await capture(secondId), undefined, 'one claim per context menu');
		assert.strictEqual(requests.length, 2);
		reply(requests[1], ' second '); reply({ ...requests[0], captureId: secondId }, 'wrong');
		assert.strictEqual(await first, undefined);
		const current = await second;
		assert.strictEqual(current.contents, ' second '); assert.strictEqual(current.isCurrent(), true);
		const quote = panels.captureProblemSelection(freeze(), true);
		const { request, captureId } = requests.at(-1)!;
		receive({ type: 'problemSelection', request, captureId, contents: 'A', statement: 'A+B' });
		assert.strictEqual((await quote).statement, 'A+B');
		const pending = capture(freeze()); switchBack();
		assert.strictEqual(current.isCurrent(), false); assert.strictEqual(await pending, undefined);
		reply(requests.at(-1)!, 'late');
		const replacement = capture(freeze()); await open(); assert.strictEqual(await replacement, undefined);
		t.mock.timers.enable({ apis: ['setTimeout'] });
		const timeout = capture(freeze()); t.mock.timers.tick(5001); assert.strictEqual(await timeout, undefined);
		const closedId = freeze(), closing = capture(closedId); close();
		assert.strictEqual(await closing, undefined); assert.strictEqual(await capture(closedId), undefined);
		panels.dispose();
	} finally {
		Module._load = original;
		for (const id of modules) { delete require.cache[id]; }
	}
});
