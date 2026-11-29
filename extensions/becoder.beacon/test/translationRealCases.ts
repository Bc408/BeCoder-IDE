/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

// Public statement excerpts and actual DeepSeek Flash responses, captured 2026-11-29.
// The previous production validator rejected these legitimate inline reorderings.
export const translationRealCases = [
	{
		problem: 'codeforces:2121/H',
		partId: '3',
		source: '<p>The longest non-decreasing subsequence of an array of integers <var>a_1, a_2, \\ldots, a_n</var> is the longest sequence of indices <var>1 \\leq i_1  \\lt  i_2  \\lt  \\ldots  \\lt  i_k \\leq n</var> such that <var>a_{i_1} \\leq a_{i_2} \\leq \\ldots \\leq a_{i_k}</var>. The length of the sequence is defined as the number of elements in the sequence. For example, the length of the longest non-decreasing subsequence of the array <var>a = [3, 1, 4, 1, 2]</var> is <var>3</var>.</p>',
		actualResponse: '__BC0__整数数组 __BC1__ 的最长非递减子序列是指满足 __BC3__ 的最长的下标序列 __BC2__。该序列的长度定义为序列中元素的个数。例如，数组 __BC4__ 的最长非递减子序列的长度为 __BC5__。__BC6__',
		originalMapping: {
			'__BC0__': '<p>',
			'__BC1__': '<var>a_1, a_2, \\ldots, a_n</var>',
			'__BC2__': '<var>1 \\leq i_1  \\lt  i_2  \\lt  \\ldots  \\lt  i_k \\leq n</var>',
			'__BC3__': '<var>a_{i_1} \\leq a_{i_2} \\leq \\ldots \\leq a_{i_k}</var>',
			'__BC4__': '<var>a = [3, 1, 4, 1, 2]</var>',
			'__BC5__': '<var>3</var>',
			'__BC6__': '</p>'
		}
	},
	{
		problem: 'atcoder:abc460/abc460_b',
		partId: '12',
		source: '<p>Output <var>T</var> lines. The <var>i</var>-th line should contain the answer for the <var>i</var>-th test case.<br>\nFor each test case, output <code>Yes</code> if circles <var>C_1</var> and <var>C_2</var> have a common point, and <code>No</code> otherwise.</p>',
		actualResponse: '__BC79__输出 __BC80__ 行。第 __BC81__ 行应包含第 __BC82__ 个测试用例的答案。__BC83____BC84__对每个测试用例，如果圆 __BC86__ 和 __BC87__ 有公共点，则输出 __BC85__，否则输出 __BC88__。__BC89__',
		originalMapping: {
			'__BC79__': '<p>',
			'__BC80__': '<var>T</var>',
			'__BC81__': '<var>i</var>',
			'__BC82__': '<var>i</var>',
			'__BC83__': '<br>',
			'__BC84__': '\n',
			'__BC85__': '<code>Yes</code>',
			'__BC86__': '<var>C_1</var>',
			'__BC87__': '<var>C_2</var>',
			'__BC88__': '<code>No</code>',
			'__BC89__': '</p>'
		}
	},
	{
		problem: 'atcoder:abc473/abc473_e',
		partId: '5',
		source: '<p>Define the <strong>score</strong> of a sequence of length <var>1</var> or more consisting of sequences of non-negative integers, <var>S=(S _ 1,S _ 2,\\ldots,S _ k)</var>, as the number of sequences <var>S _ i\\ (1\\le i\\le k)</var> whose sum of elements is divisible by <var>K</var>.</p>',
		actualResponse: '__BC15__对于一个由非负整数序列组成的、长度不小于 __BC18__ 的序列 __BC19__，定义其__BC16__分数__BC17__为满足元素之和能被 __BC21__ 整除的序列 __BC20__ 的个数。__BC22__',
		originalMapping: {
			'__BC15__': '<p>',
			'__BC16__': '<strong>',
			'__BC17__': '</strong>',
			'__BC18__': '<var>1</var>',
			'__BC19__': '<var>S=(S _ 1,S _ 2,\\ldots,S _ k)</var>',
			'__BC20__': '<var>S _ i\\ (1\\le i\\le k)</var>',
			'__BC21__': '<var>K</var>',
			'__BC22__': '</p>'
		}
	}
];
