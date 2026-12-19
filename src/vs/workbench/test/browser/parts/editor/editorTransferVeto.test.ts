/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getEditorsTransferVeto, NEW_WINDOW_TARGET, transferToNewWindow } from '../../../../browser/parts/editor/editorTransferVeto.js';
import { EditorInputCapabilities } from '../../../../common/editor.js';
import { IAuxiliaryEditorPart, IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { TestEditorInput } from '../../workbenchTestServices.js';

suite('Editor transfer veto', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function input(capabilities: EditorInputCapabilities, refuseMove = false) {
		return store.add(new class extends TestEditorInput {
			override get capabilities() { return capabilities; }
			override canMove() { return refuseMove ? 'no move' : true as const; }
		}(URI.file('/transfer.txt'), 'test.transfer'));
	}

	function windowPart(empty: boolean, closed: () => void) {
		const group = new class extends mock<IEditorGroup>() {
			override readonly id = 2;
			override readonly isEmpty = empty;
		}();
		return new class extends mock<IAuxiliaryEditorPart>() {
			override readonly activeGroup = group;
			override readonly groups = [group];
			override readonly onWillClose = Event.None;
			override close() { closed(); return true; }
		}();
	}

	test('a restricted editor in a batch blocks a window before creation, even for a copy', async () => {
		const restricted = input(EditorInputCapabilities.NoNewWindow);
		const editors = [input(EditorInputCapabilities.None), restricted];
		assert.strictEqual(getEditorsTransferVeto(editors, 1, 2, { copy: true }), undefined);
		assert.strictEqual(getEditorsTransferVeto(editors, 1, 2, { copy: true, acrossWindows: true })?.editor, restricted);
		const rejected: TestEditorInput[] = [];
		const part = await transferToNewWindow({
			getVeto: target => getEditorsTransferVeto(editors, 1, target, { copy: true }),
			showVeto: veto => { assert.strictEqual(veto.editor, restricted); rejected.push(restricted); },
			isSourceAlive: () => true,
			createPart: async () => assert.fail('must not create a window'),
			transfer: () => assert.fail('must not move a partial selection')
		});
		assert.strictEqual(part, undefined);
		assert.strictEqual(rejected.length, 1);
	});

	test('only ordinary copies can skip a move veto', () => {
		const ordinary = input(EditorInputCapabilities.None, true);
		const singleton = input(EditorInputCapabilities.Singleton, true);
		assert.strictEqual(getEditorsTransferVeto([ordinary], 1, 2, { copy: true }), undefined);
		assert.strictEqual(getEditorsTransferVeto([ordinary, singleton], 1, 2, { copy: true })?.editor, singleton);
	});

	test('a stale source or late veto closes only a still-empty window', async () => {
		for (const stale of [true, false]) {
			for (const empty of [true, false]) {
				let alive = true;
				const actions: string[] = [];
				const editor = input(EditorInputCapabilities.None, true);
				const part = await transferToNewWindow({
					getVeto: target => target === NEW_WINDOW_TARGET ? undefined : getEditorsTransferVeto([editor], 1, target),
					showVeto: veto => actions.push(veto.message),
					isSourceAlive: () => alive,
					createPart: async () => {
						alive = !stale;
						return windowPart(empty, () => actions.push('closed'));
					},
					transfer: () => assert.fail('must not transfer')
				});
				assert.strictEqual(part, undefined);
				assert.deepStrictEqual(actions, [...(stale ? [] : ['no move']), ...(empty ? ['closed'] : [])]);
			}
		}
	});
});
