/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import type { CompilationSourceSnapshot, ExecutionObserver, ExecutionStart, ExecutionEvent, ExecutionFinish, ExecutionDiagnostic, ExecutionCleanup, ProcessExit, InputExecutionFacts } from 'becoder-execution';
import type { IBeaconOutput, IBeaconRecordWrite, IBeaconRunInput } from 'becoder-beacon';
import { ObservedOutput, type OutputTarget } from './runRecordAdapter';
import { normalizeRunRecord } from '../../../src/vs/platform/beacon/common/beaconRunRecord';
export type RuntimeEvidence = ExecutionObserver;

const iso = () => new Date().toISOString();
const checkMessages = { 'configuration-failed': 'Checker configuration failed.', 'execution-failed': 'Checker execution failed.', cancelled: 'Checker cancelled.' };
function duration(ms: number): number {
	if (!Number.isFinite(ms) || ms < 0) { throw new Error('Invalid observed execution duration.'); }
	return ms;
}
function exitFields(exit: ProcessExit | undefined): { exitCode?: number; signal?: string } {
	if (!exit) { return {}; }
	if (exit.kind === 'code' && Number.isInteger(exit.code)) { return { exitCode: exit.code }; }
	if (exit.kind === 'signal' && exit.signal) { return { signal: exit.signal }; }
	throw new Error('Invalid observed process exit.');
}
function diagnosticText(diagnostic: ExecutionDiagnostic): string {
	return diagnostic.stage === 'check' ? checkMessages[diagnostic.category] : diagnostic.message;
}
function cleanupText(cleanup: ExecutionCleanup): string | undefined {
	return cleanup.status === 'failed' ? cleanup.message : cleanup.status === 'retained' ? 'Execution directory retained: termination unconfirmed.' : undefined;
}

/** Projects owner facts; never infers process outcomes from UI or batch status. */
export class BeaconEvidence implements ExecutionObserver {
	private record: IBeaconRecordWrite<'run'> | undefined;
	private readonly channels = new Map<string, OutputTarget>();
	private readonly boundaries = new Map<number, InputExecutionFacts['boundary']>();
	private readonly finishedInputs = new Set<number>();
	private compiled = false;
	private done = false;
	private notified = false;
	constructor(private readonly handle: string | undefined, private readonly producer: ExecutionStart['source'], private readonly invoke: (operation: string, input: unknown) => PromiseLike<unknown>, private readonly failed: (error: unknown) => void) { }
	start(snapshot: CompilationSourceSnapshot, metadata: ExecutionStart): void {
		if (!this.handle || this.record || this.done) { return; }
		try {
			const meta = structuredClone(metadata);
			if (meta.source !== this.producer || !meta.inputs.length || meta.inputs.some((input, index) => input.index !== index)) { throw new Error('Invalid observed execution identity.'); }
			const code = Buffer.from(snapshot.bytesBase64, 'base64').toString('utf8');
			const codeHash = createHash('sha256').update(code.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
			let runs: IBeaconRunInput[];
			switch (meta.source) {
				case 'runner': runs = meta.inputs.map(input => ({ input: input.mode === 'file' ? { mode: 'file', text: Buffer.from(input.bytesBase64, 'base64').toString('utf8'), filePath: input.filePath } : { mode: 'interactive', text: input.text }, status: 'not-run', skipReason: 'failed' })); break;
				case 'cph': runs = meta.inputs.map(input => ({ input: { mode: 'text', text: input.input }, testCaseNumber: input.testCaseNumber, expectedOutput: input.expectedOutput, status: 'not-run', skipReason: 'failed' })); break;
				case 'notebook': runs = meta.inputs.map(input => ({ input: { mode: 'text', text: input.text }, inputName: input.name, ...(input.cellNumber !== undefined ? { inputCellNumber: input.cellNumber } : {}), status: 'not-run', skipReason: 'failed' })); break;
			}
			this.record = normalizeRunRecord({
				source: meta.source, operation: meta.operation, startedAt: iso(), endedAt: iso(), status: 'failed',
				program: { filePath: snapshot.originalPath, language: meta.language, code, codeHash, ...(meta.source === 'notebook' && meta.codeCellNumber !== undefined ? { codeCellNumber: meta.codeCellNumber } : {}) },
				compile: { status: 'start-failed', compiler: meta.compiler, args: [...meta.args], workingDirectory: meta.compilerCwd, output: { stdout: '', stderr: '' } },
				runs, workingDirectory: meta.runtimeCwd, ...(meta.command ? { command: meta.command } : {}),
				...(runs.some(run => run.input.text === null) ? { gaps: ['Reliable input text was not available; terminal echo is not stdin.'] } : {})
			});
		} catch (error) { this.fail(error); }
	}
	event(event: ExecutionEvent): void {
		if (!this.record || this.done) { return; }
		try {
			switch (event.type) {
				case 'stream': {
					const compiling = event.phase === 'compiling';
					if (event.phase === 'running') { this.input(event.index); if (this.finishedInputs.has(event.index)) { return; } }
					if (compiling && this.compiled) { return; }
					const output = event.phase === 'compiling' ? this.record.compile.output! : this.output(event.index);
					const stream: keyof IBeaconOutput = !compiling && this.producer !== 'cph' ? 'merged' : event.stream;
					const key = `${event.phase === 'compiling' ? 'compile' : event.index}:${stream}`;
					let channel = this.channels.get(key);
					if (!channel) { channel = { output, stream, observed: new ObservedOutput() }; this.channels.set(key, channel); }
					channel.observed.append(event.bytesBase64 !== undefined ? Buffer.from(event.bytesBase64, 'base64') : Buffer.from(event.text), event.sourceOmittedBytes ?? 0);
					break;
				}
				case 'compiled': {
					if (this.compiled) { throw new Error('Duplicate compilation observation.'); }
					this.compiled = true;
					const result = event.result;
					Object.assign(this.record.compile, { status: result.status }, exitFields(result.exit), result.duration ? { durationMs: duration(result.duration.ms) } : {});
					const text = result.diagnostics.map(diagnosticText).join('\n');
					if (text) { this.record.compile.error = text; }
					break;
				}
				case 'input-resume-requested': case 'input-process-spawned':
					this.input(event.index);
					if (!this.finishedInputs.has(event.index)) { this.boundaries.set(event.index, event.type === 'input-resume-requested' ? 'resume-requested' : 'process-spawned'); }
					break;
				case 'input-finished': {
					const item = this.input(event.index), result = event.result;
					if (this.finishedInputs.has(event.index)) { return; }
					this.finishedInputs.add(event.index);
					this.boundaries.set(event.index, result.boundary);
					const started = result.boundary !== 'not-requested';
					if (!started && (result.exit || result.duration)) { throw new Error('Unrequested input has process measurements.'); }
					if (started) {
						const reason = result.stop.effectiveReason;
						const status = reason === 'cancelled' ? 'cancelled' : reason === 'output-limit' ? 'output-limit' : reason === 'time-limit' ? 'timed-out'
							: result.exit ? result.exit.kind === 'code' && result.exit.code === 0 ? 'completed' : 'runtime-error'
								: result.diagnostics.some(diagnostic => diagnostic.stage === 'program-start') ? 'start-failed' : undefined;
						if (!status) { throw new Error('Input observation lacks an exit or an effective stop.'); }
						item.status = status; delete item.skipReason; this.output(event.index);
						Object.assign(item, exitFields(result.exit), result.duration ? { durationMs: duration(result.duration.ms) } : {});
					} else if (!result.stop.cancelled && result.diagnostics.some(diagnostic => diagnostic.stage === 'program-start')) {
						item.status = 'start-failed'; delete item.skipReason;
					}
					this.appendFacts(result.diagnostics, result.cleanup);
					break;
				}
				case 'input-checked': this.input(event.index).check = event.verdict; break;
				default: { const unreachable: never = event; throw new Error(`Unsupported execution observation: ${String(unreachable)}`); }
			}
		} catch (error) { this.fail(error); }
	}
	private input(index: number): IBeaconRunInput {
		if (!Number.isSafeInteger(index) || index < 0 || !this.record?.runs[index]) { throw new Error('Invalid observed input index.'); }
		return this.record.runs[index];
	}
	private output(index: number): IBeaconOutput {
		const item = this.input(index);
		return item.output ??= this.producer === 'cph' ? { stdout: '', stderr: '' } : { merged: '' };
	}
	private appendFacts(diagnostics: readonly ExecutionDiagnostic[], cleanups: readonly ExecutionCleanup[]): void {
		for (const fact of [...diagnostics.map(diagnostic => ({ scope: diagnostic.scope, text: diagnosticText(diagnostic) })), ...cleanups.map(cleanup => ({ scope: cleanup.scope, text: cleanupText(cleanup) }))]) {
			if (!fact.text) { continue; }
			const target = fact.scope.kind === 'input' ? this.input(fact.scope.index) : this.record!;
			const previous = typeof target.error === 'string' ? target.error : target.error?.text;
			target.error = previous ? `${previous}\n${fact.text}` : fact.text;
		}
	}
	async finish(outcome: ExecutionFinish): Promise<void> {
		if (this.done || !this.record) { return; }
		this.done = true;
		try {
			if (!this.compiled) { throw new Error('Execution observation lacks compilation facts.'); }
			const record = this.record;
			record.endedAt = iso(); record.status = outcome.status;
			this.appendFacts(outcome.diagnostics, outcome.cleanup);
			for (const [index, item] of record.runs.entries()) {
				if (!this.finishedInputs.has(index) && this.boundaries.has(index)) { throw new Error('Execution observation lacks input completion facts.'); }
				if (item.status === 'not-run') {
					if (outcome.status === 'completed' && record.compile.status === 'succeeded') { throw new Error('Completed batch lacks input observations.'); }
					delete item.output; item.skipReason = outcome.status === 'compile-failed' ? 'compile-failed' : outcome.status === 'cancelled' ? 'cancelled' : 'failed';
				}
			}
			for (const channel of this.channels.values()) { channel.observed.finish(); channel.output[channel.stream] = channel.observed.retain(); }
			const snapshot = structuredClone(normalizeRunRecord(record));
			this.record = undefined; this.channels.clear();
			await this.invoke('captureRun', { handle: this.handle, record: snapshot });
		} catch (error) { this.fail(error); }
		finally { this.record = undefined; this.channels.clear(); }
	}
	private fail(error: unknown): void {
		this.done = true; this.record = undefined; this.channels.clear();
		if (this.notified) { return; }
		this.notified = true;
		try { this.failed(error); } catch { /* Observation cannot control execution. */ }
	}
}
