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
export interface TranslationBatchResult { id: string; parts: readonly TranslationPart[] }
interface PendingTranslationBatch extends TranslationBatch { parts: TranslationPart[]; protected: Record<string, string> }
interface Slot { partId: string; field: 'title' | 'heading' | 'content'; sectionIndex?: number; start: number; end: number; html: boolean; attribute?: 'quoted' | 'unquoted'; tokens: string[]; delimiters: Record<string, string> }
export interface PreparedStatementTranslation { source: StatementRead; target: StatementLanguage; parts: TranslationPart[]; protected: Record<string, string>; slots: Slot[]; prefix: string }
interface TreeNode { type: string; tagName?: string; value?: string; name?: string; attributes?: Record<string, string>; data?: { directiveLabel?: boolean }; children?: TreeNode[]; position?: { start: { offset?: number }; end: { offset?: number } } }
interface Range { start: number; end: number }
interface Delimiter extends Range { text: string }
interface Group { range: Range; text: Range[]; html: boolean; attribute?: Slot['attribute']; delimiters: Delimiter[] }
const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkMath).use(remarkDirective);
const protectedTags = new Set(['pre', 'code', 'var', 'math', 'svg', 'script', 'style', 'textarea']);
const blocks = new Set(['p', 'li', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'div', 'section', 'blockquote', 'summary', 'caption']);
const protectedTokenPattern = /__BC(?:\d+_)*\d+__/g;
const callouts = new Set(['info', 'warning', 'success', 'error']);
const bounds = (node: TreeNode): Range | undefined => {
	const start = node.position?.start.offset, end = node.position?.end.offset;
	return start === undefined || end === undefined ? undefined : { start, end };
};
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
		return structural.length ? structural : children.slice(0, 1);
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
	return [...(range && width ? [{ start: range.start, end: range.start + width, text: '<' + tag + '>' }, { start: range.end - width, end: range.end, text: '</' + tag + '>' }] : []), ...(node.children ?? []).flatMap(emphasisDelimiters)];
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
	const walk = (node: TreeNode) => {
		if (protectedTags.has(node.tagName ?? '') || ['code', 'inlineCode', 'math', 'inlineMath'].includes(node.type)) { return; }
		if (!html) { const title = directiveTitle(node, raw); if (title) { result.push(title); } }
		if (!html && node.type === 'html') {
			const range = bounds(node);
			if (range) { for (const group of groups(raw.slice(range.start, range.end), true)) { result.push({ range: { start: group.range.start + range.start, end: group.range.end + range.start }, text: group.text.map(piece => ({ start: piece.start + range.start, end: piece.end + range.start })), html: true, delimiters: [] }); } }
			return;
		}
		const isGroup = html ? blocks.has(node.tagName ?? '') && !(node.children ?? []).some(child => blocks.has(child.tagName ?? '')) : ['paragraph', 'heading', 'tableCell'].includes(node.type);
		if (isGroup) { const range = bounds(node), text = editable(node, raw); if (range && text.length) { result.push({ range, text, html, delimiters: html ? [] : emphasisDelimiters(node) }); } return; }
		if (html && node.type === 'text') { const range = bounds(node); if (range) { result.push({ range, text: [range], html, delimiters: [] }); } return; }
		for (const child of node.children ?? []) { walk(child); }
	};
	walk(tree); return result.sort((left, right) => left.range.start - right.range.start);
}
export function prepareStatementTranslation(input: StatementRead, target: StatementLanguage): PreparedStatementTranslation {
	if (!['zh-CN', 'en'].includes(target) || input.version.language === target || input.version.origin !== 'site') { throw new Error('translation-invalid-source'); }
	const occupiedPrefixes = new Set(Array.from(JSON.stringify(input).matchAll(protectedTokenPattern), match => match[0].replace(/\d+__$/, '')));
	let prefix = '__BC', namespace = 0, nextToken = 0;
	while (occupiedPrefixes.has(prefix)) { prefix = '__BC' + ++namespace + '_'; }
	const prepared: PreparedStatementTranslation = { source: structuredClone(input), target, parts: [], protected: {}, slots: [], prefix };
	const protectedRanges = new Map<string, Range[]>();
	const protect = (raw: string, tokens: string[]) => { if (!raw) { return ''; } const key = prepared.prefix + nextToken++ + '__'; prepared.protected[key] = raw; tokens.push(key); return key; };
	const add = (raw: string, range: Range, textRanges: Range[], field: Slot['field'], sectionIndex: number | undefined, html: boolean, syntax: Delimiter[] = [], attribute?: Slot['attribute']) => {
		let cursor = range.start, text = ''; const tokens: string[] = [], delimiters: Record<string, string> = {};
		if (!protectedRanges.has(raw)) {
			const ranges = [...protectedHtmlRanges(raw), ...Array.from(raw.matchAll(protectedTokenPattern), match => ({ start: match.index, end: match.index + match[0].length }))].sort((a, b) => a.start - b.start);
			const merged: Range[] = [];
			for (const item of ranges) {
				const previous = merged.at(-1);
				if (previous && previous.end >= item.start) { previous.end = Math.max(previous.end, item.end); } else { merged.push({ ...item }); }
			}
			protectedRanges.set(raw, merged);
		}
		const replacements = syntax.filter(item => excludeRanges([item], protectedRanges.get(raw)!).some(range => range.start === item.start && range.end === item.end)).sort((a, b) => a.start - b.start);
		let nextDelimiter = 0;
		const preserve = (value: string, start?: number) => {
			const key = protect(value, tokens);
			if (start !== undefined) {
				let cursor = start, restored = '';
				while (nextDelimiter < replacements.length && replacements[nextDelimiter].end <= start) { nextDelimiter++; }
				while (nextDelimiter < replacements.length && replacements[nextDelimiter].start < start + value.length) {
					const item = replacements[nextDelimiter++];
					if (item.start < start || item.end > start + value.length) { throw new Error('translation-invalid-structure'); }
					restored += raw.slice(cursor, item.start) + item.text; cursor = item.end;
				}
				if (cursor !== start) { delimiters[key] = restored + raw.slice(cursor, start + value.length); }
			}
			return key;
		};
		for (const piece of excludeRanges(textRanges, protectedRanges.get(raw)!).sort((a, b) => a.start - b.start)) {
			if (piece.start < cursor || piece.end > range.end) { throw new Error('translation-invalid-structure'); }
			text += preserve(raw.slice(cursor, piece.start), cursor);
			text += raw.slice(piece.start, piece.end).replace(/\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|(?<!\\)\$\$[\s\S]*?(?<!\\)\$\$|(?<!\\)\$[^\r\n$]*?(?<!\\)\$|\\[!-/:-@[-`{-~]|&(?:#\d+|#x[a-f0-9]+|[a-z]+);|https?:\/\/[^\s<>]+|[+-]?(?:[0-9]+(?:[.,][0-9]+)*|\.[0-9]+)(?:[eE][+-]?\d+)?|\r\n|\r|\n/gi, value => preserve(value));
			cursor = piece.end;
		}
		text += preserve(raw.slice(cursor, range.end), cursor);
		if (!text.replace(protectedTokenPattern, '').trim()) { return; }
		const id = String(prepared.parts.length + 1);
		prepared.parts.push({ id, text }); prepared.slots.push({ partId: id, field, sectionIndex, start: range.start, end: range.end, html, attribute, tokens, delimiters });
	};
	const plain = (raw: string, field: Slot['field'], sectionIndex?: number) => add(raw, { start: 0, end: raw.length }, [{ start: 0, end: raw.length }], field, sectionIndex, false);
	plain(input.version.title, 'title');
	input.version.sections.forEach((section, index) => {
		if (section.heading) { plain(section.heading, 'heading', index); }
		for (const group of groups(section.content, section.format === 'html')) { add(section.content, group.range, group.text, 'content', index, group.html, group.delimiters, group.attribute); }
	});
	return prepared;
}
export function translationPayload(batch: TranslationBatch, source: StatementRead): string {
	return JSON.stringify({ from: batch.from, to: batch.to, parts: batch.parts, protected: batch.protected, context: { title: source.version.title, samples: source.samples, limits: source.limits, interactive: source.interactive } });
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
export function translationBatches(prepared: PreparedStatementTranslation, connection: Connection): readonly TranslationBatch[] {
	const capabilities = connection.capabilities, inputLimit = capabilities?.maxInputTokens ?? 24576, contextWindow = capabilities?.contextWindow ?? 32768;
	const serviceOutputLimit = capabilities?.maxOutputTokens ?? 8192, explicitOutputLimit = connection.parameters.maxOutputTokens;
	if (![inputLimit, contextWindow, serviceOutputLimit, explicitOutputLimit ?? serviceOutputLimit].every(value => Number.isSafeInteger(value) && value > 0) || explicitOutputLimit !== undefined && explicitOutputLimit > serviceOutputLimit) { throw new Error('translation-capacity'); }
	const outputLimit = explicitOutputLimit ?? serviceOutputLimit, softOutputTarget = Math.min(3072, outputLimit);
	// Reasoning shares the output allowance. Unknown/custom defaults must not be
	// squeezed into a text-only estimate, even for a very short statement.
	const preserveReasoningBudget = connection.provider === 'custom' || connection.translationThinking === 'model-default' && connection.modelSettings?.thinking !== 'disabled';
	const requestedOutput = (estimated: number) => preserveReasoningBudget ? outputLimit : estimated;
	const batches: TranslationBatch[] = [];
	const emptyBatch = (): PendingTranslationBatch => ({ id: String(batches.length + 1), from: prepared.source.version.language, to: prepared.target, parts: [], protected: {}, maxOutputTokens: 0 });
	// Account for protocol framing, JSON escaping and target-language expansion separately.
	const baseInput = estimateTranslationTokens(translationSystemPrompt) + estimateTranslationTokens(translationPayload(emptyBatch(), prepared.source)) + 128;
	const baseOutput = estimateTranslationTokens('{"parts":[]}') + 128, expansion = prepared.target === 'zh-CN' ? 2 : 1.5;
	const tokensByPart = new Map(prepared.slots.map(slot => [slot.partId, slot.tokens]));
	const fits = (input: number, output: number) => input <= inputLimit && output <= outputLimit && input + requestedOutput(output) <= contextWindow;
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
	return html ? value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : value.replace(/[\\`*_{}\[\]<>$|#!+\-.]/g, '\\$&');
}
function escapeAttribute(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function numericFrame(text: string, protectedContent: Readonly<Record<string, string>>): string {
	const number = /^[+-]?(?:[0-9]+(?:[.,][0-9]+)*|\.[0-9]+)(?:[eE][+-]?\d+)?$/;
	const frame: string[][] = [];
	let gap = '';
	for (const piece of text.split(new RegExp('(' + protectedTokenPattern.source + ')', 'g'))) {
		if (!Object.hasOwn(protectedContent, piece)) { gap += piece; continue; }
		if (!number.test(protectedContent[piece])) { gap += ' '; continue; }
		frame.push([piece, /[+-]$/.exec(gap.trimEnd())?.[0] ?? '', gap.endsWith('.') ? '.' : '', frame.length && /^(?:|\.|[eE][+-]?)$/.test(gap) ? gap || 'joined' : '']);
		gap = '';
	}
	return JSON.stringify(frame);
}
export function applyStatementTranslation(prepared: PreparedStatementTranslation, results: readonly TranslationBatchResult[]): StatementVersion {
	const values = new Map<string, string>(), batchIds = new Set<string>(), partIds = new Set(prepared.parts.map(part => part.id));
	for (const batch of results) {
		if (!batch || typeof batch.id !== 'string' || batchIds.has(batch.id) || !Array.isArray(batch.parts)) { throw new Error('translation-invalid-output'); } batchIds.add(batch.id);
		for (const part of batch.parts) {
			if (!part || typeof part.text !== 'string' || !part.text.trim() || values.has(part.id) || !partIds.has(part.id)) { throw new Error('translation-invalid-output'); }
			values.set(part.id, part.text);
		}
	}
	if (values.size !== prepared.parts.length) { throw new Error('translation-incomplete'); }
	const source = structuredClone(prepared.source.version);
	const originals = new Map(prepared.parts.map(part => [part.id, part.text]));
	let title = source.title;
	const sections = source.sections.map(section => ({ ...section }));
	for (const slot of prepared.slots.slice().reverse()) {
		const raw = values.get(slot.partId)!;
		if (/[\r\n]/.test(raw)) { throw new Error('translation-invalid-structure'); }
		const tokens = raw.match(protectedTokenPattern) ?? [];
		if (tokens.length !== slot.tokens.length || slot.tokens.some((token, index) => tokens[index] !== token)) { throw new Error('translation-protected-content'); }
		if (/\d/.test(raw.replace(protectedTokenPattern, '')) || numericFrame(raw, prepared.protected) !== numericFrame(originals.get(slot.partId)!, prepared.protected)) { throw new Error('translation-protected-content'); }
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
		if (structure(original.content, original.format === 'html') !== structure(translated.content, translated.format === 'html')) { throw new Error('translation-invalid-structure'); }
	}
	return { language: prepared.target, origin: 'translation', title, sections };
}
