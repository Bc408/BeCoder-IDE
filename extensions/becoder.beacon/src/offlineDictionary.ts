/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { WordCard } from './auxiliaryProtocol';
import { check, headword, indexedForms, relations, shards, validateCard, validateManifest, type DictionaryManifest, type WordIndex } from './dictionaryFormat.mjs';

export type WordCandidate = Readonly<{ id: string; relations: string[]; card: WordCard }>;
export type LookupResult = { kind: 'hit'; candidates: readonly WordCandidate[] } | { kind: 'miss' } | { kind: 'unavailable' };

function validateIndex(index: WordIndex, count: number, word: string) {
	const matches = new Map<string, Map<string, Set<string>>>();
	const spellings = Object.entries(index);
	const ids = new Set<string>();
	for (const [key, entries] of spellings) {
		check(headword(key) && Array.isArray(entries) && entries.length);
		for (const entry of entries) {
			check(headword(entry.id) && Array.isArray(entry.relations) && entry.relations.length);
			check(entry.relations.every(r => r === 'exact' || relations.has(r)) && entry.relations.includes('exact') === (entry.id === key));
			if (entry.id === key) { ids.add(key); }
			if (key === word) { matches.set(entry.id, new Map()); }
		}
	}
	check(ids.size === count);
	// Collect all spellings for the selected headwords, without opening unrelated shards.
	for (const [key, entries] of spellings) {
		for (const entry of entries) {
			check(ids.has(entry.id));
			const forms = matches.get(entry.id);
			if (!forms) { continue; }
			const kinds = forms.get(key) ?? new Set<string>();
			for (const kind of entry.relations) { kinds.add(kind); }
			forms.set(key, kinds);
		}
	}
	return matches;
}

/** One isolated read per selection. A damaged candidate invalidates the whole result. */
export async function lookupWord(root: string, word: string, signal: AbortSignal): Promise<LookupResult> {
	async function read(name: string, expected?: DictionaryManifest['files'][string]) {
		signal.throwIfAborted();
		const file = path.join(root, name);
		const stat = await lstat(file);
		check(stat.isFile() && stat.nlink === 1 && (expected ? stat.size === expected.size : stat.size <= 16384));
		const bytes = await readFile(file, { signal });
		signal.throwIfAborted();
		check(bytes.length === stat.size && (!expected || createHash('sha256').update(bytes).digest('hex') === expected.sha256));
		return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
	}
	try {
		signal.throwIfAborted();
		check(typeof word === 'string' && /^[a-z]+$/.test(word) && path.isAbsolute(root) && path.relative(await realpath(root), root) === '');
		const manifest: DictionaryManifest = await read('manifest.json');
		validateManifest(manifest);
		const index: WordIndex = await read('index.json', manifest.files['index.json']);
		const matches = validateIndex(index, manifest.headwordCount, word);
		if (!matches.size) { return { kind: 'miss' }; }
		const loaded = new Map<string, Record<string, WordCard>>();
		const candidates: WordCandidate[] = [];
		for (const [id, forms] of matches) {
			const name = shards[id.charCodeAt(0) - 97];
			if (!loaded.has(name)) { loaded.set(name, await read(name, manifest.files[name])); }
			const entries = loaded.get(name)!;
			check(Object.hasOwn(entries, id));
			const card = entries[id];
			validateCard(id, card);
			const expected = indexedForms(card);
			check(forms.size === expected.size);
			for (const [key, kinds] of forms) {
				const required = expected.get(key);
				check(required && kinds.size === required.size && [...kinds].every(kind => required.has(kind)));
			}
			candidates.push({ id, relations: [...forms.get(word)!], card });
		}
		candidates.sort((a, b) => Number(b.id === word) - Number(a.id === word) || Number(!!b.card.contest) - Number(!!a.card.contest) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
		return { kind: 'hit', candidates };
	} catch {
		signal.throwIfAborted();
		return { kind: 'unavailable' };
	}
}
