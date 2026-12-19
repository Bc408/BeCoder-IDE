/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Run with node scripts/test-becoder-native.cts. Only Electron loads the native modules.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');

const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const modules = path.join(root, 'node_modules');
const nativePackages = ['@vscode/sqlite3', '@vscode/spdlog', '@parcel/watcher', 'native-keymap', '@vscode/policy-watcher', '@vscode/windows-registry', 'node-pty'];

// Read the lock once in Node, before launching the Electron main process. The
// latter only needs to load native bindings and check its actual runtime ABI.
function checkPackages() {
	const { readLockfileImporter, resolveDependencyVersion } = require('../build/lib/pnpmLock.ts');
	const importer = readLockfileImporter(fs.readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8'), '.');
	assert.ok(importer, 'Missing root lockfile importer');
	const manifest = require('../package.json');
	const { runtime, target } = manifest.nativeBuild;
	assert.strictEqual(runtime, 'electron');
	assert.strictEqual(manifest.devDependencies.electron, target, 'Electron manifest / nativeBuild mismatch');
	const xterm = Object.keys(manifest.dependencies).filter(name => name.startsWith('@xterm/'));
	assert.ok(xterm.includes('@xterm/xterm') && xterm.includes('@xterm/headless'));
	for (const name of ['electron', ...nativePackages, ...xterm]) {
		const dependency = importer.dependencies?.[name] ?? importer.optionalDependencies?.[name] ?? importer.devDependencies?.[name];
		assert.ok(dependency, `Missing lock entry for ${name}`);
		const locked = resolveDependencyVersion(name, dependency.version);
		const installed = require(path.join(modules, name, 'package.json'));
		assert.strictEqual(installed.name, name);
		assert.strictEqual(installed.version, locked.version, `${name} / lock mismatch`);
		if (name === 'electron') {
			assert.strictEqual(installed.version, target, 'Electron lock / nativeBuild mismatch');
		}
		console.log(`${name}@${installed.version}`);
	}
}

function checkBindings() {
	// The isolated linker exposes packages via junctions, while require.cache
	// records the resolved files. Only the workspace's native builds count.
	const bindings = Object.keys(require.cache).filter(file => file.endsWith('.node')).map(file => fs.realpathSync(file));
	for (const name of nativePackages) {
		const owner = fs.realpathSync(path.join(modules, name));
		const binding = bindings.find(file => file.startsWith(owner + path.sep));
		assert.ok(binding, `No native binding loaded for ${name}`);
		console.log(`${name}: ${path.relative(modules, binding)}`);
	}
}

async function checkPty(profile) {
	// Use the console Node executable for the echo process. The Electron GUI executable has no console on Windows.
	// The child's reply must contain a prefix that local console echo cannot produce.
	const child = `
		const lines = require('node:readline').createInterface({ input: process.stdin, terminal: false });
		lines.on('line', line => {
			if (line === 'BC_DONE') { process.exit(0); }
			console.log('BC_REPLY:' + line);
		});
		setTimeout(() => process.exit(11), 12000);
		console.log('BC_READY');
	`;
	const terminal = require('node-pty').spawn(process.env.BECODER_PROBE_NODE, ['-e', child], {
		cwd: profile, cols: 100, rows: 24, useConpty: true, useConptyDll: true,
		env: { SystemRoot: process.env.SystemRoot, TMP: profile, TEMP: profile }
	});
	// allow-any-unicode-next-line
	const message = '中文输入与回显';
	let sent = false;
	let replied = false;
	let output = '';
	const result = Promise.withResolvers();
	const exit = Promise.withResolvers();
	let exited = false;
	const exitListener = terminal.onExit(event => {
		exited = true;
		exit.resolve();
		result.resolve(event);
	});
	const dataListener = terminal.onData(data => {
		try {
			output = (output + data).slice(-8192);
			const text = stripVTControlCharacters(output);
			if (!sent && text.includes('BC_READY')) {
				sent = true;
				terminal.write(message + '\r');
			} else if (sent && !replied && text.includes('BC_REPLY:' + message)) {
				replied = true;
				terminal.write('BC_DONE\r');
			}
		} catch (error) {
			result.reject(error);
		}
	});
	const deadline = setTimeout(() => result.reject(new Error(`PTY timed out: sent=${sent}, replied=${replied}`)), 15000);
	try {
		const event = await result.promise;
		assert.strictEqual(event.exitCode, 0, `PTY failed: sent=${sent}, replied=${replied}`);
		assert.ok(replied, 'PTY child exited before returning the Chinese input');
		console.log(`PTY: BC_REPLY:${message}, exit=${event.exitCode}`);
	} finally {
		clearTimeout(deadline);
		dataListener.dispose();
		try {
			if (!exited) {
				terminal.kill();
				const timeout = setTimeout(() => exit.reject(new Error('PTY did not exit after kill')), 3000);
				try { await exit.promise; } finally { clearTimeout(timeout); }
			}
		} finally {
			exitListener.dispose();
		}
	}
}

// Chromium can keep Local State open until process exit. The launcher owns the
// temporary directory; the child never deletes a path supplied in its arguments.
function launch() {
	const profile = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'becoder-native-'));
	const identity = fs.lstatSync(profile, { bigint: true });
	const env = { ...process.env, BECODER_PROBE_NODE: process.execPath };
	delete env.ELECTRON_RUN_AS_NODE;
	try {
		const electron = path.join(root, '.build', 'electron', `${require('../product.json').nameShort}.exe`);
		const result = spawnSync(electron, [__filename, `--user-data-dir=${profile}`], { cwd: root, env, stdio: 'inherit', windowsHide: true, timeout: 45000 });
		if (result.error) {
			throw result.error;
		}
		if (result.status === 0) {
			assert.strictEqual(fs.readFileSync(path.join(profile, 'probe-complete'), 'utf8'), 'ok', 'Electron exited without completing the native checks');
		}
		process.exitCode = result.status ?? 1;
	} finally {
		const current = fs.lstatSync(profile, { bigint: true });
		assert.ok(current.isDirectory() && identity.dev === current.dev && identity.ino === current.ino, 'Temporary profile was replaced');
		fs.rmSync(profile, { recursive: true, maxRetries: 4, retryDelay: 100 });
	}
}

async function run(app) {
	assert.strictEqual(process.type, 'browser', 'Run this probe in the Electron main process');
	const profile = app.commandLine.getSwitchValue('user-data-dir');
	assert.ok(profile && process.env.BECODER_PROBE_NODE, 'Use node scripts/test-becoder-native.cts to start the isolated probe');
	app.disableHardwareAcceleration();
	await app.whenReady();
	assert.strictEqual(app.getPath('userData'), profile);
	const { target } = require('../package.json').nativeBuild;
	assert.strictEqual(process.versions.electron, target, 'Electron runtime / nativeBuild mismatch');
	assert.match(process.versions.modules, /^\d+$/);
	console.log(`Electron ${target}, ABI ${process.versions.modules}, Node ${process.versions.node}`);
	assert.strictEqual(typeof require('@vscode/sqlite3').Database, 'function');
	assert.strictEqual(typeof require('@vscode/spdlog').createRotatingLogger, 'function');
	assert.strictEqual(typeof require('@parcel/watcher').subscribe, 'function');
	assert.ok(require('native-keymap').getCurrentKeyboardLayout());
	assert.strictEqual(typeof require('@vscode/policy-watcher').createWatcher, 'function');
	assert.match(require('@vscode/windows-registry').GetStringRegKey('HKEY_LOCAL_MACHINE', 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', 'CurrentBuild'), /^\d+$/);
	await checkPty(profile);
	checkBindings();
	fs.writeFileSync(path.join(profile, 'probe-complete'), 'ok', { flag: 'wx' });
}

assert.strictEqual(process.platform, 'win32');
assert.strictEqual(process.arch, 'x64');
if (!process.versions.electron) {
	checkPackages();
	launch();
} else {
	const { app } = require('electron');
	const watchdog = setTimeout(() => {
		console.error('Native probe timed out');
		app.exit(1);
	}, 30000);
	run(app).then(() => {
		clearTimeout(watchdog);
		console.log('BeCoder native probe passed');
		app.exit(0);
	}, error => {
		clearTimeout(watchdog);
		console.error(error);
		app.exit(1);
	});
}
