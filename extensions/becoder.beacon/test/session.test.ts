/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { suite, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { ChatSession, type Generate } from '../src/session';
import { createGenerator, listModels } from '../src/provider';
import { normalizeBaseURL, providers, secretName, type ProviderId } from '../src/connection';
import { normalizeMath as normalizeMathSource } from '../../becoder.shared/content/math';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import { visit } from 'unist-util-visit';
import { ChatHistory, readHistory, type HistoryData } from '../src/history';
import { readFileSync } from 'fs';
import { createSyntaxRegistry as createRegistry, IncrementalSyntax } from '../../becoder.shared/browser/content/syntax';
import { languages, grammars } from 'beacon-syntax-assets';
import { toolErrorCode, toolErrorMessage } from '../src/toolFeedback';
import { responsesStream } from './responsesFixture';

const createSyntaxRegistry = (wasm: ArrayBuffer) => createRegistry(wasm, async scope => grammars.find(grammar => grammar.scopeName === scope) ?? null);
const mathStructureParser = unified().use(remarkParse);
function normalizeMath(source: string, streaming = false): string {
	const ranges: { start: number; end: number }[] = [];
	visit(mathStructureParser.parse(source), node => {
		if ((node.type === 'code' || node.type === 'inlineCode') && node.position) { ranges.push({ start: node.position.start.offset!, end: node.position.end.offset! }); }
	});
	return normalizeMathSource(source, streaming, (start, end = start + 1) => !ranges.some(range => start < range.end && end > range.start));
}

suite('Beacon safe tool feedback', () => {
	test('legacy_history_error_remains_string', async () => {
		const turn = { provider: 'deepseek', baseURL: providers.deepseek.baseURL, model: 'deepseek-chat', messages: [
			{ role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'old', toolName: 'inspectFile', input: { operation: 'read', path: 'missing' } }] },
			{ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'old', toolName: 'inspectFile', output: { type: 'json', value: { ok: false, path: 'missing', error: 'old safe error' } } }] }
		] };
		const data = readHistory({ version: 1, activeId: 'chat', conversations: [{ id: 'chat', title: 'chat', updatedAt: 1, workspace: [], error: '', messages: [
			{ id: 1, role: 'user', text: 'old', activities: [], status: 'complete' },
			{ id: 2, role: 'assistant', text: '', activities: [], status: 'complete', protocol: [turn], toolResults: [{ id: 'old', path: 'missing', input: { operation: 'read', path: 'missing' }, output: { ok: false, path: 'missing', error: 'old safe error' } }] }
		] }] });
		const chat = new ChatSession(() => {}, () => 'error');
		chat.restore({ messages: data.conversations[0].messages, error: '' });
		await chat.send('next', async function* (messages) {
			const result = messages.find(message => message.role === 'tool');
			assert.deepStrictEqual(result, turn.messages[1]);
			yield { type: 'text', text: 'done' };
		});
		assert.equal(data.conversations[0].messages[1].toolResults?.[0].output.error, 'old safe error');
	});
	test('only owned error codes produce feedback; exceptions and inherited object properties are never displayed', () => {
		for (const [input, expected] of [
			['beacon-page-changed', 'page-changed'], ['Error: notebook-busy', 'busy'],
			['notebook-save-failed; edits remain in the native document', 'save-failed'],
			['Error: private-token C:\\private\\file', 'unavailable'], ['toString', 'unavailable'], ['constructor', 'unavailable']
		] as const) {
			const code = toolErrorCode(input); assert.equal(code, expected);
			assert.equal(toolErrorMessage(code, true).includes('private-token'), false);
			assert.notEqual(toolErrorMessage(code, true), toolErrorMessage(code, false));
		}
	});
});

suite('Beacon default TextMate syntax', () => {
	test('syntax size limits reject before tokenization and agree for full and patch results', async () => {
		let calls = 0;
		const grammar = { tokenizeLine2() { calls++; return { tokens: new Uint32Array([0, 1 << 15]), ruleStack: null, stoppedEarly: false }; } } as never;
		for (const text of ['x'.repeat(20001), 'x\n'.repeat(10001), 'x'.repeat(1000).concat('\n').repeat(513)]) {
			await assert.rejects(() => new IncrementalSyntax(grammar, ['', '#bbb']).patch(text), /syntax-size-budget/);
			await assert.rejects(() => new IncrementalSyntax(grammar, ['', '#bbb']).update(text), /syntax-size-budget/);
		}
		assert.equal(calls, 0);
	});
	test('adjacent tokens with identical presentation share one run without changing source', async () => {
		const syntax = new IncrementalSyntax({ tokenizeLine2() { return { tokens: new Uint32Array([0, 1 << 15, 1, 1 << 15, 2, (2 << 15) | (1 << 11), 3, (2 << 15) | (1 << 11)]), ruleStack: null, stoppedEarly: false }; } } as never, ['', '#bbb', '#abc']);
		assert.deepStrictEqual((await syntax.update('a b;')).lines, [[{ content: 'a ', color: '#bbb', fontStyle: 0 }, { content: 'b;', color: '#abc', fontStyle: 1 }]]);
	});
	test('ordinary long code continues across worker slices instead of losing completed lines', async context => {
		let clock = 0, yields = 0;
		context.mock.method(performance, 'now', () => clock);
		const syntax = new IncrementalSyntax({
			tokenizeLine2() {
				clock += 10;
				return { tokens: new Uint32Array([0, 1 << 15]), ruleStack: null, stoppedEarly: false };
			}
		} as never, ['', '#bbb']);
		const source = Array.from({ length: 200 }, (_, index) => `int value${index};`).join('\n');
		const result = await syntax.patch(source, async () => { yields++; clock += 100; });
		assert.ok(yields > 1, 'A long task yields before continuing its remaining lines');
		assert.equal(result.lines.map(line => line.map(token => token.content).join('')).join('\n'), source);
		const appended = await syntax.patch(source + '\nint next;', async () => { yields++; });
		assert.equal(appended.start, 200);
		assert.equal(appended.lines[0].map(token => token.content).join(''), 'int next;');
	});
	test('a stopped syntax line still rejects the snapshot instead of publishing partial tokens', async () => {
		const syntax = new IncrementalSyntax({ tokenizeLine2() { return { tokens: new Uint32Array([0, 1 << 15]), ruleStack: null, stoppedEarly: true }; } } as never, ['', '#bbb']);
		await assert.rejects(() => syntax.patch('unsafe'), /syntax-time-budget/);
	});
	test('pathological total syntax computation still has a finite budget', async context => {
		let clock = 0;
		context.mock.method(performance, 'now', () => clock);
		const syntax = new IncrementalSyntax({ tokenizeLine2() { clock += 1000; return { tokens: new Uint32Array([0, 1 << 15]), ruleStack: null, stoppedEarly: false }; } } as never, ['', '#bbb']);
		await assert.rejects(() => syntax.patch(Array(20).fill('slow').join('\n'), async () => { }), /syntax-time-budget/);
	});
	test('every fence language has a working grammar and preserves incremental source exactly', async () => {
		const wasm = readFileSync('../../node_modules/vscode-oniguruma/release/onig.wasm');
		const registry = await createSyntaxRegistry(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
		try {
			const scopes = [...new Set(Object.values(languages).map(language => language.scope))];
			assert.ok(scopes.length > 200, 'Load the declared local grammar assets');
			for (const scope of scopes) {
				const grammar = await registry.loadGrammar(scope);
				assert.ok(grammar, scope);
				const tokenizer = new IncrementalSyntax(grammar, registry.getColorMap());
				const source = 'value = 42;\n"hello"\n';
				await tokenizer.update(source.slice(0, 8));
				const result = await tokenizer.update(source);
				assert.equal(result.lines.map(line => line.map(token => token.content).join('')).join('\n'), source, scope);
				assert.deepStrictEqual(result, await new IncrementalSyntax(grammar, registry.getColorMap()).update(source), scope);
			}
		} finally { registry.dispose(); }
	});
	test('worker patches transfer changed lines and retain stable syntax state', async () => {
		const wasm = readFileSync('../../node_modules/vscode-oniguruma/release/onig.wasm');
		const registry = await createSyntaxRegistry(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
		try {
			const grammar = (await registry.loadGrammar('source.cpp'))!;
			const syntax = new IncrementalSyntax(grammar, registry.getColorMap());
			const prefix = 'int first = 1;\nint second = 2;';
			assert.equal((await syntax.patch(prefix)).start, 0);
			const appended = await syntax.patch(prefix + '\nint third = 3;');
			assert.equal(appended.start, 2);
			assert.equal(appended.lineCount, 3);
			assert.equal(appended.lines.length, 1, 'Do not serialize the stable prefix again');
			assert.deepEqual((await syntax.patch(prefix + '\nint third = 3;')).lines, []);
			assert.equal((await syntax.patch(prefix)).lineCount, 2, 'Shortening removes old lines');
			const replacement = await syntax.patch('/* comment\nint second = 2;');
			assert.equal(replacement.start, 0);
			assert.deepEqual(replacement.lines, (await new IncrementalSyntax(grammar, registry.getColorMap()).update('/* comment\nint second = 2;')).lines);
		} finally { registry.dispose(); }
	});
	test('Python and Shell use the BeCoder grammar scopes and One Monokai during unfinished multiline output', async () => {
		const wasm = readFileSync('../../node_modules/vscode-oniguruma/release/onig.wasm');
		const registry = await createSyntaxRegistry(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
		try {
			for (const [language, scope, source] of [
				['python', 'source.python', 'def greet(name: str):\n    """first\n    second"""\n    return f"hello {name}"\n'],
				['shellscript', 'source.shell', '#!/bin/bash\ncat <<EOF\nhello\nEOF\necho "world"\n']
			]) {
				assert.equal(languages[language].scope, scope);
				const grammar = (await registry.loadGrammar(scope))!;
				const tokenizer = new IncrementalSyntax(grammar, registry.getColorMap());
				for (let length = 1; length <= source.length; length += 3) {
					const text = source.slice(0, length);
					assert.deepStrictEqual(await tokenizer.update(text), await new IncrementalSyntax(grammar, registry.getColorMap()).update(text));
				}
				assert.ok((await tokenizer.update(source)).lines.flat().some(token => token.color.toLowerCase() !== '#bbbbbb'));
			}
		} finally { registry.dispose(); }
	});
	test('incremental C/C++ matches one-pass editor tokens across unfinished lines and replacements', async () => {
		const wasm = readFileSync('../../node_modules/vscode-oniguruma/release/onig.wasm');
		const registry = await createSyntaxRegistry(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
		try {
			for (const language of ['source.c', 'source.cpp']) {
				const grammar = (await registry.loadGrammar(language))!;
				const colors = registry.getColorMap();
				const tokenizer = new IncrementalSyntax(grammar, colors);
				const code = '#define VALUE \\\n1\n/* comment\nstill comment */\nint value = 42;\nconst char* s = "hello";\n';
				for (let length = 1; length <= code.length; length += 3) {
					const text = code.slice(0, length);
					assert.deepStrictEqual(await tokenizer.update(text), await new IncrementalSyntax(grammar, colors).update(text));
				}
				const complete = await tokenizer.update(code);
				assert.equal(complete.lines.map(line => line.map(token => token.content).join('')).join('\n'), code);
				const continued = await tokenizer.update(code + 'value++;');
				assert.strictEqual(continued.lines[0], complete.lines[0], 'Unchanged lines retain their token objects');
				assert.deepStrictEqual(await tokenizer.update('int other;'), await new IncrementalSyntax(grammar, colors).update('int other;'));
				assert.ok(complete.lines.flat().some(token => token.content.includes('42') && token.color.toLowerCase() === '#c678dd'), 'Numbers use the editor One Monokai token rule');
			}
			const grammar = (await registry.loadGrammar('source.cpp'))!;
			const raw = 'auto s = R"tag(first\nsecond)tag";\n';
			const incremental = new IncrementalSyntax(grammar, registry.getColorMap());
			await incremental.update(raw.slice(0, 22));
			assert.deepStrictEqual(await incremental.update(raw), await new IncrementalSyntax(grammar, registry.getColorMap()).update(raw));
		} finally { registry.dispose(); }
	});
});

suite('Beacon shared history', () => {
	test('view snapshots keep private material out of the UI and leave durable context intact', async () => {
		const history = new ChatHistory(undefined, async () => { }, () => { }, String, () => [{ name: 'scope', path: 'C:/example' }]);
		const attachment = { id: 'src', source: 'internal' as const, name: 'x.cpp', kind: 'text' as const, path: 'x.cpp', contents: 'attached material', truncated: false };
		await history.session.send('question', async function* () {
			yield { type: 'activity', activity: { id: 'read', type: 'read', path: 'x.cpp', status: 'complete' } };
			yield { type: 'tool-result', result: { id: 'read', input: { operation: 'read', path: 'x.cpp' }, output: { ok: true, path: 'x.cpp', contents: 'tool material' }, path: 'x.cpp' } };
			yield { type: 'web-result', sources: [{ id: 'web-0000000000000001', kind: 'page', url: 'https://example.org/', text: 'source material', title: 'title', truncated: false, retrievedAt: 1 }] };
			yield { type: 'text', text: 'answer', turn: { provider: 'offline', baseURL: '', model: 'fixture', messages: [{ role: 'assistant', content: 'model material' }] } };
		}, undefined, undefined, [attachment]);
		await history.flush();
		history.setDraft('before', [attachment]);
		history.setDraft('after');
		const view = history.viewSnapshot;
		assert.equal(view.messages[0].attachments?.[0].contents, '');
		assert.equal(view.messages[1].sources?.[0].text, '');
		assert.ok(!Object.hasOwn(view.messages[1], 'protocol') && !Object.hasOwn(view.messages[1], 'toolResults'));
		assert.ok(!JSON.stringify(view).includes('material'));
		view.messages[1].activities[0].path = 'mutated';
		view.messages[0].attachments![0].name = 'mutated';
		view.history[0].workspace[0].name = 'mutated';
		history.draft.attachments[0].name = 'mutated';
		const record = history.checkpoint.conversations[0];
		assert.deepStrictEqual(record.draft, { text: 'after', attachments: [attachment] });
		assert.equal(record.workspace[0].name, 'scope');
		assert.deepStrictEqual(record.messages[0].attachments, [attachment]);
		assert.equal(record.messages[1].activities[0].path, 'x.cpp');
		assert.equal(record.messages[1].toolResults?.[0].output.contents, 'tool material');
		assert.equal(record.messages[1].sources?.[0].text, 'source material');
		assert.equal(record.messages[1].protocol?.[0].messages[0].content, 'model material');
		await history.dispose();
	});
	test('one delta publishes matching text and protocol together and owns the supplied protocol', async () => {
		const observations: string[] = [];
		const history = new ChatHistory(undefined, async () => { }, () => {
			const snapshot = history.session.snapshot;
			const reply = snapshot.messages.at(-1);
			if (snapshot.busy && reply?.protocol?.length) { observations.push(reply.text); }
		}, String);
		const part = { role: 'assistant' as const, content: 'first' };
		await history.session.send('question', async function* () {
			yield { type: 'text', text: 'first', turn: { provider: 'offline', baseURL: '', model: 'fixture', messages: [part] } };
			part.content = 'mutated outside';
		});
		await history.flush();
		assert.deepStrictEqual(observations, ['first']);
		assert.equal(history.currentConversation?.messages.at(-1)?.protocol?.[0].messages[0].content, 'first');
		await history.dispose();
	});

	test('streaming avoids cloning settled protocol on every notification and captures the latest in-flight write', async t => {
		const seed: HistoryData = { version: 1, activeId: 'active', conversations: [{
			id: 'active', title: 'first', workspace: [], updatedAt: 1, error: '', messages: [
				{ id: 1, role: 'user', text: 'first', status: 'complete', activities: [] },
				{ id: 2, role: 'assistant', text: 'old answer', status: 'complete', activities: [], protocol: [{ provider: 'offline', baseURL: '', model: 'fixture', messages: [{ role: 'assistant', content: 'old answer' }] }] }
			]
		}] };
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const writes: HistoryData[] = [];
		const history = new ChatHistory(seed, async data => {
			writes.push(data);
			if (writes.length === 1) { started.resolve(); await release.promise; }
			return data;
		}, () => { }, String);
		const clone = globalThis.structuredClone;
		let oldCopies = 0;
		t.mock.method(globalThis, 'structuredClone', (value: { id?: number; protocol?: unknown }) => {
			if (value?.id === 2 && value.protocol) { oldCopies++; }
			return clone(value);
		});
		const pending = history.session.send('second', async function* () {
			for (let i = 0; i < 16; i++) { yield { type: 'text', text: 'x' }; }
			void history.flush();
			await started.promise;
			yield { type: 'text', text: 'y' };
			const current = history.currentConversation!;
			assert.equal(current.messages.at(-1)?.text, 'x'.repeat(16) + 'y');
			current.messages[1].text = 'external mutation';
			release.resolve();
			yield { type: 'text', text: 'z' };
		});
		await pending;
		release.resolve();
		await history.flush();
		assert.equal(writes[0].conversations[0].messages.at(-1)?.text, 'x'.repeat(16));
		assert.equal(writes[0].conversations[0].messages.at(-1)?.activeStartedAt, undefined);
		const latest = writes.at(-1)!.conversations[0];
		assert.equal(latest.messages.at(-1)?.text, 'x'.repeat(16) + 'yz');
		assert.equal(latest.messages.at(-1)?.status, 'complete');
		assert.equal(latest.messages[1].text, 'old answer');
		assert.equal(latest.messages[1].protocol?.[0].messages[0].content, 'old answer');
		assert.ok(oldCopies <= 4, 'Settled protocol is copied only at snapshot boundaries, got ' + oldCopies);
		await history.dispose();
	});
	const answer: Generate = async function* () { yield { type: 'reasoning', text: 'short internal trace' }; yield { type: 'text', text: 'answer' }; };
	test('new chats retain history; reload restores the active conversation and isolated model context', async () => {
		let saved: HistoryData | undefined;
		const history = new ChatHistory(undefined, async data => { saved = structuredClone(data); }, () => { }, () => 'error');
		await history.session.send('first question', answer, { provider: 'moonshot', model: 'kimi-test' });
		const first = history.snapshot.activeId;
		history.newConversation();
		await history.session.send('second question', answer);
		assert.equal(history.snapshot.history.length, 2);
		history.open(first);
		history.rename(first, 'Renamed');
		await history.flush();
		const reopened = new ChatHistory(saved, async () => { }, () => { }, () => 'error');
		assert.equal(reopened.snapshot.activeId, first);
		assert.equal(reopened.snapshot.messages[1].model, 'kimi-test');
		assert.equal(reopened.snapshot.messages[1].reasoning, 'short internal trace');
		assert.equal(reopened.snapshot.history.find(item => item.id === first)?.title, 'Renamed');
		await reopened.session.send('followup', async function* (messages) {
			assert.deepStrictEqual(messages.map(item => item.content), ['first question', 'answer', 'followup']);
			yield { type: 'text', text: 'followup answer' };
		});
		const otherWorkspace = new ChatHistory(saved, async () => { }, () => { }, () => 'error');
		assert.equal(otherWorkspace.snapshot.history.length, 2);
		await Promise.all([history.dispose(), reopened.dispose(), otherWorkspace.dispose()]);
	});
	test('busy sessions cannot switch, rename or delete; restored interrupted output is paused', async () => {
		let saved: HistoryData | undefined;
		const history = new ChatHistory(undefined, async data => { saved = structuredClone(data); }, () => { }, () => 'error');
		await history.session.send('old chat', answer);
		const old = history.snapshot.activeId;
		history.newConversation();
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		const running = history.session.send('new chat', async function* () { yield { type: 'text', text: 'partial' }; await gate; });
		await Promise.resolve();
		await Promise.resolve();
		const active = history.snapshot.activeId;
		history.open(old); history.newConversation(); history.remove(active); history.rename(active, 'changed');
		assert.equal(history.snapshot.activeId, active);
		assert.equal(history.snapshot.history.find(item => item.id === active)?.title, 'new chat');
		await history.flush();
		const restored = new ChatHistory(saved, async () => { }, () => { }, () => 'error');
		assert.equal(restored.snapshot.busy, false);
		assert.equal(restored.snapshot.messages.at(-1)?.status, 'stopped');
		history.session.stop(); release(); await running;
		await Promise.all([history.dispose(), restored.dispose()]);
	});
	test('deleting the active chat persists removal without deleting other chats', async () => {
		let saved: HistoryData | undefined;
		const history = new ChatHistory(undefined, async data => { saved = structuredClone(data); }, () => { }, () => 'error');
		await history.session.send('keep', answer);
		history.newConversation();
		await history.session.send('delete', answer);
		history.remove(history.snapshot.activeId);
		await history.flush();
		assert.equal(saved?.conversations.length, 1);
		assert.equal(saved?.conversations[0].title, 'keep');
		assert.equal(saved?.activeId, '');
		assert.equal(history.snapshot.messages.length, 0);
		await history.dispose();
	});
	test('serialized writes preserve the latest state; save failures remain visible until retry succeeds', async () => {
		let fail = true;
		let saved: HistoryData | undefined;
		const history = new ChatHistory(undefined, async data => { if (fail) { throw new Error('disk'); } saved = data; }, () => { }, () => 'error');
		await history.session.send('question', answer);
		await history.flush();
		assert.equal(history.snapshot.saveFailed, true);
		fail = false;
		await history.flush();
		assert.equal(history.snapshot.saveFailed, false);
		assert.equal(saved?.conversations[0].messages[1].text, 'answer');
		await history.dispose();
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		const writes: HistoryData[] = [];
		const queued = new ChatHistory(undefined, async data => { writes.push(data); if (writes.length === 1) { await gate; } }, () => { }, () => 'error');
		await queued.session.send('one', answer);
		await Promise.resolve();
		queued.rename(queued.snapshot.activeId, 'latest');
		const flush = queued.flush();
		release(); await flush;
		assert.equal(writes.at(-1)?.conversations[0].title, 'latest');
		await queued.dispose();
	});
	test('malformed history is rejected and caller data is never mutated', () => {
		assert.throws(() => readHistory({ version: 2, conversations: [] }));
		assert.throws(() => readHistory({ version: 1, activeId: 'missing', conversations: [] }));
		const input: HistoryData = { version: 1, activeId: '', conversations: [] };
		readHistory(input).activeId = 'changed';
		assert.equal(input.activeId, '');
	});
});

suite('Beacon math delimiters', () => {
	test('Markdown code ranges protect nested containers, embedded fences and CRLF', () => {
		for (const source of [
			'> ```cpp\n> auto s="```";\n> auto t="\\(x\\)";\n> ```',
			'- ```cpp\n  auto s="```";\n  auto t="\\(x\\)";\n  ```',
			'> - ```cpp\r\n>   auto s="```";\r\n>   auto t="\\(x\\)";\r\n>   ```',
			'> ```cpp\n> auto s="```";\n> auto t="\\(x\\)";\n',
			'> ```cpp\n> auto s="```";\n> auto t="$pending";\n',
			'`\\(inline\\)`\n\n    \\(indented\\)\r\n\t$pending'
		]) {
			assert.equal(normalizeMath(source), source);
			assert.equal(normalizeMath(source, true), source);
		}
		assert.equal(normalizeMath('> ```cpp\n> \\(x\\)\n> ```\n\nText \\(y\\).'), '> ```cpp\n> \\(x\\)\n> ```\n\nText $y$.');
	});
	test('unfinished prose math never consumes a closing delimiter from code or appends into a fence', () => {
		for (const code of ['```cpp\nauto end="\\)";\n```', '`\\)`', '> ```cpp\n> auto end="\\)";\n> ```']) {
			const source = 'Text \\(unfinished\n\n' + code;
			assert.equal(normalizeMath(source, true), source.replace('\\(unfinished', '\\\\(unfinished'));
		}
	});
	test('source without math delimiters stays verbatim, including unfinished fences and CRLF', () => {
		for (const source of ['plain [text] (text)', '```cpp\r\nconst char* path = "C:\\\\temp";\r\n', '  ~~~~cpp\n`unfinished\n', '\\) \\] \\\\ escaped', '    indented\r\n\tcode\n']) {
			assert.equal(normalizeMath(source), source);
			assert.equal(normalizeMath(source, true), source);
		}
	});
	test('streaming math preserves indented code and following prose', () => {
		for (const source of ['    echo $HOME', '\techo $HOME\n\nNext paragraph.', '    \\(literal\n\nNext paragraph.']) {
			assert.equal(normalizeMath(source, true), source);
		}
	});
	test('normalizes TeX inline/display math while preserving dollars and ordinary brackets', () => {
		assert.equal(normalizeMath('A \\(x^2\\) B'), 'A $x^2$ B');
		assert.equal(normalizeMath('\\[x^2\\]'), '$$x^2$$');
		assert.equal(normalizeMath('$x$ $$y$$ (z) [w]'), '$x$ $$y$$ (z) [w]');
	});
	test('moves multiline display delimiters onto their own lines without swallowing later prose', () => {
		const source = '$$f(x)=\\sum_{n=0}^{\\infty}x^n\n=f(0)+x+\\cdots$$\n\nFollowing paragraph.';
		assert.equal(normalizeMath(source), '$$\nf(x)=\\sum_{n=0}^{\\infty}x^n\n=f(0)+x+\\cdots\n$$\n\nFollowing paragraph.');
	});
	test('does not rewrite code fences, inline code, indented code or escaped slashes', () => {
		const input = '```cpp\n\\(x\\)\n```\n`\\[y\\]`\n\n    \\(z\\)\n\\\\(literal)';
		assert.equal(normalizeMath(input), input);
	});
	test('unfinished streaming formula remains readable and becomes math when closed', () => {
		assert.equal(normalizeMath('\\(x'), '\\\\(x');
		assert.equal(normalizeMath('\\(x\\)'), '$x$');
		assert.equal(normalizeMath('推导中：$x^2', true), '推导中：$x^2$');
		assert.equal(normalizeMath('$$\n\\sum_{i=1}^{n} i', true), '$$\n\\sum_{i=1}^{n} i\n$$');
		assert.equal(normalizeMath('当前行内式：\\[\\frac{a}{b}', true), '当前行内式：$$\\frac{a}{b}$$');
		assert.equal(normalizeMath('```cpp\n$notMath\n', true), '```cpp\n$notMath\n');
	});
});

suite('Beacon window session', () => {
	test('installed AI SDK/provider sends model parameters and read tool with web disabled and parses DeepSeek SSE', async () => {
		const fetchMock: typeof fetch = async (url, options) => {
			assert.equal(String(url), 'https://api.deepseek.com/chat/completions');
			const body = JSON.parse(String(options?.body));
			assert.equal(body.model, 'deepseek-chat');
			assert.deepStrictEqual(body.messages.filter((message: { role: string }) => message.role !== 'system'), [{ role: 'user', content: 'hello' }]);
			assert.equal(body.messages.filter((message: { role: string }) => message.role === 'system').length, 1);
			assert.ok(body.messages[0].content.includes('# PERSONA_LOAD'));
			assert.deepStrictEqual(body.tools.map((entry: { function: { name: string } }) => entry.function.name), ['inspectFile']);
			assert.equal(body.temperature, 0.7);
			assert.equal(body.top_p, 0.9);
			assert.equal(body.max_tokens, 4096);
			const chunks = [{ reasoning_content: 'thinking' }, { content: 'hello back' }, {}].map((delta, index) => 'data: ' + JSON.stringify({ id: 'test', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: index === 2 ? 'stop' : null }] }) + '\n\n');
			return new Response(chunks.join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
		};
		const session = new ChatSession(() => { }, () => 'provider error');
		await session.send('hello', createGenerator(async () => ({ provider: 'deepseek', ...providers.deepseek, model: 'deepseek-chat', capabilities: { purpose: 'chat', vision: false, reasoning: false, tools: true, source: 'service' }, parameters: { temperature: 0.7, topP: 0.9, maxOutputTokens: 4096 }, apiKey: 'test-key' }), fetchMock, 'workspace', [], false));
		assert.equal(session.snapshot.error, '');
		assert.equal(session.snapshot.messages[1].text, 'hello back');
		assert.equal(session.snapshot.messages[1].reasoning, 'thinking');
	});
	test('AI SDK persists completed workspace reads and replays native tool context on followup', async () => {
		let requestCount = 0;
		const contents = 'private source text';
		const session = new ChatSession(() => { }, () => 'error');
		const fetchMock: typeof fetch = async (_url, options) => {
			const body = JSON.parse(String(options?.body));
			requestCount++;
			if (requestCount === 1) {
				const chunks = [
					{ tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'inspectFile', arguments: '' } }] },
					{ tool_calls: [{ index: 0, function: { arguments: '{"operation":"read","path":"src/main.ts"}' } }] },
					{}
				].map((delta, index) => 'data: ' + JSON.stringify({ id: 'tool-test', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: index === 2 ? 'tool_calls' : null }] }) + '\n\n');
				return new Response(chunks.join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
			}
			assert.ok(body.messages.some((message: { content?: string }) => message.content?.includes(contents)));
			const chunks = [{ content: 'Here is the summary.' }, {}].map((delta, index) => 'data: ' + JSON.stringify({ id: 'tool-test', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: index === 1 ? 'stop' : null }] }) + '\n\n');
			return new Response(chunks.join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
		};
		const generate = createGenerator(async () => ({ provider: 'deepseek', ...providers.deepseek, model: 'deepseek-chat', capabilities: { purpose: 'chat', vision: false, reasoning: false, tools: true, source: 'service' }, parameters: {}, apiKey: 'test-key' }), fetchMock, 'workspace');
		await session.send('Read src/main.ts', generate, undefined, async input => ({ ok: true, path: input.path, contents }));
		assert.equal(requestCount, 2);
		assert.equal(session.snapshot.messages[1].text, 'Here is the summary.');
		assert.deepStrictEqual(session.snapshot.messages[1].activities, [{ id: 'call-1', type: 'read', path: 'src/main.ts', status: 'complete' }]);
		assert.deepStrictEqual(session.snapshot.messages[1].toolResults, [{ id: 'call-1', path: 'src/main.ts', input: { operation: 'read', path: 'src/main.ts' }, output: { ok: true, path: 'src/main.ts', contents } }]);
		await session.send('What did that file contain?', generate);
		assert.equal(requestCount, 3);
	});
	test('multi-turn context contains only user and completed assistant text, without a system prompt', async () => {
		const session = new ChatSession(() => { }, () => 'error');
		const requests: unknown[] = [];
		const generate: Generate = async function* (messages) { requests.push(messages); yield { type: 'reasoning', text: 'private reasoning' }; yield { type: 'text', text: 'answer' }; };
		await session.send('question', generate);
		await session.send('followup', generate);
		assert.deepStrictEqual(requests, [[{ role: 'user', content: 'question' }], [{ role: 'user', content: 'question' }, { role: 'assistant', content: 'answer' }, { role: 'user', content: 'followup' }]]);
		assert.equal(session.snapshot.messages[1].reasoning, 'private reasoning');
	});
	test('workspace tool activity and reasoning are snapshotted separately from answer text', async () => {
		const session = new ChatSession(() => { }, () => 'error');
		await session.send('read package.json', async function* () {
			yield { type: 'activity', activity: { id: 'tool-1', type: 'read', path: 'package.json', status: 'running' } };
			yield { type: 'activity', activity: { id: 'tool-1', type: 'read', path: 'package.json', status: 'complete' } };
			yield { type: 'reasoning', text: 'checking the file' };
			yield { type: 'text', text: 'done' };
		});
		const snapshot = session.snapshot;
		assert.deepStrictEqual(snapshot.messages[1].activities, [{ id: 'tool-1', type: 'read', path: 'package.json', status: 'complete' }]);
		assert.equal(snapshot.messages[1].reasoning, 'checking the file');
		snapshot.messages[1].activities[0].path = 'mutated';
		assert.equal(session.snapshot.messages[1].activities[0].path, 'package.json');
	});
	test('editing a user turn and regenerating a response truncate later context', async () => {
		const session = new ChatSession(() => { }, () => 'error');
		const answer: Generate = async function* () { yield { type: 'text', text: 'answer' }; };
		await session.send('first', answer);
		const userId = session.snapshot.messages[0].id;
		const assistantId = session.snapshot.messages[1].id;
		await session.send('later', answer);
		await session.regenerate(assistantId, async function* (messages) {
			assert.deepStrictEqual(messages, [{ role: 'user', content: 'first' }]);
			yield { type: 'text', text: 'regenerated' };
		});
		assert.deepStrictEqual(session.snapshot.messages.map(message => message.text), ['first', 'regenerated']);
		await session.edit(userId, 'edited first', async function* (messages) {
			assert.deepStrictEqual(messages, [{ role: 'user', content: 'edited first' }]);
			yield { type: 'text', text: 'edited answer' };
		});
		assert.deepStrictEqual(session.snapshot.messages.map(message => message.text), ['edited first', 'edited answer']);
		assert.ok(Number.isFinite(session.snapshot.messages[0].createdAt));
		assert.ok(Number.isFinite(session.snapshot.messages[1].durationMs));
	});
	test('stop keeps ownership until the generator retires and blocks clear/concurrent requests', async () => {
		let resolvePartial!: () => void;
		const partialReady = new Promise<void>(resolve => { resolvePartial = resolve; });
		const session = new ChatSession(() => { if (session.snapshot.messages.at(-1)?.text === 'partial') { resolvePartial(); } }, () => 'error');
		let release!: () => void;
		const barrier = new Promise<void>(resolve => { release = resolve; });
		const generate: Generate = async function* () { yield { type: 'text', text: 'partial' }; await barrier; yield { type: 'text', text: 'late' }; };
		const running = session.send('question', generate);
		await partialReady;
		session.stop();
		session.clear();
		await session.send('ignored', generate);
		assert.equal(session.snapshot.busy, true);
		assert.equal(session.snapshot.messages.length, 2);
		release();
		await running;
		assert.equal(session.snapshot.messages[1].status, 'stopped');
		assert.ok(!session.snapshot.messages[1].text.includes('late'));
		await session.send('followup', async function* (messages) {
			assert.deepStrictEqual(messages, [{ role: 'user', content: 'question' }, { role: 'assistant', content: 'partial' }, { role: 'user', content: 'followup' }]);
			yield { type: 'text', text: 'continued conversation' };
		});
		assert.deepStrictEqual(session.snapshot.messages.map(message => message.text), ['question', 'partial', 'followup', 'continued conversation']);
	});
	test('resume appends to the same answer, retains context and reasoning, and rejects stale or concurrent resumes', async () => {
		const session = new ChatSession(() => { }, () => 'safe error');
		await session.send('question', async function* () { yield { type: 'reasoning', text: 'trace' }; yield { type: 'text', text: '```cpp\nint ' }; session.stop(); });
		const id = session.snapshot.messages[1].id;
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		const running = session.resume(id, async function* (messages) {
			assert.deepStrictEqual(messages.slice(0, -1), [{ role: 'user', content: 'question' }, { role: 'assistant', content: '```cpp\nint ' }]);
			assert.equal(messages.at(-1)?.role, 'user');
			assert.ok(String(messages.at(-1)?.content).includes('appended to the existing answer'));
			yield { type: 'text', text: 'a;' };
			await gate;
			yield { type: 'text', text: '\n```' };
		});
		await session.resume(id, async function* () { assert.fail('duplicate resume started'); });
		await session.send('blocked', async function* () { assert.fail('concurrent send started'); });
		release(); await running;
		assert.deepStrictEqual(session.snapshot.messages.map(message => message.text), ['question', '```cpp\nint a;\n```']);
		assert.equal(session.snapshot.messages[1].id, id);
		assert.equal(session.snapshot.messages[1].reasoning, 'trace');
		assert.equal(session.snapshot.messages[1].status, 'complete');
		await session.resume(id, async function* () { assert.fail('completed answer resumed'); });
		await session.send('next', async function* () { yield { type: 'text', text: 'next answer' }; });
		await session.resume(id, async function* () { assert.fail('superseded answer resumed'); });
	});
	test('repeated pause, failed continuation, reload and regeneration preserve the correct prefix', async () => {
		const session = new ChatSession(() => { }, () => 'safe error');
		await session.send('question', async function* () { session.stop(); });
		const id = session.snapshot.messages[1].id;
		await session.resume(id, async function* () { yield { type: 'text', text: 'prefix' }; session.stop(); });
		assert.equal(session.snapshot.messages[1].text, 'prefix');
		assert.equal(session.snapshot.messages[1].status, 'stopped');
		await session.resume(id, async function* () { throw new Error('secret'); });
		assert.equal(session.snapshot.error, 'safe error');
		assert.equal(session.snapshot.messages[1].text, 'prefix');
		assert.equal(session.snapshot.messages[1].status, 'stopped');
		await session.resume(id, async function* () { });
		assert.equal(session.snapshot.messages[1].status, 'stopped', 'Empty continuation does not mark an unfinished answer complete');
		const restored = new ChatSession(() => { }, () => 'safe error');
		restored.restore(session.snapshot);
		await restored.resume(id, async function* () { yield { type: 'text', text: ' suffix' }; restored.stop(); });
		assert.equal(restored.snapshot.messages[1].text, 'prefix suffix');
		assert.equal(restored.snapshot.messages[1].id, id);
		await restored.regenerate(id, async function* (messages) {
			assert.deepStrictEqual(messages, [{ role: 'user', content: 'question' }]);
			yield { type: 'text', text: 'replacement' };
		});
		assert.deepStrictEqual(restored.snapshot.messages.map(message => message.text), ['question', 'replacement']);
	});
	test('completed protocol survives pause and reload without replaying interrupted tools', async () => {
		let saved: HistoryData | undefined;
		const history = new ChatHistory(undefined, async data => { saved = data; }, () => { }, () => 'error');
		await history.session.send('read file', async function* () {
			yield { type: 'activity', activity: { id: 'call', type: 'read', path: 'main.cpp', status: 'complete' } };
			yield { type: 'tool-result', result: { id: 'call', path: 'main.cpp', input: { operation: 'read', path: 'main.cpp' }, output: { ok: true, path: 'main.cpp', contents: 'int main() {}' } } };
			yield { type: 'activity', activity: { id: 'unfinished', type: 'read', path: 'other.cpp', status: 'running' } };
			yield { type: 'reasoning', text: 'private reasoning' };
			yield { type: 'protocol', turn: { provider: 'deepseek', baseURL: providers.deepseek.baseURL, model: 'deepseek-chat', messages: [{ role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'call', toolName: 'inspectFile', input: { operation: 'read', path: 'main.cpp' } }] }, { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'call', toolName: 'inspectFile', output: { type: 'json', value: { ok: true, contents: 'int main() {}' } } }] }, { role: 'assistant', content: 'This file' }] } };
			yield { type: 'text', text: 'This file' };
			history.session.stop();
		});
		await history.flush();
		const restored = new ChatHistory(saved, async () => { }, () => { }, () => 'error');
		const id = restored.snapshot.messages[1].id;
		await restored.session.resume(id, async function* (messages) {
			assert.deepStrictEqual(messages.map(message => message.role), ['user', 'assistant', 'tool', 'assistant', 'user']);
			assert.ok(JSON.stringify(messages).includes('int main() {}'));
			assert.ok(!JSON.stringify(messages).includes('other.cpp'));
			assert.ok(!JSON.stringify(messages).includes('private reasoning'));
			yield { type: 'activity', activity: { id: 'call', type: 'read', path: 'new.cpp', status: 'complete' } };
			yield { type: 'text', text: ' is C++.' };
		});
		assert.equal(restored.snapshot.messages[1].activities.length, 3, 'Continued tool IDs do not replace previous activities');
		await Promise.all([history.dispose(), restored.dispose()]);
	});
	test('regenerate replaces a failed reply without duplicating the user message or leaking errors', async () => {
		const session = new ChatSession(() => { }, () => 'safe error');
		await session.send('question', async function* () { yield { type: 'text', text: 'partial' }; throw new Error('secret'); });
		assert.equal(session.snapshot.error, 'safe error');
		await session.regenerate(session.snapshot.messages.at(-1)!.id, async function* (messages) { assert.deepStrictEqual(messages, [{ role: 'user', content: 'question' }]); yield { type: 'text', text: 'done' }; });
		assert.equal(session.snapshot.messages.length, 2);
		assert.equal(session.snapshot.messages[1].text, 'done');
		assert.equal(session.snapshot.error, '');
	});
	test('empty response can be regenerated; snapshots cannot mutate host history; new conversation clears memory', async () => {
		const session = new ChatSession(() => { }, () => 'empty');
		await session.send('question', async function* () { });
		assert.equal(session.snapshot.messages[1].status, 'error');
		await session.regenerate(session.snapshot.messages[1].id, async function* () { yield { type: 'text', text: 'answer' }; });
		assert.equal(session.snapshot.messages.length, 2);
		assert.equal(session.snapshot.messages[1].status, 'complete');
		session.snapshot.messages[0].text = 'changed';
		assert.equal(session.snapshot.messages[0].text, 'question');
		session.clear();
		assert.deepStrictEqual(session.snapshot, { messages: [], busy: false, error: '' });
	});
	test('dispose aborts active work and suppresses later UI notifications', async () => {
		let notifications = 0;
		const session = new ChatSession(() => { notifications++; }, () => 'error');
		let release!: () => void;
		const barrier = new Promise<void>(resolve => { release = resolve; });
		const running = session.send('question', async function* (_messages, signal) { await barrier; assert.equal(signal.aborted, true); yield { type: 'text', text: 'late' }; });
		session.dispose();
		const before = notifications;
		release();
		await running;
		assert.equal(notifications, before);
	});
});


suite('Beacon tool completion activity', () => {
	const connection = { provider: 'deepseek' as const, baseURL: 'https://fixture.example', model: 'one', apiKey: 'synthetic', parameters: {}, capabilities: { purpose: 'chat' as const, vision: false, reasoning: false, tools: true, source: 'service' as const } };
	const toolResponse = (calls: { id: string; name: string; input: string }[], text = '') => new Response('data: ' + JSON.stringify({ id: 'completion-activity', choices: [{ index: 0, delta: { ...(text ? { content: text } : {}), tool_calls: calls.map((call, index) => ({ index, id: call.id, type: 'function', function: { name: call.name, arguments: call.input } })) }, finish_reason: null }] }) + '\n\ndata: ' + JSON.stringify({ id: 'completion-activity', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
	const stopAfterCompletion = (session: ChatSession, generate: Generate): Generate => (messages, signal, files, progress, generation) => generate(messages, signal, files, progress, generation && {
		...generation,
		acceptCompletedTool: (...args) => { generation.acceptCompletedTool(...args); session.stop(); }
	});

	for (const outcome of ['success', 'file-error', 'context-error', 'web-error', 'execution-error', 'invalid-input'] as const) {
		test(`completed SDK tool activity survives Stop before result consumption (${outcome})`, async () => {
			const session = new ChatSession(() => { }, String);
			const name = outcome === 'context-error' ? 'readCurrentCode' : outcome === 'web-error' ? 'browseWeb' : 'inspectFile';
			const input = name === 'readCurrentCode' ? '{}' : name === 'browseWeb' ? '{"operation":"search","query":"binary search"}' : JSON.stringify({ operation: outcome === 'invalid-input' ? 'invalid' : 'read', path: 'A.cpp' });
			let requests = 0;
			const generate = createGenerator(async () => connection, async () => { requests++; return toolResponse([{ id: 'completed', name, input }]); }, 'workspace', [], outcome === 'web-error', async () => new Response('', { status: 429 }), {}, {
				names: ['readCurrentCode'], describe: async () => '', execute: async () => ({ error: { code: 'beacon-page-changed', message: 'The page changed.' } })
			});
			await session.send('Read the material', stopAfterCompletion(session, generate), connection, async file => {
				if (outcome === 'invalid-input') { assert.fail('SDK argument rejection must not execute the file read'); }
				if (outcome === 'execution-error') { throw new Error('private exception'); }
				return outcome === 'file-error' ? { ok: false, path: file.path, code: 'protected', failureCode: 'read_failed', error: 'The file could not be read.' } : { ok: true, path: file.path, contents: 'int main() {}' };
			});
			const reply = session.snapshot.messages[1];
			const feedback = outcome === 'success' ? { status: 'complete' } : { status: 'error', error: outcome === 'file-error' ? 'protected' : outcome === 'context-error' ? 'page-changed' : outcome === 'web-error' ? 'rate-limit' : outcome === 'invalid-input' ? 'invalid-input' : 'unavailable' };
			assert.equal(requests, 1);
			assert.equal(reply.status, 'stopped');
			assert.deepStrictEqual(reply.activities, [{ id: 'completed', type: name === 'browseWeb' ? 'web-search' : 'read', path: name === 'browseWeb' ? 'binary search' : name === 'readCurrentCode' ? name : 'A.cpp', ...feedback }]);
			assert.match(JSON.stringify(reply.protocol), /tool-result/);
			if (outcome === 'file-error') { assert.match(JSON.stringify(reply.protocol), /read_failed/); }
		});
	}

	test('a completed image read remains visible to capability checks when stopped before consumption', async () => {
		const session = new ChatSession(() => { }, String);
		const vision = { ...connection, capabilities: { ...connection.capabilities, vision: true } };
		const generate = createGenerator(async () => vision, async () => toolResponse([{ id: 'image', name: 'inspectFile', input: '{"operation":"read","path":"diagram.png"}' }]), 'workspace', [], false);
		await session.send('Read the diagram', stopAfterCompletion(session, generate), vision, async file => ({ ok: true, path: file.path, kind: 'image', mediaType: 'image/png', contents: 'AQID' }));
		const reply = session.snapshot.messages[1];
		assert.equal(reply.status, 'stopped');
		assert.equal(reply.toolResults?.length, 1);
		assert.equal(reply.toolResults[0].output.kind, 'image');
		assert.equal(reply.toolResults[0].id, reply.activities[0].id);
	});

	for (const [scenario, id] of [['long', 'x'.repeat(256)], ['colliding', 'reused']]) {
		test(`resumed SDK activity with a ${scenario} ID preserves the previous activity on reload`, async () => {
			const session = new ChatSession(() => { }, String);
			session.restore({ error: '', messages: [
				{ id: 1, role: 'user', text: 'Read the files', activities: [], status: 'complete' },
				{ id: 2, role: 'assistant', text: 'accepted prefix', activities: [{ id: 'reused:1', type: 'read', path: 'old.cpp', status: 'complete' }], status: 'stopped' }
			] });
			const generate = createGenerator(async () => connection, async () => toolResponse([{ id, name: 'inspectFile', input: '{"operation":"read","path":"new.cpp"}' }]), 'workspace', [], false);
			await session.resume(2, stopAfterCompletion(session, generate), connection, async file => ({ ok: true, path: file.path, contents: 'code' }));
			const saved = JSON.parse(JSON.stringify({ version: 1, activeId: 'chat', conversations: [{ id: 'chat', title: 'chat', updatedAt: 1, error: '', workspace: [], messages: session.snapshot.messages }] }));
			const reply = readHistory(saved).conversations[0].messages[1];
			assert.deepStrictEqual(reply.activities.map(item => item.path), ['old.cpp', 'new.cpp']);
			assert.notEqual(reply.activities[0].id, reply.activities[1].id);
			assert.equal(reply.toolResults?.[0].id, reply.activities[1].id);
			assert.ok(JSON.stringify(reply.protocol).includes(`"toolCallId":"${id}"`));
		});
	}

	test('completed SDK activity uses the resumed offset while another call remains interrupted', async () => {
		const activitiesReady = Promise.withResolvers<void>();
		const session = new ChatSession(() => {
			const snapshot = session.snapshot;
			if (snapshot.messages[1]?.activities.some(activity => activity.id === 'interrupted:1' && activity.status === 'running')) { activitiesReady.resolve(); }
		}, String);
		session.restore({ error: '', messages: [
			{ id: 1, role: 'user', text: 'Read the files', activities: [], status: 'complete' },
			{ id: 2, role: 'assistant', text: 'accepted prefix', activities: [{ id: 'reused', type: 'read', path: 'old.cpp', status: 'error', error: 'protected' }], status: 'stopped' }
		] });
		const generate = createGenerator(async () => connection, async () => toolResponse([
			{ id: 'reused', name: 'inspectFile', input: '{"operation":"read","path":"done.cpp"}' },
			{ id: 'interrupted', name: 'inspectFile', input: '{"operation":"read","path":"waiting.cpp"}' }
		]), 'workspace', [], false);
		await session.resume(2, stopAfterCompletion(session, generate), connection, async (file, signal) => {
			if (file.path === 'done.cpp') { await activitiesReady.promise; return { ok: true, path: file.path, contents: 'completed observation' }; }
			await new Promise<void>((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
			assert.fail('An interrupted read must not return a completed result');
		});
		const reply = session.snapshot.messages[1];
		assert.equal(reply.text, 'accepted prefix');
		assert.deepStrictEqual(reply.activities, [
			{ id: 'reused', type: 'read', path: 'old.cpp', status: 'error', error: 'protected' },
			{ id: 'reused:1', type: 'read', path: 'done.cpp', status: 'complete' },
			{ id: 'interrupted:1', type: 'read', path: 'waiting.cpp', status: 'stopped' }
		]);
		assert.match(JSON.stringify(reply.protocol), /completed observation/);
		assert.doesNotMatch(JSON.stringify(reply.protocol), /"toolCallId":"interrupted"/);
	});

	test('buffered SDK running activity cannot downgrade a completion already accepted by its observer', { timeout: 5000 }, async () => {
		const session = new ChatSession(() => { }, String);
		const completed = Promise.withResolvers<void>();
		let completionObserved = false, bufferedRunning = false, requests = 0;
		const generate = createGenerator(async () => connection, async () => { requests++; return toolResponse([{ id: 'buffered', name: 'inspectFile', input: '{"operation":"read","path":"A.cpp"}' }], 'prefix'); }, 'workspace', [], false);
		const observed: Generate = async function* (messages, signal, files, progress, generation) {
			for await (const delta of generate(messages, signal, files, progress, generation && {
				...generation,
				acceptCompletedTool: (...args) => { generation.acceptCompletedTool(...args); completionObserved = true; completed.resolve(); }
			})) {
				yield delta;
				// Backpressure only the consumer: the real SDK completes its tool while
				// this earlier text delta remains the latest consumed stream event.
				if (delta.type === 'text') { await completed.promise; }
				if (delta.type === 'activity' && delta.activity.status === 'running') { bufferedRunning = completionObserved; session.stop(); }
			}
		};
		await session.send('Read A.cpp', observed, connection, async input => ({ ok: true, path: input.path, contents: 'completed observation' }));
		assert.equal(requests, 1);
		assert.equal(bufferedRunning, true);
		assert.equal(session.snapshot.messages[1].status, 'stopped');
		assert.deepStrictEqual(session.snapshot.messages[1].activities, [{ id: 'buffered', type: 'read', path: 'A.cpp', status: 'complete' }]);
	});

	test('a new SDK step reusing a completed call id still becomes running and can be interrupted', { timeout: 5000 }, async () => {
		let secondRunning = false;
		const session = new ChatSession(() => {
			const snapshot = session.snapshot;
			if (!snapshot.stopping && snapshot.messages[1]?.activities.some(activity => activity.path === 'waiting.cpp' && activity.status === 'running')) { secondRunning = true; session.stop(); }
		}, String);
		let requests = 0;
		const generate = createGenerator(async () => connection, async () => toolResponse([{ id: 'reused', name: 'inspectFile', input: JSON.stringify({ operation: 'read', path: ++requests === 1 ? 'done.cpp' : 'waiting.cpp' }) }]), 'workspace', [], false);
		const safety = setTimeout(() => session.stop(), 1000);
		try {
			await session.send('Read both files', generate, connection, async (input, signal) => {
				if (input.path === 'done.cpp') { return { ok: true, path: input.path, contents: 'first completed' }; }
				await new Promise<void>((_resolve, reject) => { if (signal.aborted) { reject(signal.reason); } else { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); } });
				assert.fail('The second tool must be interrupted');
			});
		} finally { clearTimeout(safety); }
		assert.equal(requests, 2);
		assert.equal(secondRunning, true);
		assert.deepStrictEqual(session.snapshot.messages[1].activities, [{ id: 'reused', type: 'read', path: 'waiting.cpp', status: 'stopped' }]);
		const protocol = JSON.stringify(session.snapshot.messages[1].protocol);
		assert.match(protocol, /first completed/);
		assert.doesNotMatch(protocol, /waiting.cpp/);
	});
});

suite('Beacon provider connections', () => {
	for (const provider of Object.keys(providers) as ProviderId[]) {
		test(provider + ' lists models with isolated credentials and no credential redirects', async () => {
			const selection = { provider, ...providers[provider], baseURL: provider === 'custom' ? 'http://192.0.2.1/v1' : providers[provider].baseURL, parameters: {}, apiKey: provider === 'ollama' ? undefined : 'test-key' };
			let pages = 0;
			const inspected: string[] = [];
			const result = await listModels(selection, new AbortController().signal, async (url, options) => {
				assert.equal(options?.redirect, 'error');
				assert.equal(new Headers(options?.headers).get('Authorization'), provider === 'ollama' ? null : 'Bearer test-key');
				if (provider === 'ollama' && options?.method === 'POST') {
					assert.equal(String(url), 'http://localhost:11434/api/show');
					inspected.push(JSON.parse(String(options.body)).model);
					return Response.json({ capabilities: ['completion'] });
				}
				pages++;
				if (provider === 'bailian') {
					assert.ok(String(url).includes('/api/v1/models?page_no=' + pages));
					return Response.json({ output: { total: 2, models: [{ model: pages === 1 ? 'b' : 'a' }] } });
				}
				assert.equal(String(url), selection.baseURL + '/models');
				return Response.json({ data: [{ id: 'b' }, { id: 'a' }, { id: 'b' }] });
			});
			assert.deepStrictEqual(result.map(({ id, provider }) => ({ id, provider })), [{ id: 'a', provider }, { id: 'b', provider }]);
			assert.equal(pages, provider === 'bailian' ? 2 : 1);
			assert.deepStrictEqual(inspected.sort(), provider === 'ollama' ? ['a', 'b'] : []);
		});
		if (provider === 'deepseek') { continue; }
		test(provider + ' streams only answer text through the installed adapter', async () => {
			const session = new ChatSession(() => { }, () => 'error');
			const baseURL = provider === 'custom' ? 'http://192.0.2.1/v1' : providers[provider].baseURL;
			await session.send('hello', createGenerator(async () => ({ provider, baseURL, model: 'selected-model', parameters: {}, apiKey: provider === 'ollama' ? undefined : 'test-key' }), async (url, options) => {
				assert.equal(String(url), baseURL + (provider === 'custom' ? '/responses' : '/chat/completions'));
				const body = JSON.parse(String(options?.body));
				assert.equal(body.model, 'selected-model');
				assert.equal(body.temperature, undefined);
				assert.equal(body.top_p, undefined);
				assert.equal(provider === 'custom' ? body.max_output_tokens : body.max_tokens, 8192);
				assert.equal(options?.redirect, 'error');
				if (provider === 'custom') { return responsesStream('answer', undefined, true); }
				const chunks = [{ reasoning_content: 'thinking' }, { content: 'answer' }, {}].map((delta, index) => 'data: ' + JSON.stringify({ id: 'test', model: 'selected-model', choices: [{ index: 0, delta, finish_reason: index === 2 ? 'stop' : null }] }) + '\n\n');
				return new Response(chunks.join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
			}));
			assert.equal(session.snapshot.error, '');
			assert.equal(session.snapshot.messages[1].text, 'answer');
			assert.equal(session.snapshot.messages[1].reasoning, provider === 'custom' ? 'inspect the evidence' : 'thinking');
		});
	}
	test('invalid URLs, unauthorized responses and malformed model lists are rejected', async () => {
		assert.equal(new Set(Object.keys(providers).map(id => secretName(id as ProviderId))).size, 5);
		assert.equal(normalizeBaseURL('http://localhost:11434/v1/', 'ollama'), 'http://localhost:11434/v1');
		for (const url of ['http://api.deepseek.com', 'https://user:secret@example.com', 'https://example.com?key=secret']) { assert.throws(() => normalizeBaseURL(url, 'deepseek')); }
		const connection = { provider: 'deepseek' as const, ...providers.deepseek, parameters: {}, apiKey: 'test-key' };
		await assert.rejects(listModels(connection, new AbortController().signal, async () => new Response('private details', { status: 401 })), { message: 'provider-request-failed', statusCode: 401 });
		await assert.rejects(listModels(connection, new AbortController().signal, async () => Response.json({ data: [null] })), /invalid-model-list/);
		const controller = new AbortController(); controller.abort();
		await assert.rejects(listModels(connection, controller.signal, async (_url, options) => { options?.signal?.throwIfAborted(); return Response.json({ data: [] }); }), { name: 'AbortError' });
	});
});

test('quote is tied to an exact completed answer, not a reused id or adjacent turn', async () => {
	const session = new ChatSession(() => {}, () => 'error');
	const respond: Generate = async function* () {
		yield { type: 'reasoning', text: 'private reasoning' };
		yield { type: 'text', text: 'the full **answer**' };
	};
	await session.send('original', respond);
	const { id, answerRevision } = session.viewSnapshot.messages[1];
	assert.ok(answerRevision);
	assert.deepEqual(session.quote(id, answerRevision), { question: 'original', answer: 'the full **answer**' });
	assert.equal(session.quote(id - 1, answerRevision), undefined);
	assert.equal(session.snapshot.messages[1].answerRevision, undefined);
	session.restore({ messages: session.snapshot.messages, error: '' });
	assert.equal(session.quote(id, answerRevision), undefined);
	const copy = session.viewSnapshot.messages[1];
	await session.regenerate(id, respond);
	assert.equal(session.quote(id, copy.answerRevision!), undefined);
	session.dispose();
});
