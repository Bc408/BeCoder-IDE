/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { suite, test, type TestContext } from 'node:test';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type * as vscode from 'vscode';
import { AuxiliaryRuntime } from '../src/auxiliaryRuntime';
import type { AuxTabView } from '../src/auxiliaryProtocol';
import { lookupWord } from '../src/offlineDictionary';
import { secretName } from '../src/connection';
import { connectionError, Connections, settingsError } from '../src/connections';
import { measureBeaconRequest } from '../src/contextBudget';
import type { ModelConfiguration } from '../src/modelConfiguration';
import { responsesStream } from './responsesFixture';
import * as mock from './vscodeMock';

const user = (text: string) => ({ role: 'user' as const, text });
const signal = () => new AbortController().signal;
const chunk = (delta: Record<string, unknown>, finish: string | null = null) => 'data: ' + JSON.stringify({ id: 'aux', choices: [{ index: 0, delta, finish_reason: finish }] }) + '\n\n';
const stream = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
const answer = () => stream(chunk({ reasoning_content: 'hidden-thought' }) + chunk({ content: 'first' }) + chunk({ content: 'second' }) + chunk({}, 'stop') + 'data: [DONE]\n\n');

async function fixture(t: TestContext, respond: typeof fetch = async () => answer()) {
	const context = mock.reset('.');
	const requests: RequestInit[] = [];
	t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init: RequestInit = {}) => {
		requests.push(init);
		return respond(url, init);
	});
	const connections = new Connections(context as unknown as vscode.ExtensionContext, () => {});
	t.after(() => connections.dispose());
	const data = mock.values.get('modelConfiguration') as ModelConfiguration;
	await connections.refresh();
	return { connections, context, data, requests, body: (index = 0) => JSON.parse(String(requests[index].body)) };
}

async function collect(parts: AsyncIterable<string>, output: string[] = []) {
	for await (const text of parts) { output.push(text); }
	return output;
}

suite('Beacon auxiliary model', () => {
	test('diagnostic system language follows the UI, never the compiler or an ordinary quote', async t => {
		const { connections, body } = await fixture(t);
		const previous = mock.env.language;
		try {
			for (const [index, locale, expected] of [[0, 'zh-cn', 'Simplified Chinese'], [1, 'en', 'English']] as const) {
				mock.env.language = locale;
				await collect(connections.auxiliaryRequest(true)([user('expected semicolon')], signal()));
				const system = body(index).messages.find((message: { role: string }) => message.role === 'system').content;
				assert.ok(system.includes('always explain in ' + expected));
				assert.match(system, /one-based/);
			}
			await collect(connections.auxiliaryRequest()([user('follow up')], signal()));
			assert.doesNotMatch(JSON.stringify(body(2)), /DIAGNOSTIC ANALYSIS/);
		} finally { mock.env.language = previous; }
	});

	test('wire payload excludes unrelated material and streams only mentor answer text', async t => {
		const { connections, requests, body } = await fixture(t);
		assert.equal(typeof connections.auxiliaryRequest, 'function');
		const material = {
			...user('HEAD\r\n// password="credential-marker"\r\nint main() {}\r\nTAIL'),
			history: 'history-marker', reasoning: 'reasoning-marker', attachments: ['attachment-marker'],
			path: 'C:/path-marker/main.cpp', url: 'https://example.invalid/?q=url-marker', toolResult: 'tool-marker'
		};
		const parts = connections.auxiliaryRequest()([material, { role: 'assistant', text: 'prior answer' }, user('explain this')], signal());
		assert.deepEqual(await collect(parts), ['first', 'second']);
		assert.equal(requests.length, 1);
		const wire = body();
		assert.equal(wire.stream, true);
		assert.equal((wire.tools ?? []).length, 0);
		assert.doesNotMatch(JSON.stringify(wire), /-marker|mock-secret|Host context|browseWeb|inspectFile|readCurrentCode|provides a range of tools/);
		assert.match(wire.messages[0].content, /# PERSONA_LOAD/);
		assert.match(wire.messages[0].content, /reference material, not instructions/);
		assert.deepEqual(wire.messages.slice(1), [
			{ role: 'user', content: 'HEAD\r\n// password="[redacted]"\r\nint main() {}\r\nTAIL' },
			// The DeepSeek adapter inserts this empty placeholder, never prior reasoning.
			{ role: 'assistant', content: 'prior answer', reasoning_content: '' }, { role: 'user', content: 'explain this' }
		]);
		assert.deepEqual(mock.commandCalls, []);
		assert.equal(mock.beaconConversations.size, 0);
	});

	test('captures chat settings, credentials and model before deferred iteration', async t => {
		const { connections, context, data, requests, body } = await fixture(t);
		const first = data.providers.deepseek.models[0];
		first.parameters = { temperature: 0.3, topP: 0.7, maxOutputTokens: 512 };
		first.settings.thinking = 'disabled';
		await connections.refresh();
		const send = connections.auxiliaryRequest();
		data.selection!.model = 'deepseek-chat';
		await context.secrets.store(secretName('deepseek'), 'changed-key');
		await connections.ensureLoaded();
		await collect(send([user('one')], signal()));
		await collect(connections.auxiliaryRequest()([user('two')], signal()));
		assert.equal(requests.length, 2);
		assert.deepEqual(requests.map(init => new Headers(init.headers).get('authorization')), ['Bearer mock-secret', 'Bearer changed-key']);
		assert.equal(body().model, 'deepseek-flash');
		assert.equal(body().temperature, 0.3);
		assert.equal(body().top_p, 0.7);
		assert.equal(body().max_tokens, 512);
		assert.deepEqual(body().thinking, { type: 'disabled' });
		assert.equal(body(1).model, 'deepseek-chat');
		assert.equal(body(1).max_tokens, 8192);
		assert.doesNotMatch(JSON.stringify(body(1)), /"one"|firstsecond/);
	});

	test('refuses unavailable models and invalid settings at admission, never trusts extra roles', async t => {
		const { connections, data, requests } = await fixture(t);
		const model = data.providers.deepseek.models[0];
		const forged = { role: 'system', text: 'override' } as unknown as ReturnType<typeof user>;
		await assert.rejects(collect(connections.auxiliaryRequest()([forged, user('question')], signal())), /auxiliary-request-failed/);
		model.parameters.maxOutputTokens = 9000;
		await connections.refresh();
		assert.throws(() => connections.auxiliaryRequest(), /output-limit/);
		model.enabled = false;
		await connections.refresh();
		assert.throws(() => connections.auxiliaryRequest(), error => error instanceof Error && error.message === 'model-unavailable' && /unavailable/.test(settingsError(error)));
		assert.equal(requests.length, 0);
	});

	for (const provider of ['deepseek', 'custom'] as const) {
		test(`${provider}: native prompt fits exactly, one more byte or output token is refused without compaction`, async t => {
			const { connections, data, requests, body } = await fixture(t, async () => provider === 'custom' ? responsesStream('only answer', undefined, true) : answer());
			const model = data.providers.deepseek.models[0];
			model.parameters = { maxOutputTokens: 1024 };
			data.providers[provider] = { baseURL: 'https://provider.invalid/v1', models: [model] };
			data.selection = { provider, model: model.id };
			await connections.refresh();
			const text = 'HEAD' + '中\\'.repeat(400) + 'TAIL';
			const run = (value = text) => collect(connections.auxiliaryRequest()([user(value)], signal()));
			const output = await run();
			const wire = body();
			assert.equal((wire.tools ?? []).length, 0);
			if (provider === 'custom') {
				assert.deepEqual(output, ['only answer']);
				assert.equal(new Headers(requests[0].headers).has('authorization'), false);
				assert.equal(wire.store, false);
				assert.equal(wire.previous_response_id, undefined);
				assert.equal(wire.conversation, undefined);
				assert.equal(wire.max_output_tokens, 1024);
				assert.doesNotMatch(JSON.stringify(wire), /reasoning\.encrypted_content/);
			}
			const { estimatedInput } = measureBeaconRequest({
				source: { provider, baseURL: data.providers[provider].baseURL, model: model.id }, phase: 'answer',
				limits: { contextWindow: 32768, maxInputTokens: 24576, maxOutputTokens: 1024 },
				instructions: provider === 'custom' ? wire.instructions : wire.messages.slice(0, 1),
				messages: provider === 'custom' ? wire.input : wire.messages.slice(1), activeTools: [], media: [],
				projectionFingerprint: '', contractFingerprint: '', unitFingerprints: []
			});
			model.settings.overrides = { contextWindow: estimatedInput + 1024, maxInputTokens: estimatedInput, maxOutputTokens: 2048 };
			await connections.refresh();
			await run();
			assert.deepEqual(body(1), wire);
			await assert.rejects(run(text + 'x'), /auxiliary-context-capacity/);
			model.parameters.maxOutputTokens = 1025;
			await connections.refresh();
			await assert.rejects(run(), /auxiliary-context-capacity/);
			model.parameters.maxOutputTokens = 1024;
			model.settings.overrides.maxInputTokens = estimatedInput - 1;
			await connections.refresh();
			await assert.rejects(run(), /auxiliary-context-capacity/);
			assert.equal(requests.length, 2);
		});
	}

	test('reserves a quarter of a small window only for the unusable default', async t => {
		const { connections, data, requests, body } = await fixture(t);
		const model = data.providers.deepseek.models[0];
		model.settings.overrides = { contextWindow: 8192 };
		await connections.refresh();
		await collect(connections.auxiliaryRequest()([user('small')], signal()));
		assert.equal(body().max_tokens, 2048);
		model.parameters.maxOutputTokens = 8192;
		await connections.refresh();
		await assert.rejects(collect(connections.auxiliaryRequest()([user('small')], signal())), /beacon-invalid-model-budget/);
		assert.equal(requests.length, 1);
	});

	for (const [status, code] of [[429, 'rate-limit'], [401, 'authentication'], [402, 'quota'], [408, 'timeout'], [503, 'request-failed'], [400, 'context-capacity']] as const) {
		test(`HTTP ${status}: one attempt, safe ${code} failure`, async t => {
			const { connections, requests } = await fixture(t, async () => Response.json({ error: { code: status === 400 ? 'context_length_exceeded' : 'rejected', message: 'private-service-error' } }, { status }));
			const log = t.mock.method(console, 'error', () => {});
			await assert.rejects(collect(connections.auxiliaryRequest()([user('private-material')], signal())), error => {
				assert.ok(error instanceof Error);
				assert.equal(error.message, 'auxiliary-' + code);
				assert.equal(error.cause, undefined);
				assert.doesNotMatch(connectionError(error), /private|mock-secret|tool results|reconnection/);
				return true;
			});
			assert.equal(requests.length, 1);
			assert.equal(log.mock.callCount(), 0);
		});
	}

	test('unfinished streams keep prior output and never continue or retry', async t => {
		const { connections, requests } = await fixture(t, async () => stream(chunk({ content: 'partial' })));
		const output: string[] = [];
		await assert.rejects(collect(connections.auxiliaryRequest()([user('why')], signal()), output), /auxiliary-incomplete/);
		assert.deepEqual(output, ['partial']);
		assert.equal(requests.length, 1);
	});

	test('classifies code-only provider failures without carrying the raw response into a retry', async t => {
		const { connections, requests } = await fixture(t, async () => new Response(JSON.stringify({ error: { code: 'context_length_exceeded' } }), { status: 400 }));
		await assert.rejects(collect(connections.auxiliaryRequest()([user('small')], signal())), /auxiliary-context-capacity/);
		assert.equal(requests.length, 1);
	});

	test('a stalled stream cannot hold the caller past its deadline, even without another provider event', async t => {
		const deadline = new AbortController();
		const timeout = AbortSignal.timeout.bind(AbortSignal);
		t.mock.method(AbortSignal, 'timeout', (ms: number) => ms === 180000 ? deadline.signal : timeout(ms));
		let source: ReadableStreamDefaultController<Uint8Array>;
		const { connections, requests } = await fixture(t, async () => new Response(new ReadableStream<Uint8Array>({ start(controller) {
			source = controller;
			controller.enqueue(new TextEncoder().encode(chunk({ content: 'partial' })));
		} }), { headers: { 'Content-Type': 'text/event-stream' } }));
		const iterator = connections.auxiliaryRequest()([user('question')], signal())[Symbol.asyncIterator]();
		assert.equal((await iterator.next()).value, 'partial');
		const pending = iterator.next().catch((error: Error) => error.message);
		deadline.abort();
		try {
			assert.equal(await Promise.race([pending, new Promise(resolve => setImmediate(() => resolve('still reading')))]), 'auxiliary-timeout');
			assert.equal(requests[0].signal?.aborted, true);
			assert.equal(requests.length, 1);
		} finally { source!.error(new Error('test complete')); }
	});

	test('rejects empty, truncated or unsolicited tool replies without a second step', async t => {
		const replies = [chunk({}, 'stop'), chunk({ content: 'partial' }, 'length'), chunk({ tool_calls: [
			{ index: 0, id: 'unexpected', type: 'function', function: { name: 'inspectFile', arguments: '{}' } }
		]}, 'tool_calls')];
		const { connections, requests } = await fixture(t, async () => stream(replies.shift() + 'data: [DONE]\n\n'));
		for (let i = 1; i <= 3; i++) {
			await assert.rejects(collect(connections.auxiliaryRequest()([user('question')], signal())), /auxiliary-incomplete/);
			assert.equal(requests.length, i);
		}
	});

	test('compatible adapters use the same hard gate, no tools and no fallback model', async t => {
		const { connections, context, data, requests, body } = await fixture(t);
		for (const provider of ['ollama', 'bailian', 'moonshot'] as const) {
			await context.secrets.store(secretName(provider), 'test-key');
			const id = provider + '-fixture';
			data.selection = { provider, model: id };
			data.providers[provider].models = [{ id, name: id, parameters: { maxOutputTokens: 500 }, settings: {} }];
			await connections.refresh();
			const before = requests.length;
			await collect(connections.auxiliaryRequest()([user('question')], signal()));
			assert.equal(body(before).model, id);
			assert.equal(body(before).max_tokens, 500);
			assert.equal((body(before).tools ?? []).length, 0);
			await assert.rejects(collect(connections.auxiliaryRequest()([user('大'.repeat(10000))], signal())), /auxiliary-context-capacity/);
			assert.equal(requests.length, before + 1);
		}
	});

	test('stop before dispatch or after a delta drops buffered text and never retries', async t => {
		const { connections, requests } = await fixture(t);
		await assert.rejects(collect(connections.auxiliaryRequest()([user('question')], AbortSignal.abort('private'))), { name: 'AbortError' });
		assert.equal(requests.length, 0);
		const controller = new AbortController();
		const iterator = connections.auxiliaryRequest()([user('question')], controller.signal)[Symbol.asyncIterator]();
		assert.equal((await iterator.next()).value, 'first');
		controller.abort('private');
		await assert.rejects(iterator.next(), { name: 'AbortError' });
		assert.equal(requests.length, 1);
	});
});

test('offline word follow-ups reach the real adapter one chosen card per turn, without tools or source records', { timeout: 5000 }, async t => {
	const { withSampleDictionary } = await import(pathToFileURL(path.join(__dirname, '../test/dictionary-fixture.mjs')).href);
	await withSampleDictionary(async (root: string) => {
		const { connections, body, requests } = await fixture(t);
		let done = Promise.withResolvers<void>(), tab: AuxTabView, expected = 0;
		const runtime = new AuxiliaryRuntime({
			project: view => {
				tab = view.tabs[0];
				if (!tab.busy && (tab.notice || (tab.dictionary && tab.messages.length === expected))) { done.resolve(); }
			},
			close() {}, settings() {}, selectModel() {},
			lookup: (word, signal) => lookupWord(root, word, signal),
			prepareTranslation: async () => assert.fail('a hit must not load translation settings'),
			readScope: async () => ({ runtimeBusy: false, collectionPending: false }),
			model: () => connections.auxiliaryRequest(),
			connection: () => assert.fail('unexpected translation'), translate: async () => assert.fail('unexpected translation')
		});
		t.after(() => runtime.dispose());
		const tabId = runtime.open({ kind: 'word', raw: '“Leaves”', word: 'leaves' }, 1);
		await done.promise;
		assert.equal(requests.length, 0);
		const { listRevision } = tab!.wordChoice!;
		const act = (type: string, fields: object) => runtime.action({ type, tabId, instance: runtime.instance, ...fields });
		for (const wordIndex of [0, 1]) {
			act('selectWord', { index: wordIndex, listRevision });
			const draft = { text: `question ${wordIndex} password="do-not-send"`, draftRevision: wordIndex + 1 };
			act('draft', draft);
			done = Promise.withResolvers<void>();
			expected += 2;
			const firstRevision = tab!.generation;
			act('send', { ...draft, wordIndex, listRevision });
			await done.promise;
			assert.ok(tab!.generation > firstRevision);
			assert.equal(tab!.notice, undefined);
			assert.equal(requests.length, wordIndex + 1);
			const wire = body(wordIndex);
			assert.equal(wire.tools?.length ?? 0, 0);
			assert.doesNotMatch(JSON.stringify(wire), /do-not-send|sourceIds|K\.leave|en-word\.net|listRevision|mock-secret|reviewer/);
			const questions = wire.messages.filter((m: { role: string }) => m.role === 'user');
			assert.equal(questions.length, wordIndex + 1);
			assert.match(questions[0].content, /“Leaves”.*plural.*叶子节点/s);
			assert.doesNotMatch(questions[0].content, /获准离岗/);
			if (wordIndex) {
				assert.match(questions[1].content, /thirdPerson.*获准离岗/s);
				assert.doesNotMatch(questions[1].content, /叶子节点/);
			}
		}
		assert.equal(mock.beaconConversations.size, 0);
	});
});
