/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const cp = require('child_process');
const path = require('path');

const moduleNames = [
	'@xterm/xterm',
	'@xterm/addon-clipboard',
	'@xterm/addon-image',
	'@xterm/addon-ligatures',
	'@xterm/addon-progress',
	'@xterm/addon-search',
	'@xterm/addon-serialize',
	'@xterm/addon-unicode11',
	'@xterm/addon-webgl',
	'@xterm/headless',
];

const vscodeDir = path.resolve(process.argv[2] ?? process.cwd());
const pkg = require(path.join(vscodeDir, 'package.json'));
if (pkg.name !== 'becoder-ide-dev' || !pkg.packageManager?.startsWith('pnpm@')) {
	throw new Error('Expected the BeCoder workspace root');
}

function getLatestModuleVersion(moduleName) {
	return new Promise((resolve, reject) => {
		cp.exec(`pnpm view ${moduleName} versions --json`, { cwd: vscodeDir }, (err, stdout, stderr) => {
			if (err) {
				return reject(err);
			}
			let versions = JSON.parse(stdout);
			// Fix format if there is only a single version published
			if (typeof versions === 'string') {
				versions = [versions];
			}
			// Unlike npm, pnpm lists the versions in string order (`6.1.0-beta.99` after `6.1.0-beta.327`)
			resolve([...versions].sort(compareVersions)[versions.length - 1]);
		});
	});
}

/**
 * Compares two versions by semver precedence (build metadata is ignored).
 */
function compareVersions(a, b) {
	const parse = version => {
		const { major, minor, patch, prerelease } = /^(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)(?:-(?<prerelease>[^+]+))?/.exec(version).groups;
		return { release: [major, minor, patch].map(Number), prerelease: prerelease ? prerelease.split('.') : [] };
	};
	const x = parse(a);
	const y = parse(b);
	for (let i = 0; i < 3; i++) {
		if (x.release[i] !== y.release[i]) {
			return x.release[i] - y.release[i];
		}
	}
	// A release has a higher precedence than its prereleases
	if (x.prerelease.length === 0 || y.prerelease.length === 0) {
		return y.prerelease.length - x.prerelease.length;
	}
	for (let i = 0; i < Math.max(x.prerelease.length, y.prerelease.length); i++) {
		const p = x.prerelease[i];
		const q = y.prerelease[i];
		if (p === q) {
			continue;
		}
		if (p === undefined || q === undefined) {
			return p === undefined ? -1 : 1;
		}
		const pNumeric = /^\d+$/.test(p);
		const qNumeric = /^\d+$/.test(q);
		if (pNumeric && qNumeric) {
			return Number(p) - Number(q);
		}
		if (pNumeric !== qNumeric) {
			return pNumeric ? -1 : 1;
		}
		return p < q ? -1 : 1;
	}
	return 0;
}

async function update() {
	const versions = await Promise.all(moduleNames.map(getLatestModuleVersion));
	const updates = [];
	for (const [index, moduleName] of moduleNames.entries()) {
		const version = versions[index];
		if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version)) {
			throw new Error('Unexpected version for ' + moduleName);
		}
		if (pkg.dependencies[moduleName] !== '^' + version) {
			updates.push(moduleName + '@^' + version);
		}
	}
	if (updates.length > 0) {
		const { getPnpmCommand } = require('../build/lib/pnpm.ts');
		const pnpm = getPnpmCommand();
		cp.execFileSync(pnpm.command, [...pnpm.args, 'add', '--workspace-root', ...updates], { cwd: vscodeDir, shell: pnpm.shell, stdio: 'inherit' });
	}
}

update();
