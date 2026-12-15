/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { parseDeepSeekModels } from './deepseekModels';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { streamText, wrapLanguageModel, type LanguageModel } from 'ai';
import { ConnectionError, normalizeBaseURL, requiresApiKey, type Connection, type ModelInfo, type ProviderId } from './connection';
import { defaultCapabilities, reasoningOptions, resolveCapabilities, serviceCapabilities, translationModelSettings, translationReasoningOptions, validCapability, type ModelCapabilities } from './models';

interface ProviderAdapter {
	createModel(connection: Connection, request: typeof fetch): Exclude<LanguageModel, string>;
	listModels(connection: Connection, signal: AbortSignal, request: typeof fetch): Promise<ModelInfo[]>;
}

function options(connection: Connection, request: typeof fetch) {
	return {
		apiKey: connection.apiKey || (connection.provider === 'ollama' ? 'ollama' : undefined),
		baseURL: normalizeBaseURL(connection.baseURL, connection.provider),
		fetch: ((url, init) => request(url, { ...init, redirect: 'error' })) as typeof fetch,
	};
}

function compatibleAdapter(name: ProviderId, listModels = listCompatibleModels): ProviderAdapter {
	return {
		createModel: (connection, request) => createOpenAICompatible({ ...options(connection, request), name })(connection.model),
		listModels
	};
}

function customResponsesModel(connection: Connection, request: typeof fetch): Exclude<LanguageModel, string> {
	const model = createOpenAI({
		...options(connection, request), name: 'custom',
		// An explicit empty value prevents SDK environment fallback. Remove its
		// generated empty Bearer header before the request reaches any endpoint.
		apiKey: connection.apiKey ?? '',
		fetch: (url, init) => {
			const headers = new Headers(init?.headers);
			if (!connection.apiKey) { headers.delete('authorization'); }
			return request(url, { ...init, headers, redirect: 'error' });
		}
	}).responses(connection.model);
	return wrapLanguageModel({ model, middleware: {
		// Responses otherwise normalizes omitted strict to true. Beacon's tools
		// deliberately have optional parameters (for example an empty list query).
		transformParams: async ({ params }) => ({ ...params, tools: params.tools?.map(tool => tool.type === 'function' ? { ...tool, strict: false } : tool) })
	} });
}

export const adapters: Record<ProviderId, ProviderAdapter> = {
	deepseek: {
		createModel: (connection, request) => createDeepSeek(options(connection, request))(connection.model),
		listModels: listCompatibleModels
	},
	bailian: compatibleAdapter('bailian', listBailianModels),
	moonshot: compatibleAdapter('moonshot'),
	ollama: compatibleAdapter('ollama'),
	custom: {
		createModel: customResponsesModel,
		listModels: listCompatibleModels
	}
};

function headers(connection: Connection): Record<string, string> {
	return connection.apiKey ? { Authorization: `Bearer ${connection.apiKey}` } : {};
}

function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function safeModelText(value: unknown, maximum: number): value is string { return typeof value === 'string' && !!value.trim() && value.length <= maximum && !/[\x00-\x1f\x7f-\x9f]/.test(value); }

function validateMetadata(value: Record<string, unknown>): void {
	for (const field of ['purpose', 'vision', 'reasoning', 'tools', 'contextWindow', 'maxInputTokens', 'maxOutputTokens', 'reasoningEfforts'] as const) {
		if (value[field] !== undefined && !validCapability(field, value[field])) { throw new Error('invalid-model-list'); }
	}
	for (const field of ['capabilities', 'features', 'input_modalities', 'output_modalities']) {
		if (value[field] !== undefined && (!Array.isArray(value[field]) || !value[field].every(item => typeof item === 'string'))) { throw new Error('invalid-model-list'); }
	}
	if (value.model_info !== undefined && !record(value.model_info)) { throw new Error('invalid-model-list'); }
	for (const info of [value, record(value.model_info) ? value.model_info : {}]) {
		for (const [key, field] of [['context_window', 'contextWindow'], ['max_input_tokens', 'maxInputTokens'], ['max_output_tokens', 'maxOutputTokens']] as const) {
			if (info[key] !== undefined && info[key] !== null && !validCapability(field, info[key])) { throw new Error('invalid-model-list'); }
		}
	}
	if (value.inference_metadata !== undefined) {
		if (!record(value.inference_metadata)) { throw new Error('invalid-model-list'); }
		for (const key of ['request_modality', 'response_modality']) {
			const modalities = value.inference_metadata[key];
			if (modalities !== undefined && (!Array.isArray(modalities) || !modalities.every(item => typeof item === 'string'))) { throw new Error('invalid-model-list'); }
		}
	}
}

function modelInfo(connection: Connection, id: unknown, metadata: unknown): ModelInfo {
	if (!safeModelText(id, 256) || !record(metadata) || (metadata.name !== undefined && !safeModelText(metadata.name, 120))) { throw new Error('invalid-model-list'); }
	validateMetadata(metadata);
	const declared = serviceCapabilities(metadata);
	// Ollama detail is merged before capacity defaults so missing fields stay distinguishable.
	const capabilities = connection.provider === 'ollama' ? declared ?? { ...defaultCapabilities } : resolveCapabilities(connection.provider, connection.baseURL, id, declared);
	const modalities = record(metadata.inference_metadata) ? metadata.inference_metadata : {};
	for (const values of [metadata.input_modalities ?? modalities.request_modality, metadata.output_modalities ?? modalities.response_modality]) {
		if (Array.isArray(values) && !values.some(item => typeof item === 'string' && item.toLowerCase() === 'text')) { capabilities.purpose = 'image'; }
	}
	return { id: id.trim(), ...(metadata.name ? { name: String(metadata.name).trim() } : {}), provider: connection.provider, capabilities };
}

function addModel(models: Map<string, ModelInfo>, model: ModelInfo): void {
	const previous = models.get(model.id);
	if (previous && JSON.stringify(previous) !== JSON.stringify(model)) { throw new Error('invalid-model-list'); }
	models.set(model.id, model);
}

function chatModels(models: Iterable<ModelInfo>): ModelInfo[] {
	return [...models].filter(model => ['chat', 'unknown'].includes(model.capabilities?.purpose ?? 'chat')).sort((a, b) => a.id.localeCompare(b.id));
}

/** No redirects with credentials; no provider error body is exposed to the UI. */
async function listCompatibleModels(connection: Connection, signal: AbortSignal, request: typeof fetch): Promise<ModelInfo[]> {
	const response = await request(`${normalizeBaseURL(connection.baseURL, connection.provider)}/models`, { headers: headers(connection), signal, redirect: 'error' });
	if (!response.ok) { throw new ConnectionError(response.status); }
	const body: unknown = await response.json();
	if (connection.provider === 'deepseek') { return parseDeepSeekModels(body); }
	if (!record(body) || !Array.isArray(body.data) || body.data.length > 2000) { throw new Error('invalid-model-list'); }
	const models = new Map<string, ModelInfo>();
	for (const entry of body.data) { addModel(models, modelInfo(connection, record(entry) ? entry.id : undefined, entry)); }
	return chatModels(models.values());
}

async function listBailianModels(connection: Connection, signal: AbortSignal, request: typeof fetch): Promise<ModelInfo[]> {
	const baseURL = normalizeBaseURL(connection.baseURL, connection.provider);
	if (!baseURL.endsWith('/compatible-mode/v1')) { return listCompatibleModels(connection, signal, request); }
	const models = new Map<string, ModelInfo>();
	let count = 0;
	for (let page = 1; page <= 2000; page++) {
		const response = await request(`${baseURL.replace(/\/compatible-mode\/v1$/, '/api/v1')}/models?page_no=${page}&page_size=100&capabilities=TG`, { headers: headers(connection), signal, redirect: 'error' });
		if (!response.ok) { throw new ConnectionError(response.status); }
		const body: unknown = await response.json();
		if (!record(body) || body.success === false || !record(body.output)) { throw new Error('invalid-model-list'); }
		const { models: entries, total } = body.output;
		if (!Array.isArray(entries) || entries.length > 100 || (total !== undefined && (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 || total > 2000)) || count + entries.length > 2000) { throw new Error('invalid-model-list'); }
		const previousIds = new Set(models.keys());
		for (const entry of entries) { addModel(models, modelInfo(connection, record(entry) ? entry.model : undefined, entry)); }
		count += entries.length;
		if (entries.length > 0 && entries.every(entry => record(entry) && typeof entry.model === 'string' && previousIds.has(entry.model.trim()))) { throw new Error('invalid-model-list'); }
		if (typeof total === 'number') {
			if (count > total || (!entries.length && count < total)) { throw new Error('invalid-model-list'); }
			if (count === total) { return chatModels(models.values()); }
		} else if (entries.length < 100) { return chatModels(models.values()); }
		if (count === 2000) { throw new Error('invalid-model-list'); }
	}
	throw new Error('model-list-too-large');
}

/**
 * Provider construction is deliberately delegated to the Vercel AI SDK.
 * Beacon owns the connection snapshot and SecretStorage boundary; it does not
 * implement provider-specific chat payloads or stream parsers.
 */
export async function listModels(connection: Connection, signal: AbortSignal, request: typeof fetch = fetch): Promise<ModelInfo[]> {
	if (requiresApiKey(connection.provider) && !connection.apiKey) { throw new ConnectionError(401); }
	const models = await adapters[connection.provider].listModels(connection, signal, request);
	if (connection.provider === 'ollama') {
		for (let start = 0; start < models.length; start += 4) {
			signal.throwIfAborted();
			await Promise.all(models.slice(start, start + 4).map(async model => {
				try {
					const detail = await inspectModel({ ...connection, model: model.id }, AbortSignal.any([signal, AbortSignal.timeout(5000)]), request);
					if (detail) { model.capabilities = { ...model.capabilities, ...detail }; }
				} catch { signal.throwIfAborted(); }
			}));
		}
		for (const model of models) { model.capabilities = resolveCapabilities(connection.provider, connection.baseURL, model.id, model.capabilities); }
	}
	signal.throwIfAborted();
	return chatModels(models);
}

/** Read one local model's metadata; never pull models or change runtime configuration. */
export async function inspectModel(connection: Pick<Connection, 'provider' | 'baseURL' | 'model' | 'apiKey'>, signal: AbortSignal, request: typeof fetch = fetch): Promise<ModelCapabilities | undefined> {
	if (connection.provider !== 'ollama' || !connection.model) { return; }
	const baseURL = normalizeBaseURL(connection.baseURL, connection.provider);
	if (!baseURL.endsWith('/v1') || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname)) { return; }
	const response = await request(`${baseURL.slice(0, -3)}/api/show`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(connection.apiKey ? { Authorization: `Bearer ${connection.apiKey}` } : {}) }, body: JSON.stringify({ model: connection.model }), signal, redirect: 'error' });
	if (response.status === 404) { return; }
	if (!response.ok) { throw new ConnectionError(response.status); }
	const value: unknown = await response.json();
	if (!record(value)) { throw new Error('invalid-model-list'); }
	validateMetadata(value);
	const context = Object.entries(record(value.model_info) ? value.model_info : {}).find(([key]) => key.endsWith('.context_length'))?.[1];
	return serviceCapabilities({ ...value, ...(validCapability('contextWindow', context) ? { contextWindow: context } : {}) }, true);
}

/** A user-triggered probe never receives conversation context or generation overrides. */
export async function testModelConnection(connection: Connection, signal: AbortSignal, request: typeof fetch = fetch): Promise<void> {
	const controller = new AbortController();
	const result = streamText({ model: adapters[connection.provider].createModel(connection, request), messages: [{ role: 'user', content: 'Reply with OK.' }], ...(connection.provider === 'custom' ? { providerOptions: reasoningOptions('custom', connection.model, defaultCapabilities, {}) } : {}), abortSignal: AbortSignal.any([signal, controller.signal]), maxRetries: 0, onError: () => {} });
	try {
		for await (const part of result.fullStream) {
			if (part.type === 'error') { throw part.error; }
			if (part.type === 'text-delta' && part.text.trim()) { return; }
		}
		signal.throwIfAborted(); throw new Error('empty-response');
	} finally { controller.abort(); }
}

export interface TranslationRequestDiagnostic {
	elapsedMs: number;
	firstResponseMs?: number;
	firstTextMs?: number;
	inputTokens?: number;
	outputTokens?: number;
	reasoningTokens?: number;
	failure?: string;
	finishReason?: string;
	maxOutputTokens?: number;
	outputMode?: 'json' | 'text';
}
export interface TranslationGenerationOptions {
	onActivity?(): void;
	diagnostic?(value: TranslationRequestDiagnostic): void;
	responseTimeoutMs?: number;
	idleTimeoutMs?: number;
}

class TranslationGenerationError extends Error { }

function translationStructuredFailure(...values: unknown[]): string | undefined {
	for (const value of values) {
		if (!record(value)) { continue; }
		const detail = record(value.error) ? value.error : undefined;
		const responseError = record(value.response) && record(value.response.error) ? value.response.error : undefined;
		for (const code of [detail?.code, detail?.type, responseError?.code, responseError?.type, value.code, value.type]) {
			if (typeof code !== 'string' || code.length > 128) { continue; }
			const normalized = code.toLowerCase();
			if (['insufficient_quota', 'quota_exceeded', 'billing_hard_limit', 'billing_hard_limit_reached', 'credits_exhausted'].includes(normalized)) { return 'translation-quota'; }
			if (['authentication_error', 'invalid_api_key', 'permission_denied'].includes(normalized)) { return 'translation-authentication'; }
			if (['rate_limit', 'rate_limit_error', 'rate_limit_exceeded', 'too_many_requests', 'resource_exhausted'].includes(normalized)) { return 'translation-rate-limit'; }
		}
	}
	return;
}

function translationFailure(error: unknown): Error {
	if (error instanceof TranslationGenerationError) { return error; }
	const failures: { statusCode?: number; code?: string; name?: string; message?: string }[] = [];
	let current: unknown = error;
	for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth++) {
		const value = current as { statusCode?: number; code?: string; name?: string; message?: string; data?: unknown; responseBody?: unknown; cause?: unknown };
		let body: unknown;
		if (typeof value.responseBody === 'string' && value.responseBody.length <= 16384) {
			try { body = JSON.parse(value.responseBody); } catch { /* Invalid error bodies retain the HTTP classification. */ }
		}
		const structured = translationStructuredFailure(value.data, body, value);
		if (structured) { return new Error(structured); }
		failures.push(value); current = value.cause;
	}
	for (const value of failures) {
		const status = value.statusCode;
		if (status === 401 || status === 403) { return new Error('translation-authentication'); }
		if (status === 402) { return new Error('translation-quota'); }
		if (status === 429) { return new Error('translation-rate-limit'); }
		if (status !== undefined && status >= 500) { return new Error('translation-unavailable'); }
		if (status === 400 && /thinking|reasoning|enable_thinking/i.test(value.message ?? '')) { return new Error('translation-thinking-unsupported'); }
		if (status !== undefined && status >= 400) { return new Error('translation-request-rejected'); }
		if (/^(ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|UND_ERR_)/.test(value.code ?? '') || value.name === 'TypeError') { return new Error('translation-network'); }
	}
	return new Error('translation-service-failed');
}

/** Independent task generation: no conversation assembly, tools, retries or history writes. */
export async function generateTranslationBatch(connection: Connection, system: string, payload: string, signal: AbortSignal, request: typeof fetch = fetch, options: TranslationGenerationOptions = {}): Promise<string> {
	signal.throwIfAborted();
	const controller = new AbortController(), requestSignal = AbortSignal.any([signal, controller.signal]);
	const started = performance.now(), diagnostic: TranslationRequestDiagnostic = { elapsedMs: 0, maxOutputTokens: connection.parameters.maxOutputTokens };
	let timer: ReturnType<typeof setTimeout> | undefined, aborted: (() => void) | undefined;
	const arm = (milliseconds: number, code: string) => { clearTimeout(timer); timer = setTimeout(() => controller.abort(new Error(code)), milliseconds); };
	const report = () => { diagnostic.elapsedMs = Math.round(performance.now() - started); try { options.diagnostic?.(diagnostic); } catch { /* Diagnostics cannot fail a translation. */ } };
	arm(options.responseTimeoutMs ?? 30000, 'translation-response-timeout');
	const fetchTranslation: typeof fetch = async (url, init) => {
		const response = await request(url, { ...init, signal: requestSignal });
		requestSignal.throwIfAborted();
		diagnostic.firstResponseMs ??= Math.round(performance.now() - started);
		arm(options.idleTimeoutMs ?? 20000, 'translation-stream-timeout');
		if (!response.body || !response.ok) { return response; }
		// Count raw stream activity too, including valid provider heartbeat chunks.
		return new Response(response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, output) {
			if (!requestSignal.aborted) { arm(options.idleTimeoutMs ?? 20000, 'translation-stream-timeout'); }
			output.enqueue(chunk);
		} })), { status: response.status, statusText: response.statusText, headers: response.headers });
	};
	try {
		const capabilities = connection.capabilities ?? defaultCapabilities;
		const settings = translationModelSettings(connection.provider, connection.modelSettings ?? {}, connection.translationThinking);
		const officialJson = connection.provider === 'deepseek' && ['https://api.deepseek.com', 'https://api.deepseek.com/v1'].includes(normalizeBaseURL(connection.baseURL, connection.provider).replace(/\/$/, ''));
		const baseModel = adapters[connection.provider].createModel(connection, fetchTranslation);
		const model = officialJson ? wrapLanguageModel({ model: baseModel, middleware: { transformParams: async ({ params }) => ({ ...params, responseFormat: { type: 'json' } }) } }) : baseModel;
		diagnostic.outputMode = officialJson ? 'json' : 'text';
		const result = streamText({ model, system,
			messages: [{ role: 'user', content: payload }], abortSignal: requestSignal, maxRetries: 0, onError: () => {},
			...connection.parameters, ...(officialJson && settings.thinking === 'disabled' ? { temperature: 0, topP: undefined } : {}), providerOptions: translationReasoningOptions(connection.provider, connection.model, capabilities, settings, connection.translationThinking) });
		const consume = async () => {
			let text = '', bytes = 0;
			for await (const part of result.fullStream) {
				requestSignal.throwIfAborted();
				if (part.type === 'error') { throw part.error; }
				if ((part.type === 'text-delta' || part.type === 'reasoning-delta') && part.text) { options.onActivity?.(); }
				if (part.type === 'text-delta') {
					diagnostic.firstTextMs ??= Math.round(performance.now() - started);
					text += part.text; bytes += Buffer.byteLength(part.text, 'utf8');
					if (bytes > 8 * 1024 * 1024) { throw new TranslationGenerationError('translation-too-large'); }
				}
			}
			requestSignal.throwIfAborted();
			const finishReason = await result.finishReason;
			diagnostic.finishReason = finishReason;
			const usage = await result.usage;
			diagnostic.inputTokens = usage.inputTokens; diagnostic.outputTokens = usage.outputTokens; diagnostic.reasoningTokens = usage.outputTokenDetails.reasoningTokens;
			if (finishReason === 'length') { throw new TranslationGenerationError('translation-truncated'); }
			if (finishReason !== 'stop') { throw new TranslationGenerationError('translation-incomplete'); }
			if (!text.trim()) { throw new TranslationGenerationError('translation-empty-response'); }
			return text;
		};
		const cancellation = new Promise<never>((_resolve, reject) => {
			aborted = () => reject(requestSignal.reason);
			if (requestSignal.aborted) { aborted(); } else { requestSignal.addEventListener('abort', aborted, { once: true }); }
		});
		const text = await Promise.race([consume(), cancellation]); report(); return text;
	} catch (error) {
		const failure = signal.aborted ? signal.reason : controller.signal.aborted ? controller.signal.reason : translationFailure(error);
		const parentFailure = signal.reason instanceof Error ? signal.reason.message : '';
		diagnostic.failure = signal.aborted ? parentFailure === 'translation-timeout' ? 'translation-timeout' : parentFailure.startsWith('translation-') ? 'task-aborted' : 'cancelled' : failure instanceof Error ? failure.message : 'translation-service-failed';
		report(); throw failure;
	} finally {
		clearTimeout(timer); if (aborted) { requestSignal.removeEventListener('abort', aborted); }
		controller.abort();
	}
}
