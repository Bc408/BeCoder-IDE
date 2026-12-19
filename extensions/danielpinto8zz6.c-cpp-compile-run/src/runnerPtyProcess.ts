/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn, type IDisposable, type IPty, type IWindowsPtyForkOptions } from 'node-pty';

export type RunnerPtySpawnOptions = {
	readonly file: string;
	readonly args: readonly string[];
	readonly cwd: string;
	readonly env: Record<string, string>;
	readonly cols: number;
	readonly rows: number;
	readonly inheritCursor?: boolean;
};

export type RunnerPtyProcessDependencies = {
	readonly spawn: typeof spawn;
};

export type RunnerPtyExit = {
	readonly exitCode: number;
	readonly signal?: number;
};

export type RunnerPtyProcessCallbacks = {
	readonly onData: (data: string) => void;
	readonly onExit: (exit: RunnerPtyExit) => void;
};

// node-pty 1.2.0-beta.19 waits for first output before running deferred
// operations. A silent program may need input or cancellation to produce any.
// Keep the private Windows contract and its version check together.
function spawnRunnerPty(file: string, args: string[], options: IWindowsPtyForkOptions, killRequested: () => boolean): IPty {
	if (process.platform !== 'win32') {
		return spawn(file, args, options);
	}
	if (require('node-pty/package.json').version !== '1.2.0-beta.19') {
		throw new Error('Runner ConPTY compatibility must be reviewed for this node-pty version.');
	}
	const pty = spawn(file, args, options) as IPty & {
		_socket: NodeJS.EventEmitter;
		_isReady: boolean;
		_deferreds: Array<{ run(): void }>;
		_agent: { exitCode?: number; _conoutSocketWorker: { _isDisposed: boolean; dispose(): void } };
	};
	const worker = pty._agent?._conoutSocketWorker;
	if (typeof pty._socket?.once !== 'function' || typeof pty._socket?.off !== 'function' ||
		typeof pty._isReady !== 'boolean' || !Array.isArray(pty._deferreds) ||
		typeof worker?._isDisposed !== 'boolean' || typeof worker.dispose !== 'function') {
		pty.kill();
		throw new Error('Unexpected node-pty readiness state.');
	}
	const onConnected = () => {
		if (pty._isReady) {
			return;
		}
		pty._isReady = true;
		const pending = pty._deferreds;
		pty._deferreds = [];
		if (pty._agent.exitCode !== undefined) {
			// A fast process can exit before the pipe connects. Drop stale input
			// and resizes, but still honour a previously deferred native teardown.
			if (killRequested()) {
				pty.kill();
			}
			return;
		}
		for (const operation of pending) {
			operation.run();
		}
	};
	pty._socket.once('ready_datapipe', onConnected);
	pty._socket.once('close', () => {
		// Failed connections never fire ready_datapipe. The agent disposes its
		// own worker on failure, but natural EOF may have no final data event.
		pty._socket.off('ready_datapipe', onConnected);
		pty._deferreds = [];
		if (options.useConptyDll && !worker._isDisposed) {
			worker.dispose();
		}
	});
	return pty;
}

/**
 * Owns one user-program ConPTY session. The owner must dispose it after the
 * exit callback or when the terminal is closed.
 */
export class RunnerPtyProcess implements IDisposable {
	private readonly pty: IPty;
	private readonly subscriptions: IDisposable[] = [];
	private disposed = false;
	private exited = false;
	private killRequested = false;

	constructor(
		options: RunnerPtySpawnOptions,
		callbacks: RunnerPtyProcessCallbacks,
		dependencies?: RunnerPtyProcessDependencies
	) {
		const env = { ...options.env };
		for (const key of Object.keys(env)) {
			if (['NO_COLOR', 'TERM', 'COLORTERM'].includes(key.toUpperCase())) {
				delete env[key];
			}
		}
		env.TERM = 'xterm-256color';
		env.COLORTERM = 'truecolor';
		const forkOptions: IWindowsPtyForkOptions = {
			cwd: options.cwd,
			env,
			cols: options.cols,
			rows: options.rows,
			useConpty: true,
			// Windows 10's inbox console corrupts UTF-8 cooked reads (scanf/cin).
			// Use the already bundled console host, as the native terminal does.
			useConptyDll: true,
			conptyInheritCursor: options.inheritCursor ?? false,
			name: env.TERM ?? 'BeCoder Runner'
		};
		this.pty = dependencies
			? dependencies.spawn(options.file, [...options.args], forkOptions)
			: spawnRunnerPty(options.file, [...options.args], forkOptions, () => this.killRequested);
		this.subscriptions.push(
			this.pty.onData(data => {
				if (!this.disposed && !this.exited) {
					callbacks.onData(data);
				}
			}),
			this.pty.onExit(exit => {
				if (this.disposed || this.exited) {
					return;
				}
				this.exited = true;
				callbacks.onExit({ exitCode: exit.exitCode, signal: exit.signal });
			})
		);
	}

	write(data: string): boolean {
		if (this.disposed || this.exited || this.killRequested) {
			return false;
		}
		this.pty.write(data);
		return true;
	}

	resize(cols: number, rows: number): boolean {
		if (this.disposed || this.exited || this.killRequested || !Number.isInteger(cols) || !Number.isInteger(rows) || cols <= 0 || rows <= 0) {
			return false;
		}
		try {
			this.pty.resize(cols, rows);
			return true;
		} catch (error) {
			// node-pty marks its native process exited before draining output and
			// publishing onExit. A delayed workbench resize can reach that gap.
			if (error instanceof Error && error.message === 'Cannot resize a pty that has already exited') {
				return false;
			}
			throw error;
		}
	}

	kill(): boolean {
		if (this.disposed || this.exited || this.killRequested) {
			return false;
		}
		this.pty.kill();
		this.killRequested = true;
		return true;
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		for (const subscription of this.subscriptions) {
			subscription.dispose();
		}
		this.subscriptions.length = 0;
		// Windows ConPTY still owns native resources and a conout worker after
		// the program exit event. Match the core terminal's post-exit cleanup.
		if (!this.killRequested) {
			this.pty.kill();
			this.killRequested = true;
		}
	}
}
