/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *---------------------------------------------------------------------------------------------
 *  Modifications Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import * as os from 'os';
import * as net from 'net';
import { createRequire } from 'module';
import { once } from 'events';
import { test } from 'node:test';
import { buildCompilerArguments } from '../src/compilation';
import type { RunnerSettings } from '../src/compiler';

test('shared compiler preferences use personal values and defaults across platforms', () => {
	const entry = path.resolve(__dirname, '../src/compiler.js');
	const nativeRequire = createRequire(entry), exports: any = {};
	let globalValue: unknown = 'c++23';
	new vm.Script(`(function(require,exports){${fs.readFileSync(entry, 'utf8')}\n})`).runInThisContext()((id: string) => {
		if (id === 'vscode') { return { workspace: { getConfiguration: () => ({ get: () => 'workspace override', inspect: (key: string) => ({ globalValue: key.endsWith('cppStandard') ? globalValue : undefined, defaultValue: key.endsWith('Standard') ? 'c17' : [] as string[], workspaceValue: 'c++11', workspaceFolderValue: 'c++14', globalLanguageValue: 'c++20' }) }) } }; }
		return nativeRequire(id);
	}, exports);
	assert.strictEqual(exports.runnerSettings().cppStandard, 'c++23');
	globalValue = undefined;
	assert.strictEqual(exports.runnerSettings().cppStandard, 'c17');
	assert.deepStrictEqual(exports.runnerSettings().cppFlags, []);
});

test('personal compiler defaults preserve explicit empty arrays', () => {
	const entry = path.resolve(__dirname, '../src/compiler.js');
	const nativeRequire = createRequire(entry), exports: any = {};
	let globalValue: string[] | undefined;
	new vm.Script(`(function(require,exports){${fs.readFileSync(entry, 'utf8')}\n})`).runInThisContext()((id: string) => {
		if (id === 'vscode') {
			return { workspace: { getConfiguration: () => ({ inspect: (key: string) => ({ globalValue: key.endsWith('Flags') ? globalValue : undefined, workspaceValue: ['-O3'], workspaceFolderValue: ['-O0'], globalLanguageValue: ['-UDEBUG'] }) }) } };
		}
		return nativeRequire(id);
	}, exports);
	assert.deepStrictEqual(exports.runnerSettings().cFlags, ['-O2', '-Wall', '-DDEBUG']);
	assert.deepStrictEqual(exports.runnerSettings().cppFlags, ['-O2', '-Wall', '-DDEBUG']);
	globalValue = [];
	assert.deepStrictEqual(exports.runnerSettings().cFlags, []);
	assert.deepStrictEqual(exports.runnerSettings().cppFlags, []);
	globalValue = ['-O0', '-UDEBUG', '-O0'];
	assert.deepStrictEqual(exports.runnerSettings().cppFlags, globalValue);
});

test('Runner input API binds its installed helper and preserves existing capabilities', async () => {
	const entry = path.resolve(__dirname, '../src/extension.js');
	const nativeRequire = createRequire(entry), exports: any = {};
	const disposable = { dispose() { } };
	new vm.Script(`(function(require,exports){${fs.readFileSync(entry, 'utf8')}\n})`).runInThisContext()((id: string) => {
		if (id === 'vscode') { return { window: { registerTerminalProfileProvider: () => disposable }, commands: { registerCommand: () => disposable } }; }
		if (id === './compile-run-manager') { return { CompileRunManager: class { dispose() { } } }; }
		if (id === './compiler') { return { bundledCompiler: () => 'unused', runnerSettings: () => ({}) }; }
		return nativeRequire(id);
	}, exports);
	const extensionPath = path.join(os.tmpdir(), 'Runner installed with spaces');
	const api = exports.activate({ subscriptions: [], extensionPath });
	for (const name of ['runNotebookProgramGroup', 'prepareCapturedCompilation', 'createEvidence', 'createInputSession']) {
		assert.strictEqual(typeof api[name], 'function', name);
	}
	const program = path.join(os.tmpdir(), 'program with spaces.exe'), input = path.join(os.tmpdir(), 'input snapshot');
	const events: string[] = [];
	const control = await api.createInputSession({ executable: program, inputPath: input, mergeOutput: true }, {
		canResume: () => true,
		beforeResume: (pid: number) => events.push(`ready:${pid}`),
		onResumeRequested: () => events.push('permission'),
		onProgramExit: () => events.push('exit'),
		onFailure: (failure: { message: string }) => assert.fail(failure.message)
	});
	assert.strictEqual(control.launch.file, path.join(extensionPath, 'dist', 'runner-input.exe'));
	assert.deepStrictEqual(control.launch.args.slice(0, 2), [program, input]);
	assert.strictEqual(control.launch.args[3], '--merge-output');
	const socket = net.createConnection(control.launch.args[2]);
	try {
		await once(socket, 'connect');
		control.armStartupTimeout();
		const permitted = once(socket, 'data');
		socket.write('{"type":"started","pid":42}\n');
		assert.strictEqual(String((await permitted)[0]), 'G');
		socket.end('{"type":"exit","code":7,"runMs":12.5}\n');
		const outcome = await control.result();
		assert.deepStrictEqual(outcome.program, { exitCode: 7, runMs: 12.5 });
		assert.strictEqual(outcome.failure, undefined);
		assert.deepStrictEqual(events, ['ready:42', 'permission', 'exit']);
	} finally { socket.destroy(); await control.dispose(); }
	const interactive = await api.createInputSession({ executable: program }, { canResume: () => true, onFailure: (failure: { message: string }) => assert.fail(failure.message) });
	try {
		assert.strictEqual(interactive.launch.args[1], '--interactive');
		assert.strictEqual(interactive.launch.args.length, 3);
		assert.notStrictEqual(interactive.launch.args[2], control.launch.args[2]);
	} finally { await interactive.dispose(); }
});

for (const [producer, reason] of [
	['cph', 'beacon-run-record-too-large'], ['cph', 'Error: beacon-record-publication-uncertain'],
	['notebook', 'beacon-run-record-too-large'], ['notebook', 'Error: beacon-record-publication-uncertain']
] as const) {
	test(`${producer} evidence delegates ${reason} to its owner exactly once`, async () => {
		const entry = path.resolve(__dirname, '../src/extension.js');
		const nativeRequire = createRequire(entry), exports: any = {}, notices: string[] = [];
		const failure = new Error(reason), failures: unknown[] = [];
		const disposable = { dispose() { } };
		new vm.Script(`(function(require,exports){${fs.readFileSync(entry, 'utf8')}\n})`).runInThisContext()((id: string) => {
			if (id === 'vscode') { return { l10n: { t: (text: string) => text }, window: { registerTerminalProfileProvider: () => disposable, showWarningMessage: async (text: string) => { notices.push(text); } }, commands: { registerCommand: () => disposable, executeCommand: async () => { throw failure; } } }; }
			if (id === './compile-run-manager') { return { CompileRunManager: class { dispose() { } } }; }
			if (id === './compiler') { return { bundledCompiler: () => 'C:/BeCoder/bin/g++.exe', runnerSettings: () => ({}) }; }
			return nativeRequire(id);
		}, exports);
		const api = exports.activate({ subscriptions: [] });
		const evidence = api.createEvidence('handle', producer, (error: unknown) => { failures.push(error); });
		evidence.start({ originalPath: 'C:/main.cpp', bytesBase64: Buffer.from('int main(){}').toString('base64') }, { source: producer, operation: producer === 'cph' ? 'test-one' : 'run-inputs', compiler: 'GCC', args: [], compilerCwd: 'C:/project', runtimeCwd: 'C:/project', language: 'cpp', cellId: 'code', codeNumber: 1, inputs: [{ index: 0, mode: 'interactive', text: null, input: '', expectedOutput: '', testCaseNumber: 1, name: '' }] });
		evidence.event({ type: 'compiled', result: { status: 'failed', stop: { cancelled: false, timedOut: false, outputLimitExceeded: false }, diagnostics: [] } });
		await evidence.finish({ status: 'compile-failed', diagnostics: [], cleanup: [] });
		await evidence.finish({ status: 'compile-failed', diagnostics: [], cleanup: [] });
		assert.deepStrictEqual(failures, [failure]);
		assert.deepStrictEqual(notices, [], 'the evidence API must not add a second, source-independent notification');
	});
}

test('Runner captured compiler API reads current shared settings and returns the Run command', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-compiler-api-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const entry = path.resolve(__dirname, '../src/extension.js');
	const nativeRequire = createRequire(entry);
	const settings: RunnerSettings = { cStandard: 'c17', cppStandard: 'c++20', cFlags: ['-DC_USER_FLAG'], cppFlags: ['-DUSER_FLAG'] };
	const exports: any = {};
	const disposable = { dispose() { } };
	new vm.Script(`(function(require,exports){${fs.readFileSync(entry, 'utf8')}\n})`).runInThisContext()((id: string) => {
		if (id === 'vscode') {
			return { window: { registerTerminalProfileProvider: () => disposable }, commands: { registerCommand: () => disposable } };
		}
		if (id === './compile-run-manager') { return { CompileRunManager: class { dispose() { } } }; }
		if (id === './compiler') { return { bundledCompiler: () => 'C:\\BeCoder\\bin\\g++.exe', runnerSettings: () => settings }; }
		return nativeRequire(id);
	}, exports);
	const api = exports.activate({ subscriptions: [] });
	for (const language of ['c', 'cpp'] as const) {
		const source = path.join(root, `a.${language}`), output = path.join(root, 'a.exe');
		fs.writeFileSync(source, 'int main() { return 0; }');
		for (const standard of language === 'c' ? ['c17', 'c11'] : ['c++20', 'c++17']) {
			Object.assign(settings, language === 'c' ? { cStandard: standard } : { cppStandard: standard });
			const plan = await api.prepareCapturedCompilation(source, output, root);
			assert.deepStrictEqual(plan.args, buildCompilerArguments({ path: plan.sourceSnapshot.path, originalPath: source, language }, settings, output));
			assert.ok(plan.environment.PATH.startsWith('C:\\BeCoder\\bin'));
		}
	}
	await assert.rejects(api.prepareCapturedCompilation('a.py', 'a.exe', root));
});

test('Runner captured compiler API exposes the exact bytes used by its private plan', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-captured-api-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const source = path.join(root, 'main.cpp');
	fs.writeFileSync(source, '// V1\n');
	const entry = path.resolve(__dirname, '../src/extension.js');
	const nativeRequire = createRequire(entry);
	const exports: any = {};
	const disposable = { dispose() { } };
	new vm.Script(`(function(require,exports){${fs.readFileSync(entry, 'utf8')}\n})`).runInThisContext()((id: string) => {
		if (id === 'vscode') { return { window: { registerTerminalProfileProvider: () => disposable }, commands: { registerCommand: () => disposable } }; }
		if (id === './compile-run-manager') { return { CompileRunManager: class { dispose() { } } }; }
		if (id === './compiler') { return { bundledCompiler: () => 'C:\\BeCoder\\bin\\g++.exe', runnerSettings: (): RunnerSettings => ({ cStandard: 'c17', cppStandard: 'c++20', cFlags: [], cppFlags: [] }) }; }
		return nativeRequire(id);
	}, exports);
	const api = exports.activate({ subscriptions: [] });
	assert.strictEqual(typeof api.prepareCapturedCompilation, 'function');
	const plan = await api.prepareCapturedCompilation(source, path.join(root, 'program.exe'), root);
	fs.writeFileSync(source, '// V2\n');
	assert.strictEqual(fs.readFileSync(plan.sourceSnapshot.path, 'utf8'), '// V1\n');
	assert.strictEqual(Buffer.from(plan.sourceSnapshot.bytesBase64, 'base64').toString('utf8'), '// V1\n');
	assert.strictEqual(plan.sourceSnapshot.originalPath, source);
	assert.ok(plan.args.includes(plan.sourceSnapshot.path));
	assert.ok(!plan.args.includes(source));
	await assert.rejects(api.prepareCapturedCompilation('a.py', 'a.exe', root));
});
