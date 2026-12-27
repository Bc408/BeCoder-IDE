/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import type { WordCard } from './auxiliaryProtocol';

// Shared by the Node build step and the extension host. Never interpret a selection as a path.
export const shards = Array.from('abcdefghijklmnopqrstuvwxyz', letter => `entries-${letter}.json`);
export const relations = new Set(['plural', 'thirdPerson', 'past', 'pastParticiple', 'presentParticiple', 'comparative', 'superlative']);
export type WordIndex = Record<string, { id: string; relations: string[] }[]>;
export interface DictionaryManifest {
	formatVersion: 1;
	dataVersion: string;
	distribution?: 'development-only' | 'approved';
	distributionApprovedOn?: string;
	noticesSha256?: string;
	licensesSha256?: string;
	headwordCount: number;
	contestCount: number;
	files: Record<string, { sha256: string; size: number }>;
}

export function check(condition: unknown): asserts condition {
	if (!condition) { throw new Error('Invalid dictionary data'); }
}
export function text(value: unknown): value is string {
	return typeof value === 'string' && value.trim().length > 0 && value.length <= 16384;
}
export function version(value: unknown): value is string {
	return typeof value === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(value);
}
export function headword(value: unknown): value is string {
	return typeof value === 'string' && /^[a-z]{1,128}$/.test(value);
}
function fields(value: object, keys: string[]): void {
	check(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key)));
}
function list<T>(value: T[]): T[] {
	check(Array.isArray(value) && value.length > 0);
	return value;
}

export function validateManifest(manifest: DictionaryManifest): void {
	check(manifest.formatVersion === 1 && version(manifest.dataVersion));
	check(Number.isSafeInteger(manifest.headwordCount) && manifest.headwordCount > 0);
	check(Number.isSafeInteger(manifest.contestCount) && manifest.contestCount >= 0 && manifest.contestCount <= manifest.headwordCount);
	check(Object.keys(manifest.files).length === shards.length + 1);
	for (const name of ['index.json', ...shards]) {
		const file = manifest.files[name];
		check(Number.isSafeInteger(file.size) && file.size > 0 && file.size <= 32 * 1024 * 1024 && /^[a-f0-9]{64}$/.test(file.sha256));
	}
}

export function indexedForms(card: WordCard): Map<string, Set<string>> {
	const forms = new Map([[card.word, new Set(['exact'])]]);
	for (const form of card.forms ?? []) {
		if (!headword(form.word)) { continue; } // Multi-word comparatives are display only.
		const kinds = forms.get(form.word) ?? new Set<string>();
		for (const relation of form.relations) { kinds.add(relation); }
		forms.set(form.word, kinds);
	}
	return forms;
}

export function validateCard(id: string, card: WordCard): void {
	fields(card, ['word', 'ukIpa', 'usIpa', 'ipaSourceIds', 'senses', 'contest', 'forms', 'formsNote', 'examples', 'sources']);
	check(headword(id) && card.word === id);
	const sources = new Set<string>();
	for (const source of list(card.sources)) {
		fields(source, ['id', 'title', 'url']);
		check(text(source.id) && text(source.title) && !sources.has(source.id));
		if (source.url !== undefined) {
			const url = new URL(source.url);
			check(text(source.url) && url.protocol === 'https:' && !url.username && !url.password);
		}
		sources.add(source.id);
	}
	const references = (ids?: string[]) => check(ids && list(ids).every(key => sources.has(key)) && new Set(ids).size === ids.length);
	if (card.ukIpa !== undefined || card.usIpa !== undefined) {
		for (const ipa of [card.ukIpa, card.usIpa]) {
			check(ipa === undefined || (text(ipa) && /^(?:\/[^/\r\n]+\/|\[[^\[\]\r\n]+\])$/.test(ipa)));
		}
		references(card.ipaSourceIds);
	} else { check(card.ipaSourceIds === undefined); }
	const senses = new Set<string>();
	function sense(item: WordCard['senses'][number] | NonNullable<WordCard['contest']>[number], kind: string) {
		check(text(item.id) && new RegExp(`^${id}\\.${kind}[1-9][0-9]*$`).test(item.id) && !senses.has(item.id) && text(item.text));
		senses.add(item.id);
		references(item.sourceIds);
	}
	for (const item of list(card.senses)) {
		fields(item, ['id', 'pos', 'text', 'sourceIds']);
		check(['n.', 'v.', 'adj.', 'adv.', 'prep.', 'conj.', 'pron.', 'det.', 'interj.', 'num.', 'aux.'].includes(item.pos));
		sense(item, 'g');
	}
	for (const item of card.contest === undefined ? [] : list(card.contest)) {
		fields(item, ['id', 'text', 'sourceIds', 'collocations', 'collocationSourceIds', 'note', 'noteSourceIds', 'formula']);
		sense(item, 'c');
		if (item.note !== undefined) {
			check(text(item.note));
			references(item.noteSourceIds);
		} else { check(item.noteSourceIds === undefined); }
		if (item.collocations !== undefined) {
			check(list(item.collocations).every(text) && new Set(item.collocations).size === item.collocations.length);
			references(item.collocationSourceIds);
		} else { check(item.collocationSourceIds === undefined); }
		if (item.formula !== undefined) {
			fields(item.formula, ['tex', 'text', 'sourceIds']);
			references(item.formula.sourceIds);
			check(text(item.formula.tex) && text(item.formula.text));
		}
	}
	if (card.formsNote !== undefined) {
		fields(card.formsNote, ['text', 'sourceIds']);
		check(card.forms && text(card.formsNote.text));
		references(card.formsNote.sourceIds);
	}
	const forms = new Set<string>();
	for (const form of card.forms === undefined ? [] : list(card.forms)) {
		fields(form, ['word', 'relations', 'note', 'sourceIds']);
		check(!forms.has(form.word) && (form.note === undefined || text(form.note)));
		forms.add(form.word);
		check(text(form.word) && /^(?:(?:more|most) )?[a-z]{1,128}$/.test(form.word));
		check(list(form.relations).every(key => relations.has(key)) && new Set(form.relations).size === form.relations.length);
		if (!headword(form.word)) {
			check(form.relations.length === 1 && ((form.word === `more ${id}` && form.relations[0] === 'comparative') || (form.word === `most ${id}` && form.relations[0] === 'superlative')));
		}
		references(form.sourceIds);
	}
	for (const example of card.examples === undefined ? [] : list(card.examples)) {
		fields(example, ['en', 'zh', 'sourceIds']);
		check(text(example.en) && text(example.zh));
		references(example.sourceIds);
	}
}
