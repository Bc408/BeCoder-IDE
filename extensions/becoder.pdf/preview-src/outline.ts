/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors.
 *  Licensed under the Apache License, Version 2.0. See ../LICENSE.
 *--------------------------------------------------------------------------------------------*/

import type { PDFDocumentProxy } from 'pdfjs-dist';

type Destination = string | unknown[];
type Outline = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>;

export interface Bookmark {
	readonly index: number;
	readonly title: string;
	readonly page: number;
	readonly destination: Destination;
	readonly level: number;
	readonly parent: number;
	readonly count?: number;
	readonly items: Bookmark[];
}

/** Resolve in parallel, then publish a single pre-order index for all three navigation surfaces. */
export async function getSections(doc: PDFDocumentProxy, outline: Outline | null): Promise<Bookmark[]> {
	const stack = (outline ?? []).map(item => ({ item, parent: -1 })).reverse();
	const entries: typeof stack = [];
	while (stack.length) {
		const entry = stack.pop()!;
		const parent = entries.push(entry) - 1;
		for (let i = entry.item.items.length - 1; i >= 0; i--) {
			stack.push({ item: entry.item.items[i], parent });
		}
	}
	const pages = await Promise.all(entries.map(({ item }) => item.dest ? getPageNumber(doc, item.dest).catch(() => undefined) : undefined));
	const sections: Bookmark[] = [];
	const nearest: number[] = [];
	for (const [index, entry] of entries.entries()) {
		const { item } = entry;
		const parent = nearest[entry.parent] ?? -1;
		const page = pages[index];
		if (!item.dest || !page || !Number.isInteger(page) || page < 1 || page > doc.numPages) {
			// Promote children of folders and broken destinations without changing the PDF outline.
			nearest.push(parent);
			continue;
		}
		const ancestor = sections[parent];
		const section: Bookmark = {
			index: sections.length, title: item.title, page, destination: item.dest, parent, level: ancestor ? ancestor.level + 1 : 0,
			count: item.count, items: [],
		};
		ancestor?.items.push(section);
		nearest.push(sections.length);
		sections.push(section);
	}
	return sections;
}

async function getPageNumber(pdfDocument: PDFDocumentProxy, destination: Destination): Promise<number> {
	const [page] = (typeof destination === 'string' ? await pdfDocument.getDestination(destination) : destination) ?? [];
	return typeof page === 'number' ? page + 1 : await pdfDocument.getPageIndex(page as Parameters<PDFDocumentProxy['getPageIndex']>[0]) + 1;
}
