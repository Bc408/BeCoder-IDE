/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as path from 'path';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { test, TestContext } from 'node:test';
import { runCphInput } from '../src/inputExecution';
import { judgeSample } from '../src/judge';
import type { CreateInputSession, RunnerInputCallbacks, RunnerInputFailure, RunnerInputOutcome, RunnerInputSession, RunnerProgramResult } from '../src/toolchain';

interface TestControl {
	readonly controller: AbortController;
	readonly child: EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; exitCode: number | null };
	readonly close: (code?: number | null, signal?: string | null) => void;
	readonly resume: () => void;
	readonly exit: (program?: RunnerProgramResult) => void;
	readonly fail: (failure?: RunnerInputFailure) => void;
}

function execution(t: TestContext, script: (control: TestControl) => void, options: { timeoutMs?: number; onStarted?: () => void; disposeError?: string; afterKill?: () => void; killFailure?: 'false' | 'throw' } = {}) {
	const controller = new AbortController();
	let callbacks: RunnerInputCallbacks;
	let outcome: RunnerInputOutcome = { stopped: false };
	let closed = false;
	let killed = false;
	let disposed = false;
	const child = Object.assign(new EventEmitter(), {
		stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 424242, exitCode: null as number | null,
		unref() {},
		kill: () => {
			killed = true; options.afterKill?.();
			if (options.killFailure === 'false') { return false; }
			if (options.killFailure === 'throw') { throw new Error('Mock helper stop failed.'); }
			queueMicrotask(() => close(null, 'SIGTERM')); return true;
		}
	});
	const close = (code: number | null = 0, signal: string | null = null) => {
		if (closed) { return; }
		closed = true; child.exitCode = code;
		child.stdout.end(); child.stderr.end(); child.emit('close', code, signal);
	};
	function controls() {
		return {
			controller, child, close,
			resume: () => callbacks.onResumeRequested?.(),
			exit: (program: RunnerProgramResult = { exitCode: 0, runMs: 12.5 }) => { outcome = { ...outcome, program }; callbacks.onProgramExit?.(program); },
			fail: (failure: RunnerInputFailure = { kind: 'protocol', message: 'Bad helper result.' }) => { outcome = { ...outcome, failure }; callbacks.onFailure(failure); }
		};
	}
	const session: RunnerInputSession = {
		launch: { file: 'cph-test-helper', args: ['private-program', 'private-input', 'private-pipe'] },
		armStartupTimeout() {},
		stop() { outcome = { ...outcome, stopped: true }; },
		fail(error) { controls().fail({ kind: 'spawn', message: error.message }); },
		async result() { return outcome; },
		async dispose() { disposed = true; if (options.disposeError) { throw new Error(options.disposeError); } }
	};
	const processApi = require('child_process') as typeof import('child_process');
	const originalSpawn = processApi.spawn;
	t.mock.method(processApi, 'spawn', ((file: string, args: string[], spawnOptions: any) => {
		if (file !== session.launch.file) { return originalSpawn(file, args, spawnOptions); }
		assert.deepStrictEqual(args, ['private-program', 'private-input', 'private-pipe']);
		assert.strictEqual(spawnOptions.shell, false);
		assert.strictEqual(spawnOptions.stdio, 'pipe');
		queueMicrotask(() => script(controls()));
		return child;
	}) as typeof processApi.spawn);
	const createInputSession: CreateInputSession = async (_request, value) => { callbacks = value; return session; };
	const run = runCphInput({ createInputSession, executable: 'private-program', inputPath: 'private-input', cwd: '.', env: {}, timeoutMs: options.timeoutMs ?? 500, signal: controller.signal, onStarted: options.onStarted ?? (() => {}) });
	return { run, controller, controls, killed: () => killed, disposed: () => disposed };
}

for (const cancel of [false, true]) {
	test('stop precedence and late exit preserve the first frozen clock' + (cancel ? ' with cancellation' : ''), async t => {
		const item = execution(t, control => { control.resume(); }, {
			timeoutMs: 10,
			afterKill: () => {
				const control = item.controls();
				control.child.stdout.write(Buffer.alloc(16 * 1024 * 1024 + 1));
				if (cancel) { control.controller.abort(); }
				control.exit({ exitCode: 0, runMs: 9999 });
			}
		});
		const result = await item.run;
		assert.deepStrictEqual([result.cancelled, result.timedOut, result.outputLimitExceeded], [cancel, true, true]);
		assert.strictEqual(result.durationBasis, 'observed-resume-to-first-stop');
		assert.ok(result.durationMs !== undefined && result.durationMs < 9999);
		assert.deepStrictEqual(result.programResult, { exitCode: 0, runMs: 9999 });
		assert.strictEqual(judgeSample('', result), cancel ? 'cancelled' : 'output-limit');
	});
}

for (const first of ['timeout', 'output'] as const) {
	test('stop precedence and late exit preserve the first frozen clock: cancellation plus ' + first, async t => {
		const item = execution(t, control => { control.resume(); if (first === 'output') { control.child.stdout.write(Buffer.alloc(16 * 1024 * 1024 + 1)); } }, {
			timeoutMs: first === 'timeout' ? 10 : 1000,
			afterKill: () => { const control = item.controls(); control.controller.abort(); control.exit({ exitCode: 0, runMs: 9999 }); }
		});
		const result = await item.run;
		assert.deepStrictEqual([result.cancelled, result.timedOut, result.outputLimitExceeded], [true, first === 'timeout', first === 'output']);
		assert.strictEqual(result.durationBasis, 'observed-resume-to-first-stop');
		assert.ok(result.durationMs !== undefined && result.durationMs < 9999);
		assert.deepStrictEqual(result.programResult, { exitCode: 0, runMs: 9999 }); assert.strictEqual(judgeSample('', result), 'cancelled');
	});
}

test('student duration uses helper runMs and preserves separate stdout and stderr', async t => {
	const item = execution(t, control => { control.resume(); control.child.stdout.write('42'); control.child.stderr.write('debug'); control.exit(); control.close(); });
	const result = await item.run;
	assert.strictEqual(result.durationMs, 12.5);
	assert.strictEqual(result.durationBasis, 'helper-resume-to-exit');
	assert.deepStrictEqual(result.programResult, { exitCode: 0, runMs: 12.5 });
	assert.strictEqual(result.stdout, '42'); assert.strictEqual(result.stderr, 'debug');
	assert.strictEqual(result.exitCode, 0); assert.strictEqual(result.started, true);
	assert.strictEqual(item.disposed(), true);
});

test('old helper result without runMs uses observed monotonic duration', async t => {
	const item = execution(t, control => { control.resume(); control.exit({ exitCode: 0 }); control.close(); });
	const result = await item.run;
	assert.strictEqual(result.durationBasis, 'observed-resume-to-exit');
	assert.ok(result.durationMs !== undefined && result.durationMs >= 0);
	assert.strictEqual(result.programResult?.runMs, undefined);
});

test('cancellation before resume has no student duration or completed result', async t => {
	const item = execution(t, control => control.controller.abort());
	const result = await item.run;
	assert.strictEqual(result.cancelled, true); assert.strictEqual(result.started, false);
	assert.strictEqual(result.durationMs, undefined); assert.strictEqual(result.durationBasis, undefined);
	assert.strictEqual(result.exitCode, null); assert.strictEqual(item.killed(), true);
});

test('accepted exit immediately stops student clock before delayed helper close', async t => {
	const item = execution(t, control => { control.resume(); control.exit(); setTimeout(control.close, 100); }, { timeoutMs: 20 });
	const result = await item.run;
	assert.strictEqual(result.timedOut, false); assert.strictEqual(item.killed(), false);
	assert.strictEqual(result.durationMs, 12.5); assert.strictEqual(judgeSample('', result), 'passed');
});

test('accepted exit is not overwritten by cancellation during output collection', async t => {
	const item = execution(t, control => { control.resume(); control.exit(); control.controller.abort(); control.child.stdout.write('late'); control.close(); });
	const result = await item.run;
	assert.strictEqual(result.cancelled, false); assert.strictEqual(result.stdout, 'late');
	assert.strictEqual(result.durationBasis, 'helper-resume-to-exit'); assert.strictEqual(judgeSample('late', result), 'passed');
});

test('cancellation before exit keeps observed duration when late helper facts arrive', async t => {
	const item = execution(t, control => { control.resume(); control.controller.abort(); control.exit({ exitCode: 0, runMs: 98765 }); });
	const result = await item.run;
	assert.strictEqual(result.cancelled, true); assert.strictEqual(result.durationBasis, 'observed-resume-to-first-stop');
	assert.notStrictEqual(result.durationMs, 98765); assert.strictEqual(result.programResult?.runMs, 98765);
	assert.strictEqual(judgeSample('', result), 'cancelled');
});

test('sample timeout remains distinct from late successful helper exit', async t => {
	let exit: (() => void) | undefined;
	const item = execution(t, control => { exit = () => control.exit(); control.resume(); }, { timeoutMs: 10, afterKill: () => exit?.() });
	const result = await item.run;
	assert.strictEqual(result.timedOut, true); assert.strictEqual(result.cancelled, false);
	assert.strictEqual(result.durationBasis, 'observed-resume-to-first-stop'); assert.strictEqual(judgeSample('', result), 'time-limit');
});

test('startup failure does not become a student time limit or cancellation', async t => {
	const item = execution(t, control => control.fail({ kind: 'startup-timeout', message: 'Helper startup timed out.' }));
	const result = await item.run;
	assert.strictEqual(result.timedOut, false); assert.strictEqual(result.cancelled, false);
	assert.strictEqual(result.durationMs, undefined); assert.strictEqual(result.executionError?.kind, 'startup-timeout');
	assert.strictEqual(judgeSample('', result), 'runtime-error'); assert.strictEqual(item.killed(), true);
});

test('helper zero exit cannot substitute for a missing program result', async t => {
	const item = execution(t, control => { control.resume(); control.close(0); });
	const result = await item.run;
	assert.strictEqual(result.exitCode, null); assert.ok(result.executionError);
	assert.strictEqual(judgeSample('', result), 'runtime-error');
});

test('protocol failure after exit retains program facts and prevents passing', async t => {
	const item = execution(t, control => { control.resume(); control.exit(); control.fail(); });
	const result = await item.run;
	assert.strictEqual(result.exitCode, 0); assert.deepStrictEqual(result.programResult, { exitCode: 0, runMs: 12.5 });
	assert.strictEqual(result.durationBasis, 'helper-resume-to-exit'); assert.strictEqual(result.executionError?.kind, 'protocol');
	assert.strictEqual(result.cancelled, false); assert.strictEqual(judgeSample('', result), 'runtime-error');
});

test('output after accepted exit is still capped independently for each stream', async t => {
	const item = execution(t, control => { control.resume(); control.exit(); control.child.stdout.write(Buffer.alloc(16 * 1024 * 1024 + 1, 'a')); control.child.stderr.write('debug'); });
	const result = await item.run;
	assert.strictEqual(result.outputLimitExceeded, true); assert.strictEqual(result.stdout.length, 16 * 1024 * 1024);
	assert.strictEqual(result.stderr, 'debug'); assert.strictEqual(result.timedOut, false);
	assert.strictEqual(judgeSample('', result), 'output-limit');
});

test('helper that hangs after exit receives a separate cleanup deadline', { timeout: 5000 }, async t => {
	const item = execution(t, control => { control.resume(); control.exit(); }, { timeoutMs: 10 });
	const result = await item.run;
	assert.strictEqual(result.timedOut, false); assert.strictEqual(result.cancelled, false);
	assert.strictEqual(result.exitCode, 0); assert.strictEqual(result.durationMs, 12.5);
	assert.ok(result.cleanupError); assert.strictEqual(judgeSample('', result), 'runtime-error');
	assert.strictEqual(item.killed(), true);
});

test('dispose rejection remains visible without losing completed student facts', async t => {
	const item = execution(t, control => { control.resume(); control.exit(); control.close(); }, { disposeError: 'Session release failed.' });
	const result = await item.run;
	assert.strictEqual(result.exitCode, 0); assert.strictEqual(result.durationMs, 12.5);
	assert.match(result.cleanupError ?? '', /Session release failed/);
	assert.strictEqual(judgeSample('', result), 'runtime-error');
});

for (const killFailure of ['false', 'throw'] as const) {
	test(`helper stop ${killFailure} does not leave cancellation pending forever`, { timeout: 5000 }, async t => {
		const item = execution(t, control => { control.resume(); control.controller.abort(); }, { killFailure });
		t.after(() => item.controls().close());
		let deadline: NodeJS.Timeout | undefined;
		const result = await Promise.race([item.run, new Promise<undefined>(resolve => { deadline = setTimeout(() => resolve(undefined), 1500); })]);
		clearTimeout(deadline);
		assert.ok(result, 'Execution remained pending after its cleanup deadline.');
		assert.strictEqual(result.cancelled, true); assert.strictEqual(result.durationBasis, 'observed-resume-to-first-stop');
		assert.ok(result.cleanupError); assert.strictEqual(item.disposed(), true);
		assert.strictEqual(judgeSample('', result), 'cancelled');
		assert.strictEqual(item.controls().child.stdout.destroyed, true);
		const stale = item.controls();
		const next = execution(t, control => { stale.resume(); stale.exit({ exitCode: 55, runMs: 99 }); stale.fail(); control.resume(); control.exit({ exitCode: 0, runMs: 1 }); control.close(); });
		const nextResult = await next.run;
		assert.strictEqual(nextResult.exitCode, 0); assert.strictEqual(nextResult.durationMs, 1);
		assert.strictEqual(nextResult.executionError, undefined); assert.strictEqual(nextResult.cancelled, false);
	});
}

test('failed helper stop preserves protocol failure and completed facts without aborting the batch', { timeout: 5000 }, async t => {
	const item = execution(t, control => { control.resume(); control.exit(); control.fail(); }, { killFailure: 'false' });
	t.after(() => item.controls().close());
	const result = await item.run;
	assert.strictEqual(item.controller.signal.aborted, false); assert.strictEqual(result.cancelled, false);
	assert.strictEqual(result.durationMs, 12.5); assert.strictEqual(result.durationBasis, 'helper-resume-to-exit');
	assert.strictEqual(result.exitCode, 0); assert.strictEqual(result.executionError?.kind, 'protocol');
	assert.ok(result.cleanupError); assert.strictEqual(judgeSample('', result), 'runtime-error');
});

test('old session callbacks cannot publish into a subsequent execution', async t => {
	let starts = 0;
	const first = execution(t, control => { control.resume(); control.exit(); control.close(); }, { onStarted: () => starts++ });
	await first.run;
	const stale = first.controls();
	const second = execution(t, control => { stale.resume(); stale.fail(); stale.exit({ exitCode: 55, runMs: 99 }); control.resume(); control.exit({ exitCode: 0, runMs: 1 }); control.close(); });
	const result = await second.run;
	assert.strictEqual(starts, 1); assert.strictEqual(result.exitCode, 0); assert.strictEqual(result.durationMs, 1);
	assert.strictEqual(result.executionError, undefined);
});

test('factory listen rejection retains cleanup diagnosis after its initial failure callback', async () => {
	const result = await runCphInput({ executable: 'program', inputPath: 'input', cwd: '.', env: {}, timeoutMs: 1000,
		signal: new AbortController().signal, onStarted() { assert.fail('A listen failure cannot resume a program.'); },
		createInputSession: async (_request, callbacks) => {
			callbacks.onFailure({ kind: 'listen', message: 'Control listen failed.' });
			throw new Error('Control listen failed.\nControl release failed.');
		} });
	assert.strictEqual(result.executionError?.kind, 'listen'); assert.strictEqual(result.executionError?.message, 'Control listen failed.');
	assert.match(result.launchError ?? '', /Control release failed/); assert.strictEqual(result.durationMs, undefined);
	assert.strictEqual(judgeSample('', result), 'runtime-error');
});

for (const phase of ['before-ready', 'preparing', 'resumed'] as const) {
	test(`shared control ${phase} cancellation preserves actual G byte boundary`, { timeout: 5000 }, async t => {
		const { createConnection } = await import('net');
		const runnerTestRoot = path.resolve(process.env.BECODER_RUNNER_TEST_ROOT ?? 'extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/src');
		const { createRunnerInputSession } = require(path.join(runnerTestRoot, 'runnerInputControl.js'));
		const controller = new AbortController();
		let bytes = '', starts = 0;
		let socket: import('net').Socket | undefined;
		const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 424242, exitCode: null,
			kill: () => { setTimeout(() => { socket?.destroy(); child.stdout.end(); child.stderr.end(); child.emit('close', null, null); }, 10); return true; } });
		const processApi = require('child_process') as typeof import('child_process');
		t.mock.method(processApi, 'spawn', (() => {
			queueMicrotask(() => {
				if (phase === 'before-ready') { controller.abort(); return; }
				socket = createConnection((session!.launch.args as string[])[2]);
				socket.on('error', () => {});
				socket.on('data', value => { bytes += value.toString(); });
				socket.on('connect', () => socket!.write(JSON.stringify({ type: 'started', pid: 424242 }) + '\n'));
			});
			return child;
		}) as unknown as typeof processApi.spawn);
		let session: RunnerInputSession | undefined;
		t.after(() => socket?.destroy());
		const createInputSession: CreateInputSession = async (request, callbacks) => {
			session = await createRunnerInputSession('controlled-helper', request, { ...callbacks, beforeResume: () => { if (phase === 'preparing') { controller.abort(); } } });
			return session!;
		};
		const result = await runCphInput({ createInputSession, executable: 'program', inputPath: 'input', cwd: '.', env: {}, timeoutMs: 1000, signal: controller.signal,
			onStarted: () => { starts++; controller.abort(); } });
		assert.strictEqual(result.cancelled, true);
		assert.strictEqual(bytes, phase === 'resumed' ? 'G' : '');
		assert.strictEqual(starts, phase === 'resumed' ? 1 : 0);
		assert.strictEqual(result.started, phase === 'resumed');
		assert.strictEqual(typeof result.durationMs, phase === 'resumed' ? 'number' : 'undefined');
	});
}

for (const timing of [{ name: 'helper', runMs: 12.5 }, { name: 'zero', runMs: 0 }, { name: 'legacy', runMs: undefined }, { name: 'invalid', runMs: -1 }]) {
	test(`shared control ${timing.name} timing reaches the CPH verdict boundary`, { timeout: 5000 }, async t => {
		const { createConnection } = await import('net');
		const runnerTestRoot = path.resolve(process.env.BECODER_RUNNER_TEST_ROOT ?? 'extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/src');
		const { createRunnerInputSession } = require(path.join(runnerTestRoot, 'runnerInputControl.js'));
		let session: RunnerInputSession | undefined;
		let socket: import('net').Socket | undefined;
		let bytes = '';
		let closed = false;
		const close = () => { if (!closed) { closed = true; child.stdout.end(); child.stderr.end(); child.emit('close', 0, null); } };
		const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 424242, exitCode: null,
			kill: () => { socket?.destroy(); queueMicrotask(close); return true; } });
		const processApi = require('child_process') as typeof import('child_process');
		t.mock.method(processApi, 'spawn', (() => {
			queueMicrotask(() => {
				socket = createConnection(session!.launch.args[2]);
				socket.on('error', () => {});
				socket.on('connect', () => socket!.write(JSON.stringify({ type: 'started', pid: 424242 }) + '\n'));
				socket.on('data', value => {
					bytes += value.toString(); child.stdout.write('42');
					socket!.end(JSON.stringify({ type: 'exit', code: 0, runMs: timing.runMs }) + '\n');
				});
				socket.on('close', close);
			});
			return child;
		}) as unknown as typeof processApi.spawn);
		t.after(() => socket?.destroy());
		const createInputSession: CreateInputSession = async (request, callbacks) => { session = await createRunnerInputSession('controlled-helper', request, callbacks); return session!; };
		const result = await runCphInput({ createInputSession, executable: 'program', inputPath: 'input', cwd: '.', env: {}, timeoutMs: 1000, signal: new AbortController().signal, onStarted() {} });
		assert.strictEqual(bytes, 'G'); assert.strictEqual(result.cancelled, false);
		if (timing.name === 'invalid') {
			assert.strictEqual(judgeSample('42', result), 'runtime-error'); assert.strictEqual(result.executionError?.kind, 'protocol'); assert.strictEqual(result.programResult, undefined);
		} else {
			assert.strictEqual(judgeSample('42', result), 'passed'); assert.strictEqual(result.durationBasis, timing.runMs !== undefined ? 'helper-resume-to-exit' : 'observed-resume-to-exit');
			if (timing.runMs !== undefined) { assert.strictEqual(result.durationMs, timing.runMs); }
			else { assert.ok(result.durationMs !== undefined && result.durationMs >= 0); }
		}
	});
}
