/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { test } from 'node:test';
import { SourceStore } from '../src/sourceStore';

test('creation race reuses one validated source without initialization', async t => {
	const { SourceStore } = require('../src/sourceStore');
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-create-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const target = { directories: ['站点', '比赛'], stem: '中文_题目' }, signal = new AbortController().signal;
	const first = await new SourceStore().openOrCreate(root, target, signal, () => { }, async () => { });
	assert.strictEqual(first.created, true); assert.strictEqual(fs.readFileSync(first.sourcePath, 'utf8'), ''); first.assertCurrent();
	fs.writeFileSync(first.sourcePath, 'retained');
	assert.strictEqual((await new SourceStore().openOrCreate(root, target, signal, () => { }, async () => { })).created, false);
	fs.unlinkSync(first.sourcePath);
	const race = new SourceStore(() => fs.writeFileSync(first.sourcePath.replace(/cpp$/, 'c'), 'racing'));
	const reused = await race.openOrCreate(root, target, signal, () => { }, async () => { });
	assert.strictEqual(reused.created, false); assert.ok(reused.sourcePath.endsWith('.c')); assert.strictEqual(fs.readFileSync(reused.sourcePath, 'utf8'), 'racing');
});

test('replacement and close failure preserve foreign assets', async t => {
	const { SourceStore } = require('../src/sourceStore');
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-create-replace-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const target = { directories: ['site'], stem: 'main' };
	const store = new SourceStore(() => { fs.renameSync(path.join(root, 'site'), path.join(root, 'old')); fs.mkdirSync(path.join(root, 'site')); });
	await assert.rejects(store.openOrCreate(root, target, new AbortController().signal, () => { }, async () => { }));
	assert.deepStrictEqual(fs.readdirSync(path.join(root, 'site')), []);
	const result = await new SourceStore().openOrCreate(root, { directories: [], stem: 'main' }, new AbortController().signal, () => { }, async () => { });
	fs.renameSync(result.sourcePath, result.sourcePath + '.old'); fs.writeFileSync(result.sourcePath, 'foreign');
	assert.throws(() => result.assertCurrent()); assert.strictEqual(fs.readFileSync(result.sourcePath, 'utf8'), 'foreign');
});


function openSource(store: SourceStore, root: string, directory: string, fileName: string, signal: AbortSignal, subdirectory?: string) {
	return store.openOrCreate(root, { directories: [directory, ...(subdirectory ? [subdirectory] : [])], stem: fileName.slice(0, -4) }, signal, () => { }, async () => { });
}

test('Windows native path expansion retains the selected directory spelling and existing filename', { skip: process.platform !== 'win32' }, async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-source-native-alias-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const site = path.join(root, 'nowcoder'); fs.mkdirSync(site);
	const source = path.join(site, '5657_A.cpp'); fs.writeFileSync(source, 'retained source\r\n');
	const identity = fs.lstatSync(source, { bigint: true });
	const native = fs.realpathSync.native;
	const mocked = t.mock.method(require('fs').realpathSync, 'native', (input: fs.PathLike) => path.toNamespacedPath(native(input)));
	t.after(() => mocked.mock.restore());
	const result = await openSource(new SourceStore(), root, 'nowcoder', '5657_a.cpp', new AbortController().signal);
	assert.deepStrictEqual({ sourcePath: result.sourcePath, created: result.created }, { sourcePath: source, created: false });
	assert.strictEqual(fs.readFileSync(result.sourcePath, 'utf8'), 'retained source\r\n');
	const retained = fs.lstatSync(result.sourcePath, { bigint: true });
	assert.strictEqual(retained.dev, identity.dev); assert.strictEqual(retained.ino, identity.ino);
	const created = await openSource(new SourceStore(), root, 'nowcoder', '5657_b.cpp', new AbortController().signal);
	assert.deepStrictEqual({ sourcePath: created.sourcePath, created: created.created }, { sourcePath: path.join(site, '5657_b.cpp'), created: true });
	assert.deepStrictEqual(fs.readdirSync(site).sort(), ['5657_A.cpp', '5657_b.cpp']);
});

test('Windows case-only source targets return the existing file casing without creating a copy', { skip: process.platform !== 'win32' }, async t => {
	const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'oj-source-case-'))); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const site = path.join(root, 'nowcoder'); fs.mkdirSync(site);
	const source = path.join(site, '5657_A.cpp'); fs.writeFileSync(source, 'retained user code\r\n');
	const identity = fs.lstatSync(source, { bigint: true });
	const result = await openSource(new SourceStore(), root, 'nowcoder', '5657_a.cpp', new AbortController().signal);
	assert.deepStrictEqual({ sourcePath: result.sourcePath, created: result.created }, { sourcePath: source, created: false });
	assert.deepStrictEqual(fs.readdirSync(site), ['5657_A.cpp']);
	assert.strictEqual(fs.readFileSync(source, 'utf8'), 'retained user code\r\n');
	const retained = fs.lstatSync(result.sourcePath, { bigint: true });
	assert.strictEqual(retained.dev, identity.dev); assert.strictEqual(retained.ino, identity.ino);
});

test('Windows source canonicalization rejects a changed file identity before returning its casing', { skip: process.platform !== 'win32' }, async t => {
	const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'oj-source-case-identity-'))); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const site = path.join(root, 'nowcoder'); fs.mkdirSync(site);
	const source = path.join(site, '5657_A.cpp'); fs.writeFileSync(source, 'retained');
	const lstatSync = fs.lstatSync; let sourceReads = 0;
	const mocked = t.mock.method(require('fs'), 'lstatSync', (input: fs.PathLike, options?: { bigint?: boolean }) => {
		const stat = options?.bigint ? lstatSync(input, { bigint: true }) : lstatSync(input);
		return input === source && ++sourceReads > 1 ? Object.assign(stat, { ino: options?.bigint ? (stat.ino as bigint) + 1n : Number(stat.ino) + 1 }) : stat;
	});
	t.after(() => mocked.mock.restore());
	await assert.rejects(openSource(new SourceStore(), root, 'nowcoder', '5657_a.cpp', new AbortController().signal), /changed/i);
	assert.strictEqual(fs.readFileSync(source, 'utf8'), 'retained');
	assert.deepStrictEqual(fs.readdirSync(site), ['5657_A.cpp']);
});

test('nested contest source creation checks each ancestor and preserves existing code', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-source-contest-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const open = (store: SourceStore, subdirectory: string) => openSource(store, root, 'nowcoder', '5657_a.cpp', new AbortController().signal, subdirectory);
	const first = await open(new SourceStore(), '训练赛_5657');
	assert.strictEqual(first.sourcePath, path.join(root, 'nowcoder', '训练赛_5657', '5657_a.cpp'));
	fs.writeFileSync(first.sourcePath, 'unchanged');
	assert.strictEqual((await open(new SourceStore(), '训练赛_5657')).created, false);
	assert.strictEqual(fs.readFileSync(first.sourcePath, 'utf8'), 'unchanged');
	await assert.rejects(open(new SourceStore(), '../escape'));
	const replaced = new SourceStore(() => { fs.renameSync(path.join(root, 'nowcoder'), path.join(root, 'old')); fs.mkdirSync(path.join(root, 'nowcoder')); });
	await assert.rejects(open(replaced, '训练赛_5657'));
	assert.deepStrictEqual(fs.readdirSync(path.join(root, 'nowcoder')), []);
});

test('source import exclusively creates a site child and preserves an existing solution', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-source-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const store = new SourceStore(), signal = new AbortController().signal;
	const first = await openSource(store, root, 'luogu', 'P1001.cpp', signal);
	assert.strictEqual(first.created, true); assert.strictEqual(first.sourcePath, path.join(root, 'luogu', 'P1001.cpp'));
	fs.writeFileSync(first.sourcePath, 'user code\r\n');
	assert.strictEqual((await openSource(store, root, 'luogu', 'P1001.cpp', signal)).created, false);
	assert.strictEqual(fs.readFileSync(first.sourcePath, 'utf8'), 'user code\r\n');
	await assert.rejects(openSource(store, root, '../escape', 'x.cpp', signal));
	fs.linkSync(first.sourcePath, path.join(root, 'alias.cpp'));
	await assert.rejects(openSource(store, root, 'luogu', 'P1001.cpp', signal));
});
test('a racing target is kept and a replaced site directory is rejected without cleanup', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-source-race-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const file = path.join(root, 'atcoder', 'abc086_a.cpp');
	const store = new SourceStore(() => fs.writeFileSync(file, 'racing user file'));
	assert.strictEqual((await openSource(store, root, 'atcoder', 'abc086_a.cpp', new AbortController().signal)).created, false);
	assert.strictEqual(fs.readFileSync(file, 'utf8'), 'racing user file');
	const second = new SourceStore(() => { fs.renameSync(path.join(root, 'atcoder'), path.join(root, 'old')); fs.mkdirSync(path.join(root, 'atcoder')); });
	await assert.rejects(openSource(second, root, 'atcoder', 'abc086_b.cpp', new AbortController().signal));
	assert.deepStrictEqual(fs.readdirSync(path.join(root, 'atcoder')), []);
});

test('import rejects directory identity changes above Number precision before creating source', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-source-exact-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const target = path.join(root, 'luogu'), lstatSync = fs.lstatSync;
	let identity = 9007199254740992n;
	const mocked = t.mock.method(require('fs'), 'lstatSync', (input: fs.PathLike, options?: { bigint?: boolean }) => {
		const stat = options?.bigint ? lstatSync(input, { bigint: true }) : lstatSync(input);
		return input === target ? Object.assign(stat, { ino: options?.bigint ? identity : Number(identity) }) : stat;
	});
	t.after(() => mocked.mock.restore());
	const store = new SourceStore(() => { identity++; });
	await assert.rejects(openSource(store, root, 'luogu', 'P1001.cpp', new AbortController().signal), /directory changed/i);
	assert.deepStrictEqual(fs.readdirSync(target), [], 'a rejected identity never creates a source file');
});
