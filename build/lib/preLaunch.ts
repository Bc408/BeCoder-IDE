/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import path from 'path';
import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import { shouldDownloadElectron } from './electronVersion.ts';
import { isUpToDate } from '../npm/installStateHash.ts';
import { getPnpmCommand } from './pnpm.ts';

const rootDir = path.resolve(import.meta.dirname, '..', '..');

function runPnpm(args: ReadonlyArray<string>) {
	const pnpm = getPnpmCommand();
	return new Promise<void>((resolve, reject) => {
		const child = spawn(pnpm.command, [...pnpm.args, ...args], { cwd: rootDir, stdio: 'inherit', shell: pnpm.shell });
		child.on('exit', code => code === 0 ? resolve() : process.exit(code ?? 1));
		child.on('error', reject);
	});
}

async function exists(subdir: string) {
	try {
		await fs.stat(path.join(rootDir, subdir));
		return true;
	} catch {
		return false;
	}
}

async function ensureNodeModules() {
	if (isUpToDate()) {
		return;
	}
	// pnpm ci cleans the workspace. Never do that implicitly on a developer's checkout.
	if (await exists('node_modules') || await exists('build/node_modules')) {
		throw new Error('Dependencies are stale or incomplete. Run `node build/npm/fast-install.ts` to reinstall the locked workspaces before launching.');
	}
	await runPnpm(['run', 'preinstall']);
	await runPnpm(['install', '--frozen-lockfile']);
}

async function getElectron() {
	// Avoid replacing a working runtime while Windows may still have its files open.
	if (shouldDownloadElectron(rootDir)) {
		await runPnpm(['run', 'electron']);
	}
}

async function ensureCompiled() {
	if (!(await exists('out'))) {
		await runPnpm(['run', 'compile']);
	}
}

async function main() {
	await ensureNodeModules();
	await getElectron();
	await ensureCompiled();

	// Can't require this until after dependencies are installed
	const { getBuiltInExtensions } = await import('./builtInExtensions.ts');
	await getBuiltInExtensions();
}

if (import.meta.main) {
	main().catch(err => {
		console.error(err);
		process.exit(1);
	});
}
