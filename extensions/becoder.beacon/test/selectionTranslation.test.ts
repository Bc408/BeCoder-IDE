/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TranslationConnection } from '../src/connection';
import { classifySelection, translateSelection } from '../src/selectionTranslation';

const microsoft: TranslationConnection = { provider: 'microsoft', baseURL: 'https://ignored.invalid', model: 'microsoft-translator', parameters: {} };
const model = {
	provider: 'deepseek' as const, baseURL: 'https://fixture.invalid/v1', model: 'fixture', parameters: { maxOutputTokens: 1024 }, apiKey: 'fixture-key',
	modelSettings: { thinking: 'enabled' as const, effort: 'high' as const }, translationThinking: 'disabled' as const
};
const signal = new AbortController().signal;

function completion(content: string): Response {
	const chunk = (delta: { content?: string }, finish: string | null) => 'data: ' + JSON.stringify({ id: 'fixture', choices: [{ index: 0, delta, finish_reason: finish }] }) + '\n\n';
	return new Response(chunk({ content }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
}

test('only a whole English word inside matched wrappers is looked up; preserve the exact selection', () => {
	for (const raw of ['graph', ' “Graph”\r\n', '（ GRAPH ）', '「graph」', "'graph'"]) {
		assert.deepEqual(classifySelection(raw), { raw, word: 'graph' });
	}
	for (const raw of ['', '\t', 'a graph', 'graph\nedge', 'max_flow', 'getValue', 'getValue()', 'A42', 'a[i]', 'x', 'x+y', '$x$', '`graph`', '“graph)', '图', 'グラフ', 'café', 'https://example.org/graph', 'graph.io', 'a@graph.org']) {
		assert.deepEqual(classifySelection(raw), { raw });
	}
});

test('translatePlain bypasses lookup even for a single word and selects the target from prose alone', async () => {
	for (const [text, to, result] of [
		['graph', 'zh-Hans', '图'], ['中文句子', 'en', 'Chinese sentence'], ['繁體中文', 'en', 'Traditional Chinese'],
		['最短経路を求める', 'zh-Hans', '求最短路径'], ['간선의 수', 'zh-Hans', '边数'], ['найти путь', 'zh-Hans', '找到路径'], ['un graphe', 'zh-Hans', '一张图']
	]) {
		let endpoint!: URL, sent: unknown;
		const translated = await translateSelection(text, microsoft, signal, async (url, init) => {
			endpoint = new URL(String(url)); sent = JSON.parse(String(init?.body));
			return Response.json([{ translations: [{ text: result, to }] }]);
		});
		assert.equal(translated, result); assert.deepEqual(sent, [text]);
		assert.equal(endpoint.searchParams.get('to'), to);
		if (to === 'zh-Hans') { assert.notEqual(endpoint.searchParams.get('from'), 'en'); }
	}
});

test('rendered formula selections retain a single width, intentional repeated digits and paragraph boundaries', async () => {
	const source = 'Width \\(8\\) and \\(a_i^2\\); 8 8.\n\nNext paragraph.';
	const output = await translateSelection(source, microsoft, signal, async (_url, init) => {
		const parts: string[] = JSON.parse(String(init?.body));
		assert.doesNotMatch(parts.join(''), /8|a_i/);
		return Response.json(parts.map(text => ({ translations: [{ text: text.replace('Width', '宽度'), to: 'zh-Hans' }] })));
	});
	assert.equal(output, source.replace('Width', '宽度'));
});

test('Microsoft keeps code, math, literal tokens, identifiers, URLs, numeric signs and CRLF local', async () => {
	const text = '  Return `中文 private()` and $a+b$ for -2.5e+7.\r\nUse max_flow getValue() a[i] __BC0__ https://example.org/path\n```cpp\r\nint secret = 1;\r\n```\n';
	let sent: unknown, endpoint!: URL, options: RequestInit | undefined;
	const result = await translateSelection(text, microsoft, signal, async (url, init) => {
		endpoint = new URL(String(url)); options = init; sent = JSON.parse(String(init?.body));
		return Response.json(['返回', '和', '对于', '使用'].map(text => ({ translations: [{ text, to: 'zh-Hans' }] })));
	});
	assert.deepEqual(sent, ['Return', 'and', 'for', 'Use']);
	assert.equal(endpoint.origin + endpoint.pathname, 'https://edge.microsoft.com/translate/translatetext');
	assert.equal(options?.credentials, 'omit'); assert.equal(options?.redirect, 'error');
	assert.deepEqual(options?.headers, { 'Content-Type': 'application/json' });
	assert.equal(result, text.replace('Return', '返回').replace('and', '和').replace('for', '对于').replace('Use', '使用'));
});

test('model receives only masked selection and translation instructions, with the configured thinking policy', async () => {
	for (const translationThinking of ['disabled', 'model-default'] as const) {
		const connection = { ...model, translationThinking }, before = structuredClone(connection);
		const text = '\t计算 `private()` 和 \\(x^2\\) 的和。\r\n保留 -42。  ';
		let body!: { messages: { role: string; content: string }[]; tools?: unknown; thinking: unknown; max_tokens: number };
		const result = await translateSelection(text, connection, signal, async (_url, init) => {
			body = JSON.parse(String(init?.body));
			const { parts } = JSON.parse(body.messages[1].content);
			parts[0].text = parts[0].text.replace('计算', 'Compute').replace('和', 'and').replace('的和。', 'sum.').replace('保留', 'Keep').replace('。', '.');
			return completion(JSON.stringify({ parts }));
		});
		assert.deepEqual(body.messages.map(message => message.role), ['system', 'user']);
		assert.equal(body.tools, undefined); assert.ok(body.max_tokens <= 1024);
		assert.deepEqual(body.thinking, { type: translationThinking === 'disabled' ? 'disabled' : 'enabled' });
		const payload = JSON.parse(body.messages[1].content);
		assert.equal(payload.to, 'en'); assert.deepEqual(Object.keys(payload).sort(), ['parts', 'to']);
		assert.doesNotMatch(body.messages[1].content, /private|x\^2|-42|fixture-key/);
		assert.equal(result, '\tCompute `private()` and \\(x^2\\) sum.\r\nKeep -42.  ');
		assert.deepEqual(connection, before);
	}
});

test('model uses the original connection and restores literal placeholder-like source text exactly once', async () => {
	const snapshot = structuredClone(model);
	let sent!: { model: string; messages: { content: string }[] };
	const task = translateSelection('Return __BC0__ and `中文注释`', snapshot, signal, async (_url, init) => {
		sent = JSON.parse(String(init?.body));
		const { parts } = JSON.parse(sent.messages[1].content);
		parts[0].text = parts[0].text.replace('Return', '返回').replace('and', '和');
		return completion(JSON.stringify({ parts }));
	});
	snapshot.model = 'changed'; snapshot.parameters.maxOutputTokens = 1;
	assert.equal(await task, '返回 __BC0__ 和 `中文注释`');
	assert.equal(sent.model, model.model);
	assert.equal(JSON.parse(sent.messages[1].content).to, 'zh-CN');
	assert.doesNotMatch(sent.messages[1].content, /__BC0__|中文注释/);
});

test('plain selections cannot swap the endpoints of a range or move code across a line break', async () => {
	for (const [source, reply] of [['From 3 to 9', '从 __BC1__ 到 __BC0__'], ['Run `code()`\nNext', '运行 __BC1____BC0__ 下一步']]) {
		await assert.rejects(translateSelection(source, model, signal, async () => completion(JSON.stringify({ parts: [{ id: '1', text: reply }] }))), /translation-protected-content:token-order/);
	}
});

test('model rejects missing, duplicated, invented or altered protected content without retry', async () => {
	for (const text of ['丢失', '重复 __BC0__ __BC0__', '未知 __BC1__', '改为 -__BC0__', '新增 8 __BC0__']) {
		let calls = 0;
		await assert.rejects(translateSelection('Return 42', model, signal, async () => {
			calls++; return completion(JSON.stringify({ parts: [{ id: '1', text }] }));
		}), /translation-protected-content/);
		assert.equal(calls, 1);
	}
});

test('model cannot split a bare fractional bound or change a sign at either edge of a formula', async () => {
	for (const [source, reply] of [
		['Check n <= 2.5', '检查 __BC0__ 或 __BC1__'], ['Check n + 1', '检查 -__BC0__'],
		['Check n + 1', '检查 __BC0__+'], ['Check n + 1', '检查 − __BC0__'],
		['Check n + 1', '检查 .__BC0__'], ['Check n + 1', '检查 __BC0__ %'],
		['Check n <= 1.25e-4', '检查 __BC0__ 或 __BC1__'],
		['Check 1 ≤ n ≤ 100', '检查 __BC0__ ≥ __BC1__'], ['Check 10^5', '检查 __BC0__ + __BC1__'],
		['Check 2 * n + 1', '检查 __BC0__+'], ['Check 10^5', '检查 -__BC0__']
	]) {
		await assert.rejects(translateSelection(source, model, signal, async () => completion(JSON.stringify({ parts: [{ id: '1', text: reply }] }))), /translation-protected-content/, reply);
	}
});

test('model rejects malformed output and enforces the input/output budget before sending', async () => {
	let calls = 0;
	const request = async () => { calls++; return completion('not JSON'); };
	await assert.rejects(translateSelection('find a path', model, signal, request), /translation-invalid-output/);
	await assert.rejects(translateSelection('find a path', { ...model, parameters: { maxOutputTokens: 1 } }, signal, request), /translation-capacity/);
	assert.equal(calls, 1);
});

test('Microsoft rejects wrong language, bad numeric output and transport failures without fallback', async () => {
	for (const [response, reason] of [
		[Response.json([{ translations: [{ text: '返回', to: 'en' }] }]), /translation-invalid-output/],
		[Response.json([{ translations: [{ text: '返回 7', to: 'zh-Hans' }] }]), /translation-protected-content/],
		[new Response(null, { status: 429 }), /translation-rate-limit/]
	] as const) {
		let calls = 0;
		await assert.rejects(translateSelection('Return 42', microsoft, signal, async () => { calls++; return response; }), reason);
		assert.equal(calls, 1);
	}
});

for (const connection of [microsoft, model]) {
	test(`${connection.provider}: C++ function definitions and statements without delimiters never leave the host`, async () => {
		let calls = 0;
		const request = async () => { calls++; throw new Error('unexpected-request'); };
		for (const code of ['int main() { return 0; }', 'long long f(int n) {\n  if (n) { return n % 5; }\n  return 0;\n}', 'return answer;', 'answer %= divisor;']) {
			assert.equal(await translateSelection(code, connection, signal, request), code);
		}
		assert.equal(calls, 0);
	});

	test(`${connection.provider}: only prose is sent next to a complete code or arithmetic atom`, async () => {
		for (const atom of ['int main() { return 0; }', 'n % m', 'n <= 2.5', 'n <= .5', 'n <= 2.5e-7', 'n >= -1.2E+8', 'n + 1', '1 ≤ n ≤ 100', '1 <= n <= 10^5', '10^5', '2 * n + 1', '-2 ≤ n ≤ 2']) {
			let sent: unknown;
			const translated = await translateSelection(`Print ${atom}.`, connection, signal, async (_url, init) => {
				const body = JSON.parse(String(init?.body));
				if (connection.provider === 'microsoft') {
					sent = body;
					return Response.json(body.map(() => ({ translations: [{ text: '输出', to: 'zh-Hans' }] })));
				}
				const { parts } = JSON.parse(body.messages[1].content);
				sent = parts[0].text;
				return completion(JSON.stringify({ parts: [{ id: '1', text: parts[0].text.replace('Print', '输出') }] }));
			});
			assert.deepEqual(sent, connection.provider === 'microsoft' ? ['Print'] : 'Print __BC0__.', atom);
			assert.equal(translated, `输出 ${atom}.`);
		}
	});

	test(`${connection.provider}: copied C++ lines and bare expressions stay local without Markdown`, async () => {
		let calls = 0;
		const code = 'int answer = 42;\r\nstd::cout << answer << std::endl;\r\nx + y ≤ 10^5\na[i] max_flow getValue() i++';
		const request = async () => { calls++; throw new Error('unexpected-request'); };
		assert.equal(await translateSelection(code, connection, signal, request), code);
		assert.equal(calls, 0);
	});

	test(`${connection.provider}: empty, protected-only and pre-cancelled selections never send`, async () => {
		let calls = 0;
		const request = async () => { calls++; throw new Error('unexpected-request'); };
		await assert.rejects(translateSelection('  ', connection, signal, request), /translation-invalid-source/);
		const literal = '`only code` $x+y$ 1.5e-6\n__BC0__';
		assert.equal(await translateSelection(literal, connection, signal, request), literal);
		await assert.rejects(translateSelection('hello', connection, AbortSignal.abort(), request), { name: 'AbortError' });
		assert.equal(calls, 0);
	});

	test(`${connection.provider}: cancellation invalidates an in-flight request even if fetch ignores abort`, async () => {
		const controller = new AbortController();
		let started = false;
		const task = translateSelection('find a path', connection, controller.signal, async () => {
			started = true; controller.abort(); return new Promise<Response>(() => {});
		});
		await assert.rejects(task, { name: 'AbortError' });
		assert.equal(started, true);
	});
}
