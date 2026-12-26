/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { streamText, type ModelMessage } from 'ai';
import type { Connection } from './connection';
import { measureBeaconRequest, type PreparedBeaconRequest } from './contextBudget';
import { redactContext } from './contextRedaction';
import { adapters } from './modelProvider';
import { reasoningOptions, type ModelCapabilities } from './models';
import { auxiliarySystem } from './prompts';

type AuxiliaryMessage = { role: 'user' | 'assistant'; text: string };
export type AuxiliaryRequest = (messages: readonly AuxiliaryMessage[], signal: AbortSignal) => AsyncIterable<string>;

/** Both chat paths reserve exactly the output limit they send. Only an unusable default can shrink. */
export function chatRequestLimits(capabilities: ModelCapabilities, output?: number): PreparedBeaconRequest['limits'] {
	const contextWindow = capabilities.contextWindow!, maximum = capabilities.maxOutputTokens!;
	const defaultOutput = maximum < contextWindow ? maximum : Math.max(1, Math.floor(contextWindow / 4));
	return { contextWindow, maxInputTokens: capabilities.maxInputTokens!, maxOutputTokens: output ?? defaultOutput };
}

class AuxiliaryError extends Error { }

/** Measure the adapter's final projection, not the unescaped text or an earlier turn. */
function checkPayload(connection: Connection, limits: PreparedBeaconRequest['limits'], payload: unknown): void {
	if (typeof payload !== 'string') { throw new AuxiliaryError('auxiliary-request-failed'); }
	const body = JSON.parse(payload) as {
		model: string; tools?: unknown[]; messages?: ModelMessage[]; max_tokens?: number;
		instructions?: string; input?: unknown[]; max_output_tokens?: number; store?: boolean; previous_response_id?: string; conversation?: unknown;
	};
	const responses = connection.provider === 'custom';
	const output = responses ? body.max_output_tokens : body.max_tokens;
	const input = responses ? body.input : body.messages;
	if (body.model !== connection.model || output !== limits.maxOutputTokens || !Array.isArray(input) || !input.length || body.tools?.length ||
		(responses && (body.store !== false || body.previous_response_id !== undefined || body.conversation !== undefined))) {
		throw new AuxiliaryError('auxiliary-request-failed');
	}
	const { estimatedInput, budget } = measureBeaconRequest({
		source: { provider: connection.provider, baseURL: connection.baseURL, model: connection.model }, phase: 'answer', limits,
		instructions: responses ? body.instructions : body.messages!.filter(message => message.role === 'system'),
		messages: responses ? input : body.messages!.filter(message => message.role !== 'system'), activeTools: [], media: [],
		// No history, usage anchor or subsequent step exists for this request.
		projectionFingerprint: '', contractFingerprint: '', unitFingerprints: []
	});
	if (estimatedInput > budget) { throw new AuxiliaryError('auxiliary-context-capacity'); }
}

interface FailureDetail { code?: string; type?: string }
interface ProviderFailure extends FailureDetail {
	statusCode?: number; name?: string; cause?: unknown; responseBody?: string;
	data?: { error?: FailureDetail }; error?: FailureDetail; response?: { error?: FailureDetail };
}

function failureCode(error: unknown): string {
	for (let depth = 0; depth < 5 && error && typeof error === 'object'; depth++) {
		if (error instanceof AuxiliaryError) { return error.message; }
		const failure = error as ProviderFailure;
		let detail = failure.data?.error ?? failure.error ?? failure.response?.error;
		// Some adapters leave code-only errors unparsed when the message is missing.
		if (!detail && typeof failure.responseBody === 'string' && failure.responseBody.length <= 16384) {
			try { detail = JSON.parse(failure.responseBody)?.error; } catch { /* Use the status, never the raw message. */ }
		}
		const codes = [detail?.code, detail?.type, failure.code, failure.type].filter((code): code is string => typeof code === 'string' && code.length <= 128).map(code => code.toLowerCase());
		const has = (...values: string[]) => codes.some(code => values.includes(code));
		if (has('context_length_exceeded', 'prompt_too_long', 'max_tokens_exceeded')) { return 'auxiliary-context-capacity'; }
		if (failure.statusCode === 402 || has('insufficient_quota', 'quota_exceeded', 'billing_hard_limit', 'billing_hard_limit_reached', 'credits_exhausted')) { return 'auxiliary-quota'; }
		if (failure.statusCode === 401 || failure.statusCode === 403 || has('authentication_error', 'invalid_api_key', 'permission_denied')) { return 'auxiliary-authentication'; }
		if (failure.statusCode === 429 || has('rate_limit', 'rate_limit_error', 'rate_limit_exceeded', 'too_many_requests', 'resource_exhausted')) { return 'auxiliary-rate-limit'; }
		if (failure.statusCode === 408 || failure.statusCode === 504 || failure.name === 'TimeoutError' || has('etimedout', 'und_err_connect_timeout', 'und_err_headers_timeout', 'und_err_body_timeout')) { return 'auxiliary-timeout'; }
		error = failure.cause;
	}
	return 'auxiliary-request-failed';
}

/** One tab, one transport attempt. Never enter the chat session, tools or recovery loop. */
export async function* generateAuxiliary(connection: Connection, messages: readonly AuxiliaryMessage[], signal: AbortSignal, request: typeof fetch, diagnosticLocale?: string): AsyncIterable<string> {
	const controller = new AbortController();
	const deadline = AbortSignal.timeout(180000);
	const requestSignal = AbortSignal.any([signal, deadline, controller.signal]);
	try {
		requestSignal.throwIfAborted();
		const capabilities = connection.capabilities!;
		const limits = chatRequestLimits(capabilities, connection.parameters.maxOutputTokens);
		if (limits.contextWindow <= limits.maxOutputTokens) { throw new AuxiliaryError('beacon-invalid-model-budget'); }
		const input: ModelMessage[] = messages.map(({ role, text }) => {
			if ((role !== 'user' && role !== 'assistant') || typeof text !== 'string') { throw new AuxiliaryError('auxiliary-request-failed'); }
			return { role, content: redactContext(text, true) };
		});
		let sent = false;
		const model = adapters[connection.provider].createModel(connection, async (url, init) => {
			if (sent) { throw new AuxiliaryError('auxiliary-request-failed'); }
			checkPayload(connection, limits, init?.body);
			requestSignal.throwIfAborted();
			sent = true;
			return request(url, init);
		});
		const system = diagnosticLocale ? auxiliarySystem + `

# DIAGNOSTIC ANALYSIS
For this task always explain in ${diagnosticLocale.toLowerCase().startsWith('zh') ? 'Simplified Chinese' : 'English'}, the BeCoder interface language, regardless of the language of the compiler or request. Preserve quoted GCC diagnostics, code, API names and identifiers exactly. All supplied line and column numbers already match the editor (one-based). Use those editor numbers only, without converting them or mentioning internal offsets.` : auxiliarySystem;
		const result = streamText({
			model, system, messages: input, ...connection.parameters, maxOutputTokens: limits.maxOutputTokens,
			// Responses is stateless; unlike chat, there is no encrypted reasoning to replay.
			providerOptions: connection.provider === 'custom' ? { openai: { store: false, forceReasoning: false } }
				: reasoningOptions(connection.provider, connection.model, capabilities, connection.modelSettings ?? {}),
			abortSignal: requestSignal, maxRetries: 0, streamRetries: 0, onError: () => {}
		});
		// An idle SDK stream may not emit an abort event until its next read.
		// Cancel this reader too; do not wait for the SDK's other tee branch.
		const reader = result.fullStream.getReader();
		requestSignal.addEventListener('abort', () => {
			void reader.cancel().catch(() => {});
			reader.releaseLock();
		}, { once: true });
		let answered = false, complete = false;
		while (true) {
			requestSignal.throwIfAborted();
			const { value: part, done } = await reader.read();
			requestSignal.throwIfAborted();
			if (done) { break; }
			if (part.type === 'error') { throw part.error; }
			if (part.type === 'abort' || part.type === 'tool-call') { throw new AuxiliaryError('auxiliary-incomplete'); }
			if (part.type === 'text-delta' && part.text) {
				answered ||= !!part.text.trim();
				yield part.text;
			}
			if (part.type === 'finish') { complete = part.finishReason === 'stop'; }
		}
		if (!answered || !complete) { throw new AuxiliaryError('auxiliary-incomplete'); }
	} catch (error) {
		if (signal.aborted) { throw new DOMException('Aborted', 'AbortError'); }
		// Never expose an SDK error (including its cause, raw body or request headers).
		throw new Error(deadline.aborted ? 'auxiliary-timeout' : failureCode(error));
	} finally {
		controller.abort();
	}
}
