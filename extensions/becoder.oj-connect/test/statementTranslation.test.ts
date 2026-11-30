/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { test } from 'node:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import type { PanelState, PanelAction } from '../src/views/model';
import type { StatementContent, StatementRead } from 'becoder-oj-connect';

test('problem panel keeps original until publication and suppresses cancelled closed or replaced translations', async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'statement-panel-')), file = path.join(root, 'a.cpp'); fs.writeFileSync(file, 'int main(){}');
	const uri = pathToFileURL(file).href, source = { uri: { fsPath: file, toString: () => uri }, languageId: 'cpp', isClosed: false };
	const Module = require('module'), original = Module._load;
	const captures: { state: PanelState; action: (value: PanelAction) => Promise<void>; close(): void }[] = [];
	const notices: string[] = [];
	const modulePath = require.resolve('../src/views/problemPanel'); delete require.cache[modulePath];
	const event = () => ({ dispose() {} });
	Module._load = function (id: string, ...args: unknown[]) {
		if (id === 'vscode') { return { l10n: { t: (value: string) => value }, window: { showInformationMessage: async (value: string) => notices.push(value), showWarningMessage: async (value: string) => notices.push(value) }, env: { language: 'zh-cn' }, Uri: { parse: (value: string) => ({ fsPath: fileURLToPath(value) }) }, workspace: { onDidCloseTextDocument: event, onDidSaveTextDocument: event, onDidRenameFiles: event, onDidDeleteFiles: event } }; }
		if (id === './webview') { return { labels: () => ({}), Panel: class {
			constructor(_context: unknown, readonly state: PanelState, action: (value: PanelAction) => Promise<void>, readonly close: () => void) { captures.push({ state, action, close }); }
			update(value: Partial<PanelState>) { Object.assign(this.state, value); } reveal() {} dispose() { this.close(); }
		} }; }
		return original.call(this, id, ...args);
	};
	try {
		const { ProblemPanel } = require('../src/views/problemPanel');
		let calls = 0, retries = 0, finish!: (value: StatementContent) => void, pendingSignal!: AbortSignal, progress!: (completed: number, total: number, phase?: string) => void;
		const panels = new ProblemPanel({}, { preferredLanguage: () => undefined, selectLanguage: () => {},
			retryTranslation: async (_ref: unknown, _target: unknown, signal: AbortSignal) => { assert.strictEqual(signal, pendingSignal, 'retry must retain the panel request identity'); retries++; },
			translateStatement: (_source: unknown, _target: unknown, signal: AbortSignal, report: typeof progress) => { calls++; pendingSignal = signal; progress = report; return new Promise<StatementContent>(resolve => { finish = resolve; }); } });
		const document = { ref: { site: 'luogu' as const, nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'Original', bodies: [{ locale: 'en', sections: [{ format: 'markdown' as const, content: 'Original text' }] }], samples: [], limits: [], interactive: false };
		for (const afterFailure of ['retry', 'receiving', 'cancel']) {
			let finishRetry!: () => void;
			const retryPanels = new ProblemPanel({}, { preferredLanguage: () => undefined, selectLanguage: () => {},
				retryTranslation: async () => { await new Promise<void>(resolve => { finishRetry = resolve; }); throw new Error('retry-command-unavailable'); },
				translateStatement: (_source: unknown, _target: unknown, _signal: AbortSignal, report: typeof progress) => { progress = report; return new Promise<StatementContent>(resolve => { finish = resolve; }); } });
			await retryPanels.open(document, uri, source); const capture = captures.at(-1)!;
			const pending = capture.action({ action: 'selectLocale', locale: 'zh-CN' });
			progress(1, 2, 'retry');
			const retry = capture.action({ action: 'retryTranslation' });
			assert.strictEqual(capture.state.translation?.phase, 'waiting');
			if (afterFailure === 'receiving') { progress(1, 2, 'receiving'); }
			if (afterFailure === 'cancel') { await capture.action({ action: 'cancelTranslation' }); }
			finishRetry(); await assert.rejects(retry, /retry-command-unavailable/);
			assert.strictEqual(capture.state.translation?.phase, afterFailure === 'cancel' ? undefined : afterFailure, 'a failed command restores retry without overwriting newer progress or cancellation');
			finish(document); await pending; retryPanels.dispose();
		}
		for (const outcome of ['compiler-refresh', 'success', 'cancel', 'close', 'replace']) {
			await panels.open(document, uri, source); const capture = captures.at(-1)!;
			const before = calls;
			await capture.action({ action: 'selectLocale', locale: 'en' }); assert.strictEqual(calls, before);
			const pending = capture.action({ action: 'selectLocale', locale: 'zh-CN' });
			assert.strictEqual(capture.state.locale, 'en'); assert.ok(capture.state.translation);
			progress(0, 2, 'receiving');
			assert.strictEqual((capture.state.translation as { phase?: string }).phase, 'receiving');
			await capture.action({ action: 'retryTranslation' }); assert.strictEqual(retries, 0);
			progress(1, 2, 'retry');
			await capture.action({ action: 'retryTranslation' }); assert.strictEqual(retries, 1);
			await capture.action({ action: 'retryTranslation' }); assert.strictEqual(retries, 1, 'double click cannot request two recoveries');
			retries = 0;
			await assert.rejects(capture.action({ action: 'selectLocale', locale: 'zh-CN' }), /statement-translation-busy/);
			if (outcome === 'cancel') { await capture.action({ action: 'cancelTranslation' }); }
			if (outcome === 'close') { capture.close(); }
			if (outcome === 'replace') { await panels.open({ ...document, title: 'New original' }, uri, source); }
			if (outcome === 'cancel' || outcome === 'close' || outcome === 'replace') {
				const stopped = capture.state.translation;
				progress(1, 2, 'validating'); assert.strictEqual(capture.state.translation, stopped);
			}
			const catalogue = [{ id: '27', family: 'cpp' as const, label: 'C++17' }];
			if (outcome === 'compiler-refresh') { panels.updateLanguages(document.ref, catalogue); }
			finish({ ...document, bodies: [...document.bodies, { locale: 'zh-CN', origin: 'translation', title: 'Translated', sections: [{ format: 'markdown', content: 'Translated' }] }] }); await pending;
			if (outcome === 'success' || outcome === 'compiler-refresh') {
				assert.strictEqual(capture.state.locale, 'zh-CN');
				if (outcome === 'compiler-refresh') { assert.deepStrictEqual(capture.state.problem?.languages, catalogue); }
				await panels.open(document, uri, source);
				assert.match(notices.at(-1) ?? '', /changed.*translate again/i);
			} else { assert.strictEqual(pendingSignal.aborted, true); assert.strictEqual(capture.state.locale, 'en'); }
			panels.dispose();
		}
		const { OjPreferences } = require('../src/preferences');
		for (const outcome of ['newer-selection', 'reopen']) {
			const writes: { locale: string; finish(): void }[] = [];
			const preferences = new OjPreferences({ get: () => 'en', update: (_key: string, locale: string) => new Promise<void>(resolve => writes.push({ locale, finish: resolve })) });
			const atcoder = { ...document, ref: { site: 'atcoder', nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' }, bodies: ['en', 'zh-CN'].map(locale => ({ locale, origin: 'site', sections: [{ format: 'markdown', content: locale + ' original' }] })) };
			const selectionPanels = new ProblemPanel({}, { preferredLanguage: () => undefined, selectLanguage: () => {} }, preferences);
			await selectionPanels.open(atcoder, uri, source); const capture = captures.at(-1)!;
			const oldSelection = capture.action({ action: 'selectLocale', locale: 'zh-CN' });
			if (outcome === 'newer-selection') {
				const newSelection = capture.action({ action: 'selectLocale', locale: 'en' });
				writes[1].finish(); await newSelection;
			} else { await selectionPanels.open({ ...atcoder, title: 'Reopened' }, uri, source); }
			writes[0].finish(); await oldSelection;
			assert.strictEqual(capture.state.locale, 'en', 'late preference completion cannot override the current selection or reopened panel');
			assert.deepStrictEqual(writes.map(write => write.locale), outcome === 'newer-selection' ? ['zh-CN', 'en'] : ['zh-CN']);
			selectionPanels.dispose();
		}
		for (const outcome of ['success', 'preference-failure']) {
			let savedLocale = 'en', preferenceWrites = 0;
			const preferences = new OjPreferences({ get: () => savedLocale, update: async (_key: string, value: string) => { preferenceWrites++; if (outcome === 'preference-failure') { throw new Error('settings-write-failed'); } savedLocale = value; } });
			const atcoder = { ...document, ref: { site: 'atcoder', nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' } };
			const translated = { ...atcoder, bodies: [...atcoder.bodies, { locale: 'zh-CN', origin: 'translation', sections: [{ format: 'markdown', content: '已保存的完整译文' }] }] };
			const atcoderPanels = new ProblemPanel({}, { preferredLanguage: () => undefined, selectLanguage: () => {}, translateStatement: async () => translated }, preferences);
			await atcoderPanels.open(atcoder, uri, source); const capture = captures.at(-1)!;
			assert.strictEqual(capture.state.locale, 'en');
			await capture.action({ action: 'selectLocale', locale: 'zh-CN' });
			assert.strictEqual(preferenceWrites, 1, 'first translation persists the explicitly selected language');
			assert.strictEqual(capture.state.locale, 'zh-CN');
			atcoderPanels.refreshPreferences();
			assert.strictEqual(capture.state.locale, 'zh-CN', 'compiler-only preference refresh retains the current language');
			if (outcome === 'success') {
				assert.strictEqual(savedLocale, 'zh-CN');
				savedLocale = 'en'; atcoderPanels.refreshPreferences(true);
				assert.strictEqual(capture.state.locale, 'en', 'an explicit statement-language setting change still applies');
			} else { assert.match(notices.at(-1) ?? '', /translation.*saved.*language.*not.*saved/i); }
			atcoderPanels.dispose();
		}
		const { userError } = require('../src/messages');
		assert.match(userError(new Error('translation-incomplete')), /did not confirm a complete response/i);
		assert.match(userError(new Error('translation-truncated')), /output limit/i);
		assert.match(userError(new Error('translation-empty-response')), /empty (?:translation|result)/i);
		assert.match(userError(new Error('translation-missing-prose')), /omitted text/i);
		assert.match(userError(new Error('translation-model-changed')), /settings changed/i);
		assert.match(userError(new Error('translation-capacity')), /capacity.*larger/i);
		assert.match(userError(new Error('statement-cache-save-failed')), /could not be saved/i);
		assert.match(userError(new Error('translation-response-timeout')), /respond.*time|timed out/i);
		assert.match(userError(new Error('translation-rate-limit')), /limit|too many/i);
		assert.match(userError(new Error('translation-thinking-unsupported')), /model settings/i);
		assert.doesNotMatch(userError(new Error('statement-cache-unreadable')), /statement-cache-unreadable/);
	} finally { Module._load = original; delete require.cache[modulePath]; fs.rmSync(root, { recursive: true, force: true }); }
});

test('retranslation uses the official source and retains the old translation until a current complete result replaces it', async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'statement-retranslate-')), file = path.join(root, 'a.cpp'); fs.writeFileSync(file, 'int main(){}');
	const uri = pathToFileURL(file).href, source = { uri: { fsPath: file, toString: () => uri }, languageId: 'cpp', isClosed: false };
	const Module = require('module'), original = Module._load;
	const captures: { state: PanelState; action: (value: unknown) => Promise<void>; close(): void }[] = [];
	const modulePath = require.resolve('../src/views/problemPanel'); delete require.cache[modulePath];
	const event = () => ({ dispose() {} });
	Module._load = function (id: string, ...args: unknown[]) {
		if (id === 'vscode') { return { l10n: { t: (value: string) => value }, env: { language: 'zh-cn' }, Uri: { parse: (value: string) => ({ fsPath: fileURLToPath(value) }) }, workspace: { onDidCloseTextDocument: event, onDidSaveTextDocument: event, onDidRenameFiles: event, onDidDeleteFiles: event } }; }
		if (id === './webview') { return { labels: () => ({}), Panel: class {
			constructor(_context: unknown, readonly state: PanelState, action: (value: unknown) => Promise<void>, readonly close: () => void) { captures.push({ state, action, close }); }
			update(value: Partial<PanelState>) { Object.assign(this.state, value); } reveal() {} dispose() { this.close(); }
		} }; }
		return original.call(this, id, ...args);
	};
	try {
		const { ProblemPanel } = require('../src/views/problemPanel');
		const document = { ref: { site: 'luogu' as const, nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, title: 'Original', bodies: [{ locale: 'en', origin: 'site' as const, sections: [{ format: 'markdown' as const, content: 'Original text' }] }, { locale: 'zh-CN', origin: 'translation' as const, sections: [{ format: 'markdown' as const, content: 'Previous translation' }] }], samples: [], limits: [], interactive: false };
		for (const outcome of ['success', 'failure', 'cancel', 'switch', 'close', 'replace']) {
			let calls = 0, finish!: (value: StatementContent) => void, fail!: (error: Error) => void, signal!: AbortSignal;
			const panels = new ProblemPanel({}, { preferredLanguage: () => undefined, selectLanguage: () => {}, translateStatement: (input: StatementRead, target: string, pending: AbortSignal) => {
				calls++; signal = pending;
				assert.strictEqual(input.version.origin, 'site'); assert.strictEqual(input.version.sections[0].content, 'Original text'); assert.strictEqual(target, 'zh-CN');
				return new Promise<StatementContent>((resolve, reject) => { finish = resolve; fail = reject; });
			} });
			await panels.open(document, uri, source); const capture = captures.at(-1)!;
			await capture.action({ action: 'selectLocale', locale: 'en' });
			await capture.action({ action: 'retranslate' }); assert.strictEqual(calls, 0, 'official language cannot be retranslated');
			await capture.action({ action: 'selectLocale', locale: 'zh-CN' });
			const pending = capture.action({ action: 'retranslate' });
			assert.strictEqual(calls, 1, 'an existing translation starts a new generation');
			assert.strictEqual(capture.state.locale, 'zh-CN');
			assert.strictEqual(capture.state.problem?.bodies[1].sections[0].content, 'Previous translation');
			assert.strictEqual(capture.state.translation?.phase, 'waiting');
			await assert.rejects(capture.action({ action: 'retranslate' }), /statement-translation-busy/);
			if (outcome === 'failure') {
				fail(new Error('translation-network')); await assert.rejects(pending, /translation-network/);
			} else {
				if (outcome === 'cancel') { await capture.action({ action: 'cancelTranslation' }); }
				if (outcome === 'switch') { await capture.action({ action: 'selectLocale', locale: 'en' }); }
				if (outcome === 'close') { capture.close(); }
				if (outcome === 'replace') { await panels.open({ ...document, title: 'Reopened problem' }, uri, source); }
				finish({ ...document, bodies: [document.bodies[0], { ...document.bodies[1], sections: [{ format: 'markdown', content: 'New translation' }] }] }); await pending;
			}
			assert.strictEqual(capture.state.problem?.bodies[1].sections[0].content, outcome === 'success' ? 'New translation' : 'Previous translation');
			assert.strictEqual(capture.state.locale, outcome === 'switch' ? 'en' : 'zh-CN');
			if (outcome !== 'success' && outcome !== 'failure') { assert.strictEqual(signal.aborted, true); }
			if (outcome !== 'close') { assert.strictEqual(capture.state.translation, undefined); }
			panels.dispose();
		}
	} finally { Module._load = original; delete require.cache[modulePath]; fs.rmSync(root, { recursive: true, force: true }); }
});
