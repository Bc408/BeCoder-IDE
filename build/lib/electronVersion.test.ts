/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createHash } from 'crypto';
import fs from 'fs';
import { suite, test, type TestContext } from 'node:test';
import os from 'os';
import path from 'path';
import { readLocalElectronArchive } from './electron.ts';
import { getElectronVersion, shouldDownloadElectron } from './electronVersion.ts';

const root = path.resolve(import.meta.dirname, '../..');

function fixture(t: TestContext): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-electron-'));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return dir;
}

suite('Electron runtime configuration', () => {
	test('keeps pnpm, the public Electron distribution and the Windows archive in sync', () => {
		const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
		const product = JSON.parse(fs.readFileSync(path.join(root, 'product.json'), 'utf8'));
		assert.strictEqual(getElectronVersion().electronVersion, packageJson.devDependencies.electron);
		assert.strictEqual(product.electronArtifactFeed, '');
		const fileName = `electron-v${getElectronVersion().electronVersion}-win32-x64.zip`;
		const checksums = fs.readFileSync(path.join(root, 'build/checksums/electron.txt'), 'utf8');
		const entries = checksums.split(/\r?\n/).filter(line => line.endsWith(` *${fileName}`));
		assert.strictEqual(entries.length, 1);
		assert.match(entries[0], /^[0-9a-f]{64} \*/);
	});

	test('pins the public Windows runtime without a Microsoft feed build ID', () => {
		const { electronVersion, msBuildId } = getElectronVersion();
		assert.strictEqual(electronVersion, '43.10.1');
		assert.strictEqual(msBuildId, undefined);
		// The public GitHub release is distinct from the Microsoft artifact feed.
		const checksums = fs.readFileSync(path.join(root, 'build/checksums/electron.txt'), 'utf8');
		assert.ok(checksums.split(/\r?\n/).includes(`ff9986831bf094c492caa2cfc34c0a8a769841f0973866f23f24388b8041c15a *electron-v${electronVersion}-win32-x64.zip`));
	});

	test('reads nativeBuild and rejects incomplete or non-Electron settings', t => {
		const dir = fixture(t);
		const file = path.join(dir, 'package.json');
		const valid = { runtime: 'electron', disturl: 'https://electronjs.org/headers', target: '43.7.3', msBuildId: '15386805' };
		fs.writeFileSync(file, JSON.stringify({ nativeBuild: valid }));
		assert.deepStrictEqual(getElectronVersion(dir), { electronVersion: '43.7.3', msBuildId: '15386805' });
		for (const invalid of [undefined, { ...valid, runtime: 'node' }, { ...valid, target: '' }, { ...valid, target: '43x7x3' }, { ...valid, msBuildId: 'not-a-build' }, { ...valid, disturl: undefined }, { ...valid, disturl: ' ' }]) {
			fs.writeFileSync(file, JSON.stringify({ nativeBuild: invalid }));
			assert.throws(() => getElectronVersion(dir), /nativeBuild/);
		}
	});

	test('reuses a matching development runtime only when its executable is present', t => {
		const dir = fixture(t);
		fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ nativeBuild: { runtime: 'electron', target: '43.7.3', disturl: 'https://electronjs.org/headers' } }));
		fs.writeFileSync(path.join(dir, 'product.json'), JSON.stringify({ nameShort: 'BeCoder' }));
		const electronDir = path.join(dir, '.build', 'electron');
		fs.mkdirSync(electronDir, { recursive: true });
		const version = path.join(electronDir, 'version');
		const executable = path.join(electronDir, 'BeCoder.exe');
		fs.writeFileSync(version, 'v43.7.3\n');
		assert.strictEqual(shouldDownloadElectron(dir, {}, 'win32'), true);
		fs.writeFileSync(executable, 'runtime');
		assert.strictEqual(shouldDownloadElectron(dir, {}, 'win32'), false);
		assert.strictEqual(shouldDownloadElectron(dir, { VSCODE_FORCE_PRELAUNCH: '1' }, 'win32'), true);
		assert.strictEqual(shouldDownloadElectron(dir, { VSCODE_SKIP_PRELAUNCH: '1', VSCODE_FORCE_PRELAUNCH: '1' }, 'win32'), false);
		fs.writeFileSync(version, '43.7.2');
		assert.strictEqual(shouldDownloadElectron(dir, {}, 'win32'), true);
	});
});

suite('Local Windows Electron archive', () => {
	const fileName = `electron-v${getElectronVersion().electronVersion}-win32-x64.zip`;
	const bytes = Buffer.from('PK\x03\x04\x00\x01\xff', 'latin1');
	const digest = createHash('sha256').update(bytes).digest('hex');

	function archiveFixture(t: TestContext) {
		const dir = fixture(t);
		const archive = path.join(dir, fileName);
		const checksums = path.join(dir, 'SHASUMS256.txt');
		fs.writeFileSync(checksums, `${digest} *${fileName}\r\n`);
		return { dir, archive, checksums };
	}

	test('rejects an archive named for a different version even with matching bytes', async t => {
		const { dir, checksums } = archiveFixture(t);
		const archive = path.join(dir, 'electron-v0.0.1-win32-x64.zip');
		fs.writeFileSync(archive, bytes);
		await assert.rejects(readLocalElectronArchive(archive, checksums), /must name/);
	});

	test('rejects different bytes under the expected file name', async t => {
		const { archive, checksums } = archiveFixture(t);
		fs.writeFileSync(archive, 'different version');
		await assert.rejects(readLocalElectronArchive(archive, checksums), /SHA-256 mismatch/);
	});

	test('requires the checksum for the exact Windows archive', async t => {
		const { archive, checksums } = archiveFixture(t);
		fs.writeFileSync(archive, bytes);
		fs.writeFileSync(checksums, `${digest} *${fileName.replace('x64', 'arm64')}\n`);
		await assert.rejects(readLocalElectronArchive(archive, checksums), /Missing SHA-256/);
	});

	test('rejects a directory', async t => {
		const { archive, checksums } = archiveFixture(t);
		fs.mkdirSync(archive);
		await assert.rejects(readLocalElectronArchive(archive, checksums), /ordinary file/);
	});

	test('rejects a link without following it', async t => {
		const { dir, archive, checksums } = archiveFixture(t);
		const target = path.join(dir, 'target');
		if (process.platform === 'win32') {
			fs.mkdirSync(target);
			fs.symlinkSync(target, archive, 'junction');
		} else {
			fs.writeFileSync(target, bytes);
			fs.symlinkSync(target, archive, 'file');
		}
		await assert.rejects(readLocalElectronArchive(archive, checksums), /ordinary file/);
	});

	test('rejects a hard link even when the target has the expected bytes', async t => {
		const { dir, archive, checksums } = archiveFixture(t);
		const target = path.join(dir, 'target');
		fs.writeFileSync(target, bytes);
		fs.linkSync(target, archive);
		await assert.rejects(readLocalElectronArchive(archive, checksums), /ordinary file/);
	});

	test('returns the exact checked bytes of an ordinary file', async t => {
		const { archive, checksums } = archiveFixture(t);
		fs.writeFileSync(archive, bytes);
		assert.deepStrictEqual(await readLocalElectronArchive(archive, checksums), bytes);
	});
});
