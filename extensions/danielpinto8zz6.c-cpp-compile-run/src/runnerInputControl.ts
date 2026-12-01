/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as crypto from 'crypto';
import * as net from 'net';

export interface RunnerInputRequest {
	readonly executable: string;
	readonly inputPath?: string;
	readonly mergeOutput?: boolean;
}
export interface RunnerProgramResult {
	readonly exitCode: number;
	readonly runMs?: number;
}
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

/** Returns only after the request-private channel is listening. Process ownership stays with the caller. */
export async function createRunnerInputSession(helperPath: string, request: RunnerInputRequest, callbacks: RunnerInputCallbacks): Promise<RunnerInputSession> {
	const session = new RunnerInputControl(helperPath, request, callbacks);
	try {
		await session.listen();
		return session;
	} catch (error) {
		try { await session.dispose(); }
		catch (cleanupError) {
			throw new Error(`${error instanceof Error ? error.message : String(error)}\nRunner input cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`);
		}
		throw error;
	}
}

class RunnerInputControl implements RunnerInputSession {
	readonly launch: RunnerInputSession['launch'];
	private readonly pipe = `\\\\.\\pipe\\becoder-input-${process.pid}-${crypto.randomUUID()}`;
	private readonly server: net.Server;
	private socket: net.Socket | undefined;
	private buffer = '';
	private ready = false;
	private resumeRequested = false;
	private program: RunnerProgramResult | undefined;
	private failure: RunnerInputFailure | undefined;
	private stopped = false;
	private disposing = false;
	private closed = false;
	private startupArmed = false;
	private startupTimer: NodeJS.Timeout | undefined;
	private drainTimer: NodeJS.Timeout | undefined;
	private settle: () => void = () => undefined;
	private readonly ended = new Promise<void>(resolve => this.settle = resolve);
	private resultPromise: Promise<RunnerInputOutcome> | undefined;
	private disposePromise: Promise<void> | undefined;

	constructor(helperPath: string, request: RunnerInputRequest, private readonly callbacks: RunnerInputCallbacks) {
		this.launch = Object.freeze({ file: helperPath, args: Object.freeze([request.executable, request.inputPath ?? '--interactive', this.pipe, ...(request.mergeOutput ? ['--merge-output'] : [])]) });
		this.server = net.createServer(socket => {
			if (this.socket || this.disposing || this.stopped || this.failure) { socket.destroy(); return; }
			this.socket = socket;
			socket.setEncoding('utf8');
			socket.on('data', data => this.read(String(data)));
			socket.on('error', error => this.reportFailure({ kind: 'connection', message: error.message }));
			socket.on('close', () => {
				this.closed = true;
				this.clearStartupTimer();
				if (!this.stopped && !this.disposing && !this.failure) {
					if (this.buffer.length) { this.protocolFailure('Runner helper closed with an unfinished control message.'); }
					else if (!this.program) { this.reportFailure({ kind: 'connection', message: 'Runner input helper closed without a program result.' }); }
				}
				this.settle();
			});
		});
	}

	async listen(): Promise<void> {
		await new Promise<void>((resolve, reject) => {
			const listenError = (error: Error) => {
				this.reportFailure({ kind: 'listen', message: error.message });
				reject(error);
			};
			this.server.once('error', listenError);
			try {
				this.server.listen(this.pipe, () => { this.server.removeListener('error', listenError); resolve(); });
			} catch (error) {
				this.server.removeListener('error', listenError);
				listenError(error instanceof Error ? error : new Error(String(error)));
			}
		});
		this.server.on('error', error => this.reportFailure({ kind: 'connection', message: error.message }));
	}

	armStartupTimeout(): void {
		if (this.startupArmed || this.ready || this.stopped || this.failure || this.disposing) { return; }
		this.startupArmed = true;
		this.startupTimer = setTimeout(() => this.reportFailure({ kind: 'startup-timeout', message: 'Runner input helper did not start the program within 15 seconds.' }), 15000);
	}

	stop(): void {
		if (this.disposing) { return; }
		this.stopped = true;
		this.clearStartupTimer();
		// Before G the helper is waiting for permission: EOF releases its suspended process.
		// Once G was requested, keep the channel available for late exit facts.
		if (!this.resumeRequested) { this.socket?.destroy(); }
		this.settle();
	}

	fail(error: Error): void { this.reportFailure({ kind: 'spawn', message: error.message }); }

	private clearStartupTimer(): void {
		if (this.startupTimer) { clearTimeout(this.startupTimer); this.startupTimer = undefined; }
	}

	private reportFailure(failure: RunnerInputFailure): void {
		if (this.failure || this.disposing) { return; }
		this.failure = failure;
		this.clearStartupTimer();
		this.socket?.destroy();
		this.settle();
		// The first failure remains authoritative even when its observer also fails.
		try { this.rejectAsync(this.callbacks.onFailure(failure)); } catch { /* Never escape an IPC event callback. */ }
	}

	private rejectAsync(value: unknown): void {
		if (value && (typeof value === 'object' || typeof value === 'function') && typeof (value as PromiseLike<unknown>).then === 'function') {
			void Promise.resolve(value).catch((): void => undefined);
			throw new Error('Runner input callbacks must be synchronous.');
		}
	}

	private invoke(callback: () => unknown): unknown {
		try { const value = callback(); this.rejectAsync(value); return value; }
		catch (error) { this.reportFailure({ kind: 'callback', message: error instanceof Error ? error.message : String(error) }); return undefined; }
	}

	private protocolFailure(message = 'Invalid Runner input helper control message.'): void {
		this.reportFailure({ kind: 'protocol', message });
	}

	private read(data: string): void {
		if (this.disposing || this.failure) { return; }
		this.buffer += data;
		let newline: number;
		while ((newline = this.buffer.indexOf('\n')) !== -1) {
			if (newline > 4096) { this.protocolFailure('Runner helper control message exceeded its limit.'); return; }
			const line = this.buffer.slice(0, newline);
			this.buffer = this.buffer.slice(newline + 1);
			let message: Record<string, unknown>;
			try {
				const parsed: unknown = JSON.parse(line);
				if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { throw new Error('Expected a control message object.'); }
				message = parsed as Record<string, unknown>;
			} catch { this.protocolFailure(); return; }
			if (message.type === 'started' && this.startupArmed && !this.ready && Number.isSafeInteger(message.pid) && (message.pid as number) > 0) {
				this.ready = true;
				this.clearStartupTimer();
				if (this.stopped) { continue; }
				this.invoke(() => this.callbacks.beforeResume?.(message.pid as number));
				if (this.failure || this.stopped || this.disposing) { return; }
				const allowed = this.invoke(() => this.callbacks.canResume());
				if (this.failure || this.stopped || this.disposing) { return; }
				if (allowed !== true) { this.stop(); return; }
				if (!this.socket || this.socket.destroyed || !this.socket.writable) { this.reportFailure({ kind: 'connection', message: 'Runner helper control channel cannot request resume.' }); return; }
				try {
					// false means backpressure; the request was still queued.
					this.socket.write('G', error => { if (error) { this.reportFailure({ kind: 'connection', message: error.message }); } });
					this.resumeRequested = true;
				} catch (error) { this.reportFailure({ kind: 'connection', message: error instanceof Error ? error.message : String(error) }); return; }
				this.invoke(() => this.callbacks.onResumeRequested?.());
			} else if (message.type === 'exit' && this.resumeRequested && !this.program && uint32(message.code)) {
				if (Object.prototype.hasOwnProperty.call(message, 'runMs') && (typeof message.runMs !== 'number' || !Number.isFinite(message.runMs) || message.runMs < 0)) { this.protocolFailure('Invalid Runner program duration.'); return; }
				this.program = { exitCode: message.code, ...(message.runMs !== undefined ? { runMs: message.runMs as number } : {}) };
				if (!this.stopped) { this.invoke(() => this.callbacks.onProgramExit?.(this.program!)); }
			} else if (message.type === 'error' && typeof message.stage === 'string' && message.stage.trim() && uint32(message.code)) {
				this.reportFailure({ kind: 'helper', stage: message.stage, code: message.code, message: `Runner input helper failed (${message.stage}, Windows error ${message.code}).` });
			} else { this.protocolFailure(); return; }
			if (this.failure || this.disposing) { return; }
		}
		if (this.buffer.length > 4096) { this.protocolFailure('Runner helper control message exceeded its limit.'); }
	}

	result(): Promise<RunnerInputOutcome> {
		this.resultPromise ??= this.drain();
		return this.resultPromise;
	}

	private async drain(): Promise<RunnerInputOutcome> {
		try {
			if (!this.closed && !this.stopped && !this.failure && !this.disposing) {
				await Promise.race([this.ended, new Promise<void>(resolve => {
					this.drainTimer = setTimeout(() => {
						this.reportFailure({ kind: 'drain', message: this.program ? 'Runner helper control channel did not finish draining.' : 'Runner input helper exited without a program result.' });
						resolve();
					}, 1000);
				})]);
			}
			return { program: this.program, failure: this.failure, stopped: this.stopped };
		} finally {
			if (this.drainTimer) { clearTimeout(this.drainTimer); this.drainTimer = undefined; }
		}
	}

	dispose(): Promise<void> {
		if (!this.disposePromise) {
			this.disposing = true;
			this.clearStartupTimer();
			if (this.drainTimer) { clearTimeout(this.drainTimer); this.drainTimer = undefined; }
			this.socket?.destroy();
			this.settle();
			this.disposePromise = new Promise<void>((resolve, reject) => {
				this.server.close(error => {
					if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') { reject(error); }
					else { resolve(); }
				});
			});
		}
		return this.disposePromise;
	}
}

function uint32(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xFFFFFFFF;
}
