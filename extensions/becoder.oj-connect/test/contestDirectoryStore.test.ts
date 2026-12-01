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
import { resolveContestDirectory } from '../src/contestDirectoryStore';
import { problemImportTarget } from '../src/importTarget';

const ref = (id = '144885'): ProblemRef => ({ site: 'nowcoder', nativeId: 'contest/' + id + '/A', url: 'https://ac.nowcoder.com/acm/contest/' + id + '/A' });
function fixture(t: TestContext) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-contest-registry-'));
	t.after(() => { assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(root, { recursive: true, force: true }); });
	const site = path.join(root, 'nowcoder'), registry = path.join(site, '.oj-connect', 'contests.json');
	const resolve = (id = '144885', title?: string, signal = new AbortController().signal) => resolveContestDirectory(root, 'nowcoder', ref(id), title, signal);
	return { root, site, registry, resolve };
}

test('read-only contest targets calculate missing directories without creating any project state', t => {
	const f = fixture(t);
	const result = Reflect.apply(problemImportTarget, undefined, [ref(), 'nowcoder', '144885_A.cpp', { byContest: true, root: f.root, readOnly: true, contestTitle: 'Training' }]);
	assert.deepStrictEqual(result, { directory: 'nowcoder', subdirectory: 'training_144885', fileName: '144885_a.cpp' });
	assert.deepStrictEqual(fs.readdirSync(f.root), [], 'a source lookup must not create the site, contest directory or registry');
});

test('read-only contest targets retain the recorded directory without recreating a deleted child', t => {
	const f = fixture(t); f.resolve();
	fs.rmdirSync(path.join(f.site, '144885'));
	const before = fs.readFileSync(f.registry);
	const result = Reflect.apply(problemImportTarget, undefined, [ref(), 'nowcoder', '144885_a.cpp', { byContest: true, root: f.root, readOnly: true, contestTitle: 'Renamed' }]);
	assert.deepStrictEqual(result, { directory: 'nowcoder', subdirectory: '144885', fileName: '144885_a.cpp' });
	assert.strictEqual(fs.existsSync(path.join(f.site, '144885')), false);
	assert.deepStrictEqual(fs.readFileSync(f.registry), before);
});

test('first successful project record fixes a contest name across retries, restored titles and deleted directories', t => {
	const f = fixture(t);
	assert.strictEqual(f.resolve(), '144885');
	assert.deepStrictEqual(JSON.parse(fs.readFileSync(f.registry, 'utf8')), { version: 1, entries: [{ site: 'nowcoder', contestId: '144885', directory: '144885', namingVersion: 1 }] });
	assert.strictEqual(f.resolve('144885', '学校训练'), '144885');
	fs.rmdirSync(path.join(f.site, '144885'));
	assert.strictEqual(f.resolve('144885', '学校训练'), '144885');
	assert.ok(fs.statSync(path.join(f.site, '144885')).isDirectory());
	assert.deepStrictEqual(fs.readdirSync(path.join(f.site, '144885')), []);
	assert.strictEqual(f.resolve('144886', '学校训练'), '学校训练_144886');
	const entries = JSON.parse(fs.readFileSync(f.registry, 'utf8')).entries;
	assert.strictEqual(entries.length, 2);
	assert.strictEqual(resolveContestDirectory(f.root, 'other', ref(), '新名', new AbortController().signal), '新名_144885');
});

test('ordinary practice does not create site directories or records', t => {
	const f = fixture(t);
	assert.strictEqual(resolveContestDirectory(f.root, 'nowcoder', { site: 'nowcoder', nativeId: 'problem/1001', url: 'https://ac.nowcoder.com/acm/problem/1001' }, '训练', new AbortController().signal), undefined);
	assert.deepStrictEqual(fs.readdirSync(f.root), []);
});

test('legacy directories are ignored and only the exact canonical directory may reuse existing contents', t => {
	const f = fixture(t); fs.mkdirSync(f.site);
	fs.mkdirSync(path.join(f.site, '2026-11-28_144885'));
	fs.writeFileSync(path.join(f.site, '2026-11-28_144885', '144885_a.cpp'), 'old code');
	assert.strictEqual(f.resolve('144885', '新比赛'), '新比赛_144885');
	fs.mkdirSync(path.join(f.site, '144886')); fs.writeFileSync(path.join(f.site, '144886', 'user.txt'), 'keep');
	assert.strictEqual(f.resolve('144886'), '144886');
	assert.strictEqual(fs.readFileSync(path.join(f.site, '144886', 'user.txt'), 'utf8'), 'keep');
});

test('different official contest IDs cannot claim the same shortened name', t => {
	const f = fixture(t);
	const cf = (id: string): ProblemRef => ({ site: 'codeforces', nativeId: id + '/A', url: 'https://codeforces.com/contest/' + id + '/problem/A' });
	assert.strictEqual(resolveContestDirectory(f.root, 'cf', cf('2153'), 'Codeforces Round 1060 (Div. 2)', new AbortController().signal), 'cf1060_d2');
	assert.throws(() => resolveContestDirectory(f.root, 'cf', cf('2154'), 'Codeforces Round 1060 (Div. 2)', new AbortController().signal), /collision|conflict/i);
});

test('malformed, foreign, oversized and nonordinary records block instead of choosing a new path', t => {
	const f = fixture(t); f.resolve();
	for (const content of [
		'{broken', JSON.stringify({ version: 2, entries: [] }),
		JSON.stringify({ version: 1, entries: [{ site: 'nowcoder', contestId: '../x', directory: 'safe', namingVersion: 1 }] }),
		JSON.stringify({ version: 1, entries: [{ site: 'nowcoder', contestId: '144885', directory: '../x', namingVersion: 1 }] }),
		JSON.stringify({ version: 1, entries: [{ site: 'nowcoder', contestId: '144885', directory: 'safe', namingVersion: 1, source: 'a.cpp' }] }),
		JSON.stringify({ version: 1, entries: [{ site: 'nowcoder', contestId: '144885', directory: '.OJ-CONNECT', namingVersion: 1 }] }),
		JSON.stringify({ version: 1, entries: [], account: 'secret' }), ' '.repeat(1024 * 1024 + 1)
	]) {
		fs.writeFileSync(f.registry, content);
		assert.throws(() => f.resolve('144886', 'new'), /record|registry|metadata/i);
		assert.ok(!fs.existsSync(path.join(f.site, 'new_144886')));
	}
	fs.writeFileSync(f.registry, '{"version":1,"entries":[]}'); fs.linkSync(f.registry, path.join(f.root, 'linked.json'));
	assert.throws(() => f.resolve('144886'), /linked|ordinary|record|registry/i);
});

test('junctions and non-directory site objects never redirect metadata writes', t => {
	const f = fixture(t), outside = path.join(f.root, 'outside'); fs.mkdirSync(outside);
	fs.symlinkSync(outside, f.site, process.platform === 'win32' ? 'junction' : 'dir');
	assert.throws(() => f.resolve(), /redirect|linked|directory/i); assert.deepStrictEqual(fs.readdirSync(outside), []);
	fs.unlinkSync(f.site); fs.writeFileSync(f.site, 'user');
	assert.throws(() => f.resolve(), /directory/i); assert.strictEqual(fs.readFileSync(f.site, 'utf8'), 'user');
});

test('metadata symlinks and a linked .oj-connect directory are rejected', t => {
	const f = fixture(t); f.resolve();
	fs.renameSync(path.join(f.site, '.oj-connect'), path.join(f.site, 'old-records'));
	fs.symlinkSync(path.join(f.site, 'old-records'), path.join(f.site, '.oj-connect'), process.platform === 'win32' ? 'junction' : 'dir');
	assert.throws(() => f.resolve(), /linked|redirect|directory/i);
});

test('root identity replacement during child creation stops before registry publication', t => {
	const f = fixture(t), mkdirSync = fs.mkdirSync;
	const mock = t.mock.method(require('fs'), 'mkdirSync', (input: fs.PathLike, options?: fs.MakeDirectoryOptions) => {
		if (input === f.site) { fs.renameSync(f.root, f.root + '-old'); mkdirSync(f.root); }
		return mkdirSync(input, options);
	});
	t.after(() => { mock.mock.restore(); const old = f.root + '-old'; if (fs.existsSync(old)) { fs.rmSync(old, { recursive: true, force: true }); } });
	assert.throws(() => f.resolve(), /changed/i); assert.ok(!fs.existsSync(f.registry));
});

test('registry compare-and-swap rejects same-inode content changes before rename', t => {
	const f = fixture(t); f.resolve(); const writeSync = fs.writeFileSync;
	const mock = t.mock.method(require('fs'), 'writeFileSync', (file: fs.PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView, options?: fs.WriteFileOptions) => {
		const result = writeSync(file, data, options);
		if (typeof file === 'number') { writeSync(f.registry, '{"version":1,"entries":[]}'); }
		return result;
	});
	t.after(() => mock.mock.restore());
	assert.throws(() => f.resolve('144886'), /changed|publish|registry/i);
	assert.deepStrictEqual(JSON.parse(fs.readFileSync(f.registry, 'utf8')), { version: 1, entries: [] });
});

test('failed publication keeps existing registry and a retry can publish into its empty directory', t => {
	const f = fixture(t); f.resolve(); const original = fs.readFileSync(f.registry, 'utf8');
	const mock = t.mock.method(require('fs'), 'renameSync', () => { throw new Error('controlled publication failure'); });
	assert.throws(() => f.resolve('144886'), /controlled publication failure/);
	assert.strictEqual(fs.readFileSync(f.registry, 'utf8'), original);
	mock.mock.restore();
	assert.strictEqual(f.resolve('144886'), '144886');
});

test('a registry replaced after rename blocks completion and the foreign replacement is never deleted', t => {
	const f = fixture(t); f.resolve(); const renameSync = fs.renameSync;
	const mock = t.mock.method(require('fs'), 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
		renameSync(from, to);
		if (to === f.registry) { renameSync(f.registry, f.registry + '.published'); fs.writeFileSync(f.registry, 'foreign replacement'); }
	});
	t.after(() => mock.mock.restore());
	assert.throws(() => f.resolve('144886'), /changed|publish|registry/i);
	assert.strictEqual(fs.readFileSync(f.registry, 'utf8'), 'foreign replacement');
});

test('cancellation before and after publication prevents a successful return without deleting committed state', t => {
	const f = fixture(t), controller = new AbortController(); controller.abort();
	assert.throws(() => f.resolve('144885', undefined, controller.signal), { name: 'AbortError' });
	assert.deepStrictEqual(fs.readdirSync(f.root), []);
	f.resolve(); const after = new AbortController(), renameSync = fs.renameSync;
	const mock = t.mock.method(require('fs'), 'renameSync', (from: fs.PathLike, to: fs.PathLike) => { renameSync(from, to); after.abort(); });
	t.after(() => mock.mock.restore());
	assert.throws(() => f.resolve('144886', undefined, after.signal), { name: 'AbortError' });
	assert.strictEqual(JSON.parse(fs.readFileSync(f.registry, 'utf8')).entries.length, 2);
});

test('registry directory identities retain all bigint precision at publication boundaries', t => {
	const f = fixture(t); f.resolve(); const lstatSync = fs.lstatSync, writeFileSync = fs.writeFileSync;
	let ino = 9007199254740992n;
	const statMock = t.mock.method(require('fs'), 'lstatSync', (input: fs.PathLike, options?: { bigint?: boolean }) => {
		const stat = options?.bigint ? lstatSync(input, { bigint: true }) : lstatSync(input);
		return input === f.site ? Object.assign(stat, { ino: options?.bigint ? ino : Number(ino) }) : stat;
	});
	const writeMock = t.mock.method(require('fs'), 'writeFileSync', (file: fs.PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView, options?: fs.WriteFileOptions) => { const result = writeFileSync(file, data, options); if (typeof file === 'number') { ino++; } return result; });
	t.after(() => { statMock.mock.restore(); writeMock.mock.restore(); });
	assert.throws(() => f.resolve('144886'), /changed/i);
	assert.strictEqual(JSON.parse(fs.readFileSync(f.registry, 'utf8')).entries.length, 1);
});

test('temporary metadata replaced during the last registry check never replaces the committed record', t => {
	const f = fixture(t); f.resolve(); const original = fs.readFileSync(f.registry, 'utf8'), readSync = fs.readSync;
	let registryReads = 0;
	const mock = t.mock.method(require('fs'), 'readSync', (fd: number, buffer: NodeJS.ArrayBufferView, offset: number, length: number, position: number | null) => {
		const result = readSync(fd, buffer, offset, length, position);
		if (result && fs.fstatSync(fd, { bigint: true }).ino === fs.statSync(f.registry, { bigint: true }).ino && ++registryReads === 2) {
			const temporary = fs.readdirSync(path.dirname(f.registry)).find(name => name.endsWith('.tmp'))!;
			const file = path.join(path.dirname(f.registry), temporary);
			fs.renameSync(file, file + '.owned'); fs.writeFileSync(file, 'foreign temporary');
		}
		return result;
	});
	t.after(() => mock.mock.restore());
	assert.throws(() => f.resolve('144886'), /changed|publish|registry/i);
	assert.strictEqual(fs.readFileSync(f.registry, 'utf8'), original);
	const temporary = fs.readdirSync(path.dirname(f.registry)).find(name => name.endsWith('.tmp'))!;
	assert.strictEqual(fs.readFileSync(path.join(path.dirname(f.registry), temporary), 'utf8'), 'foreign temporary');
});

test('record file link checks, invalid UTF-8 and duplicate metadata identities block without fallback', t => {
	const f = fixture(t); f.resolve();
	const entries = [{ site: 'nowcoder', contestId: '144885', directory: '144885', namingVersion: 1 }, { site: 'nowcoder', contestId: '144885', directory: 'other', namingVersion: 1 }];
	fs.writeFileSync(f.registry, JSON.stringify({ version: 1, entries }));
	assert.throws(() => f.resolve('144886'), /duplicate|collision/i);
	fs.writeFileSync(f.registry, Buffer.from([0xc0, 0xaf]));
	assert.throws(() => f.resolve('144886'), /metadata/i);
	const lstatSync = fs.lstatSync;
	const mock = t.mock.method(require('fs'), 'lstatSync', (input: fs.PathLike, options?: { bigint?: boolean }) => {
		const stat = options?.bigint ? lstatSync(input, { bigint: true }) : lstatSync(input);
		return input === f.registry ? Object.assign(stat, { isSymbolicLink: () => true }) : stat;
	});
	t.after(() => mock.mock.restore());
	assert.throws(() => f.resolve('144886'), /linked|ordinary/i);
});

test('cancellation while staging preserves committed bytes and an immediate retry uses the same target', t => {
	const f = fixture(t); f.resolve(); const before = fs.readFileSync(f.registry, 'utf8'), writeFileSync = fs.writeFileSync, controller = new AbortController();
	const mock = t.mock.method(require('fs'), 'writeFileSync', (file: fs.PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView, options?: fs.WriteFileOptions) => { const result = writeFileSync(file, data, options); if (typeof file === 'number') { controller.abort(); } return result; });
	assert.throws(() => f.resolve('144886', undefined, controller.signal), { name: 'AbortError' });
	assert.strictEqual(fs.readFileSync(f.registry, 'utf8'), before);
	mock.mock.restore(); assert.strictEqual(f.resolve('144886'), '144886');
});
