/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import * as net from 'net';
import { once } from 'events';
import { test, type TestContext } from 'node:test';
import { createRunnerInputSession, type RunnerInputCallbacks, type RunnerInputFailure } from '../src/runnerInputControl';

async function fixture(t: TestContext, callbacks: Partial<RunnerInputCallbacks> = {}, arm = true) {
	const failures: RunnerInputFailure[] = [];
	const session = await createRunnerInputSession('helper with spaces.exe', { executable: 'program.exe', inputPath: 'input.snapshot' }, { canResume: () => true, onFailure: failure => failures.push(failure), ...callbacks });
	t.after(() => session.dispose().catch((): void => undefined));
	if (arm) { session.armStartupTimeout(); }
	const socket = net.createConnection(session.launch.args[2]);
	const permissions: Buffer[] = [];
	socket.on('error', () => undefined);
	socket.on('data', bytes => permissions.push(Buffer.from(bytes)));
	t.after(() => socket.destroy());
	await once(socket, 'connect');
	return { session, socket, failures, permission: () => Buffer.concat(permissions).toString() };
}
async function started(socket: net.Socket) {
	const permission = once(socket, 'data');
	socket.write('{"type":"started","pid":42}\n');
	assert.strictEqual(String((await permission)[0]), 'G');
}

test('a listen failure is reported before the unreturned session is released', async t => {
	const failures: RunnerInputFailure[] = [];
	t.mock.method(net.Server.prototype, 'listen', function (this: net.Server) {
		process.nextTick(() => this.emit('error', new Error('listen unavailable')));
		return this;
	});
	await assert.rejects(createRunnerInputSession('helper.exe', { executable: 'program.exe' }, {
		canResume: () => true,
		onFailure: failure => { failures.push(failure); }
	}), /listen unavailable/);
	assert.strictEqual(failures.length, 1);
	assert.strictEqual(failures[0].kind, 'listen');
});

test('failure during factory cleanup preserves the original listen diagnosis', async t => {
	t.mock.method(net.Server.prototype, 'listen', function (this: net.Server) {
		process.nextTick(() => this.emit('error', new Error('listen unavailable')));
		return this;
	});
	t.mock.method(net.Server.prototype, 'close', function (this: net.Server, callback?: (error?: Error) => void) {
		process.nextTick(() => callback?.(new Error('cleanup unavailable')));
		return this;
	});
	await assert.rejects(createRunnerInputSession('helper.exe', { executable: 'program.exe' }, {
		canResume: () => true, onFailure: () => { }
	}), error => error instanceof Error && /listen unavailable/.test(error.message) && /cleanup unavailable/.test(error.message));
});

test('acknowledges fragmented readiness before reporting the program result', async t => {
	const events: string[] = [];
	const { session, socket, failures } = await fixture(t, {
		beforeResume: pid => { events.push(`ready:${pid}`); }, onResumeRequested: () => { events.push('permission'); }, onProgramExit: result => { events.push(`exit:${result.exitCode}`); }
	});
	const permission = once(socket, 'data');
	socket.write('{"type":"star'); socket.write('ted","pid":42}\n');
	assert.strictEqual(String((await permission)[0]), 'G');
	socket.end('{"type":"exit","code":125,"runMs":12.5}\n');
	assert.deepStrictEqual(await session.result(), { program: { exitCode: 125, runMs: 12.5 }, failure: undefined, stopped: false });
	assert.deepStrictEqual(events, ['ready:42', 'permission', 'exit:125']); assert.deepStrictEqual(failures, []);
});
test('the control limit applies to each line rather than a combined network chunk', async t => {
	const { session, socket, failures } = await fixture(t);
	const padding = 'x'.repeat(2400);
	socket.end(JSON.stringify({ type: 'started', pid: 42, padding }) + '\n' + JSON.stringify({ type: 'exit', code: 0, padding }) + '\n');
	assert.deepStrictEqual((await session.result()).program, { exitCode: 0 }); assert.deepStrictEqual(failures, []);
});
for (const [name, data] of [
	['null', 'null\n'], ['array', '[]\n'], ['bad JSON', '{broken}\n'], ['unsafe pid', '{"type":"started","pid":9007199254740992}\n'],
	['zero pid', '{"type":"started","pid":0}\n'], ['fractional pid', '{"type":"started","pid":1.5}\n'], ['early exit', '{"type":"exit","code":0}\n'],
	['unknown type', '{"type":"resumed"}\n'], ['empty stage', '{"type":"error","stage":" ","code":2}\n'],
	['negative helper code', '{"type":"error","stage":"create","code":-1}\n'], ['overflow helper code', '{"type":"error","stage":"create","code":4294967296}\n'],
	['long complete line', JSON.stringify({ type: 'started', pid: 42, padding: 'x'.repeat(4096) }) + '\n'], ['long unfinished line', 'x'.repeat(4097)],
	['unfinished message', '{"type":"started","pid":42}'],
] as const) {
	test(`rejects ${name} before requesting resume`, async t => {
		const { session, socket, failures, permission } = await fixture(t);
		socket.end(data);
		const outcome = await session.result();
		assert.strictEqual(outcome.program, undefined); assert.strictEqual(outcome.failure?.kind, 'protocol');
		assert.strictEqual(failures.length, 1); assert.strictEqual(permission(), '');
	});
}
for (const message of [{ type: 'started', pid: 43 }, { type: 'exit', code: -1 }, { type: 'exit', code: 4294967296 }, { type: 'exit', code: 0, runMs: null }, { type: 'exit', code: 0, runMs: '12' }, { type: 'exit', code: 0, runMs: -1 }]) {
	test(`rejects invalid post-readiness message ${JSON.stringify(message)}`, async t => {
		const { session, socket } = await fixture(t); await started(socket);
		socket.end(JSON.stringify(message) + '\n'); assert.strictEqual((await session.result()).failure?.kind, 'protocol');
	});
}
test('accepts uint32 program exits and legacy missing runMs without inventing duration', async t => {
	const { session, socket } = await fixture(t); await started(socket);
	socket.end('{"type":"exit","code":4294967295,"extra":true}\n');
	assert.deepStrictEqual((await session.result()).program, { exitCode: 4294967295 });
});
test('helper failures preserve stage and code', async t => {
	const { session, socket, failures } = await fixture(t); socket.end('{"type":"error","stage":"resume","code":5}\n');
	const outcome = await session.result(); assert.strictEqual(outcome.failure?.kind, 'helper');
	assert.strictEqual(outcome.failure?.stage, 'resume'); assert.strictEqual(outcome.failure?.code, 5); assert.strictEqual(failures.length, 1);
});
for (const reason of ['stop', 'cancel', 'throw', 'async'] as const) {
	test(`readiness preparation ${reason} never sends G`, async t => {
		let permitted = true, resumes = 0;
		const f = await fixture(t, { canResume: () => permitted, beforeResume: (): void | Promise<never> => {
			if (reason === 'stop') { f.session.stop(); } if (reason === 'cancel') { permitted = false; }
			if (reason === 'throw') { throw new Error('preparation failed'); }
			if (reason === 'async') { return Promise.reject(new Error('async callback is forbidden')); }
		}, onResumeRequested: () => { resumes++; } });
		f.socket.write('{"type":"started","pid":42}\n');
		const outcome = await f.session.result(); await new Promise<void>(resolve => setImmediate(resolve));
		assert.strictEqual(f.permission(), ''); assert.strictEqual(resumes, 0); assert.strictEqual(outcome.program, undefined);
		assert.strictEqual(outcome.stopped, reason === 'stop' || reason === 'cancel');
		assert.strictEqual(outcome.failure?.kind, reason === 'throw' || reason === 'async' ? 'callback' : undefined);
	});
}
test('stop before readiness suppresses preparation and permission', async t => {
	let callbacks = 0;
	const f = await fixture(t, { beforeResume: () => { callbacks++; } }); f.session.stop();
	f.socket.end('{"type":"started","pid":42}\n');
	assert.strictEqual((await f.session.result()).stopped, true);
	await once(f.socket, 'close'); assert.strictEqual(callbacks, 0); assert.strictEqual(f.permission(), '');
});
test('denied resume closes the helper channel before the caller reads its result', async t => {
	const f = await fixture(t, { canResume: () => false });
	let timer: NodeJS.Timeout | undefined;
	const closed = new Promise<boolean>(resolve => {
		f.socket.once('close', () => { clearTimeout(timer); resolve(true); });
		timer = setTimeout(() => resolve(false), 500);
	});
	f.socket.write('{"type":"started","pid":42}\n');
	assert.strictEqual(await closed, true, 'the helper must receive EOF without a prior result() call');
	assert.strictEqual(f.permission(), '');
	assert.deepStrictEqual(await f.session.result(), { program: undefined, failure: undefined, stopped: true });
});
test('readiness before startup is armed cannot request resume', async t => {
	let callbacks = 0;
	const f = await fixture(t, { beforeResume: () => { callbacks++; } }, false);
	f.socket.write('{"type":"started","pid":42}\n');
	assert.strictEqual((await f.session.result()).failure?.kind, 'protocol');
	assert.strictEqual(callbacks, 0);
	assert.strictEqual(f.permission(), '');
});
test('stop after resume still collects a late legal exit', async t => {
	const { session, socket } = await fixture(t);
	await started(socket);
	session.stop();
	const closed = once(socket, 'close');
	socket.end('{"type":"exit","code":125,"runMs":42}\n');
	await closed;
	assert.deepStrictEqual(await session.result(), { program: { exitCode: 125, runMs: 42 }, failure: undefined, stopped: true });
});
test('backpressure does not turn a written resume request into failure', async t => {
	const original = net.Socket.prototype.write;
	t.mock.method(net.Socket.prototype, 'write', function (this: net.Socket, ...args: any[]) {
		const value = original.apply(this, args as Parameters<typeof original>); return args[0] === 'G' ? false : value;
	});
	const { session, socket } = await fixture(t); await started(socket); socket.end('{"type":"exit","code":0,"runMs":0}\n');
	assert.strictEqual((await session.result()).failure, undefined);
});
test('accepted exit is synchronous and survives a subsequent duplicate', async t => {
	let notified: unknown;
	const { session, socket, failures } = await fixture(t, { onProgramExit: result => { notified = result; } }); await started(socket);
	socket.end('{"type":"exit","code":7,"runMs":12.5}\n{"type":"exit","code":0}\n');
	const outcome = await session.result(); assert.deepStrictEqual(notified, { exitCode: 7, runMs: 12.5 });
	assert.deepStrictEqual(outcome.program, { exitCode: 7, runMs: 12.5 }); assert.strictEqual(outcome.failure?.kind, 'protocol'); assert.strictEqual(failures.length, 1);
});
test('failure callback exceptions cannot escape or replace the first failure', async t => {
	let count = 0;
	const { session, socket } = await fixture(t, { onFailure: () => { count++; throw new Error('observer failed'); } });
	socket.end('{"type":"error","stage":"create","code":2}\n');
	assert.strictEqual((await session.result()).failure?.kind, 'helper'); assert.strictEqual(count, 1);
	session.fail(new Error('later failure')); assert.strictEqual((await session.result()).failure?.kind, 'helper');
});
test('unexpected close cannot become a program result', async t => {
	const { session, socket } = await fixture(t); socket.end(); assert.strictEqual((await session.result()).failure?.kind, 'connection');
});
test('second connection cannot replace the first channel', async t => {
	const { session, socket } = await fixture(t); const second = net.createConnection(session.launch.args[2]);
	second.on('error', () => undefined); t.after(() => second.destroy()); await once(second, 'connect'); await once(second, 'close');
	await started(socket); socket.end('{"type":"exit","code":0}\n'); assert.strictEqual((await session.result()).failure, undefined);
});
test('startup deadline is armed once and remains an infrastructure failure', async t => {
	const { session, failures } = await fixture(t, {}, false); t.mock.timers.enable({ apis: ['setTimeout'] });
	session.armStartupTimeout(); t.mock.timers.tick(14999); session.armStartupTimeout(); t.mock.timers.tick(1);
	assert.strictEqual(failures.length, 1); assert.strictEqual((await session.result()).failure?.kind, 'startup-timeout'); assert.strictEqual((await session.result()).stopped, false);
});
test('result drain is bounded and shared between readers', async t => {
	const { session, socket } = await fixture(t); await started(socket);
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const first = session.result(); assert.strictEqual(session.result(), first); t.mock.timers.tick(1000);
	assert.strictEqual((await first).failure?.kind, 'drain');
});
test('dispose is shared and suppresses late business callbacks', async t => {
	let callbacks = 0;
	const { session, socket } = await fixture(t, { beforeResume: () => { callbacks++; }, onProgramExit: () => { callbacks++; }, onFailure: () => { callbacks++; } });
	const first = session.dispose(); assert.strictEqual(session.dispose(), first); await first;
	socket.write('{"type":"started","pid":42}\n'); session.fail(new Error('late failure')); await new Promise<void>(resolve => setImmediate(resolve)); assert.strictEqual(callbacks, 0);
});
test('dispose rejection is cached after releasing the real server', async t => {
	const { session } = await fixture(t); const original = net.Server.prototype.close;
	t.mock.method(net.Server.prototype, 'close', function (this: net.Server, callback?: (error?: Error) => void) {
		return original.call(this, () => callback?.(new Error('close failed')));
	});
	const first = session.dispose(); assert.strictEqual(session.dispose(), first); await assert.rejects(first, /close failed/); t.mock.restoreAll();
});
