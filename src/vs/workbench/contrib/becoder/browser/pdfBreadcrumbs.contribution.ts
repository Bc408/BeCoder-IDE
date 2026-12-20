/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../base/browser/dom.js';
import { IconLabel } from '../../../../base/browser/ui/iconLabel/iconLabel.js';
import { ITreeRenderer } from '../../../../base/browser/ui/tree/tree.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { createMatches, FuzzyScore } from '../../../../base/common/filters.js';
import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { SymbolKind, SymbolKinds } from '../../../../editor/common/languages.js';
import { registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { IEditorPane } from '../../../common/editor.js';
import { IOutline, IOutlineCreator, IOutlineListConfig, IOutlineService, OutlineChangeEvent, OutlineTarget } from '../../../services/outline/browser/outline.js';
import { IWebview } from '../../webview/browser/webview.js';
import { CustomEditorInput } from '../../customEditor/browser/customEditorInput.js';
import { WebviewEditor } from '../../webviewPanel/browser/webviewEditor.js';

class Bookmark {
	readonly children: Bookmark[] = [];

	constructor(
		readonly index: number,
		readonly title: string,
		readonly pageLabel: string,
		readonly parent: Bookmark | undefined,
	) { }
}

const renderer: ITreeRenderer<Bookmark, FuzzyScore, { iconClass: HTMLElement; label: IconLabel }> = {
	templateId: 'pdfBookmark',
	renderTemplate(container) {
		container.classList.add('outline-element');
		const iconClass = $('.outline-element-icon.inline.codicon-colored');
		iconClass.classList.add(...ThemeIcon.asClassNameArray(SymbolKinds.toIcon(SymbolKind.String)));
		container.appendChild(iconClass);
		return { iconClass, label: new IconLabel(container, { supportHighlights: true }) };
	},
	renderElement({ element, filterData }, _index, template) {
		template.label.setLabel(element.title, element.pageLabel, {
			matches: createMatches(filterData), labelEscapeNewLines: true, extraClasses: ['nowrap'],
		});
	},
	disposeTemplate(template) {
		template.label.dispose();
	},
};

/** One native breadcrumb model per PDF pane, never keyed by the shared document URI. */
export class PdfBreadcrumbs extends Disposable implements IOutline<Bookmark> {
	readonly outlineKind = 'becoder.pdf';
	private readonly changed = this._register(new Emitter<OutlineChangeEvent>());
	readonly onDidChange = this.changed.event;
	private version = -1;
	private entries: (Bookmark | undefined)[] = [];
	private roots: Bookmark[] = [];
	activeElement: Bookmark | undefined;

	constructor(
		readonly uri: URI,
		private readonly webview: Pick<IWebview, 'onMessage' | 'postMessage'>,
		private readonly isCurrentInput: () => boolean,
	) {
		super();
		this._register(webview.onMessage(({ message }) => {
			if (message?.type === 'pdfOutline' && Number.isSafeInteger(message.version) && message.version >= this.version && Array.isArray(message.entries)) {
				// Other consumers can request the same snapshot while a picker is open.
				// Keep the identities of the immutable bookmarks for this load.
				if (message.version === this.version && this.entries.length) {
					return;
				}
				const entries: (Bookmark | undefined)[] = [];
				const roots: Bookmark[] = [];
				for (const item of message.entries) {
					// Parents precede children. Reject malformed snapshots rather than building cycles.
					if (typeof item?.title !== 'string' || !Number.isInteger(item.parent) || item.parent < -1 || item.parent >= entries.length) {
						return;
					}
					const parent = entries[item.parent];
					// Keep the preview's original indices. A non-navigable group passes its nearest
					// navigable ancestor to its children instead of adding a row to the picker.
					if (typeof item.pageLabel !== 'string' || !item.pageLabel) {
						entries.push(parent);
						continue;
					}
					const entry = new Bookmark(entries.length, item.title, item.pageLabel, parent);
					entries.push(entry);
					(parent?.children ?? roots).push(entry);
				}
				this.version = message.version;
				this.entries = entries;
				this.roots = roots;
				this.activeElement = Number.isInteger(message.index) ? entries[message.index] : undefined;
				this.changed.fire({});
			} else if (message?.type === 'pdfActiveBookmark' && message.version === this.version && Number.isInteger(message.index)) {
				this.activeElement = this.entries[message.index];
				this.changed.fire({ affectOnlyActiveElement: true });
			}
		}));
		// A retained preview can outlive this model when tabs change or breadcrumbs are toggled.
		void webview.postMessage({ type: 'pdfRequestOutline' });
	}

	get isEmpty(): boolean { return !this.roots.length; }

	readonly config: IOutlineListConfig<Bookmark> = {
		breadcrumbsDataSource: {
			getBreadcrumbElements: () => {
				const path = [];
				for (let entry = this.activeElement; entry; entry = entry.parent) {
					path.push({ element: entry, label: entry.title });
				}
				return path.reverse();
			},
		},
		treeDataSource: { getChildren: entry => entry instanceof Bookmark ? entry.children : this.roots },
		delegate: { getHeight: () => 22, getTemplateId: () => renderer.templateId },
		renderers: [renderer],
		comparator: {
			compareByPosition: (a, b) => a.index - b.index,
			compareByType: (a, b) => a.index - b.index,
			compareByName: (a, b) => a.title.localeCompare(b.title),
		},
		options: {
			identityProvider: { getId: entry => String(entry.index) },
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: entry => entry.title },
			accessibilityProvider: {
				getWidgetAriaLabel: () => 'PDF',
				getAriaLabel: entry => `${entry.title}, ${entry.pageLabel}`,
			},
		},
		quickPickDataSource: { getQuickPickElements: () => [] },
	};

	reveal(entry: Bookmark): void {
		// The workbench can recreate the model while the native picker still owns this snapshot.
		// Check the actual pane instead of the model lifetime; the preview also checks the load version.
		if (this.isCurrentInput() && entry?.pageLabel && this.entries[entry.index] === entry) {
			void this.webview.postMessage({ type: 'pdfRevealBookmark', version: this.version, index: entry.index });
		}
	}

	// Moving keyboard focus must not scroll the PDF before the user confirms.
	preview(): IDisposable { return Disposable.None; }
	captureViewState(): IDisposable { return Disposable.None; }
}

export class PdfBreadcrumbsCreator extends Disposable implements IOutlineCreator<IEditorPane, Bookmark> {
	static readonly ID = 'workbench.contrib.becoder.pdfBreadcrumbs';

	constructor(@IOutlineService outlineService: IOutlineService) {
		super();
		this._register(outlineService.registerOutlineCreator(this));
	}

	matches(editor: IEditorPane, target: OutlineTarget): editor is IEditorPane & { input: CustomEditorInput } {
		return target === OutlineTarget.Breadcrumbs && editor.input instanceof CustomEditorInput && editor.input.viewType === 'pdf.view';
	}

	async createOutline(editor: IEditorPane, target: OutlineTarget, token: CancellationToken): Promise<PdfBreadcrumbs | undefined> {
		if (token.isCancellationRequested || !this.matches(editor, target)) {
			return undefined;
		}
		const input = editor.input;
		return new PdfBreadcrumbs(input.resource, input.webview, () => editor.input === input && !input.isDisposed());
	}
}

registerWorkbenchContribution2(PdfBreadcrumbsCreator.ID, PdfBreadcrumbsCreator, { editorTypeId: WebviewEditor.ID });
