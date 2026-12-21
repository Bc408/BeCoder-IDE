/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseHtml, parseMarkdown } from 'becoder-content';
import type { Element, Nodes, Root } from 'hast';
import type { StatementRead } from 'becoder-oj-connect';
import * as translation from '../src/translationContent';
import { translationSystemPrompt } from '../src/translationPrompts';
import { translationRealCases } from './translationRealCases';

declare module 'becoder-content' {
	export function parseMarkdown(source: string, options?: { dialect: 'luogu' | 'beacon' }): Root;
	export function parseHtml(source: string, baseURL: string): Root;
}

const source = (content: string, format: 'html' | 'markdown' = 'markdown'): StatementRead => ({
	ref: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' },
	version: { language: 'en', title: 'Add 2 integers', origin: 'site', sections: [{ format, heading: 'Problem Statement', content }] },
	samples: [{ input: ' 1  2\r\n', output: '3\n' }], limits: [{ label: 'Time Limit', value: '1s' }], interactive: false
});
const connection = { provider: 'deepseek' as const, baseURL: 'https://api.deepseek.com', model: 'fixture', parameters: {}, capabilities: { purpose: 'chat' as const, tools: false, vision: false, reasoning: false, source: 'manual' as const, contextWindow: 32768, maxInputTokens: 24576, maxOutputTokens: 8192 } };
function translatedContent(content: string, edit: (text: string) => string, format: 'html' | 'markdown' = 'markdown'): string {
	const prepared = translation.prepareStatementTranslation(source(content, format), 'zh-CN');
	return translation.applyStatementTranslation(prepared, translation.translationBatches(prepared, connection).flatMap(batch => batch.parts.map(part => ({ ...part, text: edit(part.text) })))).sections[0].content;
}
function elements(node: Nodes, tag: string): Element[] {
	return [...(node.type === 'element' && node.tagName === tag ? [node] : []), ...('children' in node ? node.children.flatMap(child => elements(child, tag)) : [])];
}
function renderedText(node: Nodes): string {
	return node.type === 'text' ? node.value : 'children' in node ? node.children.map(renderedText).join('') : '';
}
test('Luogu callouts retain their directive structure and translated visible labels', () => {
	const content = translatedContent(':::warning[Read this]{open}\nBody\n:::', text => text.replace('Read this', '注意').replace('Body', '正文'));
	const tree = parseMarkdown(content);
	assert.equal(elements(tree, 'details').length, 1);
	assert.equal(elements(tree, 'details')[0].properties.open, true);
	assert.equal(renderedText(elements(tree, 'summary')[0]), '注意');
	assert.equal(renderedText(tree), '注意正文');
});
test('all four callout title attributes translate their visible summaries', () => {
	for (const name of ['info', 'warning', 'success', 'error']) {
		const content = translatedContent(':::' + name + '{title="Read this" open #target .notice data-source="keep:exact"}\nBody\n:::', text => text.replace('Read this', '注意').replace('Body', '正文'));
		const tree = parseMarkdown(content);
		assert.equal(renderedText(elements(tree, 'summary')[0]), '注意');
		assert.equal(elements(tree, 'details')[0].properties.open, true);
		assert.ok(content.includes('open #target .notice data-source="keep:exact"'));
		assert.equal(renderedText(tree), '注意正文');
	}
});
test('callout title quoting entities and label precedence follow the shared parser', () => {
	for (const [original, summary, retained] of [
		[':::warning{title="Read &quot;this&quot; &amp; that" open}\nBody\n:::', '阅读 "这里" & 那里', 'open'],
		[":::info{title='Read \"this\" \\path' open}\nBody\n:::", '阅读 "这里" \\path', 'open'],
		['::::success{data-note="title=untouched" title=Read:this open}\nBody\n::::', '阅读:这里', 'data-note="title=untouched"'],
		[':::error[Label]{title="Read this" open}\nBody\n:::', '阅读 这里', '[标签]'],
		[':::warning{title="Hidden" title="Read this" open}\nBody\n:::', '阅读 这里', 'title="Hidden"'],
		[':::info[Label]{title="" open}\nBody\n:::', '标签', 'title=""']
	]) {
		const content = translatedContent(original, text => text.replace('Read', '阅读').replaceAll('this', '这里').replace('that', '那里').replace('Label', '标签').replace('Body', '正文'));
		const tree = parseMarkdown(content);
		assert.equal(renderedText(elements(tree, 'summary')[0]), summary, original);
		assert.equal(elements(tree, 'details').length, 1);
		assert.ok(content.includes(retained), original);
	}
});
test('callout titles retain numbers source markers and safe attribute boundaries', () => {
	const original = ':::warning{title="Read 10 and __BC0__" open data-source=keep}\nBody\n:::';
	const content = translatedContent(original, text => text.replace('Read', '阅读').replace(' and ', ' 和 ').replace('Body', '正文'));
	assert.equal(renderedText(elements(parseMarkdown(content), 'summary')[0]), '阅读 10 和 __BC0__');
	assert.ok(content.includes('open data-source=keep'));
	assert.throws(() => translatedContent(original, text => text.includes('Read') ? text.replace(/(__BC\d+_\d+__)/, '1$1') : text), /translation-protected-content/);
	const hostile = translatedContent(':::warning{title="Read" open data-source=keep}\nBody\n:::', text => text.replace('Read', '阅读" open=false}<img src=evil>'));
	const tree = parseMarkdown(hostile);
	assert.equal(renderedText(elements(tree, 'summary')[0]), '阅读" open=false}<img src=evil>');
	assert.equal(elements(tree, 'details').length, 1);
	assert.equal(elements(tree, 'details')[0].properties.open, true);
	assert.equal(elements(tree, 'img').length, 0);
	assert.ok(hostile.includes('open data-source=keep'));
});
test('Luogu cute-table directives remain active after translating table labels', () => {
	const content = translatedContent('::cute-table{tuack}\n\n| Label | Value |\n| --- | --- |\n| Upper | 10 |', text => text.replace('Label', '名称').replace('Value', '数值').replace('Upper', '上界'));
	const tree = parseMarkdown(content);
	assert.deepEqual(elements(tree, 'table')[0].properties.className, ['cute-table']);
	assert.deepEqual(elements(tree, 'th').map(renderedText), ['名称', '数值']);
});
test('HTML blocks inside Markdown escape as HTML without exposing Markdown backslashes', () => {
	const content = translatedContent('<div>Print a_b, x+y, a.b and <strong>the answer</strong>.</div>', text => text.replace('Print', '输出').replace('the answer', '答案'));
	assert.equal(renderedText(parseMarkdown(content)), '输出 a_b, x+y, a.b and 答案.');
	assert.equal(elements(parseMarkdown(content), 'strong').length, 1);
});
test('existing Markdown escapes retain their displayed identifiers', () => {
	const content = translatedContent('Print a\\_b and a\\*b.', text => text.replace('Print', '输出').replace(' and ', ' 和 '));
	assert.equal(renderedText(parseMarkdown(content)), '输出 a_b 和 a*b.');
});
test('Markdown quote continuation markers never become translated visible text', () => {
	for (const [original, quotes, items] of [
		['> First\n> Second', 1, 0],
		['> > First\n> > Second', 2, 0],
		['> - First\n>   Second', 1, 1],
		['- First\n  Second', 0, 1],
		['> <span>First\n> Second</span>', 1, 0]
	] as const) {
		const content = translatedContent(original, text => text.replace('First', '第一行').replace('Second', '第二行'));
		const tree = parseMarkdown(content);
		assert.equal(renderedText(tree).replace(/\s/g, ''), '第一行第二行', original);
		assert.equal(elements(tree, 'blockquote').length, quotes, original);
		assert.equal(elements(tree, 'li').length, items, original);
	}
});
test('named entities containing digits retain their displayed characters', () => {
	for (const format of ['html', 'markdown'] as const) {
		for (const [entity, visible] of [['&frac12;', '½'], ['&sup2;', '²'], ['&#49;', '1'], ['&#x31;', '1'], ['&#X31;', '1'], ['&AMP;', '&'], ['&amp;', '&'], ['&FRAC12;', '&FRAC12;'], ['&invalid12;', '&invalid12;'], ['fraction12', 'fraction12']]) {
			const prose = 'Return ' + entity + ' items.', original = format === 'html' ? '<p>' + prose + '</p>' : prose;
			const content = translatedContent(original, text => text.replace('Return', '返回').replace('items.', '项。'), format);
			assert.equal(renderedText(parseMarkdown(content)), '返回 ' + visible + ' 项。', format + ':' + entity);
		}
	}
});
test('semicolonless references follow HTML parsing while ordinary ampersand text stays editable', () => {
	for (const format of ['html', 'markdown'] as const) {
		const prose = 'Return &copy, &#49, &#x31, &copywriting and &ordinary items.', original = format === 'html' ? '<p>' + prose + '</p>' : prose;
		const content = translatedContent(original, text => text.replace('Return', '返回').replace('writing', '写作').replace('ordinary', '普通').replace('items.', '项。'), format);
		assert.equal(renderedText(parseMarkdown(content)), format === 'html' ? '返回 ©, 1, 1, ©写作 and &普通 项。' : '返回 &copy, &#49, &#x31, &copy写作 and &普通 项。');
		if (format === 'html') { assert.ok(content.includes('&copy, &#49, &#x31, &copy写作')); }
	}
	for (const entity of ['&#49', '&#x31']) {
		assert.throws(() => rewritePart('<p>Keep ' + entity + ' items.</p>', 'html', (part, values) => part.text.includes('Keep') ? part.text.replace(tokenFor(values, entity), '-' + tokenFor(values, entity)) : part.text), /translation-protected-content:numeric/);
	}
});
test('translated suffixes cannot extend a restored HTML character reference', () => {
	for (const format of ['html', 'markdown'] as const) {
		for (const [entity, suffix] of [['&#x31', 'cm'], ['&#X31', 'f'], ['&not', 'in;']]) {
			const original = '<p>Return ' + entity + ' items.</p>';
			assert.throws(() => {
				const content = rewritePart(original, format, (part, values) => part.text.includes('Return') ? '返回 ' + tokenFor(values, entity) + suffix + ' 项。' : part.text);
				assert.fail('Accepted changed character reference: ' + renderedText(parseHtml(content, 'https://example.org')));
			}, /translation-protected-content/, format + ':' + entity + suffix);
		}
	}
	for (const [entity, suffix, visible] of [['&#49', 'cm', '1cm'], ['&copy', '写作', '©写作'], ['&not', '文字', '¬文字']]) {
		const content = rewritePart('<p>Return ' + entity + ' items.</p>', 'html', (part, values) => part.text.includes('Return') ? '返回 ' + tokenFor(values, entity) + suffix + ' 项。' : part.text);
		assert.equal(renderedText(parseHtml(content, 'https://example.org')), '返回 ' + visible + ' 项。');
		assert.ok(content.includes(entity + suffix));
	}
	const adjacent = translatedContent('<p>Return &#x31&#50;<code>x</code> items.</p>', text => text.replace('Return', '返回').replace('items.', '项。'), 'html');
	assert.equal(renderedText(parseHtml(adjacent, 'https://example.org')), '返回 12x 项。');
});
test('Chinese prose preserves emphasis when English surrounding spaces disappear', () => {
	const content = translatedContent('Read _the answer_ now.', text => text.replace('Read ', '阅读').replace('the answer', '答案').replace(' now.', '现在。'));
	const tree = parseMarkdown(content);
	assert.equal(renderedText(tree), '阅读答案现在。');
	assert.equal(renderedText(elements(tree, 'em')[0]), '答案');
});
test('nested emphasis keeps its original nesting inside Chinese prose', () => {
	for (const [original, outer] of [['Read __*the answer*__ now.', 'strong'], ['Read _**the answer**_ now.', 'em'], ['Read **the _answer_** now.', 'strong']]) {
		const content = translatedContent(original, text => text.replace('Read ', '阅读').replace('the ', '').replace('answer', '答案').replace(' now.', '现在。'));
		const tree = parseMarkdown(content);
		assert.equal(renderedText(tree), '阅读答案现在。');
		assert.equal(elements(tree, 'em').length, 1);
		assert.equal(elements(tree, 'strong').length, 1);
		assert.equal(elements(elements(tree, outer)[0], outer === 'strong' ? 'em' : 'strong').length, 1);
	}
});
test('new numeric text cannot extend or change a protected number', () => {
	for (const [prefix, suffix] of [['1', ''], ['', '0'], ['-', ''], ['.', ''], ['', '.5'], ['', 'e2']]) {
		assert.throws(() => translatedContent('The bound is 10.', text => text.includes('The bound is') ? text.replace(/(__BC\d+__)/, prefix + '$1' + suffix) : text), /translation-protected-content/, JSON.stringify({ prefix, suffix }));
	}
});
test('normal translated punctuation negative bounds and protected formulas remain valid', () => {
	const content = translatedContent('The lower bound is -5; the upper bound is 10. Keep $n+1$.', text => text.replace('The lower bound is ', '下界为').replace('; the upper bound is ', '，上界为').replace('. Keep ', '。保留').replace(/\.$/, '。'));
	assert.ok(content.includes('-5'));
	assert.ok(content.includes('10'));
	assert.ok(content.includes('$n+1$'));
	assert.match(renderedText(parseMarkdown(content)), /下界为-5，上界为10。保留/);
});

test('ordinary model line wrapping is normalized while source hard breaks stay protected', () => {
	for (const newline of ['\n', '\r\n', '\r']) {
		assert.equal(translatedContent('Return $k$ items.', text => text.includes('Return') ? '返回' + newline + '__BC1__ 个项目。' : text), '返回 $k$ 个项目。');
	}
	const original = 'Return $k$ items.  \nKeep the order.';
	const result = translatedContent(original, text => text.replace('Return', '返回').replace('items.', '项。').replace('Keep the order.', '保持顺序。'));
	assert.ok(result.includes('  \n'));
});

test('preserving only protected markers cannot silently omit source prose', () => {
	assert.throws(() => translatedContent('Return $k$ items from $a$.', text => text.includes('Return') ? (text.match(/__BC\d+__/g) ?? []).join(' ') : text), /translation-missing-prose/);
	assert.equal(translatedContent('$a$ + $b$', text => text), '$a$ \\+ $b$');
});
test('GFM automatic links preserve their original address as protected source', () => {
	for (const original of ['See www.example.com for details.', 'Contact <help@example.com>.']) {
		const content = translatedContent(original, text => text.replaceAll('example.com', 'different.org').replace('See', '参阅').replace('Contact', '联系'));
		assert.ok(content.includes('example.com'));
		assert.ok(!content.includes('different.org'));
	}
});
test('service-default reasoning keeps its output allowance and reserves the actual context budget', () => {
	const prepared = translation.prepareStatementTranslation(source('Find the answer.'), 'zh-CN');
	for (const configured of [
		{ ...connection, provider: 'custom' as const, parameters: { maxOutputTokens: 2048 } },
		{ ...connection, translationThinking: 'model-default' as const, modelSettings: { thinking: 'enabled' as const }, parameters: { maxOutputTokens: 2048 } }
	]) {
		const batch = translation.translationBatches(prepared, configured)[0];
		assert.equal(batch.maxOutputTokens, 2048);
		assert.throws(() => translation.translationBatches(prepared, { ...configured, capabilities: { ...configured.capabilities, contextWindow: 2048 } }), /translation-capacity/);
	}
});
test('code math numbers links and trailing text remain complete after translation', () => {
	assert.equal(typeof translation.prepareStatementTranslation, 'function');
	const input = source('Given $1 \\le n \\le 10^5$, read `n`.\n\n```cpp\nauto s="```";\n```\n\nPrint the answer. [Guide](https://example.org/1).');
	const prepared = translation.prepareStatementTranslation(input, 'zh-CN');
	const batches = translation.translationBatches(prepared, connection);
	const result = translation.applyStatementTranslation(prepared, batches.flatMap(batch => batch.parts.map(part => ({ ...part, text: part.text.replace('Given', '给定').replace('Print the answer', '输出答案').replace('Guide', '指南') }))));
	assert.ok(result.sections[0].content.includes('$1 \\le n \\le 10^5$'));
	assert.ok(result.sections[0].content.includes('```cpp\nauto s="```";\n```'));
	assert.ok(result.sections[0].content.includes('输出答案'));
	assert.ok(result.sections[0].content.includes('https://example.org/1'));
	assert.equal(result.language, 'zh-CN'); assert.equal(result.origin, 'translation');
	assert.deepEqual(input.samples, [{ input: ' 1  2\r\n', output: '3\n' }]);
});
test('HTML markup attributes entities code and math are protected', () => {
	const input = source('<p>Given <var>n &lt; 10</var>, print <strong>the answer</strong> &amp; 42.</p><pre> a\r\n</pre>', 'html');
	const prepared = translation.prepareStatementTranslation(input, 'zh-CN');
	const batches = translation.translationBatches(prepared, connection);
	const result = translation.applyStatementTranslation(prepared, batches.flatMap(batch => batch.parts.map(part => ({ ...part, text: part.text.replace('Given', '给定').replace('the answer', '<script>evil()</script>') }))));
	assert.ok(result.sections[0].content.includes('<var>n &lt; 10</var>'));
	assert.ok(result.sections[0].content.includes('<pre> a\r\n</pre>'));
	assert.ok(!result.sections[0].content.includes('<script>'));
	assert.ok(result.sections[0].content.includes('&amp;'));
});
test('missing duplicate and extra IDs or mutated protection fail without a version', () => {
	const prepared = translation.prepareStatementTranslation(source('Keep $x$ and 12.'), 'zh-CN');
	const batches = translation.translationBatches(prepared, connection);
	assert.throws(() => translation.applyStatementTranslation(prepared, []));
	assert.throws(() => translation.applyStatementTranslation(prepared, batches.flatMap(batch => [...batch.parts, batch.parts[0]])));
	assert.throws(() => translation.applyStatementTranslation(prepared, batches.flatMap(batch => batch.parts.map(part => ({ ...part, text: 'Removed everything' })))));
});

test('complete parts publish without a batch wrapper and reject invalid part collections', () => {
	const prepared = translation.prepareStatementTranslation(source('Keep $x$ and 12'), 'zh-CN');
	const parts = prepared.parts.map(part => ({ ...part }));
	assert.deepEqual(translation.applyStatementTranslation(prepared, parts.slice().reverse()).sections, prepared.source.version.sections);
	assert.throws(() => translation.applyStatementTranslation(prepared, [...parts, parts[0]]), /translation-invalid-output/);
	assert.throws(() => translation.applyStatementTranslation(prepared, [...parts, { id: 'unknown', text: 'Unknown' }]), /translation-invalid-output/);
	assert.throws(() => translation.applyStatementTranslation(prepared, parts.slice(1)), /translation-incomplete/);
	assert.throws(() => translation.applyStatementTranslation(prepared, parts.map((part, index) => index ? part : { ...part, text: '' })), /translation-invalid-output/);
	assert.throws(() => translation.applyStatementTranslation(prepared, null as unknown as typeof parts), /translation-invalid-output/);
	assert.throws(() => translation.applyStatementTranslation(prepared, [null] as unknown as typeof parts), /translation-invalid-output/);
});

test('reordered structural protection tokens cannot change the source document tree', () => {
	const prepared = translation.prepareStatementTranslation(source('<p>Keep <strong>important</strong> terms.</p>', 'html'), 'zh-CN');
	const batches = translation.translationBatches(prepared, connection);
	assert.throws(() => translation.applyStatementTranslation(prepared, batches.flatMap(batch => batch.parts.map(part => {
		const tokens = part.text.match(/__BC(?:\d+_)*\d+__|BC_[a-f0-9]+_\d+_END/g) ?? [];
		return { ...part, text: tokens.length > 1 ? part.text.replace(tokens[0]!, 'TEMP').replace(tokens.at(-1)!, tokens[0]!).replace('TEMP', tokens.at(-1)!) : part.text };
	}))), /translation-protected-content/);
});
test('normal statement is one batch while long content splits only between complete parts', () => {
	const prepared = translation.prepareStatementTranslation(source('Paragraph one.\n\nParagraph two.'), 'zh-CN');
	assert.equal(translation.translationBatches(prepared, connection).length, 1);
	const limited = { ...connection, capabilities: { ...connection.capabilities, contextWindow: 5000, maxInputTokens: 3500, maxOutputTokens: 1500 } };
	const many = translation.prepareStatementTranslation(source(Array.from({ length: 15 }, () => 'Useful natural language. '.repeat(15)).join('\n\n')), 'zh-CN');
	assert.ok(translation.translationBatches(many, limited).length > 1);
	assert.throws(() => translation.translationBatches(translation.prepareStatementTranslation(source('Unbroken '.repeat(10000)), 'zh-CN'), limited), /translation-capacity/);
});

test('mixed Markdown HTML code, signed values and HTML dollar math are immutable', () => {
	for (const [content, format, protectedValue] of [
		['Keep <code>ALPHA</code> as written.', 'markdown', 'ALPHA'],
		['The bound is -5, not +5.', 'markdown', '-5'],
		['<p>Compute $A+B$ then $$C-D$$.</p>', 'html', '$A+B$']
	] as const) {
		const prepared = translation.prepareStatementTranslation(source(content, format), 'zh-CN');
		assert.ok(Object.values(prepared.protected).some(value => value.includes(protectedValue)), protectedValue + ' must be hidden behind protection');
		assert.ok(!prepared.parts.some(part => part.text.includes(protectedValue)));
		const batches = translation.translationBatches(prepared, connection);
		const result = translation.applyStatementTranslation(prepared, batches.flatMap(batch => batch.parts.map(part => ({ ...part, text: part.text.replace('Keep', '保留').replace('Compute', '计算').replace('The bound is', '边界为') }))));
		assert.ok(result.sections[0].content.includes(protectedValue));
	}
});

test('a model cannot introduce new paragraphs or lists into a source text slot', () => {
	const prepared = translation.prepareStatementTranslation(source('Print the answer.'), 'zh-CN');
	const batches = translation.translationBatches(prepared, connection);
	assert.throws(() => translation.applyStatementTranslation(prepared, batches.flatMap(batch => batch.parts.map(part => ({ ...part, text: part.text.replace('Print the answer.', 'Answer:\n\n- changed structure') })))), /translation-invalid-structure/);
});

test('Chinese to English retains tables, formulas, code and exact sample bytes', () => {
	const base = source('给定 $n$。\n\n| 条件 | 值 |\n| --- | --- |\n| 上界 | -5 |\n\n```cpp\n// 注释不翻译\nint n = 5;\n```\n\n参阅 [说明](https://example.org/guide)。');
	const input: StatementRead = { ...base, version: { ...base.version, language: 'zh-CN', title: '求和' } };
	const original = structuredClone(input), prepared = translation.prepareStatementTranslation(input, 'en');
	const result = translation.applyStatementTranslation(prepared, translation.translationBatches(prepared, connection).flatMap(batch => batch.parts.map(part => ({ ...part, text: part.text.replaceAll('给定', 'Given').replaceAll('求和', 'Sum').replaceAll('条件', 'Condition').replaceAll('上界', 'Bound').replaceAll('参阅', 'See') }))));
	assert.strictEqual(result.language, 'en'); assert.strictEqual(result.title, 'Sum');
	assert.match(result.sections[0].content, /\| Condition \|/); assert.match(result.sections[0].content, /-5/);
	assert.ok(result.sections[0].content.includes('// 注释不翻译\nint n = 5;')); assert.ok(result.sections[0].content.includes('$n$'));
	assert.deepStrictEqual(input, original);
});

test('protection uses compact task-local tokens and keeps marker-like source text unambiguous', () => {
	const compact = translation.prepareStatementTranslation(source('Given $n$, print 42.'), 'zh-CN');
	assert.ok(Object.keys(compact.protected).every(token => /^__BC\d+__$/.test(token)));
	const prepared = translation.prepareStatementTranslation(source('Keep __BC0__ and __BC1_0__ beside $x$'), 'zh-CN');
	for (const literal of ['__BC0__', '__BC1_0__']) {
		assert.ok(Object.values(prepared.protected).includes(literal));
		assert.ok(!prepared.parts.some(part => part.text.includes(literal)));
	}
	const batches = translation.translationBatches(prepared, connection);
	const result = translation.applyStatementTranslation(prepared, batches.flatMap(batch => batch.parts));
	assert.equal(result.sections[0].content, prepared.source.version.sections[0].content);
});

test('unknown duplicate and cross-part protection tokens cannot become natural-language output', () => {
	const prepared = translation.prepareStatementTranslation(source('Keep $x$ and 12.\n\nPrint $y$.'), 'zh-CN');
	const batches = translation.translationBatches(prepared, connection);
	const results = batches.flatMap(batch => batch.parts.map(part => ({ ...part })));
	const content = results.at(-1)!;
	assert.throws(() => translation.applyStatementTranslation(prepared, results.map(part => part === content ? { ...part, text: part.text + ' __BC999999__' } : part)), /translation-protected-content/);
	const token = prepared.slots.at(-1)!.tokens[0];
	assert.throws(() => translation.applyStatementTranslation(prepared, results.map(part => part === content ? { ...part, text: part.text + token } : part)), /translation-protected-content/);
	const otherToken = prepared.slots[0].tokens[0];
	assert.throws(() => translation.applyStatementTranslation(prepared, results.map(part => part === content ? { ...part, text: part.text.replace(token, otherToken) } : part)), /translation-protected-content/);
});

test('part IDs can arrive out of order without changing document order or protected content', () => {
	const prepared = translation.prepareStatementTranslation(source('Keep $x$\n\nPrint $y$'), 'zh-CN');
	const results = translation.translationBatches(prepared, connection).flatMap(batch => batch.parts.slice().reverse());
	assert.deepStrictEqual(translation.applyStatementTranslation(prepared, results).sections, prepared.source.version.sections);
	assert.match(translationSystemPrompt, /IDs exactly once/);
	assert.doesNotMatch(translationSystemPrompt, /IDs in the same order/);
});

test('translation token estimation is an integer heuristic rather than UTF-8 byte counting', () => {
	assert.equal(typeof translation.estimateTranslationTokens, 'function');
	assert.equal(translation.estimateTranslationTokens(''), 0);
	for (const text of ['Useful natural language. '.repeat(100), '给定一个整数序列，输出答案。'.repeat(100)]) {
		const estimate = translation.estimateTranslationTokens(text);
		assert.ok(Number.isSafeInteger(estimate) && estimate > 0);
		assert.ok(estimate < Buffer.byteLength(text, 'utf8') * 0.8);
	}
});

test('batches expose actual output budgets and fit input output and shared context limits', () => {
	const prepared = translation.prepareStatementTranslation(source('Given $n$, output the answer.'), 'zh-CN');
	const smallContext = { ...connection, capabilities: { ...connection.capabilities, contextWindow: 1400 } };
	const batches = translation.translationBatches(prepared, smallContext);
	assert.equal(batches.length, 1);
	for (const batch of batches) {
		assert.ok(Number.isSafeInteger(batch.maxOutputTokens) && batch.maxOutputTokens > 0);
		assert.ok(batch.maxOutputTokens < smallContext.capabilities.maxOutputTokens);
		const inputTokens = translation.estimateTranslationTokens(translationSystemPrompt + translation.translationPayload(batch, prepared.source));
		assert.ok(inputTokens <= smallContext.capabilities.maxInputTokens);
		assert.ok(inputTokens + batch.maxOutputTokens <= smallContext.capabilities.contextWindow);
	}
	for (const capabilities of [
		{ ...connection.capabilities, maxInputTokens: 64 },
		{ ...connection.capabilities, maxOutputTokens: 64 },
		{ ...connection.capabilities, contextWindow: 64 }
	]) {
		assert.throws(() => translation.translationBatches(prepared, { ...connection, capabilities }), /translation-capacity/);
	}
});

test('explicit output settings cannot exceed the service cap or silently truncate a whole part', () => {
	const prepared = translation.prepareStatementTranslation(source('Print the answer.'), 'zh-CN');
	assert.throws(() => translation.translationBatches(prepared, { ...connection, parameters: { maxOutputTokens: 1024 }, capabilities: { ...connection.capabilities, maxOutputTokens: 512 } }), /translation-capacity/);
	assert.throws(() => translation.translationBatches(prepared, { ...connection, parameters: { maxOutputTokens: 64 } }), /translation-capacity/);
	const bounded = translation.translationBatches(prepared, { ...connection, parameters: { maxOutputTokens: 512 } });
	assert.ok(bounded.every(batch => batch.maxOutputTokens <= 512));
});

test('soft output targets split long statements at complete parts while retaining a larger single part', () => {
	const prepared = translation.prepareStatementTranslation(source(Array.from({ length: 12 }, () => 'Every value belongs to the sequence. '.repeat(20)).join('\n\n')), 'zh-CN');
	const batches = translation.translationBatches(prepared, connection);
	assert.ok(batches.length > 1);
	assert.deepStrictEqual(batches.flatMap(batch => batch.parts), prepared.parts);
	assert.ok(batches.every(batch => batch.maxOutputTokens <= 3072));
	const large = translation.prepareStatementTranslation(source('Every value belongs to the sequence. '.repeat(160)), 'zh-CN');
	const largeBatches = translation.translationBatches(large, connection);
	assert.deepStrictEqual(largeBatches.flatMap(batch => batch.parts), large.parts);
	assert.ok(largeBatches.some(batch => batch.maxOutputTokens > 3072 && batch.maxOutputTokens <= 8192));
});

test('formula-dense content has a compact complete payload', context => {
	const prepared = translation.prepareStatementTranslation(source(Array.from({ length: 6 }, () => 'Given $n_i$, every value is at most 100 and at least -5. '.repeat(5)).join('\n\n')), 'zh-CN');
	const batches = translation.translationBatches(prepared, connection);
	const payloadBytes = batches.reduce((total, batch) => total + Buffer.byteLength(translation.translationPayload(batch, prepared.source), 'utf8'), 0);
	context.diagnostic(JSON.stringify({ parts: prepared.parts.length, protectedTokens: Object.keys(prepared.protected).length, batches: batches.length, payloadBytes }));
	assert.ok(payloadBytes < 10000, 'compact complete payload bytes: ' + payloadBytes);
	assert.deepStrictEqual(batches.flatMap(batch => batch.parts), prepared.parts);
});

function rewritePart(content: string, format: 'html' | 'markdown', translate: (part: translation.TranslationPart, protectedContent: Record<string, string>) => string): string {
	const prepared = translation.prepareStatementTranslation(source(content, format), 'zh-CN');
	const result = translation.applyStatementTranslation(prepared, prepared.parts.map(part => ({ id: part.id, text: translate(part, prepared.protected) })));
	return result.sections[0].content;
}
const tokenFor = (protectedContent: Record<string, string>, value: string) => {
	const token = Object.keys(protectedContent).find(key => protectedContent[key] === value);
	assert.ok(token, 'missing protected source value: ' + value); return token;
};

test('Ice Baby formulas may move intact within their original paragraph', () => {
	const content = '<p>Consider arrays <var>a</var> of length <var>k</var>.</p>';
	const result = rewritePart(content, 'html', (part, values) => part.text.includes('Consider') ? '考虑长度为 ' + tokenFor(values, '<var>k</var>') + ' 的数组 ' + tokenFor(values, '<var>a</var>') + '。' : part.text);
	assert.equal(result, '<p>考虑长度为 <var>k</var> 的数组 <var>a</var>。</p>');
});

test('inline code and formulas may change relative order without changing document structure', () => {
	const result = rewritePart('<p>Print <code>Yes</code> if <var>C</var> holds.</p>', 'html', (part, values) => part.text.includes('Print') ? '若 ' + tokenFor(values, '<var>C</var>') + ' 成立，输出 ' + tokenFor(values, '<code>Yes</code>') + '。' : part.text);
	assert.equal(result, '<p>若 <var>C</var> 成立，输出 <code>Yes</code>。</p>');
});

test('complete emphasis can move within a paragraph while preserving its protected children', () => {
	for (const format of ['html', 'markdown'] as const) {
		const original = format === 'html' ? '<p><strong>Score <var>s</var></strong> is the value for <var>a</var>.</p>' : '**Score $s$** is the value for $a$.';
		const result = rewritePart(original, format, (part, values) => {
			if (!part.text.includes('Score')) { return part.text; }
			const closing = Object.keys(values).filter(key => values[key] === (format === 'html' ? '</strong>' : '**')).at(-1)!;
			return '对于 ' + tokenFor(values, format === 'html' ? '<var>a</var>' : '$a$') + '，值为 ' + tokenFor(values, format === 'html' ? '<strong>' : '**') + '得分 ' + tokenFor(values, format === 'html' ? '<var>s</var>' : '$s$') + closing + '。';
		});
		assert.equal(elements(parseMarkdown(result), 'strong').length, 1);
	}
});

test('mixed list content is one complete inline run before a nested block', () => {
	const original = '<ul><li>Climb tower <var>i</var> and cut to tower <var>j</var>.<p>Then stop.</p>Keep <var>k</var>.</li></ul>';
	const prepared = translation.prepareStatementTranslation(source(original, 'html'), 'zh-CN');
	const climb = prepared.parts.filter(part => part.text.includes('Climb') || part.text.includes('and cut'));
	assert.equal(climb.length, 1);
	assert.match(climb[0].text, /Climb tower __BC\d+__ and cut to tower __BC\d+__\./);
	assert.ok(!prepared.parts.some(part => part.text === '.'));
	assert.equal(translation.applyStatementTranslation(prepared, prepared.parts).sections[0].content, original);
});

test('numeric protection distinguishes introduced digits, signs, decimal prefixes and joined atoms', () => {
	for (const [separator, numericReason] of [[' and １２月 ', 'added-digits'], [' and -', 'sign'], [' and .', 'decimal'], ['', 'joined'], ['e', 'joined']]) {
		assert.throws(() => rewritePart('<p>Keep <var>1</var> and <var>24</var></p>', 'html', part => part.text.replace(' and ', separator)),
			(error: unknown) => error instanceof translation.TranslationValidationError && error.detail.issue === 'numeric' && error.detail.numericReason === numericReason);
	}
});

test('numeric atoms can follow natural word order while retaining identity and signs', () => {
	const result = rewritePart('Ball 1 has value 3.', 'markdown', (part, values) => part.text.includes('Ball') ? '数值为 ' + tokenFor(values, '3') + ' 的球 ' + Object.keys(values).filter(key => values[key] === '1').at(-1)! + '。' : part.text);
	assert.equal(result, '数值为 3 的球 1。');
});

test('reordering cannot move atoms across paired containers or source line breaks', () => {
	for (const [content, format, first, second] of [
		['<p><strong>Keep <var>a</var></strong> beside <var>b</var>.</p>', 'html', '<var>a</var>', '<var>b</var>'],
		['<p><a href="https://example.org">Keep <var>a</var></a> beside <var>b</var>.</p>', 'html', '<var>a</var>', '<var>b</var>'],
		['Keep [$a$ here](https://example.org) beside $b$.', 'markdown', '$a$', '$b$'],
		['<p>Keep <var>a</var><br>beside <var>b</var>.</p>', 'html', '<var>a</var>', '<var>b</var>'],
		['Keep $a$ here.\nKeep $b$ there.', 'markdown', '$a$', '$b$']
	] as const) {
		assert.throws(() => rewritePart(content, format, (part, values) => {
			const a = tokenFor(values, first), b = tokenFor(values, second);
			return part.text.includes(a) && part.text.includes(b) ? part.text.replace(a, '@swap@').replace(b, a).replace('@swap@', b) : part.text;
		}), /translation-protected-content/, content);
	}
});

test('crossed tag pairs remain invalid even when every token appears once', () => {
	assert.throws(() => rewritePart('<p><strong>Keep <em>important</em></strong> text.</p>', 'html', (part, values) => {
		const a = tokenFor(values, '</strong>'), b = tokenFor(values, '</em>');
		return part.text.includes(a) ? part.text.replace(a, '@swap@').replace(b, a).replace('@swap@', b) : part.text;
	}), /translation-protected-content/);
});

test('distinct numeric identities cannot be joined or acquire a different sign or exponent', () => {
	for (const mutation of ['joined', 'sign', 'fraction', 'exponent']) {
		assert.throws(() => rewritePart('Keep -5 and 10 separate.', 'markdown', (part, values) => {
			if (!part.text.includes('Keep')) { return part.text; }
			const a = tokenFor(values, '-5'), b = tokenFor(values, '10');
			return mutation === 'joined' ? '保留 ' + a + b : mutation === 'sign' ? '保留 ' + a + ' 和 -' + b : mutation === 'fraction' ? '保留 ' + a + '.' + b : '保留 ' + a + 'e+' + b;
		}), /translation-protected-content/, mutation);
	}
});

test('translations cannot append Unicode decimal digits to a protected number', () => {
	for (const digit of ['０', '٣', '𝟙']) {
		assert.throws(() => translatedContent('Print 10 values', text => text.replace(' values', digit + ' values')), /translation-protected-content:numeric/, digit);
	}
});

test('Unicode decimal values move intact and cannot join another numeric atom', () => {
	const content = 'Keep -１２.３e+４ and 10 separate';
	const result = rewritePart(content, 'markdown', (part, values) => part.text.includes('Keep') ? '分别保留 ' + tokenFor(values, '10') + ' 和 ' + tokenFor(values, '-１２.３e+４') : part.text);
	assert.equal(result, '分别保留 10 和 -１２.３e+４');
	for (const value of ['１２', '&#xFF11;']) {
		assert.throws(() => translatedContent('<p>Keep ' + value + ' and 10 separate</p>', text => text.replace(' and ', ''), 'html'), /translation-protected-content:numeric/, value);
	}
});

test('raw mapping values and pronouns do not replace required formula IDs', () => {
	for (const replacement of ['<var>a</var>', '其']) {
		assert.throws(() => rewritePart('<p>Keep <var>a</var> intact.</p>', 'html', (part, values) => part.text.includes('Keep') ? '保留 ' + replacement + '。' : part.text.replace(tokenFor(values, '<var>a</var>'), replacement)), /translation-protected-content:missing-token/);
	}
});

test('inline containers with block descendants retain separate host-owned paragraphs', () => {
	const input = source('<a href="#"><p>First <var>a</var>.</p><p>Second <var>b</var>.</p></a>', 'html');
	const prepared = translation.prepareStatementTranslation(input, 'zh-CN');
	assert.notEqual(prepared.parts.find(part => part.text.includes('First'))?.id, prepared.parts.find(part => part.text.includes('Second'))?.id);
	assert.deepStrictEqual(translation.applyStatementTranslation(prepared, prepared.parts).sections, input.version.sections);
});

test('numeric formulas cannot acquire signs or decimal prefixes outside their markers', () => {
	for (const [original, format, value] of [['<p>The bound is <var>10</var>.</p>', 'html', '<var>10</var>'], ['The bound is $10$.', 'markdown', '$10$']] as const) {
		for (const prefix of ['-', '+', '.', '−']) {
			assert.throws(() => rewritePart(original, format, (part, values) => part.text.replace(tokenFor(values, value), prefix + tokenFor(values, value))), /translation-protected-content/, prefix + original);
		}
	}
});

test('reference-style links can move as whole containers', () => {
	const original = 'Read [the guide][ref] beside $n$.\n\n[ref]: https://example.org';
	const result = rewritePart(original, 'markdown', (part, values) => {
		if (!part.text.includes('Read')) { return part.text; }
		return '对于 ' + tokenFor(values, '$n$') + '，阅读 ' + tokenFor(values, '[') + '指南' + tokenFor(values, '][ref]') + '。';
	});
	assert.equal(elements(parseMarkdown(result), 'a').length, 1);
	assert.match(result, /\[ref\]: https:\/\/example.org/);
});

test('marker-like literals inside destinations stay inside the immutable delimiter', () => {
	for (const [content, format] of [
		['See [the guide](https://example.org/__BC0__).', 'markdown'],
		['<p><a href="https://example.org/__BC0__">Keep <var>a</var></a> with <var>b</var>.</p>', 'html']
	] as const) {
		const translated = translatedContent(content, text => text, format);
		if (format === 'html') { assert.equal(translated, content); }
		else { assert.equal(elements(parseMarkdown(translated), 'a')[0].properties.href, 'https://example.org/__BC0__'); }
	}
	assert.throws(() => rewritePart('<p><a href="/__BC0__">Keep <var>a</var></a> with <var>b</var>.</p>', 'html', (part, values) => {
		const a = tokenFor(values, '<var>a</var>'), b = tokenFor(values, '<var>b</var>');
		return part.text.replace(a, '@swap@').replace(b, a).replace('@swap@', b);
	}), /translation-protected-content/);
});

test('actual rejected Flash translations restore with immutable IDs under the new contract', () => {
	for (const fixture of translationRealCases) {
		const prepared = translation.prepareStatementTranslation(source(fixture.source, 'html'), 'zh-CN');
		const contentSlots = prepared.slots.filter(slot => slot.field === 'content');
		assert.equal(contentSlots.length, 1, fixture.problem);
		const available = contentSlots[0].tokens.slice(), renamed = new Map<string, string>();
		for (const [oldToken, value] of Object.entries(fixture.originalMapping)) {
			if (value === '<p>' || value === '</p>') { renamed.set(oldToken, ''); continue; }
			const index = available.findIndex(key => prepared.protected[key] === value);
			assert.ok(index >= 0, fixture.problem + ' missing ' + value);
			renamed.set(oldToken, available.splice(index, 1)[0]);
		}
		assert.equal(available.length, 0, fixture.problem);
		const translated = fixture.actualResponse.replace(/__BC\d+__/g, key => renamed.get(key)!);
		const result = translation.applyStatementTranslation(prepared, prepared.parts.map(part => part.id === contentSlots[0].partId ? { ...part, text: translated } : part));
		const expected = fixture.actualResponse.replace(/__BC\d+__/g, key => fixture.originalMapping[key as keyof typeof fixture.originalMapping]!);
		assert.equal(result.sections[0].content, expected, fixture.problem);
	}
});

test('English word hyphens before a formula are not a numeric minus sign', () => {
	const original = '<p>Given a length-<var>N</var> sequence <var>A</var>.</p>';
	assert.equal(rewritePart(original, 'html', (part, values) => part.text.includes('Given') ? '给定序列 ' + tokenFor(values, '<var>A</var>') + '，长度为 ' + tokenFor(values, '<var>N</var>') + '。' : part.text), '<p>给定序列 <var>A</var>，长度为 <var>N</var>。</p>');
	assert.throws(() => rewritePart(original, 'html', (part, values) => part.text.includes('Given') ? '给定长度为 -' + tokenFor(values, '<var>N</var>') + ' 的序列 ' + tokenFor(values, '<var>A</var>') + '。' : part.text), /translation-protected-content:numeric/);
	assert.throws(() => rewritePart(original, 'html', (part, values) => part.text.includes('Given') ? 'Output-' + tokenFor(values, '<var>N</var>') + ' and ' + tokenFor(values, '<var>A</var>') : part.text), /translation-protected-content:numeric/);
});

test('identical title and HTML text do not share Markdown-only protected ranges', () => {
	const content = 'Read `the answer`.';
	const base = source(content, 'html'), input = { ...base, version: { ...base.version, title: content } };
	const prepared = translation.prepareStatementTranslation(input, 'zh-CN');
	const result = translation.applyStatementTranslation(prepared, prepared.parts.map(part => ({ ...part, text: part.text.replace('the answer', '答案') })));
	assert.equal(result.sections[0].content, 'Read `答案`.');
});

test('transparent markup cannot hide numeric joins or signs on inline code', () => {
	for (const [content, format] of [['Read **3** and 10.', 'markdown'], ['<p>Read <b>3</b> and 10.</p>', 'html']] as const) {
		assert.throws(() => rewritePart(content, format, part => part.text.replace(' and ', '')), /translation-protected-content:numeric/);
	}
	assert.throws(() => rewritePart('The bound is `10`.', 'markdown', (part, values) => part.text.replace(tokenFor(values, '`10`'), '-' + tokenFor(values, '`10`'))), /translation-protected-content:numeric/);
	const entity = translatedContent('Read 10.', text => text.replace('Read ', 'Read &minus;'));
	assert.equal(renderedText(parseMarkdown(entity)), 'Read &minus;10.');
});

test('numeric character entities cannot join other numeric atoms or acquire signs', () => {
	for (const format of ['html', 'markdown'] as const) {
		for (const entity of ['&#49;', '&#x31;']) {
			const prose = 'Keep 10 and ' + entity + ' separate.', content = format === 'html' ? '<p>' + prose + '</p>' : prose;
			for (const mutation of ['joined', 'sign', 'fraction', 'exponent']) {
				assert.throws(() => rewritePart(content, format, (part, values) => {
					if (!part.text.includes('Keep')) { return part.text; }
					const first = tokenFor(values, '10'), second = tokenFor(values, entity);
					return '保留 ' + first + (mutation === 'joined' ? '' : mutation === 'sign' ? ' 和 -' : mutation === 'fraction' ? '.' : 'e+') + second + '。';
				}), /translation-protected-content:numeric/, format + ':' + entity + ':' + mutation);
			}
			const translated = rewritePart(content, format, (part, values) => part.text.includes('Keep') ? '分别保留 ' + tokenFor(values, entity) + ' 和 ' + tokenFor(values, '10') + '。' : part.text);
			assert.equal(renderedText(parseMarkdown(translated)), '分别保留 1 和 10。');
		}
	}
});

test('shortcut and collapsed references preserve escaped and entity-encoded label identities', () => {
	for (const label of ['a\\]b', 'a&amp;b', 'a\\*b']) {
		for (const suffix of ['', '[]']) {
			const content = 'Read [' + label + ']' + suffix + '.\n\n[' + label + ']: https://example.org';
			const translated = translatedContent(content, text => text.replace('Read', '阅读').replace('a', '甲'));
			const links = elements(parseMarkdown(translated), 'a');
			assert.equal(links.length, 1, label + suffix);
			assert.equal(links[0].properties.href, 'https://example.org/');
			assert.match(renderedText(links[0]), /^甲/);
		}
	}
});

test('inline HTML spanning Markdown paragraphs stays fixed while both paragraphs translate', () => {
	const content = translatedContent('Read <span>first\n\nsecond</span>.', text => text.replace('Read', '阅读').replace('first', '第一段').replace('second', '第二段'));
	assert.equal(content, '阅读 <span>第一段\n\n第二段</span>\\.');
	assert.match(renderedText(parseMarkdown(content)), /阅读 第一段[\s\S]*第二段/);
});

test('mixed block siblings do not freeze the order of a preceding inline run', () => {
	const result = rewritePart('<div>Read <var>a</var> with <code>b</code> here.<p>Next.</p></div>', 'html', (part, values) => part.text.includes('Read') ? '先读 ' + tokenFor(values, '<code>b</code>') + '，再读 ' + tokenFor(values, '<var>a</var>') + '。' : part.text);
	assert.equal(result, '<div>先读 <code>b</code>，再读 <var>a</var>。<p>Next.</p></div>');
});

test('translated shorthand and collapsed reference labels keep their original destination', () => {
	for (const label of ['[guide]', '[guide][]']) {
		const content = 'Read ' + label + '.\n\n[guide]: https://one.example\n[指南]: https://two.example';
		const result = translatedContent(content, text => text.replace('guide', '指南'));
		assert.equal(elements(parseMarkdown(result), 'a')[0].properties.href, 'https://one.example/');
	}
});

test('literal HTML tags inside Markdown code cannot hide the trailing sentence', () => {
	for (const code of ['`<code>`', '`<var>`', '`<style>`']) {
		const content = 'Print ' + code + ' before reading the next line.';
		const result = translatedContent(content, text => text.replace('Print ', '输出 ').replace(' before reading the next line.', ' 后读取下一行。'));
		assert.equal(renderedText(parseMarkdown(result)), '输出 ' + code.slice(1, -1) + ' 后读取下一行。');
	}
});
