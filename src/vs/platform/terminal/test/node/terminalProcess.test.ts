/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type { IPty } from 'node-pty';
import { DeferredPromise, raceTimeout } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { isWindows } from '../../../../base/common/platform.js';
import { hasKey } from '../../../../base/common/types.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IProductService } from '../../../product/common/productService.js';
import { IShellLaunchConfig, ITerminalProcessOptions } from '../../common/terminal.js';
import { ChildProcessMonitor } from '../../node/childProcessMonitor.js';
import { TerminalProcess } from '../../node/terminalProcess.js';

suite('TerminalProcess startup disposal', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const options: ITerminalProcessOptions = {
		shellIntegration: { enabled: false, nonce: '' },
		windowsUseConptyDll: false,
		environmentVariableCollections: undefined,
		workspaceFolder: undefined,
		isScreenReaderOptimized: false
	};

	function createTerminal(shellLaunchConfig?: IShellLaunchConfig, cwd = process.cwd(), throttle?: () => Promise<void>) {
		let spawnAttempts = 0;
		class TestTerminalProcess extends TerminalProcess {
			protected override _throttleKillSpawn(): Promise<void> {
				return throttle ? throttle() : super._throttleKillSpawn();
			}
		}
		class Log extends NullLogService {
			override trace(message: string): void {
				if (message === 'node-pty.IPty#spawn') {
					spawnAttempts++;
				}
			}
		}
		const log = store.add(new Log());
		const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
		const terminal = store.add(new TestTerminalProcess(
			shellLaunchConfig ?? { executable: process.execPath, args: ['-e', 'setTimeout(() => process.exit(0), 250)'] },
			cwd, 80, 24, env, env, options, log, { applicationName: 'vscode' } as IProductService
		));
		return {
			terminal,
			observe: () => ({
				spawnAttempts,
				nativePtyPresent: Reflect.get(terminal, '_ptyProcess') !== undefined,
				titlePolling: Reflect.get(terminal, '_titleInterval') !== undefined
			}),
			cleanup: () => {
				// Clean this test's handles if a regression recreates resources after disposal.
				const interval: ReturnType<typeof setInterval> | undefined = Reflect.get(terminal, '_titleInterval');
				if (interval) {
					clearInterval(interval);
				}
				const pty: IPty | undefined = Reflect.get(terminal, '_ptyProcess');
				try {
					pty?.kill();
				} catch {
					// The short-lived child may already have exited.
				}
				const monitor: ChildProcessMonitor | undefined = Reflect.get(terminal, '_childProcessMonitor');
				monitor?.dispose();
				terminal.dispose();
			}
		};
	}

	async function shutdown(terminal: TerminalProcess, immediate = true): Promise<void> {
		const exited = new Promise<void>(resolve => store.add(Event.once(terminal.onProcessExit)(() => resolve())));
		terminal.shutdown(immediate);
		await exited;
	}

	for (const immediate of [true, false]) {
		test(`does not spawn when throttling ends before shutdown drains (immediate: ${immediate})`, async () => {
			const started = new DeferredPromise<void>();
			const throttle = new DeferredPromise<void>();
			const fixture = createTerminal(undefined, process.cwd(), () => {
				started.complete();
				return throttle.p;
			});
			try {
				const startup = fixture.terminal.start();
				await started.p;
				const stopped = shutdown(fixture.terminal, immediate);
				await throttle.complete();
				await startup;
				assert.strictEqual(fixture.observe().spawnAttempts, 0);
				await stopped;
				assert.deepStrictEqual(fixture.observe(), { spawnAttempts: 0, nativePtyPresent: false, titlePolling: false });
			} finally {
				await throttle.complete();
				fixture.cleanup();
			}
		});
	}

	test('does not spawn when started after shutdown', async () => {
		const fixture = createTerminal();
		try {
			await shutdown(fixture.terminal);
			await fixture.terminal.start();
			assert.deepStrictEqual(fixture.observe(), { spawnAttempts: 0, nativePtyPresent: false, titlePolling: false });
		} finally {
			fixture.cleanup();
		}
	});

	test('does not spawn after disposal during asynchronous validation', async () => {
		const fixture = createTerminal();
		try {
			const startup = fixture.terminal.start();
			fixture.terminal.dispose();
			await startup;
			assert.deepStrictEqual(fixture.observe(), { spawnAttempts: 0, nativePtyPresent: false, titlePolling: false });
		} finally {
			fixture.cleanup();
		}
	});

	test('does not spawn after disposal while spawn throttling is pending', async () => {
		const started = new DeferredPromise<void>();
		const throttle = new DeferredPromise<void>();
		const fixture = createTerminal(undefined, process.cwd(), () => {
			started.complete();
			return throttle.p;
		});
		try {
			const startup = fixture.terminal.start();
			await started.p;
			fixture.terminal.dispose();
			await throttle.complete();
			await startup;
			assert.deepStrictEqual(fixture.observe(), { spawnAttempts: 0, nativePtyPresent: false, titlePolling: false });
		} finally {
			await throttle.complete();
			fixture.cleanup();
		}
	});

	for (const disposeDuringDrain of isWindows ? [false, true] : [false]) {
		test(`stops a connected, silent child and releases its native process (dispose during drain: ${disposeDuringDrain})`, async function () {
			this.timeout(9000);
			const fixture = createTerminal({ executable: process.execPath, args: ['-e', 'setTimeout(() => process.exit(19), 10000)'] });
			const ready = Event.toPromise(fixture.terminal.onProcessReady);
			try {
				assert.strictEqual(await fixture.terminal.start(), undefined);
				const event = await raceTimeout(ready, 4000);
				assert.ok(event && event.pid > 0);
				const pty: IPty = Reflect.get(fixture.terminal, '_ptyProcess');
				assert.strictEqual(event.pid, pty.pid);
				const nativeExit = new Promise<number>(resolve => store.add(pty.onExit(e => resolve(e.exitCode))));
				if (disposeDuringDrain) {
					fixture.terminal.shutdown(false);
					fixture.terminal.dispose();
				} else {
					await shutdown(fixture.terminal);
				}
				assert.notStrictEqual(await raceTimeout(nativeExit, 3500), undefined, 'native child did not exit');
				assert.throws(() => process.kill(event.pid, 0), { code: 'ESRCH' });
				assert.deepStrictEqual(fixture.observe(), { spawnAttempts: 1, nativePtyPresent: false, titlePolling: false });
			} finally {
				fixture.cleanup();
			}
		});
	}

	if (isWindows) {
		for (const scenario of ['silent read', 'silent exit', 'connect failure', 'early shutdown'] as const) {
			test(`finishes a Windows PTY once without relying on initial output: ${scenario}`, async function () {
				this.timeout(9000);
				const command = scenario === 'silent read'
					? 'process.stdin.once("data", data => process.exit(data.toString().trim() === "42" ? 0 : 17)); setTimeout(() => process.exit(18), 4000)'
					: scenario === 'silent exit' ? 'process.exit(7)' : 'setTimeout(() => process.exit(19), 4000)';
				const fixture = createTerminal({ executable: process.execPath, args: ['-e', command] });
				const { terminal } = fixture;
				const ready: number[] = [];
				const exits: number[] = [];
				store.add(terminal.onProcessReady(({ pid }) => {
					ready.push(pid);
					if (scenario === 'silent read') {
						terminal.input('42\r');
					}
				}));
				store.add(terminal.onProcessExit(code => exits.push(code)));
				const exited = Event.toPromise(terminal.onProcessExit);
				try {
					if (scenario === 'connect failure') {
						// Keep the validated cwd intact, but pass a file to CreateProcess as its cwd.
						Reflect.get(terminal, '_ptyOptions').cwd = process.execPath;
					}
					assert.strictEqual(await terminal.start(), undefined);
					const pty: IPty = Reflect.get(terminal, '_ptyProcess');
					if (scenario === 'early shutdown') {
						terminal.shutdown(true);
						terminal.shutdown(false);
					}
					assert.notStrictEqual(await raceTimeout(exited, 6500), undefined, 'missing host exit');
					if (scenario === 'connect failure' || scenario === 'early shutdown') {
						assert.deepStrictEqual(ready, []);
						assert.strictEqual(pty.pid, 0);
					} else {
						assert.ok(pty.pid > 0);
						assert.deepStrictEqual(ready, [pty.pid]);
					}
					assert.deepStrictEqual(exits, [scenario === 'connect failure' ? 267 : scenario === 'silent exit' ? 7 : 0]);
					assert.deepStrictEqual(fixture.observe(), { spawnAttempts: 1, nativePtyPresent: false, titlePolling: false });
				} finally {
					fixture.cleanup();
				}
			});
		}
	}

	test('preserves invalid executable launch errors without spawning', async () => {
		const fixture = createTerminal({ executable: '/nonexistent/terminal-startup-disposal-test' });
		try {
			const result = await fixture.terminal.start();
			assert.ok(result && hasKey(result, { message: true }) && result.message);
			assert.deepStrictEqual(fixture.observe(), { spawnAttempts: 0, nativePtyPresent: false, titlePolling: false });
		} finally {
			fixture.cleanup();
		}
	});

	test('preserves invalid cwd launch errors without spawning', async () => {
		const fixture = createTerminal(undefined, '/nonexistent/terminal-startup-disposal-test');
		try {
			const result = await fixture.terminal.start();
			assert.ok(result && hasKey(result, { message: true }) && result.message);
			assert.deepStrictEqual(fixture.observe(), { spawnAttempts: 0, nativePtyPresent: false, titlePolling: false });
		} finally {
			fixture.cleanup();
		}
	});
});
