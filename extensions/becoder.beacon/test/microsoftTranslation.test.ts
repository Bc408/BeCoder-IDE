/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StatementTranslationTicket } from 'becoder-oj-connect';
import { translateMicrosoftStatement, type MicrosoftTranslationDiagnostic } from '../src/microsoftTranslation';

const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const ticket = (content = 'Add $a+b$ and 2 integers. Keep `value = 3;` unchanged.', count = 1): StatementTranslationTicket => ({
	id: 'synthetic-ticket', targetLanguage: 'zh-CN', source: {
		ref: { site: 'codeforces', nativeId: '4/A', url: 'https://codeforces.com/contest/4/problem/A' },
		version: { language: 'en', origin: 'site', title: 'Addition', sections: [{ format: 'markdown', content: Array.from({ length: count }, () => content).join('\n\n') }] },
		samples: [{ input: 'private sample 1\r\n', output: 'private sample 2\n' }], limits: [{ label: 'Private limit', value: '1s' }], interactive: false
	}
});
const inputTexts = (init?: RequestInit): string[] => JSON.parse(String(init?.body));
const response = (texts: readonly string[], to = 'zh-Hans') => Response.json(texts.map(text => ({ translations: [{ text, to }] })));
const identityFetch: typeof fetch = async (_url, init) => response(inputTexts(init));

test('synthetic full flow sends only prose runs and keeps protected atoms entirely on the host', async () => {
	const input = ticket(), snapshot = structuredClone(input), requests: string[][] = [], diagnostics: MicrosoftTranslationDiagnostic[] = [];
	const result = await translateMicrosoftStatement(input, new AbortController().signal, () => {}, {
		fetch: async (url, init) => {
			assert.equal(String(url), 'https://edge.microsoft.com/translate/translatetext?from=en&to=zh-Hans&isEnterpriseClient=false');
			assert.equal(init?.method, 'POST'); assert.equal(init?.credentials, 'omit'); assert.equal(init?.redirect, 'error');
			assert.deepEqual(init?.headers, { 'Content-Type': 'application/json' });
			const texts = inputTexts(init); requests.push(texts);
			assert.ok(texts.every(text => !/__BC|\d|<span/.test(text)));
			assert.doesNotMatch(String(init?.body), /private|\$a\+b\$|value = 3|codeforces|synthetic-ticket/);
			return response(texts.map(text => text.replace('Addition', '加法').replace('Add', '加上').replace('and', '和').replace('integers. Keep', '个整数。保留').replace('unchanged', '不变')));
		}, diagnostic: value => diagnostics.push(value)
	});
	assert.deepEqual(result, { language: 'zh-CN', origin: 'translation', title: '加法', sections: [{ format: 'markdown', content: '加上 $a+b$ 和 2 个整数。保留 `value = 3;` 不变\\.' }] });
	assert.deepEqual(input, snapshot); assert.equal(requests.length, 1);
	assert.equal(diagnostics.at(-1)?.stage, 'validated');
	assert.doesNotMatch(JSON.stringify(diagnostics), /private|Addition|codeforces|https:|__BC|value =/);
});

test('Chinese to English maps the exact service language and preserves namespaced source markers', async () => {
	const base = ticket('返回 __BC0__ 和 2 个数。'), input: StatementTranslationTicket = { ...base, targetLanguage: 'en', source: { ...base.source, version: { ...base.source.version, title: '加法', language: 'zh-CN' } } };
	const result = await translateMicrosoftStatement(input, new AbortController().signal, () => {}, {
		fetch: async (url, init) => {
			assert.equal(String(url), 'https://edge.microsoft.com/translate/translatetext?from=zh-Hans&to=en&isEnterpriseClient=false');
			assert.ok(inputTexts(init).every(text => !/__BC|\d/.test(text)));
			return response(inputTexts(init).map(text => text.replace('加法', 'Addition').replace('返回', 'Return').replace('和', 'and').replace('个数', 'numbers')), 'en');
		}
	});
	assert.equal(result.language, 'en'); assert.equal(result.sections[0].content, 'Return __BC0__ and 2 numbers。');
});

test('Chinese to English preserves translated word boundaries beside formulas and numbers', async () => {
	for (const format of ['markdown', 'html'] as const) {
		const base = ticket(), input: StatementTranslationTicket = { ...base, targetLanguage: 'en', source: { ...base.source, version: { ...base.source.version, language: 'zh-CN', title: '求值', sections: [{ format, content: format === 'markdown' ? '返回$x$的值和2个数。' : '<p>返回<var>x</var>的值和2个数。</p>' }] } } };
		const text: Record<string, string> = { '求值': 'Evaluation', '返回': 'Return ', '的值和': ' value and ', '个数': ' numbers' };
		const result = await translateMicrosoftStatement(input, new AbortController().signal, () => {}, {
			fetch: async (_url, init) => response(inputTexts(init).map(value => text[value] ?? value), 'en')
		});
		assert.equal(result.sections[0].content, format === 'markdown' ? 'Return $x$ value and 2 numbers。' : '<p>Return <var>x</var> value and 2 numbers。</p>');
	}
});

test('prose escapes round trip while source HTML code formulas links and attributes remain immutable', async () => {
	const base = ticket(), input: StatementTranslationTicket = { ...base, source: { ...base.source, version: { ...base.source.version, sections: [{ format: 'html', content: '<p>Read a &lt; b &amp; c &gt; d and <strong>the answer</strong> with <var>x</var>.</p><pre>cout &lt;&lt; 42;</pre>' }] } } };
	const result = await translateMicrosoftStatement(input, new AbortController().signal, () => {}, {
		fetch: async (_url, init) => response(inputTexts(init).map(text => text.replace('Read', '阅读').replace('the answer', '答案').replace('with', '使用')))
	});
	assert.equal(result.sections[0].content, '<p>阅读 a &lt; b &amp; c &gt; d and <strong>答案</strong> 使用 <var>x</var>.</p><pre>cout &lt;&lt; 42;</pre>');
});

test('malformed protocol and protected markers are rejected without retries or source mutation', async () => {
	const malformed: ((texts: string[]) => Response)[] = [
		() => Response.json([]), texts => response([...texts, 'extra']), texts => response(texts, 'en'),
		texts => Response.json(texts.map(text => ({ translations: [{ text, to: 'zh-Hans' }, { text, to: 'zh-Hans' }] }))),
		texts => response(texts.map(() => '')), () => new Response('{invalid-json'),
		texts => response(texts.map(text => text + '__BC999__')),
		texts => response(texts.map(text => text + '__BC0____BC0__')),
		texts => response(texts.map(text => text + ' 17'))
	];
	for (const makeResponse of malformed) {
		const input = ticket(), snapshot = structuredClone(input); let requests = 0;
		await assert.rejects(translateMicrosoftStatement(input, new AbortController().signal, () => {}, { fetch: async (_url, init) => { requests++; return makeResponse(inputTexts(init)); } }), /translation-(invalid-output|invalid-structure|protected-content|empty-response)/);
		assert.equal(requests, 1); assert.deepEqual(input, snapshot);
	}
});

test('rich HTML paragraphs translate only prose and preserve host-owned inline atom positions', async () => {
	const base = ticket(), input: StatementTranslationTicket = { ...base, source: { ...base.source, version: { ...base.source.version, sections: [{ format: 'html', content: '<p>The longest sequence of <var>a_i</var> is an increasing sequence of indices <var>i_1, i_2</var> such that <var>a_1 &lt; a_2</var>. Read <strong>the answer</strong>.</p>' }] } } };
	const result = await translateMicrosoftStatement(input, new AbortController().signal, () => {}, {
		fetch: async (_url, init) => {
			const texts = inputTexts(init); assert.ok(texts.every(text => !/[<>]/.test(text)));
			return response(texts.map(text => text.replace('The longest sequence of', '最长序列').replace('is an increasing sequence of indices', '是递增下标序列').replace('such that', '满足').replace('Read', '阅读').replace('the answer', '答案')));
		}
	});
	assert.equal(result.sections[0].content, '<p>最长序列 <var>a_i</var> 是递增下标序列 <var>i_1, i_2</var> 满足 <var>a_1 &lt; a_2</var>. 阅读 <strong>答案</strong>.</p>');
});

test('plain angle brackets ampersands and source entities retain the owning serializer semantics', async () => {
	const input = ticket('Read a < b & c > d and &lt; text.');
	const result = await translateMicrosoftStatement(input, new AbortController().signal, () => {}, {
		fetch: async (_url, init) => {
			const texts = inputTexts(init); assert.ok(texts.some(text => text.includes('a < b & c > d')));
			assert.ok(texts.every(text => !text.includes('&lt;')));
			return response(texts.map(text => text.replace('Read ', '阅读 ')));
		}
	});
	assert.equal(result.sections[0].content, '阅读 a \\< b &amp; c \\> d and &lt; text\\.');
});

test('prose separating numeric atoms cannot be dropped or reduced to punctuation', async () => {
	for (const invalid of ['', ' \t ', '。']) {
		await assert.rejects(translateMicrosoftStatement(ticket('Read 1 and 2 values.'), new AbortController().signal, () => {}, {
			fetch: async (_url, init) => response(inputTexts(init).map(text => text === 'and' ? invalid : text))
		}), /translation-(empty-response|missing-prose)/);
	}
});

test('Microsoft normalizes only matching English months and counts within each prose run', async () => {
	const base = ticket(), input: StatementTranslationTicket = { ...base, source: { ...base.source, version: { ...base.source.version, sections: [{ format: 'html', content: '<p>One door from December <var>1</var> through December <var>24</var></p><p>Four doors remain.</p>' }] } } };
	const run = (month: string, count: string) => translateMicrosoftStatement(input, new AbortController().signal, () => {}, {
		fetch: async (_url, init) => response(inputTexts(init).map(text => text.replace('One door from December', '1扇门从' + month).replace('through December', '到12月').replace('Four doors remain', '还剩' + count)))
	});
	assert.equal((await run('12月', '4扇门')).sections[0].content, '<p>一扇门从十二月 <var>1</var> 到十二月 <var>24</var></p><p>还剩四扇门.</p>');
	for (const month of ['11月', '12月12月', '-12月', '1.12月', '12个', '12月5日']) {
		await assert.rejects(run(month, '4扇门'), /translation-protected-content:numeric/);
	}
	await assert.rejects(run('12月', '5扇门'), /translation-protected-content:numeric/);
});

test('prose-run responses cannot introduce digits or replace immutable source signs', async () => {
	await assert.rejects(translateMicrosoftStatement(ticket('Read at most one item from -2 to +3.'), new AbortController().signal, () => {}, {
		fetch: async (_url, init) => response(inputTexts(init).map(text => text.replace('one', '1')))
	}), /translation-protected-content:numeric/);
	const input = ticket('Read -2, +3 and $x-y$; then finish.'), result = await translateMicrosoftStatement(input, new AbortController().signal, () => {}, { fetch: identityFetch });
	assert.equal(result.sections[0].content, 'Read -2, +3 and $x-y$; then finish\\.');
});

test('Microsoft translation keeps Unicode decimal numbers out of prose requests', async () => {
	const requests: string[] = [];
	const result = await translateMicrosoftStatement(ticket('Read １２ and 𝟙 values'), new AbortController().signal, () => {}, {
		fetch: async (_url, init) => {
			const texts = inputTexts(init);
			requests.push(...texts);
			return response(texts.map(text => text.replace('Read', '读取').replace('and', '和').replace('values', '个值')));
		}
	});
	assert.deepEqual(requests, ['Addition', 'Read', 'and', 'values']);
	assert.equal(result.sections[0].content, '读取 １２ 和 𝟙 个值');
});

test('a trailing Unicode combining mark stays with its translated source letter', async () => {
	const result = await translateMicrosoftStatement(ticket('Read Cafe\u0301.'), new AbortController().signal, () => {}, {
		fetch: async (_url, init) => response(inputTexts(init).map(text => {
			if (!text.startsWith('Read ')) { return text; }
			assert.equal(text, 'Read Cafe\u0301'); return '阅读咖啡馆';
		}))
	});
	assert.equal(result.sections[0].content, '阅读咖啡馆\\.');
});

test('a completed sibling batch never publishes a partial document after another batch fails', async () => {
	const input = ticket('Read the next item.', 40), snapshot = structuredClone(input), diagnostics: MicrosoftTranslationDiagnostic[] = []; let calls = 0, published = false;
	const pending = translateMicrosoftStatement(input, new AbortController().signal, () => {}, {
		fetch: async (_url, init) => ++calls === 1 ? response(inputTexts(init)) : Response.json([]), diagnostic: value => diagnostics.push(value)
	}).then(result => { published = true; return result; });
	await assert.rejects(pending, /translation-invalid-output/);
	assert.equal(published, false); assert.equal(calls, 2); assert.deepEqual(input, snapshot);
	assert.equal(diagnostics.some(value => value.stage === 'validated'), false);
});

test('HTTP authentication rate capacity request and service failures have stable codes and no retry', async () => {
	for (const [status, code] of [[401, 'authentication'], [403, 'authentication'], [402, 'quota'], [429, 'rate-limit'], [413, 'capacity'], [400, 'request-rejected'], [503, 'unavailable']] as const) {
		let calls = 0;
		await assert.rejects(translateMicrosoftStatement(ticket(), new AbortController().signal, () => {}, { fetch: async () => { calls++; return new Response('private service details', { status }); } }), new RegExp('^Error: translation-' + code + '$'));
		assert.equal(calls, 1);
	}
	await assert.rejects(translateMicrosoftStatement(ticket(), new AbortController().signal, () => {}, { fetch: async () => { throw new TypeError('private endpoint/network text'); } }), /^Error: translation-network$/);
});

test('pre-cancelled and in-flight cancellation abort immediately even when a fetch ignores its signal', async () => {
	const before = new AbortController(); before.abort(); let calls = 0;
	await assert.rejects(translateMicrosoftStatement(ticket(), before.signal, () => {}, { fetch: async () => { calls++; return response([]); } }), { name: 'AbortError' }); assert.equal(calls, 0);
	const during = new AbortController(); let requestSignal: AbortSignal | undefined;
	const pending = translateMicrosoftStatement(ticket(), during.signal, () => {}, { fetch: async (_url, init) => { requestSignal = init?.signal ?? undefined; return new Promise<Response>(() => {}); } });
	void pending.catch(() => {}); await flush(); during.abort();
	await assert.rejects(pending, { name: 'AbortError' }); assert.equal(requestSignal?.aborted, true);
});

test('a failed request aborts its concurrent sibling and does not start queued batches', async () => {
	let calls = 0, siblingSignal: AbortSignal | undefined;
	await assert.rejects(translateMicrosoftStatement(ticket('Read the next item.', 100), new AbortController().signal, () => {}, {
		fetch: async (_url, init) => {
			if (++calls === 1) { await flush(); return new Response('', { status: 429 }); }
			siblingSignal = init?.signal ?? undefined; return new Promise<Response>(() => {});
		}
	}), /translation-rate-limit/);
	assert.equal(calls, 2); assert.equal(siblingSignal?.aborted, true);
});

test('an invalid response stops a completed sibling from dispatching the next batch', async () => {
	for (const failure of ['format', 'prose'] as const) {
		let calls = 0, total = 0;
		await assert.rejects(translateMicrosoftStatement(ticket('Read the next item.', 100), new AbortController().signal, (_completed, count) => { total = count; }, {
			fetch: async (_url, init) => {
				const texts = inputTexts(init);
				if (++calls === 1) { return failure === 'format' ? Response.json([]) : response(texts.map(() => '。')); }
				return response(texts);
			}
		}), failure === 'format' ? /translation-invalid-output/ : /translation-missing-prose/);
		assert.ok(total > 2, 'The fixture includes batches beyond the initial concurrent requests.');
		assert.equal(calls, 2, failure + ' failure must stop before a third batch is sent.');
	}
});

test('cancelling a sibling body read leaves no unhandled rejection', async () => {
	for (const chunkSize of [1, 8, 128]) {
		let calls = 0;
		await assert.rejects(translateMicrosoftStatement(ticket('Read the next item.', 100), new AbortController().signal, () => {}, {
			fetch: async (_url, init) => {
				const texts = inputTexts(init);
				if (++calls === 1) { return Response.json([]); }
				const bytes = new TextEncoder().encode(JSON.stringify(texts.map(text => ({ translations: [{ text, to: 'zh-Hans' }] }))));
				const signal = init!.signal!;
				let offset = 0;
				return new Response(new ReadableStream<Uint8Array>({
					start(controller) { signal.addEventListener('abort', () => controller.error(signal.reason), { once: true }); },
					pull(controller) {
						if (signal.aborted) { return; }
						if (offset >= bytes.length) { controller.close(); return; }
						controller.enqueue(bytes.slice(offset, offset += chunkSize));
					}
				}));
			}
		}), /translation-invalid-output/);
		await flush();
		assert.equal(calls, 2);
	}
});

test('request deadline includes the response body and remains bounded at thirty seconds', async context => {
	context.mock.timers.enable({ apis: ['setTimeout'] });
	let cancelled = false;
	const pending = translateMicrosoftStatement(ticket(), new AbortController().signal, () => {}, {
		fetch: async () => new Response(new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } }))
	});
	void pending.catch(() => {}); await flush(); context.mock.timers.tick(30000);
	await assert.rejects(pending, /translation-response-timeout/); assert.equal(cancelled, true);
});

test('the overall deadline cancels still-healthy sequential waves at one hundred eighty seconds', async context => {
	context.mock.timers.enable({ apis: ['setTimeout'] }); let calls = 0;
	const pending = translateMicrosoftStatement(ticket('Read the next item.', 400), new AbortController().signal, () => {}, {
		fetch: async (_url, init) => { calls++; return new Promise<Response>(resolve => setTimeout(() => resolve(response(inputTexts(init))), 25000)); }
	});
	void pending.catch(() => {});
	for (let wave = 0; wave < 7; wave++) { await flush(); context.mock.timers.tick(25000); await flush(); }
	context.mock.timers.tick(5000);
	await assert.rejects(pending, /translation-timeout/); assert.ok(calls >= 14);
});

test('response size is capped before JSON parsing and streaming excess is cancelled', async () => {
	let cancelled = false;
	await assert.rejects(translateMicrosoftStatement(ticket(), new AbortController().signal, () => {}, {
		fetch: async () => new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(1024 * 1024 + 1)); }, cancel() { cancelled = true; } }))
	}), /translation-too-large/);
	assert.equal(cancelled, true);
	await assert.rejects(translateMicrosoftStatement(ticket(), new AbortController().signal, () => {}, { fetch: async () => new Response('{}', { headers: { 'Content-Length': String(1024 * 1024 + 1) } }) }), /translation-too-large/);
});

test('batching uses at most two requests and reports complete batch progress', async () => {
	let active = 0, maximum = 0, calls = 0; const waiting: (() => void)[] = [], progress: number[] = [];
	const pending = translateMicrosoftStatement(ticket('Read the next item.', 80), new AbortController().signal, completed => progress.push(completed), {
		fetch: async (_url, init) => {
			calls++; active++; maximum = Math.max(active, maximum); const texts = inputTexts(init);
			assert.ok(texts.length <= 24); assert.ok(texts.reduce((size, text) => size + text.length, 0) <= 12000);
			await new Promise<void>(resolve => waiting.push(resolve)); active--; return response(texts);
		}
	});
	void pending.catch(() => {}); await flush(); assert.equal(calls, 2);
	while (waiting.length) { waiting.shift()!(); await flush(); }
	const result = await pending;
	assert.equal(result.language, 'zh-CN'); assert.equal(maximum, 2); assert.ok(calls > 2); assert.equal(progress.at(-1), calls);
});

test('long prose preserves Unicode and source whitespace while opaque tokens stay local', async () => {
	const input = ticket('Read 𐐀 value \t '.repeat(500) + '$x$ and 2 values.'); let count = 0;
	const result = await translateMicrosoftStatement(input, new AbortController().signal, () => {}, {
		fetch: async (_url, init) => {
			const texts = inputTexts(init); count += texts.length;
			for (const text of texts) { assert.ok(text.length <= 4000); assert.equal(text.isWellFormed(), true); assert.doesNotMatch(text, /__BC|\d/); }
			return response(texts);
		}
	});
	assert.ok(count > 2); assert.equal(result.sections[0].content, input.source.version.sections[0].content.replace(/\./g, '\\.'));
});

test('an unsplittable oversized part fails capacity before contacting the service', async () => {
	let calls = 0;
	await assert.rejects(translateMicrosoftStatement(ticket('a'.repeat(4001)), new AbortController().signal, () => {}, { fetch: async () => { calls++; return response([]); } }), /translation-capacity/);
	assert.equal(calls, 0);
});

test('diagnostic failures cannot fail a valid translation', async () => {
	assert.equal((await translateMicrosoftStatement(ticket(), new AbortController().signal, () => {}, { fetch: identityFetch, diagnostic: () => { throw new Error('observer failed'); } })).language, 'zh-CN');
});
