/* Copyright (c) BeCoder contributors. Licensed under MIT. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import fs, { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { lookupWord } from '../src/offlineDictionary';
import type { WordCard } from '../src/auxiliaryProtocol';
import type { WordIndex } from '../src/dictionaryFormat.mjs';
import { classifySelection } from '../src/selectionTranslation';

async function sample(run: (root: string) => Promise<void>) {
	const fixture = await import(pathToFileURL(path.join(__dirname, '../test/dictionary-fixture.mjs')).href);
	await fixture.withSampleDictionary(run);
}
const signal = new AbortController().signal;
const builtIn = path.join(__dirname, '../resources/dictionary');
const words = 'graph edge heap permutation constraint algorithm array queue path Statement distinct consecutive relax umbrella vertices indices queries matrices chosen leaves'.split(' ');
const expected = 'graph edge heap permutation constraint algorithm array queue path statement distinct consecutive relax umbrella vertex index query matrix chosen,choose leaf,leave'.split(' ');

async function checkQueries(root: string) {
	for (const [i, raw] of words.entries()) {
		const result = await lookupWord(root, classifySelection(raw).word!, signal);
		assert.ok(result.kind === 'hit', raw);
		assert.deepEqual(result.candidates.map(c => c.card.word), expected[i].split(','));
		if (raw === 'queries') { assert.deepEqual(result.candidates[0].relations.slice().sort(), ['plural', 'thirdPerson']); }
		if (raw === 'umbrella') { assert.equal(result.candidates[0].card.contest, undefined); }
	}
}

test('restores and ranks candidates from the isolated dictionary projection', () => sample(checkQueries));

test('the built-in dictionary resolves every index key and the original 20 queries offline', async () => {
	await checkQueries(builtIn);
	const index = JSON.parse(await readFile(path.join(builtIn, 'index.json'), 'utf8'));
	const source = JSON.parse(await readFile(path.join(__dirname, '../dictionary-src/general.json'), 'utf8')) as Pick<WordCard, 'word' | 'forms'>[];
	const spellings = new Map<string, Map<string, Set<string>>>();
	for (const { word, forms } of source) {
		for (const form of [{ word, relations: ['exact'] }, ...forms ?? []]) {
			if (form.word.includes(' ')) { continue; }
			const candidates = spellings.get(form.word) ?? new Map<string, Set<string>>();
			candidates.set(word, new Set([...candidates.get(word) ?? [], ...form.relations]));
			spellings.set(form.word, candidates);
		}
	}
	assert.deepEqual(new Set(Object.keys(index)), new Set(spellings.keys()));
	for (const [word, expected] of spellings) {
		const candidates = await hit(word);
		assert.deepEqual(new Map(candidates.map(c => [c.id, new Set(c.relations)])), expected, word);
		if (expected.has(word)) { assert.equal(candidates[0].id, word); }
	}
	const result = await lookupWord(builtIn, 'relaxed', signal);
	assert.ok(result.kind === 'hit');
	const relax = result.candidates[0].card.contest![0];
	assert.match(relax.text, /把较小的值赋值给 d\[v\]/);
	assert.match(relax.note!, /9 改为 7.*仍为 6.*无穷大/);
});

async function hit(word: string) {
	const result = await lookupWord(builtIn, word, signal);
	assert.ok(result.kind === 'hit', word);
	return result.candidates;
}

test('reading vocabulary retains exact headwords, inflections and distinct contest meanings', async () => {
	const vocabulary = [
		'input output print read integer positive negative zero even odd multiple divisor remainder sum product difference maximum minimum',
		'sequence element length adjacent pair count equal exactly least most range inclusive interval string character digit prefix suffix',
		'substring subsequence contiguous strictly increasing decreasing swap operation replace remove insert reverse determine possible satisfy increase decrease'
	].join(' ').split(' ');
	for (const word of vocabulary) {
		const [first] = await hit(word);
		assert.equal(first.id, word);
		assert.ok(first.card.senses.length && first.card.contest?.length && first.card.examples?.length, word);
	}
	for (const stem of ['increase', 'decrease']) {
		const word = stem.slice(0, -1) + 'ing';
		assert.deepEqual((await hit(word)).map(({ id, relations }) => [id, relations]), [[word, ['exact']], [stem, ['presentParticiple']]]);
	}
	for (const word of ['read', 'input', 'output']) {
		assert.deepEqual((await hit(word)).map(c => c.relations), [['exact', 'past', 'pastParticiple']]);
		assert.deepEqual((await hit(word + 's')).map(c => c.relations), [['plural', 'thirdPerson']]);
	}
	for (const [stem, spellings] of Object.entries({
		minimum: ['minima', 'minimums'], maximum: ['maxima', 'maximums'], zero: ['zeros', 'zeroes'], string: ['strung'],
		equal: ['equaling', 'equalling'], satisfy: ['satisfied', 'satisfying'], swap: ['swapped']
	})) {
		for (const spelling of spellings) { assert.deepEqual((await hit(spelling)).map(c => c.id), [stem], spelling); }
	}
	for (const wrong of ['readed', 'swaped', 'satisfyed']) { assert.equal((await lookupWord(builtIn, wrong, signal)).kind, 'miss'); }
	const meaning = async (word: string) => (await hit(word))[0].card.contest![0];
	assert.match((await meaning('substring')).text, /ace 不是子串/);
	assert.match((await meaning('subsequence')).text, /ace 是子序列，ca 不是/);
	assert.match((await meaning('interval')).text, /\[2, 5\).*\[2, 5\]/);
	for (const [word, text] of Object.entries({ least: 'x ≥ 3', most: 'x ≤ 3', exactly: 'x = 3', inclusive: '5 − 2 + 1 = 4' })) {
		assert.equal((await meaning(word)).formula?.text, text, word);
	}
});

test('competition vocabulary distinguishes irregular forms and headwords from their verb readings', async () => {
	for (const [word, id, relation] of [
		['children', 'child', 'plural'], ['axes', 'axis', 'plural'], ['radii', 'radius', 'plural'], ['formulae', 'formula', 'plural'],
		['parentheses', 'parenthesis', 'plural'], ['drew', 'draw', 'past'], ['drawn', 'draw', 'pastParticiple'],
		['sank', 'sink', 'past'], ['sunk', 'sink', 'pastParticiple'], ['built', 'build', 'past'], ['emptier', 'empty', 'comparative']
	]) {
		const [candidate] = await hit(word);
		assert.equal(candidate.id, id, word);
		assert.ok(candidate.relations.includes(relation), word);
	}
	for (const [word, verb] of [['given', 'give'], ['sorted', 'sort'], ['matching', 'match']]) {
		const candidates = await hit(word);
		assert.deepEqual(candidates.map(c => c.id), [word, verb]);
		assert.ok(candidates.every(c => c.card.senses.every(s => s.id.startsWith(c.id + '.'))));
	}
	for (const word of ['childs', 'setted', 'drawed', 'builded']) {
		assert.equal((await lookupWord(builtIn, word, signal)).kind, 'miss', word);
	}
});

test('competition cards cover all eight reading contexts with examples and precise distinctions', async () => {
	for (const [word, concept] of Object.entries({
		arbitrary: '任意', prime: '素数', stack: '后进先出', matching: '极大匹配', greedy: '贪心',
		palindrome: '回文', overflow: '溢出', interactive: '交互'
	})) {
		const [candidate] = await hit(word);
		assert.ok(candidate.card.contest?.some(s => s.text.includes(concept)), word);
		assert.ok(candidate.card.examples?.length, word);
	}
});

test('distinguishes miss, damage and cancellation; never reads irrelevant shards', () => sample(async root => {
	const controller = new AbortController();
	const pending = lookupWord(root, 'leaves', controller.signal);
	const sibling = lookupWord(root, 'leaves', signal);
	controller.abort();
	await assert.rejects(pending, { name: 'AbortError' });
	assert.equal((await sibling).kind, 'hit');
	await rm(path.join(root, 'entries-l.json'));
	assert.equal((await lookupWord(root, 'leaves', signal)).kind, 'unavailable');
	assert.equal((await lookupWord(root, 'constructor', signal)).kind, 'miss');
	assert.equal((await lookupWord(root, 'matrixes', signal)).kind, 'hit');
	assert.equal((await lookupWord(root, 'graphes', signal)).kind, 'miss');
	assert.equal((await lookupWord(root, 'graph', signal)).kind, 'hit');
	assert.equal((await lookupWord(root, '../graph', signal)).kind, 'unavailable');
	const graph = path.join(root, 'entries-g.json');
	await writeFile(graph, (await readFile(graph, 'utf8')).replace('图表', '曲线'));
	assert.equal((await lookupWord(root, 'graph', signal)).kind, 'unavailable');
	await writeFile(graph, '{}');
	assert.equal((await lookupWord(root, 'graph', signal)).kind, 'unavailable');
	const file = path.join(root, 'manifest.json');
	await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), formatVersion: 2 }));
	assert.equal((await lookupWord(root, 'notaword', signal)).kind, 'unavailable');
}));

test('long normalized words miss only after the index is validated', () => sample(async root => {
	for (const length of [128, 129]) {
		const word = classifySelection('A'.repeat(length)).word!;
		assert.equal((await lookupWord(root, word, signal)).kind, 'miss');
	}
	await rm(path.join(root, 'index.json'));
	assert.equal((await lookupWord(root, 'a'.repeat(129), signal)).kind, 'unavailable');
}));

async function replaceResource(root: string, file: string, data: unknown) {
	const manifestPath = path.join(root, 'manifest.json');
	const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
	const json = JSON.stringify(data);
	manifest.files[file] = { size: Buffer.byteLength(json), sha256: createHash('sha256').update(json).digest('hex') };
	await writeFile(path.join(root, file), json);
	await writeFile(manifestPath, JSON.stringify(manifest));
}

test('a matched card must agree with the index for every spelling in both directions', () => sample(async root => {
	const index: WordIndex = JSON.parse(await readFile(path.join(root, 'index.json'), 'utf8'));
	const { queries, ...withoutQueries } = index;
	for (const changed of [
		withoutQueries,
		{ ...index, queries: [{ id: 'query', relations: ['plural'] }] },
		{ ...index, queries: [{ id: 'query', relations: ['plural', 'thirdPerson', 'past'] }] },
		{ ...index, querys: queries }
	]) {
		await replaceResource(root, 'index.json', changed);
		assert.equal((await lookupWord(root, 'query', signal)).kind, 'unavailable');
		assert.equal((await lookupWord(root, 'queried', signal)).kind, 'unavailable');
		assert.equal((await lookupWord(root, 'graph', signal)).kind, 'hit');
	}
}));

test('checks associations and mandatory senses even when hashes match', async () => {
	for (const file of ['index.json', 'entries-l.json']) {
		await sample(async root => {
			const data = JSON.parse(await readFile(path.join(root, file), 'utf8'));
			if (file === 'index.json') { data.leaves[0].relations = ['past']; } else { data.leave.senses = []; }
			await replaceResource(root, file, data);
			assert.equal((await lookupWord(root, 'leaves', signal)).kind, 'unavailable');
		});
	}
});

test('reads only the index and required shards; inactive tabs do not prefetch', t => sample(async root => {
	const reads = t.mock.method(fs, 'readFile');
	const opened = () => reads.mock.calls.map(call => path.basename(String(call.arguments[0])));
	assert.deepEqual(opened(), []);
	assert.equal((await lookupWord(root, 'graphes', signal)).kind, 'miss');
	assert.deepEqual(opened(), ['manifest.json', 'index.json']);
	reads.mock.resetCalls();
	assert.equal((await lookupWord(root, 'leaves', signal)).kind, 'hit');
	assert.deepEqual(opened(), ['manifest.json', 'index.json', 'entries-l.json']);
}));

test('the editorial sample covers all 22 cards without inventing missing accents', () => sample(async root => {
	const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
	assert.deepEqual([manifest.headwordCount, manifest.contestCount], [22, 19]);
	let general = 0, contest = 0, examples = 0, pairs = 0, forms = 0, collocations = 0;
	const absent: string[] = [];
	for (const raw of words) {
		const result = await lookupWord(root, raw.toLowerCase(), signal);
		assert.ok(result.kind === 'hit');
		for (const { card } of result.candidates) {
			general += card.senses.length;
			contest += card.contest?.length ?? 0;
			examples += card.examples?.length ?? 0;
			forms += card.forms?.length ?? 0;
			for (const sense of card.contest ?? []) { collocations += sense.collocations?.length ?? 0; }
			if (card.ukIpa && card.usIpa) { pairs++; } else { absent.push(card.word); }
			if (card.word === 'path') { assert.deepEqual([card.ukIpa, card.usIpa], ['[pʰɑːθ]', '[pʰæθ]']); }
			if (card.word === 'leave') { assert.match(card.forms![0].note!, /名词复数限可数用法/); }
		}
	}
	assert.deepEqual([general, contest, examples, pairs, forms, collocations], [59, 22, 43, 19, 49, 55]);
	assert.deepEqual(absent, ['heap', 'relax', 'leave']);
}));
