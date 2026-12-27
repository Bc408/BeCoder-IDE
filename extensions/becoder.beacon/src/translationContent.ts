/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkMath from 'remark-math';
import remarkGfm from 'remark-gfm';
import remarkDirective from 'remark-directive';
import { fromHtml } from 'hast-util-from-html';
import type { StatementRead, StatementLanguage, StatementVersion } from 'becoder-oj-connect';
import type { Connection } from './connection';
import { translationSystemPrompt } from './translationPrompts';

export interface TranslationPart { id: string; text: string }
export interface TranslationBatch { id: string; from: StatementLanguage; to: StatementLanguage; parts: readonly TranslationPart[]; protected: Readonly<Record<string, string>>; maxOutputTokens: number }
export interface TranslationRepair { previous: string; failures: readonly TranslationFailureDetail[] }
export interface TranslationFailureDetail {
	code: 'translation-invalid-output' | 'translation-incomplete' | 'translation-protected-content' | 'translation-invalid-structure' | 'translation-missing-prose';
	issue: 'json' | 'parts' | 'part-id' | 'empty-part' | 'unknown-token' | 'duplicate-token' | 'missing-token' | 'token-order' | 'numeric' | 'missing-prose' | 'structure' | 'attribute-newline';
	numericReason?: 'added-digits' | 'sign' | 'decimal' | 'joined';
	partId?: string;
	expectedTokens?: number;
	actualTokens?: number;
	missingTokens?: readonly string[];
}
export class TranslationValidationError extends Error {
	constructor(readonly detail: TranslationFailureDetail) { super(detail.code + (detail.code === 'translation-protected-content' ? ':' + detail.issue : '')); }
}
interface PendingTranslationBatch extends TranslationBatch { parts: TranslationPart[]; protected: Record<string, string> }
interface ProtectionRule { expression?: boolean; kind: 'atom' | 'open' | 'close' | 'fixed'; parent: string; zone: number; pair?: string }
interface Slot { partId: string; field: 'title' | 'heading' | 'content'; sectionIndex?: number; start: number; end: number; html: boolean; attribute?: 'quoted' | 'unquoted'; tokens: string[]; delimiters: Record<string, string>; rules: Record<string, ProtectionRule> }
export interface PreparedTranslationContent { parts: TranslationPart[]; protected: Record<string, string>; slots: Slot[] }
export interface PreparedStatementTranslation extends PreparedTranslationContent { source: StatementRead; target: StatementLanguage }
interface TreeNode { type: string; tagName?: string; value?: string; name?: string; referenceType?: string; attributes?: Record<string, string>; data?: { directiveLabel?: boolean }; children?: TreeNode[]; position?: { start: { offset?: number }; end: { offset?: number } } }
interface Range { start: number; end: number }
interface Delimiter extends Range { text: string; side?: 'open' | 'close'; pair?: string }
interface Group { range: Range; text: Range[]; html: boolean; attribute?: Slot['attribute']; delimiters: Delimiter[] }
const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkMath).use(remarkDirective);
const protectedTags = new Set(['pre', 'code', 'var', 'math', 'svg', 'script', 'style', 'textarea']);
const blocks = new Set(['p', 'li', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'div', 'section', 'blockquote', 'summary', 'caption', 'ul', 'ol', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'details', 'article', 'header', 'footer', 'figure', 'figcaption', 'dl', 'dt', 'dd', 'pre', 'hr']);
const protectedTokenPattern = /__BC(?:\d+_)*\d+__/g;
export const decimalLiteral = /[+-]?(?:\p{Nd}+(?:[.,]\p{Nd}+)*|\.\p{Nd}+)(?:[eE][+-]?\p{Nd}+)?/u;
const numericAtom = new RegExp('^' + decimalLiteral.source + '$', 'u');
// Match decimal digits across scripts, but keep entity names and URL schemes ASCII.
const inlineAtomPattern = new RegExp([
	/\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|(?<!\\)\$\$[\s\S]*?(?<!\\)\$\$|(?<!\\)\$[^\r\n$]*?(?<!\\)\$|\\[!-/:-@[-`{-~]/.source,
	/&(?:#\d+|#[xX][a-fA-F0-9]+|[a-zA-Z][a-zA-Z\d]*);|[hH][tT][tT][pP][sS]?:\/\/[^\s<>]+/.source,
	decimalLiteral.source,
	/\r\n|\r|\n/.source
].join('|'), 'gu');
const callouts = new Set(['info', 'warning', 'success', 'error']);
const bounds = (node: TreeNode): Range | undefined => {
	const start = node.position?.start.offset, end = node.position?.end.offset;
	return start === undefined || end === undefined ? undefined : { start, end };
};
const visibleText = (node: TreeNode): string => node.type === 'text' ? node.value ?? '' : (node.children ?? []).map(visibleText).join('');
function editable(node: TreeNode, raw: string): Range[] {
	if (protectedTags.has(node.tagName ?? '') || ['code', 'inlineCode', 'math', 'inlineMath'].includes(node.type)) { return []; }
	// Automatic links use their visible address as the destination, unlike a translated link label.
	if (node.type === 'link') { const range = bounds(node); if (range && !raw.slice(range.start, range.end).startsWith('[')) { return []; } }
	if (node.type === 'text') { const range = bounds(node); return range ? [range] : []; }
	return (node.children ?? []).flatMap(child => editable(child, raw));
}
function protectedHtmlRanges(raw: string): Range[] {
	const ranges: Range[] = [];
	const walk = (node: TreeNode) => {
		if (protectedTags.has(node.tagName ?? '')) { const range = bounds(node); if (range) { ranges.push(range); } return; }
		for (const child of node.children ?? []) { walk(child); }
	};
	walk(fromHtml(raw, { fragment: true }) as unknown as TreeNode); return ranges;
}
function excludeRanges(ranges: Range[], excluded: Range[]): Range[] {
	const result: Range[] = [];
	for (const range of ranges) {
		let cursor = range.start, low = 0, high = excluded.length;
		while (low < high) {
			const middle = (low + high) >>> 1;
			if (excluded[middle].end <= cursor) { low = middle + 1; } else { high = middle; }
		}
		for (let index = low; index < excluded.length && excluded[index].start < range.end; index++) {
			if (cursor < excluded[index].start) { result.push({ start: cursor, end: excluded[index].start }); }
			cursor = Math.max(cursor, excluded[index].end);
		}
		if (cursor < range.end) { result.push({ start: cursor, end: range.end }); }
	}
	return result;
}
function structure(raw: string, html: boolean): string {
	const contentShape = (children: unknown[]): unknown[] => {
		const structural = children.filter(child => !Array.isArray(child) || child[0] !== 'text');
		// Articles or spacing around inline markup can disappear in translation.
		// Preserve the markup hierarchy and require text in text-only leaves.
		const block = (child: unknown) => Array.isArray(child) && (child[0] === 'element' ? blocks.has(child[1]) : ['paragraph', 'heading', 'list', 'listItem', 'table', 'tableRow', 'tableCell', 'blockquote', 'code', 'math'].includes(child[0]) || String(child[0]).endsWith('Directive'));
		// Host-owned blocks keep their order. Inline identities and parent ownership
		// are checked per slot; their natural-language order is not a document shape.
		const result: unknown[] = [], inline: unknown[] = [];
		const finish = () => { result.push(...inline.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))); inline.length = 0; };
		for (const child of structural) { if (block(child)) { finish(); result.push(child); } else { inline.push(child); } }
		finish(); return structural.length ? result : children.slice(0, 1);
	};
	const shape = (node: TreeNode): unknown => {
		const children: unknown[] = [], stack = [{ tag: '', children }];
		for (const child of node.children ?? []) {
			const opening = !html && child.type === 'html' && /^<(em|strong)>$/.exec(child.value ?? '');
			const closing = !html && child.type === 'html' && /^<\/(em|strong)>$/.exec(child.value ?? '');
			// The only generated inline HTML is an AST-confirmed emphasis boundary.
			// Compare its exact nesting with Markdown emphasis, rather than its spelling.
			if (opening) {
				const nested: unknown[] = [opening[1] === 'em' ? 'emphasis' : 'strong', ''];
				stack.at(-1)!.children.push(nested); stack.push({ tag: opening[1], children: nested });
			} else if (closing && stack.at(-1)!.tag === closing[1]) {
				const nested = stack.pop()!.children; nested.splice(2, nested.length - 2, ...contentShape(nested.slice(2)));
			}
			else { stack.at(-1)!.children.push(shape(child)); }
		}
		const directive = node.type.endsWith('Directive') ? [node.name, Object.entries(node.attributes ?? {}).map(([key, value]) => [key, node.type === 'containerDirective' && callouts.has(node.name ?? '') && key === 'title' && value ? 'translated-title' : value])] : [];
		return [node.type, node.tagName ?? '', ...contentShape(children), ...directive, ...(stack.length > 1 ? ['unclosed-emphasis'] : [])];
	};
	return JSON.stringify(shape((html ? fromHtml(raw, { fragment: true }) : markdown.parse(raw)) as unknown as TreeNode));
}
function emphasisDelimiters(node: TreeNode): Delimiter[] {
	const range = bounds(node), width = node.type === 'strong' ? 2 : node.type === 'emphasis' ? 1 : 0;
	const tag = node.type === 'strong' ? 'strong' : 'em';
	return [...(range && width ? [{ start: range.start, end: range.start + width, text: '<' + tag + '>', side: 'open' as const, pair: 'm' + range.start }, { start: range.end - width, end: range.end, text: '</' + tag + '>', side: 'close' as const, pair: 'm' + range.start }] : []), ...(node.children ?? []).flatMap(emphasisDelimiters)];
}

/** Source AST ranges separate whole immutable atoms from paired inline syntax. */
function protectionSource(raw: string, html: boolean, additional: readonly Range[] = []): { atoms: Range[]; syntax: Delimiter[] } {
	const atoms: Range[] = [], markdownTree = html ? undefined : markdown.parse(raw) as unknown as TreeNode;
	const opaque = (node: TreeNode) => {
		const range = bounds(node);
		if (range && (['code', 'inlineCode', 'math', 'inlineMath', 'image', 'definition'].includes(node.type) || node.type === 'link' && !raw.slice(range.start, range.end).startsWith('['))) { atoms.push(range); return; }
		for (const child of node.children ?? []) { opaque(child); }
	};
	if (markdownTree) { opaque(markdownTree); }
	// Markdown owns literal code/math syntax. Hide it from the HTML parser while
	// retaining UTF-16 offsets, so a literal <code> cannot swallow later prose.
	let htmlInput = raw;
	for (const range of atoms.slice().reverse()) { htmlInput = htmlInput.slice(0, range.start) + raw.slice(range.start, range.end).replace(/[^\r\n]/g, ' ') + htmlInput.slice(range.end); }
	atoms.push(...protectedHtmlRanges(htmlInput));
	const syntax: Delimiter[] = [];
	const htmlWalk = (node: TreeNode) => {
		if (protectedTags.has(node.tagName ?? '')) { return; }
		const range = bounds(node);
		if (html && node.type === 'text' && range) {
			for (const match of raw.slice(range.start, range.end).matchAll(/&(?:#x[a-f0-9]+|#\d+|[a-z][a-z\d]*);?/gi)) {
				if (match[0].endsWith(';')) { continue; }
				const decoded = visibleText(fromHtml(match[0], { fragment: true }) as unknown as TreeNode);
				if (decoded === match[0]) { continue; }
				// HTML may consume only a prefix, such as &copy in &copywriting.
				// Preserve that source spelling while leaving its prose suffix editable.
				let suffix = 0;
				while (!match[0].startsWith('&#') && suffix < decoded.length && decoded[decoded.length - suffix - 1] === match[0][match[0].length - suffix - 1]) { suffix++; }
				const start = range.start + match.index;
				atoms.push({ start, end: start + match[0].length - suffix });
			}
		}
		if (node.tagName && range) {
			const value = raw.slice(range.start, range.end), opening = /^<[a-z][\w:-]*(?:"[^"]*"|'[^']*'|[^'">])*>/i.exec(value);
			const closing = new RegExp('</' + node.tagName + '[ \\t\\r\\n]*>$', 'i').exec(value);
			if (opening && closing && closing.index >= opening[0].length) {
				const pair = 'h' + range.start;
				syntax.push({ start: range.start, end: range.start + opening[0].length, text: opening[0], side: 'open', pair }, { start: range.start + closing.index, end: range.end, text: closing[0], side: 'close', pair });
			} else if (node.tagName === 'img') { atoms.push(range); }
		}
		for (const child of node.children ?? []) { htmlWalk(child); }
	};
	htmlWalk(fromHtml(htmlInput, { fragment: true }) as unknown as TreeNode);
	if (!html) {
		const walk = (node: TreeNode) => {
			const range = bounds(node);
			if (range && (['code', 'inlineCode', 'math', 'inlineMath', 'image', 'definition'].includes(node.type) || node.type === 'link' && !raw.slice(range.start, range.end).startsWith('['))) { return; }
			if (range && ['link', 'linkReference'].includes(node.type) && node.children?.length) {
				const first = bounds(node.children[0]), last = bounds(node.children.at(-1)!);
				if (first && last) {
					const pair = 'l' + range.start;
					const closing = node.type === 'linkReference' && node.referenceType !== 'full' ? '][' + raw.slice(range.start + 1, last.end) + ']' : raw.slice(last.end, range.end);
					syntax.push({ start: range.start, end: first.start, text: raw.slice(range.start, first.start), side: 'open', pair }, { start: last.end, end: range.end, text: closing, side: 'close', pair });
				}
			}
			for (const child of node.children ?? []) { walk(child); }
		};
		walk(markdownTree!);
	}
	// A literal marker inside a source attribute/destination is already immutable
	// as part of that complete delimiter, and must not split its pairing boundary.
	atoms.push(...Array.from(raw.matchAll(protectedTokenPattern), match => ({ start: match.index, end: match.index + match[0].length })).filter(range => !syntax.some(item => item.start <= range.start && item.end >= range.end)));
	atoms.push(...additional);
	const merged: Range[] = [];
	for (const item of atoms.sort((a, b) => a.start - b.start || b.end - a.end)) {
		const previous = merged.at(-1);
		if (previous && previous.end > item.start) { previous.end = Math.max(previous.end, item.end); } else { merged.push({ ...item }); }
	}
	return { atoms: merged, syntax: syntax.filter(item => excludeRanges([item], merged).some(range => range.start === item.start && range.end === item.end)) };
}
function directiveTitle(node: TreeNode, raw: string): Group | undefined {
	if (node.type !== 'containerDirective' || !callouts.has(node.name ?? '') || !node.attributes?.title) { return undefined; }
	const range = bounds(node);
	if (!range) { return undefined; }
	const name = /^:{3,}[a-z][a-z\d-]*/i.exec(raw.slice(range.start, range.end));
	if (!name) { return undefined; }
	const label = node.children?.[0];
	let cursor = label?.data?.directiveLabel ? bounds(label)!.end : range.start + name[0].length;
	if (raw[cursor++] !== '{') { return undefined; }
	let result: Group | undefined;
	// The directive AST has already confirmed this single-line opening syntax.
	// Locate values without interpreting quoted title-like text in other attributes.
	while (cursor < range.end) {
		while (raw[cursor] === ' ' || raw[cursor] === '\t') { cursor++; }
		if (raw[cursor] === '}' || /[\r\n]/.test(raw[cursor])) { break; }
		const start = cursor;
		while (cursor < range.end && !/[\t =}\r\n]/.test(raw[cursor])) { cursor++; }
		const key = raw.slice(start, cursor);
		while (raw[cursor] === ' ' || raw[cursor] === '\t') { cursor++; }
		if (raw[cursor] !== '=') { continue; }
		cursor++;
		while (raw[cursor] === ' ' || raw[cursor] === '\t') { cursor++; }
		const quote = raw[cursor] === '"' || raw[cursor] === "'" ? raw[cursor++] : '';
		const valueStart = cursor;
		while (cursor < range.end && (quote ? raw[cursor] !== quote : !/[\t }\r\n]/.test(raw[cursor]))) { cursor++; }
		if (key === 'title') { const value = { start: valueStart, end: cursor }; result = { range: value, text: [value], html: false, attribute: quote ? 'quoted' : 'unquoted', delimiters: [] }; }
		if (quote) { cursor++; }
	}
	return result;
}
function groups(raw: string, html: boolean): Group[] {
	const tree = (html ? fromHtml(raw, { fragment: true }) : markdown.parse(raw)) as unknown as TreeNode;
	const result: Group[] = [];
	const quoteContinuations = new Map<number, Delimiter>();
	const containsBlock = (node: TreeNode): boolean => blocks.has(node.tagName ?? '') || (node.children ?? []).some(containsBlock);
	const walk = (node: TreeNode) => {
		if (protectedTags.has(node.tagName ?? '') || ['code', 'inlineCode', 'math', 'inlineMath'].includes(node.type)) { return; }
		if (!html && node.type === 'blockquote') {
			const range = bounds(node);
			if (range) {
				for (const match of raw.slice(range.start, range.end).matchAll(/(?:\r\n|\r|\n)[ \t]*(?:>[ \t]*)+/g)) {
					const start = range.start + match.index;
					quoteContinuations.set(start, { start, end: start + match[0].length, text: match[0] });
				}
			}
		}
		if (!html) { const title = directiveTitle(node, raw); if (title) { result.push(title); } }
		if (!html && node.type === 'html') {
			const range = bounds(node);
			if (range) { for (const group of groups(raw.slice(range.start, range.end), true)) { result.push({ range: { start: group.range.start + range.start, end: group.range.end + range.start }, text: group.text.map(piece => ({ start: piece.start + range.start, end: piece.end + range.start })), html: true, delimiters: [] }); } }
			return;
		}
		if (html && node.children) {
			let run: TreeNode[] = [];
			const finish = () => {
				if (!run.length) { return; }
				const first = bounds(run[0]), last = bounds(run.at(-1)!);
				const text = run.flatMap(child => editable(child, raw));
				if (first && last && text.length) { result.push({ range: { start: first.start, end: last.end }, text, html: true, delimiters: [] }); }
				run = [];
			};
			for (const child of node.children) {
				if (containsBlock(child)) { finish(); walk(child); } else { run.push(child); }
			}
			finish(); return;
		}
		const isGroup = !html && ['paragraph', 'heading', 'tableCell'].includes(node.type);
		if (isGroup) { const range = bounds(node), text = editable(node, raw); if (range && text.length) { result.push({ range, text, html, delimiters: emphasisDelimiters(node) }); } return; }
		for (const child of node.children ?? []) { walk(child); }
	};
	walk(tree);
	for (const group of result) {
		group.delimiters.push(...[...quoteContinuations.values()].filter(item => item.start >= group.range.start && item.end <= group.range.end));
	}
	return result.sort((left, right) => left.range.start - right.range.start);
}
function createTranslationContent(input: string, selectionAtoms?: RegExp, additional?: readonly Range[]) {
	// A selected expression such as 1 ≤ n ≤ 100 must win over its leading numeric literal.
	const atoms = selectionAtoms ? new RegExp(selectionAtoms.source + '|' + inlineAtomPattern.source, 'gu') : inlineAtomPattern;
	const occupiedPrefixes = new Set(Array.from(input.matchAll(protectedTokenPattern), match => match[0].replace(/\d+__$/, '')));
	let prefix = '__BC', namespace = 0, nextToken = 0;
	while (occupiedPrefixes.has(prefix)) { prefix = '__BC' + ++namespace + '_'; }
	const prepared: PreparedTranslationContent = { parts: [], protected: {}, slots: [] };
	const sources = new Map<string, ReturnType<typeof protectionSource>>();
	const add = (raw: string, range: Range, textRanges: Range[], field: Slot['field'], sectionIndex: number | undefined, html: boolean, syntax: Delimiter[] = [], attribute?: Slot['attribute']) => {
		let cursor = range.start, text = '', zone = 0;
		const tokens: string[] = [], delimiters: Record<string, string> = {}, rules: Record<string, ProtectionRule> = {}, stack: string[] = [], pairs = new Map<string, string>();
		const sourceKey = (html ? 'html:' : 'markdown:') + raw;
		if (!sources.has(sourceKey)) { sources.set(sourceKey, protectionSource(raw, html, additional)); }
		const source = sources.get(sourceKey)!;
		const replacements = [...source.syntax, ...syntax].filter(item => excludeRanges([item], source.atoms).some(range => range.start === item.start && range.end === item.end)).sort((a, b) => a.start - b.start);
		const specials = [...source.atoms.map(item => ({ ...item, atom: true as const })), ...replacements.map(item => ({ ...item, atom: false as const }))].filter(item => item.start >= range.start && item.end <= range.end).sort((a, b) => a.start - b.start);
		const pairCounts = new Map<string, number>();
		for (const item of specials) { if (!item.atom && item.pair) { pairCounts.set(item.pair, (pairCounts.get(item.pair) ?? 0) + 1); } }
		const emit = (value: string, kind: ProtectionRule['kind'], delimiter?: Delimiter) => {
			if (!value) { return ''; }
			// In a plain selection the model sees no atom values, so it cannot safely reorder them.
			if (selectionAtoms && kind === 'atom') { kind = 'fixed'; }
			const key = prefix + nextToken++ + '__', pair = delimiter?.pair ? pairs.get(delimiter.pair) : undefined;
			prepared.protected[key] = value; tokens.push(key);
			if (kind === 'close' && (!pair || stack.pop() !== pair)) { throw new Error('translation-invalid-structure'); }
			const expression = selectionAtoms && (/^[a-zA-Z]\w*\s*(?:[+*/%^=<>≤≥≠−-]|!=)/.test(value)
				|| (/^[+-]?\.?\p{Nd}/u.test(value) && !numericAtom.test(value)));
			rules[key] = { kind, ...(expression && { expression: true }), parent: stack.at(-1) ?? '', zone, ...(pair ? { pair } : {}) };
			if (kind === 'open') { pairs.set(delimiter!.pair!, key); stack.push(key); }
			if (kind === 'fixed') { zone++; }
			if (delimiter && delimiter.text !== value) { delimiters[key] = delimiter.text; }
			return key;
		};
		const preserve = (value: string, start: number) => {
			let current = start, result = '';
			const end = start + value.length;
			for (const item of specials) {
				if (item.end <= current || item.start >= end) { continue; }
				if (item.start < current || item.end > end) { throw new Error('translation-invalid-structure'); }
				result += emit(raw.slice(current, item.start), 'fixed');
				// HTML can span Markdown paragraphs. A boundary whose counterpart
				// belongs to another slot stays fixed rather than movable or unpaired.
				result += emit(raw.slice(item.start, item.end), item.atom ? 'atom' : item.pair && pairCounts.get(item.pair) === 2 ? item.side ?? 'fixed' : 'fixed', item.atom ? undefined : item);
				current = item.end;
			}
			return result + emit(raw.slice(current, end), 'fixed');
		};
		const excluded = [...source.atoms, ...replacements.filter(item => !item.side)].sort((a, b) => a.start - b.start);
		for (const piece of excludeRanges(textRanges, excluded).sort((a, b) => a.start - b.start)) {
			if (piece.start < cursor || piece.end > range.end) { throw new Error('translation-invalid-structure'); }
			text += preserve(raw.slice(cursor, piece.start), cursor);
			text += raw.slice(piece.start, piece.end).replace(atoms, value => emit(value, /[\r\n]/.test(value) ? 'fixed' : 'atom'));
			cursor = piece.end;
		}
		text += preserve(raw.slice(cursor, range.end), cursor);
		if (stack.length) { throw new Error('translation-invalid-structure'); }
		if (!text.replace(protectedTokenPattern, '').trim()) { return; }
		const id = String(prepared.parts.length + 1);
		prepared.parts.push({ id, text }); prepared.slots.push({ partId: id, field, sectionIndex, start: range.start, end: range.end, html, attribute, tokens, delimiters, rules });
	};
	const plain = (raw: string, field: Slot['field'], sectionIndex?: number) => add(raw, { start: 0, end: raw.length }, [{ start: 0, end: raw.length }], field, sectionIndex, false);
	return { prepared, add, plain };
}

/** A single plain-text slot without a problem identity, samples or cached version. */
export function prepareTranslationText(raw: string, extraAtoms: RegExp, additional?: readonly Range[]) {
	const { prepared, plain } = createTranslationContent(raw, extraAtoms, additional);
	plain(raw, 'content');
	const prose = prepared.parts[0]?.text.replace(protectedTokenPattern, ' ') ?? '';
	const restore = (verified: string) => verified.replace(protectedTokenPattern, key => prepared.protected[key]);
	return { prepared, prose, restore };
}

export function prepareStatementTranslation(input: StatementRead, target: StatementLanguage): PreparedStatementTranslation {
	if (!['zh-CN', 'en'].includes(target) || input.version.language === target || input.version.origin !== 'site') { throw new Error('translation-invalid-source'); }
	const { prepared, add, plain } = createTranslationContent(JSON.stringify(input));
	plain(input.version.title, 'title');
	input.version.sections.forEach((section, index) => {
		if (section.heading) { plain(section.heading, 'heading', index); }
		for (const group of groups(section.content, section.format === 'html')) { add(section.content, group.range, group.text, 'content', index, group.html, group.delimiters, group.attribute); }
	});
	return { source: structuredClone(input), target, ...prepared };
}
export function translationPayload(batch: TranslationBatch, source: StatementRead, repair?: TranslationRepair): string {
	return JSON.stringify({ from: batch.from, to: batch.to, parts: batch.parts, protected: batch.protected, context: { title: source.version.title, samples: source.samples, limits: source.limits, interactive: source.interactive }, ...(repair ? { repair } : {}) });
}
/** Planning heuristic: roughly three ASCII characters per token, extra punctuation weight, two per BMP character.
 * This is deliberately conservative for ordinary problem prose, not a tokenizer or a guarantee of service usage.
 */
export function estimateTranslationTokens(text: string): number {
	let units = 0;
	const asciiWord = /[a-z0-9\s]/i;
	for (const character of text) {
		const point = character.codePointAt(0)!;
		if (point > 127) { units += point > 65535 ? 18 : 12; }
		else { units += asciiWord.test(character) ? 2 : 4; }
	}
	return Math.ceil(units / 6);
}
export function translationBudget(connection: Connection) {
	const capabilities = connection.capabilities, inputLimit = capabilities?.maxInputTokens ?? 24576, contextWindow = capabilities?.contextWindow ?? 32768;
	const serviceOutputLimit = capabilities?.maxOutputTokens ?? 8192, explicitOutputLimit = connection.parameters.maxOutputTokens;
	if (![inputLimit, contextWindow, serviceOutputLimit, explicitOutputLimit ?? serviceOutputLimit].every(value => Number.isSafeInteger(value) && value > 0) || explicitOutputLimit !== undefined && explicitOutputLimit > serviceOutputLimit) { throw new Error('translation-capacity'); }
	const outputLimit = explicitOutputLimit ?? serviceOutputLimit;
	// Reasoning shares the output allowance. Unknown/custom defaults must not be
	// squeezed into a text-only estimate, even for a very short statement.
	const preserveReasoningBudget = connection.provider === 'custom' || connection.translationThinking === 'model-default' && connection.modelSettings?.thinking !== 'disabled';
	const requestedOutput = (estimated: number) => preserveReasoningBudget ? outputLimit : estimated;
	const fits = (input: number, output: number) => input <= inputLimit && output <= outputLimit && input + requestedOutput(output) <= contextWindow;
	return { fits, requestedOutput, softOutputTarget: Math.min(3072, outputLimit) };
}
export function translationBatches(prepared: PreparedStatementTranslation, connection: Connection): readonly TranslationBatch[] {
	const { fits, requestedOutput, softOutputTarget } = translationBudget(connection);
	const batches: TranslationBatch[] = [];
	const emptyBatch = (): PendingTranslationBatch => ({ id: String(batches.length + 1), from: prepared.source.version.language, to: prepared.target, parts: [], protected: {}, maxOutputTokens: 0 });
	// Account for protocol framing, JSON escaping and target-language expansion separately.
	const baseInput = estimateTranslationTokens(translationSystemPrompt) + estimateTranslationTokens(translationPayload(emptyBatch(), prepared.source)) + 128;
	const baseOutput = estimateTranslationTokens('{"parts":[]}') + 128, expansion = prepared.target === 'zh-CN' ? 2 : 1.5;
	const tokensByPart = new Map(prepared.slots.map(slot => [slot.partId, slot.tokens]));
	let current = emptyBatch(), inputTokens = baseInput, outputTokens = baseOutput;
	const finish = () => { current.maxOutputTokens = requestedOutput(outputTokens); batches.push(current); current = emptyBatch(); inputTokens = baseInput; outputTokens = baseOutput; };
	for (const part of prepared.parts) {
		const protectedEntries: [string, string][] = [];
		let partInput = estimateTranslationTokens(JSON.stringify(part)) + 1, protectedOutput = 0;
		for (const key of tokensByPart.get(part.id) ?? []) {
			const value = prepared.protected[key];
			protectedEntries.push([key, value]);
			partInput += estimateTranslationTokens(JSON.stringify(key) + ':' + JSON.stringify(value)) + 1;
			protectedOutput += estimateTranslationTokens(key);
		}
		const naturalText = part.text.replace(protectedTokenPattern, '');
		const partOutput = estimateTranslationTokens(JSON.stringify({ id: part.id, text: '' })) + Math.ceil(estimateTranslationTokens(JSON.stringify(naturalText).slice(1, -1)) * expansion) + protectedOutput + 1;
		if (!fits(baseInput + partInput, baseOutput + partOutput)) { throw new Error('translation-capacity'); }
		if (current.parts.length && (!fits(inputTokens + partInput, outputTokens + partOutput) || outputTokens >= softOutputTarget / 2 && outputTokens + partOutput > softOutputTarget)) { finish(); }
		current.parts.push(part);
		for (const [key, value] of protectedEntries) { current.protected[key] = value; }
		inputTokens += partInput; outputTokens += partOutput;
	}
	if (current.parts.length) { finish(); }
	return batches;
}
function escapeText(value: string, html: boolean): string {
	return html ? value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : value.replace(/&/g, '&amp;').replace(/[\\`*_{}\[\]<>$|#!+\-.]/g, '\\$&');
}
function escapeAttribute(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function numericFrame(text: string, protectedContent: Readonly<Record<string, string>>, original: string, rules: Record<string, ProtectionRule>): string[][] {
	const wordHyphens = new Map(Array.from(original.matchAll(new RegExp('([a-z]+)-(' + protectedTokenPattern.source + ')', 'gi')), match => [match[2], match[1] + '-']));
	const frame: string[][] = [];
	let gap = '';
	for (const piece of text.split(new RegExp('(' + protectedTokenPattern.source + ')', 'g'))) {
		if (!Object.hasOwn(protectedContent, piece)) { gap += piece; continue; }
		const value = protectedContent[piece];
		const entity = /^&(?:#\d+|#x[a-f0-9]+|[a-z][a-z\d]*);?$/i.test(value) ? visibleText(fromHtml(value, { fragment: true }) as unknown as TreeNode) : undefined;
		if (!rules[piece]?.expression && !numericAtom.test(entity ?? value) && !/^<(?:var|math|code)\b/i.test(value) && !/^(?:`|\$|\\[([])/.test(value)) {
			if (rules[piece]?.kind === 'open' || rules[piece]?.kind === 'close') { continue; }
			gap += entity ?? (/^\\[!-/:-@[-`{-~]$/.test(value) ? value.slice(1) : ' ');
			continue;
		}
		let sign = /[+\-−＋－]$/.exec(gap.trimEnd())?.[0] ?? '';
		// An original compound such as "length-N" may translate without its word
		// hyphen. Only that exact source prefix is exempt, never an added minus.
		if (sign === '-' && wordHyphens.has(piece) && gap.endsWith(wordHyphens.get(piece)!)) { sign = ''; }
		frame.push([piece, sign, gap.endsWith('.') ? '.' : '', frame.length && /^(?:|\.|[eE][+-]?)$/.test(gap) ? frame.at(-1)![0] + ':' + (gap || 'joined') : '']);
		gap = '';
	}
	return frame.sort((a, b) => a[0].localeCompare(b[0]));
}

function numericMismatch(raw: string, original: string, prepared: PreparedTranslationContent, slot: Slot): TranslationFailureDetail['numericReason'] {
	if (/\p{Nd}/u.test(raw.replace(protectedTokenPattern, ''))) { return 'added-digits'; }
	// Token identity and multiplicity have already been checked. Compare the
	// sorted frames so natural word order changes remain valid.
	const expected = numericFrame(original, prepared.protected, original, slot.rules);
	const actual = numericFrame(raw, prepared.protected, original, slot.rules);
	for (const token of slot.tokens) {
		if (!slot.rules[token]?.expression) { continue; }
		const edge = (text: string) => /^[+\-−＋－*/%^=<>≤≥≠]/.exec(text.slice(text.indexOf(token) + token.length).trimStart())?.[0];
		if (edge(raw) !== edge(original)) { return 'sign'; }
	}
	for (const [index, [, sign, decimal, join]] of actual.entries()) {
		if (sign !== expected[index][1]) { return 'sign'; }
		if (decimal !== expected[index][2]) { return 'decimal'; }
		if (join !== expected[index][3]) { return 'joined'; }
	}
	return undefined;
}

function validProtectionOrder(slot: Slot, tokens: string[]): boolean {
	const stack: string[] = []; let zone = 0;
	for (const token of tokens) {
		const rule = slot.rules[token];
		if (rule.kind === 'close' && stack.pop() !== rule.pair) { return false; }
		if (rule.parent !== (stack.at(-1) ?? '') || rule.zone !== zone) { return false; }
		if (rule.kind === 'open') { stack.push(token); }
		if (rule.kind === 'fixed') { zone++; }
	}
	return stack.length === 0;
}
function validHtmlEntityBoundaries(prepared: PreparedTranslationContent, slot: Slot, text: string): boolean {
	if (!slot.html) { return true; }
	const pieces = text.split(new RegExp('(' + protectedTokenPattern.source + ')', 'g'));
	const restored = pieces.map(piece => Object.hasOwn(prepared.protected, piece) ? slot.delimiters[piece] ?? prepared.protected[piece] : escapeText(piece, true));
	for (let index = 0; index < pieces.length; index++) {
		const value = prepared.protected[pieces[index]];
		if (!value || !/^&(?:#\d+|#x[a-f0-9]+|[a-z][a-z\d]*)$/i.test(value)) { continue; }
		let suffix = '';
		for (let next = index + 1; next < restored.length; next++) {
			const prefix = /^[a-z\d]*;?/i.exec(restored[next])![0]; suffix += prefix;
			if (prefix.length < restored[next].length || prefix.endsWith(';')) { break; }
		}
		// Restoring source bytes must not let the following translated text extend
		// the reference, for example &#x31 + cm or &not + in;.
		if (suffix && visibleText(fromHtml(value + suffix, { fragment: true }) as unknown as TreeNode) !== visibleText(fromHtml(value, { fragment: true }) as unknown as TreeNode) + suffix) { return false; }
	}
	return true;
}
/** Validated parts may be retained only inside their still-active translation task. */
export function validateTranslationPart(prepared: PreparedTranslationContent, part: TranslationPart): TranslationPart {
	const slot = prepared.slots.find(slot => slot.partId === part.id), original = prepared.parts.find(value => value.id === part.id);
	if (!slot || !original) { throw new TranslationValidationError({ code: 'translation-invalid-output', issue: 'part-id' }); }
	if (!part.text.trim()) { throw new TranslationValidationError({ code: 'translation-invalid-output', issue: 'empty-part', partId: slot.partId }); }
	if (slot.attribute && /[\r\n]/.test(part.text)) { throw new TranslationValidationError({ code: 'translation-invalid-structure', issue: 'attribute-newline', partId: slot.partId }); }
	const wrapped = part.text.replace(/\r\n?/g, '\n');
	if (/\n[ \t]*(?:\n|(?:[-+*]|\d+[.)]|#{1,6}|>|```|~~~)(?:[ \t]|$))/.test(wrapped)) { throw new TranslationValidationError({ code: 'translation-invalid-structure', issue: 'structure', partId: slot.partId }); }
	// Source line breaks live behind protected markers; only model-added wrapping is normalized.
	const raw = wrapped.replace(/[ \t]*\n[ \t]*/g, ' '), tokens = raw.match(protectedTokenPattern) ?? [];
	const expected = new Set(slot.tokens), actual = new Set(tokens);
	const issue = tokens.some(token => !expected.has(token)) ? 'unknown-token' : actual.size !== tokens.length ? 'duplicate-token' : tokens.length !== slot.tokens.length ? 'missing-token' : !validProtectionOrder(slot, tokens) ? 'token-order' : undefined;
	if (issue) { throw new TranslationValidationError({ code: 'translation-protected-content', issue, partId: slot.partId, expectedTokens: slot.tokens.length, actualTokens: tokens.length, ...(issue === 'missing-token' ? { missingTokens: slot.tokens.filter(token => !actual.has(token)) } : {}) }); }
	const numericReason = numericMismatch(raw, original.text, prepared, slot);
	if (numericReason) { throw new TranslationValidationError({ code: 'translation-protected-content', issue: 'numeric', numericReason, partId: slot.partId }); }
	if (!validHtmlEntityBoundaries(prepared, slot, raw)) { throw new TranslationValidationError({ code: 'translation-protected-content', issue: 'structure', partId: slot.partId }); }
	const prose = (text: string) => /\p{L}/u.test(text.replace(protectedTokenPattern, ''));
	if (prose(original.text) && !prose(raw)) { throw new TranslationValidationError({ code: 'translation-missing-prose', issue: 'missing-prose', partId: slot.partId }); }
	return { id: part.id, text: raw };
}
export function applyStatementTranslation(prepared: PreparedStatementTranslation, parts: readonly TranslationPart[]): StatementVersion {
	if (!Array.isArray(parts)) { throw new Error('translation-invalid-output'); }
	const values = new Map<string, string>(), partIds = new Set(prepared.parts.map(part => part.id));
	for (const part of parts) {
		if (!part || typeof part.text !== 'string' || !part.text.trim() || values.has(part.id) || !partIds.has(part.id)) { throw new Error('translation-invalid-output'); }
		values.set(part.id, validateTranslationPart(prepared, part).text);
	}
	if (values.size !== prepared.parts.length) { throw new Error('translation-incomplete'); }
	const source = structuredClone(prepared.source.version);
	let title = source.title;
	const sections = source.sections.map(section => ({ ...section }));
	for (const slot of prepared.slots.slice().reverse()) {
		const raw = values.get(slot.partId)!;
		const pattern = new RegExp('(' + protectedTokenPattern.source + ')', 'g');
		const restored = raw.split(pattern).map(piece => Object.hasOwn(prepared.protected, piece) ? slot.delimiters[piece] ?? prepared.protected[piece] : slot.attribute ? escapeAttribute(piece) : slot.field === 'content' ? escapeText(piece, slot.html) : piece).join('');
		const translated = slot.attribute === 'unquoted' ? '"' + restored + '"' : restored;
		if (slot.field === 'title') { title = translated; }
		else {
			const section = sections[slot.sectionIndex!], field = slot.field === 'heading' ? 'heading' : 'content';
			const previous = section[field] ?? ''; section[field] = previous.slice(0, slot.start) + translated + previous.slice(slot.end);
		}
	}
	for (let index = 0; index < sections.length; index++) {
		const original = prepared.source.version.sections[index], translated = sections[index];
		if (structure(original.content, original.format === 'html') !== structure(translated.content, translated.format === 'html')) { throw new TranslationValidationError({ code: 'translation-invalid-structure', issue: 'structure' }); }
	}
	return { language: prepared.target, origin: 'translation', title, sections };
}
