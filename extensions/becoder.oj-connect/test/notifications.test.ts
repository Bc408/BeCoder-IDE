/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { readFileSync } from 'fs';
import { test } from 'node:test';
import { join } from 'path';
import { OperationError } from '../src/operationError';

test('notifications retain confirmed delivery and site-specific preparation guidance', async () => {
	const Module = require('module'), original = Module._load;
	const bundle: Record<string, string> = JSON.parse(readFileSync(join(__dirname, '../../l10n/bundle.l10n.zh-cn.json'), 'utf8'));
	let localized = false;
	const translate = (value: string, ...args: string[]) => (localized ? bundle[value] ?? value : value).replace(/\{(\d+)\}/g, (_: string, index: string) => args[Number(index)]);
	const entry = require.resolve('../src/messages'); delete require.cache[entry];
	const notices: { message: string; actions: string[] }[] = [];
	const show = async (message: string, ...actions: string[]) => { notices.push({ message, actions }); return undefined; };
	Module._load = function (id: string, ...args: unknown[]) {
		if (id === 'vscode') { return { l10n: { t: translate }, window: { showErrorMessage: show, showWarningMessage: show, showInformationMessage: show } }; }
		return original.call(this, id, ...args);
	};
	try {
		const { notifyError, userError } = require('../src/messages');
		for (const cause of ['Select a nonempty C/C++ source document.', 'No matching language is currently available.', 'The selected language is no longer available.', 'Result tracking timed out. Continue querying the existing record.']) {
			const error = cause.startsWith('Result') ? new OperationError('track', 'record', cause) : new OperationError('prepare', 'not-sent', cause);
			localized = false;
			assert.strictEqual(userError(error), cause);
			localized = true;
			assert.strictEqual(userError(error), bundle[cause]);
		}
		const cancelled = 'Verification cancelled. No submission was accepted.';
		await notifyError(cancelled, { notSent: true, level: 'information' });
		assert.strictEqual(notices.at(-1)!.message, 'OJ Connect：已取消验证，网站未受理提交。');
		localized = false;
		assert.strictEqual(userError('oj-connect-invalid-receipt'), 'The submission receipt could not be confirmed.');
		assert.strictEqual(userError('oj-connect-invalid-record-receipt'), 'The record identity changed during tracking.');
		const invalid = 'Invalid problem URL.';
		assert.strictEqual(userError(new Error(translate(invalid))), invalid);
		localized = true;
		assert.strictEqual(translate(invalid), '题目链接无效。');
		assert.strictEqual(userError(new Error(translate(invalid))), '题目链接无效。');
		localized = false;
		assert.match(userError('codeforces-operation-cancelled'), /cancelled/);
		for (const [code, explanation] of [
			['invalid-record', /CPH.*damaged/], ['unreadable-record', /CPH.*cannot be read/],
			['association-unverified', /could not be verified/], ['association-conflict', /different problem/]
		] as const) {
			const error = Object.assign(new Error('private record contents'), { code });
			await notifyError(error);
			assert.match(notices.at(-1)!.message, explanation);
			assert.doesNotMatch(notices.at(-1)!.message, /private record contents|website operation/i);
			assert.deepStrictEqual(notices.at(-1)!.actions, []);
		}
		for (const site of ['luogu', 'atcoder', 'codeforces', 'nowcoder', 'lanqiao']) {
			await notifyError(new OperationError('prepare', 'not-sent', site + '-login-required'));
			assert.match(notices.at(-1)!.message, /^No code was submitted: Sign in to /);
			assert.deepStrictEqual(notices.at(-1)!.actions, ['Sign In']);
		}
		for (const [code, site] of [['luogu-browser-verification-required', 'Luogu'], ['nowcoder-browser-verification-required', 'Nowcoder'], ['codeforces-response-unavailable', 'Codeforces'], ['codeforces-empty-response', 'Codeforces'], ['nowcoder-language-config-missing', 'Nowcoder'], ['luogu-session-changed', 'Luogu']]) {
			assert.ok(userError(code).includes(site), code + ' must identify its site');
			assert.doesNotMatch(userError(code), /website operation stopped|Sign in/i, 'unknown transport failures must not claim a login cause');
		}
		await notifyError(new OperationError('send', 'unconfirmed', 'codeforces-response-unavailable'));
		assert.doesNotMatch(notices.at(-1)!.message, /No code was submitted/);
		for (const reason of ['A submission is already in progress.', 'OJ Connect is stopped.']) {
			await notifyError(new OperationError('prepare', 'not-sent', reason));
			assert.strictEqual(notices.at(-1)!.message, 'No code was submitted: ' + reason);
			assert.deepStrictEqual(notices.at(-1)!.actions, []);
		}
	} finally { Module._load = original; delete require.cache[entry]; }
});
