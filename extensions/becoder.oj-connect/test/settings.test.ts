/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { readFileSync } from 'fs';
import { join } from 'path';
import { test } from 'node:test';
import { readDirectories, readImportSettings } from '../src/settings';

test('import settings are validated and copied before asynchronous work', () => {
	const directories = readDirectories(undefined), input = { byContest: true, directories };
	const snapshot = readImportSettings(input);
	directories.nowcoder = 'changed'; input.byContest = false;
	assert.strictEqual(snapshot.byContest, true);
	assert.strictEqual(snapshot.directories.nowcoder, 'nowcoder');
	assert.strictEqual(Object.isFrozen(snapshot.directories), true);
	for (const value of [{ byContest: 'true', directories }, { byContest: true, directories, extra: true }, { byContest: true, directories: { nowcoder: '../escape' } }]) { assert.throws(() => readImportSettings(value)); }
});

test('contest folders default on as a personal application setting', () => {
	const root = join(__dirname, '..', '..'), manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
	const setting = manifest.contributes.configuration.properties['becoder.ojConnect.groupByContest'];
	assert.ok(setting);
	assert.strictEqual(setting.default, true);
	assert.strictEqual(setting.scope, 'application');
	for (const file of ['package.nls.json', 'package.nls.zh-cn.json']) {
		assert.ok(JSON.parse(readFileSync(join(root, file), 'utf8'))[setting.description.slice(1, -1)]);
	}
	assert.strictEqual(JSON.parse(readFileSync(join(root, 'package.nls.json'), 'utf8'))['becoder.ojConnect.groupByContest.title'], 'Create Subfolders for Contests');
	assert.strictEqual(JSON.parse(readFileSync(join(root, 'package.nls.zh-cn.json'), 'utf8'))['becoder.ojConnect.groupByContest.title'], '按比赛创建子文件夹');
});

test('ACM mode is a default-off application setting with translated personal-preference wording', () => {
	const root = join(__dirname, '..', '..');
	const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
	const setting = manifest.contributes.configuration.properties['becoder.ojConnect.acmMode'];
	assert.ok(setting, 'the setting must survive extension restarts in the native configuration service');
	assert.strictEqual(setting.type, 'boolean');
	assert.strictEqual(setting.default, false);
	assert.strictEqual(setting.scope, 'application', 'workspace settings cannot silently enable the personal mode');
	for (const file of ['package.nls.json', 'package.nls.zh-cn.json']) {
		const strings = JSON.parse(readFileSync(join(root, file), 'utf8'));
		assert.ok(strings[setting.description.slice(1, -1)], 'each manifest locale describes the setting');
	}
	const strings = JSON.parse(readFileSync(join(root, 'l10n', 'bundle.l10n.zh-cn.json'), 'utf8'));
	assert.strictEqual(strings['ACM Mode'], 'ACM 模式');
});

test('statement side is a default-off personal boolean with localized labels and replaces panel location choices', () => {
	const root = join(__dirname, '..', '..');
	const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
	const properties = manifest.contributes.configuration.properties;
	const setting = properties['becoder.ojConnect.statementOnLeft'];
	assert.ok(setting, 'the native configuration service owns persistence for the statement-side checkbox');
	assert.strictEqual(setting.type, 'boolean');
	assert.strictEqual(setting.default, false);
	assert.strictEqual(setting.scope, 'application');
	assert.strictEqual(properties['becoder.ojConnect.panelLocation'], undefined, 'a competing layout preference is no longer contributed');
	for (const [file, title] of [['package.nls.json', 'Show Statement on the Left'], ['package.nls.zh-cn.json', '题面显示在左侧']]) {
		const strings = JSON.parse(readFileSync(join(root, file), 'utf8'));
		assert.strictEqual(strings[setting.title.slice(1, -1)], title);
		assert.ok(strings[setting.description.slice(1, -1)]);
	}
	const strings = JSON.parse(readFileSync(join(root, 'l10n', 'bundle.l10n.zh-cn.json'), 'utf8'));
	assert.strictEqual(strings['Show Statement on the Left'], '题面显示在左侧');
});

test('defaults are the five confirmed site directory names', () => {
	assert.deepStrictEqual(readDirectories(undefined), { luogu: 'luogu', codeforces: 'codeforces', atcoder: 'atcoder', lanqiao: 'lanqiao', nowcoder: 'nowcoder' });
});
test('rejects escapes, reserved names and ambiguous Windows directories', () => {
	for (const value of ['../ac', 'D:\\ac', 'CON', '..', 'ac.', ' ac', '']) {
		assert.throws(() => readDirectories({ atcoder: value }), /directories/);
	}
	assert.throws(() => readDirectories({ atcoder: 'LUOGU' }), /directories/);
	assert.throws(() => readDirectories({ typo: 'ac' }), /directories/);
	assert.throws(() => readDirectories({ constructor: 'ac' }), /directories/);
});
