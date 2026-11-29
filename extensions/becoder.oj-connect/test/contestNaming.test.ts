/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { test } from 'node:test';
import type { ProblemRef } from '../src/domain';
import { contestDirectoryName, contestIdentity } from '../src/contestNaming';

function problem(site: ProblemRef['site'], id: string): ProblemRef {
	return site === 'codeforces' ? { site, nativeId: id + '/A1', url: 'https://codeforces.com/contest/' + id + '/problem/A1' }
		: site === 'atcoder' ? { site, nativeId: id + '/task_a', url: 'https://atcoder.jp/contests/' + id + '/tasks/task_a' }
			: site === 'luogu' ? { site, nativeId: 'P1001@' + id, url: 'https://www.luogu.com.cn/problem/P1001?contestId=' + id }
				: { site, nativeId: 'contest/' + id + '/A1', url: 'https://ac.nowcoder.com/acm/contest/' + id + '/A1' };
}

test('contest identity requires matching official contest context and never title-derived membership', () => {
	for (const [site, id] of [['codeforces', '2153'], ['atcoder', 'abc386'], ['luogu', '123'], ['nowcoder', '144885']] as const) {
		assert.strictEqual(contestIdentity(problem(site, id)), site + ':' + id);
	}
	for (const ref of [
		{ site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' },
		{ site: 'nowcoder', nativeId: 'problem/1001', url: 'https://ac.nowcoder.com/acm/problem/1001' },
		{ site: 'lanqiao', nativeId: '1001', url: 'https://www.lanqiao.cn/problems/1001/learning/' },
		{ ...problem('luogu', '123'), url: 'https://www.luogu.com.cn/problem/P1001?contestId=124' },
		problem('atcoder', '../escape'), problem('nowcoder', '0'), problem('codeforces', '1\\escape')
	] as ProblemRef[]) {
		assert.strictEqual(contestIdentity(ref), undefined);
		assert.strictEqual(contestDirectoryName(ref, 'Codeforces Round 1060 (Div. 2)'), undefined);
	}
	assert.strictEqual(contestIdentity({ ...problem('codeforces', '2153'), url: 'https://codeforces.com/problemset/problem/2153/A1' }), 'codeforces:2153');
});

test('confirmed Codeforces series shorten only their structural round and division fields', () => {
	for (const [title, expected] of [
		['Codeforces Round 1060 (Div. 2)', 'cf1060_d2'],
		['Codeforces Round #1060 (Div. 1 + Div. 2)', 'cf1060_d12'],
		['Codeforces Round 1060 (Div. 2 + Div. 1)', 'cf1060_d12'],
		['Educational Codeforces Round 186 (Rated for Div. 2)', 'cfedu186_d2'],
		['Codeforces Global Round 30', 'cfglobal30'],
		['Unknown Cup 1060 Div. 2', 'cf_2153'],
		['Codeforces Round 1060 (Div. 2 + Div. 3)', 'cf_2153'],
		['Codeforces Round 1060 (Div. 2) theme 999', 'cf_2153'],
		['', 'cf_2153']
	]) { assert.strictEqual(contestDirectoryName(problem('codeforces', '2153'), title), expected, title); }
});

test('AtCoder keeps its official lower-case slug and Luogu LGR requires its division', () => {
	for (const id of ['abc386', 'arc234', 'agc079', 'ahc075', 'ABC001', 'practice2', 'APG4b']) {
		assert.strictEqual(contestDirectoryName(problem('atcoder', id), 'ABC 999'), id.toLowerCase());
	}
	assert.strictEqual(contestDirectoryName(problem('luogu', '123'), '[LGR-310-Div.2] 洛谷入门赛'), 'lgr310_d2');
	assert.strictEqual(contestDirectoryName(problem('luogu', '364653'), '【LGR-311-Div.2】洛谷 10 月月赛 IV &「LDOI」Round #2'), 'lgr311_d2');
	assert.strictEqual(contestDirectoryName(problem('luogu', '364653'), '〖LGR-311-Div.2〗洛谷 10 月月赛'), 'lgr311_d2');
	assert.strictEqual(contestDirectoryName(problem('luogu', '123'), 'LGR 310 (Div. 2)'), 'lgr310_d2');
	assert.strictEqual(contestDirectoryName(problem('luogu', '123'), 'LGR 310'), 'lgr 310_123');
});

test('Chinese names remove only complete valid calendar dates and complete date ranges', () => {
	for (const [title, expected] of [
		['2026年11月28日河北科技师范学院ACM集训', '河北科技师范学院acm集训_144885'],
		['2026-11-28 - 2026-11-30 河北科技师范学院ACM集训', '河北科技师范学院acm集训_144885'],
		['2026年11月28日至2026年11月30日_训练', '训练_144885'],
		['2026/11/28 训练', '训练_144885'],
		['20261128 训练', '训练_144885'],
		['2026年度校赛', '2026年度校赛_144885'],
		['2026年第二届2027学校100分训练', '2026年第二届2027学校100分训练_144885'],
		['2026年2月29日训练', '2026年2月29日训练_144885'],
		['2024年2月29日训练', '训练_144885'],
		['2026-13-01训练', '2026-13-01训练_144885'],
		['学校120261128训练', '学校120261128训练_144885'],
		['', '144885'], ['2026年11月28日', '144885']
	]) { assert.strictEqual(contestDirectoryName(problem('nowcoder', '144885'), title), expected, title); }
});

test('names normalize Unicode, replace unsafe characters and retain the entire ID after truncation', () => {
	assert.strictEqual(contestDirectoryName(problem('nowcoder', '123'), 'E\u0301COLE: A/B\\C<>?*|" . '), 'École_ a_b_c_123');
	const long = contestDirectoryName(problem('nowcoder', '144885'), '学校'.repeat(300))!;
	assert.ok(long.length <= 255); assert.ok(long.endsWith('_144885')); assert.ok(!/[. ]$/.test(long));
	assert.throws(() => contestDirectoryName(problem('atcoder', 'CON')), /directory/i);
	assert.strictEqual(contestDirectoryName(problem('nowcoder', '144885')), '144885');
});
