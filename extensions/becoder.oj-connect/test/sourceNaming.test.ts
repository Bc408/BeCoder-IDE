/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { test, type TestContext } from 'node:test';
import type { ProblemRef } from '../src/domain';
import { problemImportTarget } from '../src/importTarget';
const { locateSourceFile } = require(path.resolve(__dirname, '../../../becoder.setup/out-test/src/sourceLocator.js'));
function locateProblemSource(root: string, ref: ProblemRef, settings: ProblemImportSettings, fileName: string, contestTitle?: string) {
	if (!/\.cpp$/i.test(fileName)) { throw new Error('Invalid source filename.'); }
	const target = problemImportTarget(ref, settings.directories[ref.site], fileName, { root, byContest: settings.byContest, contestTitle, readOnly: true });
	const found = locateSourceFile({ root, target: { directories: [target.directory, ...(target.subdirectory ? [target.subdirectory] : [])], stem: target.fileName.slice(0, -4) }, signal: new AbortController().signal, assertCurrent() {}, async assertAssociation() {} });
	return { target, ...(found.sourcePath ? { sourcePath: found.sourcePath } : {}) };
}
import { resolveContestDirectory } from '../src/contestDirectoryStore';
import { defaultDirectories, type ProblemImportSettings } from '../src/settings';

const problem: ProblemRef = { site: 'luogu', nativeId: 'P2753', url: 'https://www.luogu.com.cn/problem/P2753' };
const contest: ProblemRef = { site: 'codeforces', nativeId: '2153/A', url: 'https://codeforces.com/contest/2153/problem/A' };

function fixture(t: TestContext, byContest = true) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-locate-'));
	t.after(() => { assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(root, { recursive: true, force: true }); });
	const settings: ProblemImportSettings = { byContest, directories: { ...defaultDirectories } };
	const locate = (ref = problem, fileName = 'p2753.cpp', title?: string) => locateProblemSource(root, ref, settings, fileName, title);
	const create = (name: string, directory = 'luogu') => {
		const folder = path.join(root, directory); fs.mkdirSync(folder, { recursive: true });
		const source = path.join(folder, name); fs.writeFileSync(source, '// retain user code\r\n'); return source;
	};
	return { root, settings, locate, create };
}

test('a missing source returns its canonical target without creating project files', t => {
	const f = fixture(t);
	assert.deepStrictEqual(f.locate(), { target: { directory: 'luogu', fileName: 'p2753.cpp' } });
	assert.deepStrictEqual(fs.readdirSync(f.root), []);
	assert.deepStrictEqual(f.locate(contest, '2153_a.cpp', 'Codeforces Round 1060 (Div. 2)'), { target: { directory: 'codeforces', subdirectory: 'cf1060_d2', fileName: '2153_a.cpp' } });
	assert.deepStrictEqual(fs.readdirSync(f.root), []);
});

for (const extension of ['c', 'cpp', 'cc', 'cxx']) {
	test(`a unique .${extension} source is reused without preferring a new cpp file`, t => {
		const f = fixture(t), source = f.create('p2753.' + extension);
		assert.deepStrictEqual(f.locate(), { target: { directory: 'luogu', fileName: 'p2753.cpp' }, sourcePath: source });
		assert.strictEqual(fs.readFileSync(source, 'utf8'), '// retain user code\r\n');
		assert.deepStrictEqual(fs.readdirSync(path.dirname(source)), ['p2753.' + extension]);
	});
}

test('several supported extensions are ambiguous and none is silently selected', t => {
	const f = fixture(t); f.create('p2753.c'); f.create('p2753.cpp');
	assert.throws(() => f.locate(), /oj-connect-source-ambiguous/);
	assert.deepStrictEqual(fs.readdirSync(path.join(f.root, 'luogu')).sort(), ['p2753.c', 'p2753.cpp']);
});

test('the exact current site and contest path is the only source search boundary', t => {
	const f = fixture(t);
	f.create('2153_a.cpp', 'codeforces');
	f.create('2153_a.c', 'codeforces/old_2153');
	f.create('p2753.c', 'elsewhere');
	assert.deepStrictEqual(f.locate(contest, '2153_a.cpp'), { target: { directory: 'codeforces', subdirectory: 'cf_2153', fileName: '2153_a.cpp' } });
	assert.deepStrictEqual(f.locate(), { target: { directory: 'luogu', fileName: 'p2753.cpp' } });
	assert.strictEqual(locateProblemSource(f.root, contest, { ...f.settings, byContest: false }, '2153_a.cpp').sourcePath, path.join(f.root, 'codeforces', '2153_a.cpp'));
	assert.strictEqual(fs.existsSync(path.join(f.root, 'codeforces', '.oj-connect')), false);
});

test('an existing contest record remains authoritative for read-only source location', t => {
	const f = fixture(t);
	resolveContestDirectory(f.root, 'codeforces', contest, 'Codeforces Round 1060 (Div. 2)', new AbortController().signal);
	const source = f.create('2153_a.cxx', 'codeforces/cf1060_d2');
	const registry = path.join(f.root, 'codeforces', '.oj-connect', 'contests.json'), before = fs.readFileSync(registry);
	assert.strictEqual(f.locate(contest, '2153_a.cpp', 'Renamed').sourcePath, source);
	assert.deepStrictEqual(fs.readFileSync(registry), before);
	fs.writeFileSync(registry, '{invalid');
	assert.throws(() => f.locate(contest, '2153_a.cpp'), /metadata|registry/i);
});

test('read-only registry collisions fail instead of searching or recording another directory', t => {
	const f = fixture(t);
	resolveContestDirectory(f.root, 'codeforces', contest, 'Codeforces Round 1060 (Div. 2)', new AbortController().signal);
	const other: ProblemRef = { site: 'codeforces', nativeId: '2154/A', url: 'https://codeforces.com/contest/2154/problem/A' };
	assert.throws(() => f.locate(other, '2154_a.cpp', 'Codeforces Round 1060 (Div. 2)'), /collision|conflict/i);
	assert.deepStrictEqual(fs.readdirSync(path.join(f.root, 'codeforces')).sort(), ['.oj-connect', 'cf1060_d2']);
});

test('linked or nonordinary source paths and ancestors are not treated as missing', t => {
	const f = fixture(t), outside = path.join(f.root, 'outside'); fs.mkdirSync(outside);
	fs.symlinkSync(outside, path.join(f.root, 'luogu'), process.platform === 'win32' ? 'junction' : 'dir');
	assert.throws(() => f.locate(), /linked|redirect|ordinary|directory/i);
	fs.unlinkSync(path.join(f.root, 'luogu')); fs.mkdirSync(path.join(f.root, 'luogu'));
	fs.mkdirSync(path.join(f.root, 'luogu', 'p2753.cpp'));
	assert.throws(() => f.locate(), /ordinary|source/i);
	fs.rmdirSync(path.join(f.root, 'luogu', 'p2753.cpp'));
	const source = f.create('p2753.c'); fs.linkSync(source, path.join(outside, 'p2753.c'));
	assert.throws(() => f.locate(), /ordinary|linked|source/i);
	assert.strictEqual(fs.readFileSync(source, 'utf8'), '// retain user code\r\n');
});

test('invalid filenames and redirected workspace roots fail before any search', t => {
	const f = fixture(t);
	for (const name of ['../p2753.cpp', 'p2753.cpp/other', 'con.cpp', '.p2753.cpp', 'p2753.txt']) { assert.throws(() => f.locate(problem, name), /filename|source/i); }
	const redirected = path.join(f.root, 'alias'); fs.symlinkSync(f.root, redirected, process.platform === 'win32' ? 'junction' : 'dir');
	assert.throws(() => locateProblemSource(redirected, problem, f.settings, 'p2753.cpp'), /linked|redirect|directory/i);
});

test('unreadable source directories report their error instead of returning a missing candidate', t => {
	const f = fixture(t); f.create('p2753.cpp');
	const folder = path.join(f.root, 'luogu'), readdirSync = fs.readdirSync;
	const mocked = t.mock.method(require('fs'), 'readdirSync', (input: fs.PathLike, options?: fs.ObjectEncodingOptions) => {
		if (input === folder) { throw Object.assign(new Error('controlled directory read failure'), { code: 'EACCES' }); }
		return readdirSync(input, options);
	});
	t.after(() => mocked.mock.restore());
	assert.throws(() => f.locate(), /controlled directory read failure/);
});

test('linked contest records are rejected by read-only lookup without following their contents', t => {
	const f = fixture(t);
	resolveContestDirectory(f.root, 'codeforces', contest, 'Codeforces Round 1060 (Div. 2)', new AbortController().signal);
	const registry = path.join(f.root, 'codeforces', '.oj-connect', 'contests.json');
	fs.linkSync(registry, path.join(f.root, 'linked-record.json'));
	assert.throws(() => f.locate(contest, '2153_a.cpp'), /linked|ordinary/i);
});

test('Windows source spelling and native path expansion preserve the actual filename', { skip: process.platform !== 'win32' }, t => {
	const f = fixture(t), source = f.create('P2753.CXX');
	const native = fs.realpathSync.native;
	const mocked = t.mock.method(require('fs').realpathSync, 'native', (input: fs.PathLike) => path.toNamespacedPath(native(input)));
	t.after(() => mocked.mock.restore());
	assert.strictEqual(f.locate().sourcePath, source);
	assert.strictEqual(fs.readFileSync(source, 'utf8'), '// retain user code\r\n');
});
