/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { suite, test } from 'node:test';
import path from 'path';
import { getNativeBuildExtraEnv, parseNativeBuildConfig } from '../../npm/pnpm/nativeBuildEnv.ts';

const root = path.resolve(import.meta.dirname, '../../..');

suite('pnpm native builds', () => {
	test('keeps the Windows desktop on Electron and builds the tools for the host Node.js', () => {
		const desktop = getNativeBuildExtraEnv(root, { exportFrozenLockfileOfCi: true }, { npm_command: 'ci', npm_config_arch: 'arm64' }, 'win32');
		assert.strictEqual(desktop.npm_config_runtime, 'electron');
		assert.strictEqual(desktop.npm_config_disturl, 'https://electronjs.org/headers');
		assert.strictEqual(desktop.npm_config_ms_build_id, '');
		assert.strictEqual(desktop.npm_config_arch, 'arm64');
		assert.strictEqual(desktop.npm_config_build_from_source, 'true');
		assert.strictEqual(desktop.npm_config_devdir, undefined);
		assert.strictEqual(desktop.pnpm_config_frozen_lockfile, 'true');
		const tools = getNativeBuildExtraEnv(path.join(root, 'build'), { hostArch: true, runningNodeTarget: true }, desktop, 'win32', 'x64', '24.22.3');
		assert.strictEqual(tools.npm_config_runtime, 'node');
		assert.strictEqual(tools.npm_config_disturl, 'https://nodejs.org/dist');
		assert.strictEqual(tools.npm_config_target, '24.22.3');
		assert.strictEqual(tools.npm_config_arch, 'x64');
		assert.strictEqual(tools.npm_config_force_process_config, '');
		assert.strictEqual(tools.pnpm_config_frozen_lockfile, 'true');
	});

	test('keeps the Linux compatibility overlay out of the shared Electron header cache', () => {
		const desktop = getNativeBuildExtraEnv(root, {}, {}, 'linux');
		assert.strictEqual(desktop.npm_config_devdir, path.join(root, '.build', 'node-gyp'));
		assert.strictEqual(desktop.pnpm_config_frozen_lockfile, undefined);
	});

	test('refuses misspelled settings and incorrectly typed native build switches', () => {
		const valid = { runtime: 'node', disturl: 'https://nodejs.org/dist' };
		for (const invalid of [null, [], { ...valid, build_from_source: true }, { ...valid, buildFromSource: 'true' }, { ...valid, runtime: 'other' }]) {
			assert.throws(() => parseNativeBuildConfig(invalid, 'package.json'), /Invalid nativeBuild field in package.json/);
		}
	});
});
