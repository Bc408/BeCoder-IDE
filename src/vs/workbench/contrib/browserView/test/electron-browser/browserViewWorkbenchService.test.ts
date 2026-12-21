/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { BrowserViewStorageScope } from '../../../../../platform/browserView/common/browserView.js';
import { WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { SIDE_GROUP } from '../../../../services/editor/common/editorService.js';
import { BrowserViewModel } from '../../common/browserView.js';
import { BrowserViewWorkbenchService } from '../../electron-browser/browserViewWorkbenchService.js';

suite('F1 迁移宿主与真实会话', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('tab discovery excludes task-only views even when a user tab has the same URL', () => {
		const url = 'https://example.test/submit';
		const service = Object.assign(Object.create(BrowserViewWorkbenchService.prototype), {
			_known: new Map([['task', { url, isTaskOnly: true }], ['user', { url, isTaskOnly: false }]])
		}) as BrowserViewWorkbenchService;
		assert.deepStrictEqual([...service.getKnownBrowserViews().keys()], ['user']);
	});

	test('the latest placeholder wins when an older capture arrives after detachment', async () => {
		const first = new DeferredPromise<VSBuffer>();
		const current = VSBuffer.fromString('B');
		let count = 0;
		const model = Object.assign(Object.create(BrowserViewModel.prototype), {
			_visible: true, _url: 'https://example.test/a', _screenshotSequence: 0,
			browserViewService: { captureScreenshot: () => ++count === 1 ? first.p : Promise.resolve(current), setVisible: async () => { } },
		}) as BrowserViewModel;
		const late = model.captureScreenshot();
		await model.setVisible(false);
		await model.setVisible(true);
		await model.captureScreenshot();
		await first.complete(VSBuffer.fromString('A'));
		await late;
		assert.strictEqual(model.screenshot, current);
	});

	test('keeps the storage scope of trusted windows and forces ephemeral for untrusted folders', async () => {
		let state = WorkbenchState.EMPTY;
		let trusted = false;
		let storage = 'default';
		const service = Object.assign(Object.create(BrowserViewWorkbenchService.prototype), {
			workspaceContextService: { getWorkbenchState: () => state },
			workspaceTrustManagementService: { workspaceTrustInitialized: Promise.resolve(), isWorkspaceTrusted: () => trusted },
			configurationService: { getValue: () => storage },
		}) as BrowserViewWorkbenchService;
		assert.strictEqual(await service.resolveStorageScope(), BrowserViewStorageScope.Global);
		state = WorkbenchState.FOLDER;
		storage = BrowserViewStorageScope.Workspace;
		assert.strictEqual(await service.resolveStorageScope(), BrowserViewStorageScope.Ephemeral);
		trusted = true;
		assert.strictEqual(await service.resolveStorageScope(), BrowserViewStorageScope.Workspace);
	});

	test('opens a side tab beside the source window instead of the currently focused window', async () => {
		const source = { id: 2, windowId: mainWindow.vscodeWindowId, isLocked: false };
		const focused = { id: 1, windowId: -5, isLocked: false };
		let nextTo: unknown;
		const part = { activeGroup: source, groups: [source], supportsSplitting: true };
		const side = { id: 3, lock() { } };
		const service = Object.assign(Object.create(BrowserViewWorkbenchService.prototype), {
			configurationService: { getValue: () => undefined },
			editorGroupsService: {
				activeGroup: focused, groups: [focused, source], mainPart: part, getPart: () => part,
				findGroup: () => undefined, addGroup: (group: unknown) => { nextTo = group; return side; },
			},
		}) as BrowserViewWorkbenchService;
		assert.strictEqual(await service.getPreferredGroup(undefined, mainWindow.vscodeWindowId), source);
		assert.strictEqual(await service.getPreferredGroup(SIDE_GROUP, mainWindow.vscodeWindowId), side);
		assert.strictEqual(nextTo, source);
	});
});
