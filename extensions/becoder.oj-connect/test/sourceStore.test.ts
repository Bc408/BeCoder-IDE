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

test('Windows native path expansion retains the selected directory spelling and existing filename', { skip: process.platform !== 'win32' }, async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-source-native-alias-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const site = path.join(root, 'nowcoder'); fs.mkdirSync(site);
	const source = path.join(site, '5657_A.cpp'); fs.writeFileSync(source, 'retained source\r\n');
	const identity = fs.lstatSync(source, { bigint: true });
	const native = fs.realpathSync.native;
	const mocked = t.mock.method(require('fs').realpathSync, 'native', (input: fs.PathLike) => path.toNamespacedPath(native(input)));
	t.after(() => mocked.mock.restore());
	const result = await new SourceStore().openOrCreate(root, 'nowcoder', '5657_a.cpp', new AbortController().signal);
	assert.deepStrictEqual(result, { sourcePath: source, created: false });
	assert.strictEqual(fs.readFileSync(result.sourcePath, 'utf8'), 'retained source\r\n');
	const retained = fs.lstatSync(result.sourcePath, { bigint: true });
	assert.strictEqual(retained.dev, identity.dev); assert.strictEqual(retained.ino, identity.ino);
	const created = await new SourceStore().openOrCreate(root, 'nowcoder', '5657_b.cpp', new AbortController().signal);
	assert.deepStrictEqual(created, { sourcePath: path.join(site, '5657_b.cpp'), created: true });
	assert.deepStrictEqual(fs.readdirSync(site).sort(), ['5657_A.cpp', '5657_b.cpp']);
});

test('Windows case-only source targets return the existing file casing without creating a copy', { skip: process.platform !== 'win32' }, async t => {
	const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'oj-source-case-'))); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const site = path.join(root, 'nowcoder'); fs.mkdirSync(site);
	const source = path.join(site, '5657_A.cpp'); fs.writeFileSync(source, 'retained user code\r\n');
	const identity = fs.lstatSync(source, { bigint: true });
	const result = await new SourceStore().openOrCreate(root, 'nowcoder', '5657_a.cpp', new AbortController().signal);
	assert.deepStrictEqual(result, { sourcePath: source, created: false });
	assert.deepStrictEqual(fs.readdirSync(site), ['5657_A.cpp']);
	assert.strictEqual(fs.readFileSync(source, 'utf8'), 'retained user code\r\n');
	const retained = fs.lstatSync(result.sourcePath, { bigint: true });
	assert.strictEqual(retained.dev, identity.dev); assert.strictEqual(retained.ino, identity.ino);
});

test('Windows source canonicalization rejects a changed file identity before returning its casing', { skip: process.platform !== 'win32' }, async t => {
	const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'oj-source-case-identity-'))); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const site = path.join(root, 'nowcoder'); fs.mkdirSync(site);
	const source = path.join(site, '5657_A.cpp'); fs.writeFileSync(source, 'retained');
	const lstatSync = fs.lstatSync;
	const mocked = t.mock.method(require('fs'), 'lstatSync', (input: fs.PathLike, options?: { bigint?: boolean }) => {
		const stat = options?.bigint ? lstatSync(input, { bigint: true }) : lstatSync(input);
		return input === source ? Object.assign(stat, { ino: options?.bigint ? (stat.ino as bigint) + 1n : Number(stat.ino) + 1 }) : stat;
	});
	t.after(() => mocked.mock.restore());
	await assert.rejects(new SourceStore().openOrCreate(root, 'nowcoder', '5657_a.cpp', new AbortController().signal), /source file changed/i);
	assert.strictEqual(fs.readFileSync(source, 'utf8'), 'retained');
	assert.deepStrictEqual(fs.readdirSync(site), ['5657_A.cpp']);
});

test('nested contest source creation checks each ancestor and preserves existing code', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-source-contest-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const open = (store: SourceStore, subdirectory: string) => Reflect.apply(store.openOrCreate, store, [root, 'nowcoder', '5657_a.cpp', new AbortController().signal, subdirectory]);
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
	const first = await store.openOrCreate(root, 'luogu', 'P1001.cpp', signal);
	assert.strictEqual(first.created, true); assert.strictEqual(first.sourcePath, path.join(root, 'luogu', 'P1001.cpp'));
	fs.writeFileSync(first.sourcePath, 'user code\r\n');
	assert.strictEqual((await store.openOrCreate(root, 'luogu', 'P1001.cpp', signal)).created, false);
	assert.strictEqual(fs.readFileSync(first.sourcePath, 'utf8'), 'user code\r\n');
	await assert.rejects(store.openOrCreate(root, '../escape', 'x.cpp', signal));
	fs.linkSync(first.sourcePath, path.join(root, 'alias.cpp'));
	await assert.rejects(store.openOrCreate(root, 'luogu', 'P1001.cpp', signal));
});
test('a racing target is kept and a replaced site directory is rejected without cleanup', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oj-source-race-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const file = path.join(root, 'atcoder', 'abc086_a.cpp');
	const store = new SourceStore(() => fs.writeFileSync(file, 'racing user file'));
	assert.strictEqual((await store.openOrCreate(root, 'atcoder', 'abc086_a.cpp', new AbortController().signal)).created, false);
	assert.strictEqual(fs.readFileSync(file, 'utf8'), 'racing user file');
	const second = new SourceStore(() => { fs.renameSync(path.join(root, 'atcoder'), path.join(root, 'old')); fs.mkdirSync(path.join(root, 'atcoder')); });
	await assert.rejects(second.openOrCreate(root, 'atcoder', 'abc086_b.cpp', new AbortController().signal));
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
	await assert.rejects(store.openOrCreate(root, 'luogu', 'P1001.cpp', new AbortController().signal), /directory changed/i);
	assert.deepStrictEqual(fs.readdirSync(target), [], 'a rejected identity never creates a source file');
});
