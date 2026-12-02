/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { test } from 'node:test';
import { CommandBrowserHost, CommandLuoguHost, CommandNowcoderHost, CommandLanqiaoHost } from '../src/browserHost';
import { openAccount } from '../src/views/loginModel';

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
