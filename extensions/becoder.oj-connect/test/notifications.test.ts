/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { test } from 'node:test';
import { OperationError } from '../src/operationError';

test('notifications retain confirmed delivery and site-specific preparation guidance', async () => {
	const Module = require('module'), original = Module._load;
	const entry = require.resolve('../src/messages'); delete require.cache[entry];
	const notices: { message: string; actions: string[] }[] = [];
	const show = async (message: string, ...actions: string[]) => { notices.push({ message, actions }); return undefined; };
	Module._load = function (id: string, ...args: unknown[]) {
		if (id === 'vscode') { return { l10n: { t: (value: string, ...args: string[]) => value.replace(/\{(\d+)\}/g, (_: string, index: string) => args[Number(index)]) }, window: { showErrorMessage: show, showWarningMessage: show, showInformationMessage: show } }; }
		return original.call(this, id, ...args);
	};
	try {
		const { notifyError, userError } = require('../src/messages');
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
