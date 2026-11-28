/* Copyright (c) BeCoder contributors. Licensed under MIT. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as provider from '../src/provider';
import { responsesStream } from './responsesFixture';
import type { ProviderId } from '../src/connection';
import * as translation from '../src/translation';
import type { StatementTranslationTicket } from 'becoder-oj-connect';

function completion(content: string): Response {
	return new Response('data: ' + JSON.stringify({ id: 'one', choices: [{ index: 0, delta: { content }, finish_reason: null }] }) + '\n\ndata: ' + JSON.stringify({ id: 'one', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
}
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const ticket = (): StatementTranslationTicket => ({ id: 'fixture', targetLanguage: 'zh-CN', source: {
	ref: { site: 'codeforces', nativeId: '4/A', url: 'https://codeforces.com/contest/4/problem/A' },
	version: { language: 'en', origin: 'site', title: 'Segments', sections: [{ format: 'markdown', content: Array.from({ length: 12 }, () => 'Find the smallest valid segment. '.repeat(15)).join('\n\n') }] }, samples: [], limits: [], interactive: false
} });
const taskConnection = { provider: 'deepseek' as const, baseURL: 'https://fixture.invalid/v1', model: 'fixture', apiKey: 'fixture-key', parameters: { maxOutputTokens: 1000 }, capabilities: { purpose: 'chat' as const, reasoning: true, tools: false, vision: false, source: 'manual' as const, contextWindow: 16000, maxInputTokens: 12000, maxOutputTokens: 4000 } };

test('translation requests disable thinking independently without mutating the shared model', async () => {
	for (const id of ['deepseek', 'bailian', 'moonshot', 'ollama', 'custom'] as ProviderId[]) {
		const connection = { provider: id, baseURL: 'https://fixture.invalid/v1', model: 'fixture', apiKey: 'fixture-key', parameters: {}, modelSettings: { thinking: 'enabled' as const, effort: 'high' as const } };
		const before = structuredClone(connection);
		await provider.generateTranslationBatch(connection, 'Translate', 'Only this problem', new AbortController().signal, async (_url, init) => {
			const body = JSON.parse(String(init?.body));
			if (id === 'deepseek' || id === 'moonshot') { assert.deepEqual(body.thinking, { type: 'disabled' }); assert.equal(body.reasoning_effort, undefined); }
			if (id === 'bailian') { assert.equal(body.enable_thinking, false); }
			if (id === 'ollama') { assert.equal(body.reasoning_effort, 'none'); }
			if (id === 'custom') { assert.equal(body.reasoning, undefined); return responsesStream('complete'); }
			return completion('complete');
		});
		assert.deepEqual(connection, before);
	}
});

test('translation classifies provider failures without retrying or exposing their response', async () => {
	for (const [status, code] of [[400, 'request-rejected'], [401, 'authentication'], [402, 'quota'], [403, 'authentication'], [404, 'request-rejected'], [429, 'rate-limit'], [503, 'unavailable']] as const) {
		let calls = 0;
		await assert.rejects(provider.generateTranslationBatch(taskConnection, 'Translate', 'source', new AbortController().signal, async () => {
			calls++; return new Response(JSON.stringify({ error: { message: 'private-response', type: 'error' } }), { status, headers: { 'Content-Type': 'application/json' } });
		}), error => error instanceof Error && error.message === 'translation-' + code);
		assert.equal(calls, 1);
	}
});

for (const id of ['deepseek', 'bailian', 'moonshot', 'ollama'] as const) {
	test(`model-default omits unspecified thinking for a non-reasoning ${id} translation model`, async () => {
		const connection = { ...taskConnection, provider: id, translationThinking: 'model-default' as const, modelSettings: {}, capabilities: { ...taskConnection.capabilities, reasoning: false } };
		let body: Record<string, unknown> = {};
		await provider.generateTranslationBatch(connection, 'Translate', 'source', new AbortController().signal, async (_url, init) => {
			body = JSON.parse(String(init?.body)); return completion('translated');
		});
		assert.equal(Object.hasOwn(body, 'thinking'), false);
		assert.equal(Object.hasOwn(body, 'enable_thinking'), false);
		assert.equal(Object.hasOwn(body, 'reasoning_effort'), false);
	});
}

test('model-default preserves explicit thinking disablement and DeepSeek SDK default suppression', async () => {
	for (const model of ['fixture', 'deepseek-reasoner', 'deepseek-v4-pro', 'deepseek-flash', 'deepseek-pro']) {
		for (const modelSettings of model === 'fixture' ? [{ thinking: 'disabled' as const }] : [{}, { thinking: 'disabled' as const }]) {
			const connection = { ...taskConnection, model, parameters: { temperature: 0.4, topP: 0.8 }, translationThinking: 'model-default' as const, modelSettings, capabilities: { ...taskConnection.capabilities, reasoning: false } };
			let body: Record<string, unknown> = {};
			await provider.generateTranslationBatch(connection, 'Translate', 'source', new AbortController().signal, async (_url, init) => {
				body = JSON.parse(String(init?.body)); return completion('translated');
			});
			assert.deepEqual(body.thinking, { type: 'disabled' });
			assert.equal(body.temperature, 0.4); assert.equal(body.top_p, 0.8);
		}
	}
});

for (const [code, expected] of [['insufficient_quota', 'quota'], ['invalid_api_key', 'authentication'], ['rate_limit_exceeded', 'rate-limit']] as const) {
	for (const id of ['custom', 'bailian'] as const) {
		test(`${id} translation identifies ${code} from a successful HTTP error stream without retrying`, async () => {
			let calls = 0;
			const diagnostics: provider.TranslationRequestDiagnostic[] = [];
			await assert.rejects(provider.generateTranslationBatch({ ...taskConnection, provider: id }, 'Translate', 'source', new AbortController().signal, async () => {
				calls++;
				const error = { code, message: 'translation-private-response-secret', type: 'invalid_request_error' };
				const frame = id === 'custom' ? { ...error, type: 'error', sequence_number: 1, param: null } : { error };
				return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
			}, { diagnostic: value => diagnostics.push(value) }), error => error instanceof Error && error.message === 'translation-' + expected);
			assert.equal(calls, 1);
			assert.equal(diagnostics[0].failure, 'translation-' + expected);
			assert.doesNotMatch(JSON.stringify(diagnostics), /private-response-secret/);
		});
	}
}

test('translation refines HTTP failures using bounded structured response codes and types', async () => {
	for (const [status, details, expected] of [
		[429, { code: 'insufficient_quota' }, 'quota'],
		[400, { type: 'authentication_error' }, 'authentication'],
		[503, { code: 'rate_limit_exceeded' }, 'rate-limit']
	] as const) {
		let calls = 0;
		await assert.rejects(provider.generateTranslationBatch(taskConnection, 'Translate', 'source', new AbortController().signal, async () => {
			calls++; return new Response(JSON.stringify({ error: { message: 'private-response', ...details } }), { status, headers: { 'Content-Type': 'application/json' } });
		}), error => error instanceof Error && error.message === 'translation-' + expected);
		assert.equal(calls, 1);
	}
});

test('translation reads response.failed structured error codes without trusting provider messages', async () => {
	await assert.rejects(provider.generateTranslationBatch({ ...taskConnection, provider: 'custom' }, 'Translate', 'source', new AbortController().signal, async () => new Response('data: ' + JSON.stringify({ type: 'response.failed', sequence_number: 1, response: { error: { code: 'insufficient_quota', message: 'translation-private-response-secret' } } }) + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } })), /translation-quota/);
});

test('translation parses only bounded fallback error bodies and keeps raw provider text private', async () => {
	for (const [padding, expected] of [['', 'authentication'], ['x'.repeat(17000), 'unavailable']] as const) {
		const diagnostics: provider.TranslationRequestDiagnostic[] = [];
		await assert.rejects(provider.generateTranslationBatch(taskConnection, 'Translate', 'source', new AbortController().signal, async () => new Response(JSON.stringify({ error: { code: 'invalid_api_key' }, padding }), { status: 503, headers: { 'Content-Type': 'application/json' } }), { diagnostic: value => diagnostics.push(value) }), error => error instanceof Error && error.message === 'translation-' + expected);
		assert.doesNotMatch(JSON.stringify(diagnostics), /invalid_api_key|padding|xxxxx/);
	}
});

test('translation response timeout aborts an unresponsive request', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const controller = new AbortController(); let requestSignal: AbortSignal | undefined;
	const pending = provider.generateTranslationBatch(taskConnection, 'Translate', 'source', controller.signal, async (_url, init) => {
		requestSignal = init?.signal as AbortSignal;
		return await new Promise<Response>((_resolve, reject) => { requestSignal!.addEventListener('abort', () => reject(requestSignal!.reason), { once: true }); });
	}, { responseTimeoutMs: 30, idleTimeoutMs: 20 });
	void pending.catch(() => {});
	try {
		await flush(); t.mock.timers.tick(31); await flush();
		assert.equal(requestSignal?.aborted, true);
		await assert.rejects(pending, /translation-response-timeout/);
	} finally { controller.abort(); await pending.catch(() => {}); }
});

test('translation stream timeout cancels a response that stalls after headers', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const controller = new AbortController(); let requestSignal: AbortSignal | undefined;
	const pending = provider.generateTranslationBatch(taskConnection, 'Translate', 'source', controller.signal, async (_url, init) => {
		requestSignal = init?.signal as AbortSignal;
		return new Response(new ReadableStream<Uint8Array>({ start(stream) { requestSignal!.addEventListener('abort', () => stream.error(requestSignal!.reason), { once: true }); } }), { headers: { 'Content-Type': 'text/event-stream' } });
	}, { responseTimeoutMs: 30, idleTimeoutMs: 20 });
	void pending.catch(() => {});
	try {
		await flush(); t.mock.timers.tick(21); await flush();
		assert.equal(requestSignal?.aborted, true);
		await assert.rejects(pending, /translation-stream-timeout/);
	} finally { controller.abort(); await pending.catch(() => {}); }
});

test('long statement runs at most two batches concurrently and accepts reordered IDs', async () => {
	assert.equal(translation.translationConcurrency, 2);
	let active = 0, maximum = 0, calls = 0;
	const finish: (() => void)[] = [], phases: string[] = [];
	const pending = translation.translateStatement(ticket(), taskConnection, new AbortController().signal, (_completed, _total, phase) => { if (phase) { phases.push(phase); } }, {
		generate: async (connection, _system, payload, signal) => {
			assert.ok(connection.parameters.maxOutputTokens! > 0 && connection.parameters.maxOutputTokens! <= 1000);
			signal.throwIfAborted(); active++; calls++; maximum = Math.max(maximum, active);
			return await new Promise<string>(resolve => finish.push(() => { active--; resolve(JSON.stringify({ parts: JSON.parse(payload).parts.reverse() })); }));
		}
	});
	await flush(); assert.equal(calls, 2);
	while (finish.length) { finish.pop()!(); await flush(); }
	const result = await pending;
	assert.ok(calls > 2); assert.equal(maximum, 2); assert.equal(active, 0);
	assert.equal(result.language, 'zh-CN'); assert.ok(phases.includes('validating'));
});

test('a failed parallel batch aborts its sibling and never starts remaining work', async () => {
	assert.equal(translation.translationConcurrency, 2);
	let calls = 0, siblingAborted = false;
	await assert.rejects(translation.translateStatement(ticket(), taskConnection, new AbortController().signal, () => {}, {
		generate: async (_connection, _system, _payload, signal) => {
			calls++;
			if (calls === 1) { await flush(); throw new Error('translation-invalid-output'); }
			return await new Promise<string>((_resolve, reject) => signal.addEventListener('abort', () => { siblingAborted = true; reject(signal.reason); }, { once: true }));
		}
	}), /translation-invalid-output/);
	assert.equal(calls, 2); assert.equal(siblingAborted, true);
});

test('user cancellation stops both batch requests without starting queued work', async () => {
	const controller = new AbortController(); let calls = 0, aborted = 0;
	const pending = translation.translateStatement(ticket(), taskConnection, controller.signal, () => {}, {
		generate: async (_connection, _system, _payload, signal) => {
			calls++;
			return await new Promise<string>((_resolve, reject) => signal.addEventListener('abort', () => { aborted++; reject(signal.reason); }, { once: true }));
		}
	});
	void pending.catch(() => {}); await flush(); controller.abort();
	await assert.rejects(pending, error => error instanceof Error && error.name === 'AbortError');
	assert.equal(calls, 2); assert.equal(aborted, 2);
});

test('translation diagnostics contain timing and usage without content or credentials', async () => {
	const diagnostics: provider.TranslationRequestDiagnostic[] = [], phases: string[] = [];
	await provider.generateTranslationBatch(taskConnection, 'private-prompt', 'private-source', new AbortController().signal, async () => completion('private-answer'), {
		diagnostic: event => diagnostics.push(event), onActivity: () => phases.push('receiving')
	});
	assert.equal(diagnostics.length, 1); assert.ok(diagnostics[0].elapsedMs >= 0);
	assert.ok(diagnostics[0].firstResponseMs! >= 0); assert.ok(diagnostics[0].firstTextMs! >= 0);
	assert.ok(phases.includes('receiving'));
	assert.doesNotMatch(JSON.stringify(diagnostics), /private-|fixture-key|fixture\.invalid/);
});

test('a provider cannot inject private text through a translation error prefix', async () => {
	const diagnostics: provider.TranslationRequestDiagnostic[] = [];
	await assert.rejects(provider.generateTranslationBatch(taskConnection, 'Translate', 'source', new AbortController().signal, async () => new Response(JSON.stringify({ error: { message: 'translation-private-response-secret' } }), { status: 401, headers: { 'Content-Type': 'application/json' } }), {
		diagnostic: event => diagnostics.push(event)
	}), /translation-authentication/);
	assert.doesNotMatch(JSON.stringify(diagnostics), /private-response-secret/);
});

test('model-default keeps the selected model reasoning options and unsupported thinking is explicit', async () => {
	const connection = { ...taskConnection, translationThinking: 'model-default' as const, modelSettings: { thinking: 'enabled' as const, effort: 'high' as const } };
	await provider.generateTranslationBatch(connection, 'Translate', 'source', new AbortController().signal, async (_url, init) => {
		const body = JSON.parse(String(init?.body)); assert.deepEqual(body.thinking, { type: 'enabled' }); assert.equal(body.reasoning_effort, 'high');
		return completion('translated');
	});
	await assert.rejects(provider.generateTranslationBatch(taskConnection, 'Translate', 'source', new AbortController().signal, async () => new Response(JSON.stringify({ error: { message: 'This model does not support thinking disabled' } }), { status: 400, headers: { 'Content-Type': 'application/json' } })), /translation-thinking-unsupported/);
});

test('translation uses a task-only request without tools and never accepts truncated output', async () => {
	assert.equal(typeof provider.generateTranslationBatch, 'function');
	const connection = { provider: 'ollama' as const, baseURL: 'http://localhost:11434/v1', model: 'fixture', parameters: {} };
	for (const finish of ['stop', 'length']) {
		const request: typeof fetch = async (_url, init) => {
			const body = JSON.parse(String(init?.body));
			assert.equal(body.tools, undefined); assert.equal(body.messages.length, 2);
			assert.equal(body.messages[0].content, 'Task system'); assert.equal(body.messages[1].content, 'Only this problem');
			return new Response('data: ' + JSON.stringify({ id: 'one', object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: { content: '{"parts":[]}' }, finish_reason: null }] }) + '\n\ndata: ' + JSON.stringify({ id: 'one', object: 'chat.completion.chunk', created: 0, model: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: finish }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
		};
		const result = provider.generateTranslationBatch(connection, 'Task system', 'Only this problem', new AbortController().signal, request);
		if (finish === 'length') { await assert.rejects(result, /translation-incomplete/); } else { assert.equal(await result, '{"parts":[]}'); }
	}
});

test('all five translation adapters use task input and custom credentials remain optional', async () => {
	for (const id of ['deepseek', 'bailian', 'moonshot', 'ollama', 'custom'] as ProviderId[]) {
		for (const apiKey of id === 'custom' ? [undefined, 'fixture-secret'] : ['fixture-secret']) {
			let calls = 0;
			const value = await provider.generateTranslationBatch({ provider: id, baseURL: 'https://fixture.invalid/v1', model: 'fixture', parameters: {}, apiKey }, 'Translation task', 'Only statement', new AbortController().signal, async (_url, init) => {
				calls++; const body = JSON.parse(String(init?.body)); assert.equal(body.tools, undefined);
				assert.equal(new Headers(init?.headers).get('authorization'), apiKey ? 'Bearer ' + apiKey : null);
				if (id === 'custom') { assert.equal(body.store, false); assert.equal(body.previous_response_id, undefined); return responsesStream('complete'); }
				assert.equal(body.messages.length, 2); return new Response('data: ' + JSON.stringify({ id: 'one', choices: [{ index: 0, delta: { content: 'complete' }, finish_reason: null }] }) + '\n\ndata: ' + JSON.stringify({ id: 'one', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
			});
			assert.equal(value, 'complete'); assert.equal(calls, 1);
		}
	}
});
