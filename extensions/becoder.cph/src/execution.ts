/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import type { ExecutionFinish, ExecutionDiagnostic, ExecutionCleanup, InputExecutionFacts } from 'becoder-execution';
import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import type { CompilationPlan, CompilationSourceSnapshot, CreateInputSession, RuntimeEvidence } from './toolchain';
import { ImportedProblem } from './problem';
import { judgeSample, SampleExecution, SampleVerdict } from './judge';
import { CphInputExecution, runCphInput } from './inputExecution';

const outputLimit = 16 * 1024 * 1024;

export interface ExecutionPreferences {
	timeOut: number;
	ignoreSTDERROR: boolean;
	pythonCommand: string;
}

export interface CheckerRun extends SampleExecution { readonly command: string }

export interface CphExecutionOptions {
	readonly evidence?: () => RuntimeEvidence | undefined;
	readonly prepareCompilation: (source: string, output: string, session: string) => Promise<CompilationPlan> | CompilationPlan;
	readonly dataRoot: string;
	readonly createInputSession: CreateInputSession;
	readonly onSampleStarted?: (index: number) => void;
	readonly onCheckerStarted?: () => void;
	readonly onCompileStarted?: () => void;
	readonly onCompileFinished?: () => void;
	readonly onSampleFinished?: (index: number, sample: JudgeRun['samples'][number]) => void;
	readonly preferences?: (source: string) => ExecutionPreferences;
}

export interface JudgeRun {
	readonly sourceSnapshot?: CompilationSourceSnapshot;
	readonly error?: string;
	readonly compile: SampleExecution;
	readonly samples: readonly { readonly result: CphInputExecution; readonly verdict: SampleVerdict; readonly checkerRun?: CheckerRun }[];
}

/** One request owns one private binary; source-adjacent Runner artifacts are never read. */
export class CphExecutor {
	private controller: AbortController | undefined;
	private disposed = false;

	constructor(private readonly options: CphExecutionOptions) { }

	async judge(problem: ImportedProblem & { customCheckerPath?: string }, sourcePath: string, compileOnly = false, sampleNumbers: readonly number[] = problem.tests.map((_, index) => index + 1), operation: 'test-one' | 'test-all' = 'test-all'): Promise<JudgeRun> {
		if (this.controller || this.disposed) { throw new Error('CPH is busy or disposed.'); }
		if (!/\.(c|cpp|cc|cxx)$/i.test(sourcePath) || problem.interactive || problem.input.type !== 'stdin' || problem.output.type !== 'stdout') {
			throw new Error('Only non-interactive C/C++ stdin/stdout problems are supported.');
		}
		if (!compileOnly && !problem.tests.length) { throw new Error('There are no sample tests.'); }
		const controller = new AbortController();
		this.controller = controller;
		let session: string | undefined;
		let evidence: RuntimeEvidence | undefined;
		let outcome: ExecutionFinish = { status: 'failed', diagnostics: [], cleanup: [] };
		const diagnostics: ExecutionDiagnostic[] = [];
		const cleanup: ExecutionCleanup[] = [];
		let privateCheckerFailure = false;
		let run: (Omit<JudgeRun, 'error'> & { error?: string }) | undefined;
		let errorMessage: string | undefined;
		let retainSession = false;
		let compilationRequested = false;
		let compilationReported = false;
		const reportError = (message: string) => {
			errorMessage = errorMessage ? `${errorMessage}\n${message}` : message;
			if (run) { run.error = errorMessage; }
		};
		try {
			problem = structuredClone(problem);
			const preferences = this.options.preferences?.(sourcePath);
			const timeout = preferences?.timeOut ?? problem.timeLimit;
			if (!Number.isInteger(timeout) || timeout < 1 || timeout > 2147483647) { throw new Error('Invalid CPH timeout.'); }
			fs.mkdirSync(this.options.dataRoot, { recursive: true });
			if (fs.lstatSync(this.options.dataRoot).isSymbolicLink()) { throw new Error('Linked CPH session root.'); }
			session = fs.mkdtempSync(path.join(fs.realpathSync(this.options.dataRoot), 'request-'));
			fs.mkdirSync(path.join(session, 'tmp'));
			fs.mkdirSync(path.join(session, 'user'));
			const executable = path.join(session, 'program.exe');
			const toolchain = await this.options.prepareCompilation(sourcePath, executable, session);
			if (controller.signal.aborted) { throw new Error('CPH compilation cancelled.'); }
			for (const name of ['TEMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA']) {
				fs.mkdirSync(toolchain.environment[name], { recursive: true });
			}
			this.options.onCompileStarted?.();
			try { evidence = compileOnly ? undefined : this.options.evidence?.(); } catch { /* Optional observation. */ }
			if (evidence) {
				const observer = evidence;
				evidence = { start: (snapshot, metadata) => { try { observer.start(snapshot, metadata); } catch { } }, event: value => { try { observer.event(value); } catch { } }, finish: outcome => { try { void Promise.resolve(observer.finish(outcome)).catch(() => { }); } catch { } } };
			}
			if (toolchain.sourceSnapshot) { evidence?.start(toolchain.sourceSnapshot, { source: 'cph', language: /\.c$/i.test(sourcePath) ? 'c' : 'cpp', compiler: toolchain.compiler, args: [...toolchain.args], compilerCwd: path.dirname(sourcePath), runtimeCwd: session, inputs: problem.tests.map((test, index) => ({ index, testCaseNumber: sampleNumbers[index], input: test.input, expectedOutput: test.output })), operation }); }
			compilationRequested = true;
			const rawCompile = await runProcess(toolchain.compiler, [...toolchain.args], path.dirname(sourcePath), toolchain.environment, 120000, controller.signal, true,
				(stream, bytes) => evidence?.event({ type: 'stream', phase: 'compiling', stream, bytesBase64: bytes.toString('base64') }));
			const sourceSnapshot = toolchain.sourceSnapshot;
			const paths = sourceSnapshot ? [...new Set([sourceSnapshot.path, sourceSnapshot.path.replace(/\\/g, '/')])] : [];
			const mapPath = (text: string) => paths.reduce((value, from) => value.split(from).join(sourceSnapshot!.originalPath), text);
			const compile = { ...rawCompile, stdout: mapPath(rawCompile.stdout), stderr: mapPath(rawCompile.stderr) };
			evidence?.event({ type: 'compiled', result: {
				status: compile.cancelled ? 'cancelled' : compile.outputLimitExceeded ? 'output-limit' : compile.timedOut ? 'timed-out' : compile.launchError ? 'start-failed' : compile.exitCode === 0 ? 'succeeded' : 'failed',
				exit: compile.launchError ? undefined : compile.exitCode !== null ? { kind: 'code', code: compile.exitCode } : compile.signal ? { kind: 'signal', signal: compile.signal } : undefined,
				stop: { cancelled: compile.cancelled, timedOut: compile.timedOut, outputLimitExceeded: compile.outputLimitExceeded, ...(compile.cancelled ? { effectiveReason: 'cancelled' } : compile.outputLimitExceeded ? { effectiveReason: 'output-limit' } : compile.timedOut ? { effectiveReason: 'time-limit' } : {}) },
				...(compile.durationMs !== undefined ? { duration: { ms: compile.durationMs, basis: 'cph-request-to-settled' } } : {}),
				diagnostics: compile.launchError ? [{ scope: { kind: 'batch' }, stage: 'compile-start', message: compile.launchError }] : []
			} });
			compilationReported = true;
			this.options.onCompileFinished?.();
			const samples: { result: CphInputExecution; verdict: SampleVerdict; checkerRun?: CheckerRun }[] = [];
			if (compile.exitCode !== 0 || compile.launchError || compile.cancelled || compile.timedOut || compile.outputLimitExceeded) {
				outcome = { status: compile.cancelled ? 'cancelled' : 'compile-failed', diagnostics, cleanup };
				return run = { compile, samples, sourceSnapshot, error: errorMessage };
			}
			if (!fs.statSync(executable).isFile()) { throw new Error('Compiler produced no executable.'); }
			if (compileOnly) { outcome = { status: 'completed', diagnostics, cleanup }; return run = { compile, samples, sourceSnapshot, error: errorMessage }; }
			for (const [index, sample] of problem.tests.entries()) {
				if (controller.signal.aborted) { break; }
				const input = path.join(session, 'input');
				fs.writeFileSync(input, sample.input, 'utf8');
				const result = await runCphInput({ createInputSession: this.options.createInputSession, executable, inputPath: input, cwd: session, env: toolchain.environment, timeoutMs: timeout, signal: controller.signal,
					onStarted: () => { evidence?.event({ type: 'input-resume-requested', index }); this.options.onSampleStarted?.(index); },
					onOutput: (stream, bytes) => evidence?.event({ type: 'stream', phase: 'running', index, stream, bytesBase64: bytes.toString('base64') }) });
				const resumeFailed = !result.programResult && result.executionError?.kind === 'helper' && result.executionError.stage === 'resume';
				const inputCleanup: ExecutionCleanup[] = result.cleanupError ? [{ scope: { kind: 'input', index }, status: 'failed', message: result.cleanupError }]
					: result.terminationUnconfirmed ? [] : [{ scope: { kind: 'input', index }, status: 'succeeded' }];
				if (result.terminationUnconfirmed) { inputCleanup.push({ scope: { kind: 'input', index }, status: 'retained', reason: 'termination-unconfirmed' }); }
				const inputFacts: InputExecutionFacts = {
					boundary: result.started ? 'resume-requested' : 'not-requested',
					...(result.programResult ? { exit: { kind: 'code', code: result.programResult.exitCode, helperRunMs: result.programResult.runMs } } : {}),
					stop: { cancelled: result.cancelled, timedOut: result.timedOut, outputLimitExceeded: result.outputLimitExceeded, ...(result.cancelled ? { effectiveReason: 'cancelled' } : result.outputLimitExceeded ? { effectiveReason: 'output-limit' } : result.timedOut ? { effectiveReason: 'time-limit' } : {}) },
					...(!resumeFailed && result.durationMs !== undefined && result.durationBasis ? { duration: { ms: result.durationMs, basis: result.durationBasis } } : {}),
					diagnostics: result.executionError ? [{ scope: { kind: 'input', index }, stage: result.started && !resumeFailed ? 'protocol' : 'program-start', message: result.executionError.message }] : [],
					cleanup: inputCleanup
				};
				evidence?.event({ type: 'input-finished', index, result: inputFacts });
				if (result.terminationUnconfirmed) {
					retainSession = true;
					reportError(result.launchError ?? 'Helper termination was not confirmed.');
				}
				if (result.cancelled && !result.started) {
					if (result.launchError && !result.terminationUnconfirmed) { reportError(result.launchError); }
					break;
				}
				// Student process facts survive a subsequent checker/configuration failure.
				let verdict = judgeSample(sample.output, result);
				let checkerRun: CheckerRun | undefined;
				if (preferences?.ignoreSTDERROR === false && result.stderr && (verdict === 'passed' || verdict === 'wrong-answer')) { verdict = 'runtime-error'; }
				if (problem.customCheckerPath?.trim() && controller.signal.aborted && (verdict === 'passed' || verdict === 'wrong-answer')) { verdict = 'cancelled'; diagnostics.push({ scope: { kind: 'input', index }, stage: 'check', category: 'cancelled' }); }
				if (problem.customCheckerPath?.trim() && (verdict === 'passed' || verdict === 'wrong-answer')) {
					let checkerStage: 'configuration-failed' | 'execution-failed' = 'configuration-failed';
					try {
					const checker = path.resolve(path.dirname(sourcePath), problem.customCheckerPath.trim());
					if (!fs.statSync(checker).isFile()) { throw new Error(`Custom checker script not found: ${checker}`); }
					const output = path.join(session, 'output');
					fs.writeFileSync(output, result.stdout, 'utf8');
					const configured = preferences?.pythonCommand || 'python3';
					const python = process.platform === 'win32' && configured === 'python3' ? 'python' : configured;
					const args = [checker, input, output];
					// Owner-approved exception: CPH Python checkers use the user's Python environment.
					checkerStage = 'execution-failed';
					const pending = runProcess(python, args, path.dirname(checker), { ...process.env, DEBUG: 'true', CPH: 'true' }, timeout, controller.signal, true);
					this.options.onCheckerStarted?.();
					const checked = await pending;
					if (checked.cancelled || checked.launchError || checked.signal) { diagnostics.push({ scope: { kind: 'input', index }, stage: 'check', category: checked.cancelled ? 'cancelled' : 'execution-failed' }); }
					checkerRun = { ...checked, command: [python, ...args].map(value => JSON.stringify(value)).join(' ') };
					verdict = checked.cancelled ? 'cancelled' : checked.timedOut ? 'time-limit' : checked.outputLimitExceeded ? 'output-limit'
						: checked.launchError || checked.signal ? 'runtime-error' : checked.exitCode === 0 ? 'passed' : 'wrong-answer';
					} catch (error) { privateCheckerFailure = true; diagnostics.push({ scope: { kind: 'input', index }, stage: 'check', category: checkerStage }); throw error; }
				}
				samples.push({ result, verdict, checkerRun });
				evidence?.event({ type: 'input-checked', index, verdict });
				this.options.onSampleFinished?.(index, { result, verdict, checkerRun });
				if (result.terminationUnconfirmed) { break; }
			}
			outcome = { status: controller.signal.aborted ? 'cancelled' : retainSession ? 'failed' : 'completed', diagnostics, cleanup };
			return run = { compile, samples, sourceSnapshot, error: errorMessage };
		} catch (error) {
			if (compilationRequested && !compilationReported) {
				evidence?.event({ type: 'compiled', result: { status: 'start-failed', stop: { cancelled: controller.signal.aborted, timedOut: false, outputLimitExceeded: false }, diagnostics: [{ scope: { kind: 'batch' }, stage: 'compile-start', message: error instanceof Error ? error.message : String(error) }] } });
			}
			if (!privateCheckerFailure) { diagnostics.push({ scope: { kind: 'batch' }, stage: 'prepare', message: error instanceof Error ? error.message : String(error) }); }
			outcome = { status: controller.signal.aborted ? 'cancelled' : 'failed', diagnostics, cleanup };
			throw error;
		} finally {
			try {
				// Private random request directory; never published to the user project.
				if (session) {
					if (retainSession) { cleanup.push({ scope: { kind: 'batch' }, status: 'retained', reason: 'termination-unconfirmed' }); reportError(`CPH session retained because helper termination was not confirmed: ${session}`); }
					else {
						try { fs.rmSync(session, { recursive: true }); cleanup.push({ scope: { kind: 'batch' }, status: 'succeeded' }); }
						catch (error) { const message = `Failed to clean CPH session ${session}: ${error instanceof Error ? error.message : String(error)}`; cleanup.push({ scope: { kind: 'batch' }, status: 'failed', message }); reportError(message); }
					}
				}
				evidence?.finish({ ...outcome, diagnostics, cleanup });
			} finally { this.controller = undefined; }
		}
	}

	cancel(): void { this.controller?.abort(); }
	dispose(): void { this.disposed = true; this.cancel(); }
}

async function runProcess(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, signal: AbortSignal, compiler = false, onOutput?: (stream: 'stdout' | 'stderr', bytes: Buffer) => void): Promise<SampleExecution> {
	return new Promise(resolve => {
		const startedAt = Date.now();
		const child = spawn(file, args, { cwd, env, windowsHide: true, shell: false, stdio: 'pipe' });
		let spawned = false;
		child.once('spawn', () => { spawned = true; });
		const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? process.env.SystemRoot ?? process.env.SYSTEMROOT ?? process.env.windir;
		const output: Buffer[][] = [[], []];
		const sizes = [0, 0];
		let timedOut = false;
		let cancelled = false;
		let outputLimitExceeded = false;
		let launchError: string | undefined;
		let stopping: Promise<void> | undefined;
		const stop = () => {
			if (stopping) { return; }
			stopping = new Promise<void>(done => {
				if (compiler && child.pid && child.exitCode === null && systemRoot) {
					const killer = spawn(path.join(systemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', shell: false });
					killer.once('error', () => { child.kill(); done(); });
					killer.once('close', () => { child.kill(); done(); });
				} else {
					// Helper owns a KILL_ON_JOB_CLOSE job, including program descendants.
					child.kill();
					done();
				}
			});
		};
		const abort = () => { cancelled = true; stop(); };
		const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
		for (const [index, stream] of [child.stdout, child.stderr].entries()) {
			stream.on('data', (chunk: Buffer) => {
				onOutput?.(index === 0 ? 'stdout' : 'stderr', chunk);
				const remaining = outputLimit - sizes[index];
				if (chunk.length > remaining) { outputLimitExceeded = true; stop(); }
				if (remaining > 0) {
					const accepted = chunk.subarray(0, remaining);
					output[index].push(accepted);
					sizes[index] += accepted.length;
				}
			});
		}
		child.stdin.on('error', () => undefined);
		child.stdin.end();
		child.once('error', error => { launchError = error.message; });
		child.once('close', async (exitCode, exitSignal) => {
			clearTimeout(timer);
			signal.removeEventListener('abort', abort);
			await stopping;
			resolve({ durationMs: spawned ? Date.now() - startedAt : undefined, stdout: Buffer.concat(output[0]).toString('utf8'), stderr: Buffer.concat(output[1]).toString('utf8'), exitCode,
				signal: exitSignal, timedOut, cancelled, outputLimitExceeded, launchError });
		});
		signal.addEventListener('abort', abort, { once: true });
		if (signal.aborted) { abort(); }
	});
}
