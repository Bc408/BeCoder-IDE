/* Copyright (c) BeCoder contributors. Licensed under MIT. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { compileDictionary } from '../dictionary-src/compile.mjs';

// Artificial compiler input only. This review record is never attached to real words.
async function fixture(t, change = () => {}) {
	const root = await mkdtemp(path.join(await realpath(tmpdir()), 'beacon-compiler-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const input = path.join(root, 'input'), output = path.join(root, 'out');
	await mkdir(input);
	const sourceIds = ['local'];
	const general = [{ id: 'demo', word: 'demo', senses: [{ id: 'demo.g1', pos: 'n.', text: '测试义项', sourceIds }], forms: [{ word: 'demos', relations: ['plural'], sourceIds }] }];
	const contest = [{ id: 'demo', contest: [{ id: 'demo.c1', text: '测试', sourceIds }] }];
	const sources = [{ id: 'local', title: 'Fixture', version: '1', attribution: 'Test', license: 'Test only', changes: 'None', licenseText: 'Mock license' }];
	const review = { version: 'test', reviewer: 'test-only', date: '2026-01-01', decision: 'approved', distribution: 'approved', senses: ['demo.g1', 'demo.c1'].map(id => ({ id, decision: 'approved', reviewer: 'test-only', date: '2026-01-01', version: 'test' })) };
	change({ general, contest, sources, review });
	review.contentSha256 = createHash('sha256').update(JSON.stringify([general, contest, sources])).digest('hex');
	for (const [key, value] of Object.entries({ general, contest, sources, review })) {
		await writeFile(path.join(input, key + '.json'), JSON.stringify(value));
	}
	return { input, output };
}

test('rejects incomplete or unaudited data before writing', async t => {
	for (const change of [
		x => x.general[0].senses = [], x => x.general[0].senses[0].text = ' ', x => x.contest[0].id = 'absent',
		x => x.general.push(x.general[0]), x => x.general[0].forms[0].relations = ['unknown'],
		x => x.general[0].forms[0].word = '../outside', x => x.sources.length = 0, x => delete x.sources[0].licenseText,
		x => x.review.reviewer = '', x => x.review.senses.pop(), x => x.review.distribution = 'pending',
		x => x.contest[0].contest[0].formula = { tex: '\\badcommand{', text: 'x', sourceIds: ['local'] }
	]) {
		const { input, output } = await fixture(t, change);
		await assert.rejects(compileDictionary(input, output));
		assert.equal(existsSync(output), false);
	}
});

test('rebuild is deterministic after packaging and review is bound to content', async t => {
	const { input, output } = await fixture(t);
	await compileDictionary(input, output);
	const collect = async () => Promise.all((await readdir(output)).sort().map(name => readFile(path.join(output, name), 'utf8')));
	const bytes = await collect();
	assert.equal(bytes.length, 28);
	assert.deepEqual(bytes.map(value => JSON.stringify(JSON.parse(value))), bytes);
	assert.doesNotMatch(bytes.join(''), /test-only|Mock license/);
	await compileDictionary(input, output);
	assert.deepEqual(await collect(), bytes);
	const file = path.join(input, 'general.json');
	await writeFile(file, (await readFile(file, 'utf8')).replace('测试义项', '改写'));
	await assert.rejects(compileDictionary(input, output));
	assert.deepEqual(await collect(), bytes);
});

test('a damaged old manifest blocks replacement before any file changes', async t => {
	const { input, output } = await fixture(t);
	const { input: replacement } = await fixture(t, x => x.general[0].senses[0].text = 'Replacement');
	await compileDictionary(input, output);
	const file = path.join(output, 'manifest.json');
	const original = await readFile(file, 'utf8');
	const snapshot = async () => Promise.all((await readdir(output)).sort().map(async name => [name, await readFile(path.join(output, name))]));
	for (const damage of [
		m => m.files['index.json'].size = 0,
		m => m.files['entries-z.json'].size++,
		m => delete m.files['index.json'].size,
		m => m.headwordCount = 0
	]) {
		const manifest = JSON.parse(original);
		damage(manifest);
		await writeFile(file, JSON.stringify(manifest));
		const before = await snapshot();
		await assert.rejects(compileDictionary(replacement, output), /Invalid dictionary data/);
		assert.deepEqual(await snapshot(), before);
	}
});

test('D1.2 keeps the six revised readings distinct in the isolated sample', async () => {
	const input = path.join(import.meta.dirname, 'fixtures/dictionary');
	const [general, contest] = await Promise.all(['general', 'contest'].map(async name => JSON.parse(await readFile(path.join(input, `${name}.json`), 'utf8'))));
	const senses = new Map([...general, ...contest].flatMap(card => (card.senses ?? card.contest).map(sense => [sense.id, sense])));
	assert.match(senses.get('constraint.c1').text, /若题目保证.*两两不同.*判断.*构造/);
	assert.match(senses.get('permutation.c1').text, /出现次数.*长度为 n.*恰好出现一次/);
	assert.match(senses.get('choose.c1').text, /distinct.*重复.*顺序.*i < j/);
	assert.match(senses.get('consecutive.c2').text, /6、8、7.*原顺序.*递增/);
	const relax = senses.get('relax.c1');
	assert.match(relax.text, /d\[u\].*有限值/);
	assert.match(relax.note, /9 改为 7.*仍为 6.*d\[u\].*无穷大/);
	assert.match(senses.get('leave.g5').text, /旧式或法律用语.*without leave/);
});

test('the sample attributes each plural spelling only to sources that list it', async () => {
	const input = path.join(import.meta.dirname, 'fixtures/dictionary');
	const general = JSON.parse(await readFile(path.join(input, 'general.json'), 'utf8'));
	const sources = JSON.parse(await readFile(path.join(input, 'sources.json'), 'utf8'));
	// OEWN 2026 lists the irregular plural. The alternative and the verb form come from the English inflection tables.
	for (const [word, irregular, regular] of [['vertex', 'vertices', 'vertexes'], ['index', 'indices', 'indexes'], ['matrix', 'matrices', 'matrixes']]) {
		const forms = general.find(entry => entry.word === word).forms;
		assert.deepEqual(forms.find(form => form.word === irregular).sourceIds, [`K.${word}`, `E.${word}`]);
		const alternative = forms.find(form => form.word === regular);
		assert.deepEqual(alternative.sourceIds, [`K.${word}`], regular);
		assert.deepEqual(alternative.relations, word === 'index' ? ['plural', 'thirdPerson'] : ['plural']);
		assert.equal(sources.find(source => source.id === `E.${word}`).changes.includes(regular), false);
	}
});

test('rejects unapproved real samples and preserves foreign output', async t => {
	const { input, output } = await fixture(t);
	await assert.rejects(compileDictionary(path.join(import.meta.dirname, 'fixtures/dictionary'), output));
	assert.equal(existsSync(output), false);
	await mkdir(output);
	await writeFile(path.join(output, 'keep.txt'), 'mine');
	await assert.rejects(compileDictionary(input, output));
	assert.deepEqual(await readdir(output), ['keep.txt']);
	assert.equal(await readFile(path.join(output, 'keep.txt'), 'utf8'), 'mine');
});

test('review cannot waive incomplete license metadata, invalid forms or unrelated sources', async t => {
	for (const change of [
		x => x.sources[0].license = '待复核', x => x.sources[0].licenseText = 'pending',
		x => x.sources.push({ ...x.sources[0], id: 'unused' }),
		x => x.general[0].forms[0].word = 'more another',
		x => x.general[0].forms[0].relations = ['plural', 'plural'],
		x => x.review.version = 'D1.1-test', x => x.review.date = '2026-02-30', x => x.review.reviewer = '待填',
		x => x.review.senses[0].reviewer = 'pending', x => x.review.senses[1].decision = 'rejected',
		x => x.review.senses[1].date = 'n/a', x => x.review.senses[1].version = 'other',
		x => x.general[0].senses[0].pos = 'xxx', x => x.general[0].senses[0].sourceIds = ['local', 'local'],
		x => x.general[0].forms.push(x.general[0].forms[0]), x => x.contest[0].contest[0].collocations = ['x', 'x'],
		x => { x.general[0].ukIpa = 'plain words'; x.general[0].ipaSourceIds = ['local']; },
		x => { x.general[0].senses[0].id = 'demo.g'; x.review.senses[0].id = 'demo.g'; }
	]) {
		const { input, output } = await fixture(t, change);
		await assert.rejects(compileDictionary(input, output));
		assert.equal(existsSync(output), false);
	}
});

test('source notices cover real display fields but never include review metadata', async t => {
	const { input, output } = await fixture(t);
	const notice = await compileDictionary(input, output);
	const [version, digest, sources] = notice.split('\n');
	assert.equal(version, 'BeCoder Dictionary: test');
	assert.equal(digest, 'Dictionary manifest SHA-256: ' + createHash('sha256').update(await readFile(path.join(output, 'manifest.json'))).digest('hex'));
	assert.match(sources, /^Dictionary source notices: /);
	assert.deepEqual(JSON.parse(sources.slice('Dictionary source notices: '.length)), JSON.parse(await readFile(path.join(input, 'sources.json'), 'utf8')));
	assert.doesNotMatch(notice, /test-only|decision|contentSha256/);
});

test('rejects a pre-existing foreign file with a generated name', async t => {
	const { input, output } = await fixture(t);
	await mkdir(output);
	const file = path.join(output, 'index.json');
	await writeFile(file, 'foreign');
	await assert.rejects(compileDictionary(input, output));
	assert.equal(await readFile(file, 'utf8'), 'foreign');
});

test('approved synthetic dataset projects multiple senses, references, IPA, formula and merged forms', async t => {
	const { input, output } = await fixture(t, ({ general, contest, sources, review }) => {
		sources.push({ ...sources[0], id: 'second', title: 'Second test source' });
		general[0].senses.push({ id: 'demo.g2', pos: 'v.', text: '另一项', sourceIds: ['second'] });
		review.senses.push({ ...review.senses[0], id: 'demo.g2' });
		Object.assign(general[0], { ukIpa: '/a/', usIpa: '[b]', ipaSourceIds: ['local'] });
		general[0].forms[0].relations.push('thirdPerson');
		contest[0].contest[0].formula = { tex: 'x^2', text: 'x²', sourceIds: ['second'] };
	});
	await compileDictionary(input, output);
	const read = async file => JSON.parse(await readFile(path.join(output, file), 'utf8'));
	const { demo } = await read('entries-d.json');
	assert.deepEqual(demo.sources.map(s => s.id), ['local', 'second']);
	assert.deepEqual([demo.senses.length, demo.ukIpa, demo.usIpa, demo.contest[0].formula.text], [2, '/a/', '[b]', 'x²']);
	assert.deepEqual((await read('index.json')).demos, [{ id: 'demo', relations: ['plural', 'thirdPerson'] }]);
});

test('the approved snapshot builds identically for development and the authorized BeCoder release', async t => {
	const input = path.join(import.meta.dirname, '../dictionary-src');
	const { output } = await fixture(t);
	// D9.2-r3 is approved for a specific release, independently of the development branch.
	const releaseVersion = '2.5.2';
	const { version: developmentVersion } = JSON.parse(await readFile(path.join(import.meta.dirname, '../../../package.json'), 'utf8'));
	if (developmentVersion !== releaseVersion) {
		await assert.rejects(compileDictionary(input, output, { releaseVersion: developmentVersion }), /not approved for this product version/);
	}
	await assert.rejects(compileDictionary(input, output, { releaseVersion: '0.0.0' }), /not approved for this product version/);
	assert.equal(existsSync(output), false);
	const notice = await compileDictionary(input, output, { releaseVersion });
	assert.equal(await compileDictionary(input, output, { development: true }), notice);
	const manifest = JSON.parse(await readFile(path.join(output, 'manifest.json'), 'utf8'));
	const load = async name => JSON.parse(await readFile(path.join(input, `${name}.json`), 'utf8'));
	const [general, contest, references, batch] = await Promise.all(['general', 'contest', 'sources', 'review'].map(load));
	assert.equal(manifest.distribution, 'approved');
	assert.equal(manifest.distributionApprovedOn, batch.distributionApproval.date);
	assert.equal(batch.distributionApproval.productVersion, releaseVersion);
	assert.equal(manifest.dataVersion, batch.version);
	assert.equal(manifest.headwordCount, new Set(general.map(row => row.id)).size);
	assert.equal(manifest.contestCount, new Set(contest.map(row => row.id)).size);
	assert.ok(manifest.contestCount >= 500, 'Expected at least 500 distinct contest headwords');
	const cards = new Map(general.map(row => [row.id, row]));
	for (const { id, contest: meanings } of contest) {
		const card = cards.get(id);
		assert.ok(card?.senses.length && card.examples?.length && meanings.length, id);
		assert.ok(card.senses.every(sense => sense.sourceIds.some(ref => ref.startsWith('E.') || ref.startsWith('W.'))), id);
		assert.ok(meanings.every(sense => sense.sourceIds.some(ref => ref !== 'B')), id);
	}
	const sources = JSON.parse(notice.split('\n')[2].slice('Dictionary source notices: '.length));
	assert.deepEqual(sources, references);
	for (const ref of sources.filter(source => source.id.startsWith('W.'))) {
		assert.ok(ref.history.endsWith('&action=history'), ref.id);
	}
	assert.doesNotMatch(notice, /project-owner|审校记录|"reviewer"|"decision"|Kaikki/);
	const licenses = JSON.parse(await readFile(path.join(input, 'licenses.json'), 'utf8'));
	assert.equal(Object.keys(licenses).length, 4);
	for (const [name, body] of Object.entries(licenses)) {
		assert.ok(notice.includes(`${name}\n${body}`), name);
		assert.equal(notice.split(body).length, 2, name);
	}
});

test('revision ledger covers only retained Wiktionary fields and keeps the additional credit', async () => {
	const load = async file => JSON.parse(await readFile(path.join(import.meta.dirname, file), 'utf8'));
	const ledger = await load('../../../docs/beacon/review/offline-dictionary-revisions.json');
	const review = await load('../dictionary-src/review.json');
	const sources = await load('../dictionary-src/sources.json');
	for (const key of ['version', 'contentSha256', 'licensesSha256']) {
		assert.equal(ledger[key], review[key], key);
	}
	const remaining = new Map(sources.filter(s => s.id.startsWith('W.')).map(s => [s.id, s]));
	const templates = new Set(ledger.templates.map(t => t.title));
	const general = await load('../dictionary-src/general.json');
	for (const word of ['consecutive', 'transition']) {
		const card = general.find(entry => entry.id === word);
		assert.equal(card.senses.length, word === 'consecutive' ? 1 : 3);
		assert.ok(['ukIpa', 'usIpa', 'ipaSourceIds'].every(key => !Object.hasOwn(card, key)));
		assert.ok(!remaining.has(`W.${word}.ipa`));
	}
	assert.ok(remaining.has('W.transition.forms'));
	assert.ok(remaining.has('W.constraint.condition'));
	assert.equal(new Set(ledger.pages.map(p => p.title)).size, ledger.pages.length);
	for (const page of ledger.pages) {
		assert.ok(page.templates.every(name => templates.has(name)), page.title);
		assert.ok(Object.keys(page.fields).length && page.history.count > 0, page.title);
		for (const [id, field] of Object.entries(page.fields)) {
			const source = remaining.get(id);
			assert.ok(source && id.startsWith(`W.${page.title}.`), id);
			assert.ok(source.version.startsWith(`oldid=${page.oldid} `), id);
			assert.ok(field.uses.length && Object.keys(field.lines).length, id);
			assert.ok(['standard', 'credit'].includes(field.decision), id);
			if (id === 'W.constraint.condition') {
				assert.equal(field.decision, 'credit');
				assert.match(source.attribution, /English Wikipedia contributors.*oldid=193740827.*action=history/);
			}
			remaining.delete(id);
		}
	}
	assert.deepEqual([...remaining.keys()], []);
	assert.equal(review.distribution, 'approved');
	assert.equal(review.distributionApproval.decision, 'approved-for-distribution');
	for (const key of ['version', 'contentSha256', 'licensesSha256']) {
		assert.equal(review.distributionApproval[key], ledger[key], key);
	}
});

test('separate distribution approval binds both digests and the version of a synthetic batch', async t => {
	const { input, output } = await fixture(t, ({ general, contest, sources }) => {
		general[0].senses[0].sourceIds[0] = 'B';
		contest[0].contest[0].sourceIds[0] = 'B';
		sources[0] = { id: 'B', title: 'Fixture', version: 'test', attribution: 'Test', license: 'Test only', changes: 'None', licenseFiles: ['CC/BY-SA-4.0.txt'] };
	});
	const file = path.join(input, 'review.json');
	const { version, contentSha256 } = JSON.parse(await readFile(file, 'utf8'));
	const licenses = JSON.stringify({ 'CC/BY-SA-4.0.txt': 'Mock license' });
	await writeFile(path.join(input, 'licenses.json'), licenses);
	const licensesSha256 = createHash('sha256').update(licenses).digest('hex');
	const batch = { version, contentSha256, licensesSha256, authorization: 'project-owner', date: '2026-01-01' };
	const save = distributionApproval => writeFile(file, JSON.stringify({ ...batch, decision: 'approved', distribution: 'approved', distributionApproval }));
	const approval = { ...batch, decision: 'approved-for-distribution' };
	await writeFile(file, JSON.stringify({ ...batch, decision: 'approved', distribution: 'development-only' }));
	await assert.rejects(compileDictionary(input, output), /not cleared for distribution/);
	await assert.rejects(compileDictionary(input, output, { development: true, releaseVersion: '2.5.0' }), /not cleared for distribution/);
	assert.equal(existsSync(output), false);
	const developmentOutput = path.join(path.dirname(output), 'development');
	await compileDictionary(input, developmentOutput, { development: true });
	assert.equal(JSON.parse(await readFile(path.join(developmentOutput, 'manifest.json'), 'utf8')).distribution, 'development-only');
	for (const change of [{ decision: undefined }, { decision: 'approved' }, { decision: 'rejected' }, { version: 'other' }, { contentSha256: 'other' }, { licensesSha256: 'other' }, { authorization: 'other' }, { date: '2025-12-31' }, { date: '2026-02-30' }]) {
		await save({ ...approval, ...change });
		await assert.rejects(compileDictionary(input, output));
		assert.equal(existsSync(output), false);
	}
	await save(approval);
	await compileDictionary(input, output);
	const manifest = JSON.parse(await readFile(path.join(output, 'manifest.json'), 'utf8'));
	assert.equal(manifest.distributionApprovedOn, batch.date);
});

test('owner intake rejects changed data, invalid evidence, mixed decisions and incomplete notices', async t => {
	const dir = path.join(import.meta.dirname, '../dictionary-src');
	for (const change of [
		x => x.review.decision = 'pending', x => x.review.authorization = 'unknown', x => x.review.date = '2026-02-30', x => x.review.date = '2026-13-31',
		x => x.review.senses = [], x => x.review.reviewer = 'test', x => x.review.distribution = 'pending',
		x => x.sources.find(s => s.history).license = 'CC BY-SA 4.0（逐页例外待复核）',
		x => x.review.distributionApproval = {}, x => delete x.review.distributionApproval, x => x.review.distribution = 'development-only',
		x => x.review.version = 'D1.1-test', x => x.review.version = 'another',
		x => x.review.contentSha256 = '0'.repeat(64), x => x.licenses['CC/BY-4.0.txt'] += 'changed',
		x => delete x.licenses['OEWN/LICENSE.md'], x => x.sources.find(s => s.history).url = 'https://example.org/',
		x => x.sources.find(s => s.history).version = 'oldid=1',
		x => x.sources.find(s => s.history).history = 'https://example.org/other', x => x.sources[1].licenseFiles = [],
		x => x.sources[0].licenseFiles = ['../LICENSE'], x => x.sources[0].licenseFiles = ['missing'],
		x => x.sources[0].licenseFiles = ['OEWN/LICENSE.md'], x => x.sources[0].license = 'pending'
	]) {
		const { input, output } = await fixture(t);
		const data = {};
		for (const key of ['general', 'contest', 'sources', 'licenses', 'review']) {
			data[key] = JSON.parse(await readFile(path.join(dir, `${key}.json`), 'utf8'));
		}
		const originalSources = JSON.stringify(data.sources);
		change(data);
		// Exercise metadata validation even when the modified source list has a matching digest.
		if (JSON.stringify(data.sources) !== originalSources) {
			data.review.contentSha256 = createHash('sha256').update(JSON.stringify([data.general, data.contest, data.sources])).digest('hex');
		}
		for (const [key, value] of Object.entries(data)) { await writeFile(path.join(input, `${key}.json`), JSON.stringify(value)); }
		await assert.rejects(compileDictionary(input, output, { development: true }), undefined, String(change));
		assert.equal(existsSync(output), false);
	}
});
