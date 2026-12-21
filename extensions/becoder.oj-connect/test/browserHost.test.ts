/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { test } from 'node:test';
import { CommandBrowserHost, CommandCodeforcesHost, CommandLuoguHost, CommandNowcoderHost, CommandLanqiaoHost } from '../src/browserHost';
import { openAccount } from '../src/views/loginModel';
import { CodeforcesAdapter } from '../src/adapters/codeforces/adapter';
import { LuoguAdapter } from '../src/adapters/luogu/adapter';
import { NowcoderAdapter } from '../src/adapters/nowcoder/adapter';
import type { ProblemRef } from '../src/domain';

for (const site of ['luogu', 'nowcoder'] as const) {
	const problem: ProblemRef = site === 'luogu' ? { site, nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' } : { site, nativeId: 'problem/18204', url: 'https://ac.nowcoder.com/acm/problem/18204' };
	const document = { ref: problem, title: 'A+B', bodies: [], samples: [], limits: [], interactive: false };
	test(`${site} pending statement cancellation reaches only its native request and rejects late data`, async () => {
		const calls: { command: string; args: unknown[] }[] = [];
		const replies = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()];
		let reads = 0;
		const execute = async (command: string, ...args: unknown[]) => { calls.push({ command, args }); return command.endsWith('.readProblem') ? replies[reads++].promise : undefined; };
		const adapter = site === 'luogu' ? new LuoguAdapter(new CommandLuoguHost(execute)) : new NowcoderAdapter(new CommandNowcoderHost(execute));
		const first = new AbortController(), second = new AbortController();
		const pending = adapter.readProblem(problem, first.signal), other = adapter.readProblem(problem, second.signal);
		const rejected = assert.rejects(pending, /cancelled/);
		first.abort();
		try {
			assert.deepStrictEqual(calls.map(call => call.command), [`_becoder.ojConnect.${site}.readProblem`, `_becoder.ojConnect.${site}.readProblem`, `_becoder.ojConnect.${site}.cancelStatementRead`]);
			assert.match(String(calls[0].args[1]), /^[a-f0-9-]{36}$/i);
			assert.notStrictEqual(calls[0].args[1], calls[1].args[1]);
			assert.deepStrictEqual(calls[2].args, [calls[0].args[1]]);
			await rejected;
			replies[1].resolve(document);
			assert.deepStrictEqual(await other, document);
			second.abort();
			assert.strictEqual(calls.length, 3, 'completed reads remove their abort listener');
		} finally {
			for (const reply of replies) { reply.resolve(document); }
			await Promise.allSettled([rejected, other]);
		}
	});
	test(`${site} already cancelled statement reads never dispatch a command`, async () => {
		let calls = 0;
		const execute = async () => { calls++; return document; };
		const adapter = site === 'luogu' ? new LuoguAdapter(new CommandLuoguHost(execute)) : new NowcoderAdapter(new CommandNowcoderHost(execute));
		const controller = new AbortController(); controller.abort();
		await assert.rejects(adapter.readProblem(problem, controller.signal), error => error === controller.signal.reason);
		assert.strictEqual(calls, 0);
	});
}

test('Lanqiao login cancellation reaches the fixed command and ignores its late response', async () => {
	const controller = new AbortController(), calls: { command: string; args: unknown[] }[] = [];
	const reply = Promise.withResolvers<unknown>();
	const host = new CommandLanqiaoHost(async (command, ...args) => { calls.push({ command, args }); return command.endsWith('.loginSummary') ? reply.promise : undefined; });
	const reading = Reflect.apply(host.loginSummary, host, [controller.signal]);
	const checked = assert.rejects(reading, /cancelled/);
	controller.abort();
	try { assert.deepStrictEqual(calls.map(call => call.command), ['_becoder.ojConnect.lanqiao.loginSummary', '_becoder.ojConnect.lanqiao.cancelLoginSummary']); }
	finally { reply.resolve({ site: 'lanqiao', state: 'signed-in' }); await checked; }
	assert.match(String(calls[0].args[0]), /^[a-f0-9-]{36}$/i);
	assert.deepStrictEqual(calls[1].args, calls[0].args);
	reply.resolve({ site: 'lanqiao', state: 'signed-in' }); await Promise.resolve();
	await assert.rejects(Reflect.apply(host.loginSummary, host, [controller.signal])); assert.strictEqual(calls.length, 2);
});

test('only manual Codeforces checks can return a verification request, never a second summary read', async () => {
	const calls: { command: string; args: unknown[] }[] = [];
	const verification = { site: 'codeforces', state: 'unknown', needsVerification: true };
	let reply: unknown = verification;
	const adapter = new CodeforcesAdapter(new CommandCodeforcesHost(async (command, ...args) => { calls.push({ command, args }); return reply; }));
	const controller = new AbortController();
	const automatic = await adapter.loginSummary(controller.signal);
	assert.strictEqual(automatic.state, 'unknown');
	assert.ok(!Object.hasOwn(automatic, 'needsVerification'));
	assert.deepStrictEqual(calls[0], { command: '_becoder.ojConnect.codeforces.loginSummary', args: [] });
	assert.deepStrictEqual(await adapter.refreshLogin(controller.signal), verification);
	reply = { site: 'codeforces', state: 'signed-in', label: 'User', profileUrl: 'https://codeforces.com/profile/User' };
	assert.deepStrictEqual(await adapter.refreshLogin(controller.signal), reply);
	controller.abort();
	assert.strictEqual(calls.length, 3, 'completed reads are neither cancelled nor retried');
	for (const call of calls.slice(1)) {
		assert.strictEqual(call.command, '_becoder.ojConnect.codeforces.refreshLogin');
		assert.strictEqual(call.args.length, 1);
		assert.match(String(call.args[0]), /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i);
	}
	assert.notStrictEqual(calls[1].args[0], calls[2].args[0]);
	for (const invalid of [{ ...verification, site: 'luogu' }, { ...verification, state: 'signed-in' }, { ...verification, needsVerification: 1 }, { ...verification, label: 'User' }]) {
		reply = invalid;
		await assert.rejects(adapter.refreshLogin(new AbortController().signal), /invalid-host-response/);
	}
});

test('cancelling a manual Codeforces refresh addresses only its own UUID and ignores late verification', async () => {
	const calls: { command: string; args: unknown[] }[] = [];
	const replies = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()];
	const host = new CommandCodeforcesHost(async (command, ...args) => {
		calls.push({ command, args });
		return command.endsWith('.refreshLogin') ? replies[calls.length - 1].promise : undefined;
	});
	const first = new AbortController(), second = new AbortController();
	const rejected = assert.rejects(host.refreshLogin(first.signal), /cancelled/);
	const current = host.refreshLogin(second.signal);
	first.abort();
	await rejected;
	assert.deepStrictEqual(calls[2], { command: '_becoder.ojConnect.codeforces.cancelLoginRefresh', args: calls[0].args });
	assert.notDeepStrictEqual(calls[0].args, calls[1].args);
	replies[0].resolve({ site: 'codeforces', state: 'unknown', needsVerification: true });
	replies[1].resolve({ site: 'codeforces', state: 'signed-out' });
	assert.strictEqual((await current).state, 'signed-out');
	await assert.rejects(host.refreshLogin(first.signal), error => error === first.signal.reason);
	second.abort();
	assert.strictEqual(calls.length, 3);
});

test('account profile survives all three command hosts and opens the personal page', async () => {
	for (const [Host, site, profileUrl] of [[CommandLuoguHost, 'luogu', 'https://www.luogu.com.cn/user/123'], [CommandBrowserHost, 'atcoder', 'https://atcoder.jp/users/user_1'], [CommandNowcoderHost, 'nowcoder', 'https://ac.nowcoder.com/acm/contest/profile/123']] as const) {
		const events: string[] = [];
		const host = new Host(async () => ({ site, state: 'signed-in', label: 'User', profileUrl }));
		const summary = await host.loginSummary();
		assert.strictEqual(summary.profileUrl, profileUrl);
		await openAccount(summary, async command => { events.push(command); }, async () => undefined, async url => { events.push(url); });
		assert.deepStrictEqual(events, [profileUrl]);
	}
});

test('malformed bridge responses are rejected before becoming page or receipt', async () => {
	const host = new CommandBrowserHost(async () => ({ handle: 'x', url: 'https://evil.test/' }));
	await assert.rejects(host.openTask('https://atcoder.jp/contests/abc086/tasks/abc086_a', 'file:///test.cpp'), /response/);
	const malformed = new CommandBrowserHost(async () => ({ languages: [{ id: 'bad', label: 5 }], hasDraft: false }));
	await assert.rejects(malformed.inspectTask({ handle: 'x', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' }), /response/);
});

test('new host workflow validates record receipts and rejects mismatched returned records', async () => {
	const problem = { site: 'atcoder' as const, nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' };
	const record = { problem, id: '11', url: 'https://atcoder.jp/contests/abc086/submissions/11' };
	const host = new CommandBrowserHost(async command => command.endsWith('sendAndConfirm') ? { kind: 'record', record } : { ref: { ...record, id: '12', url: 'https://atcoder.jp/contests/abc086/submissions/12' }, phase: 'finished', rawStatus: 'AC', sourceVerification: 'not-checked' });
	const result = await host.sendAndConfirm({ handle: 'page', url: problem.url }, { source: 'int main(){}', fileName: 'a.cpp', languageId: '6017', replaceDraft: false });
	assert.strictEqual(result.kind, 'record');
	await assert.rejects(host.readRecord(record), /record/);
});

test('Luogu transport rejects an invalid prepared lease before any source can be sent', async () => {
	const host = new CommandLuoguHost(async () => ({ handle: 'page', languages: [{ id: '27:o2', label: 'C++20', family: 'python' }], hasDraft: false }));
	await assert.rejects(host.prepare({ site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, 'file:///P1001.cpp'), /response/);
});
