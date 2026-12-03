/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *---------------------------------------------------------------------------------------------
 *  Modifications Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as net from 'net';
import * as vm from 'vm';
import { createRequire } from 'module';
import { PassThrough } from 'stream';
import { suite, test } from 'node:test';

import type { BeCoderSource, RunnerSettings } from '../src/compiler';
import { buildCompilerArguments, buildPrecompiledHeaderArguments, buildPrecompiledHeaderProbeArguments, finalizePublishedExecutable, privateRunnerEnvironment, publishExecutable, RunnerExecutionResult, RunnerExecutor } from '../src/runnerProcess';

const settings: RunnerSettings = {
	cStandard: 'c17',
	cppStandard: 'c++20',
	cFlags: ['-O2', '-Wall', '-DDEBUG'],
	cppFlags: ['-O2', '-Wall', '-DDEBUG']
};

suite('Runner process boundary', () => {
	test('publishes BC before ConPTY and never permits a program cancelled in the running phase', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-handshake-cancel-'));
		let socket: net.Socket | undefined;
		try {
			const source = sourceAt(path.join(root, 'main.cpp'));
			const compilerPath = path.join(root, 'g++.exe'), helperPath = path.join(root, 'runner-input.exe');
			fs.writeFileSync(source.path, 'int main() {}');
			fs.writeFileSync(compilerPath, 'fixture'); fs.writeFileSync(helperPath, 'fixture');
			const events: string[] = [], permissions: Buffer[] = [];
			const entry = path.resolve(__dirname, '../src/runnerProcess.js');
			const nativeRequire = createRequire(entry), exports: any = {};
			new vm.Script(`(function(require,exports){${fs.readFileSync(entry, 'utf8')}\n})`).runInThisContext()((id: string) => {
				if (id !== './runnerPtyProcess') { return nativeRequire(id); }
				return { RunnerPtyProcess: class {
					private killed = false;
					constructor(options: { args: readonly string[] }, private readonly callbacks: { onExit(exit: { exitCode: number }): void }) {
						events.push('pty');
						socket = net.createConnection(options.args[2]);
						socket.on('connect', () => socket!.write('{"type":"started","pid":42}\n'));
						socket.on('data', bytes => permissions.push(Buffer.from(bytes)));
						socket.on('error', () => undefined);
					}
					kill() {
						if (this.killed) { return; }
						this.killed = true;
						setTimeout(() => { socket?.destroy(); this.callbacks.onExit({ exitCode: 1 }); }, 20);
					}
					dispose() { this.kill(); }
				} };
			}, exports);
			const Executor = exports.RunnerExecutor as typeof RunnerExecutor;
			const executor = new Executor(path.join(root, 'sessions'), {
				spawn: ((_file: string, args: readonly string[]) => {
					const child = new FakeChild();
					process.nextTick(() => {
						child.emit('spawn'); fs.writeFileSync(args[args.indexOf('-o') + 1], 'executable'); child.close(0);
					});
					return child as unknown as ChildProcessWithoutNullStreams;
				}) as typeof spawn
			});
			const result = await executor.execute({ ...requestFor(source, compilerPath), ptyDimensions: { cols: 80, rows: 24 }, inputHelperPath: helperPath }, {
				write: () => undefined,
				beforeProgramStart: () => events.push('banner'),
				setPhase: phase => { if (phase === 'running') { events.push('running'); void executor.cancel(); } }
			});
			assert.strictEqual(result.status, 'cancelled');
			assert.deepStrictEqual(events, ['banner', 'pty', 'running']);
			assert.strictEqual(Buffer.concat(permissions).toString(), '');
		} finally { socket?.destroy(); fs.rmSync(root, { recursive: true, force: true }); }
	});

	for (const exitFirst of [false, true]) {
		test(`BC ${exitFirst ? 'keeps helper duration when exit precedes cancellation' : 'keeps stopped duration when cancellation precedes late exit'}`, { timeout: 5000 }, async () => {
			const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-duration-order-'));
			let socket: net.Socket | undefined;
			let clock = 100;
			try {
				const source = sourceAt(path.join(root, 'main.cpp'));
				const compilerPath = path.join(root, 'g++.exe'), helperPath = path.join(root, 'runner-input.exe');
				fs.writeFileSync(source.path, 'int main() {}'); fs.writeFileSync(compilerPath, 'fixture'); fs.writeFileSync(helperPath, 'fixture');
				const entry = path.resolve(__dirname, '../src/runnerProcess.js');
				const nativeRequire = createRequire(entry), exports: any = {};
				new vm.Script(`(function(require,exports,performance){${fs.readFileSync(entry, 'utf8')}\n})`).runInThisContext()((id: string) => {
					if (id !== './runnerPtyProcess') { return nativeRequire(id); }
					return { RunnerPtyProcess: class {
						private killed = false;
						constructor(options: { args: readonly string[] }, private readonly callbacks: { onData(data: string): void; onExit(exit: { exitCode: number }): void }) {
							socket = net.createConnection(options.args[2]);
							socket.on('connect', () => socket!.write('{"type":"started","pid":42}\n'));
							socket.once('data', () => {
								clock = 125;
								if (exitFirst) { socket!.end('{"type":"exit","code":7,"runMs":9999}\n'); }
								else { this.callbacks.onData('cancel'); }
							});
							socket.on('end', () => { if (exitFirst) { clock = 500; this.callbacks.onData('cancel'); } });
							socket.on('close', () => this.callbacks.onExit({ exitCode: 1 }));
							socket.on('error', () => undefined);
						}
						kill() {
							if (this.killed) { return; }
							this.killed = true;
							if (!exitFirst) { clock = 500; socket!.end('{"type":"exit","code":7,"runMs":9999}\n'); }
						}
						dispose() { this.kill(); }
					} };
				}, exports, { now: () => clock });
				const Executor = exports.RunnerExecutor as typeof RunnerExecutor;
				const observations: import('becoder-execution').ExecutionEvent[] = [];
				const executor = new Executor(path.join(root, 'sessions'), {
					spawn: ((_file: string, args: readonly string[]) => {
						const child = new FakeChild();
						process.nextTick(() => { child.emit('spawn'); fs.writeFileSync(args[args.indexOf('-o') + 1], 'executable'); child.close(0); });
						return child as unknown as ChildProcessWithoutNullStreams;
					}) as typeof spawn
				});
				const result = await executor.execute({ ...requestFor(source, compilerPath), ptyDimensions: { cols: 80, rows: 24 }, inputHelperPath: helperPath }, {
					write: text => { if (text === 'cancel') { void executor.cancel(); } }, setPhase: () => undefined,
					evidence: { start() {}, event(value) { observations.push(value); }, finish() {} }
				});
				assert.strictEqual(result.status, 'cancelled');
				assert.strictEqual(result.exitCode, 7);
				assert.strictEqual(result.timings.programRuntimeMs, exitFirst ? 9999 : 25);
				const fact = observations.find(event => event.type === 'input-finished');
				assert.ok(fact?.type === 'input-finished');
				assert.deepStrictEqual(fact.result.exit, { kind: 'code', code: 7, helperRunMs: 9999 });
				assert.strictEqual(fact.result.duration?.ms, exitFirst ? 9999 : 25);
				assert.strictEqual(fact.result.duration?.basis, exitFirst ? 'helper-resume-to-exit' : 'observed-resume-to-first-stop');
				assert.strictEqual(fact.result.stop.effectiveReason, 'cancelled');
			} finally { socket?.destroy(); fs.rmSync(root, { recursive: true, force: true }); }
		});
	}

	test('BC cancelled without a program result retains the control cleanup diagnosis', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-cancelled-cleanup-'));
		try {
			const source = sourceAt(path.join(root, 'main.cpp'));
			const compilerPath = path.join(root, 'g++.exe'), helperPath = path.join(root, 'runner-input.exe');
			fs.writeFileSync(source.path, 'int main() {}'); fs.writeFileSync(compilerPath, 'fixture'); fs.writeFileSync(helperPath, 'fixture');
			const entry = path.resolve(__dirname, '../src/runnerProcess.js');
			const nativeRequire = createRequire(entry), exports: any = {};
			let inputCallbacks: { beforeResume?(pid: number): void };
			new vm.Script(`(function(require,exports){${fs.readFileSync(entry, 'utf8')}\n})`).runInThisContext()((id: string) => {
				if (id === './runnerInputControl') {
					return { createRunnerInputSession: async (_helper: string, _request: unknown, callbacks: typeof inputCallbacks) => {
						inputCallbacks = callbacks;
						return { launch: { file: helperPath, args: [] as string[] }, armStartupTimeout() {}, stop() {}, fail() {}, result: async () => ({ stopped: true }), dispose: async () => { throw new Error('control cleanup rejected'); } };
					} };
				}
				if (id !== './runnerPtyProcess') { return nativeRequire(id); }
				return { RunnerPtyProcess: class {
					private killed = false;
					constructor(_options: unknown, private readonly callbacks: { onExit(exit: { exitCode: number }): void }) { process.nextTick(() => inputCallbacks.beforeResume?.(42)); }
					kill() { if (!this.killed) { this.killed = true; process.nextTick(() => this.callbacks.onExit({ exitCode: 1 })); } }
					dispose() {}
				} };
			}, exports);
			const Executor = exports.RunnerExecutor as typeof RunnerExecutor;
			const executor = new Executor(path.join(root, 'sessions'), {
				spawn: ((_file: string, args: readonly string[]) => {
					const child = new FakeChild();
					process.nextTick(() => { child.emit('spawn'); fs.writeFileSync(args[args.indexOf('-o') + 1], 'executable'); child.close(0); });
					return child as unknown as ChildProcessWithoutNullStreams;
				}) as typeof spawn
			});
			const result = await executor.execute({ ...requestFor(source, compilerPath), ptyDimensions: { cols: 80, rows: 24 }, inputHelperPath: helperPath }, {
				write: () => undefined, setPhase: phase => { if (phase === 'running') { void executor.cancel(); } }
			});
			assert.strictEqual(result.status, 'cancelled');
			assert.strictEqual(result.exitCode, undefined);
			assert.strictEqual(result.cleanupFailed, true);
			assert.match(result.message ?? '', /control cleanup rejected/);
		} finally { fs.rmSync(root, { recursive: true, force: true }); }
	});

	test('observes compile attempt, separate compiler streams and failure without a model', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-evidence-'));
		try {
			const source = sourceAt(path.join(root, 'main.cpp'));
			const compilerPath = path.join(root, 'g++.exe');
			fs.writeFileSync(source.path, '// V1\n'); fs.writeFileSync(compilerPath, 'fake');
			const observations: { kind: string; value: any }[] = [];
			let spawns = 0;
			const executor = new RunnerExecutor(path.join(root, 'sessions'), {
				spawn: ((_file: string) => {
					spawns++;
					const child = new FakeChild();
					process.nextTick(() => {
						child.emit('spawn'); child.stdout.write('compiler stdout'); child.stderr.write('compiler stderr'); child.close(1);
					});
					return child as unknown as ChildProcessWithoutNullStreams;
				}) as typeof spawn
			});
			const callbacks = {
				write: (): void => undefined, setPhase: (): void => undefined,
				evidence: {
					start: (snapshot: unknown, metadata: unknown) => { observations.push({ kind: 'start', value: { snapshot, metadata, spawns } }); },
					event: (value: unknown) => { observations.push({ kind: 'event', value }); },
					finish: async (value: unknown) => { observations.push({ kind: 'finish', value }); }
				}
			};
			const result = await executor.execute(requestFor(source, compilerPath), callbacks);
			assert.strictEqual(result.status, 'compile-error');
			assert.strictEqual(observations[0]?.kind, 'start');
			assert.strictEqual(observations[0].value.spawns, 0);
			assert.strictEqual(observations[0].value.snapshot.sha256, result.sourceSnapshot!.sha256);
			assert.ok(observations.some(item => item.value?.stream === 'stdout' && item.value.text === 'compiler stdout'));
			assert.ok(observations.some(item => item.value?.stream === 'stderr' && item.value.text === 'compiler stderr'));
			assert.strictEqual(observations.at(-1)?.kind, 'finish');
			assert.strictEqual(observations.at(-1)?.value.status, 'compile-failed');
		} finally { fs.rmSync(root, { recursive: true, force: true }); }
	});
	test('compiles captured source even when the original changes at the compile boundary', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-source-binding-'));
		try {
			const source = sourceAt(path.join(root, 'main.cpp'));
			const compilerPath = path.join(root, 'g++.exe');
			fs.writeFileSync(source.path, '// captured V1\n');
			fs.writeFileSync(compilerPath, 'fake compiler');
			let compiledPath = '';
			let compiledContent = '';
			const executor = new RunnerExecutor(path.join(root, 'sessions'), {
				spawn: ((_file: string, args: readonly string[]) => {
					const child = new FakeChild();
					compiledPath = args[args.indexOf('-o') - 1];
					compiledContent = fs.readFileSync(compiledPath, 'utf8');
					process.nextTick(() => { child.emit('spawn'); child.close(1); });
					return child as unknown as ChildProcessWithoutNullStreams;
				}) as typeof spawn
			});
			const result = await executor.execute(requestFor(source, compilerPath), {
				write: () => undefined,
				setPhase: () => fs.writeFileSync(source.path, '// later V2\n')
			});
			assert.strictEqual(result.status, 'compile-error');
			assert.strictEqual(compiledContent, '// captured V1\n');
			assert.notStrictEqual(compiledPath, source.path);
			assert.strictEqual(path.basename(compiledPath), 'main.cpp');
			assert.strictEqual(fs.readFileSync(source.path, 'utf8'), '// later V2\n');
			assert.strictEqual(fs.existsSync(compiledPath), false);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('compiler argv preserves editable flags and managed paths', () => {
		const source = sourceAt('D:\\contest\\main.cpp');
		assert.deepStrictEqual(buildCompilerArguments(source, settings, 'D:\\contest\\main.exe'), [
			'-O2', '-Wall', '-DDEBUG', '-std=c++20',
			'-finput-charset=UTF-8', '-fexec-charset=UTF-8', '-fdiagnostics-color=always',
			'-include', 'bits/stdc++.h', '-include', 'bits/debugger.h',
			'D:\\contest\\main.cpp', '-o', 'D:\\contest\\main.exe'
		]);
		for (const flag of ['-Ioutside', '-Loutside', '-luser32', '-Wl,--subsystem,windows', '-fplugin=x.dll', '@options.txt', '-o', '-std=c++11', '-include', '-O2;echo']) {
			assert.throws(() => buildCompilerArguments(source, { ...settings, cppFlags: [flag] }, 'D:\\contest\\main.exe'));
		}
		const editable = ['-O0', '-UDEBUG', '-DDEBUG=2', '-Wno-all', '-O3', '-O3'];
		for (const language of ['c', 'cpp'] as const) {
			const args = buildCompilerArguments({ ...source, language }, { ...settings, cFlags: editable, cppFlags: editable }, 'D:\\contest\\main.exe');
			assert.deepStrictEqual(args.slice(0, editable.length), editable);
			const empty = buildCompilerArguments({ ...source, language }, { ...settings, cFlags: [], cppFlags: [] }, 'D:\\contest\\main.exe');
			assert.ok(empty[0].startsWith('-std='));
			assert.ok(!empty.some(flag => /^-O|^-Wall$|^-DDEBUG/.test(flag)));
		}
	});

	test('builds a universal-header cache with the exact effective C++ flags and debugger header', () => {
		assert.deepStrictEqual(buildPrecompiledHeaderArguments('D:\\BeCoder\\bits\\stdc++.h', { ...settings, cppStandard: 'c++17', cppFlags: ['-DLOCAL=1', '-Wall'] }, 'D:\\BeCoder\\bits\\cache.tmp'), [
			'-DLOCAL=1', '-Wall', '-std=c++17',
			'-finput-charset=UTF-8', '-fexec-charset=UTF-8',
			'-include', 'bits/debugger.h', '-x', 'c++-header', 'D:\\BeCoder\\bits\\stdc++.h', '-o', 'D:\\BeCoder\\bits\\cache.tmp'
		]);
		assert.throws(() => buildPrecompiledHeaderArguments('D:\\BeCoder\\bits\\stdc++.h', { ...settings, cppFlags: ['-fplugin=unsafe.dll'] }, 'D:\\BeCoder\\bits\\cache.tmp'));
		assert.deepStrictEqual(buildPrecompiledHeaderProbeArguments('D:\\BeCoder\\probe.cpp', { ...settings, cppStandard: 'c++17', cppFlags: ['-DLOCAL=1'] }), [
			'-DLOCAL=1', '-std=c++17', '-finput-charset=UTF-8', '-fexec-charset=UTF-8', '-fdiagnostics-color=never',
			'-include', 'bits/stdc++.h', '-include', 'bits/debugger.h', '-fsyntax-only', 'D:\\BeCoder\\probe.cpp', '-H', '-Winvalid-pch'
		]);
	});

	test('creates a private allowlisted environment', () => {
		const environment = privateRunnerEnvironment('C:\\BeCoder\\runner', 'C:\\BeCoder\\toolchain\\bin\\g++.exe');
		assert.strictEqual(environment['HOME'], 'C:\\BeCoder\\runner\\user');
		assert.strictEqual(environment['TEMP'], 'C:\\BeCoder\\runner\\tmp');
		assert.ok(environment['PATH'].startsWith('C:\\BeCoder\\toolchain\\bin' + path.delimiter));
		for (const name of ['CLANGD_FLAGS', 'GCC_EXEC_PREFIX', 'COMPILER_PATH', 'CPATH', 'CPLUS_INCLUDE_PATH', 'LIBRARY_PATH']) {
			assert.strictEqual(environment[name], undefined);
		}
	});

	test('publishes an executable through a target-volume staging file', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-publish-'));
		try {
			const source = path.join(root, 'private-session', 'program.exe');
			const destination = path.join(root, 'source-folder', 'main.exe');
			fs.mkdirSync(path.dirname(source), { recursive: true });
			fs.mkdirSync(path.dirname(destination), { recursive: true });
			fs.writeFileSync(source, 'new executable');
			const rename = (async (from: fs.PathLike, to: fs.PathLike) => {
				assert.strictEqual(path.dirname(String(from)), path.dirname(destination));
				assert.strictEqual(String(to), destination);
				await fs.promises.rename(from, to);
			}) as typeof fs.promises.rename;

			await publishExecutable(source, destination, {
				copyFile: fs.promises.copyFile,
				rename,
				rm: fs.promises.rm
			});

			assert.strictEqual(fs.readFileSync(destination, 'utf8'), 'new executable');
			assert.strictEqual(fs.readFileSync(source, 'utf8'), 'new executable');
			assert.deepStrictEqual(fs.readdirSync(path.dirname(destination)), ['main.exe']);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

		test('deletes the old target before compiling but preserves a same-name file created during compilation', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-compile-failure-'));
		try {
			const compilerPath = path.join(root, 'g++.exe');
			const sourcePath = path.join(root, 'main.cpp');
			const source = sourceAt(sourcePath);
			const unrelatedExecutable = path.join(root, 'other.exe');
			fs.writeFileSync(compilerPath, 'fake');
			fs.writeFileSync(sourcePath, 'int main() {}');
			fs.writeFileSync(source.executablePath, 'old executable');
			fs.writeFileSync(unrelatedExecutable, 'unrelated executable');
			let compilerSpawned = false;
			let programSpawned = false;
			const fakeSpawn = ((_file: string, arguments_: readonly string[] = []) => {
				const child = new FakeChild();
				process.nextTick(() => {
					child.emit('spawn');
					if (arguments_.length > 0) {
						compilerSpawned = true;
						assert.strictEqual(fs.existsSync(source.executablePath), false);
							const outputPath = arguments_[arguments_.indexOf('-o') + 1];
							fs.writeFileSync(outputPath, 'partial executable');
							fs.writeFileSync(source.executablePath, 'external executable');
							child.close(1);
					} else {
						programSpawned = true;
						child.close(0);
					}
				});
				return child as unknown as ChildProcessWithoutNullStreams;
			}) as typeof spawn;
			const executor = new RunnerExecutor(path.join(root, 'sessions'), {
				spawn: fakeSpawn,
				terminate: async () => undefined
			});

			const result = await executor.execute(requestFor(source, compilerPath), {
				write: () => undefined,
				setPhase: () => undefined
			});

			assert.strictEqual(result.status, 'compile-error');
			assert.strictEqual(result.cleanupFailed, false);
			assert.strictEqual(compilerSpawned, true);
			assert.strictEqual(programSpawned, false);
				assert.strictEqual(fs.readFileSync(source.executablePath, 'utf8'), 'external executable');
			assert.strictEqual(fs.readFileSync(unrelatedExecutable, 'utf8'), 'unrelated executable');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('cancels before compilation when the old target cannot be removed', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-old-target-locked-'));
		try {
			const compilerPath = path.join(root, 'g++.exe');
			const sourcePath = path.join(root, 'main.cpp');
			const source = sourceAt(sourcePath);
			fs.writeFileSync(compilerPath, 'fake');
			fs.writeFileSync(sourcePath, 'int main() {}');
			fs.writeFileSync(source.executablePath, 'old executable');
			let spawnCount = 0;
			const rm = (async (candidate: fs.PathLike, options?: fs.RmOptions) => {
				if (path.resolve(String(candidate)) === path.resolve(source.executablePath)) {
					throw Object.assign(new Error('locked'), { code: 'EBUSY' });
				}
				await fs.promises.rm(candidate, options);
			}) as typeof fs.promises.rm;
			const fakeSpawn = ((_file: string) => {
				spawnCount++;
				return new FakeChild() as unknown as ChildProcessWithoutNullStreams;
			}) as typeof spawn;
			const executor = new RunnerExecutor(path.join(root, 'sessions'), {
				spawn: fakeSpawn,
				terminate: async () => undefined,
				rm
			});

			const result = await executor.execute(requestFor(source, compilerPath), {
				write: () => undefined,
				setPhase: () => undefined
			});

			assert.strictEqual(result.status, 'unable-to-start');
			assert.strictEqual(result.cleanupFailed, false);
			assert.strictEqual(spawnCount, 0);
			assert.strictEqual(fs.readFileSync(source.executablePath, 'utf8'), 'old executable');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('preserves an external target when executable publication loses a creation race', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-publication-failure-'));
		try {
			const compilerPath = path.join(root, 'g++.exe');
			const sourcePath = path.join(root, 'main.cpp');
			const source = sourceAt(sourcePath);
			fs.writeFileSync(compilerPath, 'fake');
			fs.writeFileSync(sourcePath, 'int main() {}');
			fs.writeFileSync(source.executablePath, 'old executable');
			const fakeSpawn = ((_file: string, arguments_: readonly string[] = []) => {
				const child = new FakeChild();
				process.nextTick(() => {
					child.emit('spawn');
					assert.ok(arguments_.length > 0);
					assert.strictEqual(fs.existsSync(source.executablePath), false);
					const outputPath = arguments_[arguments_.indexOf('-o') + 1];
					fs.writeFileSync(outputPath, 'new executable');
					child.close(0);
				});
				return child as unknown as ChildProcessWithoutNullStreams;
			}) as typeof spawn;
				const rename = (async (_from: fs.PathLike, to: fs.PathLike) => {
					fs.writeFileSync(to, 'external executable');
					throw Object.assign(new Error('injected publication conflict'), { code: 'EEXIST' });
			}) as typeof fs.promises.rename;
			const executor = new RunnerExecutor(path.join(root, 'sessions'), {
				spawn: fakeSpawn,
				terminate: async () => undefined,
				rename
			});

			const result = await executor.execute(requestFor(source, compilerPath), {
				write: () => undefined,
				setPhase: () => undefined
			});

				assert.strictEqual(result.status, 'executable-creation-error');
				assert.strictEqual(result.cleanupFailed, false);
				assert.strictEqual(fs.readFileSync(source.executablePath, 'utf8'), 'external executable');
				assert.ok(!fs.readdirSync(root).some(name => name.startsWith('.main.exe.')));
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('rejects and preserves a target replaced immediately after publication', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-post-rename-replacement-'));
		try {
			const compilerPath = path.join(root, 'g++.exe');
			const sourcePath = path.join(root, 'main.cpp');
			const source = sourceAt(sourcePath);
			fs.writeFileSync(compilerPath, 'fake');
			fs.writeFileSync(sourcePath, 'int main() {}');
			let programSpawned = false;
			const fakeSpawn = ((_file: string, arguments_: readonly string[] = []) => {
				const child = new FakeChild();
				process.nextTick(() => {
					child.emit('spawn');
					if (arguments_.length > 0) {
						const outputPath = arguments_[arguments_.indexOf('-o') + 1];
						fs.writeFileSync(outputPath, 'published executable');
						child.close(0);
					} else {
						programSpawned = true;
						child.close(0);
					}
				});
				return child as unknown as ChildProcessWithoutNullStreams;
			}) as typeof spawn;
			const rename = (async (from: fs.PathLike, to: fs.PathLike) => {
				await fs.promises.rename(from, to);
				fs.rmSync(to, { force: true });
				fs.writeFileSync(to, 'external executable');
			}) as typeof fs.promises.rename;
			const executor = new RunnerExecutor(path.join(root, 'sessions'), {
				spawn: fakeSpawn,
				terminate: async () => undefined,
				rename
			});

			const result = await executor.execute(requestFor(source, compilerPath), {
				write: () => undefined,
				setPhase: () => undefined
			});

			assert.strictEqual(result.status, 'executable-creation-error');
			assert.strictEqual(result.cleanupFailed, true);
			assert.strictEqual(result.publishedExecutable, false);
			assert.strictEqual(programSpawned, false);
			assert.strictEqual(fs.readFileSync(source.executablePath, 'utf8'), 'external executable');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('removes an incomplete publication when cancellation happens before publication succeeds', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-cancelled-publication-'));
		try {
			const compilerPath = path.join(root, 'g++.exe');
			const sourcePath = path.join(root, 'main.cpp');
			const source = sourceAt(sourcePath);
			fs.writeFileSync(compilerPath, 'fake');
			fs.writeFileSync(sourcePath, 'int main() {}');
			const fakeSpawn = ((_file: string, arguments_: readonly string[] = []) => {
				const child = new FakeChild();
				process.nextTick(() => {
					child.emit('spawn');
					const outputPath = arguments_[arguments_.indexOf('-o') + 1];
					fs.writeFileSync(outputPath, 'new executable');
					child.close(0);
				});
				return child as unknown as ChildProcessWithoutNullStreams;
			}) as typeof spawn;
			let publicationStarted!: () => void;
			let releasePublication!: () => void;
			const reachedPublication = new Promise<void>(resolve => publicationStarted = resolve);
			const publicationMayFail = new Promise<void>(resolve => releasePublication = resolve);
			const rename = (async (_from: fs.PathLike, to: fs.PathLike) => {
				fs.writeFileSync(to, 'external executable');
				publicationStarted();
				await publicationMayFail;
				throw Object.assign(new Error('injected publication failure'), { code: 'EIO' });
			}) as typeof fs.promises.rename;
			const executor = new RunnerExecutor(path.join(root, 'sessions'), {
				spawn: fakeSpawn,
				terminate: async () => undefined,
				rename
			});
			const execution = executor.execute(requestFor(source, compilerPath), {
				write: () => undefined,
				setPhase: () => undefined
			});
			await reachedPublication;
			assert.strictEqual(await executor.cancel(), true);
			releasePublication();
			const result = await execution;
			assert.strictEqual(result.status, 'cancelled');
			assert.strictEqual(result.executableRemoved, false);
			assert.strictEqual(fs.readFileSync(source.executablePath, 'utf8'), 'external executable');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('does not report a preserved same-name compile-failure target as a cleanup failure', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-cleanup-failure-'));
		try {
			const compilerPath = path.join(root, 'g++.exe');
			const sourcePath = path.join(root, 'main.cpp');
			const source = sourceAt(sourcePath);
			fs.writeFileSync(compilerPath, 'fake');
			fs.writeFileSync(sourcePath, 'int main() {}');
			fs.writeFileSync(source.executablePath, 'old executable');
			const fakeSpawn = ((_file: string, arguments_: readonly string[] = []) => {
				const child = new FakeChild();
				process.nextTick(() => {
					child.emit('spawn');
					assert.ok(arguments_.length > 0);
					const outputPath = arguments_[arguments_.indexOf('-o') + 1];
					fs.writeFileSync(outputPath, 'partial executable');
					fs.writeFileSync(source.executablePath, 'recreated locked executable');
					child.close(1);
				});
				return child as unknown as ChildProcessWithoutNullStreams;
			}) as typeof spawn;
			const executor = new RunnerExecutor(path.join(root, 'sessions'), {
				spawn: fakeSpawn,
				terminate: async () => undefined
			});

			const result = await executor.execute(requestFor(source, compilerPath), {
				write: () => undefined,
				setPhase: () => undefined
			});

			assert.strictEqual(result.status, 'compile-error');
			assert.strictEqual(result.cleanupFailed, false);
			assert.strictEqual(fs.readFileSync(source.executablePath, 'utf8'), 'recreated locked executable');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('compiles in the private session before publishing into a Unicode source folder', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-unicode-'));
		try {
			const compilerPath = path.join(root, 'g++.exe');
			const sourceDirectory = path.join(root, '路径 空格');
			const sourcePath = path.join(sourceDirectory, '题目.cpp');
			const sessionRoot = path.join(root, 'sessions');
			fs.mkdirSync(sourceDirectory, { recursive: true });
			fs.writeFileSync(compilerPath, 'fake');
			fs.writeFileSync(sourcePath, 'int main() {}');
			let compilerOutputPath = '';
			const fakeSpawn = ((_file: string, arguments_: readonly string[] = []) => {
				const child = new FakeChild();
				process.nextTick(() => {
					child.emit('spawn');
					if (arguments_.length > 0) {
						compilerOutputPath = arguments_[arguments_.indexOf('-o') + 1];
						fs.writeFileSync(compilerOutputPath, 'fake executable');
					}
					child.close(0);
				});
				return child as unknown as ChildProcessWithoutNullStreams;
			}) as typeof spawn;
			const executor = new RunnerExecutor(sessionRoot, {
				spawn: fakeSpawn,
				terminate: async () => undefined
			});
			const source = sourceAt(sourcePath);
			const request = { ...requestFor(source, compilerPath), requestStartedAt: Date.now() - 100, preCompileMs: 100 };
			let bannerElapsedMs: number | undefined;
			const result = await executor.execute(request, {
				write: () => undefined,
				setPhase: () => undefined,
				beforeProgramStart: elapsedMs => bannerElapsedMs = elapsedMs
			});
			assert.strictEqual(result.status, 'completed');
			assert.ok((bannerElapsedMs ?? 0) >= 100);
			assert.strictEqual(result.timings.bannerElapsedMs, bannerElapsedMs);
			assert.strictEqual(result.timings.preCompileMs, 100);
			assert.ok(result.timings.runnerPreparationMs! >= 0);
			assert.ok(result.timings.publishMs! >= 0);
			assert.strictEqual(result.publishedExecutable, true);
			assert.strictEqual(result.executableRemoved, false);
			assert.ok(path.resolve(compilerOutputPath).startsWith(path.resolve(sessionRoot) + path.sep));
			assert.ok(!path.resolve(compilerOutputPath).startsWith(path.resolve(sourceDirectory) + path.sep));
			assert.strictEqual(fs.existsSync(source.executablePath), true);
			const finalized = finalizePublishedExecutable(result, source.executablePath);
			assert.strictEqual(finalized.executableRemoved, true);
			assert.strictEqual(fs.existsSync(source.executablePath), false);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('accepts publication when a removable filesystem changes file identity during rename', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-removable-publication-'));
		try {
			const source = path.join(root, 'staging.exe');
			const destination = path.join(root, 'program.exe');
			fs.writeFileSync(source, 'published executable');
			let renamedFromIdentity: fs.BigIntStats | undefined;
			const rename = (async (from: fs.PathLike, to: fs.PathLike) => {
				renamedFromIdentity = fs.statSync(from, { bigint: true });
				await fs.promises.copyFile(from, to);
				await fs.promises.rm(from);
			}) as typeof fs.promises.rename;

			const identity = await publishExecutable(source, destination, {
				copyFile: fs.promises.copyFile,
				rename,
				rm: fs.promises.rm
			});

			const destinationIdentity = fs.statSync(destination, { bigint: true });
			assert.ok(renamedFromIdentity);
			assert.notStrictEqual(destinationIdentity.ino, renamedFromIdentity.ino);
			assert.strictEqual(identity.inode, destinationIdentity.ino.toString());
			assert.strictEqual(fs.readFileSync(destination, 'utf8'), 'published executable');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('does not accept a replacement request until cancellation fully retires the child', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-'));
		try {
			const compilerPath = path.join(root, 'g++.exe');
			const sourcePath = path.join(root, 'main.cpp');
			fs.writeFileSync(compilerPath, 'fake');
			fs.writeFileSync(sourcePath, 'int main() {}');
			const source = sourceAt(sourcePath);
			let activeProgram: FakeChild | undefined;
			let holdProgram = true;
			let programSpawned!: () => void;
			const reachedProgramSpawn = new Promise<void>(resolve => programSpawned = resolve);
			const fakeSpawn = ((_file: string, arguments_: readonly string[] = []) => {
				const child = new FakeChild();
				process.nextTick(() => {
					child.emit('spawn');
					if (arguments_.length > 0) {
						const outputPath = arguments_[arguments_.indexOf('-o') + 1];
						fs.writeFileSync(outputPath, 'fake executable');
						child.close(0);
					} else if (holdProgram) {
						activeProgram = child;
						programSpawned();
					} else {
						child.close(0);
					}
				});
				return child as unknown as ChildProcessWithoutNullStreams;
			}) as typeof spawn;
			const executor = new RunnerExecutor(path.join(root, 'sessions'), {
				spawn: fakeSpawn,
				terminate: async () => undefined
			});
			let running!: () => void;
			let acceptedAtRunning = false;
			const reachedRunning = new Promise<void>(resolve => running = resolve);
			const first = executor.execute(requestFor(source, compilerPath), {
				write: () => undefined,
				setPhase: phase => {
					if (phase === 'running') {
						acceptedAtRunning = executor.writeProgramInput('7\n');
						running();
					}
				}
			});
			await reachedRunning;
			await reachedProgramSpawn;
			assert.ok(activeProgram);
			assert.strictEqual(acceptedAtRunning, true);
			assert.strictEqual(await executor.cancel(), true);
			await assert.rejects(executor.execute(requestFor(source, compilerPath), {
				write: () => undefined,
				setPhase: () => undefined
			}), /only one active request/);
			activeProgram.close(1);
			const cancelled = await first;
			assert.strictEqual(cancelled.status, 'cancelled');
			assert.strictEqual(cancelled.executableRemoved, false);
			assert.strictEqual(fs.readFileSync(source.executablePath, 'utf8'), 'fake executable');
			assert.ok(cancelled.timings.compileMs >= 0);
			assert.ok(cancelled.timings.compileToRunStartMs !== undefined);
			assert.ok(cancelled.timings.totalMs >= cancelled.timings.cleanupMs);

			holdProgram = false;
			const replacement = await executor.execute(requestFor(source, compilerPath), {
				write: () => undefined,
				setPhase: () => undefined
			});
			assert.strictEqual(replacement.status, 'completed');
			assert.strictEqual(replacement.publishedExecutable, true);
			assert.strictEqual(replacement.executableRemoved, false);
			const finalized = finalizePublishedExecutable(replacement, source.executablePath);
			assert.strictEqual(finalized.executableRemoved, true);
			assert.strictEqual(fs.existsSync(source.executablePath), false);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('preserves the published executable when cancellation wins immediately after program exit', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-post-exit-cancel-'));
		try {
			const compilerPath = path.join(root, 'g++.exe');
			const sourcePath = path.join(root, 'main.cpp');
			fs.writeFileSync(compilerPath, 'fake');
			fs.writeFileSync(sourcePath, 'int main() {}');
			const source = sourceAt(sourcePath);
			let programChild!: FakeChild;
			let programStarted!: () => void;
			const reachedProgram = new Promise<void>(resolve => programStarted = resolve);
			const fakeSpawn = ((_file: string, arguments_: readonly string[] = []) => {
				const child = new FakeChild();
				process.nextTick(() => {
					child.emit('spawn');
					if (arguments_.length > 0) {
						const outputPath = arguments_[arguments_.indexOf('-o') + 1];
						fs.writeFileSync(outputPath, 'fake executable');
						child.close(0);
					} else {
						programChild = child;
						programStarted();
					}
				});
				return child as unknown as ChildProcessWithoutNullStreams;
			}) as typeof spawn;
			const executor = new RunnerExecutor(path.join(root, 'sessions'), {
				spawn: fakeSpawn,
				terminate: async () => undefined
			});
			const execution = executor.execute(requestFor(source, compilerPath), {
				write: () => undefined,
				setPhase: () => undefined
			});
			await reachedProgram;
			programChild.close(0);
			assert.strictEqual(await executor.cancel(), true);
			const result = await execution;
			assert.strictEqual(result.status, 'cancelled');
			assert.strictEqual(result.executableRemoved, false);
			assert.strictEqual(fs.readFileSync(source.executablePath, 'utf8'), 'fake executable');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

		test('classifies a non-zero program exit and defers executable removal to terminal presentation', async () => {
			const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-runtime-'));
			try {
				const compilerPath = path.join(root, 'g++.exe');
				const sourcePath = path.join(root, 'main.cpp');
				fs.writeFileSync(compilerPath, 'fake');
				fs.writeFileSync(sourcePath, 'int main() {}');
				const source = sourceAt(sourcePath);
				const fakeSpawn = ((_file: string, arguments_: readonly string[] = []) => {
					const child = new FakeChild();
					process.nextTick(() => {
						child.emit('spawn');
						if (arguments_.length > 0) {
							const outputPath = arguments_[arguments_.indexOf('-o') + 1];
							fs.writeFileSync(outputPath, 'fake executable');
							child.close(0);
						} else {
							child.close(7);
						}
					});
					return child as unknown as ChildProcessWithoutNullStreams;
				}) as typeof spawn;
				const executor = new RunnerExecutor(path.join(root, 'sessions'), {
					spawn: fakeSpawn,
					terminate: async () => undefined
				});
				const result = await executor.execute(requestFor(source, compilerPath), {
					write: () => undefined,
					setPhase: () => undefined
				});
				assert.strictEqual(result.status, 'runtime-error');
				assert.strictEqual(result.exitCode, 7);
				assert.strictEqual(result.publishedExecutable, true);
				assert.strictEqual(result.executableRemoved, false);
				assert.strictEqual(result.cleanupFailed, false);
				assert.strictEqual(fs.existsSync(source.executablePath), true);
				const finalized = finalizePublishedExecutable(result, source.executablePath);
				assert.strictEqual(finalized.executableRemoved, true);
				assert.strictEqual(fs.existsSync(source.executablePath), false);
			} finally {
				fs.rmSync(root, { recursive: true, force: true });
			}
		});

		test('preserves a replacement executable when terminal-owned cleanup verifies a different identity', async () => {
			const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-runtime-replacement-'));
			try {
				const compilerPath = path.join(root, 'g++.exe');
				const sourcePath = path.join(root, 'main.cpp');
				fs.writeFileSync(compilerPath, 'fake');
				fs.writeFileSync(sourcePath, 'int main() {}');
				const source = sourceAt(sourcePath);
				const fakeSpawn = ((_file: string, arguments_: readonly string[] = []) => {
					const child = new FakeChild();
					process.nextTick(() => {
						child.emit('spawn');
						if (arguments_.length > 0) {
							const outputPath = arguments_[arguments_.indexOf('-o') + 1];
							fs.writeFileSync(outputPath, 'published executable');
							child.close(0);
						} else {
							child.close(0);
						}
					});
					return child as unknown as ChildProcessWithoutNullStreams;
				}) as typeof spawn;
				const executor = new RunnerExecutor(path.join(root, 'sessions'), {
					spawn: fakeSpawn,
					terminate: async () => undefined
				});
				const result = await executor.execute(requestFor(source, compilerPath), {
					write: () => undefined,
					setPhase: () => undefined
				});
				assert.strictEqual(result.status, 'completed');
				fs.rmSync(source.executablePath, { force: true });
				fs.writeFileSync(source.executablePath, 'replacement executable');

				const finalized = finalizePublishedExecutable(result, source.executablePath);
				assert.strictEqual(finalized.executableRemoved, false);
				assert.strictEqual(finalized.cleanupFailed, true);
				assert.strictEqual(fs.readFileSync(source.executablePath, 'utf8'), 'replacement executable');
				assert.ok(Object.prototype.hasOwnProperty.call(finalized, 'cleanupIssues'));
				assert.ok(Array.isArray(finalized.cleanupIssues));
				assert.strictEqual(finalized.cleanupIssues[0].stage, 'identity');
			} finally {
				fs.rmSync(root, { recursive: true, force: true });
			}
		});

	test('cleans the published executable independently of private artifact cleanup failure', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-post-run-cleanup-failure-'));
		try {
			const compilerPath = path.join(root, 'g++.exe');
			const sourcePath = path.join(root, 'main.cpp');
			fs.writeFileSync(compilerPath, 'fake');
			fs.writeFileSync(sourcePath, 'int main() {}');
			const source = sourceAt(sourcePath);
			const sessionRoot = path.join(root, 'sessions');
			let failedCleanupPath = '';
			const rm = (async (candidate: fs.PathLike, options?: fs.RmOptions) => {
				if (options?.recursive && path.resolve(String(candidate)).startsWith(path.resolve(sessionRoot) + path.sep)) {
					failedCleanupPath = String(candidate);
					throw Object.assign(new Error('private cleanup failed'), { code: 'EBUSY', syscall: 'rmdir' });
				}
				await fs.promises.rm(candidate, options);
			}) as typeof fs.promises.rm;
			const fakeSpawn = ((_file: string, arguments_: readonly string[] = []) => {
				const child = new FakeChild();
				process.nextTick(() => {
					child.emit('spawn');
					if (arguments_.length > 0) {
						const outputPath = arguments_[arguments_.indexOf('-o') + 1];
						fs.writeFileSync(outputPath, 'fake executable');
					}
					child.close(0);
				});
				return child as unknown as ChildProcessWithoutNullStreams;
			}) as typeof spawn;
			const executor = new RunnerExecutor(sessionRoot, {
				spawn: fakeSpawn,
				terminate: async () => undefined,
				rm
			});
			const result = await executor.execute(requestFor(source, compilerPath), {
				write: () => undefined,
				setPhase: () => undefined
			});
			assert.strictEqual(result.status, 'completed');
			assert.strictEqual(result.publishedExecutable, true);
			assert.strictEqual(result.executableRemoved, false);
			assert.strictEqual(result.cleanupFailed, true);
			assert.strictEqual(fs.readFileSync(source.executablePath, 'utf8'), 'fake executable');
			const finalized = finalizePublishedExecutable(result, source.executablePath);
			assert.strictEqual(finalized.executableRemoved, true);
			assert.strictEqual(finalized.cleanupFailed, true);
			assert.strictEqual(fs.existsSync(source.executablePath), false);
			assert.ok(Object.prototype.hasOwnProperty.call(finalized, 'cleanupIssues'));
			assert.deepStrictEqual(finalized.cleanupIssues, [{ target: 'private-artifacts', path: failedCleanupPath, stage: 'delete', code: 'EBUSY', syscall: 'rmdir', message: 'private cleanup failed' }]);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('records the native deletion error without deleting again or changing the exit code', async t => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-delete-error-'));
		const executablePath = path.join(root, 'main.exe');
		try {
			const compiled = path.join(root, 'compiled.exe');
			fs.writeFileSync(compiled, 'request-owned executable');
			const identity = await publishExecutable(compiled, executablePath);
			const removal = t.mock.method(require('fs') as typeof fs, 'rmSync', () => { throw Object.assign(new Error('access denied'), { code: 'EPERM', syscall: 'unlink' }); });
			const finalized = finalizePublishedExecutable({ ...executionResult('runtime-error', true), exitCode: 7, publishedExecutableIdentity: identity }, executablePath);
			removal.mock.restore();
			assert.strictEqual(finalized.exitCode, 7);
			assert.strictEqual(finalized.cleanupFailed, true);
			assert.strictEqual(fs.readFileSync(executablePath, 'utf8'), 'request-owned executable');
			assert.ok(Object.prototype.hasOwnProperty.call(finalized, 'cleanupIssues'));
			assert.deepStrictEqual(finalized.cleanupIssues, [{ target: 'executable', path: executablePath, stage: 'delete', code: 'EPERM', syscall: 'unlink', message: 'access denied' }]);
			assert.strictEqual(finalizePublishedExecutable(finalized, executablePath), finalized);
			assert.strictEqual(fs.readFileSync(executablePath, 'utf8'), 'request-owned executable');
		} finally {
			t.mock.restoreAll();
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('reports target deletion failure without claiming the executable was removed', () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-target-cleanup-failure-'));
		try {
			const executablePath = path.join(root, 'main.exe');
			fs.mkdirSync(executablePath);
			const result = executionResult('completed', true);
			const finalized = finalizePublishedExecutable(result, executablePath);
			assert.strictEqual(finalized.executableRemoved, false);
			assert.strictEqual(finalized.cleanupFailed, true);
			assert.strictEqual(fs.statSync(executablePath).isDirectory(), true);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('retains a published executable for terminal-owned cleanup when program launch fails', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-launch-failure-'));
		try {
			const compilerPath = path.join(root, 'g++.exe');
			const sourcePath = path.join(root, 'main.cpp');
			const source = sourceAt(sourcePath);
			fs.writeFileSync(compilerPath, 'fake');
			fs.writeFileSync(sourcePath, 'int main() {}');
			const fakeSpawn = ((_file: string, arguments_: readonly string[] = []) => {
				const child = new FakeChild();
				process.nextTick(() => {
					if (arguments_.length > 0) {
						child.emit('spawn');
						const outputPath = arguments_[arguments_.indexOf('-o') + 1];
						fs.writeFileSync(outputPath, 'fake executable');
						child.close(0);
					} else {
						child.emit('error', new Error('injected program launch failure'));
					}
				});
				return child as unknown as ChildProcessWithoutNullStreams;
			}) as typeof spawn;
			const executor = new RunnerExecutor(path.join(root, 'sessions'), {
				spawn: fakeSpawn,
				terminate: async () => undefined
			});
			const result = await executor.execute(requestFor(source, compilerPath), {
				write: () => undefined,
				setPhase: () => undefined
			});
			assert.strictEqual(result.status, 'runner-error');
			assert.match(result.message ?? '', /injected program launch failure/);
			assert.strictEqual(result.publishedExecutable, true);
			assert.strictEqual(result.executableRemoved, false);
			assert.strictEqual(fs.existsSync(source.executablePath), true);
			const finalized = finalizePublishedExecutable(result, source.executablePath);
			assert.strictEqual(finalized.executableRemoved, true);
			assert.strictEqual(finalized.cleanupFailed, false);
			assert.strictEqual(fs.existsSync(source.executablePath), false);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('treats a zero compiler exit without an executable as an executable creation error', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-missing-output-'));
		try {
			const compilerPath = path.join(root, 'g++.exe');
			const sourcePath = path.join(root, 'main.cpp');
			fs.writeFileSync(compilerPath, 'fake');
			fs.writeFileSync(sourcePath, 'int main() {}');
			const fakeSpawn = ((_file: string) => {
				const child = new FakeChild();
				process.nextTick(() => {
					child.emit('spawn');
					child.close(0);
				});
				return child as unknown as ChildProcessWithoutNullStreams;
			}) as typeof spawn;
			const executor = new RunnerExecutor(path.join(root, 'sessions'), {
				spawn: fakeSpawn,
				terminate: async () => undefined
			});
			const result = await executor.execute(requestFor(sourceAt(sourcePath), compilerPath), {
				write: () => undefined,
				setPhase: () => undefined
			});
			assert.strictEqual(result.status, 'executable-creation-error');
			assert.strictEqual(result.exitCode, 1);
			assert.match(result.message ?? '', /did not produce an executable/);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('does not announce running when cancellation wins before program spawn', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-runner-spawn-cancel-'));
		try {
			const compilerPath = path.join(root, 'g++.exe');
			const sourcePath = path.join(root, 'main.cpp');
			fs.writeFileSync(compilerPath, 'fake');
			fs.writeFileSync(sourcePath, 'int main() {}');
			let programChild!: FakeChild;
			let programCreated!: () => void;
			const reachedProgramCreation = new Promise<void>(resolve => programCreated = resolve);
			const fakeSpawn = ((_file: string, arguments_: readonly string[] = []) => {
				const child = new FakeChild();
				if (arguments_.length > 0) {
					process.nextTick(() => {
						child.emit('spawn');
						const outputPath = arguments_[arguments_.indexOf('-o') + 1];
						fs.writeFileSync(outputPath, 'fake executable');
						child.close(0);
					});
				} else {
					programChild = child;
					process.nextTick(programCreated);
				}
				return child as unknown as ChildProcessWithoutNullStreams;
			}) as typeof spawn;
			const executor = new RunnerExecutor(path.join(root, 'sessions'), {
				spawn: fakeSpawn,
				terminate: async () => undefined
			});
			const phases: string[] = [];
			const execution = executor.execute(requestFor(sourceAt(sourcePath), compilerPath), {
				write: () => undefined,
				setPhase: phase => phases.push(phase)
			});
			await reachedProgramCreation;
			await executor.cancel();
			programChild.emit('spawn');
			programChild.close(1);
			const result = await execution;
			assert.strictEqual(result.status, 'cancelled');
			assert.strictEqual(result.executableRemoved, false);
			assert.strictEqual(fs.readFileSync(sourceAt(sourcePath).executablePath, 'utf8'), 'fake executable');
			assert.deepStrictEqual(phases, ['compiling']);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});

class FakeChild extends EventEmitter {
	readonly stdin = new PassThrough();
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	readonly pid = 424242;
	exitCode: number | null = null;

	close(exitCode: number): void {
		this.exitCode = exitCode;
		this.stdout.end();
		this.stderr.end();
		this.emit('close', exitCode);
	}
}

function sourceAt(filePath: string): BeCoderSource {
	return {
		path: filePath,
		name: path.basename(filePath),
		directory: path.dirname(filePath),
		executablePath: path.join(path.dirname(filePath), `${path.basename(filePath, path.extname(filePath))}.exe`),
		language: 'cpp'
	};
}

function requestFor(source: BeCoderSource, compilerPath: string, runnerSettings = settings) {
	return {
		source,
		compilerPath,
		settings: runnerSettings,
		requestStartedAt: Date.now(),
		preCompileMs: 0,
		panelReadyMs: 0,
		saveMs: 0
	};
}

function executionResult(status: RunnerExecutionResult['status'], publishedExecutable: boolean): RunnerExecutionResult {
	return {
		status,
		publishedExecutable,
		executableRemoved: false,
		cleanupFailed: false,
		timings: {
			panelReadyMs: 0,
			saveMs: 0,
			compilerSpawnMs: 0,
			compileMs: 0,
			cleanupMs: 0,
			totalMs: 0
		}
	};
}

test('direct student signal is retained without a synthetic exit code', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-direct-signal-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const source = sourceAt(path.join(root, 'main.cpp')), compiler = path.join(root, 'g++.exe');
	fs.writeFileSync(source.path, 'captured'); fs.writeFileSync(compiler, 'compiler');
	const events: import('becoder-execution').ExecutionEvent[] = [];
	let spawns = 0;
	const executor = new RunnerExecutor(path.join(root, 'sessions'), { spawn: ((_file: string, args: string[]) => {
		const child = new FakeChild(); const compilation = spawns++ === 0;
		queueMicrotask(() => {
			assert.strictEqual(events.filter(event => event.type === 'input-process-spawned').length, 0);
			child.emit('spawn');
			if (compilation) { fs.writeFileSync(args[args.indexOf('-o') + 1], 'binary'); child.close(0); }
			else { child.stdout.end(); child.stderr.end(); child.emit('close', null, 'SIGTERM'); }
		});
		return child as unknown as ChildProcessWithoutNullStreams;
	}) as typeof spawn });
	const result = await executor.execute(requestFor(source, compiler), { write() {}, setPhase() {}, evidence: { start() {}, event(value) { events.push(value); }, finish() {} } });
	assert.strictEqual(result.status, 'runtime-error'); assert.strictEqual(result.exitCode, 1);
	assert.strictEqual(events.filter(event => event.type === 'input-process-spawned').length, 1);
	const exit = events.find(event => event.type === 'input-finished');
	assert.ok(exit?.type === 'input-finished'); assert.deepStrictEqual(exit.result.exit, { kind: 'signal', signal: 'SIGTERM' });
	assert.strictEqual(exit.result.duration?.basis, 'direct-spawn-to-close');
});
