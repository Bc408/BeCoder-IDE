/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { test } from 'node:test';
import { resolveProblem } from '../src/problemResolver';
import { defaultDirectories, readDirectories } from '../src/settings';
import { atCoderProblem } from '../src/adapters/atcoder/task';
import { luoguProblem } from '../src/adapters/luogu/task';
import { nowcoderProblem } from '../src/adapters/nowcoder/task';
import { codeforcesProblem } from '../src/adapters/codeforces/task';

const adapters = [{ site: 'luogu' as const, resolve: luoguProblem }, { site: 'atcoder' as const, resolve: atCoderProblem }];

test('the owning workspace site takes precedence over a contest name matching another site directory', () => {
	const directories = readDirectories({ codeforces: 'abc386' });
	assert.deepStrictEqual(resolveProblem('C:/workspace/atcoder/abc386/abc386_a.cpp', directories, adapters, 'C:/workspace'), {
		kind: 'problem', problem: { site: 'atcoder', nativeId: 'abc386/abc386_a', url: 'https://atcoder.jp/contests/abc386/tasks/abc386_a' }
	});
});

test('workspace ownership disambiguates shared Codeforces and Nowcoder numeric filenames', () => {
	const directories = readDirectories({ nowcoder: 'cf1060_d2' });
	const contestAdapters = [{ site: 'nowcoder' as const, resolve: nowcoderProblem }, { site: 'codeforces' as const, resolve: codeforcesProblem }];
	assert.deepStrictEqual(resolveProblem('C:/workspace/codeforces/cf1060_d2/2153_a.cpp', directories, contestAdapters, 'C:/workspace'), {
		kind: 'problem', problem: { site: 'codeforces', nativeId: '2153/A', url: 'https://codeforces.com/contest/2153/problem/A' }
	});
	assert.deepStrictEqual(resolveProblem('C:/workspace/nowcoder/codeforces/2153_a.cpp', defaultDirectories, contestAdapters, 'C:/workspace'), {
		kind: 'problem', problem: { site: 'nowcoder', nativeId: 'contest/2153/A', url: 'https://ac.nowcoder.com/acm/contest/2153/A' }
	});
});

test('reopening a site or contest folder refuses conflicting site names instead of guessing from shared numeric filenames', () => {
	const directories = readDirectories({ nowcoder: 'cf1060_d2' });
	const contestAdapters = [{ site: 'nowcoder' as const, resolve: nowcoderProblem }, { site: 'codeforces' as const, resolve: codeforcesProblem }];
	for (const workspaceRoot of [undefined, 'C:/workspace/codeforces', 'C:/workspace/codeforces/cf1060_d2']) {
		assert.deepStrictEqual(resolveProblem('C:/workspace/codeforces/cf1060_d2/2153_a.cpp', directories, contestAdapters, workspaceRoot), { kind: 'inputRequired' });
	}
});

test('a site-like workspace name and its conflicting child do not manufacture a source association', () => {
	assert.deepStrictEqual(resolveProblem('C:/workspace/luogu/atcoder/abc386_a.cpp', defaultDirectories, adapters, 'C:/workspace/luogu'), { kind: 'inputRequired' });
	assert.deepStrictEqual(resolveProblem('C:/workspace/atcoder/luogu/p1001.cpp', defaultDirectories, adapters, 'C:/workspace/atcoder'), { kind: 'inputRequired' });
});

test('workspace ownership retains unsupported site and manual input boundaries', () => {
	assert.deepStrictEqual(resolveProblem('C:/workspace/nowcoder/atcoder/abc386_a.cpp', defaultDirectories, adapters, 'C:/workspace'), { kind: 'unsupported', site: 'nowcoder' });
	assert.deepStrictEqual(resolveProblem('C:/workspace/luogu/atcoder/abc386_a.cpp', defaultDirectories, adapters, 'C:/workspace'), { kind: 'inputRequired', site: 'luogu' });
});

test('workspace roots opened within an OJ or contest retain existing source lookup', () => {
	for (const workspaceRoot of ['C:/workspace/atcoder', 'C:/workspace/atcoder/abc386', 'C:/another-root']) {
		assert.deepStrictEqual(resolveProblem('C:/workspace/atcoder/abc386/abc386_a.cpp', defaultDirectories, adapters, workspaceRoot), {
			kind: 'problem', problem: { site: 'atcoder', nativeId: 'abc386/abc386_a', url: 'https://atcoder.jp/contests/abc386/tasks/abc386_a' }
		});
	}
});

test('a contest directory retains its site and lowercase filename identity', () => {
	const contestAdapters = [...adapters, { site: 'nowcoder' as const, resolve: nowcoderProblem }];
	assert.deepStrictEqual(resolveProblem('C:/cpp/nowcoder/训练赛_5657/5657_a.cpp', defaultDirectories, contestAdapters), { kind: 'problem', problem: { site: 'nowcoder', nativeId: 'contest/5657/A', url: 'https://ac.nowcoder.com/acm/contest/5657/A' } });
	assert.deepStrictEqual(resolveProblem('C:/cpp/luogu/训练赛_123/at_abc086_a.cpp', defaultDirectories, contestAdapters), { kind: 'problem', problem: { site: 'luogu', nativeId: 'AT_abc086_a', url: 'https://www.luogu.com.cn/problem/AT_abc086_a' } });
	assert.deepStrictEqual(resolveProblem('C:/cpp/nowcoder/训练赛_5657/solution.cpp', defaultDirectories, contestAdapters), { kind: 'inputRequired', site: 'nowcoder' });
});

test('shared resolver respects site folders and asks on ambiguous imported aliases', () => {
	assert.deepStrictEqual(resolveProblem('C:/cpp/luogu/P1001.cpp', defaultDirectories, adapters), { kind: 'problem', problem: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' } });
	const collected = resolveProblem('C:/cpp/luogu/AT_abc086_a.cpp', defaultDirectories, adapters);
	assert.strictEqual(collected.kind === 'problem' && collected.problem.site, 'luogu');
	const native = resolveProblem('C:/cpp/atcoder/abc-86_a.cpp', defaultDirectories, adapters);
	assert.strictEqual(native.kind === 'problem' && native.problem.nativeId, 'abc086/abc086_a');
	assert.deepStrictEqual(resolveProblem('C:/cpp/AT_abc086_a.cpp', defaultDirectories, adapters), { kind: 'inputRequired' });
	assert.deepStrictEqual(resolveProblem('C:/cpp/nowcoder/abc086_a.cpp', defaultDirectories, adapters), { kind: 'unsupported', site: 'nowcoder' });
	assert.deepStrictEqual(resolveProblem('C:/cpp/atcoder/solution.cpp', defaultDirectories, adapters), { kind: 'inputRequired', site: 'atcoder' });
	assert.strictEqual(resolveProblem('C:/cpp/练习/P1001.cpp', readDirectories({ luogu: '练习' }), adapters).kind, 'problem');
});

test('explicit contest identifiers remain reversible without a binding database', () => {
	assert.strictEqual(luoguProblem('P1001@123.cpp')?.nativeId, 'P1001@123');
	assert.strictEqual(atCoderProblem('tenka1-2019-beginner@tenka1_2019_a.cpp')?.nativeId, 'tenka1-2019-beginner/tenka1_2019_a');
});

test('directory and simple filenames resolve AtCoder without stored bindings', () => {
	for (const name of ['abc086_a.cpp', 'abc-86_a.cpp', 'AT_abc086_a.cpp']) {
		assert.deepStrictEqual(resolveProblem('C:/c++/atcoder/' + name, defaultDirectories, adapters), { kind: 'problem', problem: { site: 'atcoder', nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' } });
	}
	assert.deepStrictEqual(resolveProblem('C:/c++/abc086_a.cpp', defaultDirectories, adapters), { kind: 'problem', problem: { site: 'atcoder', nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' } });
});
test('another site directory wins over a filename that resembles AtCoder', () => {
	assert.deepStrictEqual(resolveProblem('C:/c++/luogu/abc086_a.cpp', defaultDirectories, adapters), { kind: 'inputRequired', site: 'luogu' });
	assert.deepStrictEqual(resolveProblem('C:/c++/atcoder/solution.cpp', defaultDirectories, adapters), { kind: 'inputRequired', site: 'atcoder' });
});
test('configured directory is used by the same resolver', () => {
	const directories = readDirectories({ atcoder: '竞赛题' });
	assert.deepStrictEqual(resolveProblem('C:/c++/竞赛题/abc086_a.cpp', directories, adapters), { kind: 'problem', problem: { site: 'atcoder', nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' } });
});

test('AtCoder manual input accepts task identifiers and explicit contest/task pairs', () => {
	assert.deepStrictEqual(atCoderProblem('abc086_a'), { site: 'atcoder', nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' });
	assert.deepStrictEqual(atCoderProblem('tenka1-2019-beginner/tenka1_2019_a'), { site: 'atcoder', nativeId: 'tenka1-2019-beginner/tenka1_2019_a', url: 'https://atcoder.jp/contests/tenka1-2019-beginner/tasks/tenka1_2019_a' });
	assert.strictEqual(atCoderProblem('abc086/a/extra'), undefined);
	assert.strictEqual(atCoderProblem('abc086_a.txt'), undefined);
	assert.strictEqual(atCoderProblem('tenka1_2019_a'), undefined, 'nonstandard tasks require an explicit contest');
});
