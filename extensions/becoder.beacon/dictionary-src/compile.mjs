/* Copyright (c) BeCoder contributors. Licensed under MIT. */
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import katex from 'katex';
import { check, headword, indexedForms, shards, text, validateCard, validateManifest, version } from '../src/dictionaryFormat.mts';

const digest = value => createHash('sha256').update(value).digest('hex');
const byId = rows => {
	check(Array.isArray(rows));
	const map = new Map(rows.map(row => [row.id, row]));
	check(map.size === rows.length);
	return map;
};

// Build an in-memory projection. Only compileDictionary may publish it to the extension.
export function dictionaryFiles(general, contest, sources, dataVersion, { distribution, distributionApprovedOn, licensesSha256, noticesSha256 } = {}) {
	const words = byId(general), professional = byId(contest), refs = byId(sources);
	check(words.size && version(dataVersion));
	const used = new Set();
	for (const id of professional.keys()) { check(words.has(id) && professional.get(id).contest); }
	const index = Object.create(null);
	const entries = Object.fromEntries(shards.map(file => [file, Object.create(null)]));
	for (const [id, row] of words) {
		check(headword(id) && row.contest === undefined && row.sources === undefined);
		const { id: headwordId, ...fields } = row;
		const meanings = professional.get(id)?.contest;
		const sourceIds = new Set(fields.ipaSourceIds);
		for (const ref of fields.formsNote?.sourceIds ?? []) { sourceIds.add(ref); }
		for (const item of [...fields.senses, ...meanings ?? [], ...fields.forms ?? [], ...fields.examples ?? []]) {
			for (const ids of [item.sourceIds, item.noteSourceIds, item.collocationSourceIds, item.formula?.sourceIds]) {
				for (const ref of ids ?? []) { sourceIds.add(ref); }
			}
		}
		const card = { ...fields, ...(meanings && { contest: meanings }), sources: [...sourceIds].map(key => {
			const ref = refs.get(key);
			check(ref);
			used.add(key);
			return { id: ref.id, title: ref.title, ...(ref.url !== undefined && { url: ref.url }) };
		}) };
		validateCard(headwordId, card);
		for (const sense of meanings ?? []) {
			if (sense.formula) {
				katex.renderToString(sense.formula.tex, { throwOnError: true, trust: false, strict: 'error', maxExpand: 500 });
			}
		}
		entries[`entries-${id[0]}.json`][id] = card;
		for (const [key, kinds] of indexedForms(card)) { (index[key] ??= []).push({ id, relations: [...kinds] }); }
	}
	check(used.size === refs.size);
	const files = new Map(), metadata = {};
	for (const [name, value] of Object.entries({ 'index.json': index, ...entries })) {
		const json = JSON.stringify(value);
		check(Buffer.byteLength(json) <= 32 * 1024 * 1024);
		files.set(name, json);
		metadata[name] = { size: Buffer.byteLength(json), sha256: digest(json) };
	}
	files.set('manifest.json', JSON.stringify({ formatVersion: 1, dataVersion, distribution, distributionApprovedOn, licensesSha256, noticesSha256, headwordCount: words.size, contestCount: professional.size, files: metadata }));
	return files;
}

async function readSource(inputDir, name) {
	const file = path.join(inputDir, name + '.json');
	const stat = await lstat(file);
	check(stat.isFile() && stat.nlink === 1);
	return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readFile(file)));
}

function checkDate(date) {
	check(typeof date === 'string' && /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date));
}

function checkReview(record, version) {
	check(record.decision === 'approved' && record.version === version && text(record.reviewer));
	check(!/^(?:待填|待审校|待复核|未填写|pending|unknown|tbd|n\/a)$/i.test(record.reviewer.trim()));
	checkDate(record.date);
}

// Keys identify texts inside licenses.json. Never resolve a path supplied by a source record.
const sharedLicenses = {
	B: ['CC/BY-SA-4.0.txt'], W: ['CC/BY-SA-4.0.txt'],
	E: ['OEWN/LICENSE.md', 'OEWN/WNDB_License.txt', 'CC/BY-4.0.txt'],
	O: [], A: [] // Concept and problem references only, not reproduced content.
};
const pending = /待复核|待核实|待确认|\b(?:pending|unknown|tbd)\b/i;

async function batchNotices(inputDir, review, sources) {
	check(review.authorization === 'project-owner' && review.senses === undefined && review.reviewer === undefined);
	checkDate(review.date);
	// Intake is not permission to distribute. Bind a separate owner decision to both snapshots.
	const approval = review.distributionApproval;
	if (review.distribution === 'approved') {
		check(approval?.authorization === 'project-owner' && approval.decision === 'approved-for-distribution' && approval.version === review.version);
		checkDate(approval.date);
		check(approval.date >= review.date && approval.contentSha256 === review.contentSha256 && approval.licensesSha256 === review.licensesSha256);
	} else {
		check(approval === undefined);
	}
	check(sources.find(s => s.id === 'B')?.version === review.version);
	const licenses = await readSource(inputDir, 'licenses');
	check(digest(JSON.stringify(licenses)) === review.licensesSha256);
	const used = new Set();
	const notices = sources.map(({ id, title, version, attribution, url, history, changes, license, licenseFiles }) => {
		const group = id.split('.')[0];
		check(Object.hasOwn(sharedLicenses, group) && JSON.stringify(licenseFiles) === JSON.stringify(sharedLicenses[group]));
		check(id === 'B' || text(url));
		if (group === 'W') {
			const word = id.split('.')[1];
			check(headword(word) && history === `https://en.wiktionary.org/w/index.php?title=${word}&action=history`);
			const revision = /^oldid=(\d+) · (\d{4}-\d\d-\d\d)$/.exec(version);
			check(revision && url === `https://en.wiktionary.org/w/index.php?title=${word}&oldid=${revision[1]}#English`);
			checkDate(revision[2]);
		} else { check(history === undefined); }
		for (const name of licenseFiles) {
			check(Object.hasOwn(licenses, name) && typeof licenses[name] === 'string' && licenses[name].trim() && !pending.test(licenses[name]));
			used.add(name);
		}
		return { id, title, version, attribution, url, history, changes, license, licenseFiles };
	});
	check(used.size === Object.keys(licenses).length);
	const texts = Object.entries(licenses).map(([name, body]) => `Dictionary license: ${digest(body)} ${name}\n${body}\nEnd dictionary license: ${name}`);
	return { notices, texts };
}

export async function compileDictionary(inputDir, outputDir, { development = false, releaseVersion } = {}) {
	check(path.relative(await realpath(inputDir), inputDir) === '');
	const [general, contest, sources, review] = await Promise.all(['general', 'contest', 'sources', 'review'].map(name => readSource(inputDir, name)));
	check(review.decision === 'approved' && version(review.version) && review.version !== 'D1.1-test');
	check(review.contentSha256 === digest(JSON.stringify([general, contest, sources])));
	const internal = review.distribution === 'development-only';
	if (internal && (development !== true || releaseVersion)) { throw new Error('BeCoder Dictionary is not cleared for distribution.'); }
	if (releaseVersion && review.distributionApproval?.productVersion !== releaseVersion) {
		throw new Error('BeCoder Dictionary is not approved for this product version.');
	}
	check(internal || review.distribution === 'approved');
	for (const source of sources) {
		check([source.id, source.title, source.version, source.attribution, source.license, source.changes].every(text));
		check(!pending.test(source.license));
	}
	let notices, texts;
	if (review.authorization !== undefined) {
		({ notices, texts } = await batchNotices(inputDir, review, sources));
	} else {
		// Legacy per-sense approvals are never inferred from a partial or missing review.
		check(!internal && review.licensesSha256 === undefined && review.distributionApproval === undefined);
		checkReview(review, review.version);
		const ids = [...general.flatMap(row => row.senses), ...contest.flatMap(row => row.contest)].map(item => item.id);
		const decisions = byId(review.senses);
		check(decisions.size === ids.length);
		for (const id of ids) { checkReview(decisions.get(id), review.version); }
		notices = sources.map(({ id, title, version, attribution, url, changes, license, licenseText }) => {
			check(typeof licenseText === 'string' && licenseText.trim() && !pending.test(licenseText));
			return { id, title, version, attribution, url, changes, license, licenseText };
		});
		texts = [];
	}
	const files = dictionaryFiles(general, contest, sources, review.version, {
		distribution: review.distribution, distributionApprovedOn: review.distributionApproval?.date,
		licensesSha256: review.licensesSha256, noticesSha256: digest(JSON.stringify(notices))
	});
	const notice = [`BeCoder Dictionary: ${review.version}`, `Dictionary manifest SHA-256: ${digest(files.get('manifest.json'))}`,
		`Dictionary source notices: ${JSON.stringify(notices)}`,
		...notices.map(s => [s.title, s.version, s.attribution, s.url, s.history, s.changes, s.license, s.licenseText ?? s.licenseFiles.join(', ')].filter(Boolean).join('\n')),
		...texts].join('\n');
	await publish(files, path.resolve(outputDir));
	return notice;
}

// Replace only a complete previous generation, never arbitrary files with familiar names.
// The manifest is last: an interrupted update fails closed and cannot be packaged.
async function publish(files, output) {
	check(path.relative(await realpath(path.dirname(output)), path.dirname(output)) === '');
	await mkdir(output, { recursive: true });
	const directory = await lstat(output, { bigint: true });
	async function checkRoot() {
		const now = await lstat(output, { bigint: true });
		check(now.isDirectory() && directory.ino === now.ino && directory.dev === now.dev && path.relative(await realpath(output), output) === '');
	}
	await checkRoot();
	const entries = await readdir(output, { withFileTypes: true });
	const previous = new Map();
	if (entries.length) {
		check(entries.length === files.size && entries.every(entry => entry.isFile() && files.has(entry.name)));
		const manifest = await readSource(output, 'manifest');
		validateManifest(manifest);
		for (const name of files.keys()) {
			const file = path.join(output, name);
			const stat = await lstat(file, { bigint: true });
			check(stat.isFile() && stat.nlink === 1n && stat.size <= 32n * 1024n * 1024n);
			if (name !== 'manifest.json') { check(stat.size === BigInt(manifest.files[name].size)); }
			const hash = digest(await readFile(file));
			check(hash === (name === 'manifest.json' ? digest(JSON.stringify(manifest)) : manifest.files[name].sha256));
			previous.set(name, { stat, hash });
		}
	}
	for (const [name, json] of files) {
		const old = previous.get(name);
		if (old?.hash === digest(json)) { continue; }
		await checkRoot();
		const file = path.join(output, name);
		if (!old) {
			await writeFile(file, json, { flag: 'wx' });
		} else {
			const temp = path.join(output, randomUUID() + '.tmp');
			await writeFile(temp, json, { flag: 'wx' });
			await checkRoot();
			const current = await lstat(file, { bigint: true });
			check(current.ino === old.stat.ino && current.dev === old.stat.dev && current.ctimeNs === old.stat.ctimeNs);
			check((await lstat(temp)).isFile() && digest(await readFile(temp)) === digest(json));
			await rename(temp, file);
		}
	}
	await checkRoot();
	check((await readdir(output)).length === files.size);
	for (const [name, json] of files) {
		const file = path.join(output, name);
		check((await lstat(file)).isFile() && digest(await readFile(file)) === digest(json));
	}
}
