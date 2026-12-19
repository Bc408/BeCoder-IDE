/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CompilationFacts, ExecutionDiagnostic, ExecutionCleanup, InputExecutionFacts, ProgramExit, ProcessExit } from 'becoder-execution';
import type { CompilationSourceSnapshot } from './compilationSnapshot';
import { safeExecutionObserver, type ExecutionObserver as RuntimeEvidence } from './executionResults';
import type { BigIntStats } from 'fs';
import * as fs from 'fs/promises';
import { setTimeout as delay } from 'timers/promises';
import * as path from 'path';
import { tmpdir } from 'os';
import { createHash } from 'crypto';
import { spawn } from 'child_process';
import { StringDecoder } from 'string_decoder';
import { createRunnerInputSession, type RunnerInputFailure, type RunnerInputSession } from './runnerInputControl';
import { terminateProcessTree } from './runnerProcess';
export interface NotebookRunRequest { code: string; language: 'c' | 'cpp'; input: string; inputName: string; cellId: string; codeNumber: number; codeCellNumber?: number; inputCellId?: string; cwd: string; notebookPath?: string; notebookName?: string }
export interface NotebookRunCallbacks { phase(phase: 'compiling' | 'running'): void; output(phase: 'compiling' | 'running', stream: 'stdout' | 'stderr' | 'merged', text: string): void; evidence?: RuntimeEvidence }
export interface NotebookRunResult { status: 'completed' | 'compile-error' | 'runtime-error' | 'timed-out' | 'output-limit' | 'cancelled' | 'unable-to-start'; code: string; input: string; inputName: string; compileStdout: string; compileStderr: string; output: string; helperStderr: string; compileMs?: number; compileShared?: boolean; runMs?: number; runtimeLimitMs: number; outputLimitBytes: number; exitCode?: number; error?: string; truncated: boolean; omittedBytes: number; startedAt: number; endedAt: number; sourceSnapshot?: CompilationSourceSnapshot; cleanupError?: string }
export interface NotebookRunLimits { maxRuntimeMs: number; maxOutputBytes: number }
const defaultLimits: NotebookRunLimits = { maxRuntimeMs: 2000, maxOutputBytes: 262144 };
export interface NotebookPlan { compiler: string; args: readonly string[]; environment: Record<string, string> }
type PrepareNotebook = (source: string, output: string, session: string, language: 'c' | 'cpp', cwd: string) => NotebookPlan;
type CompiledNotebook = { exit?: ProcessExit; code: number | null; stdout: string; stderr: string; error?: string; duration?: number };
interface NotebookCompilationSession { directory: string; plan?: NotebookPlan; compiled?: CompiledNotebook }
export interface NotebookProgramGroupRequest extends Omit<NotebookRunRequest, 'input' | 'inputName' | 'inputCellId'> { inputs: { text: string; name: string; cellNumber?: number; cellId?: string }[] }
export interface NotebookProgramCallbacks { phase(index: number, phase: 'compiling' | 'running'): void; output(index: number, phase: 'compiling' | 'running', stream: 'stdout' | 'stderr' | 'merged', text: string): void; finished(index: number, result: NotebookRunResult): void; evidence?: RuntimeEvidence }
export interface IExecutionProgramResult { results: NotebookRunResult[]; status: 'completed' | 'compile-error' | 'cancelled' | 'failed'; cleanupError?: string }

// A Windows Job can outlive its helper briefly while the OS releases program.exe.
// Only retry removal of the original private directory, never a replacement at the same path.
async function retireNotebookDirectory(directory: string, identity: BigIntStats, remove: boolean): Promise<void> {
	const retryDelays = [20, 50, 100, 200];
	for (let attempt = 0; ; attempt++) {
		const current = await fs.lstat(directory, { bigint: true });
		if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== identity.dev || current.ino !== identity.ino) {
			throw new Error('Notebook private directory identity changed.');
		}
		if (!remove) {
			return;
		}
		try {
			await fs.rm(directory, { recursive: true });
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (attempt >= retryDelays.length || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'ENOTEMPTY')) {
				throw error;
			}
			await delay(retryDelays[attempt]);
		}
	}
}

export async function runNotebookProgram(request: NotebookRunRequest, signal: AbortSignal, callbacks: NotebookRunCallbacks, helper: string, prepare: PrepareNotebook, limits: NotebookRunLimits = defaultLimits, reuse?: NotebookCompilationSession): Promise<NotebookRunResult> {
	const captured = structuredClone(request);
	callbacks = { ...callbacks, evidence: safeExecutionObserver(callbacks.evidence) };
	const result: NotebookRunResult = { status: 'unable-to-start', code: captured.code, input: captured.input, inputName: captured.inputName, compileStdout: '', compileStderr: '', output: '', helperStderr: '', runtimeLimitMs: limits.maxRuntimeMs, outputLimitBytes: limits.maxOutputBytes, truncated: false, omittedBytes: 0, startedAt: Date.now(), endedAt: Date.now() };
	const session = reuse?.directory ?? await fs.mkdtemp(path.join(tmpdir(), 'bcnb-'));
	const identity = await fs.lstat(session, { bigint: true });
	let compilation: CompilationFacts | undefined;
	let compilationRequested = false;
	let programExit: ProgramExit | undefined;
	let boundary: InputExecutionFacts['boundary'] = 'not-requested';
	let programDuration: InputExecutionFacts['duration'];
	let timedOut = false, outputLimitReached = false;
	const diagnostics: ExecutionDiagnostic[] = [], cleanup: ExecutionCleanup[] = [];
	try {
		signal.throwIfAborted();
		if (!['c', 'cpp'].includes(captured.language) || !path.isAbsolute(captured.cwd) || !(await fs.stat(captured.cwd)).isDirectory()) { throw new Error('Invalid Notebook execution base or language.'); }
		if (!Number.isSafeInteger(captured.codeNumber) || captured.codeNumber < 1) { throw new Error('Invalid Notebook code block number.'); }
		// The random parent isolates concurrent runs; the basename identifies the captured program.
		const name = path.basename(captured.notebookPath ?? captured.notebookName ?? 'Untitled').replace(/\.bcnb$/i, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 64).replace(/[. ]+$/, '') || 'Untitled';
		const source = path.join(session, `${name}-code${captured.codeNumber}.${captured.language === 'c' ? 'c' : 'cpp'}`);
		const program = path.join(session, 'program.exe'); const input = path.join(session, 'input.snapshot');
		const bytes = Buffer.from(captured.code, 'utf8');
		if (!reuse?.compiled) { await fs.writeFile(source, bytes, { flag: 'wx' }); }
		await fs.writeFile(input, Buffer.from(captured.input, 'utf8'), { flag: reuse ? 'w' : 'wx' });
		const originalPath = captured.notebookPath ?? path.join(captured.cwd, path.basename(source));
		let canonicalPath = originalPath;
		if (captured.notebookPath) { try { canonicalPath = await fs.realpath(captured.notebookPath); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; } } }
		result.sourceSnapshot = { originalPath, canonicalPath, path: source, capturedAt: result.startedAt, byteLength: bytes.length, bytesBase64: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex') };
		const plan = reuse?.plan ?? prepare(source, program, session, captured.language, captured.cwd);
		if (reuse) { reuse.plan = plan; }
		// GCC reports this short relative filename. Local includes still use the original -iquote directory.
		const compilerArgs = plan.args.map(argument => argument === source ? '.' + path.sep + path.basename(source) : argument);
		for (const name of ['TEMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA']) { if (plan.environment[name]) { await fs.mkdir(plan.environment[name], { recursive: true }); } }
		const child = async (file: string, args: readonly string[], phase: 'compiling' | 'running', operationSignal = signal, outputLimit?: number, onOutputLimit?: () => void, onSpawnError?: (error: Error) => void): Promise<CompiledNotebook> => {
			operationSignal.throwIfAborted();
			return new Promise(resolve => {
				const process = spawn(file, [...args], { cwd: phase === 'compiling' ? session : captured.cwd, env: plan.environment, windowsHide: true, shell: false, stdio: 'pipe' });
				const buffers: Buffer[][] = [[], []]; const sizes = [0, 0]; const decoders = [new StringDecoder('utf8'), new StringDecoder('utf8')];
				let failure: string | undefined; let stopping: Promise<void> | undefined; let total = 0; let outputLimitReached = false;
				let started: number | undefined;
				process.once('spawn', () => { started = performance.now(); });
				const abort = () => { stopping ??= phase === 'compiling' ? terminateProcessTree(process) : Promise.resolve().then(() => { process.kill(); }); };
				for (const [index, stream] of [process.stdout, process.stderr].entries()) {
					stream.on('data', (chunk: Buffer) => {
						const name = phase === 'running' && index === 0 ? 'merged' : index === 0 ? 'stdout' : 'stderr';
						const limitedProgramOutput = outputLimit !== undefined && phase === 'running' && index === 0;
						const remaining = limitedProgramOutput ? outputLimit - total : 8 * 1024 * 1024 - sizes[index];
						const accepted = chunk.subarray(0, Math.max(0, remaining));
						if (accepted.length !== chunk.length) {
							result.truncated = true; result.omittedBytes += chunk.length - accepted.length;
							if (limitedProgramOutput && !outputLimitReached) { outputLimitReached = true; onOutputLimit?.(); }
						}
						if (accepted.length) {
							if (phase === 'compiling') { callbacks.evidence?.event({ type: 'stream', phase: 'compiling', stream: index === 0 ? 'stdout' : 'stderr', bytesBase64: accepted.toString('base64') }); }
							else if (index === 0) { callbacks.evidence?.event({ type: 'stream', phase: 'running', index: 0, stream: 'merged', bytesBase64: accepted.toString('base64') }); }
							buffers[index].push(accepted); sizes[index] += accepted.length; if (limitedProgramOutput) { total += accepted.length; } callbacks.output(phase, name, decoders[index].write(accepted));
						}
						if (accepted.length !== chunk.length) {
							if (phase === 'compiling') { callbacks.evidence?.event({ type: 'stream', phase: 'compiling', stream: index === 0 ? 'stdout' : 'stderr', bytesBase64: '', sourceOmittedBytes: chunk.length - accepted.length }); }
							else if (index === 0) { callbacks.evidence?.event({ type: 'stream', phase: 'running', index: 0, stream: 'merged', bytesBase64: '', sourceOmittedBytes: chunk.length - accepted.length }); }
						}
					});
				}
				process.stdin.on('error', () => { }); process.stdin.end();
				process.once('error', error => { failure = error.message; onSpawnError?.(error); });
				process.once('close', async (code, signal) => {
					operationSignal.removeEventListener('abort', abort); await stopping;
					for (const [index, decoder] of decoders.entries()) { const text = decoder.end(); if (text) { callbacks.output(phase, phase === 'running' && index === 0 ? 'merged' : index === 0 ? 'stdout' : 'stderr', text); } }
					resolve({ code, exit: failure || started === undefined ? undefined : code !== null ? { kind: 'code', code } : signal ? { kind: 'signal', signal } : undefined, stdout: Buffer.concat(buffers[0]).toString('utf8'), stderr: Buffer.concat(buffers[1]).toString('utf8'), error: failure, duration: started === undefined ? undefined : performance.now() - started });
				});
				operationSignal.addEventListener('abort', abort, { once: true }); if (operationSignal.aborted) { abort(); }
			});
		};
		const reused = !!reuse?.compiled;
		if (!reused) { callbacks.phase('compiling'); }
		callbacks.evidence?.start(result.sourceSnapshot, { source: 'notebook', operation: 'run-inputs', notebookPath: captured.notebookPath, notebookName: captured.notebookName, cellId: captured.cellId, codeNumber: captured.codeNumber, codeCellNumber: captured.codeCellNumber, language: captured.language, compiler: plan.compiler, args: compilerArgs, compilerCwd: session, runtimeCwd: captured.cwd, inputs: [{ index: 0, name: captured.inputName, text: captured.input, ...(captured.inputCellId !== undefined ? { cellId: captured.inputCellId } : {}) }] });
		compilationRequested = !reused;
		const compiled = reuse?.compiled ?? await child(plan.compiler, compilerArgs, 'compiling');
		if (reuse) { reuse.compiled = compiled; }
		result.compileStdout = compiled.stdout; result.compileStderr = compiled.stderr;
		result.compileMs = compiled.duration;
		result.compileShared = reused;
		compilation = {
			status: signal.aborted ? 'cancelled' : compiled.error ? 'start-failed' : compiled.code === 0 ? 'succeeded' : 'failed', exit: compiled.exit,
			stop: { cancelled: signal.aborted, timedOut: false, outputLimitExceeded: false, ...(signal.aborted ? { effectiveReason: 'cancelled' } : {}) },
			...(compiled.duration !== undefined ? { duration: { ms: compiled.duration, basis: 'notebook-spawn-to-close' } } : {}),
			diagnostics: compiled.error ? [{ scope: { kind: 'batch' }, stage: 'compile-start', message: compiled.error }] : []
		};
		if (!reused) { callbacks.evidence?.event({ type: 'compiled', result: compilation }); }
		if (signal.aborted) { result.status = 'cancelled'; }
		else if (compiled.error) { result.error = compiled.error; }
		else if (compiled.code !== 0) { result.status = 'compile-error'; result.exitCode = compiled.code ?? undefined; }
		else {
			const internal = new AbortController();
			let runStarted: number | undefined; let runtimeTimer: NodeJS.Timeout | undefined;
			let observedRunMs: number | undefined; let protocolFailure: RunnerInputFailure | undefined;
			let runtimeBoundary: 'exit' | 'stop' | undefined;
			const stopClock = (boundary: 'exit' | 'stop' = 'stop') => {
				if (runtimeTimer) { clearTimeout(runtimeTimer); runtimeTimer = undefined; }
				if (runtimeBoundary) { return; }
				runtimeBoundary = boundary;
				if (runStarted !== undefined) { observedRunMs = performance.now() - runStarted; }
			};
			const stop = () => { stopClock(); control?.stop(); internal.abort(); };
			const control: RunnerInputSession = await createRunnerInputSession(helper, { executable: program, inputPath: input, mergeOutput: true }, {
				beforeResume: () => callbacks.phase('running'),
				canResume: () => !signal.aborted && !internal.signal.aborted,
				onResumeRequested: () => {
					runStarted = performance.now(); boundary = 'resume-requested';
					callbacks.evidence?.event({ type: 'input-resume-requested', index: 0 });
					runtimeTimer = setTimeout(() => { timedOut = true; stop(); }, limits.maxRuntimeMs);
				},
				onProgramExit: program => { programExit = { kind: 'code', code: program.exitCode, helperRunMs: program.runMs }; stopClock('exit'); },
				onFailure: failure => { protocolFailure = failure; stopClock(); internal.abort(); }
			});
			const failureSignal = () => stop(); signal.addEventListener('abort', failureSignal, { once: true });
			if (signal.aborted) { stop(); }
			try {
				control.armStartupTimeout();
				// The helper owns the Windows Job; closing it terminates program descendants.
				const output = await child(control.launch.file, control.launch.args, 'running', AbortSignal.any([signal, internal.signal]), limits.maxOutputBytes, () => { outputLimitReached = true; stop(); }, error => control!.fail(error));
				if (runtimeTimer) { clearTimeout(runtimeTimer); runtimeTimer = undefined; }
				result.output = output.stdout;
				result.helperStderr = output.stderr;
				const outcome = await control.result();
				stopClock();
				if (outcome.program) { result.exitCode = outcome.program.exitCode; programExit ??= { kind: 'code', code: outcome.program.exitCode, helperRunMs: outcome.program.runMs }; }
				result.runMs = runtimeBoundary === 'exit' ? outcome.program?.runMs ?? observedRunMs : observedRunMs;
				if (result.runMs !== undefined) { programDuration = { ms: result.runMs, basis: runtimeBoundary === 'stop' ? 'observed-resume-to-first-stop' : outcome.program?.runMs !== undefined ? 'helper-resume-to-exit' : 'observed-resume-to-exit' }; }
				protocolFailure ??= outcome.failure;
				if (protocolFailure || output.error || output.stderr) { diagnostics.push({ scope: { kind: 'input', index: 0 }, stage: runStarted === undefined || !programExit && protocolFailure?.kind === 'helper' && protocolFailure.stage === 'resume' ? 'program-start' : 'protocol', message: [protocolFailure?.message, output.error, output.stderr].filter(Boolean).join('\n') }); }
				if (signal.aborted) { result.status = 'cancelled'; }
				else if (timedOut) { result.status = 'timed-out'; }
				else if (outputLimitReached) { result.status = 'output-limit'; }
				else if (protocolFailure || output.error || !outcome.program) { result.status = 'unable-to-start'; result.error = protocolFailure?.message ?? output.error ?? 'Runner input helper exited without a program result.'; }
				else { result.status = result.exitCode === 0 ? 'completed' : 'runtime-error'; }
			} finally {
				stopClock(); signal.removeEventListener('abort', failureSignal);
				try { await control.dispose(); cleanup.push({ scope: { kind: 'input', index: 0 }, status: 'succeeded' }); }
				catch (error) {
					result.cleanupError = error instanceof Error ? error.message : String(error);
					cleanup.push({ scope: { kind: 'input', index: 0 }, status: 'failed', message: result.cleanupError });
					if (result.status === 'completed' || result.status === 'runtime-error') { result.status = 'unable-to-start'; }
				}
			}
		}
	} catch (error) {
		result.status = signal.aborted ? 'cancelled' : 'unable-to-start'; result.error = error instanceof Error ? error.message : String(error);
		if (compilationRequested && !compilation) {
			compilation = { status: 'start-failed', stop: { cancelled: signal.aborted, timedOut: false, outputLimitExceeded: false }, diagnostics: [{ scope: { kind: 'batch' }, stage: 'compile-start', message: result.error }] };
			callbacks.evidence?.event({ type: 'compiled', result: compilation });
		} else if (compilation?.status === 'succeeded') { diagnostics.push({ scope: { kind: 'input', index: 0 }, stage: boundary === 'not-requested' ? 'program-start' : 'protocol', message: result.error }); }
	}
	finally {
		result.endedAt = Date.now();
		try { await retireNotebookDirectory(session, identity, !reuse); }
		catch (error) { result.cleanupError = error instanceof Error ? error.message : String(error); }
		if (compilation?.status === 'succeeded') {
			callbacks.evidence?.event({
				type: 'input-finished', index: 0, result: {
					boundary, exit: programExit, duration: !programExit && diagnostics.some(diagnostic => diagnostic.stage === 'program-start') ? undefined : programDuration,
					stop: { cancelled: signal.aborted, timedOut, outputLimitExceeded: outputLimitReached, ...(signal.aborted ? { effectiveReason: 'cancelled' } : timedOut ? { effectiveReason: 'time-limit' } : outputLimitReached ? { effectiveReason: 'output-limit' } : {}) }, diagnostics, cleanup
				}
			});
		}
		callbacks.evidence?.finish({ status: result.status === 'cancelled' ? 'cancelled' : compilation && compilation.status !== 'succeeded' ? 'compile-failed' : result.status === 'unable-to-start' ? 'failed' : 'completed', diagnostics: [], cleanup: !reuse ? [result.cleanupError ? { scope: { kind: 'batch' }, status: 'failed', message: result.cleanupError } : { scope: { kind: 'batch' }, status: 'succeeded' }] : [] });
	}
	return result;
}

export async function runNotebookProgramGroup(request: NotebookProgramGroupRequest, signal: AbortSignal, callbacks: NotebookProgramCallbacks, helper: string, prepare: PrepareNotebook, limits: NotebookRunLimits = defaultLimits): Promise<IExecutionProgramResult> {
	const captured = structuredClone(request), results: NotebookRunResult[] = [];
	const directory = await fs.mkdtemp(path.join(tmpdir(), 'bcnb-')), identity = await fs.lstat(directory, { bigint: true });
	const reuse: NotebookCompilationSession = { directory }, observer = safeExecutionObserver(callbacks.evidence);
	let status: IExecutionProgramResult['status'] = 'completed', cleanupError: string | undefined;
	let observedStart = false;
	try {
		for (const [index, input] of captured.inputs.entries()) {
			if (signal.aborted) { status = 'cancelled'; break; }
			const result = await runNotebookProgram({ ...captured, input: input.text, inputName: input.name, inputCellId: input.cellId }, signal, {
				phase: phase => callbacks.phase(index, phase),
				output: (phase, stream, text) => callbacks.output(index, phase, stream, text),
				evidence: observer ? {
					start: (snapshot, metadata) => {
						if (!observedStart && metadata.source === 'notebook') { observedStart = true; observer.start(snapshot, { ...metadata, inputs: captured.inputs.map((input, index) => ({ ...input, index })) }); }
					}, event: event => {
						if (event.type === 'input-finished') {
							const scope = { kind: 'input' as const, index };
							observer.event({
								...event, index, result: {
									...event.result,
									diagnostics: event.result.diagnostics.map(diagnostic => ({ ...diagnostic, scope: diagnostic.scope.kind === 'input' ? scope : diagnostic.scope })),
									cleanup: event.result.cleanup.map(cleanup => ({ ...cleanup, scope: cleanup.scope.kind === 'input' ? scope : cleanup.scope }))
								}
							});
						} else { observer.event(event.type === 'stream' ? event.phase === 'running' ? { ...event, index } : event : event.type === 'compiled' ? event : { ...event, index }); }
					}, finish: () => { }
				} : undefined
			}, helper, prepare, limits, reuse);
			results.push(result);
			callbacks.finished(index, result);
			if (result.status === 'cancelled') { status = 'cancelled'; break; }
			if (result.status === 'compile-error') { status = 'compile-error'; break; }
			if (result.status === 'unable-to-start') { status = 'failed'; if (reuse.compiled?.code !== 0) { break; } }
		}
	} finally {
		try { await retireNotebookDirectory(directory, identity, true); }
		catch (error) { cleanupError = error instanceof Error ? error.message : String(error); }
		observer?.finish({ status: status === 'compile-error' ? 'compile-failed' : status, diagnostics: [], cleanup: [cleanupError ? { scope: { kind: 'batch' }, status: 'failed', message: cleanupError } : { scope: { kind: 'batch' }, status: 'succeeded' }] });
	}
	return { results, status, ...(cleanupError ? { cleanupError } : {}) };
}
