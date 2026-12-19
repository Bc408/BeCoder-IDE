/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createStubInstance, restore, stub } from 'sinon';
import { timeout } from '../../../../../../base/common/async.js';
import { Event } from '../../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { BrowserViewCommandId } from '../../../../../../platform/browserView/common/browserView.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { IPreferencesService } from '../../../../../services/preferences/common/preferences.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { IBrowserViewModel, IBrowserViewWorkbenchService } from '../../../common/browserView.js';
import { BrowserEditor } from '../../../electron-browser/browserEditor.js';
import { BrowserNavigationFeatures } from '../../../electron-browser/features/browserNavigationFeatures.js';
import '../../../electron-browser/features/browserTabManagementFeatures.js';

suite('Browser Navigation Focus', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => restore());

	test('an obscured native page cannot regain focus through a delayed navbar callback', async () => {
		const instantiation = workbenchInstantiationService(undefined, store);
		instantiation.stub(IPreferencesService, upcastPartial<IPreferencesService>({}));
		let attempts = 0;
		const editor = upcastPartial<BrowserEditor>({
			onDidChangeModel: Event.None,
			model: upcastPartial<IBrowserViewModel>({ url: 'https://example.test', visible: false }),
			ensureBrowserFocus: () => { attempts++; },
		});
		const feature = store.add(instantiation.createInstance(BrowserNavigationFeatures, editor));
		assert.strictEqual(feature.tryFocus(), false);
		await timeout(0);
		assert.strictEqual(attempts, 0);
	});

	test('new-tab and website opens preserve local home search without requesting the URL picker', async () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IPreferencesService, upcastPartial<IPreferencesService>({}));
		const editor = upcastPartial<BrowserEditor>({
			onDidChangeModel: Event.None,
		});
		const feature = store.add(instantiationService.createInstance(BrowserNavigationFeatures, editor));
		const openUrlPicker = stub(feature, 'openUrlPicker');
		const pane = createStubInstance(BrowserEditor);
		pane.getContribution.returns(feature);
		instantiationService.stub(IEditorService, 'openEditor', async () => pane);
		instantiationService.stub(IBrowserViewWorkbenchService, upcastPartial<IBrowserViewWorkbenchService>({
			getPreferredGroup: async () => undefined,
		}));

		const results = [];
		for (const [command, url] of [
			[BrowserViewCommandId.NewTab, undefined],
			[BrowserViewCommandId.Open, undefined],
			[BrowserViewCommandId.Open, 'https://example.com'],
			[BrowserViewCommandId.Open, 'about:blank'],
		] as const) {
			openUrlPicker.resetHistory();
			await instantiationService.invokeFunction(CommandsRegistry.getCommand(command)!.handler, url);
			results.push(openUrlPicker.callCount);
		}
		assert.deepStrictEqual(results, [0, 0, 0, 0]);
	});
});
