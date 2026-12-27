/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';

export interface ReadingSource {
	readonly uri: URI;
	readonly isCurrent: () => boolean;
}

export function isMarkdownPreview(viewType: string | undefined, extension: ExtensionIdentifier | undefined): boolean {
	return (viewType === 'markdown.preview' || viewType === 'vscode.markdown.preview.editor') && ExtensionIdentifier.equals(extension, 'vscode.markdown-language-features');
}

export function parseReadingUri(source: unknown): URI | undefined {
	try { return typeof source === 'string' ? URI.parse(source, true) : undefined; }
	catch { return undefined; }
}

// Read only the built-in renderer header, never a resource supplied by rendered Markdown or webview state.
export function markdownPreviewUri(html: string): URI | undefined {
	const settings = /<meta\s+id="vscode-markdown-preview-data"\s+data-settings="([^"]+)"/.exec(html)?.[1];
	if (!settings) { return undefined; }
	try {
		const source = JSON.parse(settings.replaceAll('&quot;', '"').replaceAll('&#39;', '\'').replaceAll('&amp;', '&')).source;
		return parseReadingUri(source);
	} catch { return undefined; }
}

interface Capture {
	readonly id: string;
	readonly source: ReadingSource;
	readonly lifetime: DisposableStore;
	contents: string | undefined;
}

// Only the newest menu in this workbench can own a capture. Taking it consumes the text,
// not the source guard: the extension rechecks that after asynchronous permission checks.
export class ReadingSelections {
	private active?: Capture;

	capture(contents: string, source: ReadingSource, onChange: Event<void>): string | undefined {
		this.release(this.active?.id);
		if (typeof contents !== 'string' || contents.length > 65536 || !contents.trim() ||
			(source.uri.scheme !== Schemas.file && source.uri.scheme !== Schemas.untitled) || !source.isCurrent()) {
			return undefined;
		}
		const id = generateUuid();
		const lifetime = new DisposableStore();
		this.active = { id, source, contents, lifetime };
		lifetime.add(onChange(() => this.release(id)));
		disposableTimeout(() => this.release(id), 60000, lifetime);
		return id;
	}

	isCurrent(id: unknown): boolean {
		if (!this.active || this.active.id !== id) { return false; }
		if (this.active.source.isCurrent()) { return true; }
		this.release(id);
		return false;
	}

	take(id: unknown): { contents: string; uri: string } | undefined {
		if (!this.isCurrent(id) || !this.active?.contents) { return undefined; }
		const { contents, source } = this.active;
		this.active.contents = undefined;
		return { contents, uri: source.uri.toString() };
	}

	release(id: unknown): void {
		if (this.active && this.active.id === id) {
			this.active.lifetime.dispose();
			this.active = undefined;
		}
	}
}

export const readingSelections = new ReadingSelections();
