/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { IProgressService } from '../../../../../platform/progress/common/progress.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { testWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { Extensions, IViewsRegistry } from '../../../../common/views.js';
import { ExplorerViewletViewsContribution, VIEW_CONTAINER } from '../../browser/explorerViewlet.js';

suite('Files - Explorer startup views', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const registry = Registry.as<IViewsRegistry>(Extensions.ViewsRegistry);

	for (const folder of [false, true]) {
		test(`registers the ${folder ? 'folder' : 'empty'} view before workspace completion`, async () => {
			const previous = [...registry.getViews(VIEW_CONTAINER)];
			registry.deregisterViews(previous, VIEW_CONTAINER);
			const complete = new DeferredPromise<ReturnType<typeof testWorkspace>>();
			let workspace = folder ? testWorkspace(URI.file('/coding')) : testWorkspace();
			let progress: Promise<unknown> | undefined;
			const context = new class extends mock<IWorkspaceContextService>() {
				override getWorkspace() { return workspace; }
				override getWorkbenchState() { return workspace.folders.length ? WorkbenchState.FOLDER : WorkbenchState.EMPTY; }
				override getCompleteWorkspace() { return complete.p; }
				override readonly onDidChangeWorkbenchState = Event.None;
				override readonly onDidChangeWorkspaceFolders = Event.None;
			};
			const progressService = {
				withProgress: (_options, task) => progress = task({ report() { } })
			} as IProgressService;
			try {
				store.add(new ExplorerViewletViewsContribution(context, progressService));
				// The active sidebar must not see an empty Explorer and fall back to Search.
				assert.deepStrictEqual(registry.getViews(VIEW_CONTAINER).filter(view => !view.hideByDefault).map(view => view.id),
					[folder ? 'workbench.explorer.fileView' : 'workbench.explorer.emptyView']);
				// Workspace completion may discover folders after the initial empty state.
				workspace = testWorkspace(URI.file('/coding'));
				await complete.complete(workspace);
				await progress;
				assert.deepStrictEqual(registry.getViews(VIEW_CONTAINER).map(view => view.id).sort(),
					['workbench.explorer.fileView', 'workbench.explorer.openEditorsView']);
			} finally {
				await complete.complete(workspace);
				await progress;
				registry.deregisterViews([...registry.getViews(VIEW_CONTAINER)], VIEW_CONTAINER);
				registry.registerViews(previous, VIEW_CONTAINER);
			}
		});
	}
});
