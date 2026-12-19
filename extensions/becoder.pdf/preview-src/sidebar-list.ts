/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors.
 *  Licensed under the Apache License, Version 2.0. See ../LICENSE.
 *--------------------------------------------------------------------------------------------*/

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	node.className = className;
	if (text !== undefined) {
		node.textContent = text;
	}
	return node;
}

export function button(label: string, path: string): HTMLButtonElement {
	const node = element('button', 'pdf-nav-action');
	node.type = 'button';
	node.title = label;
	node.setAttribute('aria-label', label);
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 20 20');
	svg.setAttribute('aria-hidden', 'true');
	const shape = document.createElementNS(svg.namespaceURI, 'path');
	shape.setAttribute('d', path);
	svg.append(shape);
	node.append(svg);
	return node;
}

interface Row {
	readonly node: HTMLDivElement;
	readonly controller: AbortController;
	load?: () => Promise<void>;
}

/** Fixed-height rows. Only mounted rows can own work, with at most one async job per list. */
export class SidebarList {
	readonly node = element('div', 'pdf-nav-list');
	private readonly content = element('div', 'pdf-nav-content');
	private readonly rows = new Map<number, Row>();
	private count = 0;
	private selected = -1;
	private cursor = 0;
	private frame = 0;
	private loading = false;

	constructor(
		private readonly id: string,
		label: string,
		private height: number,
		private readonly render: (index: number, node: HTMLDivElement, signal: AbortSignal) => (() => Promise<void>) | void,
		private readonly activate: (index: number, target?: EventTarget | null) => void,
		private readonly treeKey?: (index: number, key: string) => void,
	) {
		this.node.classList.add(id);
		this.node.setAttribute('role', treeKey ? 'tree' : 'listbox');
		this.node.setAttribute('aria-label', label);
		this.node.append(this.content);
		this.node.addEventListener('scroll', () => this.schedule());
		new ResizeObserver(() => this.schedule()).observe(this.node);
		this.node.addEventListener('keydown', event => {
			if (!this.count || event.altKey || event.ctrlKey || event.metaKey) {
				return;
			}
			switch (event.key) {
				case 'ArrowDown': this.focus(this.cursor + 1); break;
				case 'ArrowUp': this.focus(this.cursor - 1); break;
				case 'Home': this.focus(0); break;
				case 'End': this.focus(this.count - 1); break;
				case 'Enter': case ' ': this.activate(this.cursor); break;
				case 'ArrowLeft': case 'ArrowRight': this.treeKey?.(this.cursor, event.key); break;
				default: return;
			}
			event.preventDefault();
			event.stopPropagation();
		});
	}

	reset(): void {
		cancelAnimationFrame(this.frame);
		this.frame = 0;
		for (const row of this.rows.values()) {
			row.controller.abort();
		}
		this.rows.clear();
		this.content.replaceChildren();
		this.node.removeAttribute('aria-activedescendant');
		this.cursor = 0;
		this.selected = -1;
		this.update(0, -1);
	}

	resize(height: number): void {
		if (this.height === height) {
			return;
		}
		const first = this.node.scrollTop / this.height;
		this.height = height;
		this.content.style.height = `${this.count * height}px`;
		for (const [index, row] of this.rows) {
			row.node.style.top = `${index * height}px`;
			row.node.style.height = `${height}px`;
		}
		this.node.scrollTop = first * height;
		this.schedule();
	}

	update(count: number, selected: number): void {
		this.count = count;
		this.node.tabIndex = count ? 0 : -1;
		this.content.style.height = `${count * this.height}px`;
		if (this.selected !== selected) {
			this.selected = selected;
			if (selected >= 0) {
				this.focus(selected);
			}
		}
		if (count) {
			this.schedule();
		}
	}

	focus(index: number): void {
		this.cursor = Math.max(0, Math.min(this.count - 1, index));
		const top = this.cursor * this.height;
		const viewport = this.node.clientHeight;
		if (top < this.node.scrollTop || top + this.height > this.node.scrollTop + viewport) {
			this.node.scrollTop = Math.max(0, top - Math.max(0, viewport - this.height) / 2);
		}
		this.schedule();
	}

	private schedule(): void {
		if (!this.frame) {
			this.frame = requestAnimationFrame(() => {
				this.frame = 0;
				this.layout();
			});
		}
	}

	private layout(): void {
		const viewport = this.node.clientHeight;
		const start = Math.max(0, Math.floor(this.node.scrollTop / this.height) - 1);
		const end = viewport ? Math.min(this.count, Math.ceil((this.node.scrollTop + viewport) / this.height) + 1) : 0;
		for (const [index, row] of this.rows) {
			if (index < start || index >= end) {
				row.controller.abort();
				row.node.remove();
				this.rows.delete(index);
			}
		}
		let before = this.content.firstChild;
		for (let index = start; index < end; index++) {
			let row = this.rows.get(index);
			if (!row) {
				const node = element('div', 'pdf-nav-row');
				node.id = `${this.id}-${index}`;
				node.setAttribute('role', this.treeKey ? 'treeitem' : 'option');
				node.style.top = `${index * this.height}px`;
				node.style.height = `${this.height}px`;
				node.addEventListener('click', event => {
					this.focus(index);
					this.activate(index, event.target);
				});
				row = { node, controller: new AbortController() };
				row.load = this.render(index, node, row.controller.signal) || undefined;
				this.rows.set(index, row);
				this.content.insertBefore(node, before);
			}
			before = row.node.nextSibling;
			row.node.classList.toggle('has-cursor', index === this.cursor);
			row.node.setAttribute('aria-selected', String(index === this.selected));
			if (!this.treeKey) {
				row.node.setAttribute('aria-posinset', String(index + 1));
				row.node.setAttribute('aria-setsize', String(this.count));
			}
		}
		if (this.rows.has(this.cursor)) {
			this.node.setAttribute('aria-activedescendant', `${this.id}-${this.cursor}`);
		} else {
			this.node.removeAttribute('aria-activedescendant');
		}
		void this.loadRows();
	}

	private async loadRows(): Promise<void> {
		if (this.loading) {
			return;
		}
		this.loading = true;
		try {
			for (;;) {
				const current = this.rows.get(this.selected);
				const row = current?.load ? current : Array.from(this.rows.values()).find(row => row.load);
				if (!row?.load) {
					break;
				}
				const load = row.load;
				row.load = undefined;
				await load();
			}
		} finally {
			this.loading = false;
		}
	}
}
