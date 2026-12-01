/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Execution observations only. No runtime, storage policy, or process control. */
declare module 'becoder-execution' {
	export interface CompilationSourceSnapshot {
		readonly originalPath: string;
		readonly canonicalPath: string;
		readonly path: string;
		readonly capturedAt: number;
		readonly bytesBase64: string;
		readonly byteLength: number;
		readonly sha256: string;
	}
	export type ProcessExit = { readonly kind: 'code'; readonly code: number; readonly signal?: never } | { readonly kind: 'signal'; readonly signal: string; readonly code?: never };
	export type ProgramExit = ProcessExit & { readonly helperRunMs?: number };
	export interface ExecutionStopFacts {
		readonly cancelled: boolean;
		readonly timedOut: boolean;
		readonly outputLimitExceeded: boolean;
		readonly effectiveReason?: 'cancelled' | 'time-limit' | 'output-limit';
	}
	export interface CompileDuration { readonly ms: number; readonly basis: 'runner-spawn-to-close' | 'notebook-spawn-to-close' | 'cph-request-to-settled' }
	export interface ProgramDuration { readonly ms: number; readonly basis: 'helper-resume-to-exit' | 'observed-resume-to-exit' | 'observed-resume-to-first-stop' | 'direct-spawn-to-close' }
	export type ExecutionScope = { readonly kind: 'batch' } | { readonly kind: 'input'; readonly index: number };
	export type ExecutionDiagnostic = { readonly scope: ExecutionScope; readonly stage: 'prepare' | 'compile-start' | 'program-start' | 'protocol' | 'cleanup'; readonly message: string }
		| { readonly scope: ExecutionScope; readonly stage: 'check'; readonly category: 'configuration-failed' | 'execution-failed' | 'cancelled' };
	export type ExecutionCleanup = { readonly scope: ExecutionScope; readonly status: 'succeeded' } | { readonly scope: ExecutionScope; readonly status: 'failed'; readonly message: string } | { readonly scope: ExecutionScope; readonly status: 'retained'; readonly reason: 'termination-unconfirmed' };
	export interface CompilationFacts {
		readonly status: 'succeeded' | 'failed' | 'timed-out' | 'output-limit' | 'cancelled' | 'start-failed';
		readonly exit?: ProcessExit;
		readonly stop: ExecutionStopFacts;
		readonly duration?: CompileDuration;
		readonly diagnostics: readonly ExecutionDiagnostic[];
	}
	export interface InputExecutionFacts {
		readonly boundary: 'not-requested' | 'resume-requested' | 'process-spawned';
		readonly exit?: ProgramExit;
		readonly stop: ExecutionStopFacts;
		readonly duration?: ProgramDuration;
		readonly diagnostics: readonly ExecutionDiagnostic[];
		readonly cleanup: readonly ExecutionCleanup[];
	}
	export type ExecutionCheck = 'passed' | 'wrong-answer' | 'runtime-error' | 'time-limit' | 'cancelled' | 'output-limit';
	export interface ExecutionFinish { readonly status: 'completed' | 'compile-failed' | 'cancelled' | 'failed'; readonly diagnostics: readonly ExecutionDiagnostic[]; readonly cleanup: readonly ExecutionCleanup[] }
	export type RunnerExecutionInput = { readonly index: 0; readonly mode: 'interactive'; readonly text: string | null } | { readonly index: 0; readonly mode: 'file'; readonly filePath: string; readonly bytesBase64: string };
	export interface CphExecutionInput { readonly index: number; readonly testCaseNumber: number; readonly input: string; readonly expectedOutput: string }
	export interface NotebookExecutionInput { readonly index: number; readonly text: string; readonly name: string; readonly cellNumber?: number; readonly cellId?: string }
	interface ExecutionStartCommon { readonly compiler: string; readonly args: readonly string[]; readonly compilerCwd: string; readonly runtimeCwd: string; readonly language: 'c' | 'cpp'; readonly command?: string }
	export type ExecutionStart = ExecutionStartCommon & (
		{ readonly source: 'runner'; readonly operation: 'run' | 'run-with-input'; readonly inputs: readonly [RunnerExecutionInput] }
		| { readonly source: 'cph'; readonly operation: 'test-one' | 'test-all'; readonly inputs: readonly CphExecutionInput[] }
		| { readonly source: 'notebook'; readonly operation: 'run-inputs'; readonly cellId: string; readonly codeNumber: number; readonly notebookPath?: string; readonly notebookName?: string; readonly codeCellNumber?: number; readonly inputs: readonly NotebookExecutionInput[] }
	);
	export type ExecutionStreamData = ({ readonly text: string; readonly bytesBase64?: never } | { readonly bytesBase64: string; readonly text?: never }) & { readonly sourceOmittedBytes?: number };
	export type ExecutionEvent = (
		{ readonly type: 'stream'; readonly phase: 'compiling'; readonly stream: 'stdout' | 'stderr' } & ExecutionStreamData
		| { readonly type: 'stream'; readonly phase: 'running'; readonly index: number; readonly stream: 'stdout' | 'stderr' | 'merged' } & ExecutionStreamData
		| { readonly type: 'compiled'; readonly result: CompilationFacts }
		| { readonly type: 'input-resume-requested' | 'input-process-spawned'; readonly index: number }
		| { readonly type: 'input-finished'; readonly index: number; readonly result: InputExecutionFacts }
		| { readonly type: 'input-checked'; readonly index: number; readonly verdict: ExecutionCheck }
	);
	export interface ExecutionObserver {
		start(snapshot: CompilationSourceSnapshot, metadata: ExecutionStart): void;
		event(event: ExecutionEvent): void;
		finish(outcome: ExecutionFinish): void | PromiseLike<void>;
	}
}
