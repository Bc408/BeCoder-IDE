/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors.
 *  Licensed under the Apache License, Version 2.0. See ../LICENSE.
 *--------------------------------------------------------------------------------------------*/

import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { EventBus, PDFFindController, PDFLinkService } from 'pdfjs-dist/web/pdf_viewer.mjs';
import { button, element, SidebarList } from './sidebar-list';

/**
 * PDF.js 6.4.299 has no public select-by-index command. Mirror #updateMatch's cursor and
 * #updatePage's notification so TextHighlighter scrolls even if the target layer isn't built yet.
 * Never synthesize N 'again' events: a pending page can resume in the middle of that sequence.
 */
function selectMatch(find: PDFFindController, bus: EventBus, links: PDFLinkService, pageIdx: number, matchIdx: number): void {
	const selected = find.selected;
	if (!selected || !find._offset || !find.highlightMatches || find.pageMatches?.[pageIdx]?.[matchIdx] === undefined) {
		return;
	}
	const old = selected.pageIdx;
	find._resumePageIdx = null;
	Object.assign(find._offset, { pageIdx, matchIdx, wrapped: false });
	Object.assign(selected, { pageIdx, matchIdx });
	if (old >= 0 && old !== pageIdx) {
		bus.dispatch('updatetextlayermatches', { source: find, pageIndex: old });
	}
	find._scrollMatches = true;
	links.page = pageIdx + 1;
	bus.dispatch('updatetextlayermatches', { source: find, pageIndex: pageIdx });
}

// Use the same text stream as PDF.js, but keep only the strings. pageMatches indexes the
// original text layer: getOriginalIndex has already accounted for synthesized line breaks.
async function readContext(page: PDFPageProxy, signal: AbortSignal): Promise<string> {
	const reader = page.streamTextContent({ disableNormalization: true }).getReader();
	const stop = () => {
		void reader.cancel(new Error('Context no longer visible')).catch(() => undefined);
	};
	signal.addEventListener('abort', stop, { once: true });
	const chunks: string[] = [];
	try {
		while (!signal.aborted) {
			const { value, done } = await reader.read();
			if (done) {
				break;
			}
			// includeMarkedContent defaults to false, so every item is a TextItem.
			const items: { str: string }[] = value.items;
			chunks.push(items.map(item => item.str).join(''));
		}
		return chunks.join('');
	} finally {
		signal.removeEventListener('abort', stop);
		reader.releaseLock();
	}
}

export class SidebarSearch {
	readonly node = element('div', 'pdf-nav-search');
	private readonly input = element('input', 'pdf-nav-input');
	private readonly status = element('div', 'pdf-nav-status');
	private readonly list: SidebarList;
	private doc: PDFDocumentProxy | null = null;
	private timer?: number;
	private frame = 0;
	private active = false;
	private readonly pageEnds: number[] = [];
	private readonly contexts = new Map<number, string>();

	constructor(
		private readonly find: PDFFindController,
		private readonly bus: EventBus,
		links: PDFLinkService,
		private readonly zh: boolean,
	) {
		const bar = element('div', 'pdf-nav-query');
		this.input.type = 'text';
		this.input.spellcheck = false;
		this.input.autocomplete = 'off';
		this.input.placeholder = zh ? '在文档中查找' : 'Find in document';
		this.input.setAttribute('aria-label', this.input.placeholder);
		this.input.addEventListener('keydown', event => {
			if (event.key === 'Enter' && !event.isComposing) {
				event.preventDefault();
				event.stopPropagation();
				this.next(event.shiftKey);
			}
		});
		this.input.addEventListener('input', event => {
			if (!(event instanceof InputEvent && event.isComposing)) {
				this.changed();
			}
		});
		this.input.addEventListener('compositionstart', () => this.close());
		this.input.addEventListener('compositionend', () => this.changed());
		const previous = button(zh ? '上一个匹配项 (Shift+Enter)' : 'Previous match (Shift+Enter)', 'M5 10l5-5 5 5m-5-5v11');
		const next = button(zh ? '下一个匹配项 (Enter)' : 'Next match (Enter)', 'M5 10l5 5 5-5m-5 5V4');
		const clear = button(zh ? '清除搜索' : 'Clear search', 'M6 6l8 8m-8 0l8-8');
		previous.addEventListener('click', () => this.next(true));
		next.addEventListener('click', () => this.next(false));
		clear.addEventListener('click', () => {
			this.input.value = '';
			this.changed();
			this.focus();
		});
		bar.append(this.input, previous, next, clear);
		this.status.setAttribute('role', 'status');
		this.list = new SidebarList('pdf-nav-results', zh ? '搜索结果' : 'Search results', 70,
			(index, node, signal) => this.result(index, node, signal),
			index => {
				const { page, match } = this.locate(index);
				selectMatch(find, bus, links, page, match);
			});
		this.node.append(bar, this.status, this.list.node);
		// With highlightAll, PDF.js emits this even for pages without hits. Count events alone
		// don't tell us when a search with empty trailing pages has finished.
		bus.on('updatetextlayermatches', ({ source, pageIndex }: { source: unknown; pageIndex: number }) => {
			if (source !== find || !this.active || !find.highlightMatches) {
				return;
			}
			if (pageIndex === -1 && !find.pageMatches?.length) {
				this.clearRows();
			}
			if (!this.frame) {
				this.frame = requestAnimationFrame(() => {
					this.frame = 0;
					this.update();
				});
			}
		});
	}

	reset(doc: PDFDocumentProxy | null): void {
		this.doc = doc;
		this.input.value = '';
		this.contexts.clear();
		this.status.textContent = '';
	}

	focus(): void {
		this.input.focus({ preventScroll: true });
		this.input.select();
	}

	open(): void {
		if (this.input.value) {
			this.run(false, false);
		} else {
			this.changed();
		}
	}

	next(previous: boolean): void {
		if (!this.input.value) {
			this.focus();
			return;
		}
		this.run(true, previous);
	}

	close(): void {
		window.clearTimeout(this.timer);
		this.timer = undefined;
		cancelAnimationFrame(this.frame);
		this.frame = 0;
		if (this.active) {
			this.active = false;
			// In 6.4.299 findbarclose tests _resumePageIdx for truthiness, missing page zero.
			this.find._resumePageIdx = null;
			this.find._scrollMatches = false;
			this.bus.dispatch('findbarclose', { source: this });
		}
		this.clearRows();
	}

	private clearRows(): void {
		this.pageEnds.length = 0;
		this.list.reset();
		this.list.node.scrollTop = 0;
	}

	private changed(): void {
		this.close();
		if (this.input.value) {
			this.status.textContent = this.zh ? '正在查找…' : 'Searching…';
			this.timer = window.setTimeout(() => this.run(false, false), 220);
		} else {
			this.status.textContent = this.zh ? '输入文字以搜索全文' : 'Type to search the document.';
		}
	}

	private run(again: boolean, previous: boolean): void {
		window.clearTimeout(this.timer);
		this.timer = undefined;
		if (!this.doc || this.node.closest('[hidden]')) {
			return;
		}
		this.active = true;
		this.bus.dispatch('find', {
			source: this, type: again ? 'again' : 'find', query: this.input.value,
			caseSensitive: false, entireWord: false, highlightAll: true,
			findPrevious: previous, matchDiacritics: false,
		});
	}

	private update(): void {
		const matches = this.find.pageMatches;
		if (!this.doc || !matches || !this.active) {
			return;
		}
		// Append prefix counts, not one object per hit. PDF.js extracts pages sequentially.
		let total = this.pageEnds.at(-1) ?? 0;
		while (matches[this.pageEnds.length]) {
			total += matches[this.pageEnds.length].length;
			this.pageEnds.push(total);
		}
		const selected = this.find.selected;
		const current = selected && selected.pageIdx >= 0 && selected.pageIdx < this.pageEnds.length
			? (this.pageEnds[selected.pageIdx - 1] ?? 0) + selected.matchIdx : -1;
		this.list.update(total, current);
		const done = this.pageEnds.length === this.doc.numPages;
		const count = current >= 0 ? `${current + 1} / ${total}` : String(total);
		const progress = done ? '' : this.zh ? ' · 正在查找…' : ' · Searching…';
		const text = done && !total ? (this.zh ? '未找到匹配项' : 'No matches')
			: (this.zh ? `${count} 个匹配项` : `${count} ${total === 1 ? 'match' : 'matches'}`) + progress;
		if (this.status.textContent !== text) {
			this.status.textContent = text;
		}
	}

	private locate(index: number): { page: number; match: number } {
		let low = 0;
		let high = this.pageEnds.length;
		while (low < high) {
			const mid = Math.floor((low + high) / 2);
			if (this.pageEnds[mid] <= index) {
				low = mid + 1;
			} else {
				high = mid;
			}
		}
		return { page: low, match: index - (this.pageEnds[low - 1] ?? 0) };
	}

	private result(index: number, node: HTMLElement, signal: AbortSignal): () => Promise<void> {
		const { page, match } = this.locate(index);
		const start: number = this.find.pageMatches![page][match];
		const length: number = this.find.pageMatchesLength![page][match];
		const doc = this.doc!;
		const label = this.zh ? `第 ${page + 1} 页 · 第 ${match + 1} 处` : `Page ${page + 1} · #${match + 1}`;
		const snippet = element('div', 'pdf-nav-snippet');
		snippet.dir = 'auto';
		const mark = element('mark', 'pdf-nav-hit', this.input.value);
		snippet.append(mark);
		node.append(element('div', 'pdf-nav-location', label), snippet);
		return async () => {
			try {
				let text = this.contexts.get(page);
				if (text === undefined) {
					const pdfPage = await doc.getPage(page + 1);
					if (signal.aborted) {
						return;
					}
					text = await readContext(pdfPage, signal);
					if (signal.aborted) {
						return;
					}
					if (this.contexts.size >= 6) {
						this.contexts.delete(this.contexts.keys().next().value!);
					}
					this.contexts.set(page, text);
				}
				const end = start + length;
				const before = text.slice(Math.max(0, start - 36), start);
				const after = text.slice(end, end + 52);
				mark.textContent = text.slice(start, Math.min(end, start + 96));
				node.title = `${before}${mark.textContent}${after}`;
				snippet.replaceChildren(start > 8 ? `…${before.slice(-8)}` : before, mark, after);
			} catch {
				if (!signal.aborted) {
					snippet.append(this.zh ? ' · 上下文不可用' : ' · Context unavailable');
				}
			}
		};
	}
}
