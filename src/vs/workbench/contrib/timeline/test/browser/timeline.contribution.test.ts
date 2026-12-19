/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IListService } from '../../../../../platform/list/browser/listService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { TestEditorInput, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ITimelineService, TimelinePaneId } from '../../common/timeline.js';
import { TimelinePaneDescriptor } from '../../browser/timeline.contribution.js';
import { ViewContainerModel } from '../../../../services/views/common/viewContainerModel.js';
import { VIEW_CONTAINER } from '../../../files/browser/explorerViewlet.js';

suite('Open Timeline command', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('Timeline starts hidden and remembers each explicit visibility choice across restarts', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IContextKeyService, store.add(instantiationService.createInstance(ContextKeyService)));
		const reopen = () => {
			const model = store.add(instantiationService.createInstance(ViewContainerModel, VIEW_CONTAINER));
			model.add([{ viewDescriptor: new TimelinePaneDescriptor() }]);
			return model;
		};
		let model = reopen();
		const fresh = model.isVisible(TimelinePaneId);
		model.setVisible(TimelinePaneId, true);
		model.dispose();
		model = reopen();
		const reopenedAfterShow = model.isVisible(TimelinePaneId);
		model.setVisible(TimelinePaneId, false);
		model.dispose();
		assert.deepStrictEqual([fresh, reopenedAfterShow, reopen().isVisible(TimelinePaneId)], [false, true, false]);
	});

	async function runCommand(options: { argument?: URI; activeEditor?: string }): Promise<string[]> {
		const disposables = new DisposableStore();
		try {
			const calls: string[] = [];
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IListService, upcastPartial<IListService>({ lastFocusedList: undefined }));
			instantiationService.stub(IEditorService, upcastPartial<IEditorService>({
				activeEditor: options.activeEditor ? disposables.add(new TestEditorInput(URI.file(options.activeEditor), 'testEditor')) : undefined,
			}));
			instantiationService.stub(IViewsService, upcastPartial<IViewsService>({
				openView: async id => { calls.push(`openView ${id}`); return null; },
			}));
			instantiationService.stub(ITimelineService, upcastPartial<ITimelineService>({
				setUri: async uri => { calls.push(`setUri ${uri?.path}`); },
			}));

			await instantiationService.invokeFunction(CommandsRegistry.getCommand('files.openTimeline')!.handler, options.argument);
			return calls;
		} finally {
			disposables.dispose();
		}
	}

	test('resolves the resource from the argument or the active editor', async () => {
		assert.deepStrictEqual({
			argument: await runCommand({ argument: URI.file('/workspace/argument.txt'), activeEditor: '/workspace/active.txt' }),
			activeEditor: await runCommand({ activeEditor: '/workspace/active.txt' }),
			noResource: await runCommand({}),
		}, {
			argument: ['setUri /workspace/argument.txt'],
			activeEditor: ['setUri /workspace/active.txt'],
			noResource: [`openView ${TimelinePaneId}`],
		});
	});
});
