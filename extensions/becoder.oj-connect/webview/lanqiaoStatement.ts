/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Element, Nodes, Root } from 'hast';

const sectionNames = new Map<string, string>([
	// allow-any-unicode-next-line
	['题目背景', 'Background'], ['题目描述', 'Problem Statement'], ['问题描述', 'Problem Statement'],
	// allow-any-unicode-next-line
	['输入描述', 'Input'], ['输入格式', 'Input'], ['输出描述', 'Output'], ['输出格式', 'Output'],
	// allow-any-unicode-next-line
	['说明/提示', 'Notes'], ['说明', 'Notes'], ['提示', 'Hints'], ['备注', 'Notes'],
	// allow-any-unicode-next-line
	['样例说明', 'Sample Explanation'], ['数据范围', 'Constraints'], ['评测用例规模与约定', 'Constraints']
]);
const knownLabels = new Set([...sectionNames.keys(), ...sectionNames.values()]);

function headingAnchor(node: Nodes): boolean {
	return node.type === 'element' && node.tagName === 'a' && Array.isArray(node.properties.className) && node.properties.className.includes('heading-anchor') && node.properties.ariaHidden === 'true' && node.properties.tabIndex === -1;
}

function plainLabel(node: Nodes): string | undefined {
	if (node.type === 'text') { return node.value; }
	if (headingAnchor(node)) { return ''; }
	if (node.type !== 'element' || !/^(?:p|h[1-6]|strong|em)$/.test(node.tagName)) { return undefined; }
	const values = node.children.map(plainLabel);
	return values.some(value => value === undefined) ? undefined : values.join('');
}

function isHeading(node: Nodes): node is Element {
	return node.type === 'element' && /^h[1-6]$/.test(node.tagName);
}

function blocks(tree: Root) {
	return tree.children.filter(node => node.type !== 'text' || node.value.trim());
}

function fragment(node: Element): string | undefined {
	const href = node.properties.href;
	if (node.tagName === 'a' && !headingAnchor(node) && typeof href === 'string' && href.startsWith('#')) {
		try { return decodeURIComponent(href.slice(1)); } catch { /* Keep malformed links as supplied. */ }
	}
	return undefined;
}

/** A translated slug may change while a link to the original heading is preserved. */
function linkTargets(tree: Root, aliases: Map<string, string>): Set<string> {
	const targets = new Set<string>(), stack: Nodes[] = [...tree.children];
	while (stack.length) {
		const node = stack.pop()!;
		if (node.type !== 'element') { continue; }
		if (typeof node.properties.id === 'string') { aliases.delete(node.properties.id); }
		const id = fragment(node);
		if (id) { targets.add(id); }
		for (const child of node.children) { stack.push(child); }
	}
	return targets;
}

function redirect(node: Element, aliases: Map<string, string>): Element {
	const target = aliases.get(fragment(node) ?? '');
	if (target) { return { ...node, properties: { ...node.properties, href: '#' + encodeURIComponent(target) } }; }
	if (!node.children.length) { return node; }
	return { ...node, children: node.children.map(child => child.type === 'element' ? redirect(child, aliases) : child) };
}

/** Use the original roles only for structurally corresponding translations. Never mutate cached trees. */
export function lanqiaoStatement(tree: Root, title?: string, original?: { tree: Root; title?: string }): Root {
	const current = blocks(tree), source = original && blocks(original.tree);
	const paired = source && source.length === current.length && source.every((node, i) => {
		const other = current[i];
		return node.type === other.type && (node.type !== 'element' || (other.type === 'element' && node.tagName === other.tagName));
	});
	const reference = paired ? source : current;
	const name = paired ? original?.title : title;
	const aliases = new Map<string, string>();
	if (paired) {
		for (const [i, node] of reference.entries()) {
			const other = current[i];
			if (isHeading(node) && isHeading(other) && typeof node.properties.id === 'string' && typeof other.properties.id === 'string' && node.properties.id !== other.properties.id) {
				aliases.set(node.properties.id, other.properties.id);
			}
		}
	}
	const targets = linkTargets(tree, aliases);
	for (const [id, target] of aliases) {
		if (targets.has(id)) { targets.add(target); } else { aliases.delete(id); }
	}
	const first = current[0];
	const omitTitle = name && first?.type === 'element' && plainLabel(first)?.trim() && !targets.has(String(first.properties.id))
		&& plainLabel(reference[0])?.trim() === name.trim() && !knownLabels.has(name.trim())
		&& reference.slice(1).some(node => isHeading(node) && knownLabels.has(plainLabel(node)?.trim() ?? ''));
	const depth = reference.slice(omitTitle ? 1 : 0).reduce((value, node) => isHeading(node) ? Math.min(value, Number(node.tagName[1])) : value, Infinity);
	const omit = new Set<Nodes>(), headings = new Map<Nodes, Element>();
	if (omitTitle) { omit.add(first); }
	for (const [i, node] of current.entries()) {
		if (!isHeading(node) || Number(node.tagName[1]) !== depth || !plainLabel(node)?.trim()) { continue; }
		const label = plainLabel(reference[i])?.trim();
		if (!label || !knownLabels.has(label)) { continue; }
		const next = current[i + 1];
		if (next?.type === 'element' && next.tagName === 'p' && next.properties.id === undefined && plainLabel(next)?.trim() && plainLabel(reference[i + 1])?.trim() === label) {
			omit.add(next);
		}
		const english = paired && sectionNames.get(label);
		headings.set(node, { ...node, tagName: 'h2', children: english ? [{ type: 'text', value: english }] : node.children.filter(child => !headingAnchor(child)) });
	}
	const children = tree.children.filter(node => !omit.has(node)).map(node => headings.get(node) ?? node);
	return { ...tree, children: aliases.size ? children.map(node => node.type === 'element' ? redirect(node, aliases) : node) : children };
}
