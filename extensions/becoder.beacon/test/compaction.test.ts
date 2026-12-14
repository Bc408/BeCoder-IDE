/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelMessage } from 'ai';
import { effectiveUnits, prefixFingerprint, selectCompaction, projectCompaction, compactBeaconContext, type BeaconCompaction } from '../src/compaction';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { Message } from '../src/session';
import { ChatHistory, type HistoryData } from '../src/history';
import { createGenerator } from '../src/provider';
import { defaultCapabilities } from '../src/models';
import { fileModelOutput } from '../src/session';
import type { Connection } from '../src/connection';
import { BeaconContextClient } from '../src/context';
import { ContextTools, type ContextAccess } from '../src/contextTools';
import { responsesStream } from './responsesFixture';
import { RequestRejectedError, RequestRecoveryError } from '../src/requestRecovery';

const response = (text: string) => new Response('data: ' + JSON.stringify({ id: 'fixture', choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }) + '\n\ndata: ' + JSON.stringify({ id: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });

const source = { provider: 'fixture', baseURL: 'https://fixture.example', model: 'one' };
const messages = (): Message[] => Array.from({ length: 4 }, (_, index) => ({ id: index + 1, role: index % 2 ? 'assistant' : 'user', text: `original ${index}`, activities: [], status: 'complete' }));

test('summary_declarations_use_kind_specific_fixed_ids', async () => {
	const signal = new AbortController().signal;
	const state = { slot: 'fixed', root: 'C:/practice', usable: true, workspaceState: 'ready', mode: 'spot', epoch: 1, busy: false, runtimeBusy: false, collectionPending: false, recent: [] };
	const client = new BeaconContextClient(async (operation, input) => {
		if (operation === 'context') { return state; }
		if (operation === 'listRecords') { return [{ id: 'unread', problem: { oj: 'luogu', problemId: 'P1001' }, filePath: null, viewedAt: 'now' }]; }
		const { kind, id } = input as { kind: string; id: string };
		return kind === 'run' ? { id, source: 'runner', operation: 'run', startedAt: '2026-11-26T00:00:00Z', status: 'completed', program: { filePath: null }, compile: { status: 'succeeded' }, runs: [] } : { id, problem: { oj: 'luogu', problemId: 'P1001' }, filePath: null, observedAt: 'now', submission: {}, result: { rawStatus: 'AC' } };
	});
	await client.refresh(); const tools = new ContextTools(client, client.captureScope());
	await tools.execute('readProblemRecord', {}, signal);
	assert.deepEqual(tools.compactionView().names, []);
	await tools.execute('readRunRecord', { id: 'run:a' }, signal);
	await tools.execute('readVerdictRecord', { id: 'verdict:b' }, signal);
	const view = tools.compactionView();
	assert.deepEqual(view.names, ['readRunRecord', 'readVerdictRecord']);
	let calls = 0;
	const model = createOpenAICompatible({ name: 'fixture', baseURL: 'https://fixture.example', fetch: async (_url, init) => {
		calls++; const body = JSON.parse(String(init?.body));
		assert.deepEqual(body.tools.map((entry: { function: { name: string } }) => entry.function.name), ['readRunRecord', 'readVerdictRecord']);
		for (const entry of body.tools) {
			assert.deepEqual(entry.function.parameters.required, ['id']);
			assert.deepEqual(Object.keys(entry.function.parameters.properties), ['id']);
			assert.deepEqual(entry.function.parameters.properties.id.enum, [entry.function.name === 'readRunRecord' ? 'run:a' : 'verdict:b']);
		}
		return response('{"summary":"The fixed historical records were preserved."}');
	} })('one');
	await compactBeaconContext({ model, summaryTargetTokens: 1000, units: effectiveUnits(messages()), tail: [], context: view, steps: { remaining: 20 }, prepared: { source, phase: 'compaction', limits: { contextWindow: 65536, maxInputTokens: 49152, maxOutputTokens: 4096 }, instructions: '', activeTools: [], messages: [], media: [], projectionFingerprint: '', contractFingerprint: '', unitFingerprints: [] } }, signal);
	assert.equal(calls, 1);
	assert.ok((await view.execute('readRunRecord', { id: 'verdict:b' }, signal)).error);
	assert.ok((await view.execute('readRunRecord', { latest: true }, signal)).error);
	assert.ok(tools.names.includes('readProblemRecord'));
	assert.ok(!(await tools.execute('readProblemRecord', {}, signal)).error);
});

test('summary_without_fixed_records_has_no_tools', async () => {
	const signal = new AbortController().signal;
	const noHook: ContextAccess = { names: ['readRunRecord'], describe: async () => '', execute: async () => { assert.fail('no tool should execute'); } };
	const model = createOpenAICompatible({ name: 'fixture', baseURL: 'https://fixture.example', fetch: async (_url, init) => {
		assert.equal(JSON.parse(String(init?.body)).tools, undefined);
		return response('{"summary":"History only."}');
	} })('one');
	await compactBeaconContext({ model, summaryTargetTokens: 1000, units: effectiveUnits(messages()), tail: [], context: noHook, steps: { remaining: 20 }, prepared: { source, phase: 'compaction', limits: { contextWindow: 65536, maxInputTokens: 49152, maxOutputTokens: 4096 }, instructions: '', activeTools: [], messages: [], media: [], projectionFingerprint: '', contractFingerprint: '', unitFingerprints: [] } }, signal);
});

test('summary_rejects_cross_kind_ids_before_execution_and_projects_success_notes', async () => {
	let requests = 0, reads = 0;
	const context: ContextAccess = { names: ['readRunRecord'], fixedRecordIds: () => ({ readRunRecord: ['run:a'] }), describe: async () => '', execute: async (name, input) => { reads++; assert.equal(name, 'readRunRecord'); assert.deepEqual(input, { id: 'run:a' }); return { record: { id: 'run:a', source: 'runner', compile: { status: 'succeeded' }, runs: [] } }; } };
	const model = createOpenAICompatible({ name: 'fixture', baseURL: 'https://fixture.example', fetch: async (_url, init) => {
		const body = JSON.parse(String(init?.body)); requests++;
		if (requests > 1) {
			const output = JSON.parse(body.messages.findLast((message: { role: string }) => message.role === 'tool').content);
			if (requests === 2) { assert.deepEqual(output, { ok: false, error: { code: 'invalid_arguments', message: 'The tool arguments do not match its declared parameters. Supply the required fields and permitted values.' } }); }
			else { assert.match(JSON.stringify(output.notes), /Runner does not automatically check answers/); }
		}
		if (requests === 3) { return response('{"summary":"A retained run was read, without an answer verdict."}'); }
		return new Response('data: ' + JSON.stringify({ id: 'fixed-sdk', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'fixed-' + requests, type: 'function', function: { name: 'readRunRecord', arguments: JSON.stringify({ id: requests === 1 ? 'verdict:b' : 'run:a' }) } }] }, finish_reason: null }] }) + '\n\ndata: ' + JSON.stringify({ id: 'fixed-sdk', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
	} })('one');
	await compactBeaconContext({ model, summaryTargetTokens: 1000, units: effectiveUnits(messages()), tail: [], context, steps: { remaining: 20 }, prepared: { source, phase: 'compaction', limits: { contextWindow: 65536, maxInputTokens: 49152, maxOutputTokens: 4096 }, instructions: '', activeTools: [], messages: [], media: [], projectionFingerprint: '', contractFingerprint: '', unitFingerprints: [] } }, new AbortController().signal);
	assert.equal(reads, 1); assert.equal(requests, 3);
});
test('compaction supplies the retained current question once when it also belongs to the covered prefix', async () => {
	const question: ModelMessage = { role: 'user', content: 'CURRENT_QUESTION:' + 'x'.repeat(28500) };
	const units = [{ key: '1:user', messageId: 1, unitIndex: 0, isUserQuestion: true, messages: [question], fingerprint: 'current' }];
	let calls = 0;
	const model = createOpenAICompatible({ name: 'fixture', baseURL: 'https://fixture.example', apiKey: 'synthetic', fetch: async (_url, init) => {
		calls++; const body = JSON.parse(String(init?.body));
		assert.equal(JSON.stringify(body.messages).split('CURRENT_QUESTION:').length - 1, 1);
		return response('{"summary":"The original current question remains in the retained tail."}');
	} })('one');
	const result = await compactBeaconContext({ model, summaryTargetTokens: 1000, units, tail: [question, { role: 'tool', content: [] }], steps: { remaining: 20 }, prepared: { source, phase: 'compaction', limits: { contextWindow: 65536, maxInputTokens: 49152, maxOutputTokens: 4096 }, instructions: 'test', activeTools: [], messages: [], media: [], projectionFingerprint: 'p', contractFingerprint: 'c', unitFingerprints: [] } }, new AbortController().signal);
	assert.ok(result.summary); assert.equal(calls, 1);
});
test('summary is valid across tail edits and append, but invalid inside covered prefix', () => {
	const raw = messages(), units = effectiveUnits(raw, source);
	const checkpoint: BeaconCompaction = { schemaVersion: 1, summary: 'Earlier discussion', createdAt: 1, coveredThrough: { messageId: units[1].messageId, unit: units[1].unitIndex }, prefixSha256: prefixFingerprint(units.slice(0, 2)) };
	assert.deepEqual(selectCompaction(units, [checkpoint]), checkpoint);
	assert.equal(selectCompaction(units, [{ ...checkpoint, retainedQuestionId: units[2].messageId }]), undefined);
	raw[3].text = 'tail edited'; raw.push({ id: 5, role: 'user', text: 'append', activities: [], status: 'complete' });
	assert.deepEqual(selectCompaction(effectiveUnits(raw, source), [checkpoint]), checkpoint);
	raw[0].text = 'changed permission'; assert.equal(selectCompaction(effectiveUnits(raw, source), [checkpoint]), undefined);
});
test('summary projection leaves raw messages untouched and retains current question', () => {
	const raw = messages(), before = structuredClone(raw), units = effectiveUnits(raw, source);
	const checkpoint: BeaconCompaction = { schemaVersion: 1, summary: 'earlier', createdAt: 1, coveredThrough: { messageId: units[2].messageId, unit: units[2].unitIndex }, prefixSha256: prefixFingerprint(units.slice(0, 3)) };
	const projected = JSON.stringify(projectCompaction(units, checkpoint));
	assert.ok(projected.includes('earlier')); assert.ok(projected.includes('original 2')); assert.deepEqual(raw, before);
});

for (const scenario of ['saved summary', 'another compaction', 'stopped after compaction before output']) {
	test(`resuming a compacted answer retains the original question and attachment (${scenario})`, async () => {
		const needsCompaction = scenario !== 'saved summary';
		const stopBeforeOutput = scenario === 'stopped after compaction before output';
		const connection = { provider: 'deepseek' as const, baseURL: 'https://fixture.example', model: 'one', apiKey: 'synthetic', parameters: {}, capabilities: { ...defaultCapabilities, tools: true, contextWindow: 40000, maxInputTokens: 30000, maxOutputTokens: 8192 } };
		const question = 'Explain why the loop at line 17 skips the final element.';
		const attachment = 'User requirement: preserve the existing loop structure.';
		const protocol: ModelMessage[] = [];
		for (let index = 0; index < 2; index++) {
			protocol.push({ role: 'assistant', content: [{ type: 'tool-call', toolCallId: `read-${index}`, toolName: 'inspectContext', input: { operation: 'currentCode' } }] }, { role: 'tool', content: [{ type: 'tool-result', toolCallId: `read-${index}`, toolName: 'inspectContext', output: { type: 'json', value: { ok: true, contents: index === 1 ? 'retained-tail-code:' + 'x'.repeat(needsCompaction ? 26000 : 20) : 'earlier code' } } }] });
		}
		protocol.push({ role: 'assistant', content: [{ type: 'text', text: 'accepted prefix' }] });
		const raw: Message[] = [
			{ id: 1, role: 'user', text: question, attachments: [{ id: 'note', name: 'note.txt', path: 'C:\\workspace\\note.txt', source: 'picker', kind: 'text', contents: attachment, truncated: false }], activities: [], status: 'complete' },
			{ id: 2, role: 'assistant', text: 'accepted prefix', activities: [], status: 'stopped', protocol: [{ provider: connection.provider, baseURL: connection.baseURL, model: connection.model, messages: protocol, stepEnds: [{ stepId: 'first', end: 2 }, { stepId: 'second', end: 4 }] }] }
		];
		const units = effectiveUnits(raw, connection);
		const checkpoint: BeaconCompaction = { schemaVersion: 1, summary: 'The first code inspection completed.', createdAt: 1, coveredThrough: { messageId: 2, unit: 0 }, prefixSha256: prefixFingerprint(units.slice(0, 2)) };
		const history = new ChatHistory({ version: 1, activeId: 'chat', conversations: [{ id: 'chat', title: 'paused answer', updatedAt: 1, error: '', workspace: [], messages: raw, compaction: checkpoint }] }, async data => data, () => { }, String);
		const summaryInputs: string[] = [], answerInputs: string[] = [];
		try {
			await history.session.resume(2, createGenerator(async () => connection, async (_url, init) => {
				const body = JSON.parse(String(init?.body)), input = JSON.stringify(body.messages);
				if (body.messages[0].content.startsWith('Summarize')) { summaryInputs.push(input); return response(JSON.stringify({ summary: 'The earlier code reads completed; the loop explanation is unfinished.' })); }
				answerInputs.push(input);
				if (stopBeforeOutput) { history.session.stop(); }
				return response(' suffix');
			}, 'none', [], false), connection);
			assert.equal(history.snapshot.error, '');
			assert.equal(summaryInputs.length, needsCompaction ? 1 : 0);
			assert.equal(answerInputs.length, 1);
			for (const input of [...summaryInputs, ...answerInputs]) {
				assert.ok(input.includes(question), 'Every prepared request retains the actual current user question');
				assert.ok(input.includes(attachment), 'The current question retains its original attachment');
				assert.ok(input.includes('appended to the existing answer'), 'The continuation instruction is retained alongside the question');
			}
			assert.equal(history.snapshot.messages[1].text, stopBeforeOutput ? 'accepted prefix' : 'accepted prefix suffix');
			assert.equal(history.snapshot.messages[1].status, stopBeforeOutput ? 'stopped' : 'complete');
			await history.flush();
			const reopened = new ChatHistory(JSON.parse(JSON.stringify(history.checkpoint)), async data => data, () => { }, String);
			try {
				const inputs: string[] = [];
				await reopened.session.send('And if the list is empty?', createGenerator(async () => connection, async (_url, init) => {
					const body = JSON.parse(String(init?.body));
					inputs.push(JSON.stringify(body.messages));
					if (body.messages[0].content.startsWith('Summarize')) { return response('{"summary":"Discussed the final loop element and the original loop constraint."}'); }
					return inputs.length === 1 ? streamFailure('context_length_exceeded') : response('follow-up answer');
				}, 'none', [], false), connection);
				assert.ok(inputs[0].includes(attachment), 'A new question must not displace a retained question before summarization');
				assert.equal(reopened.snapshot.error, '');
				assert.equal(inputs.length, 3);
				for (const input of inputs.slice(0, 2)) {
					assert.equal(input.split(question).length, 2, 'The prior question remains available until included in a summary');
					assert.equal(input.split(attachment).length, 2, 'The prior question keeps its original attachment exactly once');
					assert.ok(input.indexOf(question) < input.indexOf('And if the list is empty?'));
				}
				assert.ok(inputs[1].indexOf(attachment) < inputs[1].indexOf('Summarize the earlier material above'));
				assert.ok(inputs[2].includes('original loop constraint'));
				assert.ok(!inputs[2].includes(attachment), 'A summarized attachment is no longer part of the retained tail');
			} finally { await reopened.dispose(); }
		} finally { await history.dispose(); }
	});
}

for (const provider of ['deepseek', 'bailian', 'custom'] as const) {
	test(`compaction respects unsupported model tools in the final SDK input (${provider})`, async () => {
		const history = new ChatHistory(undefined, async data => data, () => { }, String);
		const connection = { provider, baseURL: 'https://fixture.example', model: 'one', apiKey: 'synthetic', parameters: {}, capabilities: { ...defaultCapabilities, tools: false } };
		const requests: { summary: boolean; tools: unknown[] }[] = [];
		try {
			for (let index = 0; index < 4; index++) { await history.session.send('Q' + index + 'x'.repeat(2500), async function* () { yield { type: 'text', text: 'A' + index + 'y'.repeat(2500) }; }); }
			await history.session.send('current question', createGenerator(async () => connection, async (_url, init) => {
				const body = JSON.parse(String(init?.body));
				const messages = provider === 'custom' ? body.input : body.messages;
				const summary = JSON.stringify(messages[0].content).includes('Summarize the earlier Beacon conversation');
				requests.push({ summary, tools: body.tools ?? [] });
				const text = summary ? JSON.stringify({ summary: 'Earlier conceptual questions were explained.' }) : 'new answer';
				return provider === 'custom' ? responsesStream(text) : response(text);
			}, 'none', [], false, fetch, {}, {
				describe: async () => '', execute: async () => { throw new Error('No tool call is expected'); },
				compactionView: () => ({ names: ['readRunRecord'], describe: async () => '', execute: async () => { throw new Error('No compaction tool call is expected'); } })
			}), connection);
			assert.equal(history.snapshot.error, '');
			assert.deepEqual(requests.map(request => request.summary), [true, false]);
			assert.deepEqual(requests.map(request => request.tools), [[], []], 'Neither compaction nor the ordinary request may advertise unsupported tools');
			assert.equal(history.snapshot.messages.at(-1)?.text, 'new answer');
		} finally { await history.dispose(); }
	});
}
	test('compaction preserves an unknown image in the retained tail as a media part', async () => {
		let calls = 0, hasImage = false;
		const image = 'data:image/png;base64,' + 'A'.repeat(50000);
		const model = createOpenAICompatible({ name: 'fixture', baseURL: 'https://fixture.example', apiKey: 'synthetic', fetch: async (_url, init) => { calls++; const body = JSON.parse(String(init?.body)); hasImage = body.messages.some((message: { content: unknown }) => Array.isArray(message.content) && message.content.some((part: { type: string }) => part.type === 'image_url')); return response('{"summary":"earlier discussion"}'); } })('one');
		const units = effectiveUnits(messages().slice(0, 2), source);
		const result = await compactBeaconContext({ model, summaryTargetTokens: 1000, units, tail: [{ role: 'user', content: [{ type: 'text', text: 'current question with image' }, { type: 'image', image, mediaType: 'image/png' }] }], steps: { remaining: 20 }, prepared: { source, phase: 'compaction', limits: { contextWindow: 32768, maxInputTokens: 24576, maxOutputTokens: 8192 }, instructions: 'test', activeTools: [], messages: [], media: [], projectionFingerprint: 'p', contractFingerprint: 'c', unitFingerprints: [] } }, new AbortController().signal);
		assert.equal(result.summary, 'earlier discussion'); assert.equal(calls, 1); assert.equal(hasImage, true);
	});

test('real summary waits for confirmed save, keeps raw history and survives restart', async () => {
	let stored: HistoryData | undefined, release!: () => void, saving!: () => void;
	const saved = new Promise<void>(resolve => { saving = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
	const history = new ChatHistory(undefined, async data => { if (data.conversations[0]?.compaction) { saving(); await gate; } stored = structuredClone(data); return data; }, () => { }, String);
	for (let index = 0; index < 4; index++) { await history.session.send('Q' + index + 'x'.repeat(2500), async function* () { yield { type: 'text', text: 'A' + index + 'y'.repeat(2500) }; }); }
	const connection = { provider: 'deepseek' as const, baseURL: 'https://fixture.example', model: 'one', apiKey: 'synthetic', parameters: {}, capabilities: { ...defaultCapabilities, tools: false } };
	let summaries = 0, answers = 0;
	const request: typeof fetch = async (_url, init) => {
		const body = JSON.parse(String(init?.body)), system = body.messages[0].content as string;
		if (system.startsWith('Summarize')) { summaries++; return response(JSON.stringify({ summary: 'Earlier conceptual questions were explained. No extra user permissions.' })); }
		answers++; assert.ok(JSON.stringify(body.messages).includes('Earlier conceptual questions')); assert.ok(!JSON.stringify(body.messages).includes('x'.repeat(2500))); return response('new answer');
	};
	const pending = history.session.send('current question', createGenerator(async () => connection, request, 'none', [], false), connection);
	await saved; assert.equal(answers, 0); assert.equal(history.currentConversation?.compaction, undefined);
	release(); await pending; await history.flush();
	assert.equal(history.snapshot.error, ''); assert.equal(summaries, 1); assert.equal(answers, 1); assert.ok(stored?.conversations[0].messages[0].text.includes('x'.repeat(2500))); assert.ok(stored?.conversations[0].compaction);
	const restored = new ChatHistory(stored, async data => data, () => { }, String);
	await restored.session.send('another question', createGenerator(async () => connection, request, 'none', [], false), connection);
	assert.equal(restored.snapshot.error, ''); assert.equal(summaries, 1); await history.dispose(); await restored.dispose();
});

test('failed summary save stays absent from later ordinary flush and restart', async () => {
	let stored: HistoryData | undefined, rejected = false;
	const history = new ChatHistory(undefined, async data => { if (data.conversations[0]?.compaction) { rejected = true; throw new Error('disk-full'); } stored = structuredClone(data); return data; }, () => { }, String);
	for (let index = 0; index < 4; index++) { await history.session.send('Q' + index + 'x'.repeat(2500), async function* () { yield { type: 'text', text: 'A' + index + 'y'.repeat(2500) }; }); }
	const connection = { provider: 'deepseek' as const, baseURL: 'https://fixture.example', model: 'one', apiKey: 'synthetic', parameters: {}, capabilities: { ...defaultCapabilities, tools: false } };
	await history.session.send('current question', createGenerator(async () => connection, async () => response(JSON.stringify({ summary: 'short summary' })), 'none', [], false), connection);
	assert.equal(rejected, true); assert.ok(history.snapshot.error); assert.equal(history.currentConversation?.compaction, undefined);
	await history.flush(); assert.equal(stored?.conversations[0].compaction, undefined); assert.equal(new ChatHistory(stored, async () => { }, () => { }, String).currentConversation?.compaction, undefined); await history.dispose();
});

test('ordinary and compaction model steps share the same twenty-step ceiling', async () => {
	let calls = 0, summaries = 0, executions = 0;
	const history = new ChatHistory(undefined, async data => data, () => { }, String);
	const connection = { provider: 'deepseek' as const, baseURL: 'https://fixture.example', model: 'one', apiKey: 'synthetic', parameters: {}, capabilities: { ...defaultCapabilities, tools: true, contextWindow: 100000, maxInputTokens: 90000, maxOutputTokens: 8192 } };
	await history.session.send('Keep reading the actual material', createGenerator(async () => connection, async (_url, init) => {
		calls++; const body = JSON.parse(String(init?.body));
		if (body.messages[0].content.startsWith('Summarize')) { summaries++; return response(JSON.stringify({ summary: 'Earlier bounded material was read; no extra permissions.' })); }
		return new Response('data: ' + JSON.stringify({ id: 'loop', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'reused', type: 'function', function: { name: 'readCurrentCode', arguments: '{}'  } }] }, finish_reason: null }] }) + '\n\ndata: ' + JSON.stringify({ id: 'loop', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
	}, 'none', [], false, fetch, {}, { describe: async () => '', execute: async () => { executions++; return { ok: true, contents: `read ${executions}:` + 'x'.repeat(4000) }; } }), connection);
	assert.ok(summaries > 0); assert.ok(calls <= 20); assert.equal(calls, summaries + executions); assert.ok(history.snapshot.error); await history.dispose();
});

interface PreparationBody {
	messages: { role: string; content: string | { type: string; image_url?: { url: string } }[] }[];
	thinking?: { type: string };
	enable_thinking?: boolean;
	reasoning_effort?: string;
	temperature?: number;
	top_p?: number;
	max_tokens?: number;
}

function preparationHistory(connection: Connection, image?: string, save: (data: HistoryData) => Promise<HistoryData | void> = async data => data): ChatHistory {
	const raw: Message[] = [];
	for (let index = 0; index < 4; index++) {
		raw.push({ id: index * 2 + 1, role: 'user', text: `Question ${index}:` + 'x'.repeat(2500), activities: [], status: 'complete' }, { id: index * 2 + 2, role: 'assistant', text: `Answer ${index}:` + 'y'.repeat(2500), activities: [], status: 'complete' });
	}
	if (image) {
		raw[7].protocol = [{ provider: connection.provider, baseURL: connection.baseURL, model: connection.model, messages: [
			{ role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'image-read', toolName: 'inspectFile', input: { operation: 'read', path: 'image.png' } }] },
			{ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'image-read', toolName: 'inspectFile', output: fileModelOutput({ ok: true, kind: 'image', path: 'image.png', mediaType: 'image/png', contents: image }) }] },
			{ role: 'assistant', content: [{ type: 'text', text: raw[7].text }] }
		] }];
	}
	return new ChatHistory({ version: 1, activeId: 'preparation', conversations: [{ id: 'preparation', title: 'Earlier conversation', updatedAt: 1, error: '', workspace: [], messages: raw }] }, save, () => { }, String);
}

for (const provider of ['bailian', 'moonshot', 'ollama'] as const) {
	for (const large of [false, true]) {
		test(`request preparation: compaction sends tool images as media (${provider}, ${large ? 'large' : 'small'})`, async () => {
			const connection: Connection = { provider, baseURL: 'https://fixture.example/v1', model: 'one', apiKey: 'synthetic', parameters: {}, capabilities: { ...defaultCapabilities, tools: false } };
			const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6dwAAAABJRU5ErkJggg==' + (large ? 'A'.repeat(50000) : '');
			const history = preparationHistory(connection, image), original = history.snapshot.messages;
			const requests: { summary: boolean; body: PreparationBody }[] = [];
			try {
				await history.session.send('Explain the image again', createGenerator(async () => connection, async (_url, init) => {
					const body = JSON.parse(String(init?.body)) as PreparationBody;
					const summary = typeof body.messages[0].content === 'string' && body.messages[0].content.startsWith('Summarize');
					requests.push({ summary, body });
					return response(summary ? '{"summary":"Earlier questions and an image were discussed."}' : 'answer');
				}, 'none', [], false), connection);
				assert.equal(history.snapshot.error, '');
				assert.deepEqual(requests.map(request => request.summary), [true, false]);
				const summary = requests[0].body;
				const images = summary.messages.flatMap(message => Array.isArray(message.content) ? message.content.filter(part => part.type === 'image_url') : []);
				assert.deepEqual(images.map(part => part.image_url?.url), ['data:image/png;base64,' + image]);
				assert.ok(!summary.messages.some(message => message.role === 'tool' && typeof message.content === 'string' && message.content.includes(image)), 'Image bytes must not be measured or sent as tool text');
				assert.deepEqual(history.snapshot.messages.slice(0, original.length), original, 'Preparing media must preserve raw history and tool pairs');
			} finally { await history.dispose(); }
		});
	}
}

for (const provider of ['deepseek', 'bailian', 'moonshot', 'ollama'] as const) {
	test(`request preparation: compaction retains disabled thinking and sampling (${provider})`, async () => {
		const connection: Connection = { provider, baseURL: 'https://fixture.example/v1', model: 'deepseek-flash', apiKey: 'synthetic', parameters: { temperature: 0.4, topP: 0.8, maxOutputTokens: 8192 }, capabilities: { ...defaultCapabilities, tools: false }, modelSettings: { thinking: 'disabled' } };
		const history = preparationHistory(connection), requests: PreparationBody[] = [];
		try {
			await history.session.send('Continue explaining', createGenerator(async () => connection, async (_url, init) => {
				const body = JSON.parse(String(init?.body)) as PreparationBody; requests.push(body);
				return response(typeof body.messages[0].content === 'string' && body.messages[0].content.startsWith('Summarize') ? '{"summary":"Earlier questions were explained."}' : 'answer');
			}, 'none', [], false), connection);
			assert.equal(history.snapshot.error, ''); assert.equal(requests.length, 2);
			for (const body of requests) {
				if (provider === 'bailian') { assert.equal(body.enable_thinking, false); }
				else if (provider === 'ollama') { assert.equal(body.reasoning_effort, 'none'); }
				else { assert.deepEqual(body.thinking, { type: 'disabled' }); }
				assert.equal(body.temperature, 0.4); assert.equal(body.top_p, 0.8); assert.equal(body.max_tokens, 8192);
			}
		} finally { await history.dispose(); }
	});
}

test('request preparation: compaction retains captured DeepSeek reasoning effort', async () => {
	const connection: Connection = { provider: 'deepseek', baseURL: 'https://fixture.example/v1', model: 'deepseek-flash', apiKey: 'synthetic', parameters: {}, capabilities: { ...defaultCapabilities, tools: false, reasoningEfforts: ['low', 'high', 'max'] }, modelSettings: { thinking: 'enabled', effort: 'max' } };
	const history = preparationHistory(connection), requests: PreparationBody[] = [];
	try {
		await history.session.send('Continue explaining', createGenerator(async () => connection, async (_url, init) => {
			const body = JSON.parse(String(init?.body)) as PreparationBody; requests.push(body);
			return response(typeof body.messages[0].content === 'string' && body.messages[0].content.startsWith('Summarize') ? '{"summary":"Earlier questions were explained."}' : 'answer');
		}, 'none', [], false), connection);
		assert.equal(history.snapshot.error, ''); assert.equal(requests.length, 2);
		for (const body of requests) { assert.deepEqual(body.thinking, { type: 'enabled' }); assert.equal(body.reasoning_effort, 'max'); }
	} finally { await history.dispose(); }
});

const streamFailure = (code: string) => new Response('data: ' + JSON.stringify({ error: { message: 'Fixture service refusal', type: 'invalid_request_error', code } }) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
const responsesFailure = (code: string) => new Response('data: ' + JSON.stringify({ type: 'response.failed', sequence_number: 1, response: { error: { code, message: 'Fixture service refusal' } } }) + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
const toolResponse = (name: string, id: string, input: Record<string, unknown>) => new Response('data: ' + JSON.stringify({ id: 'fixture-tool', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(input) } }] }, finish_reason: null }] }) + '\n\ndata: ' + JSON.stringify({ id: 'fixture-tool', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
const recoveryConnection: Connection = { provider: 'deepseek', baseURL: 'https://fixture.example', model: 'one', apiKey: 'synthetic', parameters: {}, capabilities: { ...defaultCapabilities, tools: false } };
const compactionMessages = (): ModelMessage[] => [...Array.from({ length: 8 }, (_, index): ModelMessage => ({ role: index % 2 ? 'assistant' : 'user', content: String(index) + 'x'.repeat(2500) })), { role: 'user', content: 'current question' }];
async function collectGeneration(generate: ReturnType<typeof createGenerator>, input: ModelMessage[], signal = new AbortController().signal) {
	const deltas = [];
	for await (const delta of generate(input, signal, async () => { assert.fail('No file access expected'); })) { deltas.push(delta); }
	return deltas;
}

test('structured SSE context refusal compacts once and resumes the unanswered step', async () => {
	const phases: string[] = [];
	const generate = createGenerator(async () => recoveryConnection, async (_url, init) => {
		const body = JSON.parse(String(init?.body)), summary = body.messages[0].content.startsWith('Summarize');
		phases.push(summary ? 'summary' : 'answer');
		return summary ? response('{"summary":"The earlier question concerned a loop."}') : phases.length === 1 ? streamFailure('context_length_exceeded') : response('continued answer');
	}, 'none', [], false);
	const deltas = await collectGeneration(generate, [{ role: 'user', content: 'earlier question' + 'x'.repeat(1500) }, { role: 'assistant', content: 'earlier answer' + 'y'.repeat(1500) }, { role: 'user', content: 'continue' }]);
	assert.deepEqual(phases, ['answer', 'summary', 'answer']);
	assert.equal(deltas.filter(delta => delta.type === 'text').map(delta => delta.text).join(''), 'continued answer');
});

test('Responses context refusal compacts once and resumes the unanswered step', async () => {
	const phases: string[] = [];
	const generate = createGenerator(async () => ({ ...recoveryConnection, provider: 'custom' }), async (_url, init) => {
		const summary = JSON.stringify(JSON.parse(String(init?.body)).input[0].content).includes('Summarize the earlier Beacon conversation');
		phases.push(summary ? 'summary' : 'answer');
		return summary ? responsesStream('{"summary":"The earlier question concerned a loop."}') : phases.length === 1 ? responsesFailure('context_length_exceeded') : responsesStream('continued answer');
	}, 'none', [], false, undefined, { wait: async () => { assert.fail('A context refusal must not enter transport retry'); } });
	const deltas = await collectGeneration(generate, [{ role: 'user', content: 'earlier question' + 'x'.repeat(1500) }, { role: 'assistant', content: 'earlier answer' + 'y'.repeat(1500) }, { role: 'user', content: 'continue' }]);
	assert.deepEqual(phases, ['answer', 'summary', 'answer']);
	assert.equal(deltas.filter(delta => delta.type === 'text').map(delta => delta.text).join(''), 'continued answer');
});

test('Responses quota refusal is classified without transport retry or compaction', async () => {
	let calls = 0;
	const generate = createGenerator(async () => ({ ...recoveryConnection, provider: 'custom' }), async () => {
		calls++; return responsesFailure('insufficient_quota');
	}, 'none', [], false, undefined, { wait: async () => { assert.fail('A permanent quota refusal must not retry'); } });
	await assert.rejects(collectGeneration(generate, [{ role: 'user', content: 'question' }]), error => error instanceof RequestRejectedError && error.code === 'QUOTA_EXHAUSTED');
	assert.equal(calls, 1);
});

test('Responses summary quota refusal after a fixed record read preserves its classification without replay', async () => {
	let calls = 0, reads = 0;
	const context: ContextAccess = { names: ['readRunRecord'], fixedRecordIds: () => ({ readRunRecord: ['run:fixed'] }), describe: async () => '', execute: async () => { reads++; return { record: { id: 'run:fixed' } }; } };
	const generate = createGenerator(async () => ({ ...recoveryConnection, provider: 'custom', capabilities: { ...defaultCapabilities, tools: true } }), async (_url, init) => {
		calls++; assert.ok(JSON.stringify(JSON.parse(String(init?.body)).input[0].content).includes('Summarize the earlier Beacon conversation'));
		return calls === 1 ? responsesStream('', { id: 'summary-read', name: 'readRunRecord', input: '{"id":"run:fixed"}' }) : responsesFailure('insufficient_quota');
	}, 'none', [], false, undefined, { wait: async () => { assert.fail('A permanent summary refusal must not retry'); } }, { ...context, compactionView: () => context });
	await assert.rejects(collectGeneration(generate, compactionMessages()), error => error instanceof RequestRejectedError && error.code === 'QUOTA_EXHAUSTED');
	assert.equal(calls, 2); assert.equal(reads, 1);
});

for (const [code, expected] of [['insufficient_quota', 'QUOTA_EXHAUSTED'], ['invalid_api_key', 'AUTHENTICATION'], ['context_length_exceeded', 'CONTEXT_TOO_LARGE']]) {
	for (const toolRound of [false, true]) {
		test(`summary preserves ${code} (${toolRound ? 'after a fixed record read' : 'first step'})`, async () => {
			let calls = 0, reads = 0;
			const context: ContextAccess = { names: ['readRunRecord'], fixedRecordIds: () => ({ readRunRecord: ['run:fixed'] }), describe: async () => '', execute: async () => { reads++; return { record: { id: 'run:fixed' } }; } };
			const generate = createGenerator(async () => ({ ...recoveryConnection, capabilities: { ...defaultCapabilities, tools: true } }), async (_url, init) => {
				calls++; assert.ok(JSON.parse(String(init?.body)).messages[0].content.startsWith('Summarize'));
				return toolRound && calls === 1 ? toolResponse('readRunRecord', 'summary-read', { id: 'run:fixed' }) : streamFailure(code);
			}, 'none', [], false, undefined, { wait: async () => { assert.fail('A permanent summary rejection must not retry'); } }, { ...context, compactionView: () => context });
			await assert.rejects(collectGeneration(generate, compactionMessages()), error => error instanceof RequestRejectedError && error.code === expected);
			assert.equal(calls, toolRound ? 2 : 1); assert.equal(reads, toolRound ? 1 : 0);
		});
	}
}

test('summary preserves a stream disconnection after a fixed record read without replaying it', async () => {
	let calls = 0, reads = 0;
	const context: ContextAccess = { names: ['readRunRecord'], fixedRecordIds: () => ({ readRunRecord: ['run:fixed'] }), describe: async () => '', execute: async () => { reads++; return { record: { id: 'run:fixed' } }; } };
	const generate = createGenerator(async () => ({ ...recoveryConnection, capabilities: { ...defaultCapabilities, tools: true } }), async () => {
		calls++;
		if (calls === 1) { return toolResponse('readRunRecord', 'summary-read', { id: 'run:fixed' }); }
		if (calls === 2) { return new Response(new ReadableStream({ start(controller) { controller.error(Object.assign(new Error('Fixture stream failure'), { code: 'ECONNRESET' })); } }), { headers: { 'Content-Type': 'text/event-stream' } }); }
		assert.fail('A failed summary must not reexecute itself');
	}, 'none', [], false, undefined, {}, { ...context, compactionView: () => context });
	await assert.rejects(collectGeneration(generate, compactionMessages()), error => error instanceof RequestRecoveryError && error.code === 'ECONNRESET');
	assert.equal(calls, 2); assert.equal(reads, 1);
});

test('summary target reserves fixed input and retained question space without lowering output tokens', async () => {
	const targets: number[] = [];
	for (const extra of ['', 'q'.repeat(512)]) {
		let calls = 0;
		const generate = createGenerator(async () => ({ ...recoveryConnection, parameters: { maxOutputTokens: 8192 }, capabilities: { ...defaultCapabilities, tools: false, contextWindow: 65536, maxInputTokens: 49152, maxOutputTokens: 8192 } }), async (_url, init) => {
			calls++; const body = JSON.parse(String(init?.body));
			assert.equal(body.max_tokens, 8192, 'The configured model output reservation remains unchanged');
			if (body.messages[0].content.startsWith('Summarize')) {
				const target = /Summary size target: (\d+)/.exec(body.messages[0].content);
				assert.ok(target, 'The actual summary request must receive a numeric size target');
				targets.push(Number(target[1]));
				return response('{"summary":"The earlier questions concerned a loop."}');
			}
			return calls === 1 ? streamFailure('context_length_exceeded') : response('answer');
		}, 'none', [], false);
		await collectGeneration(generate, [...compactionMessages().slice(0, -1), { role: 'user', content: 'current question' + extra }]);
	}
	assert.ok(targets[0] > 0 && targets[0] < 29491, 'The summary receives less than the 60% full-request target after fixed input is reserved');
	assert.equal(targets[1], targets[0] - 512, 'The retained question consumes summary space once');
});

test('the 60 percent summary target is guidance while a useful result below the trigger can publish', async () => {
	let summaries = 0, answers = 0;
	const generate = createGenerator(async () => recoveryConnection, async (_url, init) => {
		const body = JSON.parse(String(init?.body));
		if (body.messages[0].content.startsWith('Summarize')) { summaries++; return response(JSON.stringify({ summary: 'S'.repeat(16000) })); }
		answers++; return response('answer');
	}, 'none', [], false);
	const deltas = await collectGeneration(generate, compactionMessages());
	assert.equal(summaries, 1); assert.equal(answers, 1);
	assert.equal(deltas.filter(delta => delta.type === 'text').map(delta => delta.text).join(''), 'answer');
});

test('a fixed-record summary tool round does not renew the pending ordinary step compaction allowance', async () => {
	const phases: string[] = []; let reads = 0;
	const context: ContextAccess = { names: ['readRunRecord'], fixedRecordIds: () => ({ readRunRecord: ['run:fixed'] }), describe: async () => '', execute: async () => { reads++; return { record: { id: 'run:fixed' } }; } };
	const generate = createGenerator(async () => ({ ...recoveryConnection, capabilities: { ...defaultCapabilities, tools: true } }), async (_url, init) => {
		const summary = JSON.parse(String(init?.body)).messages[0].content.startsWith('Summarize'); phases.push(summary ? 'summary' : 'answer');
		if (phases.length === 1) { return toolResponse('readRunRecord', 'summary-read', { id: 'run:fixed' }); }
		return summary ? response('{"summary":"Earlier questions were explained."}') : streamFailure('context_length_exceeded');
	}, 'none', [], false, undefined, {}, { ...context, compactionView: () => context });
	await assert.rejects(collectGeneration(generate, compactionMessages()), error => error instanceof RequestRejectedError && error.code === 'CONTEXT_TOO_LARGE');
	assert.deepEqual(phases, ['summary', 'summary', 'answer']); assert.equal(reads, 1);
});

test('a completed ordinary tool batch renews the next step allowance without repeating the tool', async () => {
	let summaries = 0, answers = 0, reads = 0;
	const connection: Connection = { ...recoveryConnection, capabilities: { ...defaultCapabilities, tools: true } };
	const history = preparationHistory(connection);
	try {
		await history.session.send('Explain the code', createGenerator(async () => connection, async (_url, init) => {
			if (JSON.parse(String(init?.body)).messages[0].content.startsWith('Summarize')) {
				summaries++; return response(JSON.stringify({ summary: summaries === 1 ? 'Earlier questions ' + 'S'.repeat(1000) : 'Earlier questions were explained.' }));
			}
			answers++;
			return answers === 1 ? toolResponse('readCurrentCode', 'ordinary-read', {}) : answers === 2 ? streamFailure('context_length_exceeded') : response('continued answer');
		}, 'none', [], false, undefined, {}, { names: ['readCurrentCode'], describe: async () => '', execute: async () => { reads++; return { code: 'int main() {}' }; } }), connection);
		assert.equal(history.snapshot.error, ''); assert.equal(summaries, 2); assert.equal(answers, 3); assert.equal(reads, 1);
		assert.equal(history.snapshot.messages.at(-1)?.text, 'continued answer');
	} finally { await history.dispose(); }
});

test('a context refusal after ordinary output preserves that output without compaction or replay', async () => {
	let calls = 0, output = '';
	const generate = createGenerator(async () => recoveryConnection, async () => {
		calls++;
		return new Response('data: ' + JSON.stringify({ id: 'partial', choices: [{ index: 0, delta: { content: 'partial answer' }, finish_reason: null }] }) + '\n\n' + await streamFailure('context_length_exceeded').text(), { headers: { 'Content-Type': 'text/event-stream' } });
	}, 'none', [], false);
	await assert.rejects(async () => {
		for await (const delta of generate([{ role: 'user', content: 'question' }], new AbortController().signal, async () => { assert.fail('No file access'); })) { if (delta.type === 'text') { output += delta.text; } }
	}, error => error instanceof RequestRejectedError && error.code === 'CONTEXT_TOO_LARGE');
	assert.equal(calls, 1); assert.equal(output, 'partial answer');
});

for (const cancelDuringSave of [false, true]) {
	test(`stopping during summary ${cancelDuringSave ? 'publication keeps the confirmed summary' : 'generation discards the late result'}`, async () => {
		const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
		let stored: HistoryData | undefined, answers = 0;
		const history = preparationHistory(recoveryConnection, undefined, async data => {
			if (cancelDuringSave && data.conversations[0]?.compaction) { entered.resolve(); await release.promise; }
			stored = structuredClone(data); return data;
		});
		try {
			const pending = history.session.send('current question', createGenerator(async () => recoveryConnection, async (_url, init) => {
				if (!JSON.parse(String(init?.body)).messages[0].content.startsWith('Summarize')) { answers++; return response('answer'); }
				if (!cancelDuringSave) { entered.resolve(); await release.promise; }
				return response('{"summary":"Earlier questions were explained."}');
			}, 'none', [], false), recoveryConnection);
			await entered.promise; history.session.stop(); release.resolve(); await pending; await history.flush();
			assert.equal(history.snapshot.busy, false); assert.equal(history.snapshot.error, ''); assert.equal(answers, 0);
			assert.equal(history.snapshot.messages.at(-1)?.status, 'stopped');
			assert.equal(!!history.currentConversation?.compaction, cancelDuringSave);
			const restored = new ChatHistory(stored, async data => data, () => {}, String);
			assert.equal(!!restored.currentConversation?.compaction, cancelDuringSave); await restored.dispose();
		} finally { release.resolve(); await history.dispose(); }
	});
}

for (const outcome of ['saved', 'failed', 'cancelled'] as const) {
	test(`summary ${outcome} remains correct across an in-flight and overlapping ordinary checkpoint`, async () => {
		const summaryEntered = Promise.withResolvers<void>(), summaryRelease = Promise.withResolvers<void>();
		const writerEntered = Promise.withResolvers<void>(), writerRelease = Promise.withResolvers<void>(), commitEntered = Promise.withResolvers<void>();
		let stored: HistoryData | undefined, blockWriter = true, answers = 0, summarySaves = 0;
		const history = preparationHistory(recoveryConnection, undefined, async data => {
			if (data.conversations[0]?.compaction) { summarySaves++; if (outcome === 'failed') { throw new Error('disk-full'); } }
			else if (blockWriter) { blockWriter = false; writerEntered.resolve(); await writerRelease.promise; }
			stored = structuredClone(data); return data;
		});
		const commit = history.commitCompaction.bind(history);
		history.commitCompaction = async (...args) => { const pending = commit(...args); commitEntered.resolve(); return pending; };
		try {
			const pending = history.session.send('current question', createGenerator(async () => recoveryConnection, async (_url, init) => {
				if (!JSON.parse(String(init?.body)).messages[0].content.startsWith('Summarize')) { answers++; return response('answer'); }
				summaryEntered.resolve(); await summaryRelease.promise; return response('{"summary":"Earlier questions were explained."}');
			}, 'none', [], false), recoveryConnection);
			await summaryEntered.promise;
			const firstFlush = history.flush(); await writerEntered.promise;
			summaryRelease.resolve(); await commitEntered.promise;
			const overlappingFlush = history.flush();
			if (outcome === 'cancelled') { history.session.stop(); }
			writerRelease.resolve(); await Promise.all([pending, firstFlush, overlappingFlush]); await history.flush();
			assert.equal(answers, outcome === 'saved' ? 1 : 0);
			assert.equal(summarySaves > 0, outcome !== 'cancelled');
			assert.equal(!!history.currentConversation?.compaction, outcome === 'saved');
			assert.equal(!!history.snapshot.error, outcome === 'failed');
			assert.ok(stored?.conversations[0].messages[0].text.includes('x'.repeat(2500)), 'Raw history survives all publication outcomes');
			const restored = new ChatHistory(stored, async data => data, () => {}, String);
			assert.equal(!!restored.currentConversation?.compaction, outcome === 'saved'); await restored.dispose();
		} finally { summaryRelease.resolve(); writerRelease.resolve(); await history.dispose(); }
	});
}
