/* Copyright (c) BeCoder contributors. Licensed under MIT. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as provider from '../src/provider';
import { responsesStream } from './responsesFixture';
import type { ProviderId } from '../src/connection';
import * as translation from '../src/translation';
import { estimateTranslationTokens, prepareStatementTranslation, translationBatches, translationPayload } from '../src/translationContent';
import { translationSystemPrompt } from '../src/translationPrompts';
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

test('Microsoft dispatch bypasses model generation and retains complete statement validation', async () => {
	const base = ticket(), input = { ...base, source: { ...base.source, version: { ...base.source.version, sections: [{ format: 'markdown' as const, content: 'Return $k$ items.' }] } } };
	let calls = 0;
	const result = await translation.translateStatement(input, { provider: 'microsoft', baseURL: 'https://edge.microsoft.com/translate/translatetext', model: 'microsoft-translator', parameters: {} }, new AbortController().signal, () => {}, {
		generate: async () => { throw new Error('model-must-not-run'); },
		microsoft: { fetch: async (_url, init) => {
			calls++;
			assert.equal(new Headers(init?.headers).has('Authorization'), false);
			return Response.json((JSON.parse(init!.body as string) as string[]).map(text => ({ translations: [{ text, to: 'zh-Hans' }] })));
		} }
	});
	assert.equal(calls, 1);
	assert.equal(result.origin, 'translation');
	assert.equal(result.language, 'zh-CN');
	assert.ok(result.sections[0].content.includes('$k$'));
});

test('complete fenced JSON is accepted but malformed wrappers and extra prose remain rejected', async () => {
	const base = ticket(), input: StatementTranslationTicket = { ...base, source: { ...base.source, version: { ...base.source.version, sections: [{ format: 'markdown', content: 'Return the answer.' }] } } };
	for (const [before, after, accepted] of [['```json\n', '\n```', true], ['```\r\n', '\r\n```', true], ['Here is the translation:\n', '', false], ['```json\n', '', false]] as const) {
		const pending = translation.translateStatement(input, taskConnection, new AbortController().signal, () => {}, {
			generate: async (_connection, _system, payload) => before + JSON.stringify({ parts: JSON.parse(payload).parts }) + after
		});
		if (accepted) { assert.equal((await pending).language, 'zh-CN'); } else { await assert.rejects(pending, /translation-invalid-output/); }
	}
});

test('calendar dates keep protected days and retry only prose that introduced digits', async () => {
	const base = ticket(), input: StatementTranslationTicket = { ...base, source: { ...base.source, version: { ...base.source.version, sections: [{ format: 'html', content: '<p>December <var>1</var> through December <var>24</var></p><p>Keep closed.</p>' }] } } };
	let requests = 0, decisions = 0;
	const result = await translation.translateStatement(input, taskConnection, new AbortController().signal, () => {}, {
		retry: async () => { assert.equal(requests, 1); decisions++; return true; },
		generate: async (_connection, system, payload) => {
			const { parts, repair } = JSON.parse(payload);
			assert.match(system, /December.*十二月/);
			if (++requests === 2) {
				assert.equal(decisions, 1);
				assert.equal(parts.length, 1);
				assert.equal(repair.failures[0].partId, parts[0].id);
				assert.equal(repair.failures[0].numericReason, 'added-digits');
				assert.match(system, /added-digits.*words/);
			}
			return JSON.stringify({ parts: parts.map(({ id, text }: { id: string; text: string }) => ({ id, text: text.replaceAll('December ', repair ? '十二月' : '12月').replace(' through ', '日至') + (text.includes('December') ? '日' : '') })) });
		}
	});
	assert.equal(requests, 2);
	assert.equal(result.sections[0].content, '<p>十二月<var>1</var>日至十二月<var>24</var>日</p><p>Keep closed.</p>');
});

test('manual recovery waits for a user decision and regenerates only failed parts once', async () => {
	const base = ticket(), input: StatementTranslationTicket = { ...base, source: { ...base.source, version: { ...base.source.version, sections: [{ format: 'markdown', content: 'Return $k$ items.\n\nKeep their order.' }] } } };
	const payloads: { parts: { id: string; text: string }[]; repair?: { previous: string; failures: { code: string; issue: string; partId?: string }[] } }[] = [];
	let decide!: (retry: boolean) => void, decisions = 0;
	const options: translation.TranslationOptions & { retry(signal: AbortSignal): Promise<boolean> } = {
		retry: async () => { decisions++; return new Promise(resolve => { decide = resolve; }); },
		generate: async (_connection, _system, payload) => {
			const value = JSON.parse(payload); payloads.push(value);
			return JSON.stringify({ parts: value.parts.map((part: { id: string; text: string }) => ({ ...part, text: payloads.length === 1 && part.id === '2' ? part.text.replace(/__BC\d+__/, '') : part.text })) });
		}
	};
	const pending = translation.translateStatement(input, taskConnection, new AbortController().signal, () => {}, options);
	void pending.catch(() => {}); await flush();
	assert.equal(decisions, 1); assert.equal(payloads.length, 1, 'no automatic retry');
	decide(true);
	const result = await pending;
	assert.deepEqual(payloads[1].parts.map(part => part.id), ['2']);
	assert.equal(payloads[0].repair, undefined);
	assert.equal(payloads[1].repair?.failures[0].issue, 'missing-token');
	assert.equal(payloads[1].repair?.failures[0].partId, '2');
	assert.deepEqual(JSON.parse(payloads[1].repair!.previous).parts.map((part: { id: string }) => part.id), ['2'], 'already verified text is not replayed as failed output');
	assert.equal(decisions, 1); assert.ok(result.sections[0].content.includes('$k$'));
});

test('a recoverable content error lets siblings and remaining batches finish before requesting recovery', async () => {
	const controller = new AbortController();
	let calls = 0, decisions = 0, siblingSignal: AbortSignal | undefined, finishSibling!: () => void;
	const payloads: { parts: { id: string; text: string }[]; repair?: { previous: string; failures: { issue: string }[] } }[] = [];
	const pending = translation.translateStatement(ticket(), taskConnection, controller.signal, () => {}, {
		retry: async () => { decisions++; return true; },
		generate: async (_connection, _system, payload, signal) => {
			const value = JSON.parse(payload); payloads.push(value); calls++;
			if (calls === 1) { return 'invalid-json'; }
			if (calls === 2) {
				siblingSignal = signal;
				return new Promise<string>((resolve, reject) => {
					finishSibling = () => resolve(JSON.stringify({ parts: value.parts }));
					signal.addEventListener('abort', () => reject(signal.reason), { once: true });
				});
			}
			return JSON.stringify({ parts: value.parts });
		}
	});
	void pending.catch(() => {});
	try {
		await flush();
		assert.equal(siblingSignal?.aborted, false, 'a bad translation is not user cancellation');
		assert.ok(calls > 2, 'the worker continues independent batches after a content failure');
		assert.equal(decisions, 0, 'recovery does not race still-running sibling work');
		const completedRoundRequests = payloads.length;
		finishSibling();
		assert.equal((await pending).language, 'zh-CN');
		assert.equal(decisions, 1);
		assert.equal(payloads.length, completedRoundRequests + 1);
		assert.deepEqual(payloads.at(-1)!.parts.map(part => part.id), payloads[0].parts.map(part => part.id));
		assert.equal(payloads.at(-1)!.repair?.previous, 'invalid-json');
		assert.equal(payloads.at(-1)!.repair?.failures[0].issue, 'json');
	} finally { controller.abort(); await pending.catch(() => {}); }
});

test('oversized rejected output is omitted from a capacity-bounded correction request', async () => {
	const base = ticket(), input: StatementTranslationTicket = { ...base, source: { ...base.source, version: { ...base.source.version, sections: [{ format: 'markdown', content: 'Return $k$ items.' }] } } };
	const connection = { ...taskConnection, capabilities: { ...taskConnection.capabilities, maxInputTokens: 2500, contextWindow: 4500 } };
	let calls = 0;
	await translation.translateStatement(input, connection, new AbortController().signal, () => {}, {
		retry: async () => true,
		generate: async (_connection, _system, payload) => {
			const value = JSON.parse(payload); calls++;
			if (calls === 1) { return 'rejected '.repeat(3000); }
			assert.equal(value.repair.previous, '');
			assert.equal(value.repair.failures[0].issue, 'json');
			assert.ok(payload.length < 3000);
			return JSON.stringify({ parts: value.parts });
		}
	});
	assert.equal(calls, 2);
});

test('part validation failures retain independently completed batches for the one correction', async () => {
	const base = ticket(), input: StatementTranslationTicket = { ...base, source: { ...base.source, version: { ...base.source.version, sections: [{ format: 'markdown', content: Array.from({ length: 12 }, () => 'Find the smallest segment containing $x$. '.repeat(15)).join('\n\n') }] } } };
	const controller = new AbortController();
	const payloads: { parts: { id: string; text: string }[]; repair?: { previous: string; failures: { issue: string; partId?: string }[] } }[] = [];
	let failedId = '', finishSibling!: () => void, siblingSignal: AbortSignal | undefined, decisions = 0;
	const pending = translation.translateStatement(input, taskConnection, controller.signal, () => {}, {
		retry: async () => { decisions++; return true; },
		generate: async (_connection, _system, payload, signal) => {
			const value = JSON.parse(payload); payloads.push(value);
			if (payloads.length === 1) {
				failedId = value.parts.find((part: { text: string }) => /__BC(?:\d+_)*\d+__/.test(part.text)).id;
				return JSON.stringify({ parts: value.parts.map((part: { id: string; text: string }) => ({ ...part, text: part.id === failedId ? part.text.replace(/__BC(?:\d+_)*\d+__/, '') : part.text })) });
			}
			if (payloads.length === 2) {
				siblingSignal = signal;
				return new Promise<string>((resolve, reject) => {
					finishSibling = () => resolve(JSON.stringify({ parts: value.parts }));
					signal.addEventListener('abort', () => reject(signal.reason), { once: true });
				});
			}
			return JSON.stringify({ parts: value.parts });
		}
	});
	void pending.catch(() => {});
	try {
		await flush();
		assert.equal(siblingSignal?.aborted, false);
		assert.equal(decisions, 0);
		finishSibling();
		assert.equal((await pending).language, 'zh-CN');
		assert.equal(decisions, 1);
		assert.deepEqual(payloads.at(-1)!.parts.map(part => part.id), [failedId]);
		assert.deepEqual(payloads.at(-1)!.repair?.failures.map(failure => failure.partId), [failedId]);
		assert.equal(payloads.at(-1)!.repair?.failures[0].issue, 'missing-token');
	} finally { controller.abort(); await pending.catch(() => {}); }
});

test('a correction that cannot fit even its failure reasons sends no over-capacity request', async () => {
	const base = ticket(), input: StatementTranslationTicket = { ...base, source: { ...base.source, version: { ...base.source.version, sections: [{ format: 'markdown', content: Array.from({ length: 20 }, () => 'Keep $x$.').join('\n\n') }] } } };
	const prepared = prepareStatementTranslation(input.source, input.targetLanguage), batches = translationBatches(prepared, taskConnection);
	assert.equal(batches.length, 1);
	const maxInputTokens = estimateTranslationTokens(translationSystemPrompt + translationPayload(batches[0], input.source)) + 256;
	const connection = { ...taskConnection, capabilities: { ...taskConnection.capabilities, maxInputTokens, contextWindow: maxInputTokens + batches[0].maxOutputTokens + 256 } };
	let calls = 0, decisions = 0;
	await assert.rejects(translation.translateStatement(input, connection, new AbortController().signal, () => {}, {
		retry: async () => { decisions++; return true; },
		generate: async (_connection, _system, payload) => {
			calls++;
			return JSON.stringify({ parts: JSON.parse(payload).parts.map((part: { id: string; text: string }) => ({ ...part, text: part.text.replace(/__BC(?:\d+_)*\d+__/g, '') })) });
		}
	}), /translation-capacity/);
	assert.equal(calls, 1, 'the original request fits, but the correction must not exceed the same cap');
	assert.equal(decisions, 1);
});

test('a cancelled user-retry wait cannot start a request after a late click', async () => {
	const controller = new AbortController(); let calls = 0, decide!: (value: boolean) => void;
	const options: translation.TranslationOptions & { retry(signal: AbortSignal): Promise<boolean> } = {
		retry: async () => new Promise(resolve => { decide = resolve; }),
		generate: async () => { calls++; throw new Error('translation-invalid-output'); }
	};
	const pending = translation.translateStatement(ticket(), taskConnection, controller.signal, () => {}, options);
	void pending.catch(() => {}); await flush(); controller.abort();
	await assert.rejects(pending, error => error instanceof Error && error.name === 'AbortError');
	decide(true); await flush(); assert.equal(calls, 2, 'only the original parallel requests ran');
});

test('cancelling after malformed output keeps the parse diagnostic separate from the retry decision', async () => {
	const input = ticket(), controller = new AbortController(), gate = new translation.TranslationRetryGate(() => taskConnection);
	const diagnostics: translation.TranslationDiagnostic[] = [];
	let calls = 0;
	const pending = translation.translateStatement(input, taskConnection, controller.signal, () => {}, {
		diagnostic: event => diagnostics.push(event),
		generate: async () => { calls++; return 'invalid JSON'; },
		retry: signal => gate.wait(input.id, taskConnection, signal)
	});
	void pending.catch(() => {}); await flush();
	const initialCalls = calls;
	controller.abort(new Error('private cancellation reason'));
	await assert.rejects(pending, error => error === controller.signal.reason);
	gate.resume(input.id); await flush();
	assert.equal(calls, initialCalls);
	assert.deepEqual(diagnostics.slice(-2).map(event => [event.stage, event.failureStage, event.failure]), [
		['retry', 'parse', { code: 'translation-invalid-output', issue: 'json' }],
		['failed', 'retry', { code: 'cancelled' }]
	]);
	assert.doesNotMatch(JSON.stringify(diagnostics), /private cancellation reason/);
});

test('an abort error from the provider alone does not imply task cancellation', async () => {
	const diagnostics: translation.TranslationDiagnostic[] = [];
	await assert.rejects(translation.translateStatement(ticket(), taskConnection, new AbortController().signal, () => {}, {
		diagnostic: event => diagnostics.push(event),
		generate: async () => { throw new DOMException('aborted', 'AbortError'); }
	}), /translation-service-failed/);
	assert.deepEqual(diagnostics.at(-1)?.failure, { code: 'translation-service-failed' });
});

test('manual recovery is bounded and authentication failures never offer it', async () => {
	for (const code of ['translation-invalid-output', 'translation-authentication']) {
		let decisions = 0;
		const options: translation.TranslationOptions & { retry(signal: AbortSignal): Promise<boolean> } = {
			retry: async () => { decisions++; return true; }, generate: async () => { throw new Error(code); }
		};
		await assert.rejects(translation.translateStatement(ticket(), taskConnection, new AbortController().signal, () => {}, options), new RegExp(code));
		assert.equal(decisions, code === 'translation-invalid-output' ? 1 : 0);
	}
});

test('the retry gate rejects changed connections and ignores duplicate or cancelled clicks', async () => {
	for (const outcome of ['success', 'changed', 'cancelled', 'unavailable']) {
		let current = structuredClone(taskConnection);
		let unavailable = false;
		const gate = new translation.TranslationRetryGate(() => { if (unavailable) { throw new Error('translation-model-unavailable'); } return current; }), controller = new AbortController();
		const pending = gate.wait('one', taskConnection, controller.signal); void pending.catch(() => {});
		gate.resume('other');
		if (outcome === 'changed') { current = { ...current, apiKey: 'changed-key' }; }
		if (outcome === 'cancelled') { controller.abort(); }
		if (outcome === 'unavailable') { unavailable = true; }
		gate.resume('one'); gate.resume('one');
		if (outcome === 'success') { assert.equal(await pending, true); }
		if (outcome === 'changed' || outcome === 'unavailable') { await assert.rejects(pending, /translation-model-changed/); }
		if (outcome === 'cancelled') { await assert.rejects(pending, error => error instanceof Error && error.name === 'AbortError'); }
	}
});

test('the task deadline cancels an unanswered retry decision and discards retained parts', async context => {
	context.mock.timers.enable({ apis: ['setTimeout'] });
	let awaiting = false, calls = 0;
	const diagnostics: translation.TranslationDiagnostic[] = [];
	const pending = translation.translateStatement(ticket(), taskConnection, new AbortController().signal, () => {}, {
		diagnostic: event => diagnostics.push(event),
		generate: async () => { calls++; throw new Error('translation-invalid-output'); },
		retry: async () => { awaiting = true; return new Promise<boolean>(() => {}); }
	});
	void pending.catch(() => {}); await flush(); assert.equal(awaiting, true);
	context.mock.timers.tick(180000);
	await assert.rejects(pending, /translation-timeout/); assert.equal(calls, 2);
	assert.deepEqual(diagnostics.at(-1)?.failure, { code: 'translation-timeout' });
	assert.equal(diagnostics.at(-1)?.failureStage, 'retry');
});

test('retry validates the native task before requesting an obsolete source again', async () => {
	let current = true, calls = 0, checks = 0;
	const gate = new translation.TranslationRetryGate(() => taskConnection, async () => {
		checks++; if (!current) { throw new Error('statement-translation-owner'); }
	});
	const input = ticket(), controller = new AbortController();
	const pending = translation.translateStatement(input, taskConnection, controller.signal, () => {}, {
		generate: async () => { calls++; throw new Error('translation-invalid-output'); },
		retry: signal => gate.wait(input.id, taskConnection, signal)
	});
	void pending.catch(() => {}); await flush(); const initialCalls = calls;
	current = false; gate.resume(input.id); gate.resume(input.id);
	await assert.rejects(pending, /statement-translation-owner/);
	assert.equal(checks, 1); assert.equal(calls, initialCalls, 'a revoked native ticket never generates another batch');
});

test('cancellation during native retry validation cannot resume a task', async () => {
	let finish!: () => void, checks = 0;
	const gate = new translation.TranslationRetryGate(() => taskConnection, () => {
		checks++; return new Promise<void>(resolve => { finish = resolve; });
	});
	const controller = new AbortController(), pending = gate.wait('one', taskConnection, controller.signal);
	void pending.catch(() => {}); gate.resume('one'); gate.resume('one'); await flush();
	assert.equal(checks, 1); controller.abort();
	await assert.rejects(pending, error => error instanceof Error && error.name === 'AbortError');
	finish(); await flush();
});

test('a cancelled validation cannot remove a later wait for the same gate ID', async () => {
	const checks: (() => void)[] = [], firstController = new AbortController(), secondController = new AbortController();
	const gate = new translation.TranslationRetryGate(() => taskConnection, () => new Promise<void>(resolve => { checks.push(resolve); }));
	const first = gate.wait('one', taskConnection, firstController.signal); void first.catch(() => {});
	gate.resume('one'); await flush(); firstController.abort();
	await assert.rejects(first, error => error instanceof Error && error.name === 'AbortError');
	const second = gate.wait('one', taskConnection, secondController.signal); void second.catch(() => {});
	try {
		checks[0](); await flush(); gate.resume('one'); await flush();
		assert.equal(checks.length, 2, 'late cleanup belongs only to the cancelled wait');
		checks[1](); assert.equal(await second, true);
	} finally { secondController.abort(); await second.catch(() => {}); }
});

test('validation diagnostics locate missing protected content without logging source text', async () => {
	const base = ticket(), input: StatementTranslationTicket = { ...base, source: { ...base.source, version: { ...base.source.version, sections: [{ format: 'markdown', content: 'Return $private$ items.' }] } } };
	const diagnostics: translation.TranslationDiagnostic[] = [];
	await assert.rejects(translation.translateStatement(input, taskConnection, new AbortController().signal, () => {}, {
		diagnostic: event => diagnostics.push(event),
		generate: async (_connection, _system, payload) => JSON.stringify({ parts: JSON.parse(payload).parts.map((part: { id: string; text: string }) => ({ ...part, text: part.text.replace(/__BC\d+__/, '') })) })
	}), /translation-protected-content/);
	const failed = diagnostics.find(event => event.stage === 'failed') as translation.TranslationDiagnostic & { failure?: { code: string; issue: string; partId: string; expectedTokens: number; actualTokens: number } };
	assert.deepEqual(failed.failure, { code: 'translation-protected-content', issue: 'missing-token', partId: '2', expectedTokens: 1, actualTokens: 0, missingTokens: ['__BC0__'] });
	assert.doesNotMatch(JSON.stringify(diagnostics), /private|fixture-key|fixture\.invalid|Return/);
});

test('official DeepSeek translation uses JSON output and task-only sampling; compatible endpoints stay unchanged', async () => {
	for (const baseURL of ['https://api.deepseek.com', 'https://fixture.invalid/v1']) {
		const connection = { ...taskConnection, baseURL, model: 'deepseek-chat', parameters: { temperature: 1.8, topP: 0.8 } };
		const before = structuredClone(connection);
		await provider.generateTranslationBatch(connection, 'Return JSON', 'Source', new AbortController().signal, async (_url, init) => {
			const body = JSON.parse(String(init?.body));
			assert.deepEqual(body.response_format, baseURL.includes('api.deepseek.com') ? { type: 'json_object' } : undefined);
			assert.equal(body.temperature, baseURL.includes('api.deepseek.com') ? 0 : 1.8);
			return completion('{"parts":[]}');
		});
		assert.deepEqual(connection, before);
	}
});

test('translation finish diagnostics preserve usage and distinguish truncated empty and missing finish signals', async () => {
	for (const [finish, content, code] of [['length', 'partial', 'translation-truncated'], ['stop', '   ', 'translation-empty-response'], [undefined, '{"parts":[]}', 'translation-incomplete']] as const) {
		const diagnostics: provider.TranslationRequestDiagnostic[] = [];
		await assert.rejects(provider.generateTranslationBatch(taskConnection, 'Return JSON', 'Source', new AbortController().signal, async () => new Response(
			'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: finish ?? null }] , usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 } }) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } }
		), { diagnostic: event => diagnostics.push(event) }), new RegExp(code));
		assert.equal(diagnostics[0].inputTokens, 12); assert.equal(diagnostics[0].outputTokens, 7);
		assert.equal((diagnostics[0] as provider.TranslationRequestDiagnostic & { finishReason?: string }).finishReason, finish ?? 'other');
	}
});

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

test('a fatal provider failure aborts its sibling and never starts remaining work', async () => {
	assert.equal(translation.translationConcurrency, 2);
	let calls = 0, siblingAborted = false;
	await assert.rejects(translation.translateStatement(ticket(), taskConnection, new AbortController().signal, () => {}, {
		generate: async (_connection, _system, _payload, signal) => {
			calls++;
			if (calls === 1) { await flush(); throw new Error('translation-authentication'); }
			return await new Promise<string>((_resolve, reject) => signal.addEventListener('abort', () => { siblingAborted = true; reject(signal.reason); }, { once: true }));
		}
	}), /translation-authentication/);
	assert.equal(calls, 2); assert.equal(siblingAborted, true);
});

test('a failed request stops a sibling completing in the same turn from starting another batch', async () => {
	const controller = new AbortController();
	let calls = 0, rejectFirst!: () => void, finishSibling!: () => void;
	const pending = translation.translateStatement(ticket(), taskConnection, controller.signal, () => {}, {
		generate: async (_connection, _system, payload, signal) => {
			calls++;
			if (calls === 1) { return new Promise<string>((_resolve, reject) => { rejectFirst = () => reject(new Error('translation-authentication')); }); }
			if (calls === 2) { return new Promise<string>(resolve => { finishSibling = () => resolve(JSON.stringify({ parts: JSON.parse(payload).parts })); }); }
			return new Promise<string>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
		}
	});
	void pending.catch(() => {});
	try {
		await flush(); assert.equal(calls, 2);
		rejectFirst(); finishSibling();
		await assert.rejects(pending, /translation-authentication/);
		assert.equal(calls, 2, 'the rejected request must abort the round before a sibling takes the next batch');
	} finally { controller.abort(); await pending.catch(() => {}); }
});

test('user cancellation stops both batch requests without starting queued work', async () => {
	const controller = new AbortController(); let calls = 0, aborted = 0;
	const diagnostics: translation.TranslationDiagnostic[] = [];
	const pending = translation.translateStatement(ticket(), taskConnection, controller.signal, () => {}, {
		diagnostic: event => diagnostics.push(event),
		generate: async (_connection, _system, _payload, signal) => {
			calls++;
			return await new Promise<string>((_resolve, reject) => signal.addEventListener('abort', () => { aborted++; reject(signal.reason); }, { once: true }));
		}
	});
	void pending.catch(() => {}); await flush(); controller.abort();
	await assert.rejects(pending, error => error instanceof Error && error.name === 'AbortError');
	assert.equal(calls, 2); assert.equal(aborted, 2);
	assert.deepEqual(diagnostics.at(-1)?.failure, { code: 'cancelled' });
	assert.equal(diagnostics.at(-1)?.failureStage, 'request');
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
		if (finish === 'length') { await assert.rejects(result, /translation-truncated/); } else { assert.equal(await result, '{"parts":[]}'); }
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
