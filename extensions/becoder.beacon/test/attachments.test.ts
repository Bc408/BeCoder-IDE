/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { suite, test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs/promises';
import nativeFs from 'node:fs/promises';
import * as path from 'path';
import type * as vscode from 'vscode';
import type { StatementTranslationTicket, StatementVersion } from 'becoder-oj-connect';
import { AttachmentError, attachmentBudget, captureClipboardImages, readAttachments, validAttachments, type Attachment } from '../src/attachments';
import { FileTools } from '../src/fileTools';
import { createFileTools } from '../src/workspaceFiles';
import { ChatSession, type Generate, type Snapshot } from '../src/session';
import { ChatHistory, readHistory, type HistoryData } from '../src/history';
import type { ContextOutput } from '../src/contextTools';
import { createGenerator } from '../src/provider';
import { providers, secretName } from '../src/connection';
import { defaultCapabilities } from '../src/models';
import { WebviewResourceDrag } from '../../../src/vs/workbench/contrib/webview/common/webviewResourceDrag';
import { activate, deactivate } from '../src/extension';
import * as mock from './vscodeMock';

type ContextInput = { operation: 'page' | 'currentCode'; id?: string; limit?: number };
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6dwAAAABJRU5ErkJggg==';
const signal = new AbortController().signal;
async function fixture(run: (directory: string) => Promise<void>) {
	const root = path.resolve('../../tmp');
	await fs.mkdir(root, { recursive: true });
	const directory = await fs.mkdtemp(path.join(root, 'beacon-attachments-'));
	try { await run(directory); } finally { assert.ok(directory.startsWith(root + path.sep)); await fs.rm(directory, { recursive: true, force: true }); }
}
async function openChat(view: ReturnType<typeof mock.makeView>): Promise<void> {
	mock.viewProviders.get('becoder.beacon.chat')!.resolveWebviewView(view);
	view.receive({ type: 'ready' });
	await view.untilMessage('snapshot');
}
function response(text = 'answer') {
	return new Response('data: ' + JSON.stringify({ id: 'attachments', choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }) + '\n\ndata: ' + JSON.stringify({ id: 'attachments', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
}
function contextResponse(input: ContextInput, id = 'context-call') {
	return new Response('data: ' + JSON.stringify({ id: 'context', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name: input.operation === 'currentCode' ? 'readCurrentCode' : 'readPage', arguments: JSON.stringify({ ...input, operation: undefined }) } }] }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
}
async function until(condition: () => boolean, label = '') {
	for (let i = 0; i < 200; i++) { if (condition()) { return; } await new Promise(resolve => setTimeout(resolve, 10)); }
	assert.fail('Expected state did not arrive' + (label ? ': ' + label : ''));
}
function requestSystem(body: string): string {
	const messages = (JSON.parse(body) as { messages: { role: string; content: string }[] }).messages;
	return messages.find(message => message.role === 'system')?.content ?? '';
}
function requestTarget(body: string): { id: string; version: string; unavailable?: boolean } | undefined {
	const match = /"target":(\{[^{}]*\})/.exec(requestSystem(body));
	return match ? JSON.parse(match[1]) : undefined;
}

suite('Beacon attachments', () => {
	for (const service of ['microsoft', 'legacy model'] as const) {
		test(`translation activation makes the first ${service} request wait for saved settings`, async t => fixture(async directory => {
			const context = mock.reset(directory);
			const configuration = structuredClone(mock.values.get('modelConfiguration')) as import('../src/modelConfiguration').ModelConfiguration;
			if (service === 'legacy model') { configuration.translationSelection = { provider: 'deepseek', model: 'deepseek-chat' }; }
			mock.values.set('modelConfiguration', configuration);
			let release!: () => void, started!: () => void;
			const held = new Promise<void>(resolve => { release = resolve; }), reading = new Promise<void>(resolve => { started = resolve; });
			const readSecret = context.secrets.get;
			t.mock.method(context.secrets, 'get', async (key: string) => { started(); await held; return readSecret(key); });
			const requests: string[] = [];
			t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
				requests.push(String(url));
				if (service === 'microsoft') {
					return Response.json((JSON.parse(String(init?.body)) as string[]).map(() => ({ translations: [{ text: '译文', to: 'zh-Hans' }] })));
				}
				const body = JSON.parse(String(init?.body)) as { model: string; messages: { role: string; content: string }[] };
				assert.equal(body.model, 'deepseek-chat');
				const payload = JSON.parse(body.messages.find(message => message.role === 'user')!.content) as { parts: { id: string; text: string }[] };
				return response(JSON.stringify({ parts: payload.parts.map(part => ({ id: part.id, text: '译文' })) }));
			});
			const ticket: StatementTranslationTicket = { id: '00000000-0000-4000-8000-000000000001', targetLanguage: 'zh-CN', source: {
				ref: { site: 'codeforces', nativeId: '4/A', url: 'https://codeforces.com/contest/4/problem/A' },
				version: { language: 'en', origin: 'site', title: 'Addition', sections: [{ format: 'markdown', content: 'Add the values.' }] }, samples: [], limits: [], interactive: false
			} };
			let outcome = 'pending';
			const first = activate(context as unknown as vscode.ExtensionContext).then(() => mock.commands.executeCommand('_becoder.beacon.translateProblem', ticket, ticket.id));
			void first.then(() => { outcome = 'complete'; }, error => { outcome = String(error.message); });
			try {
				await reading; await new Promise<void>(resolve => setImmediate(resolve));
				assert.equal(outcome, 'pending', 'The first translation must wait for activation settings instead of failing as unavailable.');
				release();
				const translated = await first as StatementVersion;
				assert.equal(translated.language, 'zh-CN'); assert.equal(translated.title, '译文');
				assert.equal(requests.length, 1, 'The first action succeeds without a second translation request.');
				assert.equal(new URL(requests[0]).hostname, service === 'microsoft' ? 'edge.microsoft.com' : 'api.deepseek.com');
				assert.deepEqual(mock.values.get('modelConfiguration'), configuration, 'Initialization preserves the saved service and model.');
			} finally { release(); await first.catch(() => {}); await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
		}));
	}

	test('translation activation preserves unreadable settings as a failure without sending a request', async t => fixture(async directory => {
		const context = mock.reset(directory);
		t.mock.method(context.secrets, 'get', async () => { throw new Error('secret-storage-unavailable'); });
		const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected-network-request'); });
		try {
			await activate(context as unknown as vscode.ExtensionContext);
			await assert.rejects(mock.commands.executeCommand('_becoder.beacon.translateProblem', { source: {}, targetLanguage: 'zh-CN' }, '00000000-0000-4000-8000-000000000002'), /translation-model-unavailable/);
			assert.equal(fetch.mock.callCount(), 0);
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	}));

	test('obsolete link messages cannot bypass the native Webview opener', async t => fixture(async directory => {
		const context = mock.reset(directory), view = mock.makeView();
		const openExternal = t.mock.method(mock.env, 'openExternal', async () => true);
		try {
			await activate(context as unknown as vscode.ExtensionContext);
			await openChat(view);
			view.receive({ type: 'link', url: 'https://example.org/beacon' });
			assert.equal(openExternal.mock.callCount(), 0, 'Links must go through the host opener and its confirmation');
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	}));

	for (const change of ['edit', 'close', 'replace'] as const) {
		test(`ordinary dirty file ${change} during final verification rejects stale text`, async t => fixture(async directory => {
			mock.reset(directory);
			const file = path.join(directory, 'dirty.cpp'); await fs.writeFile(file, 'saved');
			let captured = false;
			const document = { uri: mock.Uri.file(file), version: 1, isClosed: false, getText: () => { captured = true; return 'old dirty code'; } };
			mock.workspace.textDocuments = [document];
			const stat = nativeFs.stat;
			t.mock.method(nativeFs, 'stat', async (...args: Parameters<typeof fs.stat>) => {
				const value = await stat(...args);
				if (captured) {
					if (change === 'edit') { document.version++; }
					if (change === 'close') { document.isClosed = true; }
					if (change === 'replace') { mock.workspace.textDocuments = [{ ...document }]; }
				}
				return value;
			});
			const result = await createFileTools('workspace', [{ name: 'root', path: directory }]).execute({ operation: 'read', path: file }, signal);
			assert.equal(result.ok, false); assert.equal(result.code, 'conflict'); assert.equal(result.contents, undefined);
		}));
	}

	test('a first short question with the discovered 1M model reaches live code and the answer through all tools', async () => fixture(async directory => {
		const context = mock.reset(directory), view = mock.makeView(), originalFetch = globalThis.fetch;
		const configuration = structuredClone(mock.values.get('modelConfiguration')) as import('../src/modelConfiguration').ModelConfiguration;
		configuration.providers.deepseek.models[0].discovered = { ...defaultCapabilities, source: 'service', contextWindow: 1048576, maxOutputTokens: 393216 };
		mock.values.set('modelConfiguration', configuration); mock.values.set('webEnabled', true);
		const native = mock.commandHandlers.get('_becoder.beacon.context')!;
		const requests: string[] = []; let reads = 0, saves = 0;
		mock.commandHandlers.set('_becoder.beacon.context', (operation, input) => {
			if (operation === 'pages') { return [{ id: 'code-a', kind: 'text', title: 'abc485_b.cpp', uri: 'file:///C:/chosen/abc485_b.cpp', version: '1', languageId: 'cpp', active: true }]; }
			if (operation === 'listRecent') { const { producer } = input as { producer: string }; return Array.from({ length: producer === 'problem' ? 13 : 20 }, (_, index) => ({ producer, id: `record-${producer}-${index}`, revision: 1, capturedAt: 1795401000000 + index, viewedAt: 1795401000000 + index, sourceUri: `file:///C:/practice/atcoder/abc485/abc485_${index}.cpp`, state: 'finished', problem: { site: 'atcoder', nativeId: `abc485/abc485_${index}`, url: `https://atcoder.jp/contests/abc485/tasks/abc485_${index}` } })); }
			if (operation === 'listCodeSnapshots') { return Array.from({ length: 10 }, (_, index) => ({ id: `code-${index}`, fileName: 'abc485_b.cpp', sourceUri: 'file:///C:/practice/atcoder/abc485/abc485_b.cpp', version: String(index), capturedAt: 1795401000000 + index, lastObservedAt: 1795401000000 + index })); }
			if (operation === 'visibleCurrentCode') { reads++; return [{ fileName: 'abc485_b.cpp', filePath: 'C:/chosen/abc485_b.cpp', isDirty: false, code: 'int main(){return 0;}' }]; }
			if (operation === 'saveCodeRead') { saves++; return { state: 'saved', id: 'code-one', reused: false }; }
			return native(operation, input);
		});
		globalThis.fetch = async (_url, init) => { requests.push(String(init?.body)); return requests.length === 1 ? contextResponse({ operation: 'currentCode' }) : response('已读取当前代码'); };
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean };
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
			view.receive({ type: 'selectWorkspace', root: directory }); await until(() => snapshot().busy); await until(() => !snapshot().busy);
			view.receive({ type: 'send', text: '我这份代码写对了吗' }); await until(() => snapshot().messages.length === 2 && !snapshot().busy);
			assert.equal(snapshot().error, ''); assert.equal(requests.length, 2);
			assert.deepEqual(JSON.parse(requests[0]).tools.map((tool: { function: { name: string } }) => tool.function.name).sort(), ['browseWeb', 'fetchProblem', 'inspectFile', 'readBeCoderInfo', 'readCurrentCode', 'readPage', 'readProblemRecord', 'readRunRecord', 'readVerdictRecord'].sort());
			assert.equal(reads, 1); assert.equal(saves, 0); assert.ok(requests[1].includes('int main(){return 0;}'));
			assert.equal(snapshot().messages[1].text, '已读取当前代码');
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } globalThis.fetch = originalFetch; }
	}));
	for (const action of ['regenerate', 'edit', 'continue'] as const) {
		test(`the model receives page observations without a bound discussion object on ${action}`, async () => fixture(async directory => {
			const context = mock.reset(directory), view = mock.makeView(), originalFetch = globalThis.fetch;
			const native = mock.commandHandlers.get('_becoder.beacon.context')!;
			const requests: string[] = []; let active = 'a', paused = action === 'continue';
			globalThis.fetch = async (_url, options) => {
				requests.push(String(options?.body));
				if (!paused) { return response(); }
				return new Response(new ReadableStream({ start(controller) {
					controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ id: 'paused', choices: [{ index: 0, delta: { content: 'half' }, finish_reason: null }] }) + '\n\n'));
					options?.signal?.addEventListener('abort', () => controller.error(options.signal?.reason), { once: true });
				} }), { headers: { 'Content-Type': 'text/event-stream' } });
			};
			mock.commandHandlers.set('_becoder.beacon.context', (operation, input) => operation === 'pages' ? ['a', 'b'].map(id => ({ id, kind: 'text', title: id + '.cpp', version: '1', languageId: 'cpp', active: id === active })) : native(operation, input));
			const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; usedTarget?: string; selectedTarget?: string };
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
				view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
				view.receive({ type: 'send', text: 'Discuss B even though A is open' });
				if (paused) { await until(() => snapshot().messages.at(-1)?.text === 'half'); view.receive({ type: 'stop' }); }
				await until(() => snapshot().messages.length === 2 && !snapshot().busy);
				assert.equal(snapshot().usedTarget, undefined); assert.equal(snapshot().selectedTarget, undefined);
				assert.equal(Reflect.get(snapshot().messages[0], 'target'), undefined);
				assert.equal(Reflect.get(snapshot().messages[0], 'targetSelection'), undefined);
				active = 'b'; paused = false;
				view.receive({ type: action, id: action === 'edit' ? snapshot().messages[0].id : snapshot().messages[1].id, text: 'Explain B' });
				await until(() => requests.length === 2 && !snapshot().busy);
				assert.equal(requestTarget(requests[1]), undefined);
				assert.ok(requestSystem(requests[1]).includes('b.cpp'));
				assert.equal(mock.commandCalls.some(call => ['currentCode', 'saveCodeRead'].includes(String(call.args[0]))), false, 'Sending and resuming do not read or bind code');
			} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } globalThis.fetch = originalFetch; }
		}));
	}
	for (const change of ['changed', 'closed'] as const) {
		test(`regeneration reads the current ${change} page without reviving a separate historical body`, async () => fixture(async directory => {
			const context = mock.reset(directory); const view = mock.makeView(); const originalFetch = globalThis.fetch;
			const native = mock.commandHandlers.get('_becoder.beacon.context')!;
			let open = true; let version = '1'; let reads = 0; let requested: ContextInput | undefined = { operation: 'page', id: 'a' };
			const requests: string[] = [];
			const outputs: ContextOutput[] = [];
			let cursor = 0;
			globalThis.fetch = async (_input, options) => {
				const body = String(options?.body); requests.push(body);
				const messages = (JSON.parse(body) as { messages: { role: string; content: string }[] }).messages;
				const latest = messages.at(-1); if (latest?.role === 'tool') { outputs.push(JSON.parse(latest.content)); }
				if (requested) { const input = requested; requested = undefined; return contextResponse(input, 'capture-' + requests.length); }
				return response();
			};
			mock.commandHandlers.set('_becoder.beacon.context', (operation, input) => {
				const page = { id: 'a', kind: 'text', title: 'a.cpp', uri: 'file:///C:/chosen/a.cpp', version, active: true };
				if (operation === 'pages') { return open ? [page] : []; }
				if (operation === 'page') { reads++; assert.equal((input as { version: string }).version, version); return { ...page, contents: 'captured V' + version, totalCharacters: 11 }; }
				return native(operation, input);
			});
			const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; requestNotice?: { text: string } };
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
				view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
				view.receive({ type: 'selectWorkspace', root: directory }); await until(() => snapshot().busy); await until(() => !snapshot().busy);
				view.receive({ type: 'send', text: 'Explain V1' }); await until(() => requests.length === 2 && !snapshot().busy);
				assert.equal(outputs.at(-1)?.contents, 'captured V1'); assert.equal(reads, 1);
				version = '2'; open = change !== 'closed'; cursor = requests.length;
				requested = { operation: 'page', id: 'a' };
				view.receive({ type: 'regenerate', id: snapshot().messages[1].id }); await until(() => requests.length === cursor + 2 && !snapshot().busy);
				assert.equal(requestTarget(requests[cursor])?.version, undefined, 'ordinary text without a code language is not the live code target');
				assert.doesNotMatch(requests[cursor], /captured V1/);
				if (change === 'closed') {
					assert.equal((outputs.at(-1)?.error as { code: string })?.code, 'not_found');
					assert.equal(outputs.at(-1)?.contents, undefined); assert.equal(reads, 1);
				} else {
					assert.equal(outputs.at(-1)?.error, undefined); assert.equal(outputs.at(-1)?.contents, 'captured V2');
					assert.equal(outputs.at(-1)?.source?.version, '2'); assert.equal(reads, 2);
				}
				assert.equal(snapshot().requestNotice, undefined, 'The host does not claim a send-time version lock or missing code snapshot');
				cursor = requests.length; open = false;
				view.receive({ type: 'send', text: 'Continue with the actual returned facts' }); await until(() => requests.length === cursor + 1 && !snapshot().busy);
				assert.doesNotMatch(requests[cursor], /captured V1/);
				if (change === 'changed') { assert.match(requests[cursor], /captured V2/); }
				assert.equal(reads, change === 'changed' ? 2 : 1, 'Completed page exchanges replay without reading a closed page');
			} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } globalThis.fetch = originalFetch; }
		}));
	}
	for (const action of ['edit', 'regenerate'] as const) {
		test(`ordinary page results exclude a deleted suffix after ${action} and a later new question`, async () => fixture(async directory => {
			const context = mock.reset(directory); const view = mock.makeView(); const originalFetch = globalThis.fetch;
			const native = mock.commandHandlers.get('_becoder.beacon.context')!;
			let active = 'a'; let openB = true;
			let requested: ContextInput | undefined = { operation: 'page', id: 'a' };
			const requests: string[] = [];
			globalThis.fetch = async (_input, options) => {
				requests.push(String(options?.body));
				if (requested) { const input = requested; requested = undefined; return contextResponse(input, 'capture-' + requests.length); }
				return response();
			};
			mock.commandHandlers.set('_becoder.beacon.context', (operation, input) => {
				const pages = ['a', ...(openB ? ['b'] : [])].map(id => ({ id, kind: 'text', title: id + '.cpp', uri: 'file:///C:/chosen/' + id + '.cpp', version: '1', active: id === active }));
				if (operation === 'pages') { return pages; }
				if (operation === 'page') { const page = pages.find(page => page.id === (input as { id: string }).id)!; return { ...page, contents: 'captured ' + page.id, totalCharacters: 10 }; }
				return native(operation, input);
			});
			const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; activeId: string };
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
				view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
				view.receive({ type: 'selectWorkspace', root: directory }); await until(() => snapshot().busy); await until(() => !snapshot().busy);
				view.receive({ type: 'send', text: 'First question A' }); await until(() => requests.length === 2 && !snapshot().busy);
				const firstUser = snapshot().messages[0].id; const firstReply = snapshot().messages[1].id;
				active = 'b'; requested = { operation: 'page', id: 'b' };
				view.receive({ type: 'send', text: 'Later question B' }); await until(() => requests.length === 4 && !snapshot().busy);
				assert.equal(snapshot().messages[3].status, 'complete', snapshot().error);
				const actualTools = JSON.stringify((JSON.parse(requests[3]) as { messages: { role: string; content: unknown }[] }).messages.filter(message => message.role === 'tool'));
				assert.ok(actualTools.includes('captured b'), actualTools);
				openB = false; active = 'a';
				view.receive({ type: action, id: action === 'edit' ? firstUser : firstReply, text: 'Revised first question A' }); await until(() => requests.length === 5 && !snapshot().busy);
				assert.doesNotMatch(requests[4], /page:b:1:|Later question B|captured b/);
				assert.doesNotMatch(requests[4], /captured a/, 'The removed answer no longer contributes its returned page body');
				requested = { operation: 'page', id: 'a' };
				view.receive({ type: 'send', text: 'Follow-up A' }); await until(() => requests.length === 7 && !snapshot().busy);
				assert.doesNotMatch(requests[5], /page:b:1:|Later question B|captured b/);
				await mock.commands.executeCommand('_becoder.beacon.flush');
				const saved = mock.beaconConversations.get(`${directory}:${snapshot().activeId}`)!.data;
				assert.deepEqual(saved.contextSnapshots ?? [], []);
				assert.match(JSON.stringify(saved.messages), /captured a/);
				assert.doesNotMatch(JSON.stringify(saved.messages), /captured b|Later question B/);
			} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } globalThis.fetch = originalFetch; }
		}));
	}
	test('a closed page read cannot restore a body consumed only in a deleted later answer', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView(); const originalFetch = globalThis.fetch;
		const native = mock.commandHandlers.get('_becoder.beacon.context')!;
		let open = true; let requested: ContextInput | undefined;
		const requests: string[] = []; const outputs: ContextOutput[] = [];
		globalThis.fetch = async (_input, options) => {
			const body = String(options?.body); requests.push(body);
			const latest = (JSON.parse(body) as { messages: { role: string; content: string }[] }).messages.at(-1);
			if (latest?.role === 'tool') { outputs.push(JSON.parse(latest.content)); }
			if (requested) { const input = requested; requested = undefined; return contextResponse(input, 'capture-' + requests.length); }
			return response();
		};
		mock.commandHandlers.set('_becoder.beacon.context', (operation, input) => {
			const page = { id: 'a', kind: 'text', title: 'a.cpp', version: '1', active: true };
			if (operation === 'pages') { return open ? [page] : []; }
			if (operation === 'page') { return { ...page, contents: 'only read in the later answer', totalCharacters: 29 }; }
			return native(operation, input);
		});
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; requestNotice?: { text: string } };
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
			view.receive({ type: 'selectWorkspace', root: directory }); await until(() => snapshot().busy); await until(() => !snapshot().busy);
			view.receive({ type: 'send', text: 'A conceptual question without reading A' }); await until(() => requests.length === 1 && !snapshot().busy);
			requested = { operation: 'page', id: 'a' };
			view.receive({ type: 'send', text: 'Read A only now' }); await until(() => requests.length === 3 && !snapshot().busy);
			open = false; requested = { operation: 'page', id: 'a' };
			view.receive({ type: 'edit', id: snapshot().messages[0].id, text: 'Revise the first conceptual question' }); await until(() => requests.length === 5 && !snapshot().busy);
			assert.doesNotMatch(requests[3], /only read in the later answer/);
			assert.equal((outputs.at(-1)?.error as { code: string })?.code, 'not_found');
			assert.equal(outputs.at(-1)?.contents, undefined);
			assert.equal(snapshot().requestNotice, undefined, 'A closed page is reported by the tool without obsolete snapshot claims');
			view.receive({ type: 'send', text: 'Another conceptual question' }); await until(() => requests.length === 6 && !snapshot().busy);
			assert.doesNotMatch(requests[5], /only read in the later answer|page:a:1:/);
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } globalThis.fetch = originalFetch; }
	}));
	test('a follow-up supplies observed active-page metadata without choosing a discussion object', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView();
		const native = mock.commandHandlers.get('_becoder.beacon.context')!;
		const originalFetch = globalThis.fetch;
		let active = 'a';
		const requests: string[] = [];
		globalThis.fetch = async (_input, options) => { requests.push(String(options?.body)); return response(); };
		mock.commandHandlers.set('_becoder.beacon.context', (operation, input) => operation === 'pages' ? ['a', 'b'].map(id => ({ id, kind: 'text', title: id + '.cpp', version: id + ':2', languageId: 'cpp', active: id === active })) : native(operation, input));
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; usedTarget?: string };
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
			view.receive({ type: 'send', text: 'Where is the error?' }); await until(() => snapshot().messages.length === 2 && !snapshot().busy);
			assert.equal(snapshot().usedTarget, undefined);
			active = 'b';
			view.receive({ type: 'send', text: 'What about now?' }); await until(() => snapshot().messages.length === 4 && !snapshot().busy);
			const system = (JSON.parse(requests[1]) as { messages: { role: string; content: string }[] }).messages.find(message => message.role === 'system')!.content;
			assert.doesNotMatch(system, /"target":/);
			assert.ok(system.includes('"id":"b","kind":"text","title":"b.cpp","version":"b:2","languageId":"cpp","active":true'));
			assert.equal(snapshot().usedTarget, undefined);
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } globalThis.fetch = originalFetch; }
	}));
	test('settings key reveal addresses the requested provider and includes its identity', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView();
		await context.secrets.store(secretName('bailian'), 'bailian-key-for-reveal');
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'settings' }); const panel = mock.panels.at(-1)!; panel.receive({ type: 'ready' });
			const settings = () => (panel.messages.filter(message => message.type === 'settingsSnapshot').at(-1) as { settings: { revision: number; pending: boolean } } | undefined)?.settings;
			await until(() => !!settings() && !settings()!.pending);
			panel.receive({ type: 'connectionKey', provider: 'bailian', action: 'reveal', revision: settings()!.revision, requestId: 810 });
			await until(() => panel.messages.some(message => message.type === 'connectionKey' && message.requestId === 810));
			assert.deepStrictEqual(panel.messages.find(message => message.type === 'connectionKey' && message.requestId === 810), { type: 'connectionKey', provider: 'bailian', requestId: 810, revision: settings()!.revision, key: 'bailian-key-for-reveal' });
			assert.ok(!JSON.stringify(panel.messages.filter(message => message.type === 'settingsSnapshot')).includes('bailian-key-for-reveal'));
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	}));
	test('settings notifications stay in the settings panel while chat model changes still notify chat', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView();
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { requestNotice?: unknown };
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'ready' }); await until(() => !!snapshot());
			view.receive({ type: 'settings' }); const panel = mock.panels.at(-1)!; panel.receive({ type: 'ready' });
			const settings = () => (panel.messages.filter(message => message.type === 'settingsSnapshot').at(-1) as { settings: { revision: number } }).settings;
			await until(() => !!settings());
			panel.receive({ type: 'saveKey', provider: 'deepseek', revision: settings().revision, requestId: 801, key: 'fixture-settings-only-key' });
			await until(() => panel.messages.some(message => message.type === 'settingsResult' && message.requestId === 801));
			assert.equal(panel.messages.find(message => message.type === 'settingsResult' && message.requestId === 801)?.ok, true);
			assert.equal(snapshot().requestNotice, undefined, 'Saving a key in settings must not create a chat notice');
			panel.receive({ type: 'saveKey', provider: 'deepseek', revision: -1, requestId: 802, key: 'fixture-stale-key' });
			await until(() => panel.messages.some(message => message.type === 'settingsResult' && message.requestId === 802));
			assert.equal(snapshot().requestNotice, undefined, 'Settings failures must not create a chat notice');
			view.receive({ type: 'selectModel', provider: 'deepseek', id: 'missing-model', revision: settings().revision, requestId: 803 });
			await until(() => !!snapshot().requestNotice);
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	}));

	test('settings batch rejects chat, preserves draft, and cancellation retires without replay', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView(); const originalFetch = globalThis.fetch;
		let calls = 0; let aborted = false;
		globalThis.fetch = async (_url, options) => { calls++; return new Promise((_resolve, reject) => options?.signal?.addEventListener('abort', () => { aborted = true; reject(options.signal?.reason); }, { once: true })); };
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; viewKey: string; draftText: string };
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
			view.receive({ type: 'draft', text: 'unsent question', viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === 'unsent question');
			view.receive({ type: 'settings' }); const panel = mock.panels.at(-1)!; panel.receive({ type: 'ready' });
			const settings = () => (panel.messages.filter(message => message.type === 'settingsSnapshot').at(-1) as { settings: { revision: number; providerTest?: { id: string; running: boolean; models: { status: string }[] } } }).settings;
			await panel.untilMessage('settingsSnapshot', message => message.busy === false && !!message.context);
			panel.receive({ type: 'testProvider', provider: 'deepseek', revision: settings().revision, requestId: 91 }); await until(() => calls === 1);
			view.receive({ type: 'send', text: 'unsent question' }); await until(() => !snapshot().busy);
			assert.equal(snapshot().messages.length, 0); assert.equal(snapshot().draftText, 'unsent question');
			panel.receive({ type: 'testProvider', provider: 'deepseek', revision: settings().revision, requestId: 92 });
			await until(() => panel.messages.some(message => message.type === 'settingsResult' && message.requestId === 92)); assert.equal(calls, 1);
			panel.receive({ type: 'cancelProviderTest', provider: 'deepseek', revision: settings().revision, requestId: 93, testId: settings().providerTest!.id });
			await until(() => settings().providerTest?.running === false);
			assert.equal(aborted, true); assert.equal(calls, 1); assert.deepStrictEqual(settings().providerTest?.models.map(model => model.status), ['cancelled', 'cancelled']);
			globalThis.fetch = async () => { calls++; return response(); };
			view.receive({ type: 'send', text: 'unsent question' }); await until(() => snapshot().messages.at(-1)?.status === 'complete' && !snapshot().busy);
			assert.equal(calls, 2); assert.equal(snapshot().messages.length, 2);
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } globalThis.fetch = originalFetch; }
	}));

	test('a settings test cannot admit a send that outlives it while the first draft is opening', async t => fixture(async directory => {
		const context = mock.reset(directory), view = mock.makeView();
		const probe = Promise.withResolvers<void>(), opening = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
		const native = mock.commandHandlers.get('_becoder.beacon.context')!;
		const fetch = t.mock.method(globalThis, 'fetch', async () => { await probe.promise; return response('OK'); });
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; canSend: boolean; viewKey: string; draftText: string };
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view); await until(() => snapshot()?.configured);
			view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy);
			view.receive({ type: 'settings' }); const panel = mock.panels.at(-1)!; panel.receive({ type: 'ready' });
			const ready = await panel.untilMessage('settingsSnapshot', message => message.busy === false && !!message.context);
			panel.receive({ type: 'testProvider', provider: 'deepseek', revision: (ready.settings as { revision: number }).revision, requestId: 91 });
			await until(() => fetch.mock.callCount() === 1);
			mock.commandHandlers.set('_becoder.beacon.context', async (operation, input) => {
				if (operation === 'open') { opening.resolve(); await release.promise; }
				return native(operation, input);
			});
			const { viewKey, canSend } = snapshot();
			view.receive({ type: 'draft', text: 'still unsent', viewKey }); await opening.promise;
			view.receive({ type: 'send', text: 'still unsent', viewKey });
			probe.resolve();
			await panel.untilMessage('settingsSnapshot', message => (message.settings as { providerTest?: { running: boolean } }).providerTest?.running === false);
			const calls = fetch.mock.callCount();
			release.resolve(); await until(() => !snapshot().busy && !!mock.beaconContext.activeId);
			assert.equal(fetch.mock.callCount(), calls, 'Completing the probes must never replay the blocked send');
			assert.equal(canSend, false); assert.equal(snapshot().canSend, true);
			assert.equal(snapshot().draftText, 'still unsent');
			assert.equal(view.messages.some(message => message.type === 'sendAccepted'), false);
			view.receive({ type: 'send', text: 'still unsent', viewKey });
			await until(() => !snapshot().busy && snapshot().messages.length === 2);
			assert.equal(fetch.mock.callCount(), calls + 1);
		} finally { probe.resolve(); release.resolve(); mock.commandHandlers.set('_becoder.beacon.context', native); await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	}));
	test('typing during mode IPC and a failed return preserve the latest pending input', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView(); const originalFetch = globalThis.fetch;
		globalThis.fetch = async () => response();
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { navigationBusy: boolean; draftText: string; viewKey: string; screen: string; activeId: string; configured: boolean; permission: string; requestNotice?: unknown };
		let finish!: () => void;
		const originalTransport = mock.commandHandlers.get('_becoder.beacon.context')!;
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
			view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy);
			view.receive({ type: 'send', text: 'source' }); await until(() => snapshot().messages.length === 2 && !snapshot().busy);
			const sourceId = snapshot().activeId;
			view.receive({ type: 'draft', text: 'before switching', viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === 'before switching');
			const native = mock.commandHandlers.get('_becoder.beacon.context')!;
			let enter!: () => void; const entered = new Promise<void>(resolve => { enter = resolve; }); const barrier = new Promise<void>(resolve => { finish = resolve; });
			mock.commandHandlers.set('_becoder.beacon.context', async (operation, input) => { if (operation === 'mode') { enter(); await barrier; } return native(operation, input); });
			view.receive({ type: 'setPermission', permission: 'none' }); await entered;
			assert.equal(snapshot().navigationBusy, true, 'Mode switching identifies its existing lock for presentation');
			view.receive({ type: 'draft', text: 'typed during switch', viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === 'typed during switch'); finish();
			await until(() => snapshot().permission === 'none' && !snapshot().busy);
			assert.equal(snapshot().navigationBusy, false);
			assert.equal(snapshot().draftText, 'typed during switch');
			mock.commandHandlers.set('_becoder.beacon.context', (operation, input) => { if (operation === 'release') { throw new Error('beacon-write-busy'); } return native(operation, input); });
			view.receive({ type: 'back' }); await until(() => !!snapshot().requestNotice && !snapshot().busy);
			assert.equal(snapshot().screen, 'conversation'); assert.equal(snapshot().activeId, sourceId); assert.equal(snapshot().draftText, 'typed during switch');
		} finally { finish?.(); mock.commandHandlers.set('_becoder.beacon.context', originalTransport); await deactivate(); for (const item of context.subscriptions) { item.dispose(); } globalThis.fetch = originalFetch; }
	}));
	for (const failure of ['history', 'view'] as const) {
		for (const edit of [false, true]) {
			test('returning from Blackout retries the same home draft after failed ' + failure + ', edit=' + edit, async t => fixture(async directory => {
				const context = mock.reset(directory), view = mock.makeView();
				const fetch = t.mock.method(globalThis, 'fetch', async () => response());
				const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; viewKey: string; draftText: string; screen: string; modeTransitionPending: boolean; saveFailed: boolean };
				const navigate = async (message: unknown) => { view.receive(message); await until(() => snapshot().busy); await until(() => !snapshot().busy); };
				const native = mock.commandHandlers.get('_becoder.beacon.context')!;
				try {
					await activate(context as unknown as vscode.ExtensionContext); await openChat(view); await until(() => snapshot()?.configured);
					await navigate({ type: 'selectWorkspace', root: directory });
					await navigate({ type: 'setPermission', permission: 'none' });
					await navigate({ type: 'send', text: 'in memory only' });
					view.receive({ type: 'draft', text: 'carried', viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === 'carried');
					await navigate({ type: 'setPermission', permission: 'workspace' });
					let failed = false;
					mock.commandHandlers.set('_becoder.beacon.context', (operation, input) => {
						if (operation === failure && !failed && mock.beaconContext.activeId) { failed = true; throw new Error('transient storage failure'); }
						return native(operation, input);
					});
					await navigate({ type: 'back' });
					assert.ok(failed);
					const id = mock.beaconContext.activeId;
					assert.ok(id); assert.equal(snapshot().screen, 'home');
					assert.equal(snapshot().draftText, 'carried');
					if (edit) {
						view.receive({ type: 'draft', text: 'later', viewKey: snapshot().viewKey });
						await until(() => snapshot().draftText === 'later');
					}
					await mock.commands.executeCommand('_becoder.beacon.flush');
					assert.equal(mock.beaconContext.activeId, id);
					assert.equal(mock.beaconConversations.size, 1);
					const data = mock.beaconConversations.get(directory + ':' + id)?.data;
					assert.equal(data?.draft?.text, edit ? 'later' : 'carried');
					assert.deepStrictEqual(data?.messages, []);
					assert.equal(mock.beaconResumes.get(directory)?.homeId, id);
					assert.equal(snapshot().modeTransitionPending, false);
					assert.equal(fetch.mock.callCount(), 1);
				} finally { mock.commandHandlers.set('_becoder.beacon.context', native); await deactivate()?.catch(() => undefined); for (const item of context.subscriptions) { item.dispose(); } }
			}));
		}
	}
	test('opening history after a mode switch saves the pending home draft separately', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView(); const originalFetch = globalThis.fetch;
		globalThis.fetch = async () => response();
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { draftText: string; viewKey: string; screen: string; activeId: string; configured: boolean; history: { id: string }[] };
		const navigate = async (message: unknown) => { view.receive(message); await until(() => snapshot().busy); await until(() => !snapshot().busy); };
		const write = async (text: string) => { view.receive({ type: 'draft', text, viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === text); };
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'ready' }); await until(() => snapshot()?.configured); await navigate({ type: 'selectWorkspace', root: directory });
			view.receive({ type: 'send', text: 'saved source' }); await until(() => snapshot().messages.length === 2 && !snapshot().busy);
			const sourceId = snapshot().activeId; await write('detail input');
			await navigate({ type: 'setPermission', permission: 'none' });
			view.receive({ type: 'send', text: 'temporary fork' }); await until(() => snapshot().messages.length === 4 && !snapshot().busy);
			await navigate({ type: 'back' }); await write('carried home');
			await navigate({ type: 'setPermission', permission: 'workspace' });
			assert.deepStrictEqual(snapshot().history.map(item => item.id), [sourceId]);
			await navigate({ type: 'openHistory', conversationId: sourceId });
			assert.equal(snapshot().activeId, sourceId); assert.equal(snapshot().draftText, ''); assert.equal(snapshot().messages.length, 2);
			await navigate({ type: 'back' }); assert.equal(snapshot().draftText, 'carried home');
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } globalThis.fetch = originalFetch; }
	}));
	test('mode changes keep the composer and fork ordinary page history without a separate body copy', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView(); const originalFetch = globalThis.fetch;
		let requests = 0;
		globalThis.fetch = async (_url, init) => {
			assert.doesNotMatch(String(init?.body), /legacy-private-only/);
			if (requests++ === 0) {
				return new Response('data: ' + JSON.stringify({ id: 'capture', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'page-capture', type: 'function', function: { name: 'readPage', arguments: JSON.stringify({ id: 'page-one', limit: 3 }) } }] }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
			}
			return response();
		};
		const transport = mock.commandHandlers.get('_becoder.beacon.context')!;
		mock.commandHandlers.set('_becoder.beacon.context', (operation, input) => {
			if (operation === 'pages') { return [{ id: 'page-one', kind: 'text', title: 'capture', version: 'v1', dirty: true }]; }
			if (operation === 'page') { return { id: 'page-one', kind: 'text', title: 'capture', version: 'v1', dirty: true, contents: 'complete captured page beyond the requested excerpt', totalCharacters: 51 }; }
			if (operation === 'runtimeList') { return []; }
			return transport(operation, input);
		});
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { draftText: string; viewKey: string; screen: string; activeId: string; configured: boolean };
		const navigate = async (message: unknown) => { view.receive(message); await until(() => snapshot().busy); await until(() => !snapshot().busy); };
		const write = async (text: string) => { view.receive({ type: 'draft', text, viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === text); };
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
			await navigate({ type: 'selectWorkspace', root: directory });
			view.receive({ type: 'send', text: 'original question' }); await until(() => snapshot().messages.length === 2 && !snapshot().busy);
			const originalId = snapshot().activeId;
			await mock.commands.executeCommand('_becoder.beacon.flush');
			const original = mock.beaconConversations.get(`${directory}:${originalId}`)!.data;
			assert.deepEqual(original.contextSnapshots ?? [], []);
			assert.match(JSON.stringify(original.messages), /"contents":"com"/);
			assert.doesNotMatch(JSON.stringify(original), /complete captured page beyond the requested excerpt/);
			await navigate({ type: 'back' });
			const legacy = [{ key: 'page:closed:old:', raw: 'legacy-private-only' }, { unrecognized: true }];
			mock.beaconConversations.get(`${directory}:${originalId}`)!.data.contextSnapshots = legacy;
			await navigate({ type: 'openHistory', conversationId: originalId });
			await write('question B');
			await navigate({ type: 'setPermission', permission: 'computer' });
			assert.equal(snapshot().activeId, originalId); assert.equal(snapshot().draftText, 'question B');
			await navigate({ type: 'setPermission', permission: 'workspace' });
			await navigate({ type: 'setPermission', permission: 'none' });
			assert.equal(snapshot().screen, 'conversation'); assert.equal(snapshot().activeId, originalId);
			assert.equal(snapshot().draftText, 'question B'); assert.equal(snapshot().messages.length, 2);
			await navigate({ type: 'setPermission', permission: 'none' });
			assert.equal(snapshot().activeId, originalId); assert.equal(snapshot().messages.length, 2);
			await navigate({ type: 'setPermission', permission: 'workspace' });
			assert.equal(snapshot().activeId, originalId); assert.equal(snapshot().draftText, 'question B');
			await navigate({ type: 'setPermission', permission: 'none' });
			view.receive({ type: 'send', text: 'question B' }); await until(() => snapshot().messages.length === 4 && !snapshot().busy);
			assert.notEqual(snapshot().activeId, originalId);
			assert.equal(snapshot().messages[2].transition, 'temporary');
			const source = mock.beaconConversations.get(`${directory}:${originalId}`)!;
			assert.equal(source.data.messages.length, 2); assert.deepStrictEqual(source.data.draft, { text: '', attachments: [] });
			assert.deepEqual(source.data.contextSnapshots, legacy, 'The source retains its opaque old data when the accepted send forks');
			const temporaryId = snapshot().activeId;
			await write('question D'); await navigate({ type: 'setPermission', permission: 'workspace' });
			assert.equal(snapshot().activeId, temporaryId); assert.equal(snapshot().draftText, 'question D');
			view.receive({ type: 'send', text: 'question D' }); await until(() => snapshot().messages.length === 6 && !snapshot().busy);
			const savedId = snapshot().activeId; assert.notEqual(savedId, originalId); assert.notEqual(savedId, temporaryId);
			assert.equal(snapshot().messages[4].transition, 'persistent');
			await mock.commands.executeCommand('_becoder.beacon.flush');
			assert.equal(mock.beaconConversations.get(`${directory}:${savedId}`)!.data.messages.length, 6);
			const forked = mock.beaconConversations.get(`${directory}:${savedId}`)!.data;
			assert.deepEqual(forked.contextSnapshots ?? [], []);
			assert.match(JSON.stringify(forked.messages), /"contents":"com"/);
			assert.doesNotMatch(JSON.stringify(forked), /complete captured page beyond the requested excerpt/);
			await navigate({ type: 'back' }); await navigate({ type: 'deleteHistory', conversationId: originalId });
			await navigate({ type: 'openHistory', conversationId: savedId });
			assert.equal(snapshot().messages.length, 6); assert.equal(snapshot().messages[0].text, 'original question');
			assert.equal(snapshot().messages[2].transition, 'temporary'); assert.equal(snapshot().messages[4].transition, 'persistent');
			await deactivate(); await activate(context as unknown as vscode.ExtensionContext);
			const reopened = mock.makeView(); await openChat(reopened); reopened.receive({ type: 'ready' });
			const restored = () => reopened.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as ReturnType<typeof snapshot>;
			await until(() => restored()?.activeId === savedId && restored().messages.length === 6);
			assert.equal(restored().messages[2].transition, 'temporary'); assert.equal(restored().messages[4].transition, 'persistent');
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } globalThis.fetch = originalFetch; }
	}));
	test('late request actions from a previous view cannot mutate the current conversation', async () => fixture(async directory => {
		for (const type of ['send', 'regenerate', 'continue'] as const) {
			const context = mock.reset(directory), view = mock.makeView(), originalFetch = globalThis.fetch;
			let requests = 0; globalThis.fetch = async () => { requests++; return response(); };
			const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; viewKey: string; draftText: string };
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
				view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
				const staleView = snapshot().viewKey;
				view.receive({ type: 'send', text: 'current question', viewKey: staleView });
				await until(() => snapshot().messages.at(-1)?.status === 'complete' && !snapshot().busy);
				assert.notEqual(snapshot().viewKey, staleView);
				view.receive({ type: 'draft', text: 'current unsent draft', viewKey: snapshot().viewKey });
				await until(() => snapshot().draftText === 'current unsent draft');
				const before = JSON.stringify(snapshot().messages);
				view.receive({ type, id: snapshot().messages.at(-1)!.id, text: 'late old question', viewKey: staleView });
				assert.equal(snapshot().busy, false, type + ' must reject the stale view before request preparation');
				assert.equal(requests, 1, type + ' must reject the stale view before generation');
				assert.equal(JSON.stringify(snapshot().messages), before, type + ' must leave current messages intact');
				assert.equal(snapshot().draftText, 'current unsent draft');
			} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } globalThis.fetch = originalFetch; }
		}
	}));
	for (const action of ['send', 'edit', 'regenerate'] as const) {
		test('change of scope during ' + action + ' preparation preserves the unsent input and original messages', async t => fixture(async directory => {
			const context = mock.reset(directory), view = mock.makeView();
			const fetch = t.mock.method(globalThis, 'fetch', async () => response());
			const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; viewKey: string; draftText: string; attachments: Attachment[] };
			const native = mock.commandHandlers.get('_becoder.beacon.context')!;
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
				await until(() => snapshot()?.configured);
				view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy);
				view.receive({ type: 'send', text: 'original' }); await until(() => snapshot().messages.at(-1)?.status === 'complete' && !snapshot().busy);
				const file = path.join(directory, 'main.cpp'); await fs.writeFile(file, 'int main() {}');
				view.drop({ uris: [mock.Uri.file(file)], source: 'external' }); await until(() => snapshot().attachments.length === 1 && !snapshot().busy);
				const { viewKey, messages, attachments } = snapshot();
				view.receive({ type: 'draft', text: 'unsent', viewKey }); await until(() => snapshot().draftText === 'unsent');
				let changed = false;
				mock.commandHandlers.set('_becoder.beacon.context', (operation, input) => {
					if (!changed && operation === (action === 'send' ? 'view' : 'internalResourceRoots')) { changed = true; mock.beaconContext.epoch++; }
					return native(operation, input);
				});
				view.receive({ type: action, text: 'unsent', id: messages[action === 'edit' ? 0 : 1].id, viewKey });
				await until(() => changed && !snapshot().busy);
				assert.equal(fetch.mock.callCount(), 1);
				assert.deepStrictEqual(snapshot().messages, messages);
				assert.deepStrictEqual(snapshot().attachments, attachments);
				assert.equal(snapshot().draftText, 'unsent');
				assert.equal(view.messages.filter(message => message.type === 'sendAccepted' || message.type === 'editAccepted').length, 1);
				await mock.commands.executeCommand('_becoder.beacon.flush');
				assert.equal(fetch.mock.callCount(), 1);
				view.receive({ type: 'send', text: 'unsent', viewKey });
				await until(() => snapshot().messages.length === 4 && !snapshot().busy);
				assert.equal(fetch.mock.callCount(), 2);
			} finally { mock.commandHandlers.set('_becoder.beacon.context', native); await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
		}));
	}
	test('removing the last attachment just before an empty send cannot acknowledge a phantom question', async t => fixture(async directory => {
		const context = mock.reset(directory), view = mock.makeView();
		const fetch = t.mock.method(globalThis, 'fetch', async () => response());
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; viewKey: string; screen: string; attachments: Attachment[] };
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			await until(() => snapshot()?.configured);
			view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy);
			const file = path.join(directory, 'main.cpp'); await fs.writeFile(file, 'int main() {}');
			view.drop({ uris: [mock.Uri.file(file)], source: 'external' }); await until(() => snapshot().attachments.length === 1 && !snapshot().busy);
			const { viewKey, attachments } = snapshot();
			view.receive({ type: 'removeAttachment', id: attachments[0].id });
			view.receive({ type: 'send', text: '', viewKey });
			await until(() => !snapshot().attachments.length && !snapshot().busy);
			assert.equal(fetch.mock.callCount(), 0);
			assert.equal(view.messages.some(message => message.type === 'sendAccepted'), false);
			assert.equal(snapshot().viewKey, viewKey);
			assert.equal(snapshot().screen, 'home');
			assert.equal(snapshot().messages.length, 0);
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	}));
	test('actual host acknowledges an edit only after admission and never after pending or stale rejection', async () => fixture(async directory => {
		for (const persistent of [false, true]) {
			const context = mock.reset(directory); const view = mock.makeView(); const originalFetch = globalThis.fetch;
			let requests = 0; let finish!: () => void;
			globalThis.fetch = async () => { requests++; return requests === 1 ? response() : new Promise<Response>(resolve => { finish = () => resolve(response()); }); };
			const snapshots = () => view.messages.filter(message => message.type === 'snapshot');
			const snapshot = () => snapshots().at(-1) as unknown as Snapshot & { configured: boolean; viewKey: string; responseBusy: boolean };
			const acknowledgements = () => view.messages.filter(message => message.type === 'editAccepted');
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
				view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
				if (persistent) { view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy); }
				view.receive({ type: 'send', text: 'original question' }); await until(() => snapshot().messages.at(-1)?.status === 'complete' && !snapshot().busy);
				const id = snapshot().messages[0].id, viewKey = snapshot().viewKey;
				const rejectEdit = async (input: object) => { const count = snapshots().length; view.receive({ type: 'edit', id, viewKey, editRevision: 3, text: 'replacement', ...input }); await until(() => snapshots().length > count && !snapshot().busy); assert.equal(acknowledgements().length, 0); assert.equal(requests, 1); assert.equal(snapshot().messages[0].text, 'original question'); };
				mock.beaconContext.collectionPending = true; await rejectEdit({});
				mock.beaconContext.collectionPending = false; await mock.commands.executeCommand('_becoder.beacon.contextChanged');
				assert.equal(acknowledgements().length, 0); assert.equal(requests, 1, 'Releasing collection never replays the edit');
				await rejectEdit({ viewKey: viewKey + ':stale' });
				await rejectEdit({ id: 999 }); await rejectEdit({ text: ' ' }); await rejectEdit({ text: 'x'.repeat(32001) });
				view.receive({ type: 'edit', id, viewKey, editRevision: 7, text: '  admitted edit  ' });
				await until(() => acknowledgements().length === 1 && requests === 2);
				assert.deepEqual(acknowledgements()[0], { type: 'editAccepted', id, viewKey, editRevision: 7 });
				assert.equal(snapshot().responseBusy, true, 'Admission is acknowledged before the pending provider completes');
				assert.equal(snapshot().messages[0].text, 'admitted edit');
				finish(); await until(() => !snapshot().busy);
				view.receive({ type: 'edit', id, text: 'legacy edit' }); await until(() => acknowledgements().length === 2 && requests === 3);
				assert.equal(snapshot().messages[0].text, 'legacy edit', 'Older clients may omit acknowledgement metadata');
				finish(); await until(() => !snapshot().busy);
			} finally { finish?.(); globalThis.fetch = originalFetch; await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
		}
	}));
	for (const newerText of ['unsent question', 'edited while preparing', '']) {
		test('failed draft view persistence retains attachments and ' + newerText + ' for explicit resend', async () => fixture(async directory => {
			const context = mock.reset(directory); const view = mock.makeView(); const originalFetch = globalThis.fetch;
			let requests = 0; globalThis.fetch = async () => { requests++; return response(); };
			const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; viewKey: string; draftText: string; attachments: Attachment[] };
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
				view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
				view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy);
				const file = path.join(directory, 'main.cpp'); await fs.writeFile(file, 'int main() {}');
				view.drop({ uris: [mock.Uri.file(file)], source: 'external' }); await until(() => snapshot().attachments.length === 1 && !snapshot().busy);
				const attachment = structuredClone(snapshot().attachments[0]);
				view.receive({ type: 'draft', text: 'unsent question', viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === 'unsent question');
				const native = mock.commandHandlers.get('_becoder.beacon.context')!;
				let failed = false;
				mock.commandHandlers.set('_becoder.beacon.context', async (...args: unknown[]) => {
					if (args[0] === 'view' && !failed) {
						failed = true;
						if (newerText !== 'unsent question') { view.receive({ type: 'draft', text: newerText, viewKey: snapshot().viewKey }); }
						throw new Error('view persistence failed');
					}
					return native(...args);
				});
				view.receive({ type: 'send', text: 'unsent question', editRevision: 1, viewKey: snapshot().viewKey });
				await until(() => failed && !snapshot().busy);
				assert.equal(requests, 0);
				assert.equal(snapshot().messages.length, 0);
				assert.equal(snapshot().draftText, newerText);
				assert.deepStrictEqual(snapshot().attachments, [attachment]);
				assert.equal(view.messages.some(message => message.type === 'sendAccepted'), false);
				await mock.commands.executeCommand('_becoder.beacon.flush');
				assert.deepStrictEqual([...mock.beaconConversations.values()][0].data.draft, { text: newerText, attachments: [{ ...attachment, contents: 'int main() {}' }] });
				assert.equal(requests, 0, 'Recovering persistence never replays the rejected question');
				view.receive({ type: 'send', text: newerText, viewKey: snapshot().viewKey });
				await until(() => snapshot().messages.at(-1)?.status === 'complete' && !snapshot().busy);
				assert.equal(requests, 1); assert.equal(snapshot().messages[0].text, newerText);
				assert.deepStrictEqual(snapshot().messages[0].attachments, [attachment]);
			} finally { globalThis.fetch = originalFetch; await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
		}));
	}
	test('autosave during admission cannot erase a question or attachment before acceptance', async t => fixture(async directory => {
		const context = mock.reset(directory), view = mock.makeView();
		const native = mock.commandHandlers.get('_becoder.beacon.context')!;
		const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
		const fetch = t.mock.method(globalThis, 'fetch', async () => response());
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; viewKey: string; draftText: string; attachments: Attachment[] };
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view); await until(() => snapshot()?.configured);
			view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy);
			const file = path.join(directory, 'main.cpp'); await fs.writeFile(file, 'int main() {}');
			view.drop({ uris: [mock.Uri.file(file)], source: 'external' }); await until(() => snapshot().attachments.length === 1 && !snapshot().busy);
			const { viewKey } = snapshot();
			view.receive({ type: 'draft', text: 'question', viewKey }); await until(() => snapshot().draftText === 'question');
			await mock.commands.executeCommand('_becoder.beacon.flush');
			const persisted = () => [...mock.beaconConversations.values()][0].data.draft;
			const before = structuredClone(persisted());
			let waiting = false;
			mock.commandHandlers.set('_becoder.beacon.context', async (action, input) => {
				if (!waiting && action === 'view') { waiting = true; entered.resolve(); await release.promise; }
				return native(action, input);
			});
			view.receive({ type: 'send', text: 'question', viewKey }); await entered.promise;
			view.receive({ type: 'saveHistory' });
			// This edit runs behind the save, so observing it proves the save has settled.
			view.receive({ type: 'draft', text: 'newer input', viewKey });
			await until(() => snapshot().draftText === 'newer input');
			assert.deepStrictEqual(persisted(), before);
			assert.equal(snapshot().attachments.length, 1);
			assert.equal(fetch.mock.callCount(), 0);
			release.resolve(); await until(() => !snapshot().busy);
			assert.equal(fetch.mock.callCount(), 1);
			assert.equal(snapshot().draftText, 'newer input');
			assert.equal(snapshot().attachments.length, 0);
			assert.equal(snapshot().messages[0].attachments?.length, 1);
		} finally { release.resolve(); mock.commandHandlers.set('_becoder.beacon.context', native); await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	}));
	test('accepted question is acknowledged before slow or failed conversation view persistence', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView(); const originalFetch = globalThis.fetch;
		let requests = 0; globalThis.fetch = async () => { requests++; return response(); };
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; viewKey: string; draftText: string };
		let release!: () => void;
		const barrier = new Promise<void>(resolve => { release = resolve; });
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
			view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy);
			view.receive({ type: 'draft', text: 'accepted question', viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === 'accepted question');
			const sentViewKey = snapshot().viewKey;
			const native = mock.commandHandlers.get('_becoder.beacon.context')!;
			let entered = false;
			mock.commandHandlers.set('_becoder.beacon.context', async (operation, input) => {
				if (operation === 'view' && (input as { view?: { screen: string } }).view?.screen === 'conversation' && !entered) {
					entered = true; await barrier; throw new Error('view persistence failed');
				}
				return native(operation, input);
			});
			view.receive({ type: 'send', text: 'accepted question', editRevision: 7, viewKey: sentViewKey });
			await until(() => entered);
			const acknowledgments = () => view.messages.filter(message => message.type === 'sendAccepted');
			assert.equal(acknowledgments().length, 1, 'Admission acknowledgment must not wait for view persistence');
			assert.equal(acknowledgments()[0].viewKey, sentViewKey); assert.equal(acknowledgments()[0].editRevision, 7);
			view.receive({ type: 'draft', text: 'next question', viewKey: sentViewKey });
			release(); await until(() => snapshot().messages.at(-1)?.status === 'complete' && !snapshot().busy && snapshot().draftText === 'next question');
			assert.equal(requests, 1); assert.equal(snapshot().messages.length, 2);
			assert.equal(acknowledgments().length, 1, 'Persistence failure cannot retract or duplicate admission');
			view.receive({ type: 'send', text: 'next question', viewKey: snapshot().viewKey });
			await until(() => snapshot().messages.length === 4 && snapshot().messages.at(-1)?.status === 'complete' && !snapshot().busy);
			assert.equal(requests, 2);
		} finally { release(); globalThis.fetch = originalFetch; await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	}));
	test('post-admission release failure is reported without losing the accepted fork or blocking the next send', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView(); const originalFetch = globalThis.fetch;
		let requests = 0; globalThis.fetch = async () => { requests++; return response(); };
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; viewKey: string; requestNotice?: { text: string } };
		const native = mock.commandHandlers.get('_becoder.beacon.context')!;
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
			view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy);
			view.receive({ type: 'send', text: 'source question' }); await until(() => snapshot().messages.at(-1)?.status === 'complete' && !snapshot().busy);
			view.receive({ type: 'setPermission', permission: 'none' }); await until(() => snapshot().busy); await until(() => !snapshot().busy);
			let failed = false;
			mock.commandHandlers.set('_becoder.beacon.context', (...args: unknown[]) => {
				if (args[0] === 'release' && requests === 2 && !failed) { failed = true; throw new Error('beacon-workspace-unavailable'); }
				return native(...args);
			});
			view.receive({ type: 'send', text: 'accepted fork', viewKey: snapshot().viewKey });
			await until(() => failed && !snapshot().busy && !!snapshot().requestNotice);
			assert.ok(snapshot().requestNotice!.text.includes('workspace is unavailable'));
			assert.equal(snapshot().messages.length, 4); assert.equal(snapshot().messages[2].text, 'accepted fork');
			assert.equal(snapshot().messages[3].status, 'complete');
			view.receive({ type: 'send', text: 'explicit followup', viewKey: snapshot().viewKey });
			await until(() => snapshot().messages.length === 6 && snapshot().messages.at(-1)?.status === 'complete' && !snapshot().busy);
			assert.equal(requests, 3);
			view.receive({ type: 'setPermission', permission: 'workspace' }); await until(() => snapshot().busy); await until(() => !snapshot().busy);
			view.receive({ type: 'send', text: 'save this branch', viewKey: snapshot().viewKey });
			await until(() => !snapshot().busy);
			assert.equal(requests, 4);
			assert.equal(snapshot().messages.length, 8);
			assert.equal(snapshot().messages[6].transition, 'persistent');
		} finally { mock.commandHandlers.set('_becoder.beacon.context', native); globalThis.fetch = originalFetch; await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	}));
	for (const blocker of ['runtimeBusy', 'collectionPending'] as const) {
	for (const newerText of ['unsent question', 'edited while preparing']) {
	test(blocker + ' starting during final draft persistence preserves ' + newerText, async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView(); const originalFetch = globalThis.fetch;
		let requests = 0; globalThis.fetch = async () => { requests++; return response(); };
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; viewKey: string; draftText: string; attachments: Attachment[] };
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
			view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy);
			const file = path.join(directory, 'main.cpp'); await fs.writeFile(file, 'int main() {}');
			view.drop({ uris: [mock.Uri.file(file)], source: 'external' }); await until(() => snapshot().attachments.length === 1 && !snapshot().busy);
			view.receive({ type: 'draft', text: 'unsent question', viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === 'unsent question');
			const native = mock.commandHandlers.get('_becoder.beacon.context')!;
			let started = false;
			mock.commandHandlers.set('_becoder.beacon.context', (...args: unknown[]) => {
				if (args[0] === 'view' && !started && snapshot().draftText === newerText) { started = true; mock.beaconContext[blocker] = true; }
				return native(...args);
			});
			view.receive({ type: 'send', text: 'unsent question' });
			if (newerText !== 'unsent question') { view.receive({ type: 'draft', text: newerText, viewKey: snapshot().viewKey }); }
			await until(() => started && !snapshot().busy);
			assert.equal(requests, 0, 'A runtime starting at the final persistence boundary still blocks generation');
			assert.equal(snapshot().messages.length, 0);
			assert.equal(snapshot().draftText, newerText);
			assert.equal(snapshot().attachments.length, 1);
		} finally { globalThis.fetch = originalFetch; await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	}));
	}
	}
	for (const failure of ['preparation', 'cleanup', 'cleanup transport', 'creation', 'lost lease'] as const) {
		test('Blackout content stays in memory when switching to persistent storage fails during ' + failure, async t => fixture(async directory => {
			const context = mock.reset(directory), view = mock.makeView();
			const fetch = t.mock.method(globalThis, 'fetch', async () => response());
			const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; viewKey: string; draftText: string; activeId: string; modeTransitionPending: boolean };
			const navigate = async (message: unknown) => { view.receive(message); await until(() => snapshot().busy); await until(() => !snapshot().busy); };
			const native = mock.commandHandlers.get('_becoder.beacon.context')!;
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view); await until(() => snapshot()?.configured);
				await navigate({ type: 'selectWorkspace', root: directory });
				await navigate({ type: 'setPermission', permission: 'none' });
				await navigate({ type: 'send', text: 'temporary source' });
				const { activeId, messages, viewKey } = snapshot();
				view.receive({ type: 'draft', text: 'unsent question', viewKey }); await until(() => snapshot().draftText === 'unsent question');
				await navigate({ type: 'setPermission', permission: 'workspace' });
				let rejected = false, deletes = 0;
				const writes: unknown[] = [];
				mock.commandHandlers.set('_becoder.beacon.context', (operation, input) => {
					if (operation === 'save' || operation === 'view') { writes.push(input); }
					if (operation === 'open' && failure === 'creation') { rejected = true; throw new Error('beacon-conversation-exists'); }
					if (operation === 'internalResourceRoots' && mock.beaconContext.activeId) {
						rejected = true;
						if (failure === 'lost lease') { mock.beaconContext.activeId = 'other'; }
						throw new Error('beacon-workspace-unavailable');
					}
					if (operation === 'delete' || operation === 'discardEmptyDraft') {
						deletes++;
						assert.equal(operation, 'discardEmptyDraft');
						if (failure === 'cleanup transport') { throw new Error('IPC unavailable'); }
						if (failure === 'cleanup') {
							delete mock.beaconContext.activeId;
							throw new Error('beacon-write-busy');
						}
					}
					return native(operation, input);
				});
				await navigate({ type: 'send', text: 'unsent question', viewKey });
				assert.ok(rejected);
				assert.deepStrictEqual(writes, [], 'An unaccepted fork must publish neither the temporary body nor a resume pointer');
				assert.equal(deletes, failure === 'creation' || failure === 'lost lease' ? 0 : 1);
				assert.equal(fetch.mock.callCount(), 1);
				assert.equal(snapshot().activeId, activeId);
				assert.deepStrictEqual(snapshot().messages, messages);
				assert.equal(snapshot().draftText, 'unsent question');
				assert.equal(snapshot().modeTransitionPending, true);
				assert.equal(view.messages.filter(message => message.type === 'sendAccepted').length, 1);
				if (failure === 'lost lease') { assert.equal(mock.beaconContext.activeId, 'other'); return; }
				if (failure !== 'cleanup transport') { assert.equal(mock.beaconContext.activeId, undefined); }
				for (const stored of mock.beaconConversations.values()) {
					assert.equal(stored.data.draftOnly, true); assert.deepStrictEqual(stored.data.messages, []); assert.equal(stored.data.draft, undefined);
				}
				mock.commandHandlers.set('_becoder.beacon.context', native);
				await navigate({ type: 'send', text: 'unsent question', viewKey });
				assert.equal(fetch.mock.callCount(), 2);
				assert.equal(snapshot().messages.length, 4);
				assert.equal(snapshot().messages[2].transition, 'persistent');
			} finally { mock.commandHandlers.set('_becoder.beacon.context', native); await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
		}));
	}
	for (const target of ['none', 'workspace'] as const) {
		test('a rejected mode fork keeps the source page, input and attachment for ' + target, async () => fixture(async directory => {
			const context = mock.reset(directory); const view = mock.makeView(); const originalFetch = globalThis.fetch;
			let requests = 0; globalThis.fetch = async () => { requests++; return response(); };
			const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { draftText: string; viewKey: string; screen: string; activeId: string; configured: boolean; attachments: Attachment[] };
			const navigate = async (message: unknown) => { view.receive(message); await until(() => snapshot().busy); await until(() => !snapshot().busy); };
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
				view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
				await navigate({ type: 'selectWorkspace', root: directory });
				if (target === 'workspace') { await navigate({ type: 'setPermission', permission: 'none' }); }
				view.receive({ type: 'send', text: 'source' }); await until(() => snapshot().messages.length === 2 && !snapshot().busy);
				const sourceId = snapshot().activeId;
				const file = path.join(directory, 'main.cpp'); await fs.writeFile(file, 'captured version');
				view.drop({ uris: [mock.Uri.file(file)], source: 'external' }); await until(() => snapshot().attachments.length === 1 && !snapshot().busy);
				view.receive({ type: 'draft', text: 'pending', viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === 'pending');
				await navigate({ type: 'setPermission', permission: target });
				const native = mock.commandHandlers.get('_becoder.beacon.context')!;
				let held!: () => void; let entered!: () => void;
				const barrier = new Promise<void>(resolve => { held = resolve; }); const started = new Promise<void>(resolve => { entered = resolve; });
				let checks = 0;
				mock.commandHandlers.set('_becoder.beacon.context', async (operation, input) => {
					if (operation === 'context' && ++checks === 4) { entered(); await barrier; mock.beaconContext.runtimeBusy = true; }
					return native(operation, input);
				});
				view.receive({ type: 'send', text: 'pending' }); await started;
				view.receive({ type: 'draft', text: 'newer pending', viewKey: snapshot().viewKey }); held();
				await until(() => !snapshot().busy);
				assert.equal(snapshot().activeId, sourceId); assert.equal(snapshot().screen, 'conversation');
				assert.equal(snapshot().draftText, 'newer pending'); assert.equal(snapshot().attachments.length, 1);
				assert.equal(snapshot().messages.length, 2); assert.equal(requests, 1);
				assert.equal(mock.beaconConversations.size, target === 'none' ? 1 : 0, 'Rejected staging leaves no durable inherited chat');
			} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } globalThis.fetch = originalFetch; }
		}));
	}
	for (const clearFails of [false, true]) {
		test('accepted fork keeps captured attachments and newer input; source cleanup fails=' + clearFails, async () => fixture(async directory => {
			const context = mock.reset(directory); const view = mock.makeView(); const originalFetch = globalThis.fetch;
			const bodies: unknown[] = []; globalThis.fetch = async (_url, input) => { bodies.push(JSON.parse(String(input?.body))); return response(); };
			const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { draftText: string; viewKey: string; activeId: string; configured: boolean; attachments: Attachment[]; requestNotice?: { text: string } };
			const native = mock.commandHandlers.get('_becoder.beacon.context')!;
			let finish!: () => void;
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
				view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
				view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy);
				view.receive({ type: 'send', text: 'source' }); await until(() => snapshot().messages.length === 2 && !snapshot().busy);
				const sourceId = snapshot().activeId;
				const file = path.join(directory, 'snapshot.txt'); await fs.writeFile(file, 'captured attachment bytes');
				view.drop({ uris: [mock.Uri.file(file)], source: 'external' }); await until(() => snapshot().attachments.length === 1 && !snapshot().busy);
				await fs.writeFile(file, 'changed original file');
				view.receive({ type: 'draft', text: 'fork question', viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === 'fork question');
				view.receive({ type: 'setPermission', permission: 'none' }); await until(() => snapshot().busy); await until(() => !snapshot().busy);
				let enter!: () => void; const entered = new Promise<void>(resolve => { enter = resolve; }); const barrier = new Promise<void>(resolve => { finish = resolve; });
				mock.commandHandlers.set('_becoder.beacon.context', async (operation, input) => {
					if (operation === 'consumeDraft') { enter(); await barrier; if (clearFails) { throw new Error('beacon-write-busy'); } }
					return native(operation, input);
				});
				view.receive({ type: 'send', text: 'fork question' }); await entered;
				view.receive({ type: 'draft', text: 'fork question', viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === 'fork question'); finish();
				await until(() => !snapshot().busy);
				assert.notEqual(snapshot().activeId, sourceId); assert.equal(snapshot().messages.length, 4); assert.equal(snapshot().draftText, 'fork question');
				assert.ok(JSON.stringify(bodies.at(-1)).includes('captured attachment bytes')); assert.ok(!JSON.stringify(bodies.at(-1)).includes('changed original file'));
				assert.equal(mock.beaconConversations.get(`${directory}:${sourceId}`)!.data.draft?.text, clearFails ? 'fork question' : '');
				if (clearFails) { assert.ok(snapshot().requestNotice?.text.includes('original draft could not be cleared')); }
			} finally { finish?.(); mock.commandHandlers.set('_becoder.beacon.context', native); await deactivate(); for (const item of context.subscriptions) { item.dispose(); } globalThis.fetch = originalFetch; }
		}));
	}
	for (const blocker of ['runtimeBusy', 'collectionPending'] as const) {
	test('actual host rejects stale ' + blocker + ' sends and response actions without replaying them after release', async () => fixture(async directory => {
		for (const persistent of [false, true]) {
			const context = mock.reset(directory); const view = mock.makeView(); const originalFetch = globalThis.fetch;
			let requests = 0;
			globalThis.fetch = async () => { requests++; return response(); };
			const snapshots = () => view.messages.filter(message => message.type === 'snapshot');
			const snapshot = () => snapshots().at(-1) as unknown as Snapshot & { configured: boolean; viewKey: string; draftText: string; responseBusy: boolean; context: { runtimeBusy: boolean } };
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
				view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
				if (persistent) { view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy); }
				view.receive({ type: 'send', text: 'first question' }); await until(() => snapshot().messages.at(-1)?.status === 'complete' && !snapshot().busy);
				const before = structuredClone(snapshot().messages);
				view.receive({ type: 'draft', text: 'keep this draft', viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === 'keep this draft');
				// No contextChanged notification: the displayed snapshot is deliberately stale.
				mock.beaconContext[blocker] = true;
				for (const action of [{ type: 'send', text: 'keep this draft' }, { type: 'regenerate', id: before[1].id }, { type: 'continue', id: before[1].id }, { type: 'edit', id: before[0].id, text: 'replacement' }]) {
					const count = snapshots().length; view.receive(action);
					await until(() => snapshots().length > count && !snapshot().busy);
					assert.equal(snapshot().responseBusy, false);
					assert.deepStrictEqual(snapshot().messages, before);
					assert.equal(snapshot().draftText, 'keep this draft');
					assert.equal(requests, 1, 'No blocked action reaches the provider');
				}
				mock.beaconContext[blocker] = false;
				await mock.commands.executeCommand('_becoder.beacon.contextChanged');
				assert.equal(requests, 1, 'Releasing activity never replays a rejected action');
				view.receive({ type: 'send', text: 'keep this draft' }); await until(() => snapshot().messages.length === 4 && snapshot().messages.at(-1)?.status === 'complete' && !snapshot().busy);
				assert.equal(requests, 2);
			} finally { globalThis.fetch = originalFetch; await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
		}
	}));
	}
	test('workspace text draft survives navigation and restart without becoming history', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView();
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { draftText: string; viewKey: string; screen: string; activeId: string; history: unknown[]; homeHasDraft: boolean; configured: boolean };
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
			view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy);
			view.receive({ type: 'draft', text: 'remember me', viewKey: snapshot().viewKey });
			await until(() => snapshot().draftText === 'remember me' && !snapshot().busy, 'draft saved');
			assert.equal(mock.beaconContext.busy, false, 'Draft debounce does not disable navigation or send');
			await mock.commands.executeCommand('_becoder.beacon.flush');
			assert.equal([...mock.beaconConversations.values()][0].data.draft?.text, 'remember me', 'Pre-shutdown barrier persists the debounced input');
			view.receive({ type: 'draft', text: 'still editable after cancelled shutdown', viewKey: snapshot().viewKey });
			await until(() => snapshot().draftText === 'still editable after cancelled shutdown');
			view.receive({ type: 'draft', text: 'remember me', viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === 'remember me');
			assert.equal(snapshot().history.length, 0);
			const lastView = mock.commandCalls.filter(call => call.id === '_becoder.beacon.context' && call.args[0] === 'view').at(-1)?.args[1] as { view: { screen: string; id?: string; homeId?: string } };
			assert.deepStrictEqual(lastView.view, { screen: 'home', id: undefined, homeId: snapshot().activeId });
			assert.equal(mock.beaconConversations.size, 1);
			assert.equal([...mock.beaconConversations.values()][0].data.draftOnly, true);
			await deactivate();
			await activate(context as unknown as vscode.ExtensionContext);
			const reopened = mock.makeView(); await openChat(reopened); reopened.receive({ type: 'ready' });
			const restored = () => reopened.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as ReturnType<typeof snapshot>;
			await until(() => restored()?.draftText === 'remember me', 'draft restored');
			assert.equal(restored().screen, 'home');
			reopened.receive({ type: 'newChat' }); await until(() => !restored().busy && restored().draftText === '', 'explicit clear');
			assert.equal(mock.beaconConversations.size, 0);
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	}));
	test('home and detail drafts stay separate across navigation, modes and workspace changes', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView(); const originalFetch = globalThis.fetch;
		globalThis.fetch = async () => response();
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { draftText: string; viewKey: string; screen: string; activeId: string; homeHasDraft: boolean; configured: boolean; permission: string; context: { root?: string } };
		const navigate = async (message: unknown) => { view.receive(message); await until(() => snapshot().busy); await until(() => !snapshot().busy); };
		const write = async (text: string) => { view.receive({ type: 'draft', text, viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === text); };
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
			await navigate({ type: 'selectWorkspace', root: directory });
			view.receive({ type: 'send', text: 'a real chat' }); await until(() => snapshot().messages.at(-1)?.status === 'complete' && !snapshot().busy);
			const conversationId = snapshot().activeId;
			await write('detail draft'); await navigate({ type: 'back' });
			assert.equal(snapshot().draftText, '');
			await write('home draft'); const homeId = snapshot().activeId;
			await navigate({ type: 'openHistory', conversationId });
			assert.equal(snapshot().draftText, 'detail draft'); assert.equal(snapshot().homeHasDraft, true);
			await navigate({ type: 'newChat' });
			assert.equal(snapshot().activeId, homeId); assert.equal(snapshot().draftText, 'home draft');
			await navigate({ type: 'setPermission', permission: 'none' });
			assert.equal(snapshot().draftText, 'home draft'); await write('private temporary');
			await navigate({ type: 'setPermission', permission: 'workspace' });
			assert.equal(snapshot().draftText, 'private temporary');
			const second = path.join(directory, 'second'); await fs.mkdir(second);
			await navigate({ type: 'selectWorkspace', root: second }); assert.equal(snapshot().draftText, '');
			await write('second root'); await navigate({ type: 'selectWorkspace', root: directory });
			assert.equal(snapshot().draftText, 'private temporary');
			const staleKey = snapshot().viewKey; await navigate({ type: 'newChat' });
			view.receive({ type: 'draft', text: 'late old input', viewKey: staleKey });
			await navigate({ type: 'openHistory', conversationId });
			assert.equal(snapshot().draftText, 'detail draft'); assert.equal(snapshot().homeHasDraft, false);
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } globalThis.fetch = originalFetch; }
	}));
	test('an unavailable root isolates the temporary composer and recovers unsaved input when the same revision returns', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView();
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { draftText: string; viewKey: string; temporary: boolean; configured: boolean };
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
			view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy);
			view.receive({ type: 'draft', text: 'pending before root loss', viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === 'pending before root loss');
			mock.beaconContext.usable = false; mock.beaconContext.mode = 'blackout'; mock.beaconContext.workspaceState = 'unavailable'; delete mock.beaconContext.activeId;
			await mock.commands.executeCommand('_becoder.beacon.contextChanged');
			assert.equal(snapshot().temporary, true); assert.equal(snapshot().draftText, '');
			mock.beaconContext.usable = true; mock.beaconContext.mode = 'spot'; mock.beaconContext.workspaceState = 'ready';
			await mock.commands.executeCommand('_becoder.beacon.contextChanged');
			assert.equal(snapshot().temporary, false); assert.equal(snapshot().draftText, 'pending before root loss');
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	}));
	for (const change of ['workspace', 'conversation', 'none'] as const) {
		test(`late rename input respects the original view after ${change} changes`, async t => fixture(async directory => {
			const context = mock.reset(directory); const view = mock.makeView();
			const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; activeId: string; screen: string; context: { root: string } };
			const other = path.join(directory, 'other');
			let entered!: () => void; let release!: () => void;
			const started = new Promise<void>(resolve => { entered = resolve; });
			const held = new Promise<void>(resolve => { release = resolve; });
			t.mock.method(globalThis, 'fetch', async () => response());
			t.mock.method(mock.window, 'showInputBox', async () => { entered(); await held; return 'Title from the original workspace'; });
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
				view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
				view.receive({ type: 'selectWorkspace', root: directory }); await until(() => snapshot().context.root === directory && !snapshot().busy);
				view.receive({ type: 'send', text: 'Original question' }); await until(() => snapshot().messages.length === 2 && !snapshot().busy);
				const id = snapshot().activeId;
				view.receive({ type: 'back' }); await until(() => snapshot().screen === 'home' && !snapshot().busy);
				await mock.commands.executeCommand('_becoder.beacon.flush');
				const original = structuredClone(mock.beaconConversations.get(`${directory}:${id}`)!);
				mock.beaconConversations.set(`${other}:${id}`, { ...structuredClone(original), data: { ...structuredClone(original.data), title: 'Copied chat' } });
				view.receive({ type: 'renameHistory', conversationId: id }); await started;
				if (change === 'workspace') {
					view.receive({ type: 'selectWorkspace', root: other }); await until(() => snapshot().context.root === other && !snapshot().busy);
				} else if (change === 'conversation') {
					view.receive({ type: 'openHistory', conversationId: id }); await until(() => snapshot().screen === 'conversation' && !snapshot().busy);
				}
				release(); await new Promise<void>(resolve => setImmediate(resolve));
				view.receive({ type: 'ready' }); await until(() => !snapshot().busy);
				assert.equal(mock.commandCalls.some(call => call.id === '_becoder.beacon.context' && call.args[0] === 'rename'), change === 'none');
				if (change === 'none') { assert.equal(mock.beaconConversations.get(`${directory}:${id}`)?.data.title, 'Title from the original workspace'); }
				else { assert.deepStrictEqual(mock.beaconConversations.get(`${directory}:${id}`), original); }
				assert.equal(mock.beaconConversations.get(`${other}:${id}`)?.data.title, 'Copied chat');
			} finally { release(); await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
		}));
	}
	test('late PDF selections are discarded after workspace switches or page closure', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView();
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as { busy: boolean; attachments: Attachment[] };
		let start!: () => void; let finish!: () => void; const started = new Promise<void>(resolve => { start = resolve; }); const held = new Promise<void>(resolve => { finish = resolve; });
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			mock.extensions.getExtension = () => ({ activate: async () => ({ captureSelection: async () => { start(); await held; return { uri: mock.Uri.file(path.join(directory, 'missing.pdf')).toString(), contents: 'old selection', isCurrent: () => true }; } }) });
			const request = mock.commands.executeCommand('becoder.beacon.askPdfSelection'); await started;
			view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy); finish(); await request;
			assert.equal(snapshot().attachments.length, 0); assert.equal(mock.beaconConversations.size, 0);
			mock.extensions.getExtension = () => ({ activate: async () => ({ captureSelection: async () => ({ uri: mock.Uri.file(path.join(directory, 'missing.pdf')).toString(), contents: 'closed', isCurrent: () => false }) }) });
			await mock.commands.executeCommand('becoder.beacon.askPdfSelection'); assert.equal(snapshot().attachments.length, 0);
		} finally { finish(); await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	}));
	for (const selected of [true, false]) {
		test(`PDF selection joins the ${selected ? 'workspace' : 'blackout'} draft without sending or opening the file`, async () => fixture(async directory => {
			const context = mock.reset(directory); const view = mock.makeView();
			const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as { activeId: string; canSend: boolean; busy: boolean; attachments: Attachment[]; messages: unknown[] };
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
				if (selected) { view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy); }
				mock.extensions.getExtension = () => ({ activate: async () => ({ captureSelection: async () => ({ uri: mock.Uri.file(path.join(directory, 'missing.pdf')).toString(), contents: ' selected problem\ntext ', isCurrent: () => true }) }) });
				await mock.commands.executeCommand('becoder.beacon.askPdfSelection');
				assert.equal(snapshot().attachments.length, 1); assert.equal(snapshot().messages.length, 0); assert.equal(snapshot().canSend, true);
				assert.equal(snapshot().attachments[0].contents, '', 'UI summaries do not carry attachment bodies');
				assert.equal(mock.beaconConversations.size, selected ? 1 : 0, 'Only workspace drafts create hidden entities');
				view.receive({ type: 'openAttachment', id: snapshot().attachments[0].id }); await until(() => mock.textPreviews.length === 1);
				assert.equal(mock.textPreviews[0].content, ' selected problem\ntext '); assert.equal(mock.commandCalls.some(call => call.id === 'vscode.open'), false);
			} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
		}));
	}
	for (const selected of [true, false]) {
		test(`selection starts a usable draft ${selected ? 'in the selected workspace' : 'in temporary blackout'} without sending`, async () => fixture(async directory => {
			const context = mock.reset(directory); const view = mock.makeView();
			const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as { activeId: string; canSend: boolean; busy: boolean; attachments: Attachment[]; messages: unknown[] };
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
				if (selected) { view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy); assert.equal(mock.beaconConversations.size, 0); }
				let selection = 'dirty selected code';
				const document = { uri: mock.Uri.file(path.join(directory, 'missing.cpp')), isClosed: false, getText: () => selection };
				mock.window.activeTextEditor = { selection: { isEmpty: false }, document };
				await mock.commands.executeCommand('becoder.beacon.askSelection');
				assert.equal(snapshot().canSend, true);
				assert.equal(snapshot().attachments.length, 1); assert.equal(snapshot().messages.length, 0);
				assert.equal(mock.beaconConversations.size, selected ? 1 : 0, 'Only workspace drafts create hidden entities');
				const active = snapshot().activeId;
				selection = 'second snippet';
				await mock.commands.executeCommand('becoder.beacon.askSelection');
				assert.equal(snapshot().activeId, active); assert.equal(snapshot().attachments.length, 2);
				const ids = snapshot().attachments.map(item => item.id);
				const file = path.join(directory, 'notes.txt');
				for (const contents of ['first', 'updated']) {
					await fs.writeFile(file, contents);
					view.drop({ uris: [mock.Uri.file(file)], source: 'external' });
					await until(() => !snapshot().busy);
					assert.deepStrictEqual(snapshot().attachments.map(item => item.name), ['Editor selection', 'Editor selection', 'notes.txt']);
					assert.deepStrictEqual(snapshot().attachments.slice(0, 2).map(item => item.id), ids);
				}
				if (selected) {
					await mock.commands.executeCommand('_becoder.beacon.flush');
					const stored = mock.beaconConversations.get(`${directory}:${active}`)!.data;
					const restored = readHistory({ version: 1, activeId: active, conversations: [stored] });
					assert.deepStrictEqual(restored.conversations[0].draft?.attachments.map(item => item.contents), ['dirty selected code', 'second snippet', 'updated']);
				}
				view.receive({ type: 'openAttachment', id: snapshot().attachments[0].id }); await until(() => mock.textPreviews.length === 1);
				assert.deepStrictEqual(mock.textPreviews[0], { content: 'dirty selected code', language: 'plaintext' });
				assert.equal(mock.commandCalls.some(call => call.id === 'vscode.open'), false, 'Selection preview must not open its backing file');
			} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
		}));
	}
	test('an editor selection that closes while a draft write is pending neither attaches nor takes focus', async () => fixture(async directory => {
		const context = mock.reset(directory), view = mock.makeView();
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { viewKey: string; draftText: string; attachments: Attachment[] };
		const started = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy);
			view.receive({ type: 'draft', text: 'first', viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === 'first');
			const native = mock.commandHandlers.get('_becoder.beacon.context')!;
			mock.commandHandlers.set('_becoder.beacon.context', async (operation, input) => {
				if (operation === 'view') { started.resolve(); await held.promise; }
				return native(operation, input);
			});
			view.receive({ type: 'draft', text: 'updated', viewKey: snapshot().viewKey }); await started.promise;
			const document = { uri: mock.Uri.file(path.join(directory, 'main.cpp')), isClosed: false, getText: () => 'stale code' };
			mock.window.activeTextEditor = { selection: { isEmpty: false }, document };
			const pending = mock.commands.executeCommand('becoder.beacon.askSelection');
			// Let the page check finish so only the earlier draft write blocks insertion.
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.ok(mock.commandCalls.some(call => call.args[0] === 'checkPageAccess'));
			document.isClosed = true; held.resolve(); await pending;
			view.receive({ type: 'ready' });
			assert.equal(snapshot().draftText, 'updated');
			assert.deepStrictEqual(snapshot().attachments, []);
			assert.equal(mock.commandCalls.some(call => call.id === 'becoder.beacon.chat.focus'), false);
		} finally { held.resolve(); await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	}));
	test('an oversized editor URI cannot invalidate a temporary Blackout draft', async () => fixture(async directory => {
		const context = mock.reset(directory), view = mock.makeView();
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { viewKey: string; draftText: string; attachments: Attachment[] };
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'draft', text: 'keep this question', viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === 'keep this question');
			const uri = { scheme: 'untitled', fsPath: '', toString: () => 'untitled:' + 'x'.repeat(4096) };
			mock.window.activeTextEditor = { selection: { isEmpty: false }, document: { uri, isClosed: false, getText: () => 'selected code' } };
			await mock.commands.executeCommand('becoder.beacon.askSelection');
			view.receive({ type: 'ready' });
			assert.deepStrictEqual(snapshot().attachments, []);
			assert.equal(snapshot().draftText, 'keep this question');
			assert.equal(mock.beaconConversations.size, 0);
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	}));
	for (const [source, change] of [['clipboard', 'first input'], ['clipboard', 'new home'], ['PDF', 'first input'], ['PDF', 'new home']] as const) {
		test(`${source} captures follow the originating view across ${change}`, async () => fixture(async directory => {
			const context = mock.reset(directory); const view = mock.makeView();
			const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { activeId: string; viewKey: string; draftText: string; attachments: Attachment[] };
			const capture = Promise.withResolvers<void>(), started = Promise.withResolvers<void>();
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
				view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy);
				const { activeId, viewKey } = snapshot();
				assert.equal(activeId, '');
				mock.extensions.getExtension = () => ({ activate: async () => ({ captureSelection: async () => {
					started.resolve(); await capture.promise;
					return { uri: mock.Uri.file(path.join(directory, 'problem.pdf')).toString(), contents: 'PDF snippet', isCurrent: () => true };
				} }) });
				const pending = source === 'PDF' ? mock.commands.executeCommand('becoder.beacon.askPdfSelection') : undefined;
				if (pending) { await started.promise; }
				if (change === 'first input') {
					view.receive({ type: 'draft', text: 'question', viewKey }); await until(() => !!snapshot().activeId && snapshot().draftText === 'question');
					assert.equal(snapshot().viewKey, viewKey);
				} else {
					view.receive({ type: 'newChat' }); await until(() => snapshot().viewKey !== viewKey && !snapshot().busy);
					assert.equal(snapshot().activeId, activeId);
				}
				if (pending) { capture.resolve(); await pending; }
				else { view.receive({ type: 'pasteImages', activeId, viewKey, images: [{ name: 'copied.png', mediaType: 'image/png', contents: png }] }); }
				await mock.commands.executeCommand('_becoder.beacon.flush'); view.receive({ type: 'ready' });
				assert.deepStrictEqual(snapshot().attachments.map(item => item.name), change === 'first input' ? [source === 'PDF' ? 'PDF selection' : 'copied.png'] : []);
				assert.equal(mock.beaconConversations.size, change === 'first input' ? 1 : 0);
				assert.equal(snapshot().draftText, change === 'first input' ? 'question' : '');
			} finally { capture.resolve(); await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
		}));
	}
	for (const change of ['follow-up', 'draft', 'empty draft', 'workspace'] as const) {
		test(`background history refresh preserves a newer ${change}`, async t => fixture(async directory => {
			const context = mock.reset(directory); const view = mock.makeView();
			const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; activeId: string; draftText: string; viewKey: string; screen: string; context: { root: string } };
			t.mock.method(globalThis, 'fetch', async () => response());
			let release: () => void = () => { }, entered: () => void = () => { };
			const held = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
				view.receive({ type: 'ready' }); await until(() => snapshot()?.configured);
				view.receive({ type: 'selectWorkspace', root: directory }); await until(() => snapshot().context.root === directory && !snapshot().busy);
				view.receive({ type: 'send', text: 'first question' }); await until(() => snapshot().messages.length === 2 && !snapshot().busy);
				const conversationId = snapshot().activeId;
				view.receive({ type: 'draft', text: 'old draft', viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === 'old draft');
				await mock.commands.executeCommand('_becoder.beacon.flush');
				const native = mock.commandHandlers.get('_becoder.beacon.context')!;
				let hold = true;
				mock.commandHandlers.set('_becoder.beacon.context', async (operation, input) => {
					const result = await native(operation, input);
					if (operation === 'history' && hold) { hold = false; entered(); await held; }
					return result;
				});
				const refreshing = mock.commands.executeCommand('_becoder.beacon.contextChanged'); await started;
				if (change === 'follow-up') {
					view.receive({ type: 'send', text: 'new question' }); await until(() => snapshot().messages.length === 4 && !snapshot().busy);
				} else if (change === 'workspace') {
					view.receive({ type: 'back' }); await until(() => snapshot().screen === 'home' && !snapshot().busy);
					view.receive({ type: 'selectWorkspace', root: path.join(directory, 'other') }); await until(() => snapshot().context.root === path.join(directory, 'other') && !snapshot().busy);
				} else {
					const text = change === 'draft' ? 'new draft' : '';
					view.receive({ type: 'draft', text, viewKey: snapshot().viewKey }); await until(() => snapshot().draftText === text);
				}
				await mock.commands.executeCommand('_becoder.beacon.flush');
				release(); await refreshing;
				view.receive({ type: 'ready' });
				if (change === 'workspace') {
					assert.equal(snapshot().context.root, path.join(directory, 'other'));
					assert.equal(snapshot().activeId, ''); assert.deepStrictEqual(snapshot().messages, []);
				} else {
					assert.equal(snapshot().activeId, conversationId);
					assert.deepStrictEqual(snapshot().messages.map(message => message.text), change === 'follow-up' ? ['first question', 'answer', 'new question', 'answer'] : ['first question', 'answer']);
					assert.equal(snapshot().draftText, change === 'draft' ? 'new draft' : change === 'empty draft' ? '' : 'old draft');
					await mock.commands.executeCommand('_becoder.beacon.flush');
					const saved = readHistory({ version: 1, activeId: conversationId, conversations: [mock.beaconConversations.get(`${directory}:${conversationId}`)!.data] }).conversations[0];
					assert.deepStrictEqual(saved.messages.map(message => message.text), change === 'follow-up' ? ['first question', 'answer', 'new question', 'answer'] : ['first question', 'answer']);
					assert.equal(saved.draft?.text, change === 'draft' ? 'new draft' : change === 'empty draft' ? '' : 'old draft');
				}
			} finally { release(); await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
		}));
	}
	test('a context change during an in-flight refresh is observed before the refresh retires', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView();
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as { configured: boolean; context: { busy: boolean } };
		let release: () => void = () => { }; let entered: () => void = () => { };
		const held = new Promise<void>(resolve => { release = resolve; });
		const started = new Promise<void>(resolve => { entered = resolve; });
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'ready' }); await until(() => snapshot()?.configured === true);
			const native = mock.commandHandlers.get('_becoder.beacon.context')!;
			let hold = true;
			mock.commandHandlers.set('_becoder.beacon.context', async (operation, input) => {
				const result = await native(operation, input);
				if (operation === 'context' && hold) { hold = false; entered(); await held; }
				return result;
			});
			mock.beaconContext.busy = true;
			const first = mock.commands.executeCommand('_becoder.beacon.contextChanged'); await started;
			mock.beaconContext.busy = false;
			const second = mock.commands.executeCommand('_becoder.beacon.contextChanged');
			release(); await Promise.all([first, second]);
			assert.equal(snapshot().context.busy, false);
		} finally { release(); await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	}));
	test('pasted image bytes work in every permission without authorizing a filesystem path', async () => {
		const captured = captureClipboardImages([{ name: 'screenshot.png', contents: png, mediaType: 'image/png', path: 'private.png', source: 'internal' }]);
		assert.equal(captured[0].source, 'clipboard'); assert.equal(captured[0].path, 'clipboard:' + captured[0].id);
		const never = async () => { assert.fail('Clipboard bytes must never be read from disk'); };
		for (const permission of ['none', 'workspace', 'computer'] as const) {
			assert.deepStrictEqual(await readAttachments(captured, permission, never, signal), captured);
			await assert.rejects(readAttachments([{ ...captured[0], path: 'private.png' }], permission, never, signal), AttachmentError);
		}
		assert.ok(validAttachments(captured));
		assert.equal(validAttachments([{ ...captured[0], kind: 'text', mediaType: undefined }]), false);
		assert.throws(() => captureClipboardImages([{ contents: 'bad', mediaType: 'image/png' }]), AttachmentError);
		assert.throws(() => captureClipboardImages([{ contents: png, mediaType: 'image/svg+xml' }]), AttachmentError);
		assert.throws(() => captureClipboardImages(Array.from({ length: 65 }, () => ({ contents: png, mediaType: 'image/png' }))), AttachmentError);
		const supplied = await readAttachments([...captured, { path: 'disk.cpp', source: 'internal' }], 'none', async input => ({ ok: true, path: input.path, kind: 'text', contents: 'explicit-file' }), signal);
		assert.equal(supplied[1].contents, 'explicit-file');
		const large = Buffer.concat([Buffer.from(png, 'base64'), Buffer.alloc(3 * 1024 * 1024)]).toString('base64');
		assert.throws(() => captureClipboardImages([{ contents: large, mediaType: 'image/png' }, { contents: large, mediaType: 'image/png' }]), AttachmentError);
	});
	test('actual host supports temporary blackout and persists explicit workspace chats with captured image bytes', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView();
		const originalFetch = globalThis.fetch; const bodies: unknown[] = [];
		globalThis.fetch = async (_url, options) => { bodies.push(JSON.parse(String(options?.body))); return response(); };
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { screen: 'home' | 'conversation'; activeId: string; configured: boolean; attachments: Attachment[] };
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'ready' }); await until(() => snapshot()?.configured === true);
			for (const permission of ['workspace', 'computer', 'none']) {
				await mock.workspace.getConfiguration().update('filePermission', permission);
				view.receive({ type: 'pasteImages', activeId: snapshot().activeId, images: [{ name: 'screenshot.png', mediaType: 'image/png', contents: png }] });
				assert.equal(snapshot().attachments.length, 1);
				view.receive({ type: 'removeAttachment', id: snapshot().attachments[0].id });
			}
			view.receive({ type: 'pasteImages', activeId: 'stale-conversation', images: [{ mediaType: 'image/png', contents: png }] }); assert.equal(snapshot().attachments.length, 0);
			view.receive({ type: 'pasteImages', activeId: snapshot().activeId, images: [{ mediaType: 'image/png', contents: png }] });
			const id = snapshot().attachments[0].id;
			await until(() => snapshot().configured);
			view.receive({ type: 'previewAttachment', id });
			assert.ok(view.messages.some(message => message.type === 'attachmentPreview' && message.id === id && message.url === 'data:image/png;base64,' + png));
			view.receive({ type: 'send', text: '' }); await until(() => snapshot().messages.at(-1)?.status === 'complete' && !snapshot().busy);
			assert.equal(bodies.length, 1); assert.ok(JSON.stringify(bodies[0]).includes('data:image/png;base64,' + png));
			assert.equal(snapshot().attachments.length, 0);
			assert.equal(mock.beaconConversations.size, 0, 'Temporary messages never acquire a persistent root');
			view.receive({ type: 'newChat' }); await until(() => snapshot().busy); await until(() => !snapshot().busy && snapshot().screen === 'home');
			view.receive({ type: 'selectWorkspace', root: directory }); await until(() => mock.beaconContext.usable && !snapshot().busy);
			assert.equal(snapshot().messages.length, 0, 'Workspace selection does not migrate the temporary conversation');
			view.receive({ type: 'newChat' }); await until(() => snapshot().busy, 'new chat begins'); await until(() => !snapshot().busy && snapshot().screen === 'home', 'new chat returns home');
			assert.equal(mock.beaconContext.activeId, undefined, 'New chat returns to the clean home without creating an empty persistent conversation');
			assert.equal(mock.beaconConversations.size, 0);
			view.receive({ type: 'pasteImages', activeId: snapshot().activeId, images: [{ mediaType: 'image/png', contents: png }] });
			view.receive({ type: 'send', text: 'saved' }); await until(() => snapshot().messages.at(-1)?.status === 'complete' && !snapshot().busy, 'persistent send completes');
			assert.equal(snapshot().screen, 'conversation'); assert.equal(mock.beaconConversations.size, 1, 'The first accepted send creates its durable conversation');
			await deactivate();
			const saved = [...mock.beaconConversations.values()][0];
			const restored = readHistory({ version: 1, activeId: saved.data.id, conversations: [saved.data] });
			assert.equal(restored.conversations[0].messages[0].attachments?.[0].contents, png);
			assert.equal(restored.conversations[0].messages[0].attachments?.[0].source, 'clipboard');
			await assert.rejects(fs.stat(path.join(directory, 'storage/history.json')), { code: 'ENOENT' });
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } globalThis.fetch = originalFetch; }
	}));
	for (const limited of [false, true]) {
		test(`queued pasted images ${limited ? 'share the cumulative attachment budget' : 'append to the latest persistent draft'}`, async () => fixture(async directory => {
			const context = mock.reset(directory), view = mock.makeView();
			const native = mock.commandHandlers.get('_becoder.beacon.context')!;
			let release!: () => void, entered!: () => void, hold = false;
			const held = new Promise<void>(resolve => { release = resolve; });
			const started = new Promise<void>(resolve => { entered = resolve; });
			mock.commandHandlers.set('_becoder.beacon.context', async (operation, input) => {
				const value = await native(operation, input);
				if (operation === 'view' && hold) { entered(); await held; }
				return value;
			});
			const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { viewKey: string; activeId: string; draftText: string; attachments: Attachment[]; context: { mode: string }; requestNotice?: { text: string } };
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
				view.receive({ type: 'selectWorkspace', root: directory }); await until(() => snapshot()?.context.mode === 'spot' && !snapshot().busy);
				view.receive({ type: 'draft', text: 'existing draft', viewKey: snapshot().viewKey }); await until(() => !!snapshot().activeId && snapshot().draftText === 'existing draft');
				hold = true;
				view.receive({ type: 'draft', text: 'updated draft', viewKey: snapshot().viewKey }); await started;
				const contents = limited ? Buffer.concat([Buffer.from(png, 'base64'), Buffer.alloc(3 * 1024 * 1024)]).toString('base64') : png;
				for (const name of ['first.png', 'second.png']) { view.receive({ type: 'pasteImages', activeId: snapshot().activeId, images: [{ name, mediaType: 'image/png', contents }] }); }
				hold = false; release();
				await mock.commands.executeCommand('_becoder.beacon.flush'); view.receive({ type: 'ready' });
				assert.deepStrictEqual(snapshot().attachments.map(item => item.name), limited ? ['first.png'] : ['first.png', 'second.png']);
				assert.equal(snapshot().draftText, 'updated draft');
				if (limited) { assert.match(snapshot().requestNotice?.text ?? '', /8 MiB/); }
				const saved = readHistory({ version: 1, activeId: snapshot().activeId, conversations: [...mock.beaconConversations.values()].map(item => item.data) });
				assert.deepStrictEqual(saved.conversations[0].draft?.attachments.map(item => item.name), limited ? ['first.png'] : ['first.png', 'second.png']);
			} finally { release(); await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
		}));
	}
	for (const action of ['clear', 'workspace'] as const) {
		test(`pending pasted images remain in their original draft across ${action}`, async () => fixture(async directory => {
			const context = mock.reset(directory), view = mock.makeView();
			const native = mock.commandHandlers.get('_becoder.beacon.context')!;
			let release!: () => void, entered!: () => void, hold = false;
			const held = new Promise<void>(resolve => { release = resolve; });
			const started = new Promise<void>(resolve => { entered = resolve; });
			mock.commandHandlers.set('_becoder.beacon.context', async (operation, input) => {
				const value = await native(operation, input);
				if (operation === 'view' && hold) { entered(); await held; }
				return value;
			});
			const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { viewKey: string; activeId: string; draftText: string; attachments: Attachment[]; context: { mode: string; root?: string } };
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
				view.receive({ type: 'selectWorkspace', root: directory }); await until(() => snapshot()?.context.mode === 'spot' && !snapshot().busy);
				view.receive({ type: 'draft', text: 'existing draft', viewKey: snapshot().viewKey }); await until(() => !!snapshot().activeId && snapshot().draftText === 'existing draft');
				hold = true;
				view.receive({ type: 'draft', text: 'updated draft', viewKey: snapshot().viewKey }); await started;
				view.receive({ type: 'pasteImages', activeId: snapshot().activeId, images: [{ name: 'original.png', mediaType: 'image/png', contents: png }] });
				const target = path.join(directory, 'other');
				view.receive(action === 'clear' ? { type: 'newChat' } : { type: 'selectWorkspace', root: target });
				assert.equal(snapshot().busy, true);
				view.receive({ type: 'pasteImages', activeId: snapshot().activeId, images: [{ name: 'late.png', mediaType: 'image/png', contents: png }] });
				hold = false; release(); await until(() => !snapshot().busy);
				assert.equal(snapshot().draftText, ''); assert.deepStrictEqual(snapshot().attachments, []);
				if (action === 'clear') { assert.equal(mock.beaconConversations.size, 0); }
				else {
					assert.equal(snapshot().context.root, target);
					view.receive({ type: 'selectWorkspace', root: directory }); await until(() => snapshot().context.root === directory && !snapshot().busy);
					assert.equal(snapshot().draftText, 'updated draft'); assert.deepStrictEqual(snapshot().attachments.map(item => item.name), ['original.png']);
				}
			} finally { release(); await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
		}));
	}
	for (const action of ['paste', 'remove', 'budget', 'cancel'] as const) {
		test(`file capture preserves earlier queued drafts across ${action} at commit`, async () => fixture(async directory => {
			const context = mock.reset(directory), view = mock.makeView();
			const file = path.join(directory, 'drop.cpp'); await fs.writeFile(file, 'int main() {}');
			const native = mock.commandHandlers.get('_becoder.beacon.context')!;
			let release!: () => void, entered!: () => void, hold = false, captured = false;
			const held = new Promise<void>(resolve => { release = resolve; });
			const started = new Promise<void>(resolve => { entered = resolve; });
			mock.commandHandlers.set('_becoder.beacon.context', async (operation, input) => {
				const value = await native(operation, input);
				if (operation === 'view' && hold) { entered(); await held; }
				return value;
			});
			const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { viewKey: string; activeId: string; draftText: string; attachments: Attachment[]; context: { mode: string }; requestNotice?: { text: string } };
			try {
				await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
				view.receive({ type: 'selectWorkspace', root: directory }); await until(() => snapshot()?.context.mode === 'spot' && !snapshot().busy);
				view.receive({ type: 'draft', text: 'original draft', viewKey: snapshot().viewKey }); await until(() => !!snapshot().activeId && snapshot().draftText === 'original draft');
				if (action === 'remove') {
					view.receive({ type: 'pasteImages', activeId: snapshot().activeId, images: [{ name: 'removed.png', mediaType: 'image/png', contents: png }] });
					await until(() => snapshot().attachments.length === 1);
				}
				hold = true;
				view.receive({ type: 'draft', text: 'pending draft', viewKey: snapshot().viewKey }); await started;
				const contents = action === 'budget' ? Buffer.concat([Buffer.from(png, 'base64'), Buffer.alloc(3 * 1024 * 1024 - Buffer.from(png, 'base64').length)]).toString('base64') : png;
				const images = (action === 'budget' ? ['first.png', 'second.png'] : ['pasted.png']).map(name => ({ name, mediaType: 'image/png', contents }));
				view.receive(action === 'remove' ? { type: 'removeAttachment', id: snapshot().attachments[0].id } : { type: 'pasteImages', activeId: snapshot().activeId, images });
				view.receive({ type: 'draft', text: 'newer draft', viewKey: snapshot().viewKey });
				const document = {
					uri: mock.Uri.file(file), isClosed: false,
					// Final owner verification runs after the file handle closes. Its next
					// turn lets capture reach the blocked draft tail before earlier edits finish.
					get version() { if (captured) { setImmediate(() => { if (action === 'cancel') { view.receive({ type: 'stop' }); } hold = false; release(); }); } return 1; },
					getText() { captured = true; return 'int main() {}'; }
				};
				mock.workspace.textDocuments = [document];
				view.drop({ uris: [mock.Uri.file(file)], source: 'internal' });
				await until(() => !snapshot().busy);
				await mock.commands.executeCommand('_becoder.beacon.flush'); view.receive({ type: 'ready' });
				const names = action === 'paste' ? ['pasted.png', 'drop.cpp'] : action === 'remove' ? ['drop.cpp'] : action === 'budget' ? ['first.png', 'second.png'] : ['pasted.png'];
				assert.equal(snapshot().draftText, 'newer draft');
				assert.deepStrictEqual(snapshot().attachments.map(item => item.name), names);
				const saved = mock.beaconConversations.get(`${directory}:${snapshot().activeId}`)!;
				const stored = readHistory({ version: 1, activeId: snapshot().activeId, conversations: [saved.data] }).conversations[0];
				assert.equal(stored.draft?.text, 'newer draft');
				assert.deepStrictEqual(stored.draft?.attachments.map(item => item.name), names);
				if (action === 'budget') { assert.match(snapshot().requestNotice?.text ?? '', /8 MiB/); }
			} finally { release(); await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
		}));
	}
	test('home owns workspace history and Blackout retains the displayed context until send', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView();
		const originalFetch = globalThis.fetch;
		globalThis.fetch = async () => response();
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { screen: 'home' | 'conversation'; canSend: boolean; context: { root?: string; mode: string; workspaceState: string }; activeId: string; history: { id: string }[]; permission: string; configured: boolean };
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'ready' }); await until(() => snapshot()?.configured === true);
			view.receive({ type: 'selectWorkspace', root: directory }); await until(() => snapshot().context.mode === 'spot' && !snapshot().busy);
			view.receive({ type: 'send', text: 'persist this' }); await until(() => snapshot().messages.at(-1)?.status === 'complete' && !snapshot().busy);
			assert.equal(mock.beaconConversations.size, 1);
			view.receive({ type: 'newChat' }); await until(() => snapshot().busy); await until(() => !snapshot().busy && snapshot().screen === 'home');
			assert.equal(snapshot().history.length, 1);
			view.receive({ type: 'setPermission', permission: 'none' }); await until(() => snapshot().permission === 'none' && !snapshot().busy);
			assert.equal(snapshot().context.root, directory); assert.equal(snapshot().context.workspaceState, 'blackout');
			assert.equal(snapshot().history.length, 0); assert.equal(snapshot().canSend, true); assert.equal(mock.beaconContext.activeId, undefined);
			view.receive({ type: 'setPermission', permission: 'workspace' }); await until(() => snapshot().permission === 'workspace' && !snapshot().busy);
			assert.equal(snapshot().history.length, 1, 'Returning to a consuming mode restores the selected workspace history');
			view.receive({ type: 'openHistory', conversationId: snapshot().history[0].id }); await until(() => snapshot().screen === 'conversation' && !snapshot().busy);
			const sourceId = snapshot().activeId;
			view.receive({ type: 'setPermission', permission: 'none' }); await until(() => snapshot().permission === 'none' && !snapshot().busy);
			assert.equal(snapshot().screen, 'conversation'); assert.equal(snapshot().messages.length, 2);
			assert.equal(snapshot().history.length, 0); assert.equal(mock.beaconContext.activeId, sourceId);
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } globalThis.fetch = originalFetch; }
	}));
	test('user attachment preview opens the editor in blackout and rejects forged IDs and missing files', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView();
		const file = path.join(directory, 'main.cpp'); await fs.writeFile(file, 'int main() {}');
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; attachments: Attachment[]; requestNotice?: { id: number } };
		try {
			await activate(context as unknown as vscode.ExtensionContext); await openChat(view);
			view.receive({ type: 'ready' }); await until(() => snapshot()?.configured === true);
			view.receive({ type: 'openAttachment', id: 'forged', path: file }); assert.equal(mock.commandCalls.filter(call => call.id === 'vscode.open').length, 0);
			view.drop({ uris: [mock.Uri.file(file)], source: 'internal' }); await until(() => snapshot().attachments.length === 1 && !snapshot().busy);
			const id = snapshot().attachments[0].id; view.receive({ type: 'openAttachment', id });
			await until(() => mock.commandCalls.some(call => call.id === 'vscode.open'));
			const opened = mock.commandCalls.find(call => call.id === 'vscode.open')!;
			assert.equal((opened.args[0] as { fsPath: string }).fsPath, file); assert.deepStrictEqual(opened.args[1], { preview: true, preserveFocus: true });
			await mock.workspace.getConfiguration().update('filePermission', 'none');
			view.receive({ type: 'openAttachment', id }); await until(() => mock.commandCalls.filter(call => call.id === 'vscode.open').length === 2);
			await mock.workspace.getConfiguration().update('filePermission', 'workspace'); await fs.unlink(file);
			const previous = view.messages.length; view.receive({ type: 'openAttachment', id }); await until(() => view.messages.length > previous);
			assert.equal(mock.commandCalls.filter(call => call.id === 'vscode.open').length, 2);
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	}));
	test('native origin cannot be claimed by a synthetic gesture or an unrelated/mixed drop', () => {
		const drag = new WebviewResourceDrag();
		drag.start(false, ['file:///same.cpp']); assert.equal(drag.source(true, ['file:///same.cpp']), 'external');
		drag.start(true, ['file:///same.cpp']); assert.equal(drag.source(true, ['file:///same.cpp']), 'internal');
		assert.equal(drag.source(false, ['file:///same.cpp']), 'external');
		assert.equal(drag.source(true, ['file:///same.cpp', 'file:///other.cpp']), 'external');
		drag.end(); assert.equal(drag.source(true, ['file:///same.cpp']), 'external');
	});
	test('real user file sources are captured in all modes without granting free file access', async () => {
		for (const permission of ['none', 'workspace', 'computer'] as const) {
			for (const source of ['internal', 'external', 'picker'] as const) {
				const captured = await readAttachments([{ path: 'same.cpp', source }], permission, async input => ({ ok: true, path: input.path, kind: 'text', contents: 'supplied' }), signal);
				assert.equal(captured[0].contents, 'supplied');
			}
		}
	});
	test('real targets, private files, editor buffers, binary excerpts and malformed images use the authorized reader', async () => fixture(async directory => {
		const root = path.join(directory, 'workspace'); await fs.mkdir(root);
		const file = path.join(root, 'main.cpp'); await fs.writeFile(file, 'disk');
		await fs.writeFile(path.join(root, 'pixel.png'), Buffer.from(png, 'base64'));
		await fs.writeFile(path.join(root, 'bad.png'), 'not an image');
		await fs.writeFile(path.join(root, 'data.bin'), Buffer.from([0, 255, 1]));
		await fs.writeFile(path.join(root, '.env'), 'private');
		await fs.writeFile(path.join(directory, 'outside.txt'), 'outside');
		await fs.symlink(directory, path.join(root, 'escape'), 'junction');
		const files = new FileTools('workspace', [{ name: 'root', path: root }], async target => target === file ? 'unsaved editor' : undefined);
		const captured = await readAttachments([{ path: file, source: 'internal' }, { path: path.join(root, 'pixel.png'), source: 'internal' }, { path: path.join(root, 'data.bin'), source: 'internal' }], 'workspace', files.execute, signal);
		assert.equal(captured[0].contents, 'unsaved editor'); assert.equal(captured[1].contents, png); assert.equal(captured[2].contents, '00ff01'); assert.ok(validAttachments(captured));
		for (const target of ['escape/outside.txt', '.env', 'bad.png']) { await assert.rejects(readAttachments([{ path: path.join(root, target), source: 'internal' }], 'workspace', files.execute, signal), AttachmentError); }
		await assert.rejects(readAttachments([{ path: path.join(root, '.env'), source: 'picker' }], 'computer', new FileTools('computer', []).execute, signal), AttachmentError);
		for (const source of ['external', 'picker'] as const) { assert.equal((await readAttachments([{ path: file, source }], 'computer', new FileTools('computer', []).execute, signal))[0].contents, 'disk'); }
	}));
	test('cancellation and total bytes are enforced; persisted attachments cannot inject unbounded or invalid payloads', async () => {
		const controller = new AbortController();
		await assert.rejects(readAttachments([{ path: 'file', source: 'internal' }], 'workspace', async () => { controller.abort(); return { ok: true, kind: 'text', path: 'file', contents: 'late' }; }, controller.signal), { name: 'AbortError' });
		await assert.rejects(readAttachments([{ path: 'file', source: 'internal' }], 'workspace', async () => ({ ok: true, kind: 'text', path: 'file', contents: 'x'.repeat(attachmentBudget + 1) }), signal), AttachmentError);
		assert.equal(validAttachments([{ id: 'a', path: 'file', name: 'file', source: 'internal', kind: 'image', mediaType: 'image/png', contents: 'not-base64', truncated: false }]), false);
	});
	test('images and text reach all four installed adapters as actual image_url and text parts', async () => {
		const captured = await readAttachments([{ path: 'image.png', source: 'internal' }], 'workspace', async () => ({ ok: true, path: 'image.png', kind: 'image', contents: png, mediaType: 'image/png' }), signal);
		for (const provider of ['deepseek', 'bailian', 'moonshot', 'ollama'] as const) {
			let calls = 0;
			const generate = createGenerator(async () => ({ provider, ...providers[provider], model: 'vision', parameters: {}, apiKey: 'test', capabilities: { ...defaultCapabilities, purpose: 'chat', vision: true } }), async (_url, options) => {
				calls++;
				const content = JSON.parse(String(options?.body)).messages.find((item: { role: string }) => item.role === 'user').content;
				assert.ok(content.some((part: { type: string; image_url?: { url: string } }) => part.type === 'image_url' && part.image_url?.url === 'data:image/png;base64,' + png));
				assert.ok(content.some((part: { type: string; text?: string }) => part.type === 'text' && part.text === 'look'));
				return response();
			}, 'none', [], false);
			const session = new ChatSession(() => {}, String);
			await session.send('look', generate, undefined, undefined, captured);
			assert.equal(session.snapshot.messages.at(-1)?.status, 'complete'); assert.equal(calls, 1);
		}
	});
	test('image-only history, pause/resume, regeneration, edit and new messages retain captured context without disk rereads', async () => {
		const captured = await readAttachments([{ path: 'image.png', source: 'internal' }], 'workspace', async () => ({ ok: true, path: 'image.png', kind: 'image', contents: png, mediaType: 'image/png' }), signal);
		let saved: HistoryData | undefined;
		const history = new ChatHistory(undefined, async data => { saved = data; }, () => {}, String);
		const generate: Generate = async function* (messages) { assert.ok(JSON.stringify(messages).includes(png)); yield { type: 'text', text: 'half' }; history.session.stop(); };
		await history.session.send('', generate, undefined, undefined, captured); await history.flush();
		assert.equal(history.snapshot.history[0].title, 'image.png'); assert.equal(history.snapshot.messages.at(-1)?.status, 'stopped');
		const restored = new ChatHistory(readHistory(saved), async () => {}, () => {}, String);
		const next: Generate = async function* (messages) { assert.ok(JSON.stringify(messages).includes(png)); yield { type: 'text', text: 'next' }; };
		await restored.session.resume(2, next); assert.equal(restored.snapshot.messages.at(-1)?.text, 'halfnext');
		await restored.session.regenerate(2, next); assert.equal(restored.snapshot.messages.at(-1)?.text, 'next');
		await restored.session.edit(1, '', next); assert.equal(restored.snapshot.messages[0].attachments?.[0].contents, png);
		await restored.session.send('followup', next); assert.equal(restored.snapshot.messages.at(-1)?.status, 'complete');
		await history.dispose(); await restored.dispose();
	});
	test('actual host captures drops once, keeps picker grants across modes and preserves failed drafts', async () => fixture(async directory => {
		const context = mock.reset(directory); const view = mock.makeView();
		const file = path.join(directory, 'main.cpp'); await fs.writeFile(file, 'disk');
		const image = path.join(directory, 'image.png'); await fs.writeFile(image, Buffer.from(png, 'base64'));
		const originalFetch = globalThis.fetch; const originalPicker = mock.window.showOpenDialog;
		const bodies: unknown[] = [];
		globalThis.fetch = async (_url, options) => { bodies.push(JSON.parse(String(options?.body))); return response(); };
		const snapshot = () => view.messages.filter(message => message.type === 'snapshot').at(-1) as unknown as Snapshot & { configured: boolean; attachments: Attachment[]; connection: { model: string } };
		try {
			await activate(context as unknown as vscode.ExtensionContext);
			await openChat(view);
			view.receive({ type: 'ready' }); await until(() => snapshot()?.configured === true);
			view.receive({ type: 'drop', source: 'internal', paths: [file] }); assert.equal(snapshot().attachments.length, 0);
			view.drop({ uris: [mock.Uri.file(file)], source: 'external' }); await until(() => snapshot().attachments.length === 1 && !snapshot().busy);
			mock.workspace.textDocuments = [{ uri: mock.Uri.file(file), isClosed: false, getText: () => 'latest unsaved editor' }];
			await mock.workspace.getConfiguration().update('filePermission', 'none'); await until(() => snapshot().configured);
			view.receive({ type: 'send', text: 'look' }); await until(() => snapshot().messages.at(-1)?.status === 'complete' && !snapshot().busy);
			assert.ok(JSON.stringify(bodies).includes('disk')); assert.ok(!JSON.stringify(bodies).includes('latest unsaved editor')); assert.equal(snapshot().attachments.length, 0);
			assert.equal(snapshot().messages[0].attachments?.[0].contents, '', 'Streaming snapshots do not repeatedly transfer attachment bytes');
			view.drop({ uris: [mock.Uri.file(image)], source: 'internal' }); await until(() => snapshot().attachments.length === 1 && !snapshot().busy);
			await mock.selectModel('deepseek-chat'); await until(() => snapshot().configured && snapshot().connection.model === 'deepseek-chat');
			view.receive({ type: 'send', text: 'image' }); await until(() => !snapshot().busy); assert.equal(bodies.length, 1); assert.equal(snapshot().attachments.length, 1);
			view.receive({ type: 'removeAttachment', id: snapshot().attachments[0].id }); assert.equal(snapshot().attachments.length, 0);
			await mock.workspace.getConfiguration().update('filePermission', 'computer'); await until(() => snapshot().configured);
			let choose: (uris: ReturnType<typeof mock.Uri.file>[]) => void = () => {};
			mock.window.showOpenDialog = () => new Promise(resolve => { choose = resolve; });
			view.receive({ type: 'addFiles' }); assert.equal(snapshot().busy, true);
			await mock.workspace.getConfiguration().update('filePermission', 'workspace');
			choose([mock.Uri.file(file)]); await until(() => !snapshot().busy);
			assert.equal(snapshot().attachments.length, 1, 'Explicit file selection is independent of free filesystem permission');
			view.drop({ uris: [mock.Uri.file(file)], source: 'internal' }); await until(() => snapshot().attachments.length === 1 && !snapshot().busy);
			const previousMessages = JSON.stringify(snapshot().messages);
			view.receive({ type: 'send', text: 'cancel before model' });
			view.receive({ type: 'newChat' }); view.receive({ type: 'stop' }); await until(() => !snapshot().busy);
			assert.equal(JSON.stringify(snapshot().messages), previousMessages); assert.equal(snapshot().attachments.length, 1); assert.equal(bodies.length, 1);
			view.receive({ type: 'removeAttachment', id: snapshot().attachments[0].id });
			await mock.selectModel('deepseek-flash'); await until(() => snapshot().configured && snapshot().connection.model === 'deepseek-flash');
			view.drop({ uris: [mock.Uri.file(image)], source: 'internal' }); await until(() => snapshot().attachments.length === 1 && !snapshot().busy);
			view.receive({ type: 'send', text: '' }); await until(() => snapshot().messages.length === 4 && !snapshot().busy);
			const imageHistory = JSON.stringify(snapshot().messages);
			await mock.selectModel('deepseek-chat'); await until(() => snapshot().configured && snapshot().connection.model === 'deepseek-chat');
			view.receive({ type: 'regenerate', id: snapshot().messages.at(-1)!.id });
			view.receive({ type: 'send', text: 'blocked followup' }); await until(() => !snapshot().busy);
			assert.equal(JSON.stringify(snapshot().messages), imageHistory, 'Vision rejection occurs before truncating or adding a message'); assert.equal(bodies.length, 2);
			view.receive({ type: 'regenerate', id: 2 }); await until(() => snapshot().messages.length === 2 && !snapshot().busy);
			assert.equal(snapshot().messages.at(-1)?.status, 'complete'); assert.equal(bodies.length, 3, 'Regenerating an earlier text answer excludes the later image branch');
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } globalThis.fetch = originalFetch; mock.window.showOpenDialog = originalPicker; }
	}));
});
