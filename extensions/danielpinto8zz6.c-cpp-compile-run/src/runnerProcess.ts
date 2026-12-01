/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *---------------------------------------------------------------------------------------------
 *  Modifications Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { CompilationFacts, ExecutionDiagnostic, ExecutionCleanup, ProcessExit, RunnerExecutionInput } from 'becoder-execution';
import { StringDecoder } from 'string_decoder';

import type { BeCoderSource, RunnerSettings } from './compiler';
import { buildCompilerArguments, privateRunnerEnvironment } from './compilation';
import { captureCompilationSource, CompilationSourceSnapshot, CompilerPathMapper } from './compilationSnapshot';
export { buildCompilerArguments, buildPrecompiledHeaderArguments, buildPrecompiledHeaderProbeArguments, privateRunnerEnvironment } from './compilation';
import { RunnerPhase } from './runnerLifecycle';
import { Osc633Filter } from './terminalVisuals';
import { RunnerPtyProcess } from './runnerPtyProcess';
import { createRunnerInputSession, type RunnerInputFailure, type RunnerInputSession } from './runnerInputControl';
import { safeExecutionObserver, type ExecutionObserver as RuntimeEvidence } from './executionResults';

export type RunnerTimings = {
	readonly panelReadyMs: number;
	readonly saveMs: number;
	readonly compilerSpawnMs: number;
	readonly compileMs: number;
	readonly preCompileMs?: number;
	readonly runnerPreparationMs?: number;
	readonly publishMs?: number;
	readonly bannerElapsedMs?: number;
	readonly processStartMs?: number;
	readonly compileToRunStartMs?: number;
	readonly programRuntimeMs?: number;
	readonly cleanupMs: number;
	readonly totalMs: number;
};

export type RunnerExecutionResult = {
	readonly sourceSnapshot?: CompilationSourceSnapshot;
	readonly status: 'completed' | 'compile-error' | 'executable-creation-error' | 'runtime-error' | 'cancelled' | 'unable-to-start' | 'runner-error';
	readonly exitCode?: number;
	readonly message?: string;
	readonly publishedExecutable: boolean;
	readonly publishedExecutableIdentity?: RunnerExecutableIdentity;
	readonly executableRemoved: boolean;
	readonly cleanupFailed: boolean;
	readonly cleanupIssues?: readonly RunnerCleanupIssue[];
	readonly timings: RunnerTimings;
};

export type RunnerCleanupIssue = {
	readonly target: 'executable' | 'private-artifacts';
	readonly path: string;
	readonly stage: 'identity' | 'inspect' | 'delete' | 'verify';
	readonly code?: string;
	readonly syscall?: string;
	readonly message: string;
};

export type RunnerExecutableIdentity = {
	readonly device: string;
	readonly inode: string;
	readonly size: string;
	readonly modified: string;
	readonly changed: string;
	readonly created: string;
	readonly sha256: string;
};

export type RunnerExecutionRequest = {
	readonly source: BeCoderSource;
	readonly compilerPath: string;
	readonly settings: RunnerSettings;
	readonly inputPath?: string;
	readonly inputHelperPath?: string;
	readonly ptyDimensions?: { readonly cols: number; readonly rows: number };
	readonly requestStartedAt: number;
	readonly preCompileMs: number;
	readonly panelReadyMs: number;
	readonly saveMs: number;
};

export type RunnerExecutionCallbacks = {
	readonly evidence?: RuntimeEvidence;
	readonly write: (text: string) => void;
	/** Publish Runner UI before ConPTY asks the frontend to inherit its cursor. */
	readonly beforeProgramStart?: (bannerElapsedMs: number) => void;
	readonly setPhase: (phase: Extract<RunnerPhase, 'compiling' | 'running'>) => void;
};

type ChildResult = {
	readonly exit?: ProcessExit;
	readonly spawned?: boolean;
	readonly exitCode: number;
	readonly spawnAt: number;
	readonly closeAt: number;
	readonly runMs?: number;
	readonly failure?: string;
	readonly cleanupFailed?: boolean;
};

type RemovalResult = 'absent' | 'removed' | 'failed';

class RunnerProcessCancellationError extends Error { }
class RunnerUnableToStartError extends Error { }
class RunnerInputCleanupError extends Error { }

class ExecutablePublicationError extends Error {
	constructor(
		override readonly cause: unknown,
		readonly cleanupFailed: boolean
	) {
		super(cause instanceof Error ? cause.message : String(cause));
	}
}

export type RunnerProcessDependencies = {
	readonly spawn: typeof spawn;
	readonly terminate: (child: ChildProcessWithoutNullStreams) => Promise<void>;
	readonly copyFile: typeof fs.promises.copyFile;
	readonly rename: typeof fs.promises.rename;
	readonly rm: typeof fs.promises.rm;
};

const defaultProcessDependencies: RunnerProcessDependencies = {
	spawn,
	terminate: terminateProcessTree,
	copyFile: fs.promises.copyFile,
	rename: fs.promises.rename,
	rm: fs.promises.rm
};

export class RunnerExecutor {
	private activeChild: ChildProcessWithoutNullStreams | undefined;
	private activeProgram: ChildProcessWithoutNullStreams | undefined;
	private activePty: RunnerPtyProcess | undefined;
	private activeInputSession: { readonly control: RunnerInputSession; stop(): void } | undefined;
	private cancellationRequested = false;
	private executing = false;
	private activeEvidence: RuntimeEvidence | undefined;
	private readonly dependencies: RunnerProcessDependencies;

	constructor(
		private readonly sessionRoot: string,
		dependencies: Partial<RunnerProcessDependencies> = {}
	) {
		this.dependencies = { ...defaultProcessDependencies, ...dependencies };
	}

	async execute(request: RunnerExecutionRequest, callbacks: RunnerExecutionCallbacks): Promise<RunnerExecutionResult> {
		if (this.executing) {
			throw new Error('RunnerExecutor accepts only one active request.');
		}
		this.executing = true;
		callbacks = { ...callbacks, evidence: safeExecutionObserver(callbacks.evidence) };
		this.activeEvidence = callbacks.evidence;
		this.cancellationRequested = false;
		const requestRoot = path.join(this.sessionRoot, 'runner-sessions', crypto.randomUUID());
		const temporaryExecutable = path.join(requestRoot, `program-${process.pid}-${crypto.randomUUID()}.exe`);
		let publishedExecutable = false;
		let publishedExecutableIdentity: RunnerExecutableIdentity | undefined;
		let taskArtifactsCreated = false;
		let publicationCleanupFailed = false;
		let processCleanupFailed = false;
		let compilerSpawnMs = 0;
		let compileMs = 0;
		let runnerPreparationMs = 0;
		let publishMs: number | undefined;
		let bannerElapsedMs: number | undefined;
		let processStartMs: number | undefined;
		let compileToRunStartMs: number | undefined;
		let programRuntimeMs: number | undefined;
		let status: RunnerExecutionResult['status'] = 'runner-error';
		let exitCode: number | undefined;
		let message: string | undefined;
		let cleanupMs = 0;
		const executableRemoved = false;
		let cleanupFailed = false;
		const cleanupIssues: RunnerCleanupIssue[] = [];
		let sourceSnapshot: CompilationSourceSnapshot | undefined;
		let compilation: CompilationFacts | undefined;
		let compilationRequested = false;
		const diagnostics: ExecutionDiagnostic[] = [];
		const cleanup: ExecutionCleanup[] = [];

		try {
			if (await removePath(request.source.executablePath, false, this.dependencies.rm) === 'failed') {
				throw new RunnerUnableToStartError();
			}
			taskArtifactsCreated = true;
			const runnerPreparationStartedAt = Date.now();
			const environment = privateRunnerEnvironment(requestRoot, request.compilerPath);
			await preparePrivateEnvironment(environment);
			this.throwIfCancellationRequested();
			if (!await isOrdinaryFile(request.compilerPath)) {
				throw new Error(`BeCoder's bundled compiler was not found: ${request.compilerPath}`);
			}
			this.throwIfCancellationRequested();
			const inputData = request.inputPath ? await fs.promises.readFile(request.inputPath) : undefined;
			let inputSnapshot: string | undefined;
			if (request.ptyDimensions) {
				if (!request.inputHelperPath || !await isOrdinaryFile(request.inputHelperPath)) {
					throw new Error('BeCoder Runner input helper is unavailable.');
				}
			}
			if (request.inputPath && request.ptyDimensions) {
				inputSnapshot = path.join(requestRoot, 'input.snapshot');
				await fs.promises.writeFile(inputSnapshot, inputData!, { flag: 'wx' });
			}
			this.throwIfCancellationRequested();
			sourceSnapshot = await captureCompilationSource(request.source.path, requestRoot);
			this.throwIfCancellationRequested();
			const compilerArguments = buildCompilerArguments({ ...request.source, path: sourceSnapshot.path, originalPath: sourceSnapshot.originalPath }, request.settings, temporaryExecutable);
			runnerPreparationMs = Date.now() - runnerPreparationStartedAt;
			callbacks.setPhase('compiling');
			const input: RunnerExecutionInput = inputData ? { index: 0, mode: 'file', filePath: request.inputPath!, bytesBase64: inputData.toString('base64') } : { index: 0, mode: 'interactive', text: null };
			callbacks.evidence?.start(sourceSnapshot, {
				source: 'runner', operation: request.inputPath ? 'run-with-input' : 'run', language: request.source.language,
				compiler: request.compilerPath, args: compilerArguments, compilerCwd: request.source.directory, runtimeCwd: request.source.directory, inputs: [input]
			});
			compilationRequested = true;
			const compileRequestedAt = Date.now();
			const compilerResult = await this.runChild(
				request.compilerPath,
				compilerArguments,
				request.source.directory,
				environment,
				callbacks.write,
				undefined,
				sourceSnapshot
			);
			compilerSpawnMs = compilerResult.spawnAt - compileRequestedAt;
			compileMs = compilerResult.closeAt - compilerResult.spawnAt;
			compilation = {
				status: this.cancellationRequested ? 'cancelled' : compilerResult.exitCode === 0 ? 'succeeded' : 'failed', exit: compilerResult.exit,
				stop: { cancelled: this.cancellationRequested, timedOut: false, outputLimitExceeded: false, ...(this.cancellationRequested ? { effectiveReason: 'cancelled' } : {}) },
				...(compilerResult.spawned ? { duration: { ms: compileMs, basis: 'runner-spawn-to-close' } } : {}), diagnostics: []
			};
			callbacks.evidence?.event({ type: 'compiled', result: compilation });
			this.throwIfCancellationRequested();
			if (compilerResult.exitCode !== 0) {
				status = 'compile-error';
				exitCode = compilerResult.exitCode;
			} else if (!await isOrdinaryFile(temporaryExecutable)) {
				status = 'executable-creation-error';
				exitCode = 1;
				message = 'BeCoder bundled compiler did not produce an executable.';
			} else {
				this.throwIfCancellationRequested();
				const publishStartedAt = Date.now();
				publishedExecutableIdentity = await publishExecutable(temporaryExecutable, request.source.executablePath, this.dependencies);
				publishMs = Date.now() - publishStartedAt;
				publishedExecutable = true;
				this.throwIfCancellationRequested();
				bannerElapsedMs = Date.now() - request.requestStartedAt;
				callbacks.beforeProgramStart?.(bannerElapsedMs);
				const processRequestedAt = Date.now();
				const programResult = request.ptyDimensions
					? await this.runPty(request, environment, callbacks, inputSnapshot)
					: await this.runChild(
						request.source.executablePath,
						[],
						request.source.directory,
						environment,
						callbacks.write,
						child => {
							if (inputData) {
								child.stdin.end(inputData);
							} else {
								this.activeProgram = child;
							}
							callbacks.setPhase('running');
						}
					);
				processStartMs = programResult.spawnAt - processRequestedAt;
				compileToRunStartMs = programResult.spawnAt - compilerResult.spawnAt;
				programRuntimeMs = programResult.runMs ?? programResult.closeAt - programResult.spawnAt;
				exitCode = programResult.exitCode;
				processCleanupFailed = programResult.cleanupFailed ?? false;
				message = programResult.failure;
				status = this.cancellationRequested ? 'cancelled' : programResult.failure ? 'runner-error' : programResult.exitCode === 0 ? 'completed' : 'runtime-error';
			}
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			if (compilationRequested && !compilation) {
				compilation = { status: 'start-failed', stop: { cancelled: this.cancellationRequested, timedOut: false, outputLimitExceeded: false }, diagnostics: [{ scope: { kind: 'batch' }, stage: 'compile-start', message: detail }] };
				callbacks.evidence?.event({ type: 'compiled', result: compilation });
			} else if (compilation) { diagnostics.push({ scope: { kind: 'batch' }, stage: 'program-start', message: detail }); }
			if (error instanceof RunnerInputCleanupError) { processCleanupFailed = true; message = error.message; }
			if (this.cancellationRequested || error instanceof RunnerProcessCancellationError) {
				status = 'cancelled';
			} else if (error instanceof RunnerUnableToStartError) {
				status = 'unable-to-start';
			} else if (error instanceof ExecutablePublicationError) {
				status = 'executable-creation-error';
				exitCode = 1;
				message = error.message;
				publicationCleanupFailed = error.cleanupFailed;
			} else {
				status = 'runner-error';
				message = error instanceof Error ? error.message : String(error);
			}
		} finally {
			const cleanupStartedAt = Date.now();
			this.activeProgram = undefined;
			this.activeChild = undefined;
			let cleanupComplete = !publicationCleanupFailed && !processCleanupFailed;
			if (taskArtifactsCreated) {
				cleanupComplete = await removePath(requestRoot, true, this.dependencies.rm, (stage, error) => {
					cleanupIssues.push(cleanupIssue('private-artifacts', requestRoot, stage, error));
				}) !== 'failed' && cleanupComplete;
			}
			if (this.cancellationRequested) {
				status = 'cancelled';
			}
			cleanupFailed = !cleanupComplete;
			if (taskArtifactsCreated) { cleanup.push(cleanupComplete ? { scope: { kind: 'batch' }, status: 'succeeded' } : { scope: { kind: 'batch' }, status: 'failed', message: cleanupIssues.map(issue => issue.message).join('\n') || 'Runner cleanup failed.' }); }
			cleanupMs = Date.now() - cleanupStartedAt;
			this.executing = false;
			this.activeEvidence = undefined;
		}
		callbacks.evidence?.finish({ status: status === 'cancelled' ? 'cancelled' : compilation && compilation.status !== 'succeeded' ? 'compile-failed' : status === 'completed' || status === 'runtime-error' ? 'completed' : 'failed', diagnostics, cleanup });

		return {
			sourceSnapshot,
			status,
			exitCode,
			message,
			publishedExecutable,
			publishedExecutableIdentity,
			executableRemoved,
			cleanupFailed,
			cleanupIssues,
			timings: {
				panelReadyMs: request.panelReadyMs,
				saveMs: request.saveMs,
				compilerSpawnMs,
				compileMs,
				preCompileMs: request.preCompileMs,
				runnerPreparationMs,
				publishMs,
				bannerElapsedMs,
				processStartMs,
				compileToRunStartMs,
				programRuntimeMs,
				cleanupMs,
				totalMs: Date.now() - request.requestStartedAt
			}
		};
	}

	async cancel(): Promise<boolean> {
		if (!this.executing) {
			return false;
		}
		this.cancellationRequested = true;
		this.activeInputSession?.stop();
		if (this.activePty) {
			this.activePty.kill();
		}
		const child = this.activeChild;
		if (child) {
			await this.dependencies.terminate(child);
		}
		return true;
	}

	writeProgramInput(text: string): boolean {
		if (this.activePty) {
			const accepted = this.activePty.write(text);
			return accepted;
		}
		const child = this.activeProgram;
		if (!child || child.stdin.destroyed || !child.stdin.writable) {
			return false;
		}
		child.stdin.write(text);
		return true;
	}

	resizeProgram(cols: number, rows: number): void {
		this.activePty?.resize(cols, rows);
	}

	private async runPty(request: RunnerExecutionRequest, environment: Record<string, string>, callbacks: RunnerExecutionCallbacks, inputSnapshot?: string): Promise<ChildResult> {
		let startedAt = Date.now();
		let runStarted: number | undefined;
		let observedRunMs: number | undefined;
		let runtimeBoundary: 'exit' | 'stop' | undefined;
		const stopClock = (boundary: 'exit' | 'stop' = 'stop') => {
			if (runtimeBoundary) { return; }
			runtimeBoundary = boundary;
			if (runStarted !== undefined) { observedRunMs = performance.now() - runStarted; }
		};
		let session: RunnerPtyProcess | undefined;
		let program: import('./runnerInputControl').RunnerProgramResult | undefined;
		let controlFailure: RunnerInputFailure | undefined;
		const diagnostics: ExecutionDiagnostic[] = [];
		const cleanup: ExecutionCleanup[] = [];
		const control = await createRunnerInputSession(request.inputHelperPath!, { executable: request.source.executablePath, inputPath: inputSnapshot }, {
			beforeResume: () => callbacks.setPhase('running'),
			canResume: () => !this.cancellationRequested,
			onResumeRequested: () => { startedAt = Date.now(); runStarted = performance.now(); callbacks.evidence?.event({ type: 'input-resume-requested', index: 0 }); },
			onProgramExit: value => { program = value; stopClock('exit'); },
			onFailure: failure => { controlFailure = failure; stopClock(); session?.kill(); }
		});
		const activeInputSession = { control, stop: () => { stopClock(); control.stop(); } };
		this.activeInputSession = activeInputSession;
		let result: ChildResult | undefined;
		let failure: unknown;
		let cleanupFailure: unknown;
		try {
			this.throwIfCancellationRequested();
			result = await new Promise<ChildResult>((resolve, reject) => {
				const filter = new Osc633Filter();
				let callbackError: unknown;
				control.armStartupTimeout();
				try {
					session = new RunnerPtyProcess({
						file: control.launch.file,
						args: control.launch.args,
						cwd: request.source.directory,
						env: environment,
						inheritCursor: true,
						...request.ptyDimensions!
					}, {
						onData: data => {
							if (callbackError) {
								return;
							}
							try {
								const text = filter.write(data);
								callbacks.evidence?.event({ type: 'stream', phase: 'running', index: 0, stream: 'merged', text });
								callbacks.write(text);
							} catch (error) {
								callbackError = error;
								stopClock();
								session?.kill();
							}
						},
						onExit: async () => {
							try {
								try { session?.dispose(); }
								catch (error) { cleanupFailure = error; }
								if (callbackError) {
									reject(callbackError);
									return;
								}
								callbacks.write(filter.end());
								const outcome = await control.result();
								program ??= outcome.program;
								controlFailure ??= outcome.failure;
								if (outcome.failure) { diagnostics.push({ scope: { kind: 'input', index: 0 }, stage: !program && outcome.failure.kind === 'helper' && outcome.failure.stage === 'resume' ? 'program-start' : 'protocol', message: outcome.failure.message }); }
								stopClock();
								if (!outcome.program) {
									if (this.cancellationRequested) { throw new RunnerProcessCancellationError(); }
									throw new Error(outcome.failure?.message ?? 'Runner input helper exited without a program result.');
								}
								const runMs = runtimeBoundary === 'exit' ? outcome.program.runMs ?? observedRunMs : observedRunMs;
								resolve({ exitCode: outcome.program.exitCode, runMs, spawnAt: startedAt, closeAt: Date.now(), failure: outcome.failure?.message });
							} catch (error) {
								reject(error);
							} finally {
								if (this.activePty === session) {
									this.activePty = undefined;
								}
							}
						}
					});
					this.activePty = session;
				} catch (error) {
					control.fail(error instanceof Error ? error : new Error(String(error)));
					reject(error);
				}
			});
		} catch (error) {
			failure = error;
		} finally {
			stopClock();
			if (this.activeInputSession === activeInputSession) { this.activeInputSession = undefined; }
			try { await control.dispose(); }
			catch (error) { cleanupFailure = error; }
			const resumeFailed = !program && controlFailure?.kind === 'helper' && controlFailure.stage === 'resume';
			if (failure) { diagnostics.push({ scope: { kind: 'input', index: 0 }, stage: runStarted === undefined || resumeFailed ? 'program-start' : 'protocol', message: failure instanceof Error ? failure.message : String(failure) }); }
			cleanup.push(cleanupFailure ? { scope: { kind: 'input', index: 0 }, status: 'failed', message: cleanupFailure instanceof Error ? cleanupFailure.message : String(cleanupFailure) } : { scope: { kind: 'input', index: 0 }, status: 'succeeded' });
			const ms = runtimeBoundary === 'exit' ? program?.runMs ?? observedRunMs : observedRunMs;
			callbacks.evidence?.event({
				type: 'input-finished', index: 0, result: {
					boundary: runStarted === undefined ? 'not-requested' : 'resume-requested',
					...(program ? { exit: { kind: 'code', code: program.exitCode, helperRunMs: program.runMs } } : {}),
					stop: { cancelled: this.cancellationRequested, timedOut: false, outputLimitExceeded: false, ...(this.cancellationRequested ? { effectiveReason: 'cancelled' } : {}) },
					...(!resumeFailed && ms !== undefined ? { duration: { ms, basis: runtimeBoundary === 'stop' ? 'observed-resume-to-first-stop' : program?.runMs !== undefined ? 'helper-resume-to-exit' : 'observed-resume-to-exit' } } : {}), diagnostics, cleanup
				}
			});
		}
		if (result) {
			if (cleanupFailure) {
				const message = cleanupFailure instanceof Error ? cleanupFailure.message : String(cleanupFailure);
				return { ...result, failure: [result.failure, message].filter(Boolean).join('\n'), cleanupFailed: true };
			}
			return result;
		}
		if (cleanupFailure) {
			const message = [failure, cleanupFailure].filter(Boolean).map(error => error instanceof Error ? error.message : String(error)).join('\n');
			throw new RunnerInputCleanupError(message);
		}
		if (failure) { throw failure; }
		throw new Error('Runner input session did not produce a program result.');
	}

	private runChild(
		file: string,
		arguments_: readonly string[],
		cwd: string,
		environment: Record<string, string>,
		write: (text: string) => void,
		onSpawn?: (child: ChildProcessWithoutNullStreams) => void,
		sourceSnapshot?: CompilationSourceSnapshot
	): Promise<ChildResult> {
		const observer = this.activeEvidence;
		return new Promise((resolve, reject) => {
			let spawned = false;
			let spawnAt = Date.now();
			let settled = false;
			let spawnCallbackError: unknown;
			const child = this.dependencies.spawn(file, [...arguments_], {
				cwd,
				env: environment,
				windowsHide: true,
				shell: false
			});
			this.activeChild = child;
			const stdoutDecoder = new StringDecoder('utf8');
			const stderrDecoder = new StringDecoder('utf8');
			const stdoutFilter = new Osc633Filter();
			const stderrFilter = new Osc633Filter();
			const stdoutMapper = sourceSnapshot ? new CompilerPathMapper(sourceSnapshot) : undefined;
			const stderrMapper = sourceSnapshot ? new CompilerPathMapper(sourceSnapshot) : undefined;
			const observe = (stream: 'stdout' | 'stderr', text: string) => observer?.event(sourceSnapshot ? { type: 'stream', phase: 'compiling', stream, text } : { type: 'stream', phase: 'running', index: 0, stream, text });
			child.stdin.on('error', () => undefined);
			child.stdout.on('data', (chunk: Buffer) => { const text = stdoutFilter.write(stdoutDecoder.write(chunk)); observe('stdout', text); write(toTerminalText(stdoutMapper ? stdoutMapper.write(text) : text)); });
			child.stderr.on('data', (chunk: Buffer) => { const text = stderrFilter.write(stderrDecoder.write(chunk)); observe('stderr', text); write(toTerminalText(stderrMapper ? stderrMapper.write(text) : text)); });
			child.once('spawn', () => {
				spawnAt = Date.now(); spawned = true;
				if (!sourceSnapshot) { observer?.event({ type: 'input-process-spawned', index: 0 }); }
				if (this.cancellationRequested) {
					void this.dependencies.terminate(child);
					return;
				}
				try {
					onSpawn?.(child);
				} catch (error) {
					spawnCallbackError = error;
				}
				if (spawnCallbackError) {
					void this.dependencies.terminate(child);
				}
			});
			child.once('error', error => {
				if (settled) {
					return;
				}
				settled = true;
				if (!sourceSnapshot) { observer?.event({ type: 'input-finished', index: 0, result: { boundary: spawned ? 'process-spawned' : 'not-requested', stop: { cancelled: this.cancellationRequested, timedOut: false, outputLimitExceeded: false }, diagnostics: [{ scope: { kind: 'input', index: 0 }, stage: 'program-start', message: error.message }], cleanup: [] } }); }
				if (this.activeChild === child) {
					this.activeChild = undefined;
				}
				reject(error);
			});
			child.once('close', (exitCode, signal) => {
				const stdoutEnd = stdoutFilter.write(stdoutDecoder.end()) + stdoutFilter.end();
				const stderrEnd = stderrFilter.write(stderrDecoder.end()) + stderrFilter.end();
				observe('stdout', stdoutEnd); observe('stderr', stderrEnd);
				write(toTerminalText(stdoutMapper ? stdoutMapper.write(stdoutEnd) + stdoutMapper.end() : stdoutEnd));
				write(toTerminalText(stderrMapper ? stderrMapper.write(stderrEnd) + stderrMapper.end() : stderrEnd));
				if (settled) {
					return;
				}
				settled = true;
				if (this.activeChild === child) {
					this.activeChild = undefined;
				}
				if (this.activeProgram === child) {
					this.activeProgram = undefined;
				}
				const closeAt = Date.now();
				const exit: ProcessExit | undefined = exitCode !== null ? { kind: 'code', code: exitCode } : signal ? { kind: 'signal', signal } : undefined;
				if (!sourceSnapshot) {
					observer?.event({
						type: 'input-finished', index: 0, result: {
							boundary: spawned ? 'process-spawned' : 'not-requested', exit,
							stop: { cancelled: this.cancellationRequested, timedOut: false, outputLimitExceeded: false, ...(this.cancellationRequested ? { effectiveReason: 'cancelled' } : {}) },
							...(spawned ? { duration: { ms: closeAt - spawnAt, basis: 'direct-spawn-to-close' } } : {}), diagnostics: spawnCallbackError ? [{ scope: { kind: 'input', index: 0 }, stage: 'protocol', message: String(spawnCallbackError) }] : [], cleanup: []
						}
					});
				}
				if (spawnCallbackError) {
					reject(spawnCallbackError);
					return;
				}
				resolve({
					exitCode: exitCode ?? 1, exit, spawned,
					spawnAt,
					closeAt
				});
			});
		});
	}

	private throwIfCancellationRequested(): void {
		if (this.cancellationRequested) {
			throw new RunnerProcessCancellationError();
		}
	}
}

async function preparePrivateEnvironment(environment: Record<string, string>): Promise<void> {
	for (const name of ['TEMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA']) {
		await fs.promises.mkdir(environment[name], { recursive: true });
	}
}

async function isOrdinaryFile(candidate: string): Promise<boolean> {
	try {
		return (await fs.promises.stat(candidate)).isFile();
	} catch {
		return false;
	}
}

async function removePath(
	candidate: string,
	recursive: boolean,
	rm: typeof fs.promises.rm,
	failed?: (stage: 'inspect' | 'delete' | 'verify', error: unknown) => void
): Promise<RemovalResult> {
	try {
		await fs.promises.lstat(candidate);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return 'absent'; }
		failed?.('inspect', error);
		return 'failed';
	}
	try {
		await rm(candidate, { recursive, force: true });
	} catch (error) {
		failed?.('delete', error);
		return 'failed';
	}
	try {
		await fs.promises.lstat(candidate);
		failed?.('verify', new Error('Build artifact remains after deletion.'));
		return 'failed';
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return 'removed'; }
		failed?.('verify', error);
		return 'failed';
	}
}

export function finalizePublishedExecutable(result: RunnerExecutionResult, executablePath: string): RunnerExecutionResult {
	if (!result.publishedExecutable || result.executableRemoved || result.status === 'cancelled'
		|| result.cleanupIssues?.some(issue => issue.target === 'executable')
		|| (result.cleanupFailed && !result.cleanupIssues?.length)) {
		return result;
	}
	const failed = (stage: RunnerCleanupIssue['stage'], error: unknown): RunnerExecutionResult => ({
		...result, cleanupFailed: true,
		cleanupIssues: [...result.cleanupIssues ?? [], cleanupIssue('executable', executablePath, stage, error)]
	});
	if (!result.publishedExecutableIdentity) {
		return failed('identity', new Error('Executable ownership is unavailable; file preserved.'));
	}
	let stage: RunnerCleanupIssue['stage'] = 'identity';
	try {
		const currentIdentity = readExecutableIdentitySync(executablePath);
		if (!sameExecutableIdentity(currentIdentity, result.publishedExecutableIdentity)) {
			return failed('identity', new Error('Executable identity changed; file preserved.'));
		}
		stage = 'delete';
		fs.rmSync(executablePath, { force: true });
		stage = 'verify';
		try {
			fs.lstatSync(executablePath);
			return failed('verify', new Error('Executable remains after deletion.'));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
		}
		return { ...result, executableRemoved: true };
	} catch (error) {
		return failed(stage, error);
	}
}

function cleanupIssue(target: RunnerCleanupIssue['target'], candidate: string, stage: RunnerCleanupIssue['stage'], error: unknown): RunnerCleanupIssue {
	const detail = error as NodeJS.ErrnoException | undefined;
	return { target, path: candidate, stage, code: detail?.code, syscall: detail?.syscall, message: error instanceof Error ? error.message : String(error) };
}

export async function publishExecutable(
	source: string,
	destination: string,
	dependencies: Pick<RunnerProcessDependencies, 'copyFile' | 'rename' | 'rm'> = defaultProcessDependencies
): Promise<RunnerExecutableIdentity> {
	const stagingPath = path.join(
		path.dirname(destination),
		`.${path.basename(destination)}.${process.pid}-${crypto.randomUUID()}.tmp`
	);
	let publicationError: unknown;
	let stagingIdentity: RunnerExecutableIdentity | undefined;
	try {
		await dependencies.copyFile(source, stagingPath, fs.constants.COPYFILE_EXCL);
		stagingIdentity = await readExecutableIdentity(stagingPath);
		await dependencies.rename(stagingPath, destination);
	} catch (error) {
		publicationError = error;
	}
	const stagingRemoval = await removePath(stagingPath, false, dependencies.rm);
	if (publicationError !== undefined || stagingRemoval === 'failed') {
		throw new ExecutablePublicationError(
			publicationError ?? new Error('Executable publication staging cleanup failed.'),
			stagingRemoval === 'failed'
		);
	}
	try {
		const destinationIdentity = await readExecutableIdentity(destination);
		if (!stagingIdentity || !samePublishedFileIdentity(stagingIdentity, destinationIdentity)) {
			throw new Error('Published executable identity differs from the request-owned staging file.');
		}
		return destinationIdentity;
	} catch (error) {
		throw new ExecutablePublicationError(error, true);
	}
}

async function readExecutableIdentity(candidate: string): Promise<RunnerExecutableIdentity> {
	const before = await fs.promises.lstat(candidate, { bigint: true });
	if (!before.isFile() || before.isSymbolicLink()) {
		throw new Error('Published executable is not an ordinary file.');
	}
	const sha256 = crypto.createHash('sha256').update(await fs.promises.readFile(candidate)).digest('hex');
	const after = await fs.promises.lstat(candidate, { bigint: true });
	const beforeIdentity = executableIdentityFromStat(before, sha256);
	const afterIdentity = executableIdentityFromStat(after, sha256);
	if (!after.isFile() || after.isSymbolicLink() || !sameExecutableIdentity(beforeIdentity, afterIdentity)) {
		throw new Error('Published executable changed while its identity was captured.');
	}
	return afterIdentity;
}

function readExecutableIdentitySync(candidate: string): RunnerExecutableIdentity {
	const before = fs.lstatSync(candidate, { bigint: true });
	if (!before.isFile() || before.isSymbolicLink()) {
		throw new Error('Published executable is not an ordinary file.');
	}
	const sha256 = crypto.createHash('sha256').update(fs.readFileSync(candidate)).digest('hex');
	const after = fs.lstatSync(candidate, { bigint: true });
	const beforeIdentity = executableIdentityFromStat(before, sha256);
	const afterIdentity = executableIdentityFromStat(after, sha256);
	if (!after.isFile() || after.isSymbolicLink() || !sameExecutableIdentity(beforeIdentity, afterIdentity)) {
		throw new Error('Published executable changed while its identity was captured.');
	}
	return afterIdentity;
}

function executableIdentityFromStat(stat: fs.BigIntStats, sha256: string): RunnerExecutableIdentity {
	return {
		device: stat.dev.toString(),
		inode: stat.ino.toString(),
		size: stat.size.toString(),
		modified: stat.mtimeNs.toString(),
		changed: stat.ctimeNs.toString(),
		created: stat.birthtimeNs.toString(),
		sha256
	};
}

function sameExecutableIdentity(first: RunnerExecutableIdentity, second: RunnerExecutableIdentity): boolean {
	return first.device === second.device
		&& first.inode === second.inode
		&& first.size === second.size
		&& first.modified === second.modified
		&& first.changed === second.changed
		&& first.created === second.created
		&& first.sha256 === second.sha256;
}

function samePublishedFileIdentity(first: RunnerExecutableIdentity, second: RunnerExecutableIdentity): boolean {
	return first.device === second.device
		&& first.size === second.size
		&& first.sha256 === second.sha256;
}

function toTerminalText(text: string): string {
	return text.replace(/(^|[^\r])\n/g, '$1\r\n');
}

export async function terminateProcessTree(child: ChildProcessWithoutNullStreams): Promise<void> {
	if (!child.pid || child.exitCode !== null) {
		return;
	}
	if (process.platform !== 'win32') {
		child.kill('SIGKILL');
		return;
	}
	const systemRoot = process.env['SystemRoot'] ?? process.env['windir'];
	if (!systemRoot) {
		child.kill();
		return;
	}
	await new Promise<void>(resolve => {
		const killer = spawn(path.join(systemRoot, 'System32', 'taskkill.exe'), [
			'/pid', String(child.pid), '/t', '/f'
		], { windowsHide: true, stdio: 'ignore', shell: false });
		killer.once('error', () => resolve());
		killer.once('close', () => resolve());
	});
	if (child.exitCode === null) {
		child.kill();
	}
}
