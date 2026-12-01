/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ExecutionStart, ExecutionEvent, ExecutionObserver, CompilationSourceSnapshot, CompilationFacts, InputExecutionFacts, ProcessExit, ExecutionDiagnostic } from 'becoder-execution';

const stop = { cancelled: false, timedOut: false, outputLimitExceeded: false };
const common = { compiler: 'gcc', args: [] as string[], compilerCwd: 'compile', runtimeCwd: 'run', language: 'cpp' as const };
const runner = { ...common, source: 'runner', operation: 'run', inputs: [{ index: 0, mode: 'interactive', text: null as string | null }] } satisfies ExecutionStart;
const cph = { ...common, source: 'cph', operation: 'test-one', inputs: [{ index: 0, testCaseNumber: 4, input: '', expectedOutput: '' }] } satisfies ExecutionStart;
const notebook = { ...common, source: 'notebook', operation: 'run-inputs', cellId: 'code', codeNumber: 2, inputs: [{ index: 0, text: '', name: 'empty' }] } satisfies ExecutionStart;
const compiled = { status: 'succeeded', exit: { kind: 'code', code: 0 }, stop, diagnostics: [] as const, duration: { ms: 0, basis: 'runner-spawn-to-close' } } satisfies CompilationFacts;
const input = { boundary: 'resume-requested', stop, diagnostics: [] as const, cleanup: [] as const } satisfies InputExecutionFacts;
const events = [
	{ type: 'stream', phase: 'running', index: 0, stream: 'merged', text: '' },
	{ type: 'compiled', result: compiled },
	{ type: 'input-resume-requested', index: 0 },
	{ type: 'input-process-spawned', index: 0 },
	{ type: 'input-finished', index: 0, result: input },
	{ type: 'input-checked', index: 0, verdict: 'passed' }
] satisfies ExecutionEvent[];
const snapshot = { originalPath: 'source.cpp', canonicalPath: 'source.cpp', path: 'snapshot.cpp', capturedAt: 0, bytesBase64: '', byteLength: 0, sha256: '' } satisfies CompilationSourceSnapshot;
const sync = { start() { }, event() { }, finish() { } } satisfies ExecutionObserver;
const asyncObserver = { ...sync, finish: () => Promise.resolve() as PromiseLike<void> } satisfies ExecutionObserver;
void [runner, cph, notebook, events, snapshot, asyncObserver];

// @ts-expect-error Removed aliases cannot enter the observer protocol.
const oldEvent: ExecutionEvent = { type: 'input-started', index: 0 };
// @ts-expect-error Program streams must identify their input.
const missingIndex: ExecutionEvent = { type: 'stream', phase: 'running', stream: 'stdout', text: '' };
// @ts-expect-error A stream has one representation.
const doubleData: ExecutionEvent = { type: 'stream', phase: 'compiling', stream: 'stderr', text: '', bytesBase64: '' };
// @ts-expect-error Unknown exit is expressed by absence, not an empty exit.
const emptyExit: ProcessExit = {};
// @ts-expect-error A process exits by code or signal.
const doubleExit: ProcessExit = { kind: 'code', code: 0, signal: 'SIGTERM' };
// @ts-expect-error Operations belong to their source.
const wrongOperation: ExecutionStart = { ...runner, operation: 'test-all' };
// @ts-expect-error Compile and program duration bases cannot be interchanged.
const wrongCompile: CompilationFacts = { ...compiled, duration: { ms: 0, basis: 'helper-resume-to-exit' } };
// @ts-expect-error Program duration cannot use compile timing.
const wrongProgram: InputExecutionFacts = { ...input, duration: { ms: 0, basis: 'runner-spawn-to-close' } };
// @ts-expect-error Checker diagnostics cannot carry private raw text.
const privateCheck: ExecutionDiagnostic = { scope: { kind: 'input', index: 0 }, stage: 'check', category: 'execution-failed', message: 'private' };
void [oldEvent, missingIndex, doubleData, emptyExit, doubleExit, wrongOperation, wrongCompile, wrongProgram, privateCheck];
