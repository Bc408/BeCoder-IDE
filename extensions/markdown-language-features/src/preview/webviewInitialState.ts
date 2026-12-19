/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { MarkdownEditorConfiguration } from './markdownEditorProtocol';

export interface MarkdownEditorInitialState extends MarkdownEditorConfiguration {
	/** The text to show until the editor's content session (`@vscode/web-editors`) delivers it. */
	readonly content: string;
	readonly readonly: boolean;
	readonly readonlyMessage: string;
	readonly richLinksEnabled: boolean;
	readonly linkPresentationRules: readonly { id: string; source: string; flags: string; kind: string }[];
}

/** Document protection takes precedence over the user's preferred reading mode. */
export function getInitialMarkdownEditorMode(
	document: { readonly isReadonly: boolean; readonly isUntitled: boolean; getText(): string },
	initialMode: 'read' | 'edit',
	rememberedReadonly: boolean | undefined,
): 'read' | 'edit' {
	if (document.isReadonly) {
		return 'read';
	}
	if (document.isUntitled || document.getText().length === 0) {
		return 'edit';
	}
	return rememberedReadonly === undefined ? initialMode : rememberedReadonly ? 'read' : 'edit';
}

/**
 * Encodes the initial state using an alphabet that cannot terminate or add an HTML attribute.
 */
export function encodeWebviewInitialState(state: MarkdownEditorInitialState): string {
	return encodeURIComponent(JSON.stringify(state));
}
