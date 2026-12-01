/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import type { ProgramDuration } from 'becoder-execution';
import type { SampleExecution } from './judge';
import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import { performance } from 'perf_hooks';
import type { CreateInputSession, RunnerInputFailure, RunnerInputSession, RunnerProgramResult } from './toolchain';

const outputLimit = 16 * 1024 * 1024;

export interface CphInputRequest {
	readonly createInputSession: CreateInputSession;
	readonly executable: string;
	readonly inputPath: string;
	readonly cwd: string;
	readonly env: NodeJS.ProcessEnv;
	readonly timeoutMs: number;
	readonly signal: AbortSignal;
	readonly onStarted: () => void;
	readonly onOutput?: (stream: 'stdout' | 'stderr', bytes: Buffer) => void;
}

export interface CphInputExecution extends SampleExecution {
	readonly started: boolean;
	readonly durationBasis?: ProgramDuration['basis'];
	readonly programResult?: RunnerProgramResult;
	readonly executionError?: RunnerInputFailure;
	readonly cleanupError?: string;
	readonly terminationUnconfirmed?: boolean;
}

/** CPH owns the process and sample budget; Runner owns only the helper protocol. */
export async function runCphInput(request: CphInputRequest): Promise<CphInputExecution> {
	let session: RunnerInputSession | undefined;
	let child: ChildProcessWithoutNullStreams | undefined;
	let phase: 'pending' | 'running' | 'exited' | 'stopping' = 'pending';
	let finished = false;
	let closed = false;
	let stopRequested = false;
	let sessionStopped = false;
	let killRequested = false;
	let started = false;
	let cancelled = false;
	let timedOut = false;
	let outputLimitExceeded = false;
	let programResult: RunnerProgramResult | undefined;
	let executionError: RunnerInputFailure | undefined;
	let cleanupError: string | undefined;
	let terminationUnconfirmed = false;
	let durationMs: number | undefined;
	let durationBasis: CphInputExecution['durationBasis'];
	let startedAt: number | undefined;
	let childSignal: string | null = null;
	let runTimer: NodeJS.Timeout | undefined;
	let finishTimer: NodeJS.Timeout | undefined;
	let stopTimer: NodeJS.Timeout | undefined;
	const output: Buffer[][] = [[], []];
	const sizes = [0, 0];
	let resolveClose!: () => void;
	const childClosed = new Promise<void>(resolve => { resolveClose = resolve; });
	const clearRunTimer = () => { clearTimeout(runTimer); runTimer = undefined; };
	const cleanupFailed = (error: unknown) => {
		const message = error instanceof Error ? error.message : String(error);
		cleanupError = cleanupError ? `${cleanupError}\n${message}` : message;
	};
	const stop = () => {
		clearRunTimer();
		if (!stopRequested) {
			stopRequested = true;
			if (phase !== 'exited') {
				phase = 'stopping';
				if (startedAt !== undefined) { durationMs = performance.now() - startedAt; durationBasis = 'observed-resume-to-first-stop'; }
			}
		}
		if (session && !sessionStopped) {
			sessionStopped = true;
			try { session.stop(); } catch (error) { cleanupFailed(error); }
		}
		if (child && !closed && !killRequested) {
			killRequested = true;
			stopTimer = setTimeout(() => {
				if (!closed) {
					terminationUnconfirmed = true;
					cleanupFailed('Helper did not finish within 1000 ms after stop was requested.');
					resolveClose();
				}
			}, 1000);
			// The helper's KILL_ON_JOB_CLOSE job also stops program descendants.
			try { if (!child.kill()) { cleanupFailed('Failed to stop the helper process.'); } }
			catch (error) { cleanupFailed(error); }
		}
	};
	const fail = (failure: RunnerInputFailure) => {
		if (finished) { return; }
		executionError ??= failure;
		stop();
	};
	const abort = () => {
		if (finished || phase === 'exited') { return; }
		cancelled = true;
		stop();
	};
	const acceptExit = (program: RunnerProgramResult) => {
		if (finished) { return; }
		programResult = program;
		if (phase === 'stopping' || executionError) { return; }
		phase = 'exited';
		clearRunTimer();
		request.signal.removeEventListener('abort', abort);
		durationMs = program.runMs ?? (startedAt === undefined ? undefined : performance.now() - startedAt);
		durationBasis = program.runMs !== undefined ? 'helper-resume-to-exit' : durationMs !== undefined ? 'observed-resume-to-exit' : undefined;
		if (!closed) {
			finishTimer = setTimeout(() => {
				cleanupFailed('Helper did not finish within 1000 ms after the program exited.');
				stop();
			}, 1000);
		}
	};
	const receive = (index: number, bytes: Buffer) => {
		if (finished) { return; }
		try { request.onOutput?.(index === 0 ? 'stdout' : 'stderr', bytes); }
		catch (error) { fail({ kind: 'callback', message: error instanceof Error ? error.message : String(error) }); }
		const remaining = outputLimit - sizes[index];
		if (bytes.length > remaining) { outputLimitExceeded = true; stop(); }
		if (remaining > 0) {
			const accepted = bytes.subarray(0, remaining);
			output[index].push(accepted);
			sizes[index] += accepted.length;
		}
	};
	const stdout = (bytes: Buffer) => receive(0, bytes);
	const stderr = (bytes: Buffer) => receive(1, bytes);
	const stdinError = () => undefined;
	const childError = (error: Error) => {
		try { session?.fail(error); }
		catch (failure) { cleanupFailed(failure); }
		fail({ kind: 'spawn', message: error.message });
	};
	const childClose = (_exitCode: number | null, signal: NodeJS.Signals | null) => {
		closed = true;
		childSignal = signal;
		clearRunTimer();
		clearTimeout(finishTimer);
		clearTimeout(stopTimer);
		resolveClose();
	};
	request.signal.addEventListener('abort', abort, { once: true });
	try {
		if (request.signal.aborted) { abort(); }
		if (!cancelled) {
			try {
				session = await request.createInputSession({ executable: request.executable, inputPath: request.inputPath }, {
					canResume: () => !finished && !request.signal.aborted && phase === 'pending' && !executionError,
					onResumeRequested: () => {
						if (finished || stopRequested) { return; }
						started = true;
						phase = 'running';
						startedAt = performance.now();
						runTimer = setTimeout(() => { if (!finished && phase === 'running') { timedOut = true; stop(); } }, request.timeoutMs);
						request.onStarted();
					},
					onProgramExit: acceptExit,
					onFailure: fail
				});
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				if (executionError && executionError.message !== message) { cleanupFailed(message); }
				else { fail({ kind: 'listen', message }); }
			}
		}
		if (session) {
			if (stopRequested) { stop(); }
			else {
				session.armStartupTimeout();
				if (!stopRequested) {
					try {
						child = spawn(session.launch.file, [...session.launch.args], { cwd: request.cwd, env: request.env, windowsHide: true, shell: false, stdio: 'pipe' });
						child.stdout.on('data', stdout);
						child.stderr.on('data', stderr);
						child.stdin.on('error', stdinError);
						child.once('error', childError);
						child.once('close', childClose);
						child.stdin.end();
						await childClosed;
					} catch (error) { childError(error instanceof Error ? error : new Error(String(error))); }
				}
			}
			try {
				const outcome = await session.result();
				if (outcome.program && !programResult) { acceptExit(outcome.program); }
				if (outcome.failure) { fail(outcome.failure); }
				if (!programResult && !executionError && !cancelled && !timedOut && !outputLimitExceeded) {
					fail({ kind: 'protocol', message: 'Helper returned no program result.' });
				}
			} catch (error) { fail({ kind: 'drain', message: error instanceof Error ? error.message : String(error) }); }
		}
	} finally {
		finished = true;
		clearRunTimer();
		clearTimeout(finishTimer);
		clearTimeout(stopTimer);
		request.signal.removeEventListener('abort', abort);
		child?.stdout.removeListener('data', stdout);
		child?.stderr.removeListener('data', stderr);
		child?.stdin.removeListener('error', stdinError);
		child?.removeListener('error', childError);
		child?.removeListener('close', childClose);
		if (child && !closed) {
			// A failed OS stop is reported above; release this request's handles.
			// Retain only an error sink until close, without retaining session callbacks.
			const helper = child;
			const ignoreError = () => undefined;
			helper.on('error', ignoreError);
			helper.once('close', () => helper.removeListener('error', ignoreError));
			try { helper.stdin.destroy(); helper.stdout.destroy(); helper.stderr.destroy(); helper.unref(); }
			catch (error) { cleanupFailed(error); }
		}
		try { await session?.dispose(); } catch (error) { cleanupFailed(error); }
	}
	return {
		started, durationMs, durationBasis, programResult, executionError, cleanupError, terminationUnconfirmed,
		stdout: Buffer.concat(output[0]).toString('utf8'), stderr: Buffer.concat(output[1]).toString('utf8'),
		exitCode: programResult?.exitCode ?? null, signal: programResult ? null : childSignal,
		timedOut, cancelled, outputLimitExceeded,
		launchError: [executionError?.message, cleanupError].filter(Boolean).join('\n') || undefined
	};
}
