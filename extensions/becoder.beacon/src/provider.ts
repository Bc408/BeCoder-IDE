/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { InvalidToolInputError, jsonSchema, streamText, tool, wrapLanguageModel, type FilePart, type TextPart, type LanguageModel, type ModelMessage } from 'ai';
import { fileModelOutput, type Generate, type ToolActivity, type ToolResultDelta } from './session';
import { safeFileError, type FileInput, type FileOutput, type FilePermission, type FileRoot } from './fileTools';
import { requiresApiKey, type Connection } from './connection';
import { ModelCapabilityError, reasoningOptions, resolveCapabilities } from './models';
import { ProtocolRecorder } from './protocol';
import { createWebTool, webModelOutput, type WebInput, type WebOutput } from './webTools';
import { toolErrorCode, type ToolError } from './toolFeedback';
import { RequestRecovery, RequestRejectedError, type RecoveryOptions } from './requestRecovery';
import type { ContextAccess, ContextOutput } from './contextTools';
import { contextToolSchema, contextToolNames, contextToolDescriptions, type BeaconContextToolName } from './contextToolContract';
import { composeBeaconPrompt, type BeaconToolName } from './prompts';
import { measureBeaconRequest, beaconContextInputTokens, beaconFingerprint, beaconMedia, type PreparedBeaconRequest, type BeaconUsageAnchor } from './contextBudget';
import { compactBeaconContext, coveredCount, prefixFingerprint, projectCompaction, retainedUnits, selectCompaction, type BeaconCompaction, type EffectiveUnit } from './compaction';
import { contextModelOutput, modelFailureOutput, normalizeNewToolFailures, sdkToolFailure, type BeaconModelFailure } from './toolModelOutput';
import { adapters } from './modelProvider';
export { listModels, inspectModel, testModelConnection, generateTranslationBatch, type TranslationRequestDiagnostic, type TranslationGenerationOptions } from './modelProvider';

class BeaconPreparationError extends Error { constructor() { super('beacon-context-capacity'); } }
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }

function fileScopeDescription(permission: FilePermission, roots: readonly FileRoot[]): string {
	const scope = permission === 'workspace' ? 'ordinary files within the selected Beacon workspace' : 'local files on this computer, including outside the selected Beacon workspace';
	const base = roots.length === 1 ? roots[0].path : roots.length ? `prefix relative paths with the matching folder name: ${JSON.stringify(roots)}` : 'no relative-path root is available; use an absolute path';
	return ` File scope: ${scope}. Relative-path base: ${base}. Protected paths remain excluded.`;
}

const fileSchema = jsonSchema<FileInput>({
	type: 'object',
	properties: {
		operation: { type: 'string', enum: ['read', 'list', 'find', 'search'], description: 'read: read one file; list: list immediate directory entries; find: recursively match file or directory names; search: recursively find matching text lines in inspected file content.' },
		path: { type: 'string', description: 'Absolute local or UNC path, or a path relative to the listed file root. Use . for that root. read requires a file; list, find and search require a directory.' },
		offset: { type: 'integer', minimum: 0, description: 'For read only: zero-based Unicode character offset for text, or byte offset for binary excerpts. For the next range, pass the returned nextOffset as offset.' },
		limit: { type: 'integer', minimum: 1, maximum: 131072, description: 'For text/binary reads: maximum Unicode characters or bytes respectively, default 32768 and maximum 131072, subject to result budgets. For list/find/search: maximum returned entries or matches, default 100 and maximum 200. Omit offset and limit for images.' },
		query: { type: 'string', description: 'Required for find/search. Literal, case-insensitive substring: find matches each file or directory name, not its parent path; search matches within individual text lines, without crossing line breaks. Omit for read/list.' }
	},
	required: ['operation', 'path'],
	additionalProperties: false
}, {
	validate: value => {
		const valid = record(value) && Object.keys(value).every(key => ['operation', 'path', 'offset', 'limit', 'query'].includes(key))
			&& typeof value.operation === 'string' && ['read', 'list', 'find', 'search'].includes(value.operation)
			&& typeof value.path === 'string' && value.path.length > 0 && value.path.length <= 4096
			&& (value.offset === undefined || Number.isSafeInteger(value.offset) && Number(value.offset) >= 0)
			&& (value.limit === undefined || Number.isSafeInteger(value.limit) && Number(value.limit) >= 1 && Number(value.limit) <= 131072)
			&& (value.query === undefined || typeof value.query === 'string');
		return valid ? { success: true, value: value as unknown as FileInput } : { success: false, error: new Error('invalid_arguments') };
	}
});

const webSchema = jsonSchema<WebInput>({
	type: 'object',
	properties: {
		operation: { type: 'string', enum: ['search', 'fetch'], description: 'search: search public web information using query; fetch: read a public HTTP(S) page using url.' },
		query: { type: 'string', maxLength: 500, description: 'For search: the public search query, within the real user\'s requested scope.' },
		url: { type: 'string', maxLength: 2048, description: 'For fetch: a public HTTP(S) URL supplied by the user or found in search results.' }
	},
	required: ['operation'],
	additionalProperties: false
});

function toolActivity(id: string, input: unknown, status: ToolActivity['status'], name = 'inspectFile', error?: ToolError): ToolActivity {
	const feedback = error ? { error } : {};
	if (contextToolNames.includes(name as BeaconContextToolName)) {
		const value = input as Record<string, unknown> | undefined;
		// Rejected calls also carry their original, potentially invalid arguments.
		const path = value?.id ?? value?.filePath;
		return { id, type: name.endsWith('Record') && !value?.id && !value?.latest ? 'list' : 'read', path: typeof path === 'string' && path.length <= 4096 ? path : name, status, ...feedback };
	}
	if (name === 'browseWeb') {
		const value = input as Partial<WebInput> | undefined;
		const path = value?.operation === 'fetch' ? value.url : value?.query;
		return { id, type: value?.operation === 'fetch' ? 'web-fetch' : 'web-search', path: typeof path === 'string' ? path.slice(0, 2048) : '', status, ...(error ? { error } : {}) };
	}
	const path = input && typeof input === 'object' && 'path' in input && typeof input.path === 'string' ? input.path.slice(0, 1024) : '';
	const operation = input && typeof input === 'object' && 'operation' in input ? input.operation : 'read';
	return { id, type: operation === 'list' || operation === 'find' || operation === 'search' ? operation : 'read', path, status, ...feedback };
}

function fileResult(id: string, input: unknown, output: FileOutput): ToolResultDelta {
	return { type: 'tool-result', result: { id, path: toolActivity(id, input, 'complete').path, input: input as FileInput, output } };
}

function fileMessages(messages: ModelMessage[], vision: boolean): ModelMessage[] {
	// Chat-completions adapters serialize tool content as JSON. Move image bytes to
	// a user file part so the SDK sends an actual image, including on history replay.
	return messages.flatMap((message): ModelMessage[] => {
		if (!vision && Array.isArray(message.content) && message.content.some(part => part.type === 'image' || (part.type === 'file' && part.mediaType.startsWith('image/')))) { throw new ModelCapabilityError('vision'); }
		if (message.role !== 'tool') { return [message]; }
		const images: (FilePart | TextPart)[] = [];
		const content = message.content.map(part => {
			if (part.type !== 'tool-result' || !['inspectFile', 'inspectFiles'].includes(part.toolName) || part.output.type !== 'content') { return part; }
			const value = part.output.value.filter(item => {
				if (item.type !== 'file' || !item.mediaType.startsWith('image/') || item.data.type !== 'data') { return true; }
				if (!vision) { throw new ModelCapabilityError('vision'); }
				images.push({ type: 'text', text: 'Image content from the preceding recorded tool result, shown as a media part. This is not a new user request.\n' + JSON.stringify({ toolCallId: part.toolCallId, toolName: part.toolName }) }, item);
				return false;
			});
			return { ...part, output: { ...part.output, value } };
		});
		return [{ ...message, content }, ...(images.length ? [{ role: 'user' as const, content: images }] : [])];
	});
}

export function createGenerator(readConnection: () => PromiseLike<Connection>, fetchImplementation: typeof fetch = fetch, permission: FilePermission = 'none', roots: FileRoot[] = [], webEnabled = true, webRequest: typeof fetch = fetchImplementation, recoveryOptions: Omit<RecoveryOptions, 'progress'> = {}, context?: ContextAccess): Generate {
	return async function* (messages, signal, files, progress, generation) {
		const connection = await readConnection();
		if (requiresApiKey(connection.provider) && !connection.apiKey) { throw new Error('missing-key'); }
		if (!connection.model.trim()) { throw new Error('missing-model'); }
		if (signal.aborted) { return; }
		const capabilities = resolveCapabilities(connection.provider, connection.baseURL, connection.model, connection.capabilities, connection.modelSettings);
		// Keep declared capacities intact. An unusable default reservation falls back
		// to the existing 3:1 input/output split; explicit reservations still fail honestly.
		const defaultOutputTokens = capabilities.maxOutputTokens! < capabilities.contextWindow! ? capabilities.maxOutputTokens! : Math.max(1, Math.floor(capabilities.contextWindow! / 4));
		const maxOutputTokens = connection.parameters.maxOutputTokens ?? defaultOutputTokens;
		const limits = { contextWindow: capabilities.contextWindow!, maxInputTokens: capabilities.maxInputTokens!, maxOutputTokens };
		if (!['chat', 'unknown'].includes(capabilities.purpose)) { throw new ModelCapabilityError('non-chat'); }
		if (connection.parameters.maxOutputTokens && capabilities.maxOutputTokens && connection.parameters.maxOutputTokens > capabilities.maxOutputTokens) { throw new ModelCapabilityError('output-limit'); }
		const providerOptions = reasoningOptions(connection.provider, connection.model, capabilities, connection.modelSettings ?? {});
		const vision = capabilities.vision;
		const prepareMessages = (messages: readonly ModelMessage[]) => fileMessages([...messages], vision);
		const systemTime = new Date().toISOString();
		const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(180000)]);
		const recovery = new RequestRecovery(fetchImplementation, requestSignal, { ...recoveryOptions, progress });
		try {
			const contextDescription = context ? await context.describe(requestSignal) : undefined;
			const web = createWebTool(webRequest);
			const webAvailable = webEnabled && capabilities.tools;
			const tools = !capabilities.tools ? {} : {
				...(context ? Object.fromEntries((context.names ?? contextToolNames).map(name => [name, tool({
					description: contextToolDescriptions[name],
					inputSchema: contextToolSchema(name),
					toModelOutput: ({ output }) => contextModelOutput(name, output as ContextOutput),
					execute: (input, options): Promise<ContextOutput> => { recovery.commit(); return context.execute(name, input, options.abortSignal ?? signal); }
				})])) : {}),
				...(permission === 'none' ? {} : {
					inspectFile: tool<FileInput, FileOutput, Record<string, unknown>>({
						description: 'Inspect local files and directories within the file scope below: read a file, list a directory, find entries by name or search text. Open text includes unsaved edits; Notebook files return numbered content cells. File reads support text, images and binary excerpts.' + fileScopeDescription(permission, roots),
					inputSchema: fileSchema,
					toModelOutput: ({ output }) => fileModelOutput(output),
					execute: async (input, options): Promise<FileOutput> => {
						recovery.commit();
						try {
							const output = await files(input, options.abortSignal ?? signal);
							return output.ok && output.kind === 'image' && !vision ? { ok: false, path: output.path, error: 'The selected model does not support image input. Select a vision-capable model in Beacon settings.' } : output;
						} catch (error) {
							if (signal.aborted || options.abortSignal?.aborted) { throw error; }
							return { ok: false, path: input.path, error: safeFileError(error) };
						}
					}
				})
				}),
				...(webAvailable ? {
					browseWeb: tool<WebInput, WebOutput, Record<string, unknown>>({
						description: 'Search public web information or fetch a public webpage. Returns source links with search excerpts or page text; cite relevant links when using them. The chat web-search switch controls this tool.',
						inputSchema: webSchema,
						toModelOutput: ({ output }) => webModelOutput(output),
						execute: (input, options) => { recovery.commit(); return web(input, options.abortSignal ?? signal); }
					})
				} : {})
			};
			const prompt = composeBeaconPrompt({ currentTime: systemTime, toolNames: Object.keys(tools) as BeaconToolName[], contextDescription });
			let ordinaryStep = 0; let observerError: unknown;
			let requestPhase: 'answer' | 'compaction' = 'answer', repairUsed = false, stepStarted = false;
			const steps = { remaining: 20 };
			let installedSummary: BeaconCompaction | undefined;
			let requestMessages = prepareMessages(messages);
			let usageAnchor: BeaconUsageAnchor | undefined, lastPrepared: PreparedBeaconRequest | undefined;
			const anchors = new Map<string, BeaconUsageAnchor>(), measuredRequests = new Map<string, PreparedBeaconRequest>();
			const prepared = (instructions: unknown, messages: readonly unknown[], definitions: readonly { name: string; definition: unknown }[]): PreparedBeaconRequest => ({ source: { provider: connection.provider, baseURL: connection.baseURL, model: connection.model }, phase: requestPhase, limits, instructions, activeTools: definitions, messages, media: beaconMedia(messages), projectionFingerprint: beaconFingerprint(messages), contractFingerprint: beaconFingerprint({ instructions, definitions }), unitFingerprints: messages.map(beaconFingerprint) });
			const hardGate = (request: PreparedBeaconRequest) => {
				measuredRequests.set(request.contractFingerprint, request);
				const measured = measureBeaconRequest(request, anchors.get(request.contractFingerprint) ?? usageAnchor);
				if (measured.estimatedInput > measured.budget || requestPhase === 'answer' && measured.estimatedInput >= measured.trigger) { throw new BeaconPreparationError(); }
				return measured;
			};
			const guardedFetch: typeof fetch = async (url, init) => {
				if (typeof init?.body === 'string') {
					const body = JSON.parse(init.body) as { messages?: ModelMessage[]; input?: unknown[]; instructions?: string; tools?: { name?: string; function?: { name?: string } }[] };
					const responses = connection.provider === 'custom';
					const input = body.messages ?? [];
					lastPrepared = responses
						? prepared(body.instructions, body.input ?? [], (body.tools ?? []).map((definition, index) => ({ name: definition.name ?? String(index), definition })))
						: prepared(input.filter(message => message.role === 'system'), input.filter(message => message.role !== 'system'), (body.tools ?? []).map((definition, index) => ({ name: definition.function?.name ?? String(index), definition })));
					hardGate(lastPrepared);
				}
				return recovery.fetch(url, init);
			};
			const logicalStepId = () => `${generation?.requestId ?? 'request'}:${ordinaryStep}`;
			const protocol = new ProtocolRecorder();
			let newlyClosed: { count: number; failures: Map<string, BeaconModelFailure> } | undefined;
			const accepted = new Set<string>();
			const rejected = new Map<string, BeaconModelFailure>();
			const acceptTool = (toolCallId: string, toolName: string, input: unknown, output: import('./toolModelOutput').BeaconModelOutput, activity?: ToolActivity, result?: ToolResultDelta) => {
				if (!generation) { return; }
				const key = `${logicalStepId()}:${toolCallId}`;
				if (accepted.has(key)) { return; }
				generation.acceptCompletedTool({ requestId: generation.requestId, turnIndex: generation.turnIndex, logicalStepId: logicalStepId(), toolCallId, toolName, input, output }, activity, result);
				accepted.add(key);
			};
			const model = wrapLanguageModel({ model: adapters[connection.provider].createModel(connection, guardedFetch) as Exclude<LanguageModel, string>, middleware: { transformParams: async ({ params }) => { hardGate(prepared(undefined, params.prompt, (params.tools ?? []).map((definition, index) => ({ name: 'name' in definition ? definition.name : String(index), definition })))); return params; } } });
			const declarations = Object.entries(tools).map(([name, definition]) => ({ name, definition: { description: definition.description, inputSchema: definition.inputSchema } }));
			const snapshot = () => ({ requestId: generation?.requestId ?? 'temporary', sequence: protocol.sequence, turn: { provider: connection.provider, baseURL: connection.baseURL, model: connection.model, messages: protocol.closedMessages, stepEnds: protocol.stepEnds }, stepEnds: protocol.stepEnds });
			const prepareAnswer = async (current: readonly ModelMessage[], force = false): Promise<ModelMessage[]> => {
				if (observerError) { throw observerError; } requestSignal.throwIfAborted();
				if (steps.remaining < 1) { throw new Error('beacon-step-budget'); }
				const state = generation ? await generation.prepare(snapshot(), requestSignal) : { conversationId: 'temporary', checkpoints: installedSummary ? [installedSummary] : [], units: current.map((message, index): EffectiveUnit => ({ key: String(index), messageId: index, unitIndex: 0, isUserQuestion: message.role === 'user', messages: [message], fingerprint: beaconFingerprint(message) })) };
				const old = selectCompaction(state.units, state.checkpoints);
				let projection = prepareMessages(projectCompaction(state.units, old));
				const input = prepared(prompt.system, projection, declarations), measured = measureBeaconRequest(input, anchors.get(input.contractFingerprint));
				measuredRequests.set(input.contractFingerprint, input);
				// Keep complete tool exchanges. Compact only before the next request.
				if (!force && measured.estimatedInput < measured.trigger) { return projection; }
				if (repairUsed || stepStarted) { throw new BeaconPreparationError(); } repairUsed = true;
				const count = state.units.length - 1, already = old ? coveredCount(state.units, old) : 0;
				if (count < already || count < 1) { throw new BeaconPreparationError(); }
				const prefix = state.units.slice(0, count);
				const retainedUnitsForAnswer = retainedUnits(state.units, count);
				// With a new question after an interrupted continuation, even an
				// unchanged prefix may still have one unsummarized question.
				const pending = retainedUnits(state.units, already, old?.retainedQuestionId).slice(0, -1);
				if (count === already && !pending.some(unit => !retainedUnitsForAnswer.includes(unit))) { throw new BeaconPreparationError(); }
				const tail = retainedUnitsForAnswer.flatMap(unit => [...unit.messages]);
				const last = prefix.at(-1)!;
				const candidate: BeaconCompaction = { schemaVersion: 1, coveredThrough: { messageId: last.messageId, unit: last.unitIndex }, prefixSha256: prefixFingerprint(prefix), summary: '', createdAt: 0, ...(old ? { inputCompaction: { prefixSha256: old.prefixSha256, summarySha256: beaconFingerprint(old.summary) } } : {}) };
				if (retainedUnitsForAnswer.length > 1) { candidate.retainedQuestionId = retainedUnitsForAnswer[0].messageId; }
				// Reserve the unchanged answer contract and retained question/tool batch,
				// including media, before assigning the summary's share of the 60% goal.
				const retained = measureBeaconRequest(prepared(prompt.system, prepareMessages(projectCompaction(state.units, candidate)), declarations));
				const summaryTargetTokens = Math.max(0, measured.target - retained.estimatedInput);
				requestPhase = 'compaction';
				try { candidate.summary = (await compactBeaconContext({ model, prepared: { ...input, phase: 'compaction' }, units: pending, old, tail, context: capabilities.tools ? context?.compactionView?.() : undefined, parameters: connection.parameters, providerOptions, prepareMessages, steps, summaryTargetTokens }, requestSignal)).summary; }
				finally { requestPhase = 'answer'; }
				candidate.createdAt = Date.now();
				projection = prepareMessages(projectCompaction(state.units, candidate));
				const after = measureBeaconRequest(prepared(prompt.system, projection, declarations));
				if (after.estimatedInput >= measured.estimatedInput || after.estimatedInput >= measured.trigger || after.estimatedInput > after.budget) { throw new Error('beacon-compaction-no-gain'); }
				if (generation) { await generation.commitCompaction(candidate, { conversationId: state.conversationId, requestId: generation.requestId, prefixSha256: candidate.prefixSha256 }, requestSignal); }
				installedSummary = candidate; usageAnchor = undefined; anchors.clear(); measuredRequests.clear(); return projection;
			};
			while (true) {
				const checkpoint = () => ({ type: 'protocol' as const, sequence: protocol.consumedSequence, turn: { provider: connection.provider, baseURL: connection.baseURL, model: connection.model, messages: protocol.messages, stepEnds: protocol.stepEnds.slice(0, protocol.consumedSequence) } });
				const streamStepId = () => protocol.stepEnds[protocol.consumedSequence]?.stepId ?? logicalStepId();
				const activityDelta = (activity: ToolActivity) => ({ type: 'activity' as const, activity, logicalStepId: streamStepId() });
				const attemptController = new AbortController();
				let preparationFailed = false;
				const result = streamText({
					model,
					system: prompt.system,
					messages: requestMessages,
					prepareStep: async ({ messages }) => {
						try {
							if (observerError) { throw observerError; }
							const current = newlyClosed ? [...messages.slice(0, -newlyClosed.count), ...normalizeNewToolFailures(messages.slice(-newlyClosed.count), newlyClosed.failures)] : messages;
							newlyClosed = undefined;
							return { messages: await prepareAnswer(prepareMessages(current)), maxOutputTokens };
						} catch (error) { preparationFailed = true; throw error; }
					},
					providerOptions,
					// SDK's default logger includes request bodies. Report through the
					// classified diagnostics and the consumed error stream instead.
					onError: () => {},
					onStepEnd: step => {
						try {
							const failures = new Map<string, BeaconModelFailure>();
							for (const part of step.content) {
								if (part.type === 'tool-error' || part.type === 'tool-call' && part.invalid) {
									if (!failures.has(part.toolCallId)) { failures.set(part.toolCallId, sdkToolFailure(part.error)); }
								}
							}
							for (const part of step.content) {
								if (!requestSignal.aborted && part.type === 'tool-call' && failures.has(part.toolCallId)) {
									const failure = failures.get(part.toolCallId)!;
									acceptTool(part.toolCallId, part.toolName, part.input, modelFailureOutput(failure), Object.hasOwn(tools, part.toolName) ? toolActivity(part.toolCallId, part.input, 'error', part.toolName, failure.code === 'invalid_arguments' ? 'invalid-input' : 'unavailable') : undefined);
								}
							}
							newlyClosed = { count: step.response.messages.length, failures };
							protocol.seal(normalizeNewToolFailures(step.response.messages, failures), logicalStepId());
							generation?.acceptClosed({ requestId: generation.requestId, sequence: protocol.sequence, turn: { provider: connection.provider, baseURL: connection.baseURL, model: connection.model, messages: protocol.closedMessages, stepEnds: protocol.stepEnds }, stepEnds: protocol.stepEnds });
							ordinaryStep++;
							steps.remaining--; repairUsed = false; stepStarted = false;
							const inputTokens = beaconContextInputTokens(step.usage);
							if (lastPrepared && inputTokens) { usageAnchor = { source: lastPrepared.source, phase: lastPrepared.phase, inputTokens, projectionFingerprint: lastPrepared.projectionFingerprint, contractFingerprint: lastPrepared.contractFingerprint, unitFingerprints: lastPrepared.unitFingerprints }; }
							if (inputTokens) { for (const value of measuredRequests.values()) { if (value.phase === 'answer') { anchors.set(value.contractFingerprint, { source: value.source, phase: value.phase, inputTokens, projectionFingerprint: value.projectionFingerprint, contractFingerprint: value.contractFingerprint, unitFingerprints: value.unitFingerprints }); } } }
							measuredRequests.clear();
						} catch (error) { observerError = error; }
					},
					onToolExecutionEnd: event => {
						if (!generation) { return; }
						try {
							const name = event.toolCall.toolName, result = event.toolOutput;
							if (result.type === 'tool-error' && requestSignal.aborted) { return; }
							const output = result.type === 'tool-error' ? modelFailureOutput(sdkToolFailure(result.error)) : name === 'inspectFile' ? fileModelOutput(result.output as FileOutput) : name === 'browseWeb' ? webModelOutput(result.output as WebOutput) : contextModelOutput(name as BeaconContextToolName, result.output as ContextOutput);
							let error: ToolError | undefined;
							let detail: ToolResultDelta | undefined;
							if (result.type === 'tool-error') { error = InvalidToolInputError.isInstance(result.error) ? 'invalid-input' : 'unavailable'; }
							else if (name === 'inspectFile') {
								const value = result.output as FileOutput;
								error = value.ok === true ? undefined : toolErrorCode(value.code);
								detail = fileResult(event.toolCall.toolCallId, event.toolCall.input, value);
							}
							else if (name === 'browseWeb') {
								const value = result.output as WebOutput;
								if (value.ok) { detail = { type: 'web-result', sources: value.sources }; }
								else { error = value.error; }
							}
							else { const value = result.output as ContextOutput; error = !value.error ? undefined : toolErrorCode(typeof value.error === 'object' ? value.error.code : value.error); }
							const activity = Object.hasOwn(tools, name) ? toolActivity(event.toolCall.toolCallId, event.toolCall.input, error ? 'error' : 'complete', name, error) : undefined;
							// Stop may retire the consumer before the stream delivers these details.
							acceptTool(event.toolCall.toolCallId, name, event.toolCall.input, output, activity, detail);
						} catch (error) { observerError = error; }
					},
					tools: Object.keys(tools).length ? tools : undefined,
					onChunk: ({ chunk }) => { if ((chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') && chunk.text || chunk.type === 'tool-input-start' || chunk.type === 'tool-call') { stepStarted = true; } },
					onToolExecutionStart: () => { stepStarted = true; },
					stopWhen: () => steps.remaining <= 0,
					abortSignal: AbortSignal.any([requestSignal, attemptController.signal]),
					maxRetries: 0,
					...connection.parameters,
					maxOutputTokens
				});
				let startedStep = false;
				try {
					for await (const part of result.fullStream) {
						if (((part.type === 'text-delta' || part.type === 'reasoning-delta') && part.text) || part.type === 'tool-input-start' || part.type === 'tool-call') { recovery.commit(); }
						// finish-step is forwarded before onStepEnd finishes. The SDK waits for
						// that callback before starting another step or emitting the final finish.
						if (part.type === 'start-step') {
							if (startedStep) { protocol.finishStep(); yield checkpoint(); }
							startedStep = true;
						}
						if (part.type === 'text-delta' || part.type === 'reasoning-delta') {
							protocol.text(part.type === 'text-delta' ? 'text' : 'reasoning', part.id, part.text, part.providerMetadata);
							yield { type: part.type === 'text-delta' ? 'text' : 'reasoning', text: part.text, turn: checkpoint().turn, sequence: checkpoint().sequence };
						}
						if (part.type === 'text-end' || part.type === 'reasoning-end') { protocol.text(part.type === 'text-end' ? 'text' : 'reasoning', part.id, '', part.providerMetadata); yield checkpoint(); }
						if (part.type === 'finish') { protocol.finishStep(); yield checkpoint(); }
						if (part.type === 'tool-call') {
							rejected.delete(part.toolCallId);
							if (part.invalid) { rejected.set(part.toolCallId, sdkToolFailure(part.error)); }
							protocol.call({ type: 'tool-call', toolCallId: part.toolCallId, toolName: part.toolName, input: part.input, providerOptions: part.providerMetadata });
							if (Object.hasOwn(tools, part.toolName)) { yield activityDelta(toolActivity(part.toolCallId, part.input, 'running', part.toolName)); }
						}
						if (part.type === 'tool-result' && part.toolName === 'inspectFile') {
							const output = part.output as FileOutput;
							protocol.result({ type: 'tool-result', toolCallId: part.toolCallId, toolName: part.toolName, output: fileModelOutput(output), providerOptions: part.providerMetadata });
							yield checkpoint();
							if (!accepted.has(`${streamStepId()}:${part.toolCallId}`)) { yield fileResult(part.toolCallId, part.input, output); }
							yield activityDelta(toolActivity(part.toolCallId, part.input, output?.ok === true ? 'complete' : 'error', part.toolName, output?.ok === true ? undefined : toolErrorCode(output?.code)));
						}
						if (part.type === 'tool-result' && part.toolName === 'browseWeb') {
							const output = part.output as WebOutput;
							protocol.result({ type: 'tool-result', toolCallId: part.toolCallId, toolName: part.toolName, output: webModelOutput(output), providerOptions: part.providerMetadata });
							yield checkpoint();
							if (output.ok && !accepted.has(`${streamStepId()}:${part.toolCallId}`)) { yield { type: 'web-result', sources: output.sources }; }
							yield activityDelta(toolActivity(part.toolCallId, part.input, output.ok ? 'complete' : 'error', part.toolName, output.ok ? undefined : output.error));
						}
						if (part.type === 'tool-result' && contextToolNames.includes(part.toolName as BeaconContextToolName)) {
							const output = part.output as ContextOutput;
							protocol.result({ type: 'tool-result', toolCallId: part.toolCallId, toolName: part.toolName, output: contextModelOutput(part.toolName as BeaconContextToolName, output), providerOptions: part.providerMetadata });
							yield checkpoint();
							yield activityDelta(toolActivity(part.toolCallId, part.input, !output.error ? 'complete' : 'error', part.toolName, !output.error ? undefined : toolErrorCode(typeof output.error === 'object' ? output.error.code : output.error)));
						}
						if (part.type === 'tool-error' && !requestSignal.aborted) {
							protocol.result({ type: 'tool-result', toolCallId: part.toolCallId, toolName: part.toolName, output: modelFailureOutput(rejected.get(part.toolCallId) ?? sdkToolFailure(part.error)), providerOptions: part.providerMetadata }); yield checkpoint();
							if (Object.hasOwn(tools, part.toolName)) { yield activityDelta(toolActivity(part.toolCallId, part.input, 'error', part.toolName, rejected.get(part.toolCallId)?.code === 'invalid_arguments' || InvalidToolInputError.isInstance(part.error) ? 'invalid-input' : 'unavailable')); }
						}
						// The SDK can end a timed-out stream with an abort event instead of
						// throwing. Preserve the deadline reason even after partial output.
						if (part.type === 'abort') { throw requestSignal.reason ?? new Error('incomplete-response'); }
						if (part.type === 'error') { throw part.error; }
						if (part.type === 'finish' && part.finishReason !== 'stop') { throw new Error('incomplete-response'); }
					}
					if (observerError) { throw observerError; }
				} catch (error) {
					attemptController.abort();
					// Preparing a request may already have read fixed records or attempted
					// publication. Its failure must not replay the whole preparation.
					if (!preparationFailed && await recovery.retryStream(error)) { continue; }
					const failure = recovery.wrap(error);
					if (!requestSignal.aborted && !stepStarted && !repairUsed && (failure instanceof BeaconPreparationError || failure instanceof RequestRejectedError && failure.code === 'CONTEXT_TOO_LARGE')) { requestMessages = await prepareAnswer(requestMessages, true); continue; }
					throw failure;
				} finally { attemptController.abort(); }
				break;
			}
		} catch (error) { throw recovery.wrap(error); }
		finally { progress?.(undefined); }
	};
}
