/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import { isProvider, normalizeBaseURL, providers, requiresApiKey, secretName, type Connection, type ConnectionState, type ProviderId, type TranslationConnection } from './connection';
import type { Generate } from './session';
import type { AuxiliaryRequest } from './auxiliaryModel';
import { ProviderTests } from './providerTests';
import { ModelCapabilityError, resolveCapabilities, translationModelSettings } from './models';
import { modelParameterIssues, replaceDiscoveredModels, emptyConfiguration, parseConfiguration, parseModel, validateModel, type ConfiguredModel, type ModelDiscovery, type ModelConfiguration, type SettingsCommand, type SettingsSnapshot } from './modelConfiguration';
import type { FileTool, FilePermission, FileRoot } from './fileTools';
import { RequestRecoveryError, RequestRejectedError, type RequestDiagnostic } from './requestRecovery';

export function connectionError(error: unknown): string {
	if (error instanceof Error) {
		if (error.message === 'auxiliary-context-capacity') { return vscode.l10n.t('The full material exceeds this model’s input budget. Reduce the material or adjust the model capacity.'); }
		if (error.message === 'auxiliary-incomplete') { return vscode.l10n.t('The model did not return a complete answer. Please retry.'); }
		if (error.message === 'auxiliary-timeout') { return vscode.l10n.t('The provider connection timed out. Please retry.'); }
		if (error.message === 'auxiliary-rate-limit') { return vscode.l10n.t('Too many requests. Please try again later.'); }
		if (error.message === 'auxiliary-authentication') { return vscode.l10n.t('The provider rejected the API key or access to this model.'); }
		if (error.message === 'auxiliary-quota') { return vscode.l10n.t('The provider account has insufficient balance.'); }
		if (error.message === 'beacon-invalid-model-budget') { return vscode.l10n.t('The saved model capacity cannot accommodate the reply budget. Adjust the model capacity or reply limit in Beacon settings.'); }
		if (error.message === 'beacon-step-budget') { return vscode.l10n.t('This response reached its tool-step limit. The original conversation and completed tool results are preserved. Continue with a new request.'); }
		if (error.message === 'beacon-compaction-stale') { return vscode.l10n.t('The conversation or access scope changed during context preparation. The original conversation and completed tool results are preserved. Please retry.'); }
		if (/^beacon-compaction-(?:invalid|incomplete)$/.test(error.message)) { return vscode.l10n.t('The model did not return a complete, valid context summary. The original conversation and completed tool results are preserved. Please retry.'); }
		if (/^beacon-(?:context-capacity|compaction-(?:capacity|no-gain))$/.test(error.message) || error instanceof RequestRejectedError && error.code === 'CONTEXT_TOO_LARGE') { return vscode.l10n.t('The current input could not fit this model after the permitted context preparation. The original conversation and completed tool results are preserved. Reduce the current material or adjust the model capacity.'); }
	}
	if (error instanceof RequestRejectedError) {
		if (error.code === 'QUOTA_EXHAUSTED') { return vscode.l10n.t('The provider account has insufficient balance.'); }
		if (error.code === 'AUTHENTICATION') { return vscode.l10n.t('The provider rejected the API key or access to this model.'); }
		return vscode.l10n.t('Unable to complete the request. Check the service address, model, credentials and connection.');
	}
	if (error instanceof RequestRecoveryError) {
		const text = error.failure.kind === 'rate-limit' ? vscode.l10n.t('Too many requests. Please try again later.') : error.failure.kind === 'timeout' ? vscode.l10n.t('The provider connection timed out. Please retry.') : vscode.l10n.t('The provider is temporarily unreachable. Please retry.');
		return error.failure.retries ? `${text} ${vscode.l10n.t('Automatic reconnection was attempted {0} times.', error.failure.retries)}` : text;
	}
	const parameterCode = error instanceof Error ? error.message : '';
	if (['invalid-thinking', 'invalid-effort', 'output-limit', 'unsupported-sampling'].includes(parameterCode)) { return vscode.l10n.t('The saved generation parameters conflict with the current model capabilities. Adjust them in Beacon settings.'); }
	if (error instanceof ModelCapabilityError) {
		if (error.code === 'non-chat') { return vscode.l10n.t('This model is not a chat model. Select a chat model in Beacon settings.'); }
		if (error.code === 'vision') { return vscode.l10n.t('This conversation contains images. Select a vision-capable model or correct its capabilities in Beacon settings.'); }
		if (error.code === 'output-limit') { return vscode.l10n.t('The maximum output tokens exceed this model\'s limit. Adjust the model parameters.'); }
		return vscode.l10n.t('This model does not support the selected thinking mode. Restore the model default or correct its capabilities.');
	}
	let cause = error;
	for (let depth = 0; depth < 5 && cause && typeof cause === 'object'; depth++) {
		const details = cause as { code?: string; name?: string; cause?: unknown };
		if (details.name === 'TimeoutError' || details.code === 'ETIMEDOUT' || details.code === 'UND_ERR_CONNECT_TIMEOUT') { return vscode.l10n.t('The provider connection timed out. Please retry.'); }
		if (['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_SOCKET'].includes(details.code ?? '')) { return vscode.l10n.t('Could not establish a connection to the provider. Check your network or proxy, then retry.'); }
		cause = details.cause;
	}
	const status = (error as { statusCode?: number })?.statusCode;
	if (status === 401 || status === 403) { return vscode.l10n.t('The provider rejected the API key or access to this model.'); }
	if (status === 402) { return vscode.l10n.t('The provider account has insufficient balance.'); }
	if (status === 429) { return vscode.l10n.t('Too many requests. Please try again later.'); }
	return vscode.l10n.t('Unable to complete the request. Check the service address, model, credentials and connection.');
}

/** One connection per provider. Keys never enter a Webview snapshot. */
export class Connections implements vscode.Disposable {
	private readonly tests = new ProviderTests(async (connection, signal) => (await import('./modelProvider')).testModelConnection(connection, signal), () => this.changed(), connectionError);
	get testing(): boolean { return this.tests.running; }
	closeSettings(): void { this.tests.cancel(); this.cancelDiscovery(); }
	private data = emptyConfiguration();
	private discovery: ModelDiscovery | undefined;
	private discoveryJob: AbortController | undefined;
	private keys: Partial<Record<ProviderId, string>> = {};
	private revision = 0;
	private refreshing: PromiseWithResolvers<void> | undefined;
	private pending = false;
	private refreshNeeded = false;
	private error = '';
	private configurationReadable = false;
	private cached: { stamp: string; snapshot: ConnectionState } | undefined;
	private disposed = false;
	private readonly controller = new AbortController();
	private readonly subscriptions: vscode.Disposable[];
	constructor(private readonly context: vscode.ExtensionContext, private readonly changed: () => void, private readonly diagnostic?: (event: RequestDiagnostic & { provider: ProviderId }) => void) {
		this.subscriptions = [vscode.workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('beacon.modelConfiguration')) { this.configurationChanged(); }
		}), context.secrets.onDidChange(event => {
			if (Object.keys(providers).some(id => event.key === secretName(id as ProviderId))) { this.configurationChanged(); }
		})];
	}
	private configurationChanged(): void {
		this.tests.clear();
		this.cancelDiscovery();
		if (this.pending) { this.refreshNeeded = true; } else { void this.refresh(); }
	}
	get settings(): SettingsSnapshot {
		const providerIds = Object.keys(providers) as ProviderId[];
		return structuredClone({
			...this.data,
			translationService: this.data.translationService ?? (this.data.translationSelection ? 'model' : 'microsoft'),
			translationError: this.translationError,
			providers: Object.fromEntries(providerIds.map(id => [id, { ...this.data.providers[id], enabled: this.enabled(id) }])) as ModelConfiguration['providers'],
			providerTest: this.tests.snapshot, discovery: this.discovery,
			parameterIssues: Object.fromEntries(providerIds.map(id => [id, Object.fromEntries(this.data.providers[id].models.map(model => [model.id, modelParameterIssues(id, this.data.providers[id].baseURL, model)]))])),
			revision: this.revision, pending: this.pending || !!this.refreshing, error: this.error,
			keyConfigured: Object.fromEntries(providerIds.map(id => [id, !!this.keys[id]])),
			keyPreview: Object.fromEntries(providerIds.map(id => { const key = this.keys[id]; return [id, key && key.length > 12 ? key.slice(0, 2) + '••••••' + key.slice(-4) : '••••••••']; }))
		});
	}
	get snapshot(): ConnectionState {
		const stamp = `${this.revision}:${this.pending}:${!!this.refreshing}:${this.error}`;
		if (this.cached?.stamp === stamp) { return structuredClone(this.cached.snapshot); }
		const selection = this.data.selection;
		const provider = selection?.provider ?? 'deepseek';
		const profile = this.data.providers[provider];
		const model = profile.models.find(item => item.id === selection?.model);
		const choices = (Object.keys(providers) as ProviderId[]).flatMap(id => this.enabled(id) ? this.data.providers[id].models.filter(item => item.enabled !== false && ['chat', 'unknown'].includes(resolveCapabilities(id, this.data.providers[id].baseURL, item.id, item.discovered, item.settings).purpose)).map(item => ({ provider: id, id: item.id, name: item.name })) : []);
		const snapshot = { provider, baseURL: profile.baseURL, model: model?.id ?? '', displayName: model?.name, parameters: model?.parameters ?? {}, modelSettings: model?.settings, capabilities: resolveCapabilities(provider, profile.baseURL, model?.id ?? '', model?.discovered, model?.settings), choices, revision: this.revision, keyConfigured: !!this.keys[provider], loading: this.pending || !!this.refreshing, error: this.error };
		this.cached = { stamp, snapshot: structuredClone(snapshot) };
		return snapshot;
	}
	get configured(): boolean {
		const selection = this.data.selection;
		if (!selection || this.pending || this.refreshing || this.error) { return false; }
		const state = this.snapshot;
		return this.enabled(selection.provider) && this.data.providers[selection.provider].models.some(item => item.id === selection.model && item.enabled !== false) && ['chat', 'unknown'].includes(state.capabilities!.purpose) && this.connectionReady(selection.provider);
	}
	private connectionReady(provider: ProviderId): boolean {
		if (requiresApiKey(provider) && !this.keys[provider]) { return false; }
		try { normalizeBaseURL(this.data.providers[provider].baseURL, provider); return true; } catch { return false; }
	}
	enabled(provider: ProviderId): boolean { return this.data.providers[provider].enabled ?? (this.data.selection?.provider === provider); }
	async accessKey(action: 'copy' | 'reveal', revision: number, provider: ProviderId): Promise<string | undefined> {
		if (this.disposed || this.pending || this.refreshing || this.testing) { throw new Error('settings-pending'); }
		if (!isProvider(provider) || revision !== this.revision || this.error) { throw new Error('settings-stale'); }
		const key = await this.context.secrets.get(secretName(provider));
		if (this.disposed || revision !== this.revision || key !== this.keys[provider]) { throw new Error('settings-stale'); }
		if (action === 'copy') { await vscode.env.clipboard.writeText(key ?? ''); return; }
		return key ?? '';
	}
	cancelDiscovery(id?: string): void {
		if (id && this.discovery?.id !== id) { return; }
		this.discoveryJob?.abort(); this.discoveryJob = undefined; this.discovery = undefined;
	}
	ensureLoaded(): Promise<void> {
		if (this.refreshing) { return this.refreshing.promise; }
		if (this.disposed || this.pending || (this.revision && !this.error)) { return Promise.resolve(); }
		return this.refresh();
	}
	refresh(): Promise<void> {
		this.cancelDiscovery();
		const generation = ++this.revision;
		// Existing callers follow the newest configuration read even if an older one stalls.
		const ready = Promise.withResolvers<void>();
		this.refreshing?.resolve(ready.promise);
		this.refreshing = ready;
		this.changed();
		void this.readConfiguration(generation).finally(() => {
			if (this.refreshing === ready) { this.refreshing = undefined; this.changed(); }
		}).then(ready.resolve, ready.reject);
		return ready.promise;
	}
	private async readConfiguration(generation: number): Promise<void> {
		let data: ModelConfiguration | undefined;
		try {
			data = parseConfiguration(vscode.workspace.getConfiguration('beacon').get('modelConfiguration'));
			const keys = Object.fromEntries(await Promise.all((Object.keys(providers) as ProviderId[]).map(async id => [id, await this.context.secrets.get(secretName(id))])));
			if (generation !== this.revision || this.disposed) { return; }
			this.data = data; this.configurationReadable = true; this.keys = keys; this.error = '';
		} catch {
			if (generation !== this.revision || this.disposed) { return; }
			this.configurationReadable = !!data;
			if (data) { this.data = data; }
			this.keys = {};
			this.error = vscode.l10n.t('Could not read Beacon model settings. Check the settings document and secret storage.');
		}
	}
	private async persist(data: ModelConfiguration): Promise<void> {
		this.tests.clear();
		const current = parseConfiguration(vscode.workspace.getConfiguration('beacon').get('modelConfiguration'));
		if (JSON.stringify(current) !== JSON.stringify(this.data)) { await this.refresh(); throw new Error('settings-stale'); }
		await vscode.workspace.getConfiguration('beacon').update('modelConfiguration', data, vscode.ConfigurationTarget.Global);
		this.data = data; this.revision++;
	}
	async apply(value: SettingsCommand): Promise<void> {
		if (value.type === 'cancelProviderTest') { this.tests.cancel(value.testId); return; }
		if (value.type === 'cancelDiscovery') { this.cancelDiscovery(value.discoveryId); this.changed(); return; }
		if (this.disposed || this.pending || this.refreshing || this.testing) { throw new Error('settings-pending'); }
		if (!isProvider(value.provider) || !Number.isSafeInteger(value.revision) || value.revision !== this.revision) { throw new Error('settings-stale'); }
		if (this.error) { throw new Error('settings-unreadable'); }
		if (value.type === 'testProvider') {
			const profile = this.data.providers[value.provider];
			if (!profile.models.length || !this.connectionReady(value.provider)) { throw new Error('model-unavailable'); }
			await this.tests.start(profile.models.map(model => ({ provider: value.provider, baseURL: profile.baseURL, model: model.id, apiKey: this.keys[value.provider], parameters: {} })), this.revision); return;
		}
		this.pending = true; this.changed();
		try {
			const data = structuredClone(this.data);
			const profile = data.providers[value.provider];
			if (!['setContestFirst', 'setTranslationThinking', 'setTranslationService'].includes(value.type) && profile.enabled === undefined && this.enabled(value.provider)) { profile.enabled = true; }
			switch (value.type) {
				case 'saveKey': {
					if ((value.clearKey !== undefined && typeof value.clearKey !== 'boolean') || (value.clearKey ? value.key !== undefined : typeof value.key !== 'string' || !value.key.trim() || value.key.length > 4096)) { throw new Error('invalid-connection'); }
					await this.writeKey(value.provider, value.clearKey ? undefined : value.key!.trim());
					this.keys[value.provider] = value.clearKey ? undefined : value.key!.trim();
					this.tests.clear(); this.cancelDiscovery(); this.revision++;
					break;
				}
				case 'saveConnection': {
					if (typeof value.baseURL !== 'string' || (value.clearKey !== undefined && typeof value.clearKey !== 'boolean') || (value.key !== undefined && (typeof value.key !== 'string' || value.key.length > 4096)) || (value.clearKey && value.key?.trim())) { throw new Error('invalid-connection'); }
					const baseURL = normalizeBaseURL(value.baseURL, value.provider);
					if (baseURL !== profile.baseURL) { for (const model of profile.models) { delete model.discovered; delete model.settings.overrides; } }
					profile.baseURL = baseURL;
					const previous = this.keys[value.provider];
					const next = value.clearKey ? undefined : value.key?.trim() || previous;
					const replace = value.clearKey === true || !!value.key?.trim();
					if (replace) { await this.writeKey(value.provider, next); }
					try { await this.persist(data); }
					catch (error) {
						if (replace) {
							try {
								// Do not restore over a later value already visible in shared secret storage.
								if (await this.context.secrets.get(secretName(value.provider)) === next) { await this.writeKey(value.provider, previous); }
								else { this.refreshNeeded = true; }
							} catch { await this.refresh(); }
						}
						throw error;
					}
					this.keys[value.provider] = next;
					break;
				}
				case 'saveModel': {
					const model = parseModel(value.model);
					const original = profile.models.find(item => item.id === value.originalId);
					if (value.originalId !== undefined && !original) { throw new Error('settings-stale'); }
					if (profile.models.some(item => item.id === model.id && item !== original)) { throw new Error('duplicate-model'); }
					// Discovery metadata is owned by the host, not by the model form.
					model.discovered = original?.id === model.id ? original.discovered : undefined;

					validateModel(value.provider, profile.baseURL, model);
					if (original && original.id !== model.id) { throw new Error('invalid-model'); }
					if (original) { profile.models[profile.models.indexOf(original)] = model; } else {
						if (profile.models.length >= 2000) { throw new Error('model-limit'); }
						if (value.provider === 'custom' && profile.enabled === undefined && !profile.models.length) { profile.enabled = true; }
						profile.models.push(model);
					}
					this.clearInvalidSelection(data, value.provider);
					await this.persist(data); break;
				}
				case 'fetchModels': {
					if (value.provider === 'custom' && !this.connectionReady(value.provider)) { throw new Error('model-unavailable'); }
					this.cancelDiscovery();
					const job = new AbortController(); this.discoveryJob = job;
					const revision = this.revision;
					try {
						const models = await (await import('./modelProvider')).listModels({ provider: value.provider, baseURL: profile.baseURL, model: '', parameters: {}, apiKey: this.keys[value.provider] }, AbortSignal.any([this.controller.signal, job.signal, AbortSignal.timeout(20000)]));
						if (job.signal.aborted || this.disposed || revision !== this.revision || this.refreshNeeded) { throw new Error('settings-stale'); }
						this.discovery = { id: randomUUID(), revision, provider: value.provider, models };
					} catch (error) {
						if (job.signal.aborted || this.disposed || revision !== this.revision || this.refreshNeeded) { throw new Error('settings-stale'); }
						throw error;
					} finally { if (this.discoveryJob === job) { this.discoveryJob = undefined; } }
					break;
				}
				case 'confirmModels': {
					const candidate = this.discovery;
					if (!candidate || candidate.provider !== value.provider || candidate.id !== value.discoveryId || candidate.revision !== this.revision || !Array.isArray(value.ids) || value.ids.some(id => typeof id !== 'string')) { throw new Error('settings-stale'); }
					data.providers[value.provider] = replaceDiscoveredModels(profile, candidate.models, value.ids);
					this.clearInvalidSelection(data, value.provider);
					await this.persist(data); this.discovery = undefined; break;
				}
				case 'toggleProvider': {
					if (typeof value.enabled !== 'boolean') { throw new Error('invalid-model'); }
					profile.enabled = value.enabled;
					if (!value.enabled && data.selection?.provider === value.provider) { delete data.selection; }
					await this.persist(data); break;
				}
				case 'selectTranslationModel': {
					const model = profile.models.find(item => item.id === value.id);
					if (!model || !this.connectionReady(value.provider) || !['chat', 'unknown'].includes(resolveCapabilities(value.provider, profile.baseURL, model.id, model.discovered, model.settings).purpose)) { throw new Error('translation-model-unavailable'); }
					this.translationModel(value.provider, profile.baseURL, model);
					data.translationSelection = { provider: value.provider, model: model.id };
					data.translationService = 'model';
					await this.persist(data); break;
				}
				case 'setTranslationService': {
					if (value.service !== 'microsoft' && value.service !== 'model') { throw new Error('invalid-translation-service'); }
					if (value.service === 'model' && !data.translationSelection) { throw new Error('translation-model-unavailable'); }
					data.translationService = value.service;
					await this.persist(data); break;
				}
				case 'setContestFirst': {
					if (typeof value.enabled !== 'boolean') { throw new Error('invalid-settings-command'); }
					data.contestFirst = value.enabled;
					await this.persist(data); break;
				}
				case 'setTranslationThinking': {
					if (value.thinking !== 'disabled' && value.thinking !== 'model-default') { throw new Error('invalid-translation-thinking'); }
					data.translationThinking = value.thinking;
					await this.persist(data); break;
				}
				case 'selectModel': case 'removeModel': {
					const model = profile.models.find(item => item.id === value.id);
					if (!model) { throw new Error('settings-stale'); }
					if (value.type === 'selectModel') {
						if (!this.enabled(value.provider) || model.enabled === false || !['chat', 'unknown'].includes(resolveCapabilities(value.provider, profile.baseURL, model.id, model.discovered, model.settings).purpose) || !this.connectionReady(value.provider)) { throw new Error('model-unavailable'); }
						if (data.selection && data.providers[data.selection.provider].enabled === undefined) { data.providers[data.selection.provider].enabled = true; }
						data.selection = { provider: value.provider, model: model.id };
					} else { profile.models.splice(profile.models.indexOf(model), 1); this.clearInvalidSelection(data, value.provider); }
					await this.persist(data); break;
				}
				default: throw new Error('invalid-settings-command');
			}
		} finally {
			this.pending = false;
			if (this.refreshNeeded && !this.disposed) { this.refreshNeeded = false; await this.refresh(); }
			this.changed();
		}
	}
	private clearInvalidSelection(data: ModelConfiguration, provider: ProviderId): void {
		if (!data.selection || data.selection.provider !== provider) { return; }
		const profile = data.providers[provider];
		const model = profile.models.find(item => item.id === data.selection!.model);
		if (profile.enabled === false || !model || model.enabled === false || !['chat', 'unknown'].includes(resolveCapabilities(provider, profile.baseURL, model.id, model.discovered, model.settings).purpose)) { delete data.selection; }
	}
	private async writeKey(provider: ProviderId, key: string | undefined): Promise<void> {
		if (key) { await this.context.secrets.store(secretName(provider), key); } else { await this.context.secrets.delete(secretName(provider)); }
	}
	private translationModel(provider: ProviderId, baseURL: string, model: ConfiguredModel): ConfiguredModel {
		const settings = translationModelSettings(provider, model.settings, this.data.translationThinking);
		const effective = { ...model, settings };
		const capabilities = resolveCapabilities(provider, baseURL, model.id, model.discovered, settings);
		// A non-reasoning model already has thinking disabled. Its transport still
		// receives the explicit request, but it needs no optional thinking capability.
		validateModel(provider, baseURL, provider !== 'custom' && settings.thinking === 'disabled' && !capabilities.reasoning ? { ...effective, settings: { ...settings, thinking: undefined } } : effective);
		return effective;
	}
	translationConnection(scope: 'statement' | 'selection' = 'statement'): TranslationConnection {
		const selected = this.data.translationSelection;
		if (this.disposed || this.pending || this.refreshing || !this.configurationReadable || (scope === 'statement' && this.error)) { throw new Error('translation-model-unavailable'); }
		if ((this.data.translationService ?? (selected ? 'model' : 'microsoft')) === 'microsoft') {
			return { provider: 'microsoft', baseURL: 'https://edge.microsoft.com/translate/translatetext', model: 'microsoft-translator', parameters: {} };
		}
		if (this.error || !selected) { throw new Error('translation-model-unavailable'); }
		const profile = this.data.providers[selected.provider], model = profile.models.find(model => model.id === selected.model);
		if (!model || !this.connectionReady(selected.provider)) { throw new Error('translation-model-unavailable'); }
		const effective = this.translationModel(selected.provider, profile.baseURL, model);
		const capabilities = resolveCapabilities(selected.provider, profile.baseURL, model.id, model.discovered, effective.settings);
		if (!['chat', 'unknown'].includes(capabilities.purpose)) { throw new Error('translation-model-unavailable'); }
		return structuredClone({ provider: selected.provider, baseURL: profile.baseURL, model: model.id, parameters: model.parameters, modelSettings: effective.settings, capabilities, translationThinking: this.data.translationThinking ?? 'disabled', apiKey: this.keys[selected.provider] });
	}
	private get translationError(): string | undefined {
		if ((this.data.translationService ?? (this.data.translationSelection ? 'model' : 'microsoft')) === 'microsoft') { return undefined; }
		try { this.translationConnection(); return undefined; }
		catch { return vscode.l10n.t('The selected translation model is unavailable. Check its connection, credentials and parameters in Model configuration.'); }
	}
	private chatConnection(): Connection {
		if (this.testing) { throw new Error('settings-pending'); }
		if (!this.configured) { throw new Error('model-unavailable'); }
		const state = this.snapshot;
		const model = this.data.providers[state.provider].models.find(item => item.id === state.model)!;
		validateModel(state.provider, state.baseURL, model);
		return structuredClone({ provider: state.provider, baseURL: state.baseURL, model: state.model, parameters: state.parameters, capabilities: state.capabilities, modelSettings: state.modelSettings, apiKey: this.keys[state.provider] });
	}
	auxiliaryRequest(diagnostic = false): AuxiliaryRequest {
		if (this.disposed) { throw new Error('model-unavailable'); }
		const connection = this.chatConnection(), request = fetch;
		const locale = diagnostic ? vscode.env.language : undefined;
		const generate: AuxiliaryRequest = async function* (messages, signal) {
			const { generateAuxiliary } = await import('./auxiliaryModel');
			yield* generateAuxiliary(connection, messages, signal, request, locale);
		};
		return (messages, signal) => generate(messages.map(({ role, text }) => ({ role, text })), signal);
	}
	request(files: FileTool, permission: FilePermission, roots: FileRoot[], webEnabled: boolean, context?: import('./contextTools').ContextAccess) {
		const connection = this.chatConnection();
		// Freeze all inputs now, even though the chat generator is only used on iteration.
		const request = fetch, scope = structuredClone(roots), diagnostic = this.diagnostic;
		const generate: Generate = async function* (...args) {
			const { createGenerator } = await import('./provider');
			const generateResponse = createGenerator(async () => connection, request, permission, scope, webEnabled, request, { diagnostic: event => diagnostic?.({ ...event, provider: connection.provider }) }, context);
			yield* generateResponse(...args);
		};
		return { capabilities: connection.capabilities!, source: { provider: connection.provider, baseURL: connection.baseURL, model: connection.model }, generate, files };
	}
	dispose(): void { this.disposed = true; this.tests.dispose(); this.controller.abort(); this.cancelDiscovery(); for (const disposable of this.subscriptions) { disposable.dispose(); } }
}

export function settingsError(error: unknown): string {
	const code = error instanceof Error ? error.message : '';
	if (code === 'settings-stale') { return vscode.l10n.t('Settings changed elsewhere. Your draft is preserved. Cancel and reopen it to use the latest values.'); }
	if (code === 'settings-pending') { return vscode.l10n.t('Another settings operation is running. Wait for it to finish and retry.'); }
	if (code === 'duplicate-model') { return vscode.l10n.t('This provider already has a model with that ID. Edit the existing model instead.'); }
	if (code === 'empty-models') { return vscode.l10n.t('No models were returned. You can add a model manually.'); }
	if (code === 'model-unavailable') { return vscode.l10n.t('This model is unavailable. Enable a chat model and save its provider connection first.'); }
	if (['invalid-model', 'invalid-model-parameter', 'invalid-model-capability', 'invalid-model-settings', 'invalid-thinking', 'invalid-translation-thinking', 'invalid-translation-service', 'invalid-effort', 'output-limit', 'unsupported-sampling', 'invalid-connection', 'invalid-url'].includes(code) || error instanceof TypeError) { return vscode.l10n.t('Check the address, model ID, capabilities and parameter ranges. Use model defaults for unsupported parameters.'); }
	return connectionError(error);
}
