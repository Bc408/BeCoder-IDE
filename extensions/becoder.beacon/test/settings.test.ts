/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { suite, test, type TestContext } from 'node:test';
import * as assert from 'node:assert/strict';
import type * as vscode from 'vscode';
import { Connections, connectionError } from '../src/connections';
import { DictionarySettings, type DictionaryState } from '../src/dictionarySettings';
import type { OnlineResult } from '../src/onlineDictionary';
import { activate, deactivate } from '../src/extension';
import { RequestRecovery } from '../src/requestRecovery';
import { isProvider, normalizeBaseURL, providers, requiresApiKey, secretName, type ProviderId } from '../src/connection';
import { emptyConfiguration, replaceDiscoveredModels, parameterPolicy, modelParameterIssues, parseConfiguration, parseModel, validateModel, type SettingsCommand, type SettingsSnapshot } from '../src/modelConfiguration';
import { translationModelSettings } from '../src/models';
import * as mock from './vscodeMock';

async function fixture(run: (connections: Connections, context: ReturnType<typeof mock.reset>) => Promise<void>) {
	const context = mock.reset('.');
	const connections = new Connections(context as unknown as vscode.ExtensionContext, () => {});
	try { await connections.refresh(); await run(connections, context); } finally { connections.dispose(); }
}
function apply(connections: Connections, command: Omit<SettingsCommand, 'revision' | 'requestId' | 'provider'> & { provider?: ProviderId }) {
	return connections.apply({ provider: 'deepseek', revision: connections.settings.revision, requestId: 1, ...command });
}

suite('Beacon settings initialization', () => {
	const execute = mock.commands.executeCommand;
	const open = () => execute('becoder.beacon.settings');
	const settle = () => new Promise<void>(resolve => setImmediate(resolve));
	const snapshot = () => mock.panels.at(-1)!.messages.findLast(message => message.type === 'settingsSnapshot');
	const settings = () => snapshot()!.settings as SettingsSnapshot;
	async function start(t: TestContext) {
		const context = mock.reset('.');
		t.after(async () => {
			try { await deactivate(); } finally { for (const disposable of context.subscriptions) { disposable.dispose(); } }
		});
		await activate(context as unknown as vscode.ExtensionContext);
		return context;
	}
	test('settings show guest access without a request until an explicit dictionary test', async t => {
		await start(t);
		const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
		await open();
		const panel = mock.panels[0];
		panel.receive({ type: 'ready' });
		panel.receive({ type: 'dictionaryCommand', action: 'enable', requestId: 1 });
		await settle();
		assert.equal(fetch.mock.callCount(), 0);
		assert.deepEqual(panel.messages.findLast(message => message.type === 'dictionaryState')?.state, { credential: 'guest', writing: false, testing: false });
		assert.equal(panel.messages.find(message => message.type === 'dictionaryResult')?.result, 'invalid');
		panel.receive({ type: 'dictionaryCommand', action: 'test', requestId: 2 });
		await settle();
		assert.equal(fetch.mock.callCount(), 1);
		assert.equal(panel.messages.findLast(message => message.type === 'dictionaryResult')?.result, 'unavailable');
	});
	test('explicitly opening an existing or new panel retries failed reads without retrying successful reads', async t => {
		const context = await start(t);
		const read = context.secrets.get;
		let attempts = 0;
		context.secrets.get = async key => {
			if (key === secretName('deepseek') && ++attempts < 3) { throw new Error('temporary failure'); }
			return read(key);
		};
		await open();
		const panel = mock.panels[0];
		panel.receive({ type: 'ready' });
		assert.ok(settings().error);
		assert.equal(attempts, 1);
		await open();
		assert.equal(attempts, 2);
		assert.ok(settings().error);
		panel.dispose();
		await open();
		assert.equal(settings().error, '');
		assert.equal(settings().keyConfigured.deepseek, true);
		await open();
		assert.equal(attempts, 3);
	});
	test('translation retries a failed read and cancellation leaves the shared settings refresh running', async t => {
		const context = await start(t);
		const read = context.secrets.get, held = Promise.withResolvers<void>();
		const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
		let attempts = 0;
		context.secrets.get = async key => {
			if (key === secretName('deepseek')) {
				if (++attempts === 1) { throw new Error('temporary failure'); }
				await held.promise;
			}
			return read(key);
		};
		await open();
		assert.ok(settings().error);
		const id = '00000000-0000-4000-8000-000000000001';
		const translation = execute('_becoder.beacon.translateProblem', { source: {}, targetLanguage: 'zh-CN' }, id);
		try {
			const attemptsBeforeOpen = attempts;
			const opening = open();
			await execute('_becoder.beacon.cancelProblemTranslation', id);
			await assert.rejects(translation, { name: 'AbortError' });
			assert.equal(attemptsBeforeOpen, 2);
			assert.equal(settings().pending, true);
			held.resolve(); await opening;
			assert.equal(settings().error, '');
			assert.equal(attempts, 2);
			assert.equal(fetch.mock.callCount(), 0);
		} finally { held.resolve(); }
	});
	test('a newer configuration change supersedes a slow retry and releases existing callers without stale rollback', async t => {
		const context = await start(t);
		const read = context.secrets.get, held = Promise.withResolvers<void>();
		let attempts = 0;
		context.secrets.get = async key => {
			if (key === secretName('deepseek')) {
				if (++attempts === 1) { throw new Error('temporary failure'); }
				if (attempts === 2) { await held.promise; }
			}
			return read(key);
		};
		await open();
		assert.ok(settings().error);
		const retry = open();
		try {
			assert.equal(attempts, 2);
			const updated = parseConfiguration(mock.values.get('modelConfiguration'));
			updated.translationService = 'model';
			await mock.workspace.getConfiguration().update('modelConfiguration', updated);
			assert.equal(await Promise.race([retry.then(() => true), settle().then(() => false)]), true, 'retry follows the latest configuration read');
			await open();
			assert.equal(settings().pending, false);
			assert.equal(settings().translationService, 'model');
			assert.equal(attempts, 3);
		} finally { held.resolve(); await retry; }
		assert.equal(settings().translationService, 'model');
	});
	test('settings can load and save before workspace state arrives while provider tests stay disabled', async t => {
		await start(t);
		const held = Promise.withResolvers<void>();
		const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
		mock.commandHandlers.set('_becoder.beacon.context', async () => { await held.promise; return mock.beaconContext; });
		const opening = open();
		const panel = mock.panels[0];
		panel.receive({ type: 'ready' });
		try {
			assert.equal(await Promise.race([opening.then(() => true), settle().then(() => false)]), true, 'opening does not wait for workspace state');
			assert.ok(snapshot(), 'settings must be published before the context reply');
			assert.equal(snapshot()!.busy, true);
			panel.receive({ type: 'testProvider', provider: 'deepseek', revision: settings().revision, requestId: 1 });
			assert.equal((await panel.untilMessage('settingsResult')).ok, false);
			assert.equal(fetch.mock.callCount(), 0);
			panel.receive({ type: 'toggleProvider', provider: 'deepseek', revision: settings().revision, requestId: 2, enabled: false });
			assert.equal((await panel.untilMessage('settingsResult', message => message.requestId === 2)).ok, true);
			assert.equal(settings().providers.deepseek.enabled, false);
			held.resolve(); await opening; await settle();
			assert.equal(snapshot()!.busy, false);
		} finally { held.resolve(); await opening; }
	});
	test('reopening settings after a run does not inherit a stale busy state from a failed chat refresh', async t => {
		await start(t);
		mock.beaconContext.runtimeBusy = true;
		const view = mock.makeView();
		mock.viewProviders.get('becoder.beacon.chat')!.resolveWebviewView(view); view.receive({ type: 'ready' });
		await view.untilMessage('snapshot');
		await open(); await settle();
		assert.equal(snapshot()!.busy, true);
		const id = '_becoder.beacon.context', original = mock.commandHandlers.get(id)!;
		mock.beaconContext.runtimeBusy = false;
		let reads = 0;
		mock.commandHandlers.set(id, (action, input) => {
			if (action === 'context' && ++reads === 2) { throw new Error('chat context unavailable'); }
			return original(action, input);
		});
		await execute('_becoder.beacon.contextChanged');
		mock.panels.at(-1)!.dispose();
		await open(); await settle();
		assert.equal((snapshot()!.context as { runtimeBusy: boolean }).runtimeBusy, false);
		assert.equal(snapshot()!.busy, false);
	});
	test('failed and superseded workspace reads cannot enable provider tests', async t => {
		await start(t);
		const held = Promise.withResolvers<void>();
		const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
		const id = '_becoder.beacon.context';
		const original = mock.commandHandlers.get(id)!;
		mock.commandHandlers.set(id, async () => { await held.promise; return mock.beaconContext; });
		const opening = open();
		mock.commandHandlers.set(id, async () => { throw new Error('unavailable'); });
		await execute('_becoder.beacon.contextChanged');
		held.resolve(); await opening; await settle();
		assert.equal(snapshot()!.busy, true);
		const panel = mock.panels[0];
		panel.receive({ type: 'testProvider', provider: 'deepseek', revision: settings().revision, requestId: 1 });
		assert.equal((await panel.untilMessage('settingsResult')).ok, false);
		assert.equal(fetch.mock.callCount(), 0);
		mock.commandHandlers.set(id, original);
		mock.beaconContext.runtimeBusy = true;
		await execute('_becoder.beacon.contextChanged');
		panel.receive({ type: 'testProvider', provider: 'deepseek', revision: settings().revision, requestId: 2 });
		assert.equal((await panel.untilMessage('settingsResult', message => message.requestId === 2)).ok, false);
		assert.equal(fetch.mock.callCount(), 0);
		mock.beaconContext.runtimeBusy = false;
		await execute('_becoder.beacon.contextChanged');
		assert.equal(snapshot()!.busy, false);
	});
});

suite('Beacon settings', () => {
	test('context summary failures are not all described as input capacity failures', () => {
		for (const code of ['invalid', 'incomplete', 'stale']) {
			const message = connectionError(new Error('beacon-compaction-' + code));
			assert.doesNotMatch(message, /could not fit|model capacity/);
			assert.match(message, /original conversation and completed tool results are preserved/i);
		}
		assert.doesNotMatch(connectionError(new Error('beacon-step-budget')), /could not fit|model capacity/);
		assert.match(connectionError(new Error('beacon-compaction-capacity')), /could not fit/);
	});
	test('Microsoft is the default translation service without credentials or rewriting saved settings', async () => fixture(async connections => {
		const before = structuredClone(mock.values.get('modelConfiguration'));
		assert.equal(connections.settings.translationService, 'microsoft');
		assert.equal(connections.translationConnection().provider, 'microsoft');
		assert.equal(connections.translationConnection().apiKey, undefined);
		assert.deepStrictEqual(mock.values.get('modelConfiguration'), before);
	}));
	test('legacy translation models remain selected until Microsoft is explicitly chosen', async () => fixture(async connections => {
		const data = parseConfiguration(mock.values.get('modelConfiguration'));
		data.translationSelection = { provider: 'deepseek', model: 'deepseek-flash' };
		mock.values.set('modelConfiguration', data); await connections.refresh();
		const chat = structuredClone(connections.settings.selection), frozen = connections.translationConnection();
		assert.equal(connections.settings.translationService, 'model');
		assert.equal(frozen.provider, 'deepseek');
		await apply(connections, { type: 'setTranslationService', service: 'microsoft' });
		assert.equal(connections.translationConnection().provider, 'microsoft');
		assert.deepStrictEqual(connections.settings.translationSelection, data.translationSelection);
		assert.deepStrictEqual(connections.settings.selection, chat);
		assert.equal(frozen.provider, 'deepseek');
		await apply(connections, { type: 'selectTranslationModel', id: 'deepseek-flash' });
		assert.equal(connections.settings.translationService, 'model');
		assert.equal(connections.translationConnection().provider, 'deepseek');
	}));
	test('translation service parser rejects invalid modes and keeps explicit choices', () => {
		for (const translationService of [null, true, 0, '', 'azure', {}, []]) {
			assert.throws(() => parseConfiguration({ ...emptyConfiguration(), translationService }), /invalid-translation-service/);
		}
		for (const translationService of ['microsoft', 'model']) {
			assert.equal(parseConfiguration({ ...emptyConfiguration(), translationService }).translationService, translationService);
		}
	});
	test('translation request settings clone nested overrides and preserve model defaults and custom service policy', () => {
		const saved = { thinking: 'enabled' as const, effort: 'max' as const, overrides: { reasoning: true, reasoningEfforts: ['high' as const], maxOutputTokens: 2000 } };
		const before = structuredClone(saved);
		for (const provider of ['deepseek', 'bailian', 'moonshot', 'ollama', 'custom'] as const) {
			const result = translationModelSettings(provider, saved);
			assert.deepStrictEqual(result, provider === 'custom' ? before : { thinking: 'disabled', overrides: { reasoning: true, reasoningEfforts: ['high'], maxOutputTokens: 2000 } });
			assert.notStrictEqual(result, saved);
			result.overrides!.reasoningEfforts!.push('low');
			assert.deepStrictEqual(saved, before);
			assert.deepStrictEqual(translationModelSettings(provider, saved, 'model-default'), before);
		}
	});
	test('legacy translation settings default to disabled without rewriting the saved document', async () => fixture(async connections => {
		const before = structuredClone(mock.values.get('modelConfiguration'));
		await apply(connections, { type: 'selectTranslationModel', id: 'deepseek-flash' });
		assert.equal(connections.translationConnection().translationThinking, 'disabled');
		assert.deepStrictEqual(connections.translationConnection().modelSettings, { thinking: 'disabled' });
		assert.equal(Object.hasOwn(parseConfiguration(before), 'translationThinking'), false);
		assert.equal(Object.hasOwn(mock.values.get('modelConfiguration') as object, 'translationThinking'), false);
	}));
	test('translation thinking parser rejects malformed modes and retains explicit choices', () => {
		const data = emptyConfiguration();
		for (const translationThinking of [null, true, 0, '', 'enabled', 'default', {}, []]) {
			assert.throws(() => parseConfiguration({ ...data, translationThinking }), /invalid-translation-thinking/);
		}
		for (const translationThinking of ['disabled', 'model-default'] as const) {
			assert.equal(parseConfiguration({ ...data, translationThinking }).translationThinking, translationThinking);
		}
	});
	test('translation effective parameters bypass chat thinking conflicts without changing shared model settings', async () => fixture(async connections => {
		const data = parseConfiguration(mock.values.get('modelConfiguration'));
		data.providers.deepseek.models[0].settings = { thinking: 'enabled', effort: 'high', overrides: { reasoning: true, maxOutputTokens: 2000 } };
		data.providers.deepseek.models[0].parameters = { temperature: 0.4, topP: 0.7, maxOutputTokens: 1500 };
		mock.values.set('modelConfiguration', data); await connections.refresh();
		const chat = connections.snapshot;
		assert.throws(() => connections.request(async input => ({ ok: false, path: input.path }), 'none', [], false), /unsupported-sampling/);
		await apply(connections, { type: 'selectTranslationModel', id: 'deepseek-flash' });
		const connection = connections.translationConnection();
		assert.deepStrictEqual(connection.modelSettings, { thinking: 'disabled', overrides: { reasoning: true, maxOutputTokens: 2000 } });
		assert.deepStrictEqual(connection.parameters, { temperature: 0.4, topP: 0.7, maxOutputTokens: 1500 });
		assert.deepStrictEqual(connections.snapshot.modelSettings, chat.modelSettings);
		assert.deepStrictEqual(connections.settings.providers.deepseek.models[0].settings, data.providers.deepseek.models[0].settings);
	}));
	test('known translation providers disable thinking and clear inherited effort without mutating chat models', async () => fixture(async (connections, context) => {
		const data = parseConfiguration(mock.values.get('modelConfiguration'));
		for (const provider of ['deepseek', 'bailian', 'moonshot', 'ollama'] as const) {
			data.providers[provider].models = [parseModel({ id: 'translator', name: 'Translator', parameters: { temperature: 0.2 }, settings: { thinking: 'enabled', effort: 'max', overrides: { reasoning: false, maxOutputTokens: 2000 } } })];
			await context.secrets.store(secretName(provider), 'fixture-key');
		}
		mock.values.set('modelConfiguration', data); await connections.refresh();
		for (const provider of ['deepseek', 'bailian', 'moonshot', 'ollama'] as const) {
			await apply(connections, { type: 'selectTranslationModel', provider, id: 'translator' });
			const connection = connections.translationConnection();
			assert.deepStrictEqual(connection.modelSettings, { thinking: 'disabled', overrides: { reasoning: false, maxOutputTokens: 2000 } });
			assert.deepStrictEqual(connections.settings.providers[provider].models[0].settings, { thinking: 'enabled', effort: 'max', overrides: { reasoning: false, maxOutputTokens: 2000 } });
		}
	}));
	test('translation thinking mode switches only future snapshots and never selects another model', async () => fixture(async connections => {
		await apply(connections, { type: 'saveModel', originalId: 'deepseek-flash', model: { id: 'deepseek-flash', name: 'Shared model', parameters: {}, settings: { thinking: 'enabled', effort: 'high' } } });
		await apply(connections, { type: 'selectTranslationModel', id: 'deepseek-flash' });
		const frozen = connections.translationConnection(), chat = connections.snapshot;
		await apply(connections, { type: 'setTranslationThinking', thinking: 'model-default' });
		assert.equal(connections.settings.translationThinking, 'model-default');
		assert.deepStrictEqual(connections.settings.translationSelection, { provider: 'deepseek', model: 'deepseek-flash' });
		assert.deepStrictEqual(connections.translationConnection().modelSettings, { thinking: 'enabled', effort: 'high' });
		assert.equal(connections.translationConnection().translationThinking, 'model-default');
		assert.deepStrictEqual(frozen.modelSettings, { thinking: 'disabled' });
		assert.equal(frozen.translationThinking, 'disabled');
		assert.deepStrictEqual(connections.snapshot.modelSettings, chat.modelSettings);
		assert.deepStrictEqual(connections.settings.selection, { provider: 'deepseek', model: 'deepseek-flash' });
		await apply(connections, { type: 'setTranslationThinking', thinking: 'disabled' });
		assert.equal(connections.translationConnection().translationThinking, 'disabled');
		await assert.rejects(apply(connections, { type: 'setTranslationThinking' }), /invalid-translation-thinking/);
	}));
	test('custom translation preserves service defaults without claiming a reasoning shutdown', async () => fixture(async connections => {
		await apply(connections, { type: 'saveConnection', provider: 'custom', baseURL: 'https://host.test/api' });
		await apply(connections, { type: 'saveModel', provider: 'custom', model: { id: 'opaque', name: 'Opaque', parameters: { topP: 0.7 }, settings: { overrides: { reasoning: true } } } });
		await apply(connections, { type: 'selectTranslationModel', provider: 'custom', id: 'opaque' });
		assert.deepStrictEqual(connections.translationConnection().modelSettings, { overrides: { reasoning: true } });
		await apply(connections, { type: 'setTranslationThinking', provider: 'custom', thinking: 'model-default' });
		assert.deepStrictEqual(connections.translationConnection().modelSettings, { overrides: { reasoning: true } });
		assert.deepStrictEqual(connections.settings.translationSelection, { provider: 'custom', model: 'opaque' });
	}));
	test('custom translation still rejects unsupported saved reasoning controls when reasoning is unavailable', async () => fixture(async connections => {
		const data = parseConfiguration(mock.values.get('modelConfiguration'));
		data.providers.custom = { baseURL: 'https://host.test/api', models: [parseModel({ id: 'opaque', name: 'Opaque', parameters: {}, settings: { thinking: 'disabled', overrides: { reasoning: false } } })] };
		mock.values.set('modelConfiguration', data); await connections.refresh();
		await assert.rejects(apply(connections, { type: 'selectTranslationModel', provider: 'custom', id: 'opaque' }), /invalid-thinking/);
	}));
	test('translation selection is independent from chat enabled state and uses frozen shared credentials', async () => fixture(async (connections, context) => {
		const chatSelection = connections.settings.selection;
		await apply(connections, { type: 'saveModel', provider: 'custom', model: { id: 'translate', name: 'Translator', parameters: {}, settings: {} } });
		await apply(connections, { type: 'saveConnection', provider: 'custom', baseURL: 'http://localhost:9000/v1', key: 'shared-secret' });
		await apply(connections, { type: 'toggleProvider', provider: 'custom', enabled: false });
		await apply(connections, { type: 'selectTranslationModel', provider: 'custom', id: 'translate' });
		assert.deepStrictEqual(connections.settings.selection, chatSelection);
		assert.deepStrictEqual(connections.settings.translationSelection, { provider: 'custom', model: 'translate' });
		const frozen = connections.translationConnection();
		assert.equal(frozen.apiKey, 'shared-secret');
		await context.secrets.store(secretName('custom'), 'new-secret'); await connections.refresh();
		assert.equal(frozen.apiKey, 'shared-secret');
		assert.equal(connections.translationConnection().apiKey, 'new-secret');
		await apply(connections, { type: 'removeModel', provider: 'custom', id: 'translate' });
		assert.throws(() => connections.translationConnection(), /translation-model-unavailable/);
		assert.match(connections.settings.translationError ?? '', /selected translation model is unavailable/i);
		await apply(connections, { type: 'setTranslationService', service: 'microsoft' });
		assert.equal(connections.settings.translationError, undefined);
		assert.deepStrictEqual(connections.settings.translationSelection, { provider: 'custom', model: 'translate' });
		assert.equal(connections.translationConnection().provider, 'microsoft');
	}));
	test('custom defaults preserve a valid four-provider document and its selected model', () => {
		const data = emptyConfiguration();
		data.providers.deepseek.models = [parseModel({ id: 'saved', name: 'My model', parameters: { topP: 0.7 }, settings: { thinking: 'disabled' } })];
		data.selection = { provider: 'deepseek', model: 'saved' };
		const legacy = { ...data, providers: Object.fromEntries(Object.entries(data.providers).filter(([id]) => id !== 'custom')) };
		const before = structuredClone(legacy);
		const parsed = parseConfiguration(legacy);
		assert.equal(isProvider('custom'), true);
		assert.deepStrictEqual(providers.custom, { name: 'Custom', baseURL: '', model: '' });
		assert.deepStrictEqual(parsed.providers.custom, { baseURL: '', models: [] });
		assert.deepStrictEqual(parsed.selection, legacy.selection);
		for (const id of ['deepseek', 'bailian', 'moonshot', 'ollama'] as const) { assert.deepStrictEqual(parsed.providers[id], data.providers[id]); }
		assert.deepStrictEqual(legacy, before);
	});
	test('custom omission alone is migrated; explicit malformed profiles remain invalid', () => {
		const data = emptyConfiguration();
		assert.deepStrictEqual(parseConfiguration(data).providers.custom, { baseURL: '', models: [] });
		for (const custom of [undefined, null, [], {}, { baseURL: '', models: null }, { baseURL: '', models: [], enabled: 'yes' }, { baseURL: ' ', models: [] }, { baseURL: 'ftp://host.test', models: [] }]) {
			assert.throws(() => parseConfiguration({ providers: { ...data.providers, custom } }));
		}
		const { deepseek: _deepseek, ...missing } = data.providers;
		void _deepseek;
		assert.throws(() => parseConfiguration({ providers: missing }), /invalid-configuration/);
	});
	test('custom accepts HTTP and HTTPS on all hosts without relaxing original provider URL rules', () => {
		for (const address of ['http://public.example/api', 'http://192.168.1.2:8080/v1', 'http://localhost:9000', 'https://public.example/prefix', 'http://[::1]:9000/v2']) {
			assert.equal(normalizeBaseURL('  ' + address + '///  ', 'custom'), address);
		}
		for (const address of ['', ' ', 'ftp://host.test', 'file:///tmp/test', 'https://user:pass@host.test', 'https://host.test/?secret=1', 'https://host.test/#fragment']) {
			assert.throws(() => normalizeBaseURL(address, 'custom'));
		}
		for (const id of ['deepseek', 'bailian', 'moonshot'] as const) { assert.throws(() => normalizeBaseURL('http://localhost:9000/v1', id)); }
		assert.throws(() => normalizeBaseURL('http://192.168.1.2:9000/v1', 'ollama'));
		assert.equal(normalizeBaseURL('http://localhost:9000/v1', 'ollama'), 'http://localhost:9000/v1');
	});
	test('custom manual first addition enables the provider without selecting a chat model', async () => fixture(async connections => {
		const selection = connections.settings.selection;
		await apply(connections, { type: 'saveModel', provider: 'custom', model: { id: ' manual ', name: ' My model ', parameters: { temperature: 0.4 }, settings: {} } });
		assert.equal(connections.enabled('custom'), true);
		assert.deepStrictEqual(connections.settings.providers.custom.models.map(model => [model.id, model.name, model.parameters]), [['manual', 'My model', { temperature: 0.4 }]]);
		assert.deepStrictEqual(connections.settings.selection, selection);
		await assert.rejects(apply(connections, { type: 'saveModel', provider: 'custom', model: { id: 'manual', name: 'Duplicate', parameters: {}, settings: {} } }), /duplicate-model/);
		await apply(connections, { type: 'toggleProvider', provider: 'custom', enabled: false });
		await apply(connections, { type: 'saveModel', provider: 'custom', model: { id: 'second', name: 'Second', parameters: {}, settings: {} } });
		assert.equal(connections.enabled('custom'), false);
		assert.deepStrictEqual(connections.settings.selection, selection);
	}));
	test('custom blank saved address blocks sync, testing, selection and sending even with a key', async () => fixture(async (connections, context) => {
		const data = emptyConfiguration();
		data.providers.custom = { baseURL: '', enabled: true, models: [parseModel({ id: 'manual', name: 'Manual', parameters: {}, settings: {} })] };
		data.selection = { provider: 'custom', model: 'manual' };
		mock.values.set('modelConfiguration', data);
		await context.secrets.store(secretName('custom'), 'custom-credential'); await connections.refresh();
		assert.equal(connections.settings.error, '');
		assert.equal(connections.configured, false);
		for (const command of [{ type: 'fetchModels' }, { type: 'testProvider' }, { type: 'selectModel', id: 'manual' }] as const) {
			await assert.rejects(apply(connections, { ...command, provider: 'custom' }), /model-unavailable/);
		}
		assert.throws(() => connections.request(async input => ({ ok: false, path: input.path }), 'none', [], false), /model-unavailable/);
		await assert.rejects(apply(connections, { type: 'saveConnection', provider: 'custom', baseURL: '', key: 'replacement' }));
		assert.equal(await context.secrets.get(secretName('custom')), 'custom-credential');
		assert.equal(connections.settings.providers.custom.baseURL, '');
	}));
	test('custom saved endpoint and manual model can be selected without an API key', async () => fixture(async connections => {
		await apply(connections, { type: 'saveConnection', provider: 'custom', baseURL: 'http://192.168.1.2:8080/api/' });
		await apply(connections, { type: 'saveModel', provider: 'custom', model: { id: 'private-model', name: 'Private', parameters: {}, settings: {} } });
		assert.equal(connections.settings.selection?.provider, 'deepseek');
		await apply(connections, { type: 'selectModel', provider: 'custom', id: 'private-model' });
		assert.equal(connections.configured, true);
		assert.equal(connections.snapshot.keyConfigured, false);
		assert.deepStrictEqual(connections.request(async input => ({ ok: false, path: input.path }), 'none', [], false).source, { provider: 'custom', baseURL: 'http://192.168.1.2:8080/api', model: 'private-model' });
	}));
	test('custom reasoning capabilities do not permit thinking or effort overrides', () => {
		const model = parseModel({ id: 'private-model', name: 'Private', parameters: {}, settings: { overrides: { reasoning: true, reasoningEfforts: ['low', 'high', 'max'] } } });
		const capabilities = { purpose: 'chat' as const, vision: true, tools: true, reasoning: true, source: 'manual' as const, reasoningEfforts: ['low', 'high', 'max'] as ('low' | 'high' | 'max')[] };
		assert.equal(parameterPolicy('custom', model.id, capabilities, model.settings).thinking, false);
		assert.deepStrictEqual(parameterPolicy('custom', model.id, capabilities, model.settings).efforts, []);
		for (const thinking of ['enabled', 'disabled'] as const) { assert.throws(() => validateModel('custom', 'https://host.test/api', { ...model, settings: { ...model.settings, thinking } }), /invalid-thinking/); }
		assert.throws(() => validateModel('custom', 'https://host.test/api', { ...model, settings: { ...model.settings, effort: 'high' } }), /invalid-effort/);
		validateModel('custom', 'https://host.test/api', model);
	});
	test('custom and Ollama alone permit a connection without an API key', () => {
		assert.equal(requiresApiKey('custom'), false);
		assert.equal(requiresApiKey('ollama'), false);
		for (const provider of ['deepseek', 'bailian', 'moonshot'] as const) { assert.equal(requiresApiKey(provider), true); }
	});
	test('custom first addition preserves explicit disable and existing models do not imply first addition', async () => fixture(async connections => {
		const data = parseConfiguration(mock.values.get('modelConfiguration'));
		data.providers.custom.enabled = false;
		mock.values.set('modelConfiguration', data); await connections.refresh();
		await apply(connections, { type: 'saveModel', provider: 'custom', model: { id: 'first', name: 'First', parameters: {}, settings: {} } });
		assert.equal(connections.enabled('custom'), false);
		const legacy = parseConfiguration(mock.values.get('modelConfiguration'));
		delete legacy.providers.custom.enabled;
		mock.values.set('modelConfiguration', legacy); await connections.refresh();
		await apply(connections, { type: 'saveModel', provider: 'custom', originalId: 'first', model: { id: 'first', name: 'Edited', parameters: { topP: 0.5 }, settings: {} } });
		assert.equal(connections.enabled('custom'), false);
		await apply(connections, { type: 'saveModel', provider: 'custom', model: { id: 'second', name: 'Second', parameters: {}, settings: {} } });
		assert.equal(connections.enabled('custom'), false);
		assert.deepStrictEqual(connections.settings.providers.custom.models.map(model => [model.id, model.name]), [['first', 'Edited'], ['second', 'Second']]);
		assert.equal(connections.settings.selection?.provider, 'deepseek');
	}));
	test('custom model IDs retain validation, immutability and duplicate ownership', async () => fixture(async connections => {
		const model = { id: 'first', name: 'First', parameters: {}, settings: {} };
		for (const id of ['', ' ', 'x'.repeat(257)]) { await assert.rejects(apply(connections, { type: 'saveModel', provider: 'custom', model: { ...model, id } }), /invalid-model/); }
		await apply(connections, { type: 'saveModel', provider: 'custom', model });
		await apply(connections, { type: 'saveModel', model });
		await assert.rejects(apply(connections, { type: 'saveModel', provider: 'custom', model: { ...model, id: ' first ' } }), /duplicate-model/);
		await assert.rejects(apply(connections, { type: 'saveModel', provider: 'custom', originalId: 'first', model: { ...model, id: 'renamed' } }), /invalid-model/);
		assert.deepStrictEqual(connections.settings.providers.custom.models.map(model => model.id), ['first']);
		assert.ok(connections.settings.providers.deepseek.models.some(model => model.id === 'first'));
	}));
	test('custom host rejects thinking edits and blocks conflicts loaded from settings', async () => fixture(async connections => {
		await apply(connections, { type: 'saveConnection', provider: 'custom', baseURL: 'https://host.test/api' });
		const model = { id: 'manual', name: 'Manual', parameters: {}, settings: {} };
		await apply(connections, { type: 'saveModel', provider: 'custom', model });
		await apply(connections, { type: 'selectModel', provider: 'custom', id: model.id });
		for (const settings of [{ thinking: 'enabled' }, { thinking: 'disabled' }, { effort: 'high' }]) {
			await assert.rejects(apply(connections, { type: 'saveModel', provider: 'custom', originalId: model.id, model: { ...model, settings } }), /invalid-(thinking|effort)/);
			assert.deepStrictEqual(connections.settings.providers.custom.models[0].settings, {});
		}
		const data = parseConfiguration(mock.values.get('modelConfiguration'));
		data.providers.custom.models[0].settings = { thinking: 'disabled', effort: 'high', overrides: { reasoning: true } };
		mock.values.set('modelConfiguration', data); await connections.refresh();
		assert.deepStrictEqual(connections.settings.parameterIssues?.custom?.manual, [{ field: 'thinking', code: 'unsupported' }, { field: 'effort', code: 'unsupported' }]);
		assert.throws(() => connections.request(async input => ({ ok: false, path: input.path }), 'none', [], false), /invalid-thinking/);
	}));
	test('custom failed connection saves preserve its key, models and the selected provider', async () => fixture(async (connections, context) => {
		await apply(connections, { type: 'saveConnection', provider: 'custom', baseURL: 'https://host.test/api', key: 'custom-original-secret' });
		await apply(connections, { type: 'saveModel', provider: 'custom', model: { id: 'manual', name: 'Manual', parameters: { topP: 0.6 }, settings: {} } });
		const before = connections.settings;
		mock.controls.updateError = new Error('disk-full');
		await assert.rejects(apply(connections, { type: 'saveConnection', provider: 'custom', baseURL: 'http://other.test/prefix', key: 'custom-replacement-secret' }), /disk-full/);
		delete mock.controls.updateError;
		assert.equal(await context.secrets.get(secretName('custom')), 'custom-original-secret');
		assert.deepStrictEqual(connections.settings.providers, before.providers);
		assert.deepStrictEqual(connections.settings.selection, before.selection);
		mock.controls.secretError = new Error('secret-storage');
		await assert.rejects(apply(connections, { type: 'saveConnection', provider: 'custom', baseURL: 'https://host.test/api', clearKey: true }), /secret-storage/);
		delete mock.controls.secretError;
		assert.equal(connections.settings.keyConfigured.custom, true);
		await apply(connections, { type: 'saveKey', provider: 'custom', clearKey: true });
		assert.equal(connections.settings.keyConfigured.custom, false);
		assert.deepStrictEqual(connections.settings.providers, before.providers);
		assert.ok(!JSON.stringify(connections.settings).includes('custom-original-secret'));
		assert.ok(!JSON.stringify(connections.snapshot).includes('custom-replacement-secret'));
	}));
	test('custom sync and connection tests use only the saved endpoint and optional explicit credentials', async () => fixture(async connections => {
		await apply(connections, { type: 'saveConnection', provider: 'custom', baseURL: 'http://public.example/prefix/' });
		const original = globalThis.fetch;
		const calls: { url: string; key: string | null }[] = [];
		try {
			globalThis.fetch = async (url, options) => {
				calls.push({ url: String(url), key: new Headers(options?.headers).get('authorization') });
				return options?.method === 'POST' ? Response.json({ error: { code: 'invalid_api_key', message: 'Explicit fixture rejection' } }, { status: 401 }) : Response.json({ data: [{ id: 'manual' }] });
			};
			for (const key of [undefined, 'custom-explicit-credential']) {
				if (key) { await apply(connections, { type: 'saveKey', provider: 'custom', key }); }
				await apply(connections, { type: 'fetchModels', provider: 'custom' });
				assert.equal(connections.settings.discovery?.provider, 'custom');
				await apply(connections, { type: 'confirmModels', provider: 'custom', discoveryId: connections.settings.discovery!.id, ids: ['manual'] });
				await apply(connections, { type: 'testProvider', provider: 'custom' });
				assert.deepStrictEqual(connections.settings.providerTest?.models.map(model => model.status), ['failure']);
				assert.equal(connections.settings.selection?.provider, 'deepseek');
			}
			assert.deepStrictEqual(calls, [
				{ url: 'http://public.example/prefix/models', key: null }, { url: 'http://public.example/prefix/responses', key: null },
				{ url: 'http://public.example/prefix/models', key: 'Bearer custom-explicit-credential' }, { url: 'http://public.example/prefix/responses', key: 'Bearer custom-explicit-credential' }
			]);
		} finally { globalThis.fetch = original; }
	}));
	test('custom synchronization cancellation, disabled state and stale endpoints preserve saved models', async () => fixture(async connections => {
		await apply(connections, { type: 'saveConnection', provider: 'custom', baseURL: 'https://host.test/api' });
		await apply(connections, { type: 'saveModel', provider: 'custom', model: { id: 'manual', name: 'Mine', parameters: { topP: 0.7 }, settings: { overrides: { vision: false } } } });
		await apply(connections, { type: 'toggleProvider', provider: 'custom', enabled: false });
		const before = connections.settings.providers.custom;
		const original = globalThis.fetch;
		try {
			globalThis.fetch = async () => Response.json({ data: [{ id: 'manual', vision: true }, { id: 'added' }] });
			await apply(connections, { type: 'fetchModels', provider: 'custom' });
			const cancelled = connections.settings.discovery!;
			await apply(connections, { type: 'cancelDiscovery', discoveryId: cancelled.id, provider: 'custom' });
			assert.deepStrictEqual(connections.settings.providers.custom, before);
			await assert.rejects(apply(connections, { type: 'confirmModels', provider: 'custom', discoveryId: cancelled.id, ids: ['added'] }), /settings-stale/);
			await apply(connections, { type: 'fetchModels', provider: 'custom' });
			await apply(connections, { type: 'confirmModels', provider: 'custom', discoveryId: connections.settings.discovery!.id, ids: ['manual', 'added'] });
			assert.equal(connections.enabled('custom'), false);
			assert.deepStrictEqual(connections.settings.providers.custom.models[0].parameters, { topP: 0.7 });
			assert.equal(connections.settings.providers.custom.models[0].settings.overrides, undefined);
			assert.equal(connections.settings.providers.custom.models[0].name, 'Mine');
			await apply(connections, { type: 'fetchModels', provider: 'custom' });
			const stale = connections.settings.discovery!;
			await apply(connections, { type: 'saveConnection', provider: 'custom', baseURL: 'https://other.test/new-prefix' });
			await assert.rejects(apply(connections, { type: 'confirmModels', provider: 'custom', discoveryId: stale.id, ids: ['manual'] }), /settings-stale/);
			assert.equal(connections.settings.providers.custom.models[0].discovered, undefined);
			assert.deepStrictEqual(connections.settings.providers.custom.models[0].parameters, { topP: 0.7 });
		} finally { globalThis.fetch = original; }
	}));
	test('custom key changes during synchronization invalidate late discovery results', async () => fixture(async (connections, context) => {
		await apply(connections, { type: 'saveConnection', provider: 'custom', baseURL: 'https://host.test/api' });
		const original = globalThis.fetch;
		let release!: () => void;
		let started!: () => void;
		const ready = new Promise<void>(resolve => { started = resolve; });
		const waiting = new Promise<void>(resolve => { release = resolve; });
		try {
			globalThis.fetch = async () => { started(); await waiting; return Response.json({ data: [{ id: 'late' }] }); };
			const discovery = apply(connections, { type: 'fetchModels', provider: 'custom' });
			await ready;
			await context.secrets.store(secretName('custom'), 'new-custom-credential');
			release(); await assert.rejects(discovery, /settings-stale/);
			assert.equal(connections.settings.keyConfigured.custom, true);
			assert.equal(connections.settings.discovery, undefined);
			assert.deepStrictEqual(connections.settings.providers.custom.models, []);
		} finally { release(); globalThis.fetch = original; }
	}));
	test('provider state, keys and equal model IDs retain their provider identity', async () => fixture(async (connections, context) => {
		const data = emptyConfiguration();
		for (const provider of ['deepseek', 'bailian', 'moonshot', 'ollama'] as const) {
			data.providers[provider].enabled = true;
			data.providers[provider].models = [parseModel({ id: 'same-id', name: provider, parameters: {}, settings: {} })];
			if (provider !== 'ollama') { await context.secrets.store(secretName(provider), provider + '-private-credential'); }
		}
		data.selection = { provider: 'deepseek', model: 'same-id' };
		mock.values.set('modelConfiguration', data); await connections.refresh();
		assert.deepStrictEqual(connections.snapshot.choices?.map(model => [model.provider, model.id]), ['deepseek', 'bailian', 'moonshot', 'ollama'].map(provider => [provider, 'same-id']));
		for (const provider of ['bailian', 'moonshot', 'ollama'] as const) {
			await apply(connections, { type: 'selectModel', provider, id: 'same-id' });
			assert.equal(connections.configured, true);
			assert.deepStrictEqual(connections.settings.selection, { provider, model: 'same-id' });
			assert.equal(connections.request(async input => ({ ok: false, path: input.path }), 'none', [], false).source.provider, provider);
		}
		assert.equal(connections.snapshot.keyConfigured, false, 'Local Ollama requires no API key');
		await apply(connections, { type: 'toggleProvider', provider: 'bailian', enabled: false });
		assert.deepStrictEqual(connections.settings.selection, { provider: 'ollama', model: 'same-id' });
		assert.equal(connections.settings.providers.bailian.enabled, false);
		assert.equal(connections.settings.providers.moonshot.enabled, true);
		await apply(connections, { type: 'removeModel', provider: 'moonshot', id: 'same-id' });
		assert.equal(connections.settings.selection?.provider, 'ollama');
		await apply(connections, { type: 'toggleProvider', provider: 'ollama', enabled: false });
		assert.equal(connections.settings.selection, undefined);
		await apply(connections, { type: 'toggleProvider', provider: 'ollama', enabled: true });
		assert.equal(connections.settings.selection, undefined);
		assert.equal(await connections.accessKey('reveal', connections.settings.revision, 'moonshot'), 'moonshot-private-credential');
		assert.ok(!JSON.stringify(connections.settings).includes('private-credential'));
	}));
	test('model discovery confirmation cannot cross provider ownership', async () => fixture(async connections => {
		const original = globalThis.fetch;
		try {
			globalThis.fetch = async () => Response.json({ data: [{ id: 'same-id' }] });
			await apply(connections, { type: 'fetchModels' });
			const candidate = connections.settings.discovery!;
			await assert.rejects(apply(connections, { type: 'confirmModels', provider: 'bailian', discoveryId: candidate.id, ids: ['same-id'] }), /settings-stale/);
			assert.equal(connections.settings.providers.bailian.models.length, 0);
			assert.equal(connections.settings.discovery?.id, candidate.id);
		} finally { globalThis.fetch = original; }
	}));
	test('switching providers preserves the previous legacy provider enabled state', async () => fixture(async (connections, context) => {
		const data = parseConfiguration(mock.values.get('modelConfiguration'));
		data.providers.bailian = { ...data.providers.bailian, enabled: true, models: [parseModel({ id: 'qwen', name: 'Qwen', parameters: {}, settings: {} })] };
		mock.values.set('modelConfiguration', data); await connections.refresh();
		await assert.rejects(apply(connections, { type: 'selectModel', provider: 'bailian', id: 'qwen' }), /model-unavailable/);
		await context.secrets.store(secretName('bailian'), 'bailian-key'); await connections.refresh();
		await apply(connections, { type: 'selectModel', provider: 'bailian', id: 'qwen' });
		assert.equal(connections.settings.providers.deepseek.enabled, true);
		assert.ok(connections.snapshot.choices?.some(model => model.provider === 'deepseek'));
		await apply(connections, { type: 'toggleProvider', provider: 'bailian', enabled: false });
		assert.equal(connections.settings.selection, undefined);
		assert.equal(connections.settings.providers.deepseek.enabled, true);
	}));
	test('parameter conflicts and saved edits are isolated by provider even with equal IDs', async () => fixture(async (connections, context) => {
		const data = emptyConfiguration();
		for (const provider of ['bailian', 'moonshot'] as const) {
			data.providers[provider].enabled = true;
			data.providers[provider].models = [parseModel({ id: 'same-id', name: provider, parameters: { maxOutputTokens: 10000 }, settings: { overrides: { maxOutputTokens: provider === 'bailian' ? 5000 : 20000 } } })];
		}
		data.selection = { provider: 'moonshot', model: 'same-id' };
		mock.values.set('modelConfiguration', data); await context.secrets.store(secretName('moonshot'), 'moonshot-key'); await connections.refresh();
		assert.deepStrictEqual(connections.settings.parameterIssues?.bailian?.['same-id'], [{ field: 'maxOutputTokens', code: 'exceeds-limit' }]);
		assert.deepStrictEqual(connections.settings.parameterIssues?.moonshot?.['same-id'], []);
		const before = connections.settings.providers.moonshot;
		await apply(connections, { type: 'saveConnection', provider: 'bailian', baseURL: 'https://bailian.example/v1', key: 'bailian-key' });
		assert.deepStrictEqual(connections.settings.providers.moonshot, before);
		assert.deepStrictEqual(connections.settings.selection, { provider: 'moonshot', model: 'same-id' });
		assert.equal(await connections.accessKey('reveal', connections.settings.revision, 'bailian'), 'bailian-key');
		assert.equal(await connections.accessKey('reveal', connections.settings.revision, 'moonshot'), 'moonshot-key');
	}));
	test('Ollama discovery and batch testing use the saved local endpoint without a key', async () => fixture(async connections => {
		const original = globalThis.fetch;
		const calls: string[] = [];
		try {
			globalThis.fetch = async (url, options) => {
				calls.push(String(url));
				if (!options?.method || options.method === 'GET') { return String(url).endsWith('/api/tags') ? Response.json({ models: [{ name: 'local-model' }] }) : Response.json({ data: [{ id: 'local-model' }] }); }
				return new Response('data: ' + JSON.stringify({ id: 'test', choices: [{ index: 0, delta: { content: 'OK' }, finish_reason: null }] }) + '\n\ndata: ' + JSON.stringify({ id: 'test', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
			};
			await apply(connections, { type: 'fetchModels', provider: 'ollama' });
			assert.equal(connections.settings.discovery?.provider, 'ollama');
			await apply(connections, { type: 'confirmModels', provider: 'ollama', discoveryId: connections.settings.discovery!.id, ids: ['local-model'] });
			await apply(connections, { type: 'testProvider', provider: 'ollama' });
			assert.deepStrictEqual(connections.settings.providerTest?.models.map(model => model.status), ['success']);
			assert.ok(calls.every(url => url.startsWith('http://localhost:11434/')));
		} finally { globalThis.fetch = original; }
	}));
	test('legacy capability overrides persist as booleans', () => {
		const model = parseModel({ id: 'legacy', name: 'Legacy', parameters: {}, settings: { overrides: { vision: 'unknown', reasoning: 'supported', tools: 'unsupported' } }, discovered: { vision: 'unsupported', tools: 'unknown' } });
		assert.deepStrictEqual(model.settings.overrides, { vision: true, reasoning: true, tools: false });
		assert.equal(model.discovered?.vision, false); assert.equal(model.discovered?.tools, true);
	});
	test('reading disabled reasoning preserves conflicting settings for explicit resolution', () => {
		const model = parseModel({ id: 'opaque', name: 'Mine', parameters: { temperature: 0.3, topP: 0.8 }, settings: { thinking: 'enabled', effort: 'high', overrides: { reasoning: false, maxInputTokens: 12000 } } });
		assert.deepStrictEqual(model.settings, { thinking: 'enabled', effort: 'high', overrides: { reasoning: false, maxInputTokens: 12000 } });
		assert.deepStrictEqual(model.parameters, { temperature: 0.3, topP: 0.8 });
		assert.deepStrictEqual(modelParameterIssues('deepseek', 'https://api.deepseek.com', model), [{ field: 'thinking', code: 'unsupported' }, { field: 'effort', code: 'unsupported' }]);
	});
	test('saving or deleting only the key preserves address, model settings and selection', async () => fixture(async (connections, context) => {
		const before = connections.settings.providers;
		const selection = connections.settings.selection;
		await connections.apply({ type: 'saveKey', provider: 'deepseek', requestId: 1, revision: connections.settings.revision, key: ' replacement ' });
		assert.equal(await context.secrets.get(secretName('deepseek')), 'replacement');
		assert.deepStrictEqual(connections.settings.providers, before);
		assert.deepStrictEqual(connections.settings.selection, selection);
		mock.controls.secretError = new Error('secret-storage');
		await assert.rejects(connections.apply({ type: 'saveKey', provider: 'deepseek', requestId: 2, revision: connections.settings.revision, clearKey: true }), /secret-storage/);
		assert.equal(connections.settings.keyConfigured.deepseek, true);
		delete mock.controls.secretError;
		await connections.apply({ type: 'saveKey', provider: 'deepseek', requestId: 3, revision: connections.settings.revision, clearKey: true });
		assert.equal(await context.secrets.get(secretName('deepseek')), undefined);
		assert.equal(connections.settings.keyConfigured.deepseek, false);
		assert.deepStrictEqual(connections.settings.providers, before);
		assert.deepStrictEqual(connections.settings.selection, selection);
	}));

	test('explicit settings key access checks revision without publishing credentials in snapshots', async () => fixture(async connections => {
		const revision = connections.settings.revision;
		assert.equal(await connections.accessKey('reveal', revision, 'deepseek'), 'mock-secret');
		assert.equal(await connections.accessKey('copy', revision, 'deepseek'), undefined);
		assert.ok(!JSON.stringify(connections.settings).includes('mock-secret'));
		await apply(connections, { type: 'toggleProvider', enabled: false });
		await assert.rejects(connections.accessKey('reveal', revision, 'deepseek'), /settings-stale/);
	}));

	test('removing a legacy selected model does not implicitly disable its supplier', async () => fixture(async connections => {
		assert.equal(connections.enabled('deepseek'), true);
		await apply(connections, { type: 'removeModel', id: 'deepseek-flash' });
		assert.equal(connections.settings.selection, undefined);
		assert.equal(connections.enabled('deepseek'), true);
		assert.deepStrictEqual(connections.snapshot.choices?.map(model => model.id), ['deepseek-chat']);
	}));

	test('failed confirmation is atomic and stale candidates cannot overwrite changed endpoints', async () => fixture(async connections => {
		const original = globalThis.fetch;
		try {
			globalThis.fetch = async () => Response.json({ data: [{ id: 'deepseek-flash', input_modalities: ['text'], max_output_tokens: 1000 }] });
			await apply(connections, { type: 'fetchModels' });
			const candidate = connections.settings.discovery!;
			const before = connections.settings.providers;
			mock.controls.updateError = new Error('disk-full');
			await assert.rejects(apply(connections, { type: 'confirmModels', discoveryId: candidate.id, ids: ['deepseek-flash'] }), /disk-full/);
			delete mock.controls.updateError;
			assert.deepStrictEqual(connections.settings.providers, before);
			assert.equal(connections.settings.discovery?.id, candidate.id);
			await assert.rejects(apply(connections, { type: 'confirmModels', discoveryId: candidate.id, ids: ['forged'] }), /invalid-model/);
			await apply(connections, { type: 'saveConnection', baseURL: 'https://another.example/v1' });
			await assert.rejects(apply(connections, { type: 'confirmModels', discoveryId: candidate.id, ids: [] }), /settings-stale/);
		} finally { delete mock.controls.updateError; globalThis.fetch = original; }
	}));
	test('legacy provider data survives and explicitly disabled models remain unavailable', async () => fixture(async connections => {
		const data = emptyConfiguration();
		data.providers.bailian.models = [parseModel({ id: 'private-model', name: 'Keep me', enabled: false, parameters: { topP: 0.7 }, settings: {} })];
		data.selection = { provider: 'bailian', model: 'private-model' };
		mock.values.set('modelConfiguration', data); await connections.refresh();
		assert.deepStrictEqual(connections.settings.providers.bailian, { ...data.providers.bailian, enabled: true });
		assert.deepStrictEqual(connections.settings.selection, data.selection);
		assert.equal(connections.configured, false); assert.deepStrictEqual(connections.snapshot.choices, []);
	}));
	test('refreshing capabilities preserves conflicting parameters and blocks the next request', async () => fixture(async connections => {
		const original = globalThis.fetch;
		try {
			await apply(connections, { type: 'saveModel', originalId: 'deepseek-flash', model: { id: 'deepseek-flash', name: 'Mine', parameters: { maxOutputTokens: 300000 }, settings: { overrides: { maxOutputTokens: 400000 } } } });
			globalThis.fetch = async () => Response.json({ data: [{ id: 'deepseek-flash', max_output_tokens: 1000 }] });
			await apply(connections, { type: 'fetchModels' });
			await apply(connections, { type: 'confirmModels', discoveryId: connections.settings.discovery!.id, ids: ['deepseek-flash'] });
			assert.equal(connections.settings.providers.deepseek.models[0].parameters.maxOutputTokens, 300000);
			assert.deepStrictEqual(connections.settings.parameterIssues?.deepseek?.['deepseek-flash'], [{ field: 'maxOutputTokens', code: 'exceeds-limit' }]);
			assert.throws(() => connections.request(async input => ({ ok: false, path: input.path }), 'none', [], false), /output-limit/);
		} finally { globalThis.fetch = original; }
	}));
	test('refreshed reasoning conflicts survive configuration reload until explicitly resolved', async () => fixture(async connections => {
		const original = globalThis.fetch;
		try {
			await apply(connections, { type: 'saveModel', originalId: 'deepseek-flash', model: { id: 'deepseek-flash', name: 'Mine', parameters: {}, settings: { thinking: 'enabled', effort: 'high' } } });
			globalThis.fetch = async () => Response.json({ data: [{ id: 'deepseek-flash', reasoning: false }] });
			await apply(connections, { type: 'fetchModels' });
			await apply(connections, { type: 'confirmModels', discoveryId: connections.settings.discovery!.id, ids: ['deepseek-flash'] });
			await connections.refresh();
			assert.deepStrictEqual(connections.settings.providers.deepseek.models[0].settings, { thinking: 'enabled', effort: 'high' });
			assert.deepStrictEqual(connections.settings.parameterIssues?.deepseek?.['deepseek-flash'], [{ field: 'thinking', code: 'unsupported' }, { field: 'effort', code: 'unsupported' }]);
			assert.throws(() => connections.request(async input => ({ ok: false, path: input.path }), 'none', [], false), /invalid-thinking/);
			const model = connections.settings.providers.deepseek.models[0];
			await apply(connections, { type: 'saveModel', originalId: model.id, model: { ...model, settings: { overrides: { reasoning: false } } } });
			await connections.refresh();
			assert.deepStrictEqual(connections.settings.parameterIssues?.deepseek?.[model.id], []);
		} finally { globalThis.fetch = original; }
	}));

	test('discovery cancellation and stale confirmation preserve the saved document', async () => fixture(async connections => {
		const before = connections.settings.providers;
		const original = globalThis.fetch;
		try {
			globalThis.fetch = async () => Response.json({ data: [{ id: 'A' }] });
			await apply(connections, { type: 'fetchModels' });
			assert.deepStrictEqual(connections.settings.providers, before);
			const discovery = connections.settings.discovery!;
			await apply(connections, { type: 'cancelDiscovery', discoveryId: discovery.id });
			await assert.rejects(apply(connections, { type: 'confirmModels', discoveryId: discovery.id, ids: ['A'] }), /settings-stale/);
			await apply(connections, { type: 'fetchModels' });
			await apply(connections, { type: 'confirmModels', discoveryId: connections.settings.discovery!.id, ids: [] });
			assert.equal(connections.settings.providers.deepseek.models.length, 0);
			assert.equal(connections.settings.selection, undefined);
			assert.equal(connections.settings.keyConfigured.deepseek, true);
		} finally { globalThis.fetch = original; }
	}));

	test('confirmation replaces capabilities and membership while preserving generation parameters', () => {
		const current = { baseURL: 'https://api.deepseek.com', models: [parseModel({ id: 'A', name: 'Mine', enabled: false, parameters: { temperature: 0.4, maxOutputTokens: 300000 }, settings: { thinking: 'disabled', overrides: { vision: true } } }), parseModel({ id: 'Pro', name: 'Pro', parameters: {}, settings: {} })] };
		const next = replaceDiscoveredModels(current, [{ provider: 'deepseek', id: 'A', capabilities: { purpose: 'chat', vision: true, tools: true, reasoning: true, source: 'service', maxOutputTokens: 200000 } }], ['A']);
		assert.equal(next.enabled, true); assert.equal(next.models.length, 1); assert.equal(next.models[0].name, 'Mine');
		assert.deepStrictEqual(next.models[0].parameters, { temperature: 0.4, maxOutputTokens: 300000 });
		assert.equal(next.models[0].settings.overrides, undefined);
		assert.ok(modelParameterIssues('deepseek', current.baseURL, next.models[0]).some(issue => issue.field === 'maxOutputTokens'));
		assert.equal(replaceDiscoveredModels({ ...current, enabled: false }, [], []).enabled, false);
		assert.throws(() => replaceDiscoveredModels(current, [], ['forged']), /invalid-model/);
	});

	test('structured quota and authentication failures reuse existing safe account messages', async () => {
		for (const [code, expected] of [['insufficient_quota', 'The provider account has insufficient balance.'], ['invalid_api_key', 'The provider rejected the API key or access to this model.']] as const) {
			let requests = 0;
			const recovery = new RequestRecovery(async () => { requests++; return new Response(JSON.stringify({ error: { code, message: 'private provider response' } }), { status: 429 }); }, new AbortController().signal, { wait: async () => { assert.fail('Account failure was retried'); } });
			try { await recovery.fetch('https://provider.invalid', { method: 'POST', body: '{}' }); assert.fail('Account failure was accepted'); }
			catch (error) { assert.equal(connectionError(error), expected); }
			assert.equal(requests, 1);
		}
	});
	test('fresh configuration ignores all old keys and never picks the first model', async () => fixture(async connections => {
		mock.values.delete('modelConfiguration'); mock.values.set('provider', 'deepseek'); mock.values.set('deepseek.model', 'deepseek-chat');
		await connections.refresh();
		assert.ok(Object.values(connections.settings.providers).every(profile => profile.models.length === 0 && profile.enabled === false));
		assert.equal(connections.configured, false); assert.equal(connections.settings.selection, undefined);
		await apply(connections, { type: 'saveModel', model: { id: 'new', name: 'New', enabled: true, parameters: {}, settings: {} } });
		assert.equal(connections.settings.selection, undefined);
	}));
	test('duplicates, invalid parameter values and unsupported adapter options are rejected', () => {
		const data = emptyConfiguration();
		const model = parseModel({ id: 'one', name: 'One', enabled: true, parameters: { temperature: 0.3 }, settings: { overrides: { vision: true } } });
		data.providers.deepseek.models = [model, model];
		assert.throws(() => parseConfiguration(data), /duplicate-model/);
		assert.throws(() => parseModel({ ...model, parameters: { topP: NaN } }), /invalid-model-parameter/);
		assert.throws(() => parseModel({ ...model, settings: { overrides: { tools: 'yes' } } }), /invalid-model-capability/);
		assert.throws(() => validateModel('moonshot', 'https://api.moonshot.cn/v1', { ...model, settings: { effort: 'max' } }), /invalid-effort/);
		assert.throws(() => validateModel('deepseek', 'https://api.deepseek.com', { ...model, id: 'deepseek-reasoner', settings: {}, parameters: { temperature: 1 } }), /unsupported-sampling/);
		assert.throws(() => validateModel('deepseek', 'https://other.example/v1', { ...model, id: 'deepseek-flash', settings: {}, parameters: { temperature: 0.4 } }), /unsupported-sampling/);
		validateModel('deepseek', 'https://other.example/v1', { ...model, id: 'deepseek-flash', settings: { thinking: 'disabled', overrides: { reasoning: true } }, parameters: { temperature: 0.4 } });
	});
	test('a save persists the whole model; disabling/removing the active model never selects another', async () => fixture(async connections => {
		await apply(connections, { type: 'saveModel', originalId: 'deepseek-flash', model: { id: 'deepseek-flash', name: 'My Flash', enabled: true, parameters: { temperature: 0.5, topP: 0.8, maxOutputTokens: 2048 }, settings: { thinking: 'disabled', overrides: { contextWindow: 128000 } } } });
		assert.equal(connections.snapshot.displayName, 'My Flash');
		assert.deepStrictEqual(connections.snapshot.parameters, { temperature: 0.5, topP: 0.8, maxOutputTokens: 2048 });
		await assert.rejects(apply(connections, { type: 'saveModel', model: { id: 'deepseek-flash', name: 'Duplicate', enabled: true, parameters: {}, settings: {} } }), /duplicate-model/);
		await apply(connections, { type: 'toggleProvider', enabled: false });
		assert.equal(connections.configured, false); assert.equal(connections.snapshot.model, '');
		await apply(connections, { type: 'removeModel', id: 'deepseek-flash' });
		assert.equal(connections.settings.selection, undefined); assert.equal(connections.snapshot.model, '');
		assert.deepStrictEqual(connections.snapshot.choices, []);
	}));
	test('failed connection save rolls back credentials; stale forms cannot overwrite newer settings', async () => fixture(async (connections, context) => {
		const before = connections.settings;
		mock.controls.updateError = new Error('disk');
		await assert.rejects(apply(connections, { type: 'saveConnection', baseURL: 'https://other.example/v1', key: 'replacement' }), /disk/);
		delete mock.controls.updateError;
		assert.equal(await context.secrets.get(secretName('deepseek')), 'mock-secret');
		assert.equal(connections.settings.providers.deepseek.baseURL, before.providers.deepseek.baseURL);
		await apply(connections, { type: 'toggleProvider', enabled: false });
		await assert.rejects(connections.apply({ type: 'removeModel', provider: 'deepseek', id: 'deepseek-flash', revision: before.revision, requestId: 2 }), /settings-stale/);
		assert.ok(!JSON.stringify(connections.settings).includes('mock-secret'));
		assert.ok(!JSON.stringify(connections.snapshot).includes('replacement'));
	}));
	for (const next of ['later-window-key', undefined]) {
		test(`failed connection save preserves a later ${next ? 'replacement' : 'deletion'} of its provider key`, async () => fixture(async (connections, context) => {
			const before = connections.settings.providers;
			const store = context.secrets.store;
			context.secrets.store = async (key, value) => {
				await store(key, value);
				if (key === secretName('deepseek') && value === 'replacement') {
					if (next) { await store(key, next); } else { await context.secrets.delete(key); }
				}
			};
			mock.controls.updateError = new Error('disk');
			try {
				await assert.rejects(apply(connections, { type: 'saveConnection', baseURL: 'https://other.example/v1', key: 'replacement' }), /disk/);
				assert.equal(await context.secrets.get(secretName('deepseek')), next);
				assert.equal(connections.settings.keyConfigured.deepseek, !!next);
				assert.equal(connections.configured, !!next);
				assert.deepStrictEqual(connections.settings.providers, before);
			} finally { context.secrets.store = store; delete mock.controls.updateError; }
		}));
	}
	test('failed connection save preserves a key saved after its credential deletion', async () => fixture(async (connections, context) => {
		const before = connections.settings.providers;
		const remove = context.secrets.delete;
		context.secrets.delete = async key => {
			await remove(key);
			await context.secrets.store(key, 'later-window-key');
		};
		mock.controls.updateError = new Error('disk');
		try {
			await assert.rejects(apply(connections, { type: 'saveConnection', baseURL: 'https://other.example/v1', clearKey: true }), /disk/);
			assert.equal(await context.secrets.get(secretName('deepseek')), 'later-window-key');
			assert.equal(connections.settings.keyConfigured.deepseek, true);
			assert.deepStrictEqual(connections.settings.providers, before);
		} finally { context.secrets.delete = remove; delete mock.controls.updateError; }
	}));
	test('fetch merges discovery without replacing saved names/parameters or silently selecting a model', async () => fixture(async connections => {
		await apply(connections, { type: 'saveModel', originalId: 'deepseek-chat', model: { id: 'deepseek-chat', name: 'My chat', enabled: false, parameters: { temperature: 0.4 }, settings: {} } });
		const original = globalThis.fetch;
		try {
			globalThis.fetch = async () => Response.json({ data: [{ id: 'deepseek-chat' }, { id: 'future', capabilities: ['completion', 'vision'] }] });
			await apply(connections, { type: 'fetchModels' });
			await apply(connections, { type: 'confirmModels', discoveryId: connections.settings.discovery!.id, ids: ['deepseek-chat', 'future'] });
			const models = connections.settings.providers.deepseek.models;
			assert.equal(models.find(model => model.id === 'deepseek-chat')?.name, 'My chat');
			assert.equal(models.find(model => model.id === 'deepseek-chat')?.enabled, undefined);
			assert.equal(models.find(model => model.id === 'deepseek-chat')?.parameters.temperature, 0.4);
			assert.equal(models.find(model => model.id === 'future')?.discovered?.vision, true);
			assert.equal(connections.settings.selection, undefined);
		} finally { globalThis.fetch = original; }
	}));
	test('each response freezes endpoint, parameters and key before settings change; next response uses new values', async () => fixture(async connections => {
		const original = globalThis.fetch;
		const requests: { url: string; key: string | null; temperature: number | undefined }[] = [];
		try {
			globalThis.fetch = async (url, options) => {
				requests.push({ url: String(url), key: new Headers(options?.headers).get('authorization'), temperature: JSON.parse(String(options?.body)).temperature });
				return new Response('data: {"id":"settings","choices":[{"index":0,"delta":{"content":"answer"},"finish_reason":null}]}\n\ndata: {"id":"settings","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
			};
			const files = async (input: { path: string }) => ({ ok: false as const, path: input.path });
			const active = connections.request(files, 'none', [], false);
			await apply(connections, { type: 'saveConnection', baseURL: 'https://other.example/v1', key: 'new-key' });
			await apply(connections, { type: 'saveModel', originalId: 'deepseek-flash', model: { id: 'deepseek-flash', name: 'Flash', enabled: true, parameters: { temperature: 0.4 }, settings: { thinking: 'disabled', overrides: { reasoning: true } } } });
			for await (const part of active.generate([{ role: 'user', content: 'test' }], new AbortController().signal, files)) { assert.ok(part); }
			const next = connections.request(files, 'none', [], false);
			for await (const part of next.generate([{ role: 'user', content: 'next' }], new AbortController().signal, files)) { assert.ok(part); }
			assert.deepStrictEqual(requests, [{ url: 'https://api.deepseek.com/chat/completions', key: 'Bearer mock-secret', temperature: undefined }, { url: 'https://other.example/v1/chat/completions', key: 'Bearer new-key', temperature: 0.4 }]);
		} finally { globalThis.fetch = original; }
	}));
	test('credential changes during model discovery are observed when the operation finishes', async () => fixture(async (connections, context) => {
		const original = globalThis.fetch;
		let release!: () => void;
		let started!: () => void;
		const ready = new Promise<void>(resolve => { started = resolve; });
		const waiting = new Promise<void>(resolve => { release = resolve; });
		try {
			globalThis.fetch = async () => { started(); await waiting; return Response.json({ data: [{ id: 'deepseek-chat' }] }); };
			const discovery = apply(connections, { type: 'fetchModels' });
			await ready;
			await context.secrets.delete(secretName('deepseek'));
			release(); await assert.rejects(discovery, /settings-stale/);
			assert.equal(connections.settings.keyConfigured.deepseek, false);
			assert.equal(connections.configured, false);
		} finally { release(); globalThis.fetch = original; }
	}));
	test('long discovered model IDs survive confirmation and configuration reload without a display name', async () => fixture(async connections => {
		const id = 'model-'.repeat(20) + 'v2';
		const named = id + '-named';
		const prefix = 'm'.repeat(119);
		const unicode = prefix + '🚀';
		const unpaired = '\uD800';
		const original = globalThis.fetch;
		try {
			await apply(connections, { type: 'saveConnection', provider: 'custom', baseURL: 'https://host.test/api' });
			globalThis.fetch = async () => Response.json({ data: [{ id }, { id: named, name: 'Service name' }, { id: unicode }, { id: unpaired }] });
			await apply(connections, { type: 'fetchModels', provider: 'custom' });
			await apply(connections, { type: 'confirmModels', provider: 'custom', discoveryId: connections.settings.discovery!.id, ids: [id, named, unicode, unpaired] });
			await connections.refresh();
			assert.equal(connections.settings.error, '');
			assert.deepStrictEqual(connections.settings.providers.custom.models.map(({ id, name }) => ({ id, name })), [
				{ id, name: id.slice(0, 120) }, { id: named, name: 'Service name' }, { id: unicode, name: prefix }, { id: unpaired, name: unpaired }
			]);
			await apply(connections, { type: 'selectModel', provider: 'custom', id });
			assert.equal(connections.snapshot.model, id);
		} finally { globalThis.fetch = original; }
	}));
	test('only previously stored model names copied from the full ID can exceed the display limit', () => {
		const data = emptyConfiguration();
		const id = 'm'.repeat(256);
		const model = { id, name: id, parameters: {}, settings: {} };
		data.providers.custom.models.push(model);
		data.selection = { provider: 'custom', model: id };
		const parsed = parseConfiguration(data);
		assert.equal(parsed.providers.custom.models[0].name, id.slice(0, 120));
		assert.equal(parsed.providers.custom.models[0].id, id);
		assert.deepStrictEqual(parsed.selection, data.selection);
		assert.equal(model.name, id, 'Reading a saved profile does not mutate its input');
		assert.throws(() => parseModel(model), /invalid-model/);
		model.name = 'x'.repeat(121);
		assert.throws(() => parseConfiguration(data), /invalid-model/);
	});
});

function watchSettingsWrites(t: TestContext, context: ReturnType<typeof mock.reset>) {
	const update = t.mock.method(mock.values, 'set');
	const store = t.mock.method(context.secrets, 'store');
	const remove = t.mock.method(context.secrets, 'delete');
	return () => assert.deepStrictEqual([update.mock.callCount(), store.mock.callCount(), remove.mock.callCount()], [0, 0, 0]);
}

for (const contestFirst of [true, false, 'false', null, undefined]) {
	test(`ignores legacy word preference (${JSON.stringify(contestFirst) ?? 'absent'})`, async t => fixture(async (connections, context) => {
		const clean = parseConfiguration(mock.values.get('modelConfiguration'));
		clean.translationSelection = { provider: 'deepseek', model: 'deepseek-chat' };
		clean.translationService = 'model';
		clean.translationThinking = 'model-default';
		const legacy = contestFirst === undefined ? clean : { ...clean, contestFirst };
		mock.values.set('modelConfiguration', legacy);
		const assertNoWrites = watchSettingsWrites(t, context);
		assert.deepStrictEqual(parseConfiguration(legacy), parseConfiguration(clean));
		await connections.refresh();
		const settings = connections.settings;
		assert.equal(settings.error, '');
		assert.equal(Object.hasOwn(settings, 'contestFirst'), false);
		assert.deepStrictEqual(settings.selection, clean.selection);
		assert.deepStrictEqual(settings.translationSelection, clean.translationSelection);
		assert.equal(settings.translationService, 'model');
		assert.equal(settings.translationThinking, 'model-default');
		assert.equal(connections.translationConnection().apiKey, 'mock-secret');
		assertNoWrites();

		await apply(connections, { type: 'setTranslationService', service: 'microsoft' });
		assert.deepStrictEqual(mock.values.get('modelConfiguration'), { ...clean, translationService: 'microsoft' });
	}));
}

test('rejects obsolete dictionary commands without writing or enabling the provider', async t => fixture(async (connections, context) => {
	await apply(connections, { type: 'toggleProvider', enabled: false });
	const before = connections.settings;
	const assertNoWrites = watchSettingsWrites(t, context);
	await assert.rejects(apply(connections, { type: 'setContestFirst' as SettingsCommand['type'], enabled: true }), /invalid-settings-command/);
	await assert.rejects(apply(connections, { type: 'setDictionarySource' as SettingsCommand['type'], id: 'untrusted' }), /invalid-settings-command/);
	assert.deepStrictEqual(connections.settings, before);
	assertNoWrites();
}));

test('Microsoft selection is independent from unavailable model secrets, never an implicit model fallback', async () => {
	await fixture(async (connections, context) => {
		context.secrets.get = async () => { throw new Error('secret storage unavailable'); };
		mock.values.set('modelConfiguration', { ...emptyConfiguration(), translationService: 'microsoft' });
		await connections.refresh();
		assert.equal(connections.translationConnection('selection').provider, 'microsoft');
		assert.throws(() => connections.auxiliaryRequest());
		mock.values.set('modelConfiguration', { ...emptyConfiguration(), translationService: 'model' });
		await connections.refresh();
		assert.throws(() => connections.translationConnection('selection'));
	});
});

suite('Beacon dictionary settings', () => {
	const signal = new AbortController().signal;
	function setup(t: TestContext, respond: () => Promise<OnlineResult> = async () => ({ kind: 'miss' })) {
		const context = mock.reset('.');
		const states: DictionaryState[] = [];
		const calls: { word: string; key?: string; signal: AbortSignal; testOnly?: boolean }[] = [];
		const make = () => {
			const service = new DictionarySettings(context.secrets as unknown as vscode.SecretStorage, state => states.push(state), async (word, key, signal, testOnly) => {
				calls.push({ word, key, signal, testOnly });
				return respond();
			});
			t.after(() => service.dispose());
			return service;
		};
		return { service: make(), make, states, calls, secrets: context.secrets };
	}

	test('opening settings and saving do not query; active lookups use guest or saved identity across windows', async t => {
		const { service, make, states, calls, secrets } = setup(t);
		await service.refresh();
		assert.equal(states.at(-1)?.credential, 'guest');
		assert.equal(calls.length, 0);
		await service.lookup('graph', signal);
		assert.equal(await service.command('save', 'synthetic-private'), 'saved');
		assert.equal(await secrets.get(secretName('deepseek')), 'mock-secret');
		assert.equal(states.at(-1)?.credential, 'saved');
		assert.equal(calls.length, 1);
		await make().lookup('tree', signal);
		assert.deepEqual(calls.map(c => [c.word, c.key]), [['graph', undefined], ['tree', 'synthetic-private']]);
		assert.doesNotMatch(JSON.stringify(states), /synthetic|private/);
	});

	test('tests use one fixed word and never save the draft or return the entry; removal restores guest only on success', async t => {
		const { service, calls, states } = setup(t, async () => ({ kind: 'hit', entry: { word: 'constraint', senses: [{ pos: '', text: 'synthetic-entry' }], forms: [], phrases: [], examples: [] } }));
		assert.equal(await service.command('test'), 'hit');
		assert.equal(await service.command('save', 'synthetic-first'), 'saved');
		assert.equal(await service.command('test', 'synthetic-draft'), 'hit');
		assert.equal(await service.command('test'), 'hit');
		assert.equal(await service.command('save', 'synthetic-second'), 'saved');
		mock.controls.secretError = new Error('synthetic-secret-error');
		assert.equal(await service.command('remove'), 'storage');
		assert.equal(states.at(-1)?.credential, 'saved');
		await service.lookup('tree', signal);
		delete mock.controls.secretError;
		assert.equal(await service.command('remove'), 'removed');
		await service.lookup('leaf', signal);
		assert.deepEqual(calls.map(c => [c.word, c.key, c.testOnly]), [
			['constraint', undefined, true], ['constraint', 'synthetic-draft', true], ['constraint', 'synthetic-first', true],
			['tree', 'synthetic-second', false], ['leaf', undefined, false]
		]);
		assert.doesNotMatch(JSON.stringify(states), /synthetic/);
	});

	test('read failure, invalid drafts and provider errors never retry as a guest or leak errors', async t => {
		const { service, secrets, calls, states } = setup(t, async () => { throw new Error('synthetic-service-error'); });
		await service.command('save', 'synthetic-first');
		assert.equal(await service.command('test'), 'unavailable');
		assert.equal(await service.command('test', '  '), 'badKey');
		assert.equal(await service.command('save', 'bad\nheader'), 'badKey');
		secrets.get = async () => { throw new Error('synthetic-read-error'); };
		await service.refresh();
		assert.equal(states.at(-1)?.credential, 'storage');
		assert.deepEqual(await service.lookup('tree', signal), { kind: 'storage' });
		assert.equal(await service.command('test'), 'storage');
		assert.equal(calls.length, 1);
		assert.doesNotMatch(JSON.stringify(states), /synthetic/);
	});

	test('key rotation aborts pending tests and lookups, discards late results and does not replay', async t => {
		const held = Promise.withResolvers<OnlineResult>();
		const { service, calls } = setup(t, () => held.promise);
		const lookup = service.lookup('tree', signal), test = service.command('test', 'synthetic-draft');
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(await service.command('test'), 'busy');
		assert.equal(calls.length, 2);
		assert.equal(await service.command('save', 'synthetic-new'), 'saved');
		assert.ok(calls.every(c => c.signal.aborted));
		held.resolve({ kind: 'miss' });
		assert.deepEqual(await lookup, { kind: 'changed' });
		assert.equal(await test, 'changed');
		assert.equal(calls.length, 2);
	});

	test('settings links are explicit and ignore supplied URLs; closing the panel cancels only its test', async t => {
		const held = Promise.withResolvers<OnlineResult>();
		const { service, calls } = setup(t, () => held.promise);
		const urls: string[] = [];
		t.mock.method(mock.env, 'openExternal', async (uri: vscode.Uri) => { urls.push(uri.toString()); return true; });
		await service.refresh();
		assert.deepEqual(urls, []);
		assert.equal(await service.command('terms'), 'invalid');
		await service.command('console', 'https://example.invalid');
		assert.deepEqual(urls, ['https://uapis.cn/console/api-keys']);
		const test = service.command('test', 'synthetic-draft'), lookup = service.lookup('tree', signal);
		await new Promise<void>(resolve => setImmediate(resolve));
		service.cancelTest();
		assert.deepEqual(calls.map(c => [c.testOnly, c.signal.aborted]), [[true, true], [false, false]]);
		held.resolve({ kind: 'miss' });
		assert.equal(await test, 'changed');
		assert.deepEqual(await lookup, { kind: 'miss' });
	});

	test('another window changing a key while storage is being read prevents a stale request', async t => {
		const { service, make, calls, secrets } = setup(t);
		const other = make(), held = Promise.withResolvers<string>();
		const get = secrets.get;
		secrets.get = () => held.promise;
		const lookup = service.lookup('tree', signal);
		secrets.get = get;
		await other.command('save', 'synthetic-replacement');
		held.resolve('synthetic-old');
		assert.deepEqual(await lookup, { kind: 'changed' });
		assert.equal(calls.length, 0);
	});
});
