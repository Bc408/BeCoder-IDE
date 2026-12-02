/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { test } from 'node:test';
import { URI } from 'vscode-uri';
import type { PanelState } from '../src/views/model';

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
