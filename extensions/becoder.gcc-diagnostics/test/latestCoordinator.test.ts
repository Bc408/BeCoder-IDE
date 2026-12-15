/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { suite, test } from 'node:test';

import { CoordinatorClock, LatestRequestCoordinator, RequestResult, VersionedTarget } from '../src/latestCoordinator';

interface Scheduled {
	readonly id: number;
	readonly due: number;
	readonly callback: () => void;
}

class FakeClock implements CoordinatorClock {
	private current = 0;
	private nextId = 0;
	private readonly scheduled = new Map<number, Scheduled>();

	now(): number {
		return this.current;
	}

	setTimeout(callback: () => void, delayMs: number): unknown {
		const id = ++this.nextId;
		this.scheduled.set(id, { id, due: this.current + delayMs, callback });
		return id;
	}

	clearTimeout(handle: unknown): void {
		this.scheduled.delete(handle as number);
	}

	advance(milliseconds: number): void {
		this.current += milliseconds;
		for (const item of [...this.scheduled.values()].sort((left, right) => left.due - right.due)) {
			if (item.due <= this.current && this.scheduled.delete(item.id)) {
				item.callback();
			}
		}
	}
}

interface Deferred<T> {
	readonly promise: Promise<T>;
	readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>(resolvePromise => resolve = resolvePromise);
	return { promise, resolve };
}

async function flush(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
}

suite('latest request coordinator', () => {
	test('debounces pending work and starts only the latest target', async () => {
		const clock = new FakeClock();
		const started: string[] = [];
		const published: string[] = [];
		const coordinator = new LatestRequestCoordinator<VersionedTarget, string>(
			async target => {
				started.push(target.uri);
				return { kind: 'success', value: target.uri };
			},
			(_target, value) => { published.push(value); return true; },
			() => undefined,
			clock
		);

		coordinator.schedule({ uri: 'a', version: 1, inputKey: 'a:1' }, 800, 'edit');
		coordinator.schedule({ uri: 'b', version: 1, inputKey: 'b:1' }, 800, 'edit');
		clock.advance(799);
		assert.deepStrictEqual(started, []);
		clock.advance(1);
		await flush();
		assert.deepStrictEqual(started, ['b']);
		assert.deepStrictEqual(published, ['b']);
	});

	test('cancels active work and never publishes the superseded result', async () => {
		const clock = new FakeClock();
		const requests = new Map<string, Deferred<RequestResult<string>>>();
		const signals = new Map<string, AbortSignal>();
		const published: string[] = [];
		const coordinator = new LatestRequestCoordinator<VersionedTarget, string>(
			(target, signal) => {
				signals.set(target.uri, signal);
				const request = deferred<RequestResult<string>>();
				requests.set(target.uri, request);
				return request.promise;
			},
			(_target, value) => { published.push(value); return true; },
			() => undefined,
			clock
		);

		coordinator.schedule({ uri: 'a', version: 1, inputKey: 'a:1' }, 0, 'save');
		clock.advance(0);
		coordinator.schedule({ uri: 'b', version: 1, inputKey: 'b:1' }, 0, 'save');
		assert.strictEqual(signals.get('a')?.aborted, true);
		assert.strictEqual(coordinator.cancellationCount, 1);
		clock.advance(0);
		assert.strictEqual(requests.has('b'), false);
		requests.get('a')?.resolve({ kind: 'success', value: 'stale' });
		await flush();
		assert.strictEqual(requests.has('b'), true);
		requests.get('b')?.resolve({ kind: 'success', value: 'fresh' });
		await flush();
		assert.deepStrictEqual(published, ['fresh']);
	});

	test('starts only the latest slot after a canceled active request retires', async () => {
		const clock = new FakeClock();
		const requests = new Map<string, Deferred<RequestResult<string>>>();
		const started: string[] = [];
		const coordinator = new LatestRequestCoordinator<VersionedTarget, string>(
			target => {
				started.push(target.uri);
				const request = deferred<RequestResult<string>>();
				requests.set(target.uri, request);
				return request.promise;
			},
			() => true,
			() => undefined,
			clock
		);

		coordinator.schedule({ uri: 'a', version: 1, inputKey: 'a:1' }, 0, 'save');
		clock.advance(0);
		coordinator.schedule({ uri: 'b', version: 1, inputKey: 'b:1' }, 0, 'save');
		clock.advance(0);
		coordinator.schedule({ uri: 'c', version: 1, inputKey: 'c:1' }, 0, 'save');
		clock.advance(0);
		assert.deepStrictEqual(started, ['a']);

		requests.get('a')?.resolve({ kind: 'success', value: 'stale' });
		await flush();
		assert.deepStrictEqual(started, ['a', 'c']);
		assert.strictEqual(requests.has('b'), false);
	});

	test('lets an immediate save replace a pending edit of the same version', async () => {
		const clock = new FakeClock();
		const waits: number[] = [];
		const coordinator = new LatestRequestCoordinator<VersionedTarget, string>(
			async (_target, _signal, waitMs) => {
				waits.push(waitMs);
				return { kind: 'success', value: 'done' };
			},
			() => true,
			() => undefined,
			clock
		);

		const target = { uri: 'a', version: 2, inputKey: 'a:2' };
		coordinator.schedule(target, 800, 'edit');
		clock.advance(100);
		coordinator.schedule(target, 0, 'save');
		clock.advance(0);
		await flush();
		assert.deepStrictEqual(waits, [100]);
	});

	test('does not rerun a successfully completed document version', async () => {
		const clock = new FakeClock();
		let starts = 0;
		const coordinator = new LatestRequestCoordinator<VersionedTarget, string>(
			async () => {
				starts++;
				return { kind: 'success', value: 'done' };
			},
			() => true,
			() => undefined,
			clock
		);

		const target = { uri: 'a', version: 3, inputKey: 'a:3' };
		coordinator.schedule(target, 0, 'save');
		clock.advance(0);
		await flush();
		coordinator.schedule(target, 0, 'save');
		clock.advance(0);
		await flush();
		assert.strictEqual(starts, 1);
	});

	test('a changed dependency generation reruns an unchanged translation unit after a dependency changes', async () => {
		const clock = new FakeClock();
		let starts = 0;
		const coordinator = new LatestRequestCoordinator<VersionedTarget, string>(
			async () => {
				starts++;
				return { kind: 'success', value: 'done' };
			},
			() => true,
			() => undefined,
			clock
		);

		const target = { uri: 'source.cpp', version: 1, inputKey: 'source.cpp:1' };
		coordinator.schedule(target, 0, 'save');
		clock.advance(0);
		await flush();
		coordinator.schedule({ ...target, inputKey: 'source.cpp:1:generation2' }, 0, 'invalidate');
		clock.advance(0);
		await flush();
		assert.strictEqual(starts, 2);
	});
	test('focus does not move edit deadline', async () => {
		const clock = new FakeClock();
		const starts: number[] = [];
		const coordinator = new LatestRequestCoordinator<VersionedTarget, string>(async () => {
			starts.push(clock.now());
			return { kind: 'success', value: '' };
		}, () => true, () => assert.fail(), clock);
		const target = { uri: 'a', version: 1, inputKey: 'a1' };
		coordinator.schedule(target, 800, 'edit');
		clock.advance(200);
		coordinator.schedule(target, 0, 'focus');
		clock.advance(400);
		coordinator.schedule(target, 0, 'focus');
		clock.advance(199);
		assert.deepStrictEqual(starts, []);
		clock.advance(1);
		await flush();
		assert.deepStrictEqual(starts, [800]);
	});

	test('save wins once in either order and never aborts a running check', async () => {
		for (const focusFirst of [true, false]) {
			const clock = new FakeClock();
			const starts: number[] = [];
			const pending = deferred<RequestResult<string>>();
			const coordinator = new LatestRequestCoordinator<VersionedTarget, string>(() => {
				starts.push(clock.now());
				return pending.promise;
			}, () => true, () => assert.fail(), clock);
			const target = { uri: 'a', version: 1, inputKey: 'a1' };
			coordinator.schedule(target, 800, 'edit');
			clock.advance(300);
			for (const focus of [focusFirst, !focusFirst, false, true]) {
				coordinator.schedule(target, 0, focus ? 'focus' : 'save');
				clock.advance(0);
			}
			pending.resolve({ kind: 'success', value: '' });
			await flush();
			assert.deepStrictEqual(starts, [300]);
			assert.strictEqual(coordinator.cancellationCount, 0);
		}
	});

	test('only published results are reusable', async () => {
		const clock = new FakeClock();
		let starts = 0;
		const coordinator = new LatestRequestCoordinator<VersionedTarget, string>(async () => {
			starts++;
			return { kind: 'success', value: '' };
		}, () => starts !== 1, () => assert.fail(), clock);
		const target = { uri: 'a', version: 1, inputKey: 'a1' };
		for (let i = 0; i < 3; i++) {
			coordinator.schedule(target, 0, 'save');
			clock.advance(0);
			await flush();
		}
		assert.strictEqual(starts, 2);
	});
	test('a new input invalidates a running request at the same URI and version', async () => {
		const clock = new FakeClock();
		const pending = deferred<RequestResult<string>>();
		const writes: string[] = [];
		const coordinator = new LatestRequestCoordinator<VersionedTarget, string>(
			async target => target.inputKey === 'old' ? pending.promise : { kind: 'success', value: 'fresh' },
			(_target, value) => { writes.push(value); return true; }, () => assert.fail(), clock
		);
		const target = { uri: 'source', version: 1, inputKey: 'old' };
		coordinator.schedule(target, 0, 'open');
		clock.advance(0);
		coordinator.schedule({ ...target, inputKey: 'new' }, 0, 'invalidate');
		clock.advance(0);
		pending.resolve({ kind: 'success', value: 'stale' });
		await flush();
		await flush();
		assert.deepStrictEqual(writes, ['fresh']);
	});

	test('failed checks, publishing exceptions, cancellation and removed results all permit retry', async () => {
		const clock = new FakeClock();
		const failures: string[] = [];
		let starts = 0;
		const coordinator = new LatestRequestCoordinator<VersionedTarget, string>(
			async () => ++starts === 1 ? { kind: 'failure', reason: 'timed out' } : { kind: 'success', value: '' },
			() => {
				if (starts === 2) { throw new Error('application failed'); }
				return true;
			},
			(_target, reason) => failures.push(reason), clock
		);
		const target = { uri: 'a', version: 1, inputKey: 'a' };
		for (let i = 1; i <= 5; i++) {
			coordinator.schedule(target, 0, 'focus');
			clock.advance(0);
			if (i === 3) { coordinator.cancelUri(target.uri); }
			await flush();
			if (i === 4) { coordinator.cancelUri(target.uri); }
		}
		assert.deepStrictEqual(failures, ['timed out', 'application failed']);
		assert.strictEqual(starts, 5);
	});
});
