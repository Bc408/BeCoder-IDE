/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { getPinnedPnpmVersion, getPnpmCommand } from '../lib/pnpm.ts';
import { separateRoots } from './dirs.ts';
import { ensureElectronTypes } from './electronTypes.ts';
import { computeContents, computeState, root, stateContentsFile, stateFile } from './installStateHash.ts';
import { nativeBuildKeys } from './pnpm/nativeBuildEnv.ts';

const pnpm = getPnpmCommand();
const pinnedVersion = getPinnedPnpmVersion(root);

// Invalidate the previous successful installation before any step can fail.
fs.rmSync(stateFile, { force: true });
await ensureElectronTypes();

// pnpm installs all workspace members itself. The independent build workspace
// targets host Node.js, not Electron. Always freeze its lock: pnpm doesn't pass
// a local --frozen-lockfile flag to lifecycle scripts. Refresh the build lock
// explicitly with `pnpm -C build install --no-frozen-lockfile` when needed.
for (const dir of separateRoots) {
	const cwd = path.join(root, dir);
	if (!pinnedVersion || getPinnedPnpmVersion(cwd) !== pinnedVersion) {
		throw new Error(`${dir}/package.json must pin the same pnpm version as the repository root.`);
	}
	const env = { ...process.env };
	for (const key of nativeBuildKeys) {
		delete env[`npm_config_${key}`];
	}
	if (env.npm_config_devdir === path.join(root, '.build', 'node-gyp')) {
		delete env.npm_config_devdir;
	}
	console.log(`[${dir}] Installing build dependencies for Node.js ${process.versions.node}`);
	const result = spawnSync(pnpm.command, [...pnpm.args, 'install', '--frozen-lockfile'], { cwd, env, stdio: 'inherit', shell: pnpm.shell });
	if (result.error) {
		throw result.error;
	}
	if (result.status !== 0) {
		throw new Error(`pnpm install in ${dir} failed (${result.signal ?? result.status}).`);
	}
}

// vscode-extras reads this snapshot. It must never skip the install of a
// separate root when a different branch left stale dependencies on disk.
fs.writeFileSync(stateContentsFile, JSON.stringify(computeContents()));
fs.writeFileSync(stateFile, JSON.stringify(computeState()));
