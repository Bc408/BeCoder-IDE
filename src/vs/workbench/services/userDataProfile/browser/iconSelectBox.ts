/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { IIconSelectBoxOptions, IconSelectBox } from '../../../../base/browser/ui/icons/iconSelectBox.js';
import { codiconSearchTerms } from '../../../../base/common/codiconsMetadata.js';
import { getCodiconFontCharacters } from '../../../../base/common/codiconsUtil.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { getIconRegistry } from '../../../../platform/theme/common/iconRegistry.js';

export const WorkbenchIconSelectBoxFocusContextKey = new RawContextKey<boolean>('iconSelectBoxFocus', false);
export const WorkbenchIconSelectBoxInputFocusContextKey = new RawContextKey<boolean>('iconSelectBoxInputFocus', false);
export const WorkbenchIconSelectBoxInputEmptyContextKey = new RawContextKey<boolean>('iconSelectBoxInputEmpty', true);

function getIconSearchTerms(icon: ThemeIcon): readonly string[] | undefined {
	const characters = getCodiconFontCharacters();
	let id = icon.id;
	if (characters[id] === undefined) {
		const visited = new Set<string>();
		while (characters[id] === undefined && !visited.has(id)) {
			visited.add(id);
			const defaults = getIconRegistry().getIcon(id)?.defaults;
			if (!ThemeIcon.isThemeIcon(defaults)) {
				return undefined;
			}
			id = defaults.id;
		}
	}
	const codepoint = characters[id];
	return codepoint === undefined ? undefined : codiconSearchTerms[`\\${codepoint.toString(16)}`];
}

export class WorkbenchIconSelectBox extends IconSelectBox {

	private static readonly widgets = new WeakMap<Element, WorkbenchIconSelectBox>();

	static getFocusedWidget(): WorkbenchIconSelectBox | undefined {
		// A command can run before a deferred blur, or after a hover has detached its picker.
		const container = dom.getActiveElement()?.closest('.icon-select-box');
		return container ? WorkbenchIconSelectBox.widgets.get(container) : undefined;
	}

	constructor(
		options: IIconSelectBoxOptions,
		@IContextKeyService contextKeyService: IContextKeyService
	) {
		super({ ...options, getIconSearchTerms: options.getIconSearchTerms ?? getIconSearchTerms });
		WorkbenchIconSelectBox.widgets.set(this.domNode, this);
		this._register(toDisposable(() => WorkbenchIconSelectBox.widgets.delete(this.domNode)));

		const scopedContext = this._register(contextKeyService.createScoped(this.domNode));
		const widgetFocusKey = WorkbenchIconSelectBoxFocusContextKey.bindTo(scopedContext);
		const widgetFocus = this._register(dom.trackFocus(this.domNode));
		this._register(widgetFocus.onDidFocus(() => widgetFocusKey.set(true)));
		this._register(widgetFocus.onDidBlur(() => widgetFocusKey.set(false)));
		if (this.inputBox) {
			const inputFocusKey = WorkbenchIconSelectBoxInputFocusContextKey.bindTo(scopedContext);
			const inputEmptyKey = WorkbenchIconSelectBoxInputEmptyContextKey.bindTo(scopedContext);
			const inputFocus = this._register(dom.trackFocus(this.inputBox.inputElement));
			this._register(inputFocus.onDidFocus(() => inputFocusKey.set(true)));
			this._register(inputFocus.onDidBlur(() => inputFocusKey.set(false)));
			this._register(this.inputBox.onDidChange(value => inputEmptyKey.set(value.length === 0)));
		}
	}
}

// The grid handles its own keys. Keep the existing commands available for custom keybindings.
for (const [id, handler] of [
	['iconSelectBox.focusUp', (box: WorkbenchIconSelectBox) => box.focusPreviousRow()],
	['iconSelectBox.focusDown', (box: WorkbenchIconSelectBox) => box.focusNextRow()],
	['iconSelectBox.focusNext', (box: WorkbenchIconSelectBox) => box.focusNext()],
	['iconSelectBox.focusPrevious', (box: WorkbenchIconSelectBox) => box.focusPrevious()],
	['iconSelectBox.selectFocused', (box: WorkbenchIconSelectBox) => {
		const index = box.getFocus()[0];
		if (index !== undefined) {
			box.setSelection(index);
		}
	}],
] as const) {
	CommandsRegistry.registerCommand(id, () => {
		const box = WorkbenchIconSelectBox.getFocusedWidget();
		if (box) {
			handler(box);
		}
	});
}
