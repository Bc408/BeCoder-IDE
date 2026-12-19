/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { append } from '../../../../../base/browser/dom.js';
import { IIconSelectBoxOptions } from '../../../../../base/browser/ui/icons/iconSelectBox.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { KeybindingsRegistry } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { defaultInputBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { getIconRegistry } from '../../../../../platform/theme/common/iconRegistry.js';
import { WorkbenchIconSelectBox } from '../../browser/iconSelectBox.js';
import { DEFAULT_ICON } from '../../common/userDataProfileIcons.js';

suite('WorkbenchIconSelectBox', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createBox(options?: Partial<IIconSelectBoxOptions>) {
		const box = disposables.add(new WorkbenchIconSelectBox({
			icons: [Codicon.add, Codicon.rocket], inputBoxStyles: defaultInputBoxStyles, ...options,
		}, new MockContextKeyService()));
		append(mainWindow.document.body, box.domNode);
		disposables.add(toDisposable(() => box.domNode.remove()));
		const input = box.domNode.querySelector<HTMLInputElement>('input')!;
		const grid = box.domNode.querySelector<HTMLElement>('[role="listbox"]')!;
		const selected: string[] = [];
		disposables.add(box.onDidSelect(icon => selected.push(icon.id)));
		const search = (value: string) => {
			input.value = value;
			input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
			return [...grid.querySelectorAll<HTMLElement>('[role="option"]')].map(option => option.ariaLabel);
		};
		return { box, input, grid, selected, search };
	}

	function runCommand(id: string): void {
		const service = disposables.add(new InstantiationService());
		service.invokeFunction(CommandsRegistry.getCommand(`iconSelectBox.${id}`)!.handler);
	}

	test('the grid handles navigation and selection locally, with no competing workbench bindings', () => {
		const { box, input, grid, selected } = createBox();
		box.focus();
		const press = (target: HTMLElement, keyCode: number) => target.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { keyCode, bubbles: true, cancelable: true }));
		assert.strictEqual(press(input, 39), true); // Right remains available for editing the search text.
		press(input, 40);
		assert.strictEqual(mainWindow.document.activeElement, grid);
		press(grid, 39);
		press(grid, 13);
		assert.deepStrictEqual(selected, ['rocket']);
		assert.deepStrictEqual(KeybindingsRegistry.getDefaultKeybindings().map(binding => binding.command).filter(id => id?.startsWith('iconSelectBox.')), []);
	});

	test('commands follow actual focus, including a quick switch back, blur and disposal', () => {
		const first = createBox();
		const second = createBox();
		first.box.focus();
		second.grid.focus();
		runCommand('focusNext');
		runCommand('selectFocused');
		first.input.focus();
		runCommand('selectFocused');
		first.input.blur();
		runCommand('selectFocused');
		assert.deepStrictEqual([first.selected, second.selected], [['add'], ['rocket']]);
		second.box.focus();
		second.box.dispose();
		assert.strictEqual(WorkbenchIconSelectBox.getFocusedWidget(), undefined);
	});

	test('an empty result cannot be selected by command or Enter, and clearing the search restores selection', () => {
		const { box, input, search, selected } = createBox();
		box.focus();
		search('no matching icon');
		runCommand('selectFocused');
		input.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { keyCode: 13, bubbles: true }));
		assert.deepStrictEqual(selected, []);
		box.clearInput();
		runCommand('selectFocused');
		assert.deepStrictEqual(selected, ['add']);
	});

	test('metadata matches codicons and registered profile aliases without adding other icons', () => {
		const registry = getIconRegistry();
		const alias = registry.registerIcon('test-profile-icon-alias', DEFAULT_ICON);
		disposables.add(toDisposable(() => registry.deregisterIcon(alias.id)));
		const { search } = createBox({ icons: [Codicon.add, DEFAULT_ICON, alias, { id: 'custom-icon' }] });
		assert.deepStrictEqual(search('repo-create'), ['add']);
		assert.deepStrictEqual(search('Preferences'), [DEFAULT_ICON.id, alias.id]);
		assert.deepStrictEqual(search('custom-icon'), ['custom-icon']);
		assert.deepStrictEqual(search('lightbulb'), []);
	});

	test('caller-provided terms take precedence over the codicon defaults', () => {
		const { search } = createBox({ getIconSearchTerms: icon => icon.id === 'rocket' ? ['launch vehicle'] : undefined });
		assert.deepStrictEqual(search('launch vehicle'), ['rocket']);
		assert.deepStrictEqual(search('repo-create'), []);
	});
});
