/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import fs from 'fs';
import path from 'path';
import { readNativeBuildConfig } from '../npm/pnpm/nativeBuildEnv.ts';

const root = path.dirname(path.dirname(import.meta.dirname));

export function getElectronVersion(rootDir: string = root): { electronVersion: string; msBuildId?: string } {
	const config = readNativeBuildConfig(rootDir);
	if (config?.runtime !== 'electron' || !config.target) {
		throw new Error(`Expected an Electron nativeBuild target in ${path.join(rootDir, 'package.json')}`);
	}
	return config.msBuildId ? { electronVersion: config.target, msBuildId: config.msBuildId } : { electronVersion: config.target };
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
