/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import type { CompilationSourceSnapshot, ExecutionObserver as RuntimeEvidence } from 'becoder-execution';
export type { CompilationSourceSnapshot, ExecutionObserver as RuntimeEvidence } from 'becoder-execution';

export interface CompilationPlan {
	readonly compiler: string;
	readonly args: readonly string[];
	readonly environment: Record<string, string>;
	readonly sourceSnapshot?: CompilationSourceSnapshot;
}


export interface RunnerInputRequest {
	readonly executable: string;
	readonly inputPath?: string;
	readonly mergeOutput?: boolean;
}

export interface RunnerProgramResult { readonly exitCode: number; readonly runMs?: number }

export interface RunnerInputFailure {
	readonly kind: 'listen' | 'startup-timeout' | 'protocol' | 'connection' | 'helper' | 'callback' | 'spawn' | 'drain';
	readonly message: string;
	readonly stage?: string;
	readonly code?: number;
}

export interface RunnerInputCallbacks {
	readonly beforeResume?: (pid: number) => void;
	readonly canResume: () => boolean;
	readonly onResumeRequested?: () => void;
	readonly onProgramExit?: (result: RunnerProgramResult) => void;
	readonly onFailure: (failure: RunnerInputFailure) => void;
}

export interface RunnerInputOutcome {
	readonly program?: RunnerProgramResult;
	readonly failure?: RunnerInputFailure;
	readonly stopped: boolean;
}

export interface RunnerInputSession {
	readonly launch: { readonly file: string; readonly args: readonly string[] };
	armStartupTimeout(): void;
	stop(): void;
	fail(error: Error): void;
	result(): Promise<RunnerInputOutcome>;
	dispose(): Promise<void>;
}

export type CreateInputSession = (request: RunnerInputRequest, callbacks: RunnerInputCallbacks) => Promise<RunnerInputSession>;

export interface RunnerCompilerApi {
	createInputSession: CreateInputSession;
	prepareCompilation(source: string, output: string, session: string): CompilationPlan;
	prepareCapturedCompilation(source: string, output: string, session: string): Promise<CompilationPlan & { readonly sourceSnapshot: CompilationSourceSnapshot }>;
	createEvidence(handle: string, producer: 'runner' | 'cph', failed: (error: unknown) => void): RuntimeEvidence;
}
