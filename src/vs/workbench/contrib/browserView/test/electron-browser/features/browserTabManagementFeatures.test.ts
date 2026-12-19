/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { MenuId, MenuRegistry, isIMenuItem } from '../../../../../../platform/actions/common/actions.js';
import { BrowserViewCommandId, BrowserViewStorageScope, IBrowserViewCreateOptions, IBrowserViewState } from '../../../../../../platform/browserView/common/browserView.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { Context } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IEditorOptions } from '../../../../../../platform/editor/common/editor.js';
import { BrowserEditorInput } from '../../../common/browserEditorInput.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { BrowserViewWorkbenchService } from '../../../electron-browser/browserViewWorkbenchService.js';
import { IBrowserViewModel, IBrowserViewWorkbenchService } from '../../../common/browserView.js';
import { EditorInput } from '../../../../../common/editor/editorInput.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import '../../../electron-browser/features/browserTabManagementFeatures.js';

suite('F2 复制标签和隔离设备模拟', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function fixture(scope = BrowserViewStorageScope.Ephemeral, url = 'https://example.test:8080/a%20b?x=%2F#anchor') {
		const instantiation = workbenchInstantiationService(undefined, store);
		const invalidated = store.add(new Emitter<void>());
		const known = new Map<string, BrowserEditorInput>();
		const inputs: IBrowserViewCreateOptions[] = [];
		const destroyed: string[] = [];
		const opened: { id: string; options?: IEditorOptions; group?: number }[] = [];
		const warnings: string[] = [];
		const makeInput = (id: string) => store.add(instantiation.createInstance(BrowserEditorInput, { id }, async () => { throw new Error('Must not trigger lazy resolution'); }));
		const source = makeInput('source');
		known.set(source.id, source);
		source.model = upcastPartial<IBrowserViewModel>({
			id: source.id, url, owner: { mainWindowId: 1 }, storageScope: scope, title: 'Original', favicon: 'icon',
			onDidChangeTitle: Event.None, onDidChangeFavicon: Event.None, onDidChangeLoadingState: Event.None,
			onWillNavigate: Event.None, onDidNavigate: Event.None, onWillDispose: Event.None, onDidClose: Event.None,
			dispose() { },
		});
		const native = {
			getOrCreateBrowserView: async (_id: string, options: IBrowserViewCreateOptions) => {
				inputs.push(options);
				return upcastPartial<IBrowserViewState>({ storageScope: scope });
			},
			destroyBrowserView: async (id: string) => { destroyed.push(id); },
		};
		const service = Object.assign(Object.create(BrowserViewWorkbenchService.prototype), {
			_known: known, _mainWindowId: 1, _browserViewService: native, onDidChangeStorageScope: invalidated.event,
			resolveStorageScope: async () => BrowserViewStorageScope.Global,
			_createModel: (id: string) => { known.set(id, makeInput(id)); },
		}) as BrowserViewWorkbenchService;
		instantiation.stub(IBrowserViewWorkbenchService, service);
		instantiation.stub(INotificationService, 'warn', (message: string) => warnings.push(message));
		const group = new class extends mock<IEditorGroup>() {
			override readonly id = 7;
			override get selectedEditors() { return []; }
			override getEditorByIndex(index: number) { return index === 2 ? source : undefined; }
			override getIndexOfEditor(editor: EditorInput) { return editor === source ? 2 : -1; }
		};
		instantiation.stub(IEditorGroupsService, new class extends mock<IEditorGroupsService>() {
			override get activeGroup(): IEditorGroup { throw new Error('Never fall back to the active group'); }
			override getGroup(id: number) { return id === group.id ? group : undefined; }
		});
		instantiation.stub(IEditorService, 'openEditor', async (editor: BrowserEditorInput, options?: IEditorOptions, group?: number) => {
			opened.push({ id: editor.id, options, group });
			return {};
		});
		const run = (resource = source.resource) => instantiation.invokeFunction(accessor => {
			const duplicate = CommandsRegistry.getCommand(BrowserViewCommandId.DuplicateTab);
			assert.ok(duplicate);
			return duplicate.handler(accessor, resource, { groupId: 7, editorIndex: 2 });
		});
		return { run, invalidated, known, native, inputs, opened, destroyed, warnings, source };
	}

	test('the clicked inactive tab stays open and only its committed location reaches the fresh ephemeral view', async () => {
		const f = fixture();
		await f.run();
		assert.deepStrictEqual(f.inputs, [{ owner: { mainWindowId: 1 }, duplicateFrom: 'source', sessionOptions: { scope: BrowserViewStorageScope.Ephemeral }, initialState: { url: f.source.url } }]);
		assert.strictEqual(f.opened.length, 1);
		assert.notStrictEqual(f.opened[0].id, f.source.id);
		assert.deepStrictEqual(f.opened[0].options, { pinned: true, index: 3 });
		assert.strictEqual(f.opened[0].group, 7);
		assert.strictEqual(f.known.get('source'), f.source);
	});

	test('a home tab duplicates as a fresh home without navigation metadata', async () => {
		const f = fixture(BrowserViewStorageScope.Global, 'about:blank');
		await f.run();
		assert.deepStrictEqual(f.inputs[0].initialState, { url: 'about:blank' });
		assert.strictEqual(f.opened.length, 1);
	});

	test('stale resources and conflicting persistent scopes cannot create tabs', async () => {
		const f = fixture(BrowserViewStorageScope.Workspace);
		await f.run(URI.file('/source'));
		await f.run();
		assert.deepStrictEqual([f.opened.length, f.inputs.length, f.warnings.length], [0, 0, 2]);
	});

	test('a context change during native creation discards the orphan before opening', async () => {
		const f = fixture();
		const created = new DeferredPromise<IBrowserViewState>();
		const started = new DeferredPromise<void>();
		f.native.getOrCreateBrowserView = async () => { await started.complete(); return created.p; };
		const running = f.run();
		await started.p;
		f.invalidated.fire();
		await created.complete(upcastPartial<IBrowserViewState>({ storageScope: BrowserViewStorageScope.Ephemeral }));
		await running;
		assert.deepStrictEqual([f.opened.length, f.destroyed.length, f.known.size, f.warnings.length], [0, 1, 1, 1]);
	});

	test('only the clicked single browser resource has a Duplicate Tab menu entry', () => {
		const entries = MenuRegistry.getMenuItems(MenuId.EditorTitleContext).filter(item => isIMenuItem(item) && item.command.id === BrowserViewCommandId.DuplicateTab);
		assert.strictEqual(entries.length, 1);
		const context = new Context(1, null);
		const source = fixture().source;
		context.setValue('resourceScheme', source.resource.scheme);
		assert.strictEqual(entries[0].when?.evaluate(context), true);
		context.setValue('multipleEditorsSelectedInGroup', true);
		assert.strictEqual(entries[0].when?.evaluate(context), false);
		context.setValue('multipleEditorsSelectedInGroup', false);
		context.setValue('resourceScheme', 'file');
		assert.strictEqual(entries[0].when?.evaluate(context), false);
	});
});
