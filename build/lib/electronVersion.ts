/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import fs from 'fs';
import path from 'path';

const root = path.dirname(path.dirname(import.meta.dirname));

export function getElectronVersion(rootDir: string = root): { electronVersion: string; msBuildId?: string } {
	const file = path.join(rootDir, '.npmrc');
	const npmrc = fs.readFileSync(file, 'utf8');
	const electronVersion = /^target="(\d+\.\d+\.\d+)"$/m.exec(npmrc)?.[1];
	const msBuildId = /^ms_build_id="(\d+)"$/m.exec(npmrc)?.[1];
	if (!/^runtime="electron"$/m.test(npmrc) || !electronVersion || (/^ms_build_id=/m.test(npmrc) && !msBuildId)) {
		throw new Error(`Expected runtime="electron", target and a valid optional ms_build_id in ${file}`);
	}
	return msBuildId ? { electronVersion, msBuildId } : { electronVersion };
}

export function shouldDownloadElectron(repoRoot = root, environment: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
	if (environment.VSCODE_SKIP_PRELAUNCH === '1') {
		return false;
	}
	if (environment.VSCODE_FORCE_PRELAUNCH) {
		return true;
	}

	const { electronVersion } = getElectronVersion(repoRoot);
	const product: { nameLong: string; nameShort: string; applicationName: string } = JSON.parse(fs.readFileSync(path.join(repoRoot, 'product.json'), 'utf8'));
	const electronDir = path.join(repoRoot, '.build', 'electron');
	const executable = platform === 'darwin'
		? path.join(electronDir, `${product.nameLong}.app`, 'Contents', 'MacOS', product.nameShort)
		: path.join(electronDir, platform === 'win32' ? `${product.nameShort}.exe` : product.applicationName);

	try {
		const installedVersion = fs.readFileSync(path.join(electronDir, 'version'), 'utf8').trim().replace(/^v/, '');
		if (installedVersion !== electronVersion || !fs.statSync(executable).isFile()) {
			return true;
		}
		fs.accessSync(executable, platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
		return false;
	} catch {
		return true;
	}
}
