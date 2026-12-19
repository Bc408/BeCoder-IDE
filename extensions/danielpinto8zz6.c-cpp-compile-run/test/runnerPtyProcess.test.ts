/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { EventEmitter } from 'events';
import test, { mock } from 'node:test';
import type { IPty } from 'node-pty';

import { RunnerPtyProcess, type RunnerPtyProcessDependencies } from '../src/runnerPtyProcess';

class FakePty {
	readonly writes: string[] = [];
	readonly resizes: Array<[number, number]> = [];
	killCount = 0;
	private readonly dataListeners: Array<(data: string) => void> = [];
	private readonly exitListeners: Array<(exit: { exitCode: number; signal?: number }) => void> = [];

	onData(listener: (data: string) => void): { dispose: () => void } {
		this.dataListeners.push(listener);
		return { dispose: () => this.dataListeners.splice(this.dataListeners.indexOf(listener), 1) };
	}

	onExit(listener: (exit: { exitCode: number; signal?: number }) => void): { dispose: () => void } {
		this.exitListeners.push(listener);
		return { dispose: () => this.exitListeners.splice(this.exitListeners.indexOf(listener), 1) };
	}

	captureListeners() {
		return { data: this.dataListeners[0], exit: this.exitListeners[0] };
	}

	write(data: string): void { this.writes.push(data); }
	resize(cols: number, rows: number): void { this.resizes.push([cols, rows]); }
	kill(): void { this.killCount++; }

	emitData(data: string): void { for (const listener of this.dataListeners) { listener(data); } }
	emitExit(exitCode: number): void { for (const listener of this.exitListeners) { listener({ exitCode }); } }
}

function dependencies(fake: FakePty): RunnerPtyProcessDependencies {
	return { spawn: (() => fake) as unknown as RunnerPtyProcessDependencies['spawn'] };
}

test('ignores a late resize while the exited console is still draining output', () => {
	class DrainingPty extends FakePty {
		override resize(): void { throw new Error('Cannot resize a pty that has already exited'); }
	}
	const fake = new DrainingPty();
	let exitCode: number | undefined;
	const runner = new RunnerPtyProcess({ file: 'program.exe', args: [], cwd: '.', env: {}, cols: 80, rows: 24 }, {
		onData: () => undefined, onExit: exit => exitCode = exit.exitCode
	}, dependencies(fake));
	try {
		assert.strictEqual(runner.resize(100, 30), false);
		fake.emitExit(7);
		assert.strictEqual(exitCode, 7);
	} finally { runner.dispose(); }
});

test('does not hide other resize failures in a live console', () => {
	class BrokenPty extends FakePty {
		override resize(): void { throw new Error('native resize failed'); }
	}
	const runner = new RunnerPtyProcess({ file: 'program.exe', args: [], cwd: '.', env: {}, cols: 80, rows: 24 }, {
		onData: () => undefined, onExit: () => undefined
	}, dependencies(new BrokenPty()));
	try { assert.throws(() => runner.resize(100, 30), /native resize failed/); }
	finally { runner.dispose(); }
});

class SilentConpty extends FakePty {
	readonly _socket = new EventEmitter();
	_isReady = false;
	_deferreds: Array<{ run(): void }> = [];
	readonly worker = {
		_isDisposed: false,
		disposals: 0,
		dispose() { this._isDisposed = true; this.disposals++; }
	};
	readonly _agent = { _conoutSocketWorker: this.worker, exitCode: undefined as number | undefined };

	private defer(operation: () => void): void {
		if (this._isReady) {
			operation();
		} else {
			this._deferreds.push({ run: operation });
		}
	}

	override write(data: string): void { this.defer(() => super.write(data)); }
	override resize(cols: number, rows: number): void { this.defer(() => super.resize(cols, rows)); }
	override kill(): void { this.defer(() => super.kill()); }
}

const windowsOnly = { skip: process.platform !== 'win32' };
const options = { file: 'program.exe', args: [], cwd: '.', env: {}, cols: 80, rows: 24 } as const;

function silentSession(fake: SilentConpty, onExit: (code: number) => void) {
	const ptyModule: typeof import('node-pty') = require('node-pty');
	const mockedSpawn = mock.method(ptyModule, 'spawn', () => fake as unknown as IPty);
	try {
		return new RunnerPtyProcess(options, {
			onData: () => assert.fail('This program has not produced output'),
			onExit: exit => onExit(exit.exitCode)
		});
	} finally {
		mockedSpawn.mock.restore();
	}
}

test('an unreviewed node-pty version is rejected before Windows spawns a process', windowsOnly, () => {
	const manifest: { version: string } = require('node-pty/package.json');
	const installedVersion = manifest.version;
	try {
		manifest.version = '0.0.0-unreviewed';
		assert.throws(() => silentSession(new SilentConpty(), () => undefined), /ConPTY compatibility/);
	} finally {
		manifest.version = installedVersion;
	}
});

test('releases queued operations when ConPTY connects before producing output', windowsOnly, t => {
	const fake = new SilentConpty();
	const runner = silentSession(fake, () => undefined);
	t.after(() => runner.dispose());
	assert.strictEqual(runner.write('张三\r'), true);
	assert.strictEqual(runner.resize(100, 30), true);
	assert.strictEqual(runner.kill(), true);
	assert.deepStrictEqual(fake.writes, []);
	assert.deepStrictEqual(fake.resizes, []);
	assert.strictEqual(fake.killCount, 0);

	fake._socket.emit('ready_datapipe');
	fake._socket.emit('ready_datapipe');
	assert.deepStrictEqual(fake.writes, ['张三\r']);
	assert.deepStrictEqual(fake.resizes, [[100, 30]]);
	assert.strictEqual(fake.killCount, 1);
	assert.deepStrictEqual(fake._deferreds, []);
});

test('a failed Windows connection retires pending operations without disposing the worker twice', windowsOnly, t => {
	const fake = new SilentConpty();
	const exits: number[] = [];
	const runner = silentSession(fake, code => exits.push(code));
	t.after(() => runner.dispose());
	runner.write('stale\r');
	runner.resize(100, 30);
	// The agent owns startup failure cleanup and emits exit before the destroyed socket closes.
	fake._agent.exitCode = -1;
	fake.worker.dispose();
	fake.emitExit(-1);
	fake.emitExit(0);
	runner.dispose();
	fake._socket.emit('close');
	fake._socket.emit('ready_datapipe');
	assert.deepStrictEqual(exits, [-1]);
	assert.deepStrictEqual(fake.writes, []);
	assert.deepStrictEqual(fake.resizes, []);
	assert.deepStrictEqual(fake._deferreds, []);
	assert.strictEqual(fake.worker.disposals, 1);
});

test('disposing before the data pipe connects still kills the silent process and releases its worker', windowsOnly, () => {
	const fake = new SilentConpty();
	const runner = silentSession(fake, () => assert.fail('disposed session received an exit'));
	runner.dispose();
	fake._socket.emit('ready_datapipe');
	fake._socket.emit('close');
	fake.emitExit(1);
	runner.dispose();
	assert.strictEqual(fake.killCount, 1);
	assert.strictEqual(fake.worker.disposals, 1);
});

test('an exited console cannot replay pending resize or input on a delayed pipe connection', windowsOnly, t => {
	const fake = new SilentConpty();
	const exits: number[] = [];
	const runner = silentSession(fake, code => exits.push(code));
	t.after(() => runner.dispose());
	runner.write('too late\r');
	runner.resize(100, 30);
	fake._agent.exitCode = 7;
	fake._socket.emit('ready_datapipe');
	fake._socket.emit('close');
	fake.emitExit(7);
	runner.dispose();
	assert.deepStrictEqual(exits, [7]);
	assert.deepStrictEqual(fake.writes, []);
	assert.deepStrictEqual(fake.resizes, []);
	assert.strictEqual(fake.killCount, 1);
	assert.strictEqual(fake.worker.disposals, 1);
});

test('captured callbacks cannot deliver data or exit after disposal', () => {
	const fake = new FakePty();
	const runner = new RunnerPtyProcess(options, {
		onData: () => assert.fail('late output'), onExit: () => assert.fail('late exit')
	}, dependencies(fake));
	const late = fake.captureListeners();
	runner.dispose();
	late.exit({ exitCode: 1 });
	late.data('stale');
});

test('forwards one PTY data stream without reordering', () => {
	const fake = new FakePty();
	const output: string[] = [];
	const process = new RunnerPtyProcess({ file: 'program.exe', args: [], cwd: '.', env: { TERM: 'xterm-256color', NO_COLOR: '1' }, cols: 80, rows: 24 }, {
		onData: data => output.push(data),
		onExit: () => undefined
	}, dependencies(fake));

	fake.emitData('cout-1');
	fake.emitData('cerr-1');
	fake.emitData('cout-2');

	assert.deepStrictEqual(output, ['cout-1', 'cerr-1', 'cout-2']);
	assert.strictEqual(process.write('input\n'), true);
	assert.deepStrictEqual(fake.writes, ['input\n']);
	process.dispose();
});

test('validates dimensions and disposes the PTY exactly once', () => {
	const fake = new FakePty();
	let exitCode: number | undefined;
	const process = new RunnerPtyProcess({ file: 'program.exe', args: [], cwd: '.', env: { TERM: 'xterm-256color' }, cols: 80, rows: 24 }, {
		onData: () => undefined,
		onExit: exit => exitCode = exit.exitCode
	}, dependencies(fake));

	assert.strictEqual(process.resize(0, 24), false);
	assert.strictEqual(process.resize(100, 30), true);
	assert.deepStrictEqual(fake.resizes, [[100, 30]]);
	fake.emitExit(7);
	assert.strictEqual(exitCode, 7);
	assert.strictEqual(process.write('late'), false);
	assert.strictEqual(process.kill(), false);
	process.dispose();
	process.dispose();
	assert.strictEqual(fake.killCount, 1);
});

test('kills an active PTY when disposed before exit', () => {
	const fake = new FakePty();
	const process = new RunnerPtyProcess({ file: 'program.exe', args: [], cwd: '.', env: { TERM: 'xterm-256color' }, cols: 80, rows: 24 }, {
		onData: () => undefined,
		onExit: () => undefined
	}, dependencies(fake));

	process.dispose();
	assert.strictEqual(fake.killCount, 1);
});
