/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { test, TestContext } from 'node:test';
import { CphExecutor } from '../src/execution';
import type { ImportedProblem } from '../src/problem';
import type { RunnerInputCallbacks, RunnerInputOutcome, RunnerInputSession } from '../src/toolchain';

const runnerTestRoot = path.resolve('extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/src');
const { BeaconEvidence } = require(path.join(runnerTestRoot, 'beaconEvidence.js'));
const { captureCompilationSource } = require(path.join(runnerTestRoot, 'compilationSnapshot.js'));

const problem: ImportedProblem = {
	name: 'boundaries', group: 'local', url: 'https://example.com/problem', timeLimit: 1000, memoryLimit: 256,
	interactive: false, tests: [{ input: '21', output: '42' }, { input: '22', output: '44' }],
	batch: { id: 'boundaries', size: 1 }, input: { type: 'stdin' }, output: { type: 'stdout' }, testType: 'single'
};

function setup(t: TestContext, options: { cancelBeforeChecker?: boolean; cancelDuringChecker?: boolean; unclosed?: boolean; cancelBeforeResume?: boolean; resumeFailureIndex?: number; disposeError?: string; stopError?: string; protocolError?: string; compilerFailure?: 'throw' | 'error'; pythonCommand?: string; observer?: import('../src/toolchain').RuntimeEvidence; publish?: (input: any) => Promise<void> } = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cph-boundaries-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const source = path.join(root, 'main.cpp'); fs.writeFileSync(source, 'int main() {}');
	const events: { type: string }[] = [];
	const spawns: { file: string; args: readonly string[] }[] = [];
	const children: EventEmitter[] = [];
	const late: (() => void)[] = [];
	let checkerStarts = 0;
	let sessionCount = 0;
	let pending: { callbacks: RunnerInputCallbacks; outcome: RunnerInputOutcome; index: number };
	const processApi = require('child_process') as typeof import('child_process');
	const originalSpawn = processApi.spawn;
	t.mock.method(processApi, 'spawn', ((file: string, args: string[], spawnOptions: any) => {
		spawns.push({ file, args });
		if (file === 'missing-boundary-compiler' && options.compilerFailure === 'throw') { throw new Error('Compiler spawn threw.'); }
		if (file !== 'cph-boundary-helper') { return originalSpawn(file, args, spawnOptions); }
		const current = pending;
		const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 424242, exitCode: null,
			unref() {}, kill: () => false });
		children.push(child);
		late.push(() => { current.callbacks.onProgramExit?.({ exitCode: 99, runMs: 9999 }); current.callbacks.onFailure({ kind: 'protocol', message: 'stale protocol' }); child.stdout.emit('data', Buffer.from('stale output')); child.emit('close', 99, null); });
		queueMicrotask(() => {
			if (options.cancelBeforeResume) { executor.cancel(); }
			else {
				current.callbacks.onResumeRequested?.();
				if (options.resumeFailureIndex === current.index) {
					const failure = { kind: 'helper' as const, stage: 'resume', code: 5, message: 'Student resume failed (Windows error 5).' };
					current.outcome = { ...current.outcome, failure }; current.callbacks.onFailure(failure);
				} else {
					child.stdout.write('42');
					const program = { exitCode: 0, runMs: 12.5 };
					current.outcome = { ...current.outcome, program }; current.callbacks.onProgramExit?.(program);
				}
			}
			if (options.protocolError) { current.callbacks.onFailure({ kind: 'protocol', message: options.protocolError }); }
			if (options.unclosed) { current.callbacks.onFailure({ kind: 'protocol', message: 'Protocol failed.' }); }
			else { child.stdout.end(); child.stderr.end(); child.emit('close', 0, null); }
		});
		return child;
	}) as unknown as typeof processApi.spawn);
	t.after(() => { for (const child of children) { child.emit('close', 0, null); } });
	let finished: any, record: any, capture: any;
	const failures: unknown[] = [], captures: any[] = [], collectors: any[] = [];
	const executor = new CphExecutor({ dataRoot: path.join(root, 'sessions'),
		prepareCompilation: async (_source, output, directory) => ({ sourceSnapshot: await captureCompilationSource(_source, directory), compiler: options.compilerFailure ? 'missing-boundary-compiler' : process.execPath,
			args: ['-e', 'require("fs").writeFileSync(process.argv[1], "executable")', output],
			environment: { ...process.env, TEMP: directory, USERPROFILE: directory, LOCALAPPDATA: directory, APPDATA: directory } as Record<string, string> }),
		createInputSession: async (_request, callbacks) => {
			const current = { callbacks, outcome: { stopped: false } as RunnerInputOutcome, index: sessionCount++ }; pending = current;
			const session: RunnerInputSession = { launch: { file: 'cph-boundary-helper', args: [] }, armStartupTimeout() {},
				stop() { current.outcome = { ...current.outcome, stopped: true }; if (options.stopError) { throw new Error(options.stopError); } }, fail(error) { callbacks.onFailure({ kind: 'spawn', message: error.message }); },
				async result() { return current.outcome; }, async dispose() { if (options.disposeError) { throw new Error(options.disposeError); } } };
			return session;
		},
		onCheckerStarted: () => { checkerStarts++; if (options.cancelDuringChecker) { executor.cancel(); } }, preferences: () => ({ timeOut: 1000, ignoreSTDERROR: true, pythonCommand: options.pythonCommand ?? process.execPath }),
		evidence: () => {
			if (options.observer) { return options.observer; }
			const collector = new BeaconEvidence('activity', 'cph', async (_operation: string, input: any) => { capture = input; record = input.record; captures.push(input); await options.publish?.(input); }, (error: unknown) => failures.push(error));
			collectors.push(collector);
			return { start(snapshot, metadata) { collector.start(snapshot, metadata); }, event(value) {
			collector.event(value);
			const event = value as { readonly type?: unknown } | null;
			if (event && typeof event === 'object' && typeof event.type === 'string') {
				events.push({ type: event.type });
				if (options.cancelBeforeChecker && event.type === 'input-finished') { executor.cancel(); }
			}
		}, async finish(value) { finished = value; await collector.finish(value); } };
		}
	});
	t.after(() => executor.dispose());
	return { root, source, executor, events, spawns, late, captures, collectors, record: () => record, capture: () => capture, failures, sessionCount: () => sessionCount, checkerStarts: () => checkerStarts, finished: () => finished };
}

for (const exists of [true, false]) {
	test(`checker cancellation before launch avoids ${exists ? 'existing' : 'missing'} checker side effects`, async t => {
		const item = setup(t, { cancelBeforeChecker: true });
		const checker = path.join(item.root, 'PRIVATE_CANCEL_CHECKER.js');
		if (exists) { fs.writeFileSync(checker, 'process.exit(0);'); }
		let checkerStats = 0, outputWrites = 0;
		const fsApi = require('fs') as typeof import('fs');
		const originalStat = fsApi.statSync, originalWrite = fsApi.writeFileSync;
		t.mock.method(fsApi, 'statSync', ((filename: fs.PathLike, options?: fs.StatSyncOptions) => { if (filename === checker) { checkerStats++; } return originalStat(filename, options); }) as typeof fsApi.statSync);
		t.mock.method(fsApi, 'writeFileSync', (filename: fs.PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView, options?: fs.WriteFileOptions) => { if (typeof filename === 'string' && path.basename(filename) === 'output') { outputWrites++; } return originalWrite(filename, data, options); });
		const result = await item.executor.judge({ ...problem, customCheckerPath: checker }, item.source);
		assert.strictEqual(result.samples.length, 1); assert.strictEqual(result.samples[0].verdict, 'cancelled');
		assert.strictEqual(result.samples[0].result.exitCode, 0); assert.strictEqual(result.samples[0].result.durationMs, 12.5);
		assert.strictEqual(result.samples[0].checkerRun, undefined);
		assert.strictEqual(checkerStats, 0); assert.strictEqual(outputWrites, 0); assert.strictEqual(item.checkerStarts(), 0);
		assert.strictEqual(item.spawns.some(spawn => spawn.args[0] === checker), false); assert.strictEqual(item.sessionCount(), 1);
		assert.match(item.record().runs[0].error, /Checker cancelled\./);
		assert.strictEqual(JSON.stringify(item.capture()).includes('PRIVATE_CANCEL_CHECKER'), false);
	});
}

test('unconfirmed helper termination stops the batch and retains its private directory', { timeout: 5000 }, async t => {
	const item = setup(t, { unclosed: true });
	const result = await item.executor.judge(problem, item.source);
	assert.strictEqual(result.samples.length, 1); assert.strictEqual(item.sessionCount(), 1);
	assert.strictEqual(result.samples[0].result.cancelled, false); assert.strictEqual(result.samples[0].verdict, 'runtime-error');
	assert.strictEqual(result.samples[0].result.terminationUnconfirmed, true);
	const retained = fs.readdirSync(path.join(item.root, 'sessions'));
	assert.strictEqual(retained.length, 1);
	assert.match(result.error ?? '', new RegExp(retained[0]));
	assert.strictEqual(item.finished().status, 'failed');
});

test('known resume rejection in the second input preserves the completed first input', async t => {
	const item = setup(t, { resumeFailureIndex: 1 });
	const result = await item.executor.judge(problem, item.source);
	assert.strictEqual(result.samples.length, 2); assert.strictEqual(result.samples[1].verdict, 'runtime-error');
	assert.strictEqual(item.captures.length, 1); assert.deepStrictEqual(item.failures, []);
	assert.deepStrictEqual([item.record().runs[0].status, item.record().runs[0].exitCode, item.record().runs[0].durationMs, item.record().runs[0].check], ['completed', 0, 12.5, 'passed']);
	const rejected = item.record().runs[1];
	assert.deepStrictEqual([rejected.status, rejected.exitCode, rejected.signal, rejected.durationMs], ['start-failed', undefined, undefined, undefined]);
	assert.match(rejected.error, /Student resume failed/);
});

test('unconfirmed termination retains independent input cleanup failures', { timeout: 5000 }, async t => {
	const item = setup(t, { unclosed: true, disposeError: 'Independent dispose failure.' });
	const result = await item.executor.judge(problem, item.source);
	assert.strictEqual(result.samples[0].result.terminationUnconfirmed, true);
	assert.strictEqual(result.samples[0].verdict, 'runtime-error');
	assert.deepStrictEqual([item.record().runs[0].status, item.record().runs[0].exitCode, item.record().runs[0].durationMs], ['completed', 0, 12.5]);
	assert.match(item.record().runs[0].error, /termination unconfirmed/);
	assert.match(item.record().runs[0].error, /Independent dispose failure/);
	assert.match(item.record().runs[0].error, /Helper did not finish/);
});

test('session directory cleanup failure retains completed samples and a visible diagnostic', async t => {
	const item = setup(t);
	const fsApi = require('fs') as typeof import('fs');
	const originalRemove = fsApi.rmSync;
	t.mock.method(fsApi, 'rmSync', ((filename: fs.PathLike, options: fs.RmOptions) => {
		if (typeof filename === 'string' && filename.startsWith(path.join(item.root, 'sessions') + path.sep)) { throw Object.assign(new Error('EBUSY: session directory is busy.'), { code: 'EBUSY' }); }
		return originalRemove(filename, options);
	}) as typeof fsApi.rmSync);
	const result = await item.executor.judge(problem, item.source);
	assert.strictEqual(result.samples.length, 2); assert.strictEqual(result.samples[0].verdict, 'passed');
	assert.match(result.error ?? '', /EBUSY/);
	assert.match(JSON.stringify(item.finished().cleanup), /EBUSY/);
});

test('cancellation before resume preserves not-run semantics and exposes stop and disposal failures', async t => {
	const item = setup(t, { cancelBeforeResume: true, stopError: 'Control stop failed.', disposeError: 'Control release failed.' });
	const result = await item.executor.judge(problem, item.source);
	assert.strictEqual(result.samples.length, 0); assert.strictEqual(item.sessionCount(), 1);
	assert.strictEqual(item.events.some(event => event.type === 'input-resume-requested' || event.type === 'input-checked'), false);
	assert.match(result.error ?? '', /Control stop failed/);
	assert.match(result.error ?? '', /Control release failed/);
	assert.strictEqual(item.finished().status, 'cancelled'); assert.match(item.record().runs[0].error, /Control release failed/);
	assert.deepStrictEqual([item.record().runs[0].status, item.record().runs[0].skipReason, item.record().runs[0].durationMs], ['not-run', 'cancelled', undefined]);
});

test('completed student facts survive protocol and disposal failure', async t => {
	const item = setup(t, { protocolError: 'Protocol failed after exit.', disposeError: 'Dispose failed after exit.' });
	const result = await item.executor.judge(problem, item.source);
	assert.strictEqual(result.samples[0].verdict, 'runtime-error');
	assert.deepStrictEqual([item.record().runs[0].status, item.record().runs[0].exitCode, item.record().runs[0].durationMs], ['completed', 0, 12.5]);
	assert.match(item.record().runs[0].error, /Protocol failed after exit/);
	assert.match(item.record().runs[0].error, /Dispose failed after exit/);
	assert.deepStrictEqual(item.failures, []);
});

test('checker failure plus request cleanup failure retains safe separate evidence', async t => {
	const item = setup(t);
	const checker = path.join(item.root, 'PRIVATE_CHECKER_PATH.py');
	const originalRemove = fs.rmSync;
	t.mock.method(require('fs') as typeof fs, 'rmSync', ((filename: fs.PathLike, options: fs.RmOptions) => {
		if (typeof filename === 'string' && filename.startsWith(path.join(item.root, 'sessions') + path.sep)) { throw new Error('EBUSY cleanup'); }
		return originalRemove(filename, options);
	}) as typeof fs.rmSync);
	await assert.rejects(item.executor.judge({ ...problem, customCheckerPath: checker }, item.source), /PRIVATE_CHECKER_PATH/);
	const record = item.record();
	assert.deepStrictEqual([record.runs[0].status, record.runs[0].exitCode, record.runs[0].durationMs, record.runs[0].check], ['completed', 0, 12.5, undefined]);
	assert.match(record.runs[0].error, /Checker configuration failed./);
	assert.match(record.error, /EBUSY cleanup/);
	assert.strictEqual(JSON.stringify(item.capture()).includes('PRIVATE_CHECKER_PATH'), false);
});

for (const failure of ['throw', 'error'] as const) {
	test('compile launch failure closes facts without invented zero: ' + failure, async t => {
		const item = setup(t, { compilerFailure: failure });
		if (failure === 'throw') { await assert.rejects(item.executor.judge(problem, item.source), /Compiler spawn threw/); }
		else { assert.ok((await item.executor.judge(problem, item.source)).compile.launchError); }
		assert.deepStrictEqual(item.failures, []);
		assert.strictEqual(item.events.filter(event => event.type === 'compiled').length, 1);
		assert.strictEqual(item.record().compile.status, 'start-failed');
		assert.strictEqual(item.record().compile.durationMs, undefined);
		assert.strictEqual(item.record().compile.exitCode, undefined);
		assert.strictEqual(item.record().runs[0].status, 'not-run');
	});
}

for (const mode of ['missing-python', 'checker-logs', 'checker-cancel'] as const) {
	test('checker private sentinels never enter any persisted field: ' + mode, async t => {
		const item = setup(t, { pythonCommand: mode === 'missing-python' ? 'PRIVATE_PYTHON_COMMAND' : process.execPath, cancelDuringChecker: mode === 'checker-cancel' });
		const checker = path.join(item.root, 'PRIVATE_CHECKER_SCRIPT.js');
		fs.writeFileSync(checker, 'process.stderr.write("PRIVATE_CHECKER_LOG");process.exit(7)');
		const result = await item.executor.judge({ ...problem, customCheckerPath: checker }, item.source);
		assert.strictEqual(result.samples[0].verdict, mode === 'missing-python' ? 'runtime-error' : mode === 'checker-cancel' ? 'cancelled' : 'wrong-answer');
		const payload = JSON.stringify(item.capture());
		for (const sentinel of ['PRIVATE_PYTHON_COMMAND', 'PRIVATE_CHECKER_SCRIPT', 'PRIVATE_CHECKER_LOG']) { assert.strictEqual(payload.includes(sentinel), false); }
		if (mode === 'missing-python') { assert.match(item.record().runs[0].error, /Checker execution failed/); }
		else if (mode === 'checker-cancel') { assert.match(item.record().runs[0].error, /Checker cancelled\./); }
		else { assert.match(result.samples[0].checkerRun!.stderr, /PRIVATE_CHECKER_LOG/); }
	});
}

for (const failure of ['start', 'event', 'finish', 'promise-like'] as const) {
	for (const cancel of [false, true]) {
	test('CPH observer failures cannot control execution retirement: ' + failure + (cancel ? ' cancelled' : ''), async t => {
		const calls = { start: 0, event: 0, finish: 0 };
		const item = setup(t, { cancelBeforeResume: cancel, observer: { start() { calls.start++; if (failure === 'start') { throw new Error('observer'); } }, event() { calls.event++; if (failure === 'event') { throw new Error('observer'); } }, finish() { calls.finish++; if (failure === 'finish') { throw new Error('observer'); } if (failure === 'promise-like') { return { then(resolve, reject) { return Promise.reject<void>(new Error('observer')).then(resolve, reject); } }; } return undefined; } } });
		for (const _attempt of [0, 1]) { const result = await item.executor.judge(problem, item.source); assert.deepStrictEqual(result.samples.map(sample => sample.verdict), cancel ? [] : ['passed', 'wrong-answer']); assert.deepStrictEqual(fs.readdirSync(path.join(item.root, 'sessions')), []); }
		await new Promise(resolve => setImmediate(resolve));
		assert.strictEqual(calls.start, 2); assert.strictEqual(calls.finish, 2); assert.ok(calls.event >= 4);
	});
	}
}

for (const completion of ['resolve', 'reject'] as const) {
	test('CPH pending evidence cannot retain an execution slot or mutate the next action: ' + completion, async t => {
		let settle!: () => void, publications = 0;
		const pending = new Promise<void>((resolve, reject) => { settle = completion === 'resolve' ? resolve : () => reject(new Error('publication failed')); });
		const item = setup(t, { publish: async () => { if (publications++ === 0) { await pending; } } });
		await item.executor.judge(problem, item.source); const first = JSON.stringify(item.captures[0]);
		assert.deepStrictEqual(fs.readdirSync(path.join(item.root, 'sessions')), []);
		const secondRun = item.executor.judge(problem, item.source); item.late[0]();
		const result = await secondRun; const second = JSON.stringify(item.captures[1]);
		assert.deepStrictEqual(result.samples.map(sample => sample.verdict), ['passed', 'wrong-answer']);
		for (const collector of item.collectors) { collector.event({ type: 'stream', phase: 'running', index: 0, stream: 'stdout', text: 'late' }); void collector.finish({ status: 'completed', diagnostics: [], cleanup: [] }); }
		settle(); await new Promise(resolve => setImmediate(resolve));
		assert.strictEqual(item.captures.length, 2); assert.strictEqual(JSON.stringify(item.captures[0]), first); assert.strictEqual(JSON.stringify(item.captures[1]), second);
		assert.strictEqual(item.failures.length, completion === 'reject' ? 1 : 0); assert.deepStrictEqual(fs.readdirSync(path.join(item.root, 'sessions')), []);
	});
}
