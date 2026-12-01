/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { test, TestContext } from 'node:test';
import type { ExecutionObserver } from 'becoder-execution';
import { BeaconEvidence } from '../src/beaconEvidence';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import type { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import { RunnerExecutor } from '../src/runnerProcess';
import { runNotebookProgramGroup } from '../src/notebookProcess';

const snapshot = { originalPath: 'C:\\project\\main.cpp', canonicalPath: 'C:\\project\\main.cpp', path: 'C:\\private\\main.cpp', capturedAt: 1, bytesBase64: Buffer.from('int main(){}').toString('base64'), byteLength: 12, sha256: 'captured-hash' };


const stop = { cancelled: false, timedOut: false, outputLimitExceeded: false };
const finished = (status: import('becoder-execution').ExecutionFinish['status'] = 'completed'): import('becoder-execution').ExecutionFinish => ({ status, diagnostics: [], cleanup: [] });
function metadata(source: import('becoder-execution').ExecutionStart['source'] = 'runner'): import('becoder-execution').ExecutionStart {
	const common = { compiler: 'GCC', args: [] as string[], compilerCwd: 'C:/project', runtimeCwd: 'C:/project', language: 'cpp' as const };
	switch (source) {
		case 'runner': return { ...common, source, operation: 'run', inputs: [{ index: 0, mode: 'interactive', text: null }] };
		case 'cph': return { ...common, source, operation: 'test-one', inputs: [{ index: 0, testCaseNumber: 5, input: '', expectedOutput: '' }] };
		case 'notebook': return { ...common, source, operation: 'run-inputs', cellId: 'code', codeNumber: 2, inputs: [{ index: 0, name: 'empty', text: '', cellNumber: 6 }] };
	}
}
function compiled(evidence: BeaconEvidence, code = 0, ms?: number, error?: string): void {
	evidence.event({ type: 'compiled', result: { status: code === 0 ? 'succeeded' : 'failed', exit: { kind: 'code', code }, stop, ...(ms !== undefined ? { duration: { ms, basis: 'runner-spawn-to-close' } } : {}), diagnostics: error ? [{ scope: { kind: 'batch' }, stage: 'compile-start', message: error }] : [] } });
}
function exited(evidence: BeaconEvidence, index = 0, ms?: number): void {
	evidence.event({ type: 'input-resume-requested', index });
	evidence.event({ type: 'input-finished', index, result: { boundary: 'resume-requested', exit: { kind: 'code', code: 0 }, stop, ...(ms !== undefined ? { duration: { ms, basis: 'helper-resume-to-exit' } } : {}), diagnostics: [], cleanup: [] } });
}
for (const producer of ['runner', 'cph', 'notebook'] as const) {
	test(producer + ' hashes the complete actual program before evidence truncation', async () => {
		let record: any;
		const evidence = new BeaconEvidence('handle', producer, async (_operation, input: any) => { record = input.record; }, error => assert.fail(String(error)));
		const code = '// 😀\r\n' + 'x'.repeat(8192) + '\r\nTAIL';
		const original = { ...snapshot, bytesBase64: Buffer.from(code).toString('base64'), byteLength: Buffer.byteLength(code) };
		evidence.start(original, metadata(producer)); compiled(evidence, 1); await evidence.finish(finished('compile-failed'));
		assert.strictEqual(record.program.codeHash, 'a20dcadf032ef995e7ed1d07ee2a5a39af9855f7294307d29e27b34fab16b021');
		assert.deepStrictEqual(record.program.code, { text: '// 😀\r\n' + 'x'.repeat(8186), truncated: true });
		assert.strictEqual(Buffer.from(original.bytesBase64, 'base64').toString('utf8'), code);
		assert.strictEqual(original.sha256, 'captured-hash');
	});
}
test('program hashes normalize only CRLF and retain all other source differences', async () => {
	const source = '// 中😀\nint main() { return 0; }\n';
	const cases = [
		[source, 'cb0b697d6c2979c00245331c72ee7efcfc44dcb0d312e1ca7feb6ced73e258d7'],
		[source.replace(/\n/g, '\r\n'), 'cb0b697d6c2979c00245331c72ee7efcfc44dcb0d312e1ca7feb6ced73e258d7'],
		[source.replace('return 0', 'return  0'), 'ce727c72257bf912395aa763a440b86e5c0d1a34dcf0db75f40c4df4aba5dc95'],
		[source.replace('// 中😀', '// 中😀 changed'), '0eabdf4d262dcb04da2810c558a271c4bc1ba3efc85c4fe15e1dc2568d882bd9'],
		[source + '\n', '697ee52e4351cbf24c2bcbebf58bb8e6418ae618708e0e481fb5b1dbed918078'],
		[source.replace(/\n/g, '\r'), '0d3c0ef1ec0b1128f8e986372e15d3d5fdd49069918ba1743e6f3f8a4f5c4088'],
		['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855']
	];
	for (const [code, hash] of cases) {
		let record: any;
		const evidence = new BeaconEvidence('handle', 'runner', async (_op, input: any) => { record = input.record; }, error => assert.fail(String(error)));
		evidence.start({ ...snapshot, bytesBase64: Buffer.from(code).toString('base64') }, metadata()); compiled(evidence, 1); await evidence.finish(finished('compile-failed'));
		assert.strictEqual(record.program.codeHash, hash); assert.strictEqual(record.program.code, code);
	}
});
test('Notebook legacy code ordinal never becomes a whole-notebook position', async () => {
	let record: any;
	const evidence = new BeaconEvidence('handle', 'notebook', async (_op, input: any) => { record = input.record; }, error => assert.fail(String(error)));
	evidence.start(snapshot, metadata('notebook')); compiled(evidence, 1); await evidence.finish(finished('compile-failed'));
	assert.strictEqual(Object.hasOwn(record.program, 'codeCellNumber'), false); assert.strictEqual(Object.hasOwn(record.program, 'codeBlockNumber'), false);
	assert.strictEqual(record.runs[0].inputCellNumber, 6);
});
test('publishes one independent record only at finish and keeps known zero measurements', async () => {
	const calls: any[] = [];
	const evidence = new BeaconEvidence('handle', 'runner', async (_op, input) => { calls.push(input); }, error => assert.fail(String(error)));
	const meta = { ...metadata(), source: 'runner' as const, operation: 'run-with-input' as const, inputs: [{ index: 0 as const, mode: 'file' as const, filePath: 'C:/input', bytesBase64: Buffer.from('2 3\n').toString('base64') }] as const };
	evidence.start(snapshot, meta); meta.compiler = 'changed'; compiled(evidence, 0, 0);
	evidence.event({ type: 'stream', phase: 'running', index: 0, stream: 'merged', text: '5\n' }); exited(evidence, 0, 0);
	assert.strictEqual(calls.length, 0); await evidence.finish(finished());
	const record = calls[0].record;
	assert.strictEqual(record.compile.compiler, 'GCC'); assert.strictEqual(record.runs[0].input.text, '2 3\n');
	assert.strictEqual(record.runs[0].output.merged, '5\n'); assert.strictEqual(record.compile.durationMs, 0); assert.strictEqual(record.runs[0].durationMs, 0);
	evidence.event({ type: 'stream', phase: 'running', index: 0, stream: 'merged', text: 'late' }); await evidence.finish(finished());
	assert.strictEqual(calls.length, 1); assert.strictEqual(record.runs[0].output.merged, '5\n');
});
test('CPH preserves sample ordinal, empty expected and independent checker verdict', async () => {
	let record: any;
	const evidence = new BeaconEvidence('handle', 'cph', async (_op, input: any) => { record = input.record; }, error => assert.fail(String(error)));
	evidence.start(snapshot, metadata('cph')); compiled(evidence, 0, 7); exited(evidence, 0, 1);
	evidence.event({ type: 'input-checked', index: 0, verdict: 'time-limit' }); await evidence.finish(finished());
	assert.strictEqual(record.runs[0].testCaseNumber, 5); assert.strictEqual(record.runs[0].expectedOutput, '');
	assert.strictEqual(record.runs[0].check, 'time-limit'); assert.strictEqual(record.runs[0].status, 'completed');
	assert.deepStrictEqual(record.runs[0].output, { stdout: '', stderr: '' });
});
test('missing workspace does not publish', async () => {
	let calls = 0;
	const evidence = new BeaconEvidence(undefined, 'runner', async () => { calls++; }, () => assert.fail());
	evidence.start(snapshot, metadata()); compiled(evidence, 1); await evidence.finish(finished('compile-failed')); assert.strictEqual(calls, 0);
});
test('typed observations preserve Unicode prefixes, independent streams and source omissions', async () => {
	let record: any;
	const evidence = new BeaconEvidence('handle', 'cph', async (_op, input: any) => { record = input.record; }, error => assert.fail(String(error)));
	const meta = metadata('cph'); assert.strictEqual(meta.source, 'cph'); if (meta.source !== 'cph') { return; }
	evidence.start(snapshot, { ...meta, operation: 'test-all', inputs: [0, 1].map(index => ({ index, testCaseNumber: index + 1, input: index ? '' : '9223372036854775807\n', expectedOutput: '' })) });
	const bytes = Buffer.from('😀'.repeat(64));
	for (let offset = 0; offset < bytes.length; offset += 7) { evidence.event({ type: 'stream', phase: 'compiling', stream: 'stderr', bytesBase64: bytes.subarray(offset, offset + 7).toString('base64') }); }
	compiled(evidence);
	for (const index of [0, 1]) {
		for (const stream of ['stdout', 'stderr'] as const) { evidence.event({ type: 'stream', phase: 'running', index, stream, text: 'x'.repeat(4094) + '中😀TAIL', sourceOmittedBytes: index ? 11 : 0 }); }
		exited(evidence, index);
	}
	await evidence.finish(finished());
	assert.strictEqual(record.compile.output.stderr, '😀'.repeat(64));
	assert.strictEqual(record.runs[0].input.text, '9223372036854775807\n');
	for (const run of record.runs) { for (const value of Object.values(run.output)) { assert.deepStrictEqual(value, { text: 'x'.repeat(4094) + '中😀', truncated: true }); } }
	assert.ok(Buffer.byteLength(JSON.stringify(record)) <= 32768);
});
test('upstream omitted spans keep a prefix and never append a tail', async () => {
	let record: any;
	const evidence = new BeaconEvidence('handle', 'runner', async (_op, input: any) => { record = input.record; }, error => assert.fail(String(error)));
	evidence.start(snapshot, metadata()); compiled(evidence);
	evidence.event({ type: 'stream', phase: 'running', index: 0, stream: 'merged', text: 'ok', sourceOmittedBytes: 500 });
	evidence.event({ type: 'stream', phase: 'running', index: 0, stream: 'merged', text: 'after missing span' }); exited(evidence); await evidence.finish(finished());
	assert.deepStrictEqual(record.runs[0].output.merged, { text: 'ok', truncated: true }); assert.strictEqual(record.runs[0].input.text, null); assert.ok(record.gaps.length);
});
test('static source, input, expected and error bounds only change the evidence copy', async () => {
	let record: any;
	const evidence = new BeaconEvidence('handle', 'cph', async (_op, input: any) => { record = input.record; }, error => assert.fail(String(error)));
	const original = { ...snapshot, bytesBase64: Buffer.from('c'.repeat(8193)).toString('base64') };
	const meta = metadata('cph'); if (meta.source !== 'cph') { assert.fail(); }
	const input = { index: 0, testCaseNumber: 1, input: 'x'.repeat(1600017), expectedOutput: 'y'.repeat(4097) };
	evidence.start(original, { ...meta, inputs: [input] }); compiled(evidence, 1, undefined, 'e'.repeat(1025)); await evidence.finish(finished('compile-failed'));
	assert.deepStrictEqual(record.program.code, { text: 'c'.repeat(8192), truncated: true });
	assert.deepStrictEqual(record.runs[0].input.text, { text: 'x'.repeat(4096), truncated: true }); assert.deepStrictEqual(record.runs[0].expectedOutput, { text: 'y'.repeat(4096), truncated: true });
	assert.deepStrictEqual(record.compile.error, { text: 'e'.repeat(1024), truncated: true }); assert.strictEqual(input.input.length, 1600017);
});
for (const missing of ['compile', 'exit', 'index', 'NaN', 'negative'] as const) {
	test('incomplete observations never imply success: ' + missing, async () => {
		let failures = 0, captures = 0;
		const evidence = new BeaconEvidence('handle', 'runner', async () => { captures++; }, () => { failures++; });
		evidence.start(snapshot, metadata()); if (missing !== 'compile') { compiled(evidence); }
		if (missing === 'exit') { evidence.event({ type: 'input-resume-requested', index: 0 }); }
		else { exited(evidence, missing === 'index' ? 4 : 0, missing === 'NaN' ? NaN : missing === 'negative' ? -1 : undefined); }
		await evidence.finish(finished()); await evidence.finish(finished());
		assert.strictEqual(failures, 1); assert.strictEqual(captures, 0);
	});
}
for (const phase of ['start', 'event', 'finish', 'publication'] as const) {
	test('adapter ' + phase + ' failures notify once and never retry', async () => {
		const failure = new Error(phase + ' failed'); const errors: unknown[] = []; let publications = 0;
		const evidence = new BeaconEvidence('handle', 'runner', async () => { publications++; throw failure; }, error => { errors.push(error); throw new Error('notification failed'); });
		evidence.start(snapshot, phase === 'start' ? { ...metadata(), get source(): never { throw failure; } } : metadata());
		if (phase === 'event') { evidence.event({ get type(): never { throw failure; }, index: 0, verdict: 'passed' }); } else { compiled(evidence, 1); }
		await evidence.finish(phase === 'finish' ? { ...finished(), get status(): never { throw failure; } } : finished('compile-failed'));
		evidence.start(snapshot, metadata()); await evidence.finish(finished());
		assert.deepStrictEqual(errors, [failure]); assert.strictEqual(publications, phase === 'publication' ? 1 : 0);
	});
}

test('Runner compile cancellation is preserved separately from a compiler error', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-evidence-compile-stop-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const sourcePath = path.join(root, 'main.cpp'), compilerPath = path.join(root, 'g++.exe');
	fs.writeFileSync(sourcePath, 'int main(){}'); fs.writeFileSync(compilerPath, 'compiler');
	let record: any, spawns = 0;
	const failures: unknown[] = [];
	const evidence = new BeaconEvidence('activity', 'runner', async (_operation, input: any) => { record = input.record; }, error => failures.push(error));
	const executor = new RunnerExecutor(path.join(root, 'sessions'), {
		spawn: (() => {
			spawns++;
			const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 424242, exitCode: null });
			process.nextTick(() => { child.emit('spawn'); void executor.cancel(); });
			return child as unknown as ChildProcessWithoutNullStreams;
		}) as typeof spawn,
		terminate: async child => { child.stdout.emit('end'); child.stderr.emit('end'); process.nextTick(() => child.emit('close', null)); }
	});
	const result = await executor.execute({ source: { path: sourcePath, directory: root, name: 'main.cpp', executablePath: path.join(root, 'main.exe'), language: 'cpp' },
		compilerPath, settings: { cStandard: 'c17', cppStandard: 'c++20', cFlags: [], cppFlags: [] }, requestStartedAt: Date.now(), preCompileMs: 0, panelReadyMs: 0, saveMs: 0 }, {
		write() {}, setPhase() {}, evidence: {
			start: (snapshot, metadata) => evidence.start(snapshot, metadata),
			event: value => evidence.event(value),
			finish: outcome => evidence.finish(outcome)
		}
	});
	assert.equal(result.status, 'cancelled'); assert.equal(spawns, 1); assert.deepStrictEqual(failures, []);
	assert.equal(record.status, 'cancelled'); assert.equal(record.compile.status, 'cancelled');
	assert.equal(record.runs[0].status, 'not-run'); assert.equal(record.runs[0].skipReason, 'cancelled');
});

test('a real Runner stop after successful compilation preserves the input as not run before program spawn', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-evidence-stop-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const sourcePath = path.join(root, 'main.cpp'), compilerPath = path.join(root, 'g++.exe');
	fs.writeFileSync(sourcePath, 'int main(){}'); fs.writeFileSync(compilerPath, 'compiler');
	let spawns = 0, record: any;
	const failures: unknown[] = [];
	const evidence = new BeaconEvidence('activity', 'runner', async (_operation, input: any) => { record = input.record; }, error => failures.push(error));
	const executor = new RunnerExecutor(path.join(root, 'sessions'), {
		spawn: ((_file: string, args: string[]) => {
			spawns++;
			const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 424242, exitCode: null });
			process.nextTick(() => {
				child.emit('spawn'); fs.writeFileSync(args[args.indexOf('-o') + 1], 'executable');
				child.stdout.end(); child.stderr.end(); child.emit('close', 0);
			});
			return child as unknown as ChildProcessWithoutNullStreams;
		}) as typeof spawn
	});
	const result = await executor.execute({ source: { path: sourcePath, directory: root, name: 'main.cpp', executablePath: path.join(root, 'main.exe'), language: 'cpp' },
		compilerPath, settings: { cStandard: 'c17', cppStandard: 'c++20', cFlags: [], cppFlags: [] }, requestStartedAt: Date.now(), preCompileMs: 0, panelReadyMs: 0, saveMs: 0 }, {
		write() {}, setPhase() {}, evidence: {
			start: (snapshot, metadata) => evidence.start(snapshot, metadata),
			event: (value: any) => { evidence.event(value); if (value.type === 'compiled') { void executor.cancel(); } },
			finish: outcome => evidence.finish(outcome)
		}
	});
	assert.equal(result.status, 'cancelled'); assert.equal(spawns, 1, 'only the compiler was spawned');
	assert.deepStrictEqual(failures, []);
	assert.equal(record.compile.status, 'succeeded');
	assert.equal(record.runs[0].status, 'not-run');
	assert.equal(record.runs[0].skipReason, 'cancelled');
});

test('a real Notebook input cancelled after compilation but before startup remains not run', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notebook-evidence-stop-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const notebookPath = path.join(root, 'lesson.bcnb'); fs.writeFileSync(notebookPath, '{}');
	let record: any; const failures: unknown[] = [];
	const abort = new AbortController();
	const evidence = new BeaconEvidence('activity', 'notebook', async (_operation, input: any) => { record = input.record; }, error => failures.push(error));
	const result = await runNotebookProgramGroup({ code: 'int main(){}', language: 'cpp', cellId: 'program', codeNumber: 1, codeCellNumber: 1, cwd: root, notebookPath, inputs: [{ text: '', name: '', cellNumber: 2 }] }, abort.signal, {
		phase() {}, output() {}, finished() {}, evidence: {
			start: (source, metadata) => evidence.start(source, metadata),
			event: (value: any) => { evidence.event(value); if (value.type === 'compiled') { abort.abort(); } },
			finish: outcome => evidence.finish(outcome)
		}
	}, 'unused-helper', (_source, output) => ({ compiler: process.execPath, args: ['-e', `require('fs').writeFileSync(${JSON.stringify(output)}, 'executable')`], environment: process.env as Record<string, string> }));
	assert.equal(result.status, 'cancelled'); assert.deepStrictEqual(failures, []);
	assert.equal(record.compile.status, 'succeeded');
	assert.equal(record.runs[0].status, 'not-run');
	assert.equal(record.runs[0].skipReason, 'cancelled');
});

for (const owner of ['runner', 'notebook'] as const) {
	for (const failure of ['protocol', 'disposal'] as const) {
		test(owner + ' completed student facts survive ' + failure + ' failure', async t => {
			const root = fs.mkdtempSync(path.join(os.tmpdir(), 'facts-owner-'));
			t.after(() => fs.rmSync(root, { recursive: true, force: true }));
			const inputControl = require('../src/runnerInputControl') as typeof import('../src/runnerInputControl');
			let inputCallbacks: import('../src/runnerInputControl').RunnerInputCallbacks;
			const program = { exitCode: 0, runMs: 12.5 };
			t.mock.method(inputControl, 'createRunnerInputSession', async (_helper: string, _request: import('../src/runnerInputControl').RunnerInputRequest, callbacks: import('../src/runnerInputControl').RunnerInputCallbacks) => {
				inputCallbacks = callbacks;
				return { launch: { file: process.execPath, args: ['-e', 'process.stdout.write("student");'] },
					armStartupTimeout() { queueMicrotask(() => { callbacks.beforeResume?.(7); if (callbacks.canResume()) { callbacks.onResumeRequested?.(); callbacks.onProgramExit?.(program); } }); },
					stop() {}, fail() {}, async result() { return { stopped: false, program, ...(failure === 'protocol' ? { failure: { kind: 'protocol' as const, message: 'Protocol failed after exit.' } } : {}) }; },
					async dispose() { if (failure === 'disposal') { throw new Error('Dispose failed after exit.'); } }
				};
			});
			let record: any; const errors: unknown[] = [];
			const evidence = new BeaconEvidence('activity', owner, async (_operation, input: any) => { record = input.record; }, error => errors.push(error));
			if (owner === 'notebook') {
				const result = await runNotebookProgramGroup({ code: 'captured', language: 'cpp', cellId: 'code', codeNumber: 1, cwd: root, inputs: [{ text: '', name: '', cellNumber: 2 }] }, new AbortController().signal, { phase() {}, output() {}, finished() {}, evidence }, process.execPath, (_source, output) => ({ compiler: process.execPath, args: ['-e', 'require("fs").writeFileSync(process.argv[1], "binary")', output], environment: process.env as Record<string, string> }));
				assert.strictEqual(result.results[0].status, 'unable-to-start');
			} else {
				const ptyModule = require('../src/runnerPtyProcess');
				t.mock.method(ptyModule, 'RunnerPtyProcess', function (_options: unknown, callbacks: { onData(text: string): void; onExit(): void }) {
					queueMicrotask(() => { callbacks.onData('student'); callbacks.onExit(); });
					return { kill() {}, dispose() {}, write() { return true; }, resize() {} };
				});
				const source = path.join(root, 'main.cpp'), compiler = path.join(root, 'g++.exe'); fs.writeFileSync(source, 'captured'); fs.writeFileSync(compiler, 'compiler');
				const executor = new RunnerExecutor(path.join(root, 'sessions'), { spawn: ((_file: string, args: string[]) => {
					const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 42, exitCode: null });
					queueMicrotask(() => { child.emit('spawn'); fs.writeFileSync(args[args.indexOf('-o') + 1], 'binary'); child.emit('close', 0, null); });
					return child as unknown as ChildProcessWithoutNullStreams;
				}) as typeof spawn });
				const result = await executor.execute({ source: { path: source, directory: root, name: 'main.cpp', executablePath: path.join(root, 'main.exe'), language: 'cpp' }, compilerPath: compiler, inputHelperPath: process.execPath, ptyDimensions: { cols: 80, rows: 24 }, settings: { cStandard: 'c17', cppStandard: 'c++20', cFlags: [], cppFlags: [] }, requestStartedAt: Date.now(), preCompileMs: 0, panelReadyMs: 0, saveMs: 0 }, { write() {}, setPhase() {}, evidence });
				assert.strictEqual(result.status, 'runner-error');
			}
			assert.ok(inputCallbacks!);
			assert.deepStrictEqual(errors, []);
			assert.deepStrictEqual([record.runs[0].status, record.runs[0].exitCode, record.runs[0].durationMs], ['completed', 0, 12.5]);
			assert.match(record.runs[0].error, failure === 'protocol' ? /Protocol failed after exit/ : /Dispose failed after exit/);
		});
	}
}

for (const owner of ['runner', 'notebook'] as const) {
	test(owner + ' known resume rejection preserves prior inputs without student measurements', async t => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'facts-resume-rejection-'));
		t.after(() => fs.rmSync(root, { recursive: true, force: true }));
		const control = require('../src/runnerInputControl') as typeof import('../src/runnerInputControl');
		let ordinal = 0;
		t.mock.method(control, 'createRunnerInputSession', async (_helper: string, _request: import('../src/runnerInputControl').RunnerInputRequest, callbacks: import('../src/runnerInputControl').RunnerInputCallbacks) => {
			const index = ordinal++, rejected = owner === 'runner' || index === 1;
			const program = { exitCode: 0, runMs: 12.5 };
			const failure = { kind: 'helper' as const, stage: 'resume', code: 5, message: 'Student resume failed (Windows error 5).' };
			return {
				launch: { file: process.execPath, args: ['-e', 'process.stdout.write(process.argv[1])', rejected ? '' : 'first-student'] },
				armStartupTimeout() { queueMicrotask(() => { callbacks.beforeResume?.(7); callbacks.onResumeRequested?.(); if (rejected) { callbacks.onFailure(failure); } else { callbacks.onProgramExit?.(program); } }); },
				stop() {}, fail() {}, async result() { return { stopped: false, ...(rejected ? { failure } : { program }) }; }, async dispose() {}
			};
		});
		const captures: any[] = [], errors: unknown[] = [];
		const evidence = new BeaconEvidence('activity', owner, async (_operation, input) => { captures.push(input); }, error => errors.push(error));
		if (owner === 'notebook') {
			const result = await runNotebookProgramGroup({ code: 'captured', language: 'cpp', cellId: 'code', codeNumber: 1, cwd: root, inputs: [{ text: 'first', name: 'first' }, { text: 'second', name: 'second' }] }, new AbortController().signal, { phase() {}, output() {}, finished() {}, evidence }, process.execPath, (_source, output) => ({ compiler: process.execPath, args: ['-e', 'require("fs").writeFileSync(process.argv[1], "binary")', output], environment: process.env as Record<string, string> }));
			assert.strictEqual(result.status, 'failed'); assert.strictEqual(result.results[0].status, 'completed'); assert.strictEqual(result.results[1].status, 'unable-to-start');
		} else {
			const pty = require('../src/runnerPtyProcess');
			t.mock.method(pty, 'RunnerPtyProcess', function (_options: unknown, callbacks: { onExit(): void }) {
				queueMicrotask(() => callbacks.onExit());
				return { kill() {}, dispose() {}, write() { return true; }, resize() {} };
			});
			const source = path.join(root, 'main.cpp'), compiler = path.join(root, 'g++.exe'); fs.writeFileSync(source, 'captured'); fs.writeFileSync(compiler, 'compiler');
			const executor = new RunnerExecutor(path.join(root, 'sessions'), { spawn: ((_file: string, args: string[]) => {
				const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 42, exitCode: null });
				queueMicrotask(() => { child.emit('spawn'); fs.writeFileSync(args[args.indexOf('-o') + 1], 'binary'); child.emit('close', 0, null); });
				return child as unknown as ChildProcessWithoutNullStreams;
			}) as typeof spawn });
			const result = await executor.execute({ source: { path: source, directory: root, name: 'main.cpp', executablePath: path.join(root, 'main.exe'), language: 'cpp' }, compilerPath: compiler, inputHelperPath: process.execPath, ptyDimensions: { cols: 80, rows: 24 }, settings: { cStandard: 'c17', cppStandard: 'c++20', cFlags: [], cppFlags: [] }, requestStartedAt: Date.now(), preCompileMs: 0, panelReadyMs: 0, saveMs: 0 }, { write() {}, setPhase() {}, evidence });
			assert.strictEqual(result.status, 'runner-error');
		}
		assert.strictEqual(captures.length, 1); assert.deepStrictEqual(errors, []);
		const record = captures[0].record;
		if (owner === 'notebook') { assert.deepStrictEqual([record.runs[0].status, record.runs[0].exitCode, record.runs[0].durationMs], ['completed', 0, 12.5]); }
		const rejected = record.runs[owner === 'notebook' ? 1 : 0];
		assert.deepStrictEqual([rejected.status, rejected.exitCode, rejected.signal, rejected.durationMs], ['start-failed', undefined, undefined, undefined]);
		assert.match(rejected.error, /Student resume failed/);
	});
}

test('Notebook groups report one compile and exact input identities with separate failure scopes', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'facts-notebook-groups-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const control = require('../src/runnerInputControl') as typeof import('../src/runnerInputControl');
	let inputOrdinal = 0;
	t.mock.method(control, 'createRunnerInputSession', async (_helper: string, request: import('../src/runnerInputControl').RunnerInputRequest, callbacks: import('../src/runnerInputControl').RunnerInputCallbacks) => {
		const ordinal = inputOrdinal++;
		const program = { exitCode: 0, runMs: 12.5 };
		return {
			launch: { file: process.execPath, args: ['-e', 'process.stdout.write(require("fs").readFileSync(process.argv[1]))', request.inputPath!] },
			armStartupTimeout() { queueMicrotask(() => { callbacks.onResumeRequested?.(); callbacks.onProgramExit?.(program); }); },
			stop() {}, fail() {},
			async result() { return { stopped: false, program, ...(ordinal === 1 ? { failure: { kind: 'protocol' as const, message: 'second input protocol failure' } } : {}) }; },
			async dispose() { if (ordinal === 4) { throw new Error('second input cleanup failure'); } }
		};
	});
	for (const group of [0, 1]) {
		const captures: any[] = [], starts: import('becoder-execution').ExecutionStart[] = [], events: import('becoder-execution').ExecutionEvent[] = [];
		let finishes = 0, compilations = 0;
		const collector = new BeaconEvidence('activity', 'notebook', async (_operation, input) => { captures.push(input); }, error => assert.fail(String(error)));
		const inputs = [{ text: 'first', name: 'same', cellNumber: 8, cellId: 'first' }, { text: '', name: 'empty', cellNumber: 11 }, { text: 'third', name: 'same' }];
		const result = await runNotebookProgramGroup({ code: 'captured-' + group, language: 'cpp', cellId: 'program-' + group, codeNumber: group + 2, codeCellNumber: group + 5, cwd: root, inputs }, new AbortController().signal, {
			phase() {}, output() {}, finished() {}, evidence: {
				start(source, metadata) { starts.push(metadata); collector.start(source, metadata); },
				event(event) { events.push(event); collector.event(event); },
				finish(outcome) { finishes++; return collector.finish(outcome); }
			}
		}, process.execPath, (_source, output) => { compilations++; return { compiler: process.execPath, args: ['-e', 'require("fs").writeFileSync(process.argv[1], "binary")', output], environment: process.env as Record<string, string> }; });
		assert.strictEqual(result.status, 'failed');
		assert.deepStrictEqual([starts.length, compilations, finishes, events.filter(event => event.type === 'compiled').length], [1, 1, 1, 1]);
		assert.deepStrictEqual(starts[0].inputs, inputs.map((input, index) => ({ ...input, index })));
		const record = captures[0].record;
		assert.deepStrictEqual(record.runs.map((run: any) => [run.input.text, run.inputName, run.inputCellNumber, run.output.merged]), [['first', 'same', 8, 'first'], ['', 'empty', 11, ''], ['third', 'same', undefined, 'third']]);
		assert.strictEqual(record.runs[0].error, undefined);
		assert.match(record.runs[1].error, group === 0 ? /second input protocol failure/ : /second input cleanup failure/);
		assert.strictEqual(record.runs[2].error, undefined);
		assert.strictEqual(record.runs[1].status, 'completed');
		assert.strictEqual(record.program.codeCellNumber, group + 5);
		assert.strictEqual(Object.hasOwn(record.runs[2], 'inputCellNumber'), false);
		assert.strictEqual(fs.existsSync(result.results[0].sourceSnapshot!.path), false);
	}
});

for (const owner of ['runner', 'notebook'] as const) {
	for (const failure of ['prepare', 'throw', 'error'] as const) {
		test(owner + ' compile launch failure closes facts without invented zero: ' + failure, async t => {
			const root = fs.mkdtempSync(path.join(os.tmpdir(), 'facts-compile-launch-'));
			t.after(() => fs.rmSync(root, { recursive: true, force: true }));
			const processApi = require('child_process') as typeof import('child_process');
			const originalSpawn = processApi.spawn;
			const missing = path.join(root, 'missing-compiler.exe');
			if (owner === 'notebook' && failure === 'throw') { t.mock.method(processApi, 'spawn', () => { throw new Error('Compiler spawn threw.'); }); }
			const events: import('becoder-execution').ExecutionEvent[] = [], captures: any[] = [], failures: unknown[] = [];
			const collector = new BeaconEvidence('activity', owner, async (_operation, input) => { captures.push(input); }, error => failures.push(error));
			const observer: ExecutionObserver = { start: (source, metadata) => collector.start(source, metadata), event(event) { events.push(event); collector.event(event); }, finish: outcome => collector.finish(outcome) };
			if (owner === 'notebook') {
				const result = await runNotebookProgramGroup({ code: 'captured', language: 'cpp', cellId: 'program', codeNumber: 1, cwd: root, inputs: [{ text: '', name: '' }] }, new AbortController().signal, { phase() {}, output() {}, finished() {}, evidence: observer }, process.execPath, () => { if (failure === 'prepare') { throw new Error('Preparation failed.'); } return { compiler: missing, args: [], environment: process.env as Record<string, string> }; });
				assert.strictEqual(result.results[0].status, 'unable-to-start');
			} else {
				const source = path.join(root, 'main.cpp'); fs.writeFileSync(source, 'captured'); fs.writeFileSync(missing, 'fixture');
				const executor = new RunnerExecutor(path.join(root, 'sessions'), { spawn: (() => { if (failure === 'throw') { throw new Error('Compiler spawn threw.'); } return originalSpawn(path.join(root, 'absent.exe'), []); }) as typeof spawn });
				const result = await executor.execute({ source: { path: source, directory: root, name: 'main.cpp', executablePath: path.join(root, 'main.exe'), language: 'cpp' }, compilerPath: missing, settings: { cStandard: 'c17', cppStandard: 'c++20', cFlags: [], cppFlags: failure === 'prepare' ? ['-Iforbidden'] : [] }, requestStartedAt: Date.now(), preCompileMs: 0, panelReadyMs: 0, saveMs: 0 }, { write() {}, setPhase() {}, evidence: observer });
				assert.strictEqual(result.status, 'runner-error');
			}
			assert.deepStrictEqual(failures, []);
			if (failure === 'prepare') { assert.strictEqual(captures.length, 0); assert.strictEqual(events.length, 0); return; }
			assert.strictEqual(events.filter(event => event.type === 'compiled').length, 1);
			assert.strictEqual(captures[0].record.compile.status, 'start-failed');
			assert.strictEqual(captures[0].record.compile.exitCode, undefined);
			assert.strictEqual(captures[0].record.compile.durationMs, undefined);
			assert.strictEqual(captures[0].record.runs[0].status, 'not-run');
		});
	}
}

function ownerFixture(t: TestContext, owner: 'runner' | 'notebook') {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'facts-retirement-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	let ordinal = 0;
	const late: (() => void)[] = [], snapshots: string[] = [];
	if (owner === 'notebook') {
		const control = require('../src/runnerInputControl') as typeof import('../src/runnerInputControl');
		t.mock.method(control, 'createRunnerInputSession', async (_helper: string, _request: import('../src/runnerInputControl').RunnerInputRequest, callbacks: import('../src/runnerInputControl').RunnerInputCallbacks) => {
			const current = ++ordinal, program = { exitCode: 0, runMs: 12.5 };
			late.push(() => { callbacks.onProgramExit?.({ exitCode: 99, runMs: 9999 }); callbacks.onFailure({ kind: 'protocol', message: 'stale failure' }); });
			return { launch: { file: process.execPath, args: ['-e', 'process.stdout.write(process.argv[1])', 'action-' + current] },
				armStartupTimeout() { queueMicrotask(() => { if (current === 2) { late[0](); } callbacks.onResumeRequested?.(); callbacks.onProgramExit?.(program); }); },
				stop() {}, fail() {}, async result() { return { stopped: false, program }; }, async dispose() {} };
		});
	}
	const source = path.join(root, 'main.cpp'), compiler = path.join(root, 'g++.exe'); fs.writeFileSync(source, 'captured'); fs.writeFileSync(compiler, 'compiler');
	const executor = new RunnerExecutor(path.join(root, 'sessions'), { spawn: ((_file: string, args: string[]) => {
		const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 42, exitCode: null });
		const compilation = args.includes('-o'); const current = compilation ? 0 : ++ordinal;
		if (!compilation) { late.push(() => { child.stdout.emit('data', Buffer.from('stale output')); child.emit('close', 99, null); }); }
		queueMicrotask(() => {
			child.emit('spawn');
			if (compilation) { fs.writeFileSync(args[args.indexOf('-o') + 1], 'binary'); }
			else { if (current === 2) { late[0](); } child.stdout.write('action-' + current); }
			child.stdout.end(); child.stderr.end(); child.emit('close', 0, null);
		}); return child as unknown as ChildProcessWithoutNullStreams;
	}) as typeof spawn, terminate: async child => { child.emit('close', null, 'SIGTERM'); } });
	return { root, late, snapshots, async run(evidence: ExecutionObserver, cancel = false) {
		if (owner === 'runner') {
			const result = await executor.execute({ source: { path: source, directory: root, name: 'main.cpp', executablePath: path.join(root, 'main.exe'), language: 'cpp' }, compilerPath: compiler, settings: { cStandard: 'c17', cppStandard: 'c++20', cFlags: [], cppFlags: [] }, requestStartedAt: Date.now(), preCompileMs: 0, panelReadyMs: 0, saveMs: 0 }, { write() {}, setPhase(phase) { if (cancel && phase === 'compiling') { void executor.cancel(); } }, evidence });
			snapshots.push(result.sourceSnapshot!.path); assert.strictEqual(result.status, cancel ? 'cancelled' : 'completed');
		} else {
			const controller = new AbortController();
			const result = await runNotebookProgramGroup({ code: 'captured', language: 'cpp', cellId: 'program-' + ordinal, codeNumber: ordinal + 1, cwd: root, inputs: [{ text: '', name: '' }] }, controller.signal, { phase(_index, phase) { if (cancel && phase === 'compiling') { controller.abort(); } }, output() {}, finished() {}, evidence }, process.execPath, (_source, output) => ({ compiler: process.execPath, args: ['-e', 'require("fs").writeFileSync(process.argv[1], "binary")', output], environment: process.env as Record<string, string> }));
			snapshots.push(result.results[0].sourceSnapshot!.path); assert.strictEqual(result.status, cancel ? 'cancelled' : 'completed');
		}
		assert.strictEqual(fs.existsSync(snapshots.at(-1)!), false);
	} };
}

for (const owner of ['runner', 'notebook'] as const) {
	for (const failure of ['start', 'event', 'finish', 'promise-like'] as const) {
		test(owner + ' observer failures cannot control execution retirement: ' + failure, async t => {
			const fixture = ownerFixture(t, owner), calls = { start: 0, event: 0, finish: 0 };
			const observer: ExecutionObserver = { start() { calls.start++; if (failure === 'start') { throw new Error('observer'); } }, event() { calls.event++; if (failure === 'event') { throw new Error('observer'); } }, finish() { calls.finish++; if (failure === 'finish') { throw new Error('observer'); } if (failure === 'promise-like') { return { then(resolve, reject) { return Promise.reject<void>(new Error('observer')).then(resolve, reject); } }; } return undefined; } };
			await fixture.run(observer); await fixture.run(observer); await new Promise(resolve => setImmediate(resolve));
			assert.strictEqual(calls.start, 2); assert.strictEqual(calls.finish, 2); assert.ok(calls.event >= 4);
			await fixture.run(observer, true); await new Promise(resolve => setImmediate(resolve));
			assert.strictEqual(calls.finish, 3);
		});
	}
	for (const completion of ['resolve', 'reject'] as const) {
		test(owner + ' pending evidence cannot retain an execution slot or mutate the next action: ' + completion, async t => {
			const fixture = ownerFixture(t, owner), captures: any[] = [], failures: unknown[] = [];
			let settle!: () => void;
			const pending = new Promise<void>((resolve, reject) => { settle = completion === 'resolve' ? resolve : () => reject(new Error('publication failed')); });
			const collectors = [0, 1].map(index => new BeaconEvidence('activity', owner, async (_operation, input) => { captures.push(input); if (index === 0) { await pending; } }, error => failures.push(error)));
			await fixture.run(collectors[0]); const first = JSON.stringify(captures[0]);
			await fixture.run(collectors[1]); const second = JSON.stringify(captures[1]);
			fixture.late.forEach(callback => callback());
			for (const collector of collectors) { collector.event({ type: 'stream', phase: 'running', index: 0, stream: 'merged', text: 'late' }); collector.event({ type: 'input-finished', index: 0, result: { boundary: 'resume-requested', exit: { kind: 'code', code: 99 }, stop, diagnostics: [], cleanup: [] } }); void collector.finish(finished()); }
			settle(); await new Promise(resolve => setImmediate(resolve));
			assert.strictEqual(captures.length, 2); assert.strictEqual(JSON.stringify(captures[0]), first); assert.strictEqual(JSON.stringify(captures[1]), second);
			assert.strictEqual(captures[0].record.runs[0].output.merged, 'action-1'); assert.strictEqual(captures[1].record.runs[0].output.merged, 'action-2');
			assert.strictEqual(failures.length, completion === 'reject' ? 1 : 0);
		});
	}
}
