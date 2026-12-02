/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFileSync, spawnSync } from 'child_process';
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { suite, test } from 'node:test';

test('Setup compilation requires the staged license and third-party notices', { skip: process.platform !== 'win32', timeout: 150_000 }, async t => {
	const repository = path.resolve(import.meta.dirname, '..', '..', '..');
	const require = createRequire(import.meta.url);
	const iscc = path.join(path.dirname(path.dirname(require.resolve('innosetup'))), 'bin', 'ISCC.exe');
	for (const missingInput of ['LICENSE', 'ThirdPartyNotices.txt']) {
		await t.test(`missing ${missingInput}`, () => {
			const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-license-'));
			try {
				const source = path.join(root, 'source');
				const app = path.join(source, 'resources', 'app');
				const output = path.join(root, 'output');
				fs.mkdirSync(app, { recursive: true });
				fs.mkdirSync(output);
				fs.writeFileSync(path.join(source, 'BeCoder.exe'), 'fixture only; never execute');
				for (const input of ['LICENSE', 'ThirdPartyNotices.txt']) {
					if (input !== missingInput) {
						fs.copyFileSync(path.join(repository, input), path.join(app, input));
					}
				}
				const result = spawnSync(iscc, [
					'/Qp', path.join(repository, 'build', 'win32', 'becoder.iss'), '/dNameLong=BeCoder License Test', '/dVersion=0.0.0', '/dExeBasename=BeCoder',
					`/dSourceDir=${source}`, `/dRepoDir=${repository}`, `/dOutputDir=${output}`
				], { encoding: 'utf8', timeout: 60_000, windowsHide: true });
				const setup = path.join(output, 'BeCoderSetup-x64-0.0.0.exe');
				assert.ifError(result.error);
				assert.notStrictEqual(result.status, null);
				assert.notStrictEqual(result.status, 0);
				assert.ok((result.stdout + result.stderr).includes(missingInput));
				assert.ok(!fs.existsSync(setup));
			} finally {
				fs.rmSync(root, { recursive: true, force: true });
			}
		});
	}
});

suite('BeCoder native Setup', { skip: process.platform !== 'win32' || process.env['BECODER_SETUP_INTEGRATION'] !== '1' }, () => {
	test('owns one machine installation and leaves independent Portable copies outside its integration', { timeout: 180_000 }, () => {
		const repository = path.resolve(import.meta.dirname, '..', '..', '..');
		const require = createRequire(import.meta.url);
		const iscc = path.join(path.dirname(path.dirname(require.resolve('innosetup'))), 'bin', 'ISCC.exe');
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-setup-'));
		const name = `BeCoder Setup Test ${path.basename(root)}`;
		const source = path.join(root, 'source');
		const output = path.join(root, 'output');
		const native = path.join(root, 'Native');
		const second = path.join(root, 'Second');
		const portable = path.join(root, 'Portable');
		const portableSecond = path.join(root, 'Portable2');
		fs.mkdirSync(path.join(source, 'data'), { recursive: true });
		fs.mkdirSync(output);
		fs.writeFileSync(path.join(source, 'BeCoder.exe'), 'fixture only; never execute');
		fs.writeFileSync(path.join(source, 'data', 'fixture.txt'), 'private data');
		fs.mkdirSync(path.join(source, 'resources', 'app'), { recursive: true });
		for (const input of ['LICENSE', 'ThirdPartyNotices.txt']) {
			fs.copyFileSync(path.join(repository, input), path.join(source, 'resources', 'app', input));
		}
		execFileSync(iscc, [
			'/Qp', path.join(repository, 'build', 'win32', 'becoder.iss'), `/dNameLong=${name}`, '/dVersion=0.0.0', '/dExeBasename=BeCoder',
			`/dSourceDir=${source}`, `/dRepoDir=${repository}`, `/dOutputDir=${output}`
		], { encoding: 'utf8', timeout: 120_000, windowsHide: true });
		const setup = path.join(output, 'BeCoderSetup-x64-0.0.0.exe');
		const ps = (script: string) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
			env: { ...process.env, BC_TEST_NAME: name }, encoding: 'utf8', timeout: 15_000, windowsHide: true
		}).trim();
		const actualSetupVersionInfo = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$i = (Get-Item -LiteralPath $env:BC_TEST_SETUP).VersionInfo; @{ FileDescription = $i.FileDescription.Trim(); FileVersion = $i.FileVersion.Trim(); ProductName = $i.ProductName.Trim(); ProductVersion = $i.ProductVersion.Trim(); CompanyName = $i.CompanyName.Trim(); LegalCopyright = $i.LegalCopyright.Trim().Replace([string][char]0x00A9, '(C)'); OriginalFilenameBlank = [string]::IsNullOrWhiteSpace($i.OriginalFilename) } | ConvertTo-Json -Compress`], {
			env: { ...process.env, BC_TEST_SETUP: setup }, encoding: 'utf8', timeout: 15_000, windowsHide: true
		}).trim();
		assert.deepStrictEqual(JSON.parse(actualSetupVersionInfo), {
			FileDescription: 'A lightweight C++ competitive programming editor.',
			FileVersion: '0.0.0',
			ProductName: name,
			ProductVersion: '0.0.0',
			CompanyName: 'Bc408',
			LegalCopyright: 'Copyright (C) 2026 Bc408. All rights reserved.',
			OriginalFilenameBlank: true
		});
		const publicLink = path.join(ps('[Environment]::GetFolderPath(\'CommonPrograms\')'), name + '.lnk');
		const desktopLink = path.join(ps('[Environment]::GetFolderPath(\'Desktop\')'), name + '.lnk');
		const registry = () => {
			const value = ps(`$p = Get-ItemProperty -LiteralPath ('HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\' + $env:BC_TEST_NAME + '_is1') -ErrorAction SilentlyContinue; if ($p) { @{ InstallLocation = $p.InstallLocation; DisplayName = $p.DisplayName; DisplayVersion = $p.DisplayVersion } | ConvertTo-Json -Compress }; exit 0`);
			return value ? JSON.parse(value) : undefined;
		};
		assert.strictEqual(registry(), undefined);
		assert.ok(!fs.existsSync(publicLink) && !fs.existsSync(desktopLink));
		const invoke = (file: string, arguments_: string[]) => {
			const result = spawnSync(file, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', ...arguments_], { timeout: 30_000, windowsHide: true });
			assert.ifError(result.error);
			assert.notStrictEqual(result.status, null);
			return result.status;
		};
		const install = (target: string, extra: string[] = []) => invoke(setup, [`/DIR=${target}`, ...extra]);
		const assertLocale = (target: string, expected: string) => {
			const config = JSON.parse(fs.readFileSync(path.join(target, 'data', 'argv.json'), 'utf8'));
			assert.strictEqual(config.locale, expected);
		};
		assert.ok(!fs.existsSync(path.join(source, 'data', 'argv.json')));
		let nativeUninstalled = false;
		try {
			assert.strictEqual(install(native, ['/LANG=english']), 0);
			assertLocale(native, 'en');
			const registration = registry();
			assert.ok(registration);
			assert.strictEqual(registration.DisplayName, name);
			assert.strictEqual(registration.DisplayVersion, '0.0.0');
			assert.strictEqual(registration.InstallLocation.replace(/\\$/, ''), native);
			const link = JSON.parse(ps(`$s = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('CommonPrograms')) ($env:BC_TEST_NAME + '.lnk'))); @{ Target = $s.TargetPath; Working = $s.WorkingDirectory; Arguments = $s.Arguments } | ConvertTo-Json -Compress`));
			assert.deepStrictEqual(link, { Target: path.join(native, 'BeCoder.exe'), Working: native, Arguments: '' });
			assert.ok(fs.existsSync(desktopLink));
			assert.ok(!fs.existsSync(path.join(native, 'tools', 'becoder-shortcuts.exe')));
			const linkBytes = fs.readFileSync(publicLink);
			assert.notStrictEqual(install(second), 0, 'A second native destination must be refused.');
			assert.ok(!fs.existsSync(second));
			assert.notStrictEqual(install(native, ['/BECODERPORTABLE=1', '/BECODERALLOWDATALOSS=1']), 0);
			assert.strictEqual(fs.readFileSync(path.join(native, 'data', 'fixture.txt'), 'utf8'), 'private data');
			for (const [target, language, locale] of [[portable, 'english', 'en'], [portableSecond, 'simplifiedChinese', 'zh-cn']]) {
				assert.strictEqual(install(target, ['/BECODERPORTABLE=1', '/TASKS=', `/LANG=${language}`]), 0);
				assertLocale(target, locale);
				assert.ok(!fs.existsSync(path.join(target, 'unins000.exe')));
			}
			assert.deepStrictEqual(fs.readFileSync(publicLink), linkBytes);
			const registrationAfterReinstall = registry();
			assert.ok(registrationAfterReinstall);
			assert.strictEqual(registrationAfterReinstall.DisplayName, name);
			assert.strictEqual(registrationAfterReinstall.DisplayVersion, '0.0.0');
			assert.strictEqual(registrationAfterReinstall.InstallLocation.replace(/\\$/, ''), native);
			assert.notStrictEqual(install(native), 0, 'Silent replacement still requires consent.');
			assert.strictEqual(install(native, ['/BECODERALLOWDATALOSS=1', '/LANG=simplifiedChinese']), 0);
			assertLocale(native, 'zh-cn');
			assertLocale(portable, 'en');
			assertLocale(portableSecond, 'zh-cn');
			assert.ok(!fs.existsSync(path.join(source, 'data', 'argv.json')));
			assert.strictEqual(invoke(path.join(native, 'unins000.exe'), []), 0);
			nativeUninstalled = true;
			assert.strictEqual(registry(), undefined);
			assert.ok(!fs.existsSync(publicLink) && !fs.existsSync(desktopLink));
			assert.ok(!fs.existsSync(path.join(native, 'data')));
			for (const target of [portable, portableSecond]) {
				assert.strictEqual(fs.readFileSync(path.join(target, 'data', 'fixture.txt'), 'utf8'), 'private data');
			}
		} finally {
			const uninstaller = path.join(native, 'unins000.exe');
			if (!nativeUninstalled && fs.existsSync(uninstaller)) {
				assert.strictEqual(invoke(uninstaller, []), 0, `Fixture uninstall failed; installation preserved at ${native}`);
			}
			// Only this fixture's unique paths are cleaned; no product integration is touched.
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});
