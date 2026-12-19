/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors.
 *  Licensed under the Apache License, Version 2.0. See ../LICENSE.
 *--------------------------------------------------------------------------------------------*/

import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { EventBus, PDFFindController, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import { button, element, SidebarList } from './sidebar-list';
import { SidebarSearch } from './sidebar-search';
import './sidebar.css';

type View = 'pages' | 'outline' | 'search';
type Bookmark = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>[number];
interface Section {
	readonly destination: string | unknown[];
	readonly page?: number;
}

interface Branch {
	readonly item: Bookmark;
	readonly depth: number;
	readonly parent: number;
}

export class Sidebar {
	private readonly root = element('aside', 'pdf-nav');
	private readonly sash = element('div', 'pdf-nav-sash');
	private readonly tabs = new Map<View, HTMLButtonElement>();
	private readonly pages: SidebarList;
	private readonly outline: SidebarList;
	private readonly notice = element('div', 'pdf-nav-notice');
	private readonly results: SidebarSearch;
	private doc: PDFDocumentProxy | null = null;
	private page = 1;
	private view: View = 'pages';
	private width = 248;
	private drag?: { id: number; offset: number };
	private bookmarks?: Bookmark[];
	private branches: Branch[] = [];
	private readonly expanded = new Set<Bookmark>();
	private readonly ordered: Bookmark[] = [];
	private readonly indices = new Map<Bookmark, number>();
	private readonly parents = new Map<Bookmark, Bookmark>();
	private readonly sections = new Map<Bookmark, Section>();
	private readonly visible = new Map<Bookmark, number>();
	private starts: { page: number; item: Bookmark }[] = [];
	private active?: Bookmark;
	private navigation = 0;

	constructor(
		private readonly viewer: PDFViewer,
		private readonly linkService: PDFLinkService,
		find: PDFFindController,
		eventBus: EventBus,
		private readonly zh: boolean,
		private readonly onActiveBookmark: (index: number) => void,
	) {
		const header = element('div', 'pdf-nav-header');
		const pagesLabel = zh ? '页面缩略图' : 'Page thumbnails';
		const outlineLabel = zh ? '文档目录' : 'Document outline';
		const searchLabel = zh ? '全文搜索' : 'Search document';
		this.root.setAttribute('aria-label', zh ? '文档导航' : 'Document navigation');
		this.tabs.set('pages', button(pagesLabel, 'M4 3h12v6H4z M4 12h12v5H4z'));
		this.tabs.set('outline', button(outlineLabel, 'M3 4h2m3 0h9M4 7v8h3m-3-5h3m3 0h7m-7 5h7'));
		this.tabs.set('search', button(searchLabel, 'M14 8.5a5.5 5.5 0 1 1-11 0 5.5 5.5 0 1 1 11 0M13 13l4 4'));
		for (const [view, tab] of this.tabs) {
			tab.addEventListener('click', () => view === 'search' ? this.search() : this.show(view));
			header.append(tab);
		}
		const close = button(zh ? '收起侧栏' : 'Close sidebar', 'M5 5l10 10M5 15L15 5');
		close.addEventListener('click', () => this.hide());
		header.append(close);
		this.pages = new SidebarList('pdf-nav-pages', pagesLabel, 214,
			(index, node, signal) => this.thumbnail(index + 1, node, signal),
			index => this.linkService.goToPage(index + 1));
		this.outline = new SidebarList('pdf-nav-outline', outlineLabel, 30,
			(index, node) => this.bookmark(index, node),
			(index, target) => this.choose(index, target),
			(index, key) => this.expand(index, key));
		this.notice.setAttribute('role', 'status');
		this.results = new SidebarSearch(find, eventBus, linkService, zh);
		this.root.append(header, this.pages.node, this.outline.node, this.notice, this.results.node, this.sash);
		this.root.hidden = true;
		document.body.append(this.root);
		this.installResize();
		this.root.addEventListener('keydown', event => {
			if (event.key === 'Escape' && !event.isComposing) {
				event.preventDefault();
				event.stopPropagation();
				this.hide();
			}
		});
		this.layout();
	}

	setDocument(doc: PDFDocumentProxy | null, initial: number): void {
		this.hide();
		this.doc = doc;
		this.page = 1;
		this.view = initial === 2 ? 'outline' : 'pages';
		this.clearOutline();
		this.notice.textContent = '';
		this.results.reset(doc);
		if (doc && (initial === 1 || initial === 2)) {
			this.show(this.view);
		}
	}

	// index.ts walks the original outline in pre-order and includes only entries with a dest.
	// Keep destination-less folders and reuse the resolved pages rather than querying the worker.
	setOutline(doc: PDFDocumentProxy, outline: readonly Bookmark[] | null, sections: readonly Section[]): void {
		if (doc !== this.doc) {
			return;
		}
		this.clearOutline();
		this.bookmarks = outline?.slice() ?? [];
		const stack = this.bookmarks.slice().reverse();
		let index = 0;
		while (stack.length) {
			const item = stack.pop()!;
			this.indices.set(item, this.ordered.length);
			this.ordered.push(item);
			if (item.dest) {
				const section = sections[index++];
				if (section) {
					this.sections.set(item, section);
					const page = section.page;
					if (page !== undefined && Number.isInteger(page) && page >= 1 && page <= doc.numPages) {
						this.starts.push({ page, item });
					}
				}
			}
			if (item.items.length && (item.count ?? 0) >= 0) {
				this.expanded.add(item);
			}
			for (let i = item.items.length - 1; i >= 0; i--) {
				const child: Bookmark = item.items[i];
				this.parents.set(child, item);
				stack.push(child);
			}
		}
		// Stable ordering makes the first destination on each page the default.
		this.starts.sort((a, b) => a.page - b.page);
		this.starts = this.starts.filter(({ page }, i, all) => !i || page !== all[i - 1].page);
		if (!this.root.hidden && this.view === 'outline') {
			this.showOutline();
		} else {
			this.followPage();
		}
	}

	getOutline() {
		// Flat, document-local ids preserve folders and duplicate titles without sending PDF destinations.
		const entries = this.ordered.map(item => {
			const parent = this.parents.get(item);
			const page = this.sections.get(item)?.page;
			return {
				title: this.title(item), parent: parent ? this.indices.get(parent) : -1,
				pageLabel: page ? this.pageLabel(page) : undefined,
			};
		});
		return { entries, index: this.active ? this.indices.get(this.active) : -1 };
	}

	revealBookmark(index: number): void {
		const item = this.ordered[index];
		if (item && this.sections.get(item)?.page) {
			this.select(item);
			this.viewer.container.focus({ preventScroll: true });
		}
	}

	toggle(): void {
		if (this.root.hidden) {
			this.show(this.view);
		} else {
			this.hide();
		}
	}

	search(): void {
		if (this.doc) {
			this.show('search');
			this.results.focus();
		}
	}

	next(previous: boolean): void {
		if (this.doc) {
			this.show('search', previous);
		}
	}

	updatePage(page: number): void {
		if (!this.doc || page === this.page || page < 1 || page > this.doc.numPages) {
			return;
		}
		this.page = page;
		if (!this.root.hidden && this.view === 'pages') {
			this.pages.update(this.doc.numPages, page - 1);
		}
		this.followPage();
	}

	rotate(): void {
		if (!this.root.hidden && this.view === 'pages' && this.doc) {
			this.pages.reset();
			this.pages.update(this.doc.numPages, this.page - 1);
		}
	}

	private show(view: View, previous?: boolean): void {
		if (!this.doc) {
			return;
		}
		if (this.root.hidden || this.view !== view) {
			this.leave();
			this.view = view;
			this.root.hidden = false;
			for (const [name, tab] of this.tabs) {
				tab.setAttribute('aria-pressed', String(name === view));
			}
			this.pages.node.hidden = view !== 'pages';
			this.outline.node.hidden = this.notice.hidden = view !== 'outline';
			this.results.node.hidden = view !== 'search';
			this.layout();
			if (view === 'pages') {
				this.rotate();
			} else if (view === 'outline') {
				this.showOutline();
			} else if (previous === undefined) {
				this.results.open();
			}
		}
		if (previous !== undefined) {
			this.results.next(previous);
		}
	}

	private leave(): void {
		this.navigation++;
		if (this.view === 'search') {
			this.results.close();
		} else if (this.view === 'pages') {
			this.pages.reset();
		} else {
			this.outline.reset();
		}
	}

	private hide(): void {
		this.leave();
		if (this.root.contains(document.activeElement)) {
			this.viewer.container.focus({ preventScroll: true });
		}
		this.drag = undefined;
		this.root.hidden = true;
		this.layout();
	}

	private layout(): number {
		const max = Math.max(0, Math.min(540, Math.max(180, Math.floor(window.innerWidth * .55)), window.innerWidth - 56));
		const min = Math.min(max, 180);
		const width = Math.max(min, Math.min(this.width, max));
		if (!this.root.hidden && this.view === 'pages') {
			// Resize the existing bitmaps, not the PDF render tasks, during a drag.
			this.pages.resize(Math.min(408, Math.max(176, width - 16)));
		}
		this.sash.setAttribute('aria-valuemin', String(min));
		this.sash.setAttribute('aria-valuemax', String(max));
		this.sash.setAttribute('aria-valuenow', String(width));
		document.documentElement.style.setProperty('--pdf-sidebar-width', `${this.root.hidden ? 0 : width}px`);
		return width;
	}

	private installResize(): void {
		const sash = this.sash;
		sash.tabIndex = 0;
		sash.setAttribute('role', 'separator');
		sash.setAttribute('aria-label', this.zh ? '调整侧栏宽度' : 'Resize sidebar');
		sash.setAttribute('aria-orientation', 'vertical');
		sash.addEventListener('pointerdown', event => {
			if (event.button !== 0 || this.drag) {
				return;
			}
			sash.setPointerCapture(event.pointerId);
			this.drag = { id: event.pointerId, offset: event.clientX - this.root.offsetWidth };
		});
		sash.addEventListener('pointermove', event => {
			if (this.drag?.id === event.pointerId) {
				this.width = Math.round(event.clientX - this.drag.offset);
				this.width = this.layout();
			}
		});
		sash.addEventListener('lostpointercapture', () => this.drag = undefined);
		sash.addEventListener('keydown', event => {
			if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
				event.preventDefault();
				event.stopPropagation();
				this.width = this.root.offsetWidth + (event.key === 'ArrowLeft' ? -12 : 12);
				this.width = this.layout();
			}
		});
		window.addEventListener('resize', () => this.layout());
	}

	private pageLabel(page: number): string {
		return this.zh ? `第 ${page} 页` : `Page ${page}`;
	}

	private title(item: Bookmark): string {
		return item.title.trim() || (this.zh ? '未命名章节' : 'Untitled section');
	}

	private thumbnail(page: number, node: HTMLElement, signal: AbortSignal): () => Promise<void> {
		const doc = this.doc!;
		const label = this.pageLabel(page);
		node.setAttribute('aria-label', label);
		const sheet = element('div', 'pdf-nav-sheet');
		node.append(sheet, element('span', 'pdf-nav-number', String(page)));
		return async () => {
			try {
				const pdfPage = await doc.getPage(page);
				if (signal.aborted) {
					return;
				}
				const rotation = (pdfPage.rotate + this.viewer.pagesRotation) % 360;
				const size = pdfPage.getViewport({ rotation, scale: 1 });
				const scale = Math.min(720 / size.width, 600 / size.height);
				const viewport = pdfPage.getViewport({ rotation, scale });
				const canvas = element('canvas', 'pdf-nav-canvas');
				canvas.width = Math.max(1, Math.ceil(viewport.width));
				canvas.height = Math.max(1, Math.ceil(viewport.height));
				const task = pdfPage.render({ canvas, viewport, pageColors: this.viewer.pageColors ?? undefined });
				const cancel = () => task.cancel();
				signal.addEventListener('abort', cancel, { once: true });
				try {
					await task.promise;
				} finally {
					signal.removeEventListener('abort', cancel);
				}
				if (!signal.aborted) {
					sheet.append(canvas);
				}
			} catch {
				if (!signal.aborted) {
					sheet.textContent = this.zh ? '无法生成缩略图' : 'Thumbnail unavailable';
				}
			}
		};
	}

	private clearOutline(): void {
		this.navigation++;
		this.active = undefined;
		this.bookmarks = undefined;
		this.expanded.clear();
		this.sections.clear();
		this.parents.clear();
		this.ordered.length = 0;
		this.indices.clear();
		this.visible.clear();
		this.starts = [];
		this.branches = [];
	}

	private showOutline(): void {
		if (!this.bookmarks) {
			this.notice.textContent = this.zh ? '正在读取目录…' : 'Loading outline…';
			return;
		}
		this.notice.textContent = this.bookmarks.length ? '' : this.zh ? '此文档没有目录' : 'This document has no outline.';
		this.followPage(true);
	}

	private followPage(rebuild = false, selected?: Bookmark): void {
		let low = 0;
		let high = this.starts.length;
		while (low < high) {
			const mid = Math.floor((low + high) / 2);
			if (this.starts[mid].page <= this.page) {
				low = mid + 1;
			} else {
				high = mid;
			}
		}
		const start = this.starts[low - 1];
		const current = selected ?? (start && this.active && this.sections.get(this.active)?.page === start.page ? this.active : start?.item);
		if (!rebuild && current === this.active) {
			return;
		}
		if (current !== this.active) {
			this.active = current;
			this.onActiveBookmark(current ? this.indices.get(current)! : -1);
		}
		if (this.root.hidden || this.view !== 'outline') {
			return;
		}
		if (current && (rebuild || !this.visible.has(current))) {
			for (let parent = this.parents.get(current); parent; parent = this.parents.get(parent)) {
				this.expanded.add(parent);
			}
			rebuild = true;
		}
		if (rebuild) {
			this.refreshOutline();
		} else {
			this.outline.update(this.branches.length, current ? this.visible.get(current)! : -1);
		}
	}

	private refreshOutline(focus?: number): void {
		const stack: Branch[] = [];
		const add = (items: Bookmark[], depth: number, parent: number) => {
			for (let i = items.length - 1; i >= 0; i--) {
				stack.push({ item: items[i], depth, parent });
			}
		};
		add(this.bookmarks ?? [], 0, -1);
		this.branches = [];
		this.visible.clear();
		while (stack.length) {
			const branch = stack.pop()!;
			this.visible.set(branch.item, this.branches.length);
			this.branches.push(branch);
			if (this.expanded.has(branch.item)) {
				add(branch.item.items, branch.depth + 1, this.branches.length - 1);
			}
		}
		this.outline.reset();
		this.outline.update(this.branches.length, this.active ? this.visible.get(this.active) ?? -1 : -1);
		if (focus !== undefined) {
			this.outline.focus(focus);
		}
	}

	private bookmark(index: number, node: HTMLElement): void {
		const { item, depth } = this.branches[index];
		node.style.paddingInlineStart = `min(${6 + depth * 14}px, 45%)`;
		node.setAttribute('aria-level', String(depth + 1));
		if (item.items.length) {
			node.setAttribute('aria-expanded', String(this.expanded.has(item)));
		} else if (!item.dest) {
			node.setAttribute('aria-disabled', 'true');
		}
		node.title = this.title(item);
		const label = element('span', 'pdf-nav-title', node.title);
		label.dir = 'auto';
		node.append(element('span', 'pdf-nav-twist'), label);
		const page = this.sections.get(item)?.page;
		if (page) {
			node.append(element('span', 'pdf-nav-number', String(page)));
		}
	}

	private expand(index: number, key?: string): void {
		const { item, parent } = this.branches[index];
		const open = this.expanded.has(item);
		if (key === 'ArrowLeft' && (!open || !item.items.length)) {
			if (parent >= 0) {
				this.outline.focus(parent);
			}
		} else if (item.items.length) {
			if (key === 'ArrowRight' && open) {
				this.outline.focus(index + 1);
			} else {
				if (open) {
					this.expanded.delete(item);
				} else {
					this.expanded.add(item);
				}
				this.refreshOutline(index);
			}
		}
	}

	private choose(index: number, target?: EventTarget | null): void {
		const { item } = this.branches[index];
		if (!item.dest || (item.items.length && target instanceof Element && target.classList.contains('pdf-nav-twist'))) {
			this.expand(index);
			return;
		}
		this.select(item);
	}

	private select(item: Bookmark): void {
		const section = this.sections.get(item);
		const version = ++this.navigation;
		if (!section?.page) {
			this.notice.textContent = this.zh ? '无法定位此章节' : 'Section destination unavailable.';
			return;
		}
		this.followPage(false, item);
		void this.navigate(this.doc!, section, version);
	}

	private async navigate(doc: PDFDocumentProxy, { destination: dest, page }: Section, version: number): Promise<void> {
		// Resolve against the captured document, not a link service that may have switched files.
		this.notice.textContent = '';
		try {
			const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
			if (version !== this.navigation) {
				return;
			}
			if (!explicit || !page || !Number.isInteger(page) || page > doc.numPages || page < 1) {
				throw new Error();
			}
			this.viewer.scrollPageIntoView({ pageNumber: page, destArray: explicit });
		} catch {
			if (version === this.navigation) {
				this.notice.textContent = this.zh ? '无法定位此章节' : 'Section destination unavailable.';
			}
		}
	}
}
