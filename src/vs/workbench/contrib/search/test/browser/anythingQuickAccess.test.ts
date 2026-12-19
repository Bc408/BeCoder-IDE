/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { hasKey } from '../../../../../base/common/types.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { OpenerService } from '../../../../../editor/browser/services/openerService.js';
import { ExternalUriOpenerPriority } from '../../../../../editor/common/languages.js';
import { IOutlineModelService } from '../../../../../editor/contrib/documentSymbols/browser/outlineModel.js';
import { NullCommandService } from '../../../../../platform/commands/test/common/nullCommandService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ViewColumn } from '../../../../../platform/editor/common/editor.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { INotificationService, NotificationMessage } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService, OpenOptions } from '../../../../../platform/opener/common/opener.js';
import { AnythingQuickAccessProviderRunOptions } from '../../../../../platform/quickinput/common/quickAccess.js';
import { TriggerAction } from '../../../../../platform/quickinput/browser/pickerQuickAccess.js';
import { IQuickInputService, NO_KEY_MODS } from '../../../../../platform/quickinput/common/quickInput.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IOutlineService } from '../../../../services/outline/browser/outline.js';
import { ISearchService } from '../../../../services/search/common/search.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ExternalUriOpenerService, IExternalUriOpenerService, ILinkHandler } from '../../../externalUriOpener/common/externalUriOpenerService.js';
import { AnythingQuickAccessProvider, IAnythingQuickPickItem } from '../../browser/anythingQuickAccess.js';

suite('AnythingQuickAccess - links', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let instantiationService: TestInstantiationService;
	let configurationService: TestConfigurationService;
	let provider: TestAnythingQuickAccessProvider;
	const integrated = 'workbench.integratedBrowser';
	let calls: { href: string; id: string; options?: OpenOptions }[];
	let queries: string[];
	let handlers: ILinkHandler[];
	let pending: DeferredPromise<readonly ILinkHandler[]> | undefined;
	let notifications: NotificationMessage[];
	let activeGroup: IEditorGroup;
	let activatedGroups: number[];
	let sourceGroup: IEditorGroup;
	let otherGroup: IEditorGroup;
	let allowActiveGroupAccess: boolean;
	let supportsSplitting: boolean;

	class TestAnythingQuickAccessProvider extends AnythingQuickAccessProvider {
		getPicks(filter: string, options?: AnythingQuickAccessProviderRunOptions, token = CancellationToken.None) {
			return super._getPicks(filter, store.add(new DisposableStore()), token, options);
		}
	}

	// Isolate picker lifecycle tests from the initial empty file search and its merge timer.
	class EmptyAnythingQuickAccessProvider extends TestAnythingQuickAccessProvider {
		protected override _getPicks(): IAnythingQuickPickItem[] {
			return [];
		}
	}

	setup(() => {
		notifications = [];
		activatedGroups = [];
		allowActiveGroupAccess = true;
		supportsSplitting = true;
		sourceGroup = new class extends mock<IEditorGroup>() { override readonly id = 1; override readonly windowId = 10; };
		otherGroup = new class extends mock<IEditorGroup>() { override readonly id = 2; override readonly windowId = 20; };
		activeGroup = sourceGroup;
		instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IEditorGroupsService, {
			get activeGroup() {
				assert.ok(allowActiveGroupAccess, 'This picker must not access the active editor group');
				return activeGroup;
			},
			get supportsSplitting() {
				return supportsSplitting;
			},
			getGroup: id => id === sourceGroup.id ? sourceGroup : otherGroup,
			activateGroup: group => {
				const id = typeof group === 'number' ? group : group.id;
				activatedGroups.push(id);
				activeGroup = id === sourceGroup.id ? sourceGroup : otherGroup;
				return activeGroup;
			}
		});
		calls = [];
		queries = [];
		pending = undefined;
		handlers = ['default', integrated].map(id => ({
			id, label: id, isDefault: id === 'default',
			open: async options => { calls.push({ href: queries[0], id, options }); return true; }
		}));
		instantiationService.stub(IExternalUriOpenerService, {
			getLinkHandlers: async href => {
				queries.push(href);
				return pending?.p ?? handlers;
			}
		});
		instantiationService.stub(INotificationService, {
			warn: message => { notifications.push(...Array.isArray(message) ? message : [message]); },
			error: message => { notifications.push(...Array.isArray(message) ? message : [message]); }
		});
		instantiationService.stub(ISearchService, {
			fileSearch: async () => ({ results: [], messages: [] }),
			clearCache: async () => { }
		});
		instantiationService.stub(IOutlineService, {});
		instantiationService.stub(IOutlineModelService, {});
		configurationService = new TestConfigurationService({
			workbench: { editor: { enablePreview: true, enablePreviewFromQuickOpen: true, openSideBySideDirection: 'right' } },
			search: {}
		});
		instantiationService.stub(IConfigurationService, configurationService);
		provider = store.add(instantiationService.createInstance(EmptyAnythingQuickAccessProvider));
	});

	const href = 'http://localhost:8080/a%20b?q=1#s';
	const accept = (item: IAnythingQuickPickItem, alt = false) => item.accept?.({ ...NO_KEY_MODS, alt }, { inBackground: false });

	async function getLinks(value = href) {
		const result = await provider.getPicks(value);
		assert.ok(result && hasKey(result, { items: true }) && result.active);
		assert.strictEqual(result.items[0], result.active);
		return result.items as readonly IAnythingQuickPickItem[];
	}

	for (const value of [href, 'https://example.org', 'https://www.luogu.com.cn/problem/P1001', 'HTTPS://school.example.edu/a%2Fb?q=a%26b#s%23', 'http://localhost:8080']) {
		test(`offers the integrated browser first and opens only on accept: ${value}`, async () => {
			const items = await getLinks(value);
			assert.deepStrictEqual(queries, [value]);
			assert.deepStrictEqual(items.map(item => [item.id, item.description]), [[integrated, 'Default'], ['default', undefined]]);
			assert.deepStrictEqual(handlers.map(h => [h.id, h.isDefault]), [['default', true], [integrated, false]]);
			assert.strictEqual(calls.length, 0);
			await accept(items[0]);
			assert.deepStrictEqual(calls.map(c => [c.id, c.href, c.options?.fromUserGesture]), [[integrated, value, true]]);
		});
	}

	test('explicit external opens only the selected handler, without a side action', async () => {
		const [, external] = await getLinks();
		assert.strictEqual(external.buttons, undefined);
		await accept(external, true);
		assert.deepStrictEqual(calls.map(c => [c.id, !!c.options?.openToSide]), [['default', false]]);
	});

	for (const button of [false, true]) {
		test(`opens beside the source group and window after focus changes: ${button ? 'button' : 'Alt+Enter'}`, async () => {
			const picker = store.add(instantiationService.get(IQuickInputService).createQuickPick<IAnythingQuickPickItem>({ useSeparators: true }));
			store.add(provider.provide(picker, CancellationToken.None));
			activeGroup = otherGroup;
			const [item] = await getLinks();
			assert.strictEqual(item.buttons?.length, 1);
			if (button) {
				assert.strictEqual(await item.trigger?.(0, NO_KEY_MODS), TriggerAction.CLOSE_PICKER);
			} else {
				await accept(item, true);
			}
			assert.deepStrictEqual(activatedGroups, [1]);
			assert.deepStrictEqual(calls.map(c => [c.id, c.options?.openToSide, c.options?.sourceWindowId]), [[integrated, true, 10]]);
		});
	}

	test('does not offer a split on an unsupported surface', async () => {
		supportsSplitting = false;
		const [item] = await getLinks();
		assert.strictEqual(item.buttons, undefined);
		await accept(item, true);
		assert.strictEqual(calls[0].options?.openToSide, false);
	});

	test('discard late results and replace old actions immediately when restoring a file query', async () => {
		provider.getPicks('a.cpp:12');
		const [old] = await getLinks();
		pending = new DeferredPromise<readonly ILinkHandler[]>();
		const late = provider.getPicks('https://example.edu');
		assert.ok(provider.getPicks('a.cpp'));
		assert.strictEqual(provider.getPicks('a.cpp:13'), null);
		await pending.complete(handlers);
		assert.deepStrictEqual(await late, []);
		await accept(old);
		assert.strictEqual(calls.length, 0);
	});

	test('does not navigate on cancellation while handlers are pending', async () => {
		const cts = store.add(new CancellationTokenSource());
		pending = new DeferredPromise<readonly ILinkHandler[]>();
		const late = provider.getPicks(href, undefined, cts.token);
		cts.cancel();
		await pending.complete(handlers);
		assert.deepStrictEqual(await late, []);
		assert.strictEqual(calls.length, 0);
	});

	test('reports failure without trying another opener', async () => {
		handlers[1] = { ...handlers[1], open: async () => false };
		await accept((await getLinks())[0]);
		assert.strictEqual(notifications.length, 1);
		assert.strictEqual(calls.length, 0);
	});

	test('a missing integrated browser cannot silently select the external browser', async () => {
		handlers.pop();
		const result = await provider.getPicks(href);
		assert.ok(Array.isArray(result) && result.length === 1 && !result[0].accept);
		assert.strictEqual(calls.length, 0);
	});

	test('rejects invalid web addresses, file-like inputs, symbols, commands and other schemes before lookup', async () => {
		for (const filter of ['https://', 'http:///path', 'https://[invalid', 'https://a:b', 'https://a/b c', 'https://a\\b', 'ftp://example.edu', 'command://run', 'C:\\src\\main.cpp:12', 'example.edu', 'P1001', '@symbol', '>command', 'main.cpp:12']) {
			await provider.getPicks(filter);
		}
		assert.deepStrictEqual(queries, []);
	});

	test('keeps caller-managed file pickers and quick navigation out of link lookup', async () => {
		allowActiveGroupAccess = false;
		for (const options of [{ filter: () => true }, { handleAccept: () => { } }, { additionPicks: [] }]) {
			await provider.getPicks(href, options);
		}
		const picker = store.add(instantiationService.get(IQuickInputService).createQuickPick<IAnythingQuickPickItem>({ useSeparators: true }));
		picker.quickNavigate = { keybindings: [] };
		store.add(provider.provide(picker, CancellationToken.None));
		await provider.getPicks(href);
		assert.deepStrictEqual(queries, []);
	});

	test('rejects a cancelled, already displayed action and prevents duplicate acceptance', async () => {
		const cts = store.add(new CancellationTokenSource());
		const shown = await provider.getPicks(href, undefined, cts.token);
		assert.ok(shown && hasKey(shown, { items: true }) && shown.active);
		cts.cancel();
		await accept(shown.active);
		assert.strictEqual(calls.length, 0);
		const [item] = await getLinks();
		await Promise.all([accept(item), accept(item)]);
		assert.strictEqual(calls.length, 1);
	});

	test('does not reroute a side open after the source group closes', async () => {
		const [item] = await getLinks();
		sourceGroup = otherGroup;
		await accept(item, true);
		assert.strictEqual(calls.length, 0);
		assert.strictEqual(notifications.length, 1);
	});

	test('validates the chosen integrated browser once and consumes a denial before a fallback or a split', async () => {
		const opener = store.add(new OpenerService(instantiationService.get(ICodeEditorService), NullCommandService));
		instantiationService.stub(IOpenerService, opener);
		const service = store.add(instantiationService.createInstance(ExternalUriOpenerService));
		instantiationService.stub(IExternalUriOpenerService, service);
		provider = store.add(instantiationService.createInstance(TestAnythingQuickAccessProvider));
		const target = 'https://school.example.edu/a%2Fb?q=a%26b#part%23one';
		const events: unknown[] = [];
		let allowed = false;
		opener.setDefaultExternalOpener({ openExternal: async url => { events.push(['external', url]); return true; } });
		store.add(opener.registerValidator({ shouldOpen: async (resource, options) => { events.push(['validate', resource, !!options?.fromWorkspace]); return allowed; } }));
		store.add(service.registerExternalOpenerProvider({
			async *getOpeners() {
				yield {
					id: integrated, label: 'Browser', canOpen: async () => ExternalUriOpenerPriority.Option,
					openExternalUri: async (url, context) => { events.push(['integrated', url, context.viewColumn, context.sourceWindowId]); return true; }
				};
			}
		}));
		await configurationService.setUserConfiguration('workbench.externalUriOpeners', { '*': 'default' });
		const [first] = await getLinks(target);
		assert.deepStrictEqual(events, []);
		await accept(first, true);
		assert.deepStrictEqual(events, [['validate', target, false]]);
		allowed = true;
		await accept((await getLinks(target))[0], true);
		await accept((await getLinks(target))[1]);
		await configurationService.setUserConfiguration('workbench.externalUriOpeners', { '*': integrated });
		allowed = false;
		await opener.open(target, { fromWorkspace: true, allowContributedOpeners: true });
		assert.deepStrictEqual(events, [
			['validate', target, false],
			['validate', target, false], ['integrated', target, ViewColumn.Beside, 10],
			['validate', target, false], ['external', target],
			['validate', target, true]
		]);
	});
});
