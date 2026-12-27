/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the MIT License. See LICENSE in the component root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Read an already authorized range without copying both of KaTeX's parallel trees.
 * Equations are atomic, including a selection whose endpoints are inside the visual tree.
 * The translation pipeline already protects TeX delimiters from both providers. */
export function readContentSelection(selection: Selection, range: Range): string {
	return readRange(range, () => selection.toString());
}

/** Read just the rendered statement, reusing the selection rules for equations. */
export function readContentBody(body: HTMLElement, excluded: string): string {
	const range = document.createRange();
	range.selectNodeContents(body);
	return readRange(range, () => '', excluded);
}

function readRange(range: Range, fallback: () => string, excluded?: string): string {
	const common = range.commonAncestorContainer;
	const parent = common instanceof Element ? common : common.parentElement;
	const root = parent?.closest('.katex, sup, sub') ?? parent;
	if (!root || (!excluded && !root.matches('.katex, sup, sub') && !root.querySelector('.katex, sup, sub'))) { return fallback(); }

	let result = '', separator = '', math = false;
	const append = (text: string) => {
		if (!text) { return; }
		if (separator && result && !result.endsWith('\n')) { result += separator; }
		separator = '';
		result += text;
	};
	const visit = (node: Node) => {
		if (!range.intersectsNode(node)) { return; }
		if (node instanceof Text) {
			const text = node.data.slice(node === range.startContainer ? range.startOffset : 0, node === range.endContainer ? range.endOffset : undefined);
			if (separator && !text.trim() && !node.parentElement?.closest('pre')) { return; }
			append(text);
			return;
		}
		if (!(node instanceof Element) || (excluded && node.matches(excluded)) || node.matches('script, style, [hidden], [aria-hidden="true"]')) { return; }
		if (node.classList.contains('katex')) {
			const tex = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
			const display = node.parentElement?.classList.contains('katex-display');
			append(tex ? (display ? `\\[${tex}\\]` : `\\(${tex}\\)`) : node.querySelector('.katex-html')?.textContent ?? '');
			math = true;
			return;
		}
		if (node.matches('br')) { separator = ''; result += '\n'; return; }
		const block = node.matches('p, li, h1, h2, h3, h4, h5, h6, div, section, blockquote, tr, pre');
		const boundary = node.matches('p') ? '\n\n' : '\n';
		if (block && !separator) { separator = boundary; }
		if (node.matches('sup, sub') && !node.querySelector('.katex')) {
			const part = range.cloneRange();
			if (!node.contains(part.startContainer)) { part.setStart(node, 0); }
			if (!node.contains(part.endContainer)) { part.setEnd(node, node.childNodes.length); }
			const text = part.toString();
			if (/^[\w+−=-]+$/.test(text)) {
				append(`\\({}${node.matches('sup') ? '^' : '_'}{${text}}\\)`);
				math = true;
				return;
			}
		}
		for (const child of node.childNodes) { visit(child); }
		if (block && !separator) { separator = boundary; }
		if (node.matches('th, td')) { separator = '\t'; }
	};
	visit(root);
	return math || excluded ? result : fallback();
}
