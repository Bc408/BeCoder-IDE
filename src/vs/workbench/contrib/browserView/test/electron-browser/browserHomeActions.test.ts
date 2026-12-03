/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IBrowserViewModel, IBrowserViewWorkbenchService } from '../../common/browserView.js';
import { BrowserEditorInput, BrowserEditorSerializer } from '../../common/browserEditorInput.js';
import { BrowserViewCommandId } from '../../../../../platform/browserView/common/browserView.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import '../../electron-browser/features/browserTabManagementFeatures.js';
import '../../../welcomeGettingStarted/browser/gettingStarted.contribution.js';
import { BrowserEditor } from '../../electron-browser/browserEditor.js';
import { StartupPageRunnerContribution } from '../../../welcomeGettingStarted/browser/startupPage.js';
import { BrowserViewWorkbenchService } from '../../electron-browser/browserViewWorkbenchService.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { EditorExtensions, IEditorFactoryRegistry } from '../../../../common/editor.js';
import { WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { StartupKind } from '../../../../services/lifecycle/common/lifecycle.js';

suite('Browser homepage actions', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('closing a lazy input drops and disposes its late model', async () => {
		const result = new DeferredPromise<IBrowserViewModel>();
		let disposed = 0;
		const model = { dispose: () => disposed++ } as unknown as IBrowserViewModel;
		const input = disposables.add(new BrowserEditorInput({ id: 'late-home' }, () => result.p, {} as IThemeService, {} as IInstantiationService, {} as ITelemetryService));
		const resolving = input.resolve();
		input.dispose(); await result.complete(model);
		await assert.rejects(resolving);
		assert.strictEqual(input.model, undefined);
		assert.strictEqual(disposed, 1);
	});

	test('a failed lazy input can retry model creation', async () => {
		let calls = 0;
		const model = { dispose() { } } as unknown as IBrowserViewModel;
		const input = disposables.add(new BrowserEditorInput({ id: 'retry-home' }, async () => { if (++calls === 1) { throw new Error('transient'); } return model; }, {} as IThemeService, {} as IInstantiationService, {} as ITelemetryService));
		await assert.rejects(input.resolve(), /transient/);
		assert.strictEqual(await input.resolve(), model);
		assert.strictEqual(calls, 2);
	});

	test('closing during native creation does not recreate the input and destroys only its native view', async () => {
		const result = new DeferredPromise<never>();
		const known = new Map<string, BrowserEditorInput>(), destroyed: string[] = [];
		let modelCreations = 0;
		const service = Object.assign(Object.create(BrowserViewWorkbenchService.prototype), {
			_known: known, _mainWindowId: 1, _onDidChangeBrowserViews: { fire() { } },
			resolveStorageScope: async () => 'global',
			_browserViewService: { getOrCreateBrowserView: () => result.p, destroyBrowserView: async (id: string) => { destroyed.push(id); } },
			instantiationService: {
				createInstance: (ctor: unknown, options: { id: string }, resolve: () => Promise<IBrowserViewModel>) => {
					if (ctor !== BrowserEditorInput) { modelCreations++; throw new Error('closed input must not create a model'); }
					return disposables.add(new BrowserEditorInput(options, resolve, {} as IThemeService, {} as IInstantiationService, {} as ITelemetryService));
				}
			}
		}) as BrowserViewWorkbenchService;
		const input = service.getOrCreateLazy('closed-native');
		const resolving = input.resolve(); await Promise.resolve();
		input.dispose(); await result.complete({} as never);
		await assert.rejects(resolving);
		assert.strictEqual(known.size, 0); assert.strictEqual(modelCreations, 0);
		assert.deepStrictEqual(destroyed, ['closed-native']);
	});

	function fixture(openComplete?: Promise<void>) {
		const opened: { input: unknown; options: unknown; group: unknown }[] = [];
		const groups = [{ id: 1, editors: [] as BrowserEditorInput[] }, { id: 2, editors: [] as BrowserEditorInput[] }];
		let preferredCalls = 0;
		let preferredGroup: number | undefined = 9;
		const services = new ServiceCollection();
		services.set(IEditorService, { openEditor: async (input: unknown, options: unknown, group: unknown) => { opened.push({ input, options, group }); await openComplete; } } as unknown as IEditorService);
		services.set(IEditorGroupsService, { getGroups: () => groups, getGroup: (id: number) => groups.find(group => group.id === id) } as unknown as IEditorGroupsService);
		services.set(IBrowserViewWorkbenchService, { getPreferredGroup: async () => { preferredCalls++; return preferredGroup; }, getKnownBrowserViews: () => new Map() } as unknown as IBrowserViewWorkbenchService);
		services.set(ITelemetryService, { publicLog2: () => undefined } as unknown as ITelemetryService);
		const accessor = { get: (id: Parameters<ServiceCollection['get']>[0]) => services.get(id) } as ServicesAccessor;
		services.set(ICommandService, { executeCommand: (id: string, ...args: unknown[]) => CommandsRegistry.getCommand(id)!.handler(accessor, ...args) } as ICommandService);
		const input = (id: string, url: string) => disposables.add(new BrowserEditorInput({ id, url }, async () => { throw new Error('Home action must not resolve a page'); }, {} as IThemeService, {} as IInstantiationService, {} as ITelemetryService));
		return {
			opened, groups, input,
			get preferredCalls() { return preferredCalls; },
			set preferredGroup(value: number | undefined) { preferredGroup = value; },
			run: async (id: string, ...args: unknown[]) => {
				const command = CommandsRegistry.getCommand(id);
				assert.ok(command, `Missing homepage command ${id}`);
				await command.handler(accessor, ...args);
			}
		};
	}

	test('application home focuses an open homepage in its existing group', async () => {
		const f = fixture();
		const page = f.input('home', 'about:blank');
		f.groups[1].editors.push(page);
		await f.run('workbench.action.browser.home');
		assert.deepStrictEqual(f.opened, [{ input: page, options: { pinned: true }, group: 2 }]);
		assert.strictEqual(f.preferredCalls, 0);
	});

	test('application home creates a fresh browser instead of navigating a website', async () => {
		const f = fixture();
		const website = f.input('site', 'https://atcoder.jp/login');
		f.groups[0].editors.push(website);
		await f.run('workbench.action.browser.home');
		assert.strictEqual(website.url, 'https://atcoder.jp/login');
		assert.strictEqual(f.opened.length, 1);
		assert.strictEqual(f.preferredCalls, 1);
	});

	test('application home does not reuse a homepage with a pending website navigation', async () => {
		const f = fixture();
		const page = f.input('leaving-home', 'about:blank');
		const willNavigate = disposables.add(new Emitter<string>());
		page.model = {
			dispose: () => undefined,
			url: 'about:blank', loading: false,
			onWillNavigate: willNavigate.event,
			onWillDispose: Event.None, onDidClose: Event.None,
			onDidChangeTitle: Event.None, onDidChangeFavicon: Event.None,
			onDidChangeLoadingState: Event.None, onDidNavigate: Event.None,
		} as unknown as IBrowserViewModel;
		f.groups[0].editors.push(page);
		willNavigate.fire('https://example.com/slow');
		await f.run('workbench.action.browser.home');
		assert.notStrictEqual(f.opened[0].input, page);
		assert.strictEqual(f.preferredCalls, 1);
	});

	test('homepage title and description do not retain website metadata', () => {
		const f = fixture();
		const page = f.input('home-label', 'about:blank');
		assert.strictEqual(page.getTitle(), page.getName());
		assert.strictEqual(page.getDescription(), undefined);
	});

	test('new tab always creates distinct browser resources in a requested current group', async () => {
		const f = fixture();
		await f.run(BrowserViewCommandId.NewTab, undefined, 2);
		await f.run(BrowserViewCommandId.NewTab, undefined, 2);
		const resources = f.opened.map(entry => (entry.input as { resource: { toString(): string } }).resource.toString());
		assert.notStrictEqual(resources[0], resources[1]);
		assert.deepStrictEqual(f.opened.map(entry => entry.options), [2, 2]);
		assert.strictEqual(f.preferredCalls, 0);
	});

	test('repeated application-home clicks share only the current opening operation', async () => {
		const complete = new DeferredPromise<void>();
		const f = fixture(complete.p);
		const opening = f.run('workbench.action.browser.home');
		const repeated = f.run('workbench.action.browser.home');
		await Promise.resolve();
		assert.strictEqual(f.opened.length, 1);
		complete.complete();
		await Promise.all([opening, repeated]);
		await f.run('workbench.action.browser.home');
		assert.strictEqual(f.opened.length, 2);
	});

	test('new tab does not reroute a removed originating group', async () => {
		const f = fixture();
		await f.run(BrowserViewCommandId.NewTab, undefined, 42);
		assert.strictEqual(f.opened.length, 0);
		assert.strictEqual(f.preferredCalls, 0);
	});

	test('new tab preserves the native default placement when no group is preferred', async () => {
		const f = fixture();
		f.preferredGroup = undefined;
		await f.run(BrowserViewCommandId.NewTab);
		assert.strictEqual(f.opened.length, 1);
		assert.strictEqual(f.opened[0].options, undefined);
	});

	test('Help Welcome opens the native homepage', async () => {
		const f = fixture();
		await f.run('workbench.action.openWelcomePage');
		assert.strictEqual(f.opened.length, 1);
	});

	test('obsolete homepage commands and serializers are not registered', () => {
		assert.strictEqual(CommandsRegistry.getCommand('becoder.action.openNewTab'), undefined);
		const registry = Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory);
		for (const typeId of ['workbench.editors.gettingStartedInput', 'workbench.editor.beCoderNewTab']) {
			// Registration checks both pending constructors and instantiated serializers.
			assert.doesNotThrow(() => registry.registerEditorSerializer(typeId, BrowserEditorSerializer).dispose());
		}
	});

	test('native browser tabs round trip their identity and URL without resolving a model', () => {
		const f = fixture();
		const serializer = new BrowserEditorSerializer();
		const instantiationService = {
			invokeFunction: (fn: (accessor: ServicesAccessor) => BrowserEditorInput) => fn({ get: () => ({ getOrCreateLazy: (id: string, state: { url: string }) => f.input(id, state.url) }) } as unknown as ServicesAccessor)
		} as IInstantiationService;
		for (const url of ['about:blank', 'https://www.luogu.com.cn/']) {
			const input = f.input(`restore-${url}`, url);
			const restored = serializer.deserialize(instantiationService, serializer.serialize(input)!);
			assert.ok(restored instanceof BrowserEditorInput);
			assert.strictEqual(restored.id, input.id);
			assert.strictEqual(restored.url, url);
			assert.strictEqual(restored.model, undefined);
		}
	});

	test('browser toolbar home navigates the current model without opening another editor', async () => {
		const f = fixture();
		const navigated: string[] = [];
		const browser = Object.create(BrowserEditor.prototype) as BrowserEditor;
		Object.defineProperty(browser, 'model', { value: { url: 'https://www.luogu.com.cn/', loadURL: async (url: string) => { navigated.push(url); } } });
		await f.run('workbench.action.browser.goHome', browser);
		assert.deepStrictEqual(navigated, ['about:blank']);
		assert.strictEqual(f.opened.length, 0);
	});

	test('current startup setting controls the homepage even when an obsolete flag disables Welcome', async () => {
		const opened: string[] = [];
		const contribution = Object.assign(Object.create(StartupPageRunnerContribution.prototype) as { run(): Promise<void> }, {
			configurationService: { inspect: (key: string) => ({ value: key === 'workbench.startupEditor' ? 'welcomePage' : false }) },
			contextService: { getWorkbenchState: () => WorkbenchState.EMPTY },
			environmentService: {},
			lifecycleService: { when: async () => undefined, startupKind: StartupKind.NewWindow },
			layoutService: { hasFocus: () => true },
			productService: {},
			editorService: {},
			contextKeyService: { getContextKeyValue: () => false },
			commandService: { executeCommand: async (id: string) => { opened.push(id); } }
		});
		await contribution.run();
		assert.deepStrictEqual(opened, ['workbench.action.browser.home']);
	});
});
