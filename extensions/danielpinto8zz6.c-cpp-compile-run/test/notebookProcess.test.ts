/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs/promises';
import * as path from 'path';
import { tmpdir } from 'os';
import * as fsSync from 'fs';
import * as net from 'net';
import * as vm from 'vm';
import { createRequire } from 'module';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { spawnSync } from 'child_process';
import { runNotebookProgram } from '../src/notebookProcess';
import * as notebookProcess from '../src/notebookProcess';
import { buildCompilerArguments, privateRunnerEnvironment } from '../src/compilation';
import type { RunnerSettings } from '../src/compiler';
import { BeaconEvidence } from '../src/beaconEvidence';

for (const scenario of ['released', 'replaced', 'locked', 'fatal'] as const) {
	test('Notebook rechecks its private directory during cleanup: ' + scenario, async t => {
		const remove = fsSync.promises.rm;
		let attempts = 0;
		let session = '';
		const failure = Object.assign(new Error('simulated program.exe lock'), { code: scenario === 'fatal' ? 'EIO' : 'EPERM' });
		t.mock.method(fsSync.promises, 'rm', async (directory: string, options: fsSync.RmOptions) => {
			assert.equal(path.dirname(directory), tmpdir());
			assert.match(path.basename(directory), /^bcnb-/);
			if (++attempts === 1) {
				session = directory;
				t.after(async () => { await remove(session, { recursive: true, force: true }); });
				if (scenario === 'replaced') {
					const moved = session + '-original';
					await fs.rename(session, moved);
					t.after(async () => { await remove(moved, { recursive: true, force: true }); });
					await fs.mkdir(session);
					await fs.writeFile(path.join(session, 'sentinel'), 'replacement');
				}
				throw failure;
			}
			if (scenario === 'locked' || scenario === 'fatal') { throw failure; }
			await remove(directory, options);
		});
		const request = { code: '', language: 'cpp' as const, codeNumber: 1, cwd: process.cwd(), cellId: 'cleanup' };
		const result = scenario === 'locked'
			? await notebookProcess.runNotebookProgramGroup({ ...request, inputs: [{ text: '', name: 'one' }] }, AbortSignal.abort(), { phase() {}, output() {}, finished() {} }, 'unused', () => assert.fail())
			: await runNotebookProgram({ ...request, input: '', inputName: '' }, AbortSignal.abort(), { phase() {}, output() {} }, 'unused', () => assert.fail());
		assert.equal(result.status, 'cancelled');
		if (scenario === 'released') {
			assert.equal(result.cleanupError, undefined);
			assert.equal(attempts, 2);
			await assert.rejects(fs.stat(session), { code: 'ENOENT' });
		} else if (scenario === 'replaced') {
			assert.match(result.cleanupError!, /identity changed/);
			assert.equal(attempts, 1);
			assert.equal(await fs.readFile(path.join(session, 'sentinel'), 'utf8'), 'replacement');
		} else {
			assert.match(result.cleanupError!, /simulated program\.exe lock/);
			assert.ok(scenario === 'fatal' ? attempts === 1 : attempts > 1 && attempts <= 6);
		}
	});
}

test('Notebook compilation uses a short named source while runtime retains notebook cwd', async () => {
	const request = { code: 'captured', language: 'cpp' as const, input: '', inputName: '', cellId: 'code', cwd: process.cwd(), notebookPath: path.join(process.cwd(), '动态规划.bcnb'), codeNumber: 2 };
	const result = await runNotebookProgram(request, new AbortController().signal, { phase: () => {}, output: () => {} }, 'unused', source => ({
		compiler: process.execPath,
		args: ['-e', 'process.stderr.write(require("path").basename(process.argv[1])+"|"+process.cwd());process.exit(1)', source],
		environment: { ...process.env } as Record<string, string>
	}));
	assert.equal(path.basename(result.sourceSnapshot!.path), '动态规划-code2.cpp');
	assert.equal(result.compileStderr, '动态规划-code2.cpp|' + path.dirname(result.sourceSnapshot!.path));
	assert.match(path.basename(path.dirname(result.sourceSnapshot!.path)), /^bcnb-/);
	assert.equal(result.code, 'captured');
});

test('Notebook compilation uses captured memory source and reports actual compile failure without running', async () => {
	const request = { code: 'dirty V1', language: 'cpp' as const, input: '1\n', inputName: 'input one', codeNumber: 1, cellId: 'one', cwd: process.cwd() };
	const phases: string[] = [];
	const result = await runNotebookProgram(request, new AbortController().signal, { phase: phase => phases.push(phase), output: () => {} }, 'unused-helper', (source) => {
		assert.ok(source.endsWith('.cpp'));
		request.code = 'later V2';
		return { compiler: process.execPath, args: ['-e', 'process.stderr.write("actual compilation error");process.exit(1)'], environment: { ...process.env } as Record<string, string> };
	});
	assert.equal(result.code, 'dirty V1'); assert.equal(result.status, 'compile-error');
	assert.equal(result.compileStderr, 'actual compilation error'); assert.deepEqual(phases, ['compiling']);
	assert.ok((result as typeof result & { compileMs?: number }).compileMs! >= 0);
	assert.equal((result as typeof result & { runMs?: number }).runMs, undefined);
	await assert.rejects(fs.stat(result.sourceSnapshot!.path), { code: 'ENOENT' });
});
test('Notebook grouped evidence retains the clicked whole-cell positions independently of legacy program ordinals', async () => {
	let record: any;
	const evidence = new BeaconEvidence('handle', 'notebook', async (_op, value: any) => { record = value.record; }, error => assert.fail(String(error)));
	const request = { code: '// 中😀\r\nint main() { return 0; }\r\n', language: 'cpp' as const, cellId: 'second-program', codeNumber: 2, codeCellNumber: 5, notebookPath: path.join(process.cwd(), 'position.bcnb'), cwd: process.cwd(), inputs: [{ text: 'one', name: 'same', cellNumber: 6 }, { text: 'two', name: 'same', cellNumber: 8 }] };
	const result = await notebookProcess.runNotebookProgramGroup(request, new AbortController().signal, { phase: () => {}, output: () => {}, finished: () => {}, evidence }, 'unused-helper', () => {
		request.codeCellNumber = 99; request.code = 'later edit'; request.inputs[0].cellNumber = 99;
		return { compiler: process.execPath, args: ['-e', 'process.exit(1)'], environment: { ...process.env } as Record<string, string> };
	});
	assert.equal(result.status, 'compile-error');
	assert.equal(record.program.codeCellNumber, 5);
	assert.equal(Object.hasOwn(record.program, 'codeBlockNumber'), false);
	assert.equal(record.program.codeHash, 'cb0b697d6c2979c00245331c72ee7efcfc44dcb0d312e1ca7feb6ced73e258d7');
	assert.deepEqual(record.runs.map((run: any) => [run.inputCellNumber, run.status]), [[6, 'not-run'], [8, 'not-run']]);
	assert.equal(path.basename(result.results[0].sourceSnapshot!.path), 'position-code2.cpp');
	assert.equal(result.results[0].code, '// 中😀\r\nint main() { return 0; }\r\n');
	await assert.rejects(fs.stat(result.results[0].sourceSnapshot!.path), { code: 'ENOENT' });
});

test('a missing Notebook helper reports its actual spawn error rather than inventing a program result', async () => {
	const result = await runNotebookProgram({ code: 'captured', language: 'cpp', input: '', inputName: '', codeNumber: 1, cellId: 'missing-helper', cwd: process.cwd() }, new AbortController().signal, { phase: () => {}, output: () => {} }, path.join(process.cwd(), 'tmp', 'no-notebook-helper.exe'), (_source, output) => ({ compiler: process.execPath, args: ['-e', 'require("fs").writeFileSync(process.argv[1],"fixture")', output], environment: { ...process.env } as Record<string, string> }));
	assert.equal(result.status, 'unable-to-start'); assert.match(result.error!, /ENOENT/); assert.equal(result.exitCode, undefined);
});

test('Notebook helper startup failure marks the real group and collected record failed', async () => {
	let record: any;
	const evidence = new BeaconEvidence('handle', 'notebook', async (_operation, value: any) => { record = value.record; }, error => assert.fail(String(error)));
	const result = await notebookProcess.runNotebookProgramGroup({ code: 'captured', language: 'cpp', cellId: 'code', codeNumber: 1, cwd: process.cwd(), inputs: [{ text: 'one', name: 'one', cellNumber: 2 }, { text: 'two', name: 'two', cellNumber: 3 }] }, new AbortController().signal, { phase: () => {}, output: () => {}, finished: () => {}, evidence }, path.join(process.cwd(), 'tmp', 'no-notebook-helper.exe'), (_source, output) => ({ compiler: process.execPath, args: ['-e', 'require("fs").writeFileSync(process.argv[1],"fixture")', output], environment: { ...process.env } as Record<string, string> }));
	assert.equal(result.results[0].status, 'unable-to-start'); assert.match(result.results[0].error!, /ENOENT/);
	assert.equal(result.status, 'failed'); assert.equal(record.status, 'failed');
	assert.equal(record.compile.status, 'succeeded'); assert.equal(record.runs[0].status, 'start-failed');
	assert.equal(record.runs[0].exitCode, undefined); assert.match(record.runs[0].error, /ENOENT/);
});

test('Notebook compilation cancellation preserves the cancelled compile fact in the real record', async () => {
	const abort = new AbortController(); let record: any;
	const evidence = new BeaconEvidence('handle', 'notebook', async (_operation, value: any) => { record = value.record; }, error => assert.fail(String(error)));
	const result = await notebookProcess.runNotebookProgramGroup({ code: 'captured', language: 'cpp', cellId: 'code', codeNumber: 1, cwd: process.cwd(), inputs: [{ text: 'one', name: 'one', cellNumber: 2 }, { text: 'two', name: 'two', cellNumber: 3 }] }, abort.signal, { phase: () => {}, output: (index, phase, _stream, text) => { if (index === 0 && phase === 'compiling' && text.includes('compiling')) { abort.abort(); } }, finished: () => {}, evidence }, 'unused-helper', () => ({ compiler: process.execPath, args: ['-e', 'process.stdout.write("compiling");setInterval(()=>{},1000)'], environment: { ...process.env } as Record<string, string> }));
	assert.equal(result.status, 'cancelled'); assert.equal(result.results[0].status, 'cancelled');
	assert.equal(record.status, 'cancelled'); assert.equal(record.compile.status, 'cancelled');
	assert.deepEqual(record.runs.map((run: any) => [run.status, run.skipReason]), [['not-run', 'cancelled'], ['not-run', 'cancelled']]);
});

function runNotebookWithNodeHelper(script: string, limits?: { maxRuntimeMs: number; maxOutputBytes: number }, compileDelayMs = 0, signal = new AbortController().signal, phase: (phase: 'compiling' | 'running') => void = () => {}, evidence?: import('../src/executionResults').ExecutionObserver) {
	return runNotebookProgram({ code: 'captured', language: 'cpp', input: '', inputName: '', codeNumber: 1, cellId: 'bounded-run', cwd: process.cwd() }, signal, { phase, output: () => {}, evidence }, process.execPath, (_source, output) => ({
		compiler: process.execPath,
		args: ['-e', 'setTimeout(()=>require("fs").writeFileSync(process.argv[1], ' + JSON.stringify(script) + '), ' + compileDelayMs + ')', output],
		environment: { ...process.env } as Record<string, string>
	}), limits);
}

test('Notebook program time limit starts after the runtime helper reports the program started', async () => {
	const script = `const net=require('net');const socket=net.createConnection(process.argv[3]);socket.on('connect',()=>socket.write(JSON.stringify({type:'started',pid:process.pid})+'\\n'));socket.once('data',()=>{while(true){}});`;
	const result = await runNotebookWithNodeHelper(script, { maxRuntimeMs: 100, maxOutputBytes: 1024 });
	assert.equal(result.status, 'timed-out'); assert.ok(result.runMs! >= 50); assert.equal(result.output, ''); assert.equal(result.compileMs! >= 0, true);
	await assert.rejects(fs.stat(result.sourceSnapshot!.path), { code: 'ENOENT' });
});

test('Notebook default runtime limit is two seconds and starts after compilation', async () => {
	const script = `const net=require('net');const socket=net.createConnection(process.argv[3]);socket.on('connect',()=>socket.write(JSON.stringify({type:'started',pid:process.pid})+'\\n'));socket.once('data',()=>{while(true){}});`;
	const result = await runNotebookWithNodeHelper(script, undefined, 250);
	assert.equal(result.status, 'timed-out'); assert.equal(result.runtimeLimitMs, 2000); assert.ok(result.compileMs! >= 200); assert.ok(result.runMs! >= 1900); assert.ok(result.runMs! < 5000);
});

test('Notebook runtime limit excludes time spent compiling', async () => {
	const script = `const net=require('net');const socket=net.createConnection(process.argv[3]);socket.on('connect',()=>socket.write(JSON.stringify({type:'started',pid:process.pid})+'\\n'));socket.once('data',()=>{socket.write(JSON.stringify({type:'exit',code:0,runMs:1})+'\\n');socket.end();});`;
	const result = await runNotebookWithNodeHelper(script, { maxRuntimeMs: 100, maxOutputBytes: 1024 }, 250);
	assert.equal(result.status, 'completed'); assert.ok(result.compileMs! >= 200); assert.ok(result.runMs! < 100);
});

test('Notebook output limit stops a continuously writing program and retains only bounded output', async () => {
	const script = `const net=require('net');const socket=net.createConnection(process.argv[3]);socket.on('connect',()=>socket.write(JSON.stringify({type:'started',pid:process.pid})+'\\n'));socket.once('data',()=>setInterval(()=>process.stdout.write(Buffer.alloc(16384,120)),0));`;
	const result = await runNotebookWithNodeHelper(script, { maxRuntimeMs: 1000, maxOutputBytes: 64 * 1024 });
	assert.equal(result.status, 'output-limit'); assert.equal(Buffer.byteLength(result.output), 64 * 1024); assert.ok(result.omittedBytes > 0); assert.equal(result.truncated, true);
});

test('Notebook default output limit accepts exactly 262144 bytes without truncation', async () => {
	const script = `const net=require('net');const socket=net.createConnection(process.argv[3]);socket.on('connect',()=>socket.write(JSON.stringify({type:'started',pid:process.pid})+'\\n'));socket.once('data',()=>{process.stdout.write(Buffer.alloc(262144,120));setTimeout(()=>{socket.write(JSON.stringify({type:'exit',code:0,runMs:1})+'\\n');socket.end();},20);});`;
	const result = await runNotebookWithNodeHelper(script);
	assert.equal(result.status, 'completed'); assert.equal(result.outputLimitBytes, 262144); assert.equal(Buffer.byteLength(result.output), 262144); assert.equal(result.truncated, false); assert.equal(result.omittedBytes, 0);
});

test('Notebook output cap reports overflow and preserves only the configured byte prefix', async () => {
	const script = `const net=require('net');const socket=net.createConnection(process.argv[3]);socket.on('connect',()=>socket.write(JSON.stringify({type:'started',pid:process.pid})+'\\n'));socket.once('data',()=>{process.stdout.write(Buffer.alloc(65536,120));process.stdout.write(Buffer.alloc(1,121));});`;
	const result = await runNotebookWithNodeHelper(script, { maxRuntimeMs: 1000, maxOutputBytes: 64 * 1024 });
	assert.equal(result.status, 'output-limit'); assert.equal(Buffer.byteLength(result.output), 64 * 1024); assert.ok(result.output.endsWith('x')); assert.ok(result.omittedBytes >= 1); assert.equal(result.truncated, true);
});

test('Notebook delivers accepted output before its same-chunk omission event', async () => {
	const events: { text?: string; bytesBase64?: string; sourceOmittedBytes?: number; phase?: string }[] = [];
	const script = `const net=require('net');const socket=net.createConnection(process.argv[3]);socket.on('connect',()=>socket.write(JSON.stringify({type:'started',pid:process.pid})+'\\n'));socket.once('data',()=>{process.stdout.write('abcdefghijklmnop');});`;
	const evidence = { start() {}, event: (value: unknown) => { events.push(value as typeof events[number]); }, async finish() {} };
	const result = await runNotebookWithNodeHelper(script, { maxRuntimeMs: 1000, maxOutputBytes: 4 }, 0, new AbortController().signal, () => {}, evidence);
	assert.equal(result.output, 'abcd');
	const output = events.filter(event => event.phase === 'running' && (event.bytesBase64 || event.sourceOmittedBytes));
	assert.equal(Buffer.from(output[0].bytesBase64!, 'base64').toString(), 'abcd');
	assert.ok(output[1].sourceOmittedBytes! > 0);
});

test('Notebook runtime output cap does not count helper diagnostics as program output', async () => {
	const script = `const net=require('net');const socket=net.createConnection(process.argv[3]);socket.on('connect',()=>socket.write(JSON.stringify({type:'started',pid:process.pid})+'\\n'));socket.once('data',()=>{process.stdout.write('ok');process.stderr.write('d'.repeat(65537));socket.write(JSON.stringify({type:'exit',code:0,runMs:1})+'\\n');socket.end();});`;
	const result = await runNotebookWithNodeHelper(script, { maxRuntimeMs: 1000, maxOutputBytes: 64 * 1024 });
	assert.equal(result.status, 'completed'); assert.equal(result.output, 'ok'); assert.equal(result.helperStderr.length, 65537); assert.equal(result.truncated, false);
});

test('Notebook explicit cancellation takes precedence over the runtime deadline', async () => {
	const abort = new AbortController();
	const script = `const net=require('net');const socket=net.createConnection(process.argv[3]);socket.on('connect',()=>socket.write(JSON.stringify({type:'started',pid:process.pid})+'\\n'));socket.once('data',()=>{setTimeout(()=>process.stdout.write('started'),0);setInterval(()=>{},1000);});`;
	const result = await runNotebookWithNodeHelper(script, { maxRuntimeMs: 200, maxOutputBytes: 1024 }, 0, abort.signal, phase => { if (phase === 'running') { abort.abort(); } });
	assert.equal(result.status, 'cancelled'); assert.notEqual(result.status, 'timed-out');
	await assert.rejects(fs.stat(result.sourceSnapshot!.path), { code: 'ENOENT' });
});

test('Notebook cancellation inside the running phase does not count a requested program run', async () => {
	const abort = new AbortController();
	const phases: string[] = [];
	const script = `const net=require('net');const socket=net.createConnection(process.argv[3]);socket.on('connect',()=>socket.write(JSON.stringify({type:'started',pid:process.pid})+'\\n'));socket.once('data',()=>{process.stdout.write('unexpected execution');setInterval(()=>{},1000);});`;
	const result = await runNotebookWithNodeHelper(script, { maxRuntimeMs: 200, maxOutputBytes: 1024 }, 0, abort.signal, phase => {
		phases.push(phase);
		if (phase === 'running') { abort.abort(); }
	});
	assert.equal(result.status, 'cancelled');
	assert.deepEqual(phases, ['compiling', 'running']);
	assert.equal(result.runMs, undefined);
	assert.equal(result.exitCode, undefined);
	assert.equal(result.output, '');
	assert.equal(result.cleanupError, undefined);
});

test('Notebook accepted exit stops its runtime deadline while later output drains', async () => {
	const script = `const net=require('net');const socket=net.createConnection(process.argv[3]);socket.on('connect',()=>socket.write(JSON.stringify({type:'started',pid:process.pid})+'\\n'));socket.once('data',()=>{socket.write(JSON.stringify({type:'exit',code:0,runMs:12.5})+'\\n');setTimeout(()=>{process.stdout.write('tail');socket.end();},180);});`;
	const result = await runNotebookWithNodeHelper(script, { maxRuntimeMs: 60, maxOutputBytes: 1024 });
	assert.equal(result.status, 'completed');
	assert.equal(result.exitCode, 0);
	assert.equal(result.runMs, 12.5);
	assert.equal(result.output, 'tail');
	assert.equal(result.cleanupError, undefined);
});

test('Notebook preserves an accepted program result when the control channel subsequently fails', async () => {
	const abort = new AbortController();
	const script = `const net=require('net');const socket=net.createConnection(process.argv[3]);socket.on('connect',()=>socket.write(JSON.stringify({type:'started',pid:process.pid})+'\\n'));socket.once('data',()=>{socket.write(JSON.stringify({type:'exit',code:7,runMs:12.5})+'\\n'+JSON.stringify({type:'unknown'})+'\\n');setInterval(()=>{},1000);});`;
	const result = await runNotebookWithNodeHelper(script, { maxRuntimeMs: 200, maxOutputBytes: 1024 }, 0, abort.signal);
	assert.equal(result.status, 'unable-to-start');
	assert.equal(result.exitCode, 7);
	assert.equal(result.runMs, 12.5);
	assert.match(result.error!, /control message/i);
	assert.equal(abort.signal.aborted, false);
	assert.equal(result.cleanupError, undefined);
});

for (const exitFirst of [false, true]) {
	test(`Notebook ${exitFirst ? 'keeps helper duration when exit precedes cancellation' : 'keeps stopped duration when cancellation precedes late exit'}`, { timeout: 5000 }, async () => {
		const abort = new AbortController();
		let socket: net.Socket | undefined;
		let clock = 100;
		class Child extends EventEmitter {
			readonly stdin = new PassThrough(); readonly stdout = new PassThrough(); readonly stderr = new PassThrough();
			private killed = false;
			kill() {
				if (this.killed) { return; }
				this.killed = true;
				if (!exitFirst) { clock = 500; socket!.end('{"type":"exit","code":7,"runMs":9999}\n'); }
			}
			close() { this.stdout.end(); this.stderr.end(); this.emit('close', 0); }
		}
		const entry = path.resolve(__dirname, '../src/notebookProcess.js');
		const nativeRequire = createRequire(entry), exports: any = {};
		new vm.Script(`(function(require,exports,performance){${fsSync.readFileSync(entry, 'utf8')}\n})`).runInThisContext()((id: string) => {
			if (id !== 'child_process') { return nativeRequire(id); }
			return { spawn: (file: string, args: readonly string[]) => {
				const child = new Child();
				process.nextTick(() => {
					child.emit('spawn');
					if (file === 'fixture-compiler') { child.close(); return; }
					socket = net.createConnection(args[2]);
					socket.on('connect', () => socket!.write('{"type":"started","pid":42}\n'));
					socket.once('data', () => {
						clock = 125;
						if (exitFirst) { socket!.end('{"type":"exit","code":7,"runMs":9999}\n'); }
						else { abort.abort(); }
					});
					socket.on('end', () => { if (exitFirst) { clock = 500; abort.abort(); } });
					socket.on('close', () => child.close());
					socket.on('error', () => undefined);
				});
				return child;
			} };
		}, exports, { now: () => clock });
		try {
			const execute = exports.runNotebookProgram as typeof runNotebookProgram;
			const observations: import('becoder-execution').ExecutionEvent[] = [];
			const result = await execute({ code: 'captured', language: 'cpp', input: '', inputName: '', codeNumber: 1, cellId: 'duration-order', cwd: process.cwd() }, abort.signal, { phase: () => {}, output: () => {}, evidence: { start() {}, event(value) { observations.push(value); }, finish() {} } }, 'fixture-helper', () => ({ compiler: 'fixture-compiler', args: [], environment: {} }));
			assert.equal(result.status, 'cancelled');
			assert.equal(result.exitCode, 7);
			assert.equal(result.runMs, exitFirst ? 9999 : 25);
			const fact = observations.find(event => event.type === 'input-finished');
			assert.ok(fact?.type === 'input-finished');
			assert.deepStrictEqual(fact.result.exit, { kind: 'code', code: 7, helperRunMs: 9999 });
			assert.strictEqual(fact.result.duration?.ms, exitFirst ? 9999 : 25);
			assert.strictEqual(fact.result.duration?.basis, exitFirst ? 'helper-resume-to-exit' : 'observed-resume-to-first-stop');
			assert.strictEqual(fact.result.stop.effectiveReason, 'cancelled');
		} finally { socket?.destroy(); }
	});
}

test('Notebook keeps helper duration when child close precedes control result drain', { timeout: 5000 }, async () => {
	const order: string[] = [];
	let socket: net.Socket | undefined;
	let clock = 100;
	class Child extends EventEmitter {
		readonly stdin = new PassThrough(); readonly stdout = new PassThrough(); readonly stderr = new PassThrough();
		kill() { socket?.destroy(); this.close(); }
		close() { this.stdout.end(); this.stderr.end(); this.emit('close', 0); }
	}
	const entry = path.resolve(__dirname, '../src/notebookProcess.js');
	const nativeRequire = createRequire(entry), exports: any = {};
	new vm.Script(`(function(require,exports,performance){${fsSync.readFileSync(entry, 'utf8')}\n})`).runInThisContext()((id: string) => {
		if (id === './runnerInputControl') {
			const control = nativeRequire(id) as typeof import('../src/runnerInputControl');
			return { createRunnerInputSession: async (...args: Parameters<typeof control.createRunnerInputSession>) => {
				const callbacks = args[2];
				const session = await control.createRunnerInputSession(args[0], args[1], {
					...callbacks,
					onProgramExit: program => { order.push('program-exit'); callbacks.onProgramExit?.(program); }
				});
				return {
					launch: session.launch,
					armStartupTimeout: () => session.armStartupTimeout(),
					stop: () => session.stop(), fail: (error: Error) => session.fail(error),
					result: () => {
						order.push('control-drain');
						clock = 500;
						socket!.end('{"type":"exit","code":0,"runMs":9999}\n');
						return session.result();
					},
					dispose: () => session.dispose()
				};
			} };
		}
		if (id !== 'child_process') { return nativeRequire(id); }
		return { spawn: (file: string, args: readonly string[]) => {
			const child = new Child();
			process.nextTick(() => {
				child.emit('spawn');
				if (file === 'fixture-compiler') { child.close(); return; }
				socket = net.createConnection(args[2]);
				socket.on('connect', () => socket!.write('{"type":"started","pid":42}\n'));
				socket.once('data', () => { clock = 125; order.push('child-close'); child.close(); });
				socket.on('error', () => undefined);
			});
			return child;
		} };
	}, exports, { now: () => clock });
	try {
		const execute = exports.runNotebookProgram as typeof runNotebookProgram;
		const result = await execute({ code: 'captured', language: 'cpp', input: '', inputName: '', codeNumber: 1, cellId: 'close-before-drain', cwd: process.cwd() }, new AbortController().signal, { phase: () => {}, output: () => {} }, 'fixture-helper', () => ({ compiler: 'fixture-compiler', args: [], environment: {} }));
		assert.deepEqual(order, ['child-close', 'control-drain', 'program-exit']);
		assert.equal(result.status, 'completed');
		assert.equal(result.exitCode, 0);
		assert.equal(result.runMs, 9999);
		assert.equal(result.cleanupError, undefined);
	} finally { socket?.destroy(); }
});

test('Notebook program group rejects an async running phase before permission without unhandled rejection', { timeout: 10000 }, () => {
	const entry = path.resolve(__dirname, '../src/notebookProcess.js');
	const helper = `const net=require('net');const socket=net.createConnection(process.argv[3]);socket.on('connect',()=>socket.write(JSON.stringify({type:'started',pid:process.pid})+'\\n'));socket.once('data',bytes=>{process.stdout.write(bytes);socket.end(JSON.stringify({type:'exit',code:0,runMs:1})+'\\n');});`;
	const script = `const {runNotebookProgramGroup}=require(${JSON.stringify(entry)});const unhandled=[];process.on('unhandledRejection',error=>unhandled.push(String(error)));(async()=>{const result=await runNotebookProgramGroup({code:'captured',language:'cpp',cellId:'code',codeNumber:1,cwd:process.cwd(),inputs:[{text:'',name:'one',cellNumber:2}]},new AbortController().signal,{phase:(_index,phase)=>{if(phase==='running')return Promise.reject(new Error('group running rejected'));},output:()=>{},finished:()=>{}},process.execPath,(_source,output)=>({compiler:process.execPath,args:['-e','require("fs").writeFileSync(process.argv[1],'+${JSON.stringify(JSON.stringify(helper))}+')',output],environment:{...process.env}}));await new Promise(resolve=>setImmediate(resolve));process.stdout.write(JSON.stringify({result,unhandled}));})().catch(error=>{console.error(error);process.exitCode=1;});`;
	const child = spawnSync(process.execPath, ['-e', script], { cwd: process.cwd(), encoding: 'utf8', timeout: 8000, windowsHide: true });
	assert.equal(child.status, 0, child.stderr);
	const { result, unhandled } = JSON.parse(child.stdout);
	assert.equal(result.status, 'failed');
	assert.equal(result.results[0].status, 'unable-to-start');
	assert.match(result.results[0].error, /callbacks must be synchronous/i);
	assert.equal(result.results[0].output, '');
	assert.equal(result.results[0].exitCode, undefined);
	assert.equal(result.results[0].runMs, undefined);
	assert.deepEqual(unhandled, []);
});

const repositoryRoot = path.resolve(__dirname, '../../../../../../');
const stagedApplication = path.resolve(repositoryRoot, '../VSCode-win32-x64');
const compiler = process.env['BECODER_NOTEBOOK_COMPILER'] ?? path.join(stagedApplication, 'data/toolchains/ucrt64/bin/g++.exe');
const helper = process.env['BECODER_NOTEBOOK_HELPER'] ?? path.join(stagedApplication, 'resources/app/extensions/danielpinto8zz6.c-cpp-compile-run/dist/runner-input.exe');
const actual = { skip: !fsSync.existsSync(compiler) || !fsSync.existsSync(helper), timeout: 30000 };
const settings: RunnerSettings = { cStandard: 'c17', cppStandard: 'c++20', cFlags: [], cppFlags: [] };
test('Notebook program group compiles once and runs each frozen input in an independent process', actual, async () => {
	const execute = Reflect.get(notebookProcess, 'runNotebookProgramGroup') as (...args: any[]) => Promise<{ results: { output: string; status: string }[] }>;
	assert.equal(typeof execute, 'function');
	let preparations = 0, compiles = 0;
	const request = { code: '#include <cstdio>\nint main(){static int count=0;int n;scanf("%d",&n);printf("%d",n+(++count));}', language: 'cpp', cellId: 'code', codeNumber: 1, cwd: process.cwd(), notebookPath: path.join(process.cwd(), 'group.bcnb'), inputs: [{ text: '1', name: 'one', cellNumber: 2 }, { text: '2', name: 'two', cellNumber: 3 }] };
	const result = await execute(request, new AbortController().signal, { phase: (_index: number, phase: string) => { if (phase === 'compiling') { compiles++; } }, output: () => {}, finished: () => {} }, helper, (source: string, output: string, session: string, language: 'cpp', cwd: string) => {
		preparations++; return { compiler, args: buildCompilerArguments({ path: source, originalPath: path.join(cwd, path.basename(source)), language }, settings, output), environment: privateRunnerEnvironment(session, compiler) };
	});
	assert.equal(preparations, 1); assert.equal(compiles, 1);
	assert.deepEqual(result.results.map(value => [value.status, value.output]), [['completed', '2'], ['completed', '3']]);
});

test('Notebook grouped execution continues runtime failures and stops a cancelled batch before the next input', actual, async () => {
	const base = { code: '#include <cstdio>\nint main(){int n;scanf("%d",&n);if(n==0)return 2;printf("%d",n);}', language: 'cpp' as const, cellId: 'code', codeNumber: 1, cwd: process.cwd(), inputs: [{ text: '1', name: 'one', cellNumber: 2 }, { text: '0', name: 'two', cellNumber: 3 }, { text: '3', name: 'three', cellNumber: 4 }] };
	const prepare = (source: string, output: string, session: string, language: 'c' | 'cpp', cwd: string) => ({ compiler, args: buildCompilerArguments({ path: source, originalPath: path.join(cwd, path.basename(source)), language }, settings, output), environment: privateRunnerEnvironment(session, compiler) });
	const callbacks = { phase: () => {}, output: () => {}, finished: () => {} };
	const result = await notebookProcess.runNotebookProgramGroup(base, new AbortController().signal, callbacks, helper, prepare);
	assert.deepEqual(result.results.map(value => value.status), ['completed', 'runtime-error', 'completed']);
	assert.equal(result.results[1].compileShared, true);
	const abort = new AbortController();
	const cancelled = await notebookProcess.runNotebookProgramGroup(base, abort.signal, { ...callbacks, finished: () => abort.abort() }, helper, prepare);
	assert.equal(cancelled.results.length, 1); assert.equal(cancelled.status, 'cancelled');
	const failed = await notebookProcess.runNotebookProgramGroup({ ...base, code: '#error compilation_failure' }, new AbortController().signal, callbacks, helper, prepare);
	assert.equal(failed.results.length, 1); assert.equal(failed.status, 'compile-error');
});
test('Notebook actual GCC diagnostics identify the notebook and program without a temporary path', actual, async () => {
	const result = await runNotebookProgram({ code: 'int main() { broken }', language: 'cpp', input: '', inputName: '', cellId: 'bad', codeNumber: 3, notebookPath: path.join(process.cwd(), '动态规划.bcnb'), cwd: process.cwd() }, new AbortController().signal, { phase: () => {}, output: () => {} }, helper!, (source, output, session, language, cwd) => ({ compiler: compiler!, args: buildCompilerArguments({ path: source, originalPath: path.join(cwd, path.basename(source)), language }, settings, output), environment: privateRunnerEnvironment(session, compiler!) }));
	assert.equal(result.status, 'compile-error');
	assert.match(result.compileStderr, /动态规划-code3\.cpp/);
	assert.ok(!result.compileStderr.includes(path.dirname(result.sourceSnapshot!.path)));
	assert.equal(result.runMs, undefined);
});
test('Notebook merged output keeps cout, plain cerr and debug ANSI in actual write order', actual, async () => {
	const output: string[] = []; const streams = new Set<string>();
	const code = '#include<bits/stdc++.h>\nusing namespace std;\nint main() {\n  cout<<"out\\n"<<flush;\n  cerr<<"err\\n";\n  debug(88);\n  cout<<"tail\\n"<<flush;\n  return 0;\n}\n';
	const result = await runNotebookProgram({ code, language: 'cpp', input: '', inputName: 'merged', codeNumber: 1, cellId: 'program', inputCellId: 'input', cwd: process.cwd() }, new AbortController().signal, { phase: () => {}, output: (phase, stream, text) => { if (phase === 'running') { streams.add(stream); output.push(text); } } }, helper!, (source, target, session, language, cwd) => ({ compiler: compiler!, args: buildCompilerArguments({ path: source, originalPath: path.join(cwd, 'program.cpp'), language }, { ...settings, cppFlags: ['-DDEBUG'] }, target), environment: privateRunnerEnvironment(session, compiler!) }));
	assert.equal(result.status, 'completed');
	assert.equal(result.helperStderr, '');
	assert.equal(result.output!.replace(/\r/g, '').replace(/\u001b\[[0-9;]*m/g, ''), 'out\nerr\n88: 88\ntail\n');
	assert.match(result.output!, /^out\r?\nerr\r?\n\u001b\[35m88: /);
	assert.deepEqual([...streams], ['merged']); assert.equal(output.join(''), result.output);
	assert.ok(result.compileMs! >= 0); assert.ok(result.runMs! >= 0);
});
test('Notebook actual C compilation and empty stdin complete without a C++ wrapper', actual, async () => {
	const cCompiler = path.join(path.dirname(compiler!), 'gcc.exe');
	const code = '#include<stdio.h>\nint main() {\n  int x;\n  printf("%d",scanf("%d",&x)==EOF);\n  return 0;\n}\n';
	const result = await runNotebookProgram({ code, language: 'c', input: '', inputName: 'empty', codeNumber: 1, cellId: 'c-cell', cwd: process.cwd() }, new AbortController().signal, { phase: () => {}, output: () => {} }, helper!, (source, output, session, language, cwd) => ({ compiler: cCompiler, args: buildCompilerArguments({ path: source, originalPath: path.join(cwd, 'program.c'), language }, settings, output), environment: privateRunnerEnvironment(session, cCompiler) }));
	assert.equal(result.status, 'completed'); assert.equal(result.output, '1'); assert.equal(result.exitCode, 0);
});

test('Notebook actual GCC run sees selected stdin EOF, local include, cwd, stderr and exit 125', actual, async () => {
	const fixture = await fs.mkdtemp(path.join(tmpdir(), 'becoder-notebook-execution-'));
	try {
		await fs.writeFile(path.join(fixture, 'local.h'), '#define LOCAL_VALUE 7\n');
		const code = '#include<bits/stdc++.h>\n#include"local.h"\nusing namespace std;\nint main() {\n  int x,sum=0;\n  while (cin>>x) sum+=x;\n  cout<<sum+LOCAL_VALUE<<\'\\n\';\n  cerr<<"actual stderr\\n";\n  ofstream("result.txt")<<"cwd";\n  return 125;\n}\n';
		const result = await runNotebookProgram({ code, language: 'cpp', input: '2 3\n', inputName: 'selected', codeNumber: 1, cellId: 'one', cwd: fixture }, new AbortController().signal, { phase: () => {}, output: () => {} }, helper!, (source, output, session, language, cwd) => ({ compiler: compiler!, args: buildCompilerArguments({ path: source, originalPath: path.join(cwd, 'program.cpp'), language }, settings, output), environment: privateRunnerEnvironment(session, compiler!) }));
		assert.equal(result.status, 'runtime-error'); assert.equal(result.exitCode, 125);
		assert.equal(result.output.replace(/\r/g, ''), '12\nactual stderr\n'); assert.equal(result.helperStderr, '');
		assert.equal(await fs.readFile(path.join(fixture, 'result.txt'), 'utf8'), 'cwd');
		assert.equal(result.inputName, 'selected'); assert.equal(result.cleanupError, undefined);
		await assert.rejects(fs.stat(result.sourceSnapshot!.path), { code: 'ENOENT' });
	} finally { await fs.rm(fixture, { recursive: true }); }
});
test('Notebook actual running cancellation terminates the helper and cleans its private executable', actual, async () => {
	const abort = new AbortController();
	const code = '#include<bits/stdc++.h>\nusing namespace std;\nint main() {\n  cout<<"started"<<flush;\n  for (;;) this_thread::sleep_for(chrono::milliseconds(10));\n  return 0;\n}\n';
	const result = await runNotebookProgram({ code, language: 'cpp', input: '', inputName: '', codeNumber: 1, cellId: 'two', cwd: process.cwd() }, abort.signal, { phase: () => {}, output: (_phase, _stream, text) => { if (text.includes('started')) { abort.abort(); } } }, helper!, (source, output, session, language, cwd) => ({ compiler: compiler!, args: buildCompilerArguments({ path: source, originalPath: path.join(cwd, 'program.cpp'), language }, settings, output), environment: privateRunnerEnvironment(session, compiler!) }));
	assert.equal(result.status, 'cancelled'); assert.ok(result.output.includes('started')); assert.equal(result.cleanupError, undefined);
	await assert.rejects(fs.stat(result.sourceSnapshot!.path), { code: 'ENOENT' });
});
test('Notebook actual non-output loop is stopped by the two-second runtime limit', { ...actual, timeout: 10000 }, async () => {
	const code = 'int main() { for (;;) {} }\n';
	const result = await runNotebookProgram({ code, language: 'cpp', input: '', inputName: '', codeNumber: 1, cellId: 'time-limit', cwd: process.cwd() }, new AbortController().signal, { phase: () => {}, output: () => {} }, helper!, (source, output, session, language, cwd) => ({ compiler: compiler!, args: buildCompilerArguments({ path: source, originalPath: path.join(cwd, 'program.cpp'), language }, settings, output), environment: privateRunnerEnvironment(session, compiler!) }));
	assert.equal(result.status, 'timed-out'); assert.equal(result.runtimeLimitMs, 2000); assert.ok(result.runMs! >= 1900); assert.ok(result.runMs! < 5000);
});
test('Notebook output cap stops the actual program and retains only bounded output', actual, async () => {
	const code = '#include<bits/stdc++.h>\nusing namespace std;\nint main() {\n  string chunk(65536, \'x\');\n  while (true) cout<<chunk<<flush;\n}\n';
	const result = await runNotebookProgram({ code, language: 'cpp', input: '', inputName: '', codeNumber: 1, cellId: 'three', cwd: process.cwd() }, new AbortController().signal, { phase: () => {}, output: () => {} }, helper!, (source, output, session, language, cwd) => ({ compiler: compiler!, args: buildCompilerArguments({ path: source, originalPath: path.join(cwd, 'program.cpp'), language }, settings, output), environment: privateRunnerEnvironment(session, compiler!) }));
	assert.equal(result.status, 'output-limit'); assert.equal(result.helperStderr, '');
	assert.equal(result.outputLimitBytes, 262144); assert.equal(Buffer.byteLength(result.output), 262144); assert.ok(result.omittedBytes > 0); assert.equal(result.truncated, true);
});
