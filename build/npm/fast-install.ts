/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as child_process from 'child_process';
import { getPnpmCommand } from '../lib/pnpm.ts';
import { root, isUpToDate, forceInstallMessage } from './installStateHash.ts';

if (!process.argv.includes('--force') && isUpToDate()) {
	console.log(`\x1b[32mAll dependencies up to date.\x1b[0m ${forceInstallMessage}`);
	process.exit(0);
}

const pnpm = getPnpmCommand();
// Dependency scripts run before the root lifecycle. Prepare Electron headers first.
for (const args of [['run', 'preinstall'], ['ci']]) {
	const result = child_process.spawnSync(pnpm.command, [...pnpm.args, ...args], {
		cwd: root,
		stdio: 'inherit',
		shell: pnpm.shell,
	});
	if (result.error) {
		throw result.error;
	}
	if (result.status !== 0) {
		process.exit(result.status ?? 1);
	}
}
