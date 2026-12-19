/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { test } from 'node:test';
import { getVersion as getBuildVersion } from '../getVersion.ts';
import { getVersion } from '../git.ts';

test('desktop builds use the linked worktree HEAD, including shared packed refs and detached checkouts', t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-version-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const main = path.join(root, 'main');
	const linked = path.join(root, 'linked checkout');
	const git = (cwd: string, ...args: string[]) => execFileSync('git', [
		'-c', 'core.hooksPath=nonexistent', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
		'-c', 'commit.gpgSign=false', ...args
	], { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
	git(root, 'init', '--object-format=sha1', main);
	git(main, 'commit', '--allow-empty', '-m', 'main');
	const base = git(main, 'rev-parse', 'HEAD');
	git(main, 'worktree', 'add', '-b', 'kernel/stage', linked);
	git(linked, 'commit', '--allow-empty', '-m', 'stage');
	const stage = git(linked, 'rev-parse', 'HEAD');
	assert.notStrictEqual(base, stage);
	assert.strictEqual(getVersion(main), base);
	assert.strictEqual(getVersion(linked), stage);
	git(main, 'pack-refs', '--all');
	assert.strictEqual(getVersion(linked), stage);
	git(linked, 'checkout', '--detach', base);
	assert.strictEqual(getVersion(linked), base);
	assert.strictEqual(getVersion(root), undefined);
});

test('desktop build metadata accepts only a complete source revision from CI', t => {
	const original = process.env['BUILD_SOURCEVERSION'];
	t.after(() => {
		if (original === undefined) {
			delete process.env['BUILD_SOURCEVERSION'];
		} else {
			process.env['BUILD_SOURCEVERSION'] = original;
		}
	});
	const revision = '0123456789abcdef0123456789abcdef01234567';
	process.env['BUILD_SOURCEVERSION'] = ` ${revision}\n`;
	assert.strictEqual(getBuildVersion(import.meta.dirname), revision);
	process.env['BUILD_SOURCEVERSION'] = 'invalid';
	assert.strictEqual(getBuildVersion(import.meta.dirname), undefined);
});
