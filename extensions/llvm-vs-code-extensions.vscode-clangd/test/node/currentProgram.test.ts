/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CurrentProgram, retireProgram } from '../../src/currentProgram';

function barrier() {
	let resolve!: () => void;
	const promise = new Promise<void>(done => resolve = done);
	return { promise, resolve };
}
test('latest selection retires old process before starting and never replays superseded programs', async () => {
	const starting = barrier(), release = barrier();
	const events: string[] = [];
	const service = new CurrentProgram<string, { stop(): Promise<void> }>(async (key, signal) => {
		events.push(`start:${key}`);
		if (events.length === 1) { starting.resolve(); await release.promise; assert.ok(signal.aborted); }
		return { stop: async () => { events.push(`stop:${key}`); } };
	});
	service.select('A'); await starting.promise;
	service.select('B'); service.select('C'); release.resolve();
	await service.ready();
	assert.deepStrictEqual(events, ['start:A', 'stop:A', 'start:C']);
	assert.strictEqual(service.current?.key, 'C');
	service.select('A'); await service.ready();
	assert.deepStrictEqual(events.slice(-2), ['stop:C', 'start:A']);
	await service.dispose();
	assert.strictEqual(events.at(-1), 'stop:A');
});
test('a failed stop blocks replacement', async () => {
	const service = new CurrentProgram<string, { stop(): Promise<void> }>(async () => ({ stop: async () => { throw new Error('still running'); } }));
	service.select('A'); await service.ready(); service.select('B');
	await assert.rejects(service.ready(), /still running/);
	assert.strictEqual(service.current, undefined);
});
test('a failed start can be retried after configuration is corrected', async () => {
	let attempts = 0;
	const service = new CurrentProgram<string, { stop(): Promise<void> }>(async () => {
		if (++attempts === 1) { throw new Error('invalid config'); }
		return { stop: async () => {} };
	});
	service.select('A'); await assert.rejects(service.ready(), /invalid config/);
	service.select('B'); await service.ready();
	assert.strictEqual(service.current?.key, 'B');
	await service.dispose();
});
test('disposal waits for an unfinished start to retire', async () => {
	const started = barrier(), release = barrier(); let stopped = false;
	const service = new CurrentProgram<string, { stop(): Promise<void> }>(async (_key, signal) => {
		started.resolve(); await release.promise; assert.ok(signal.aborted);
		return { stop: async () => { stopped = true; } };
	});
	service.select('A'); await started.promise;
	const disposing = service.dispose(); release.resolve(); await disposing;
	assert.ok(stopped); assert.strictEqual(service.current, undefined);
});

test('deactivation and subscription cleanup share one pending shutdown', async () => {
	const closed = barrier(), events: string[] = [];
	const output = { dispose: () => events.push('disposed') };
	const service = new CurrentProgram<string, { stop(): Promise<void> }>(async () => ({
		stop: () => retireProgram(async () => {}, async () => {
			await closed.promise; events.push('last stderr');
		}, async () => { events.push('cleanup'); }, error => { throw error; })
	}), output);
	service.select('A'); await service.ready();
	const pending = service.dispose();
	assert.strictEqual(service.dispose(), pending);
	service.select('B');
	assert.deepStrictEqual(events, []);
	closed.resolve(); await pending; await service.dispose();
	assert.deepStrictEqual(events, ['last stderr', 'cleanup', 'disposed']);
	assert.strictEqual(service.current, undefined);
});

test('shutdown releases the output once and keeps a retirement failure observable', async () => {
	let releases = 0;
	const failure = new Error('unconfirmed exit');
	const service = new CurrentProgram<string, { stop(): Promise<void> }>(async () => ({
		stop: async () => { throw failure; }
	}), { dispose: () => { releases++; } });
	service.select('A'); await service.ready();
	await assert.rejects(service.dispose(), error => error === failure);
	await assert.rejects(service.dispose(), error => error === failure);
	assert.strictEqual(releases, 1);
});

test('the same selection can retry a failed start without a different document', async () => {
	let attempts = 0;
	const service = new CurrentProgram<string, { stop(): Promise<void> }>(async () => {
		if (++attempts === 1) { throw new Error('temporary start failure'); }
		return { stop: async () => {} };
	});
	service.select('A'); await assert.rejects(service.ready(), /temporary/);
	service.select('A'); await service.ready();
	assert.strictEqual(service.current?.key, 'A');
	await service.dispose();
});

test('a selection in the retirement microtask gap is not lost', async () => {
	const events: string[] = [];
	const service = new CurrentProgram<string, { stop(): Promise<void> }>(async key => {
		events.push(`start:${key}`);
		return { stop: async () => { events.push(`stop:${key}`); } };
	});
	service.select('A'); await Promise.resolve();
	service.select('B'); await service.ready();
	assert.strictEqual(service.current?.key, 'B');
	assert.deepStrictEqual(events, ['start:A', 'stop:A', 'start:B']);
	await service.dispose();
});

// The real context uses this same retirement boundary for shutdown and failed initialization.
test('protocol stop errors do not block a confirmed process retirement and replacement', async () => {
	const events: unknown[] = [];
	const service = new CurrentProgram<string, { stop(): Promise<void> }>(async key => ({ stop: () => retireProgram(
		async () => { throw new Error('shutdown timeout'); }, async () => { events.push('closed:' + key); },
		async closed => { events.push('cleanup:' + closed); }, error => events.push(String(error))) }));
	service.select('A'); await service.ready(); service.select('B'); await service.ready();
	assert.strictEqual(service.current?.key, 'B');
	assert.deepStrictEqual(events, ['Error: shutdown timeout', 'closed:A', 'cleanup:true']);
	await service.dispose();
});
test('failed initialization retains its cause and unconfirmed process retirement still blocks', async () => {
	const failure = new Error('initialization failed');
	let cleaned = false;
	await assert.rejects(async () => {
		try { throw failure; } catch (error) {
			await retireProgram(async () => { throw new Error('StartFailed'); }, async () => {}, async closed => { cleaned = closed; }, () => {});
			throw error;
		}
	}, error => error === failure);
	assert.ok(cleaned);
	await assert.rejects(retireProgram(async () => {}, async () => { throw new Error('process still live'); }, async closed => { assert.strictEqual(closed, false); }, () => {}), /still live/);
});

test('only starts latest after confirmed retirement', async () => {
	const retiring = barrier(), closed = barrier();
	const starts: string[] = [];
	let alive = 0, maxAlive = 0;
	const service = new CurrentProgram<string, { stop(): Promise<void> }>(async key => {
		starts.push(key);
		maxAlive = Math.max(maxAlive, ++alive);
		return { stop: async () => {
			if (key === 'A') { retiring.resolve(); await closed.promise; }
			alive--;
		} };
	});
	service.select('A'); await service.ready();
	service.select('B'); await retiring.promise;
	service.select('C');
	assert.deepStrictEqual(starts, ['A']);
	assert.strictEqual(service.current, undefined);
	closed.resolve(); await service.ready();
	assert.deepStrictEqual(starts, ['A', 'C']);
	assert.strictEqual(maxAlive, 1);
	await service.dispose();
	assert.strictEqual(alive, 0);
});

test('a failed retirement blocks later selections too', async () => {
	const starts: string[] = [];
	const service = new CurrentProgram<string, { stop(): Promise<void> }>(async key => {
		starts.push(key);
		return { stop: async () => { throw new Error('unconfirmed exit'); } };
	});
	service.select('A'); await service.ready();
	service.select('B'); await assert.rejects(service.ready(), /unconfirmed exit/);
	service.select('C'); await assert.rejects(service.ready(), /unconfirmed exit/);
	assert.deepStrictEqual(starts, ['A']);
});
