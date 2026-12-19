/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { extract } from 'tar';
import { collectImporterPackages, parsePackageKey, readPnpmLockfile } from './pnpmLock.ts';

export interface EnsureNpmPackageOptions {
	packPackage?: (packageName: string, version: string, tempDir: string) => string;
}

/**
 * Materializes an npm package from the version recorded in the adjacent
 * pnpm-lock.yaml when it is missing from node_modules. Prefer the version that pnpm
 * already installed in its isolated virtual store to downloading a second copy.
 */
export function ensureNpmPackage(packageName: string, nodeModulesRoot = 'node_modules', options: EnsureNpmPackageOptions = {}): void {
	const packageDir = path.join(nodeModulesRoot, ...packageName.split('/'));
	if (fs.existsSync(packageDir)) {
		return;
	}

	const lockFilePath = path.join(path.dirname(nodeModulesRoot), 'pnpm-lock.yaml');
	const lockPackage = readLockedPackage(lockFilePath, packageName);

	// With pnpm's isolated linker, a package that isn't a direct dependency of the install root is
	// only in the virtual store, which links one version of each package in `.pnpm/node_modules`.
	const storeDir = path.join(nodeModulesRoot, '.pnpm', 'node_modules', ...packageName.split('/'));
	if (fs.existsSync(path.join(storeDir, 'package.json')) && JSON.parse(fs.readFileSync(path.join(storeDir, 'package.json'), 'utf8')).version === lockPackage.version) {
		fs.mkdirSync(path.dirname(packageDir), { recursive: true });
		fs.symlinkSync(fs.realpathSync(storeDir), packageDir, 'junction');
		console.log(`[ensureNpmPackage] Linked ${packageName}@${lockPackage.version} from pnpm's virtual store in ${packageDir}`);
		return;
	}

	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-npm-package-'));
	try {
		const tarballPath = (options.packPackage ?? packNpmPackage)(packageName, lockPackage.version, tempDir);
		verifyNpmIntegrity(tarballPath, lockPackage.integrity);

		fs.mkdirSync(path.dirname(packageDir), { recursive: true });
		const stagingDir = fs.mkdtempSync(path.join(path.dirname(packageDir), '.package-'));
		try {
			extract({ file: tarballPath, cwd: stagingDir, strip: 1, sync: true });
			fs.renameSync(stagingDir, packageDir);
		} catch (err) {
			fs.rmSync(stagingDir, { recursive: true, force: true });
			throw err;
		}
		console.log(`[ensureNpmPackage] Materialized ${packageName}@${lockPackage.version} in ${packageDir}`);
	} catch (err) {
		throw new Error(`[ensureNpmPackage] Failed to materialize ${packageName}@${lockPackage.version}: ${err instanceof Error ? err.message : String(err)}`);
	} finally {
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
}

function packNpmPackage(packageName: string, version: string, tempDir: string): string {
	execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['pack', `${packageName}@${version}`, '--pack-destination', tempDir, '--silent'], { stdio: 'pipe', shell: process.platform === 'win32' });

	const tarball = fs.readdirSync(tempDir).find(name => name.endsWith('.tgz'));
	if (!tarball) {
		throw new Error(`npm pack did not produce a tarball in ${tempDir}`);
	}

	return path.join(tempDir, tarball);
}

/**
 * Returns the version and integrity of the one version of `packageName` that the root project of a
 * pnpm lockfile reaches.
 */
function readLockedPackage(lockFilePath: string, packageName: string): { version: string; integrity: string | undefined } {
	let lockfile: ReturnType<typeof readPnpmLockfile>;
	try {
		lockfile = readPnpmLockfile(lockFilePath);
	} catch (err) {
		throw new Error(`[ensureNpmPackage] Failed to read ${lockFilePath}: ${err instanceof Error ? err.message : String(err)}`);
	}
	const versions = new Set<string>();
	for (const key of collectImporterPackages(lockfile, '.')) {
		const parsed = parsePackageKey(key);
		if (parsed.name === packageName) {
			versions.add(parsed.version);
		}
	}
	if (versions.size !== 1) {
		throw new Error(`[ensureNpmPackage] Expected one version of ${packageName} in ${lockFilePath}, found ${versions.size === 0 ? 'none' : [...versions].join(', ')}. Run pnpm install to refresh the lockfile.`);
	}
	const [version] = versions;
	return { version, integrity: lockfile.packages?.[`${packageName}@${version}`]?.resolution.integrity };
}

function verifyNpmIntegrity(tarballPath: string, integrity: string | undefined): void {
	if (!integrity) {
		return;
	}

	const sha512Integrity = integrity.split(/\s+/).find(entry => entry.startsWith('sha512-'));
	if (!sha512Integrity) {
		return;
	}

	const expected = sha512Integrity.slice('sha512-'.length);
	const actual = createHash('sha512').update(fs.readFileSync(tarballPath)).digest('base64');
	if (actual !== expected) {
		throw new Error(`integrity mismatch for ${tarballPath}`);
	}
}
