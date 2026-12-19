/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { BrowserViewCommandId } from '../../../../../platform/browserView/common/browserView.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { GroupDirection } from '../../../../services/editor/common/editorGroupsService.js';
import { createEditorPart, registerTestEditor, TestEditorInput, workbenchInstantiationService } from '../../workbenchTestServices.js';
import { isCurrentEditorGroup } from '../../../../browser/parts/editor/multiEditorTabsControl.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

suite('MultiEditorTabsControl', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('the BeCoder New Tab button stays outside the indexed tabs and targets its own group', async () => {
		const service = workbenchInstantiationService(undefined, store);
		const commands: unknown[][] = [];
		service.stub(ICommandService, {
			_serviceBrand: undefined,
			onWillExecuteCommand: Event.None,
			onDidExecuteCommand: Event.None,
			async executeCommand<R>(id: string, ...args: unknown[]): Promise<R | undefined> {
				if (id === BrowserViewCommandId.NewTab) {
					commands.push([id, ...args]);
				}
				return undefined;
			}
		});
		const id = 'test.becoder.newTab';
		store.add(registerTestEditor(id, [new SyncDescriptor(TestEditorInput)]));
		const part = await createEditorPart(service, store.add(new DisposableStore()));
		const source = part.activeGroup;
		await source.openEditor(store.add(new TestEditorInput(URI.file('/tabs/file.ts'), id)), { pinned: true });
		const other = part.addGroup(source, GroupDirection.RIGHT);
		part.activateGroup(other);
		const button = source.element.querySelector<HTMLButtonElement>('.tabs-and-actions-container > .tabs-bar-new-tab');
		assert.ok(button);
		const tabs = source.element.querySelector<HTMLElement>('.tabs-container');
		assert.ok(tabs);
		assert.strictEqual(tabs.children.length, 1);
		assert.ok(tabs.querySelector('.tab > .tab-divider[aria-hidden="true"]'));
		button.click();
		assert.strictEqual(part.activeGroup, source);
		part.removeGroup(source);
		button.click();
		assert.deepStrictEqual(commands, [[BrowserViewCommandId.NewTab, undefined, source.id]]);
	});

	test('only opens a New Tab for a registered editor group', () => {
		const remainingGroup = { id: 1 };
		const removedGroup = { id: 2 };
		const groups = new Map([[remainingGroup.id, remainingGroup]]);
		const groupsView = { getGroup: (id: number) => groups.get(id) };

		assert.strictEqual(isCurrentEditorGroup(groupsView, remainingGroup), true);
		assert.strictEqual(isCurrentEditorGroup(groupsView, removedGroup), false);
	});
});
