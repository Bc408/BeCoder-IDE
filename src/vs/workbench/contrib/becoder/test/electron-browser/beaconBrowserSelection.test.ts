/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IBrowserSelectionMenu, IBrowserSelectionRequest, IBrowserViewService } from '../../../../../platform/browserView/common/browserView.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { BrowserEditorInput } from '../../../browserView/common/browserEditorInput.js';
import { IBrowserViewModel } from '../../../browserView/common/browserView.js';
import { BeaconBrowserSelection } from '../../electron-browser/beaconBrowserSelection.js';

suite('Beacon browser selection', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const quote = { windowId: 7, viewId: 'tab', id: 'capture', action: 'quote' } as const;
	const captured = { viewId: 'tab', text: 'native selection', revision: 4 };

	function fixture(isTaskOnly = false) {
		const menu = store.add(new Emitter<IBrowserSelectionMenu>());
		const visibility = store.add(new Emitter<{ visible: boolean }>());
		const resolved: unknown[] = [];
		let delegate: IContextMenuDelegate;
		const menus = upcastPartial<IContextMenuService>({ showContextMenu: value => { delegate = value as IContextMenuDelegate; } });
		const request = store.add(new Emitter<IBrowserSelectionRequest>());
		const invalid = store.add(new Emitter<{ windowId: number; id: string }>());
		const changed = store.add(new Emitter<string>());
		const model = upcastPartial<IBrowserViewModel>({
			id: 'tab', owner: { mainWindowId: 7 }, url: 'https://example.org', loading: false, visible: true,
			onWillNavigate: changed.event, onDidNavigate: Event.None, onWillDispose: Event.None, onDidClose: Event.None,
			onDidChangeVisibility: visibility.event, onDidChangeLoadingState: Event.None, onDidChangeTitle: Event.None, onDidChangeFavicon: Event.None, dispose() { }
		});
		const input = store.add(new BrowserEditorInput({ id: model.id, isTaskOnly }, async () => model, {} as never, {} as never, {} as never));
		const visible = [input];
		const editors = upcastPartial<IEditorService>({ visibleEditors: visible, onDidVisibleEditorsChange: Event.None });
		const taken: unknown[] = [], released: unknown[] = [], calls: unknown[] = [];
		const response = new DeferredPromise<typeof captured>();
		const browsers = upcastPartial<IBrowserViewService>({
			onDynamicDidRequestBrowserSelectionMenu: () => menu.event,
			resolveBrowserSelectionMenu: async (...args) => { resolved.push(args); },
			onDynamicDidRequestBrowserSelection: owner => { assert.deepStrictEqual(owner, { windowId: 7, viewId: 'tab' }); return request.event; },
			onDynamicDidInvalidateBrowserSelection: windowId => { assert.strictEqual(windowId, 7); return invalid.event; },
			takeBrowserSelection: async (...args) => { taken.push(args); return response.p; },
			releaseBrowserSelection: async (...args) => { released.push(args); }
		});
		const finish = new DeferredPromise<void>();
		const commands = upcastPartial<ICommandService>({ executeCommand: async <R>(name: string, ...args: unknown[]): Promise<R | undefined> => {
			calls.push([name, ...args]);
			if (name === '_becoder.beacon.auxiliary') { return 51 as R; }
			if (name === '_becoder.beacon.browserSelection') { await finish.p; }
			return undefined;
		} });
		const bridge = store.add(new BeaconBrowserSelection(7, browsers, editors, commands, menus));
		const show = (id: string) => {
			menu.fire({ windowId: 7, viewId: model.id, id, x: 40, y: 80 });
			return delegate;
		};
		const setVisible = (visible: boolean) => {
			Object.assign(model, { visible });
			visibility.fire({ visible });
		};
		return { request, invalid, changed, input, model, taken, released, calls, response, finish, bridge, show, setVisible, resolved, menu };
	}

	test('read-only menu restores the same view before dispatching exactly once', async () => {
		const f = fixture(); f.input.model = f.model;
		const menu = f.show('selection');
		const actions = menu.getActions();
		assert.deepStrictEqual(actions.map(a => a.id), [
			'becoder.browser.quote', 'becoder.browser.translate', 'vs.actions.separator',
			'editor.action.clipboardCutAction', 'editor.action.clipboardCopyAction', 'editor.action.clipboardPasteAction'
		]);
		assert.deepStrictEqual(actions.slice(3, 6).map(a => a.enabled), [false, true, false]);
		f.setVisible(false);
		menu.onHide?.(false);
		await actions[1].run();
		assert.deepStrictEqual(f.resolved, []);
		f.setVisible(true);
		await actions[0].run();
		assert.deepStrictEqual(f.resolved, [[{ windowId: 7, viewId: 'tab' }, 'selection', 'translate']]);
		assert.deepStrictEqual(f.calls, []);
	});

	test('dismissal, navigation during occlusion, replacement and disposal retire menu handles', async () => {
		const f = fixture(); f.input.model = f.model;
		const cancelled = f.show('cancel');
		cancelled.onHide?.(true);
		await cancelled.getActions()[0].run();
		const stale = f.show('navigation');
		f.setVisible(false);
		await stale.getActions()[0].run();
		f.changed.fire(f.model.url);
		f.setVisible(true);
		const old = f.show('old');
		const last = f.show('close');
		await old.getActions()[4].run();
		f.input.dispose();
		await last.getActions()[0].run();
		assert.deepStrictEqual(f.resolved, ['cancel', 'navigation', 'old', 'close'].map(id => [{ windowId: 7, viewId: 'tab' }, id, undefined]));
		assert.strictEqual(f.menu.hasListeners(), false);
		assert.deepStrictEqual(f.calls, []);
	});

	test('first quote while restoring: only id crosses cold activation; take exactly once', async () => {
		const f = fixture();
		assert.strictEqual(f.request.hasListeners(), false);
		f.input.model = f.model;
		f.request.fire(quote);
		await Promise.resolve();
		assert.deepStrictEqual(f.calls, [['_becoder.beacon.auxiliary', { type: 'intent' }], ['_becoder.beacon.browserSelection', 'capture']]);
		assert.deepStrictEqual(f.taken, []);
		assert.strictEqual(await f.bridge.take({ ...quote, text: 'forged' }), undefined);
		const first = f.bridge.take(quote.id);
		assert.strictEqual(await f.bridge.take(quote.id), undefined);
		await f.response.complete(captured);
		assert.deepStrictEqual(await first, { action: 'quote', text: captured.text, intent: 51 });
		assert.deepStrictEqual(f.taken, [[7, quote.id]]);
		await f.bridge.release(quote.id);
		await f.finish.complete();
		assert.deepStrictEqual(f.released, [[7, quote.id]]);
	});

	test('task-only, foreign window, mismatched view and unknown action cannot dispatch', () => {
		const task = fixture(true); task.input.model = task.model;
		assert.strictEqual(task.request.hasListeners(), false);
		const f = fixture(); f.input.model = f.model;
		f.request.fire({ ...quote, windowId: 9 });
		f.request.fire({ ...quote, viewId: 'other' });
		f.request.fire({ ...quote, action: 'send' } as never);
		assert.deepStrictEqual(f.calls, []);
	});

	test('invalidation during activation and during take drops stale text, including same-URL reload', async () => {
		const f = fixture(); f.input.model = f.model;
		f.request.fire(quote);
		f.invalid.fire({ windowId: 7, id: quote.id });
		await Promise.resolve();
		assert.strictEqual(await f.bridge.take(quote.id), undefined);
		assert.strictEqual(f.calls.length, 1);
		f.request.fire({ ...quote, id: 'second' });
		await Promise.resolve();
		const pending = f.bridge.take('second');
		f.changed.fire(f.model.url);
		await f.response.complete(captured);
		assert.strictEqual(await pending, undefined);
		await f.finish.complete();
	});

	test('invalidate the claimed id during draft restore; never forward URL, view id or version', async () => {
		const f = fixture(); f.input.model = f.model;
		f.request.fire({ ...quote, action: 'translate' });
		await Promise.resolve();
		await f.response.complete(captured);
		assert.deepStrictEqual(await f.bridge.take(quote.id), { text: captured.text, action: 'translate', intent: 51 });
		f.invalid.fire({ windowId: 8, id: quote.id });
		assert.strictEqual(f.calls.length, 2);
		f.invalid.fire({ windowId: 7, id: quote.id });
		assert.deepStrictEqual(f.calls[2], ['_becoder.beacon.invalidateBrowserSelection', quote.id]);
		await f.finish.complete();
		assert.strictEqual(await f.bridge.take(quote.id), undefined);
	});
});
