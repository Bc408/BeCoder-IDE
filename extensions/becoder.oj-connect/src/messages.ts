/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import type { ProblemRef, RecordRef } from './domain';
import { OperationError } from './operationError';
export function siteNames() {
	return { luogu: vscode.l10n.t('Luogu'), atcoder: 'AtCoder', codeforces: 'Codeforces', nowcoder: vscode.l10n.t('Nowcoder'), lanqiao: vscode.l10n.t('Lanqiao') };
}

const verificationCancelled = 'Verification cancelled. No submission was accepted.';
function errorCode(error: unknown): string {
	// CPH rechecks the exact record while an import awaits confirmation. Never display raw error text.
	if (error instanceof Error) {
		switch ((error as Error & { code?: unknown }).code) {
			case 'invalid-record': return 'oj-connect-cph-invalid';
			case 'unreadable-record': return 'oj-connect-cph-unreadable';
			case 'association-unverified': return 'oj-connect-cph-unknown';
			case 'association-conflict': return vscode.l10n.t('The selected source is already associated with a different problem.');
		}
	}
	const message = error instanceof Error ? error.message : String(error);
	return message === 'Sign in to Luogu in the browser.' ? 'luogu-login-required' : message;
}
export function isCodeforcesAccessError(error: unknown): boolean {
	return ['codeforces-access-denied', 'codeforces-rate-limited', 'codeforces-browser-verification-required', 'codeforces-redirect'].includes(errorCode(error));
}
export function userError(error: unknown): string {
	const message = errorCode(error);
	if (message === 'oj-connect-session-scope-changed') { return vscode.l10n.t('Browser storage has changed. Check the current account before continuing.'); }
	if (message === 'oj-connect-network-reconnecting') { return vscode.l10n.t('The browser is reconnecting. Wait for it to finish, then submit again.'); }
	if (message === 'A submission is already in progress.') { return vscode.l10n.t('A submission is already in progress.'); }
	if (message === 'Select a nonempty C/C++ source document.') { return vscode.l10n.t('Select a nonempty C/C++ source document.'); }
	if (message === 'No matching language is currently available.') { return vscode.l10n.t('No matching language is currently available.'); }
	if (message === verificationCancelled) { return vscode.l10n.t('Verification cancelled. No submission was accepted.'); }
	if (message === 'oj-connect-compiler-save-failed') { return vscode.l10n.t('Could not save the compiler selection. Check your settings and select a compiler again.'); }
	if (message === 'Still saving the compiler selection. Try again when it finishes.') { return vscode.l10n.t('Still saving the compiler selection. Try again when it finishes.'); }
	if (message === 'The compiler selection changed. Check the compiler and submit again.') { return vscode.l10n.t('The compiler selection changed. Check the compiler and submit again.'); }
	if (message === 'oj-connect-attempt-unavailable') { return vscode.l10n.t('This attempt can no longer be verified. Check your submission history on the official site before submitting again.'); }
	if (message === 'The selected language is no longer available.') { return vscode.l10n.t('The selected language is no longer available.'); }
	if (message === 'The returned record belongs to a different problem.') { return vscode.l10n.t('The returned record belongs to a different problem.'); }
	if (message === 'oj-connect-invalid-receipt' || message === 'The submission receipt could not be confirmed.') { return vscode.l10n.t('The submission receipt could not be confirmed.'); }
	if (message === 'Result tracking timed out. Continue querying the existing record.') { return vscode.l10n.t('Result tracking timed out. Continue querying the existing record.'); }
	if (message === 'oj-connect-invalid-record-receipt') { return vscode.l10n.t('The record identity changed during tracking.'); }
	if (message === 'OJ Connect is stopped.') { return vscode.l10n.t('OJ Connect is stopped.'); }
	if (message === 'oj-connect-single-folder-required') { return vscode.l10n.t('Open a single local folder before using Get Problem or statement source actions.'); }
	if (message === 'oj-connect-source-missing') { return vscode.l10n.t('No matching C/C++ source was found in the current problem directory. Click "Get Problem" on the official problem page, or check the problem directory and filename.'); }
	if (message === 'oj-connect-source-ambiguous') { return vscode.l10n.t('Multiple C/C++ sources match this problem in its directory. Keep one matching source, then try again.'); }
	if (message === 'oj-connect-cph-invalid') { return vscode.l10n.t('The local CPH sample record for this source is damaged. Check the record before continuing.'); }
	if (message === 'oj-connect-cph-unreadable') { return vscode.l10n.t('The local CPH sample record for this source cannot be read. Check file permissions and try again.'); }
	if (message === 'oj-connect-cph-unknown') { return vscode.l10n.t('The problem link in the local CPH record could not be verified. Samples were not imported.'); }
	if (message === 'oj-connect-cph-check-failed') { return vscode.l10n.t('The local CPH association could not be verified. Check the workspace and source path, then try again.'); }
	if (message === 'oj-connect-source-conflict') { return vscode.l10n.t('The source directory and filename conflict with its saved CPH problem link. Correct the association before continuing.'); }
	if (message === 'translation-model-unavailable') { return vscode.l10n.t('Choose Microsoft Translator or an available model in Beacon Settings → Problem translation.'); }
	if (message === 'translation-response-timeout') { return vscode.l10n.t('The translation service did not respond in time. The original statement is retained. Try again or choose another service.'); }
	if (message === 'translation-timeout') { return vscode.l10n.t('The translation task expired, including any wait for a retry decision. The original statement is retained. Select the language to start again.'); }
	if (message === 'translation-stream-timeout') { return vscode.l10n.t('The translation stream stopped responding. The original statement is retained. Check the connection and try again.'); }
	if (message === 'translation-authentication') { return vscode.l10n.t('The translation provider rejected the credentials or model access. Check the connection in Beacon settings.'); }
	if (message === 'translation-quota') { return vscode.l10n.t('The translation provider account has insufficient balance. The original statement is retained.'); }
	if (message === 'translation-rate-limit') { return vscode.l10n.t('The translation provider is rate limiting requests. The original statement is retained. Try again later.'); }
	if (message === 'translation-unavailable') { return vscode.l10n.t('The translation provider is temporarily unavailable. The original statement is retained. Try again later.'); }
	if (message === 'translation-network') { return vscode.l10n.t('The connection to the translation provider failed. The original statement is retained. Check the network and try again.'); }
	if (message === 'translation-thinking-unsupported') { return vscode.l10n.t('This model rejected the translation thinking setting. Choose Use model settings under Beacon Settings → Problem translation, then try again.'); }
	if (message === 'translation-request-rejected') { return vscode.l10n.t('The translation service rejected the request. Try again later or choose another service in Beacon settings.'); }
	if (message === 'statement-translation-busy') { return vscode.l10n.t('This problem is already being translated.'); }
	if (message === 'statement-source-changed' || message === 'statement-translation-owner') { return vscode.l10n.t('The problem changed or the translation was cancelled. Select the language again to start a new translation.'); }
	if (message === 'translation-capacity' || message === 'translation-too-large') { return vscode.l10n.t('The problem exceeds the selected translation service\u2019s capacity. Choose another service or a model with a larger limit. The original statement is retained.'); }
	if (message === 'translation-truncated') { return vscode.l10n.t('The model reached its output limit before finishing the translation. The original statement is retained. Check the output limit or choose another model.'); }
	if (message === 'translation-empty-response') { return vscode.l10n.t('The translation service returned an empty result. The original statement is retained. Retry or choose another service.'); }
	if (message === 'translation-incomplete') { return vscode.l10n.t('The provider did not confirm a complete response. The original statement is retained. Check the connection or retry.'); }
	if (message === 'translation-invalid-output') { return vscode.l10n.t('The translation service returned an invalid format or missing parts. The original statement is retained.'); }
	if (message === 'translation-protected-content:missing-token') { return vscode.l10n.t('The translation omitted protected content. The original statement is retained.'); }
	if (message === 'translation-protected-content:duplicate-token') { return vscode.l10n.t('The translation duplicated protected content. The original statement is retained.'); }
	if (message === 'translation-protected-content:token-order') { return vscode.l10n.t('The translation reordered protected content. The original statement is retained.'); }
	if (message.startsWith('translation-protected-content')) { return vscode.l10n.t('The translation changed protected content or numeric values. The original statement is retained.'); }
	if (message === 'translation-invalid-structure') { return vscode.l10n.t('The translation changed the document structure. The original statement is retained.'); }
	if (message === 'translation-missing-prose') { return vscode.l10n.t('The translation omitted text while retaining only symbols or formulas. The original statement is retained.'); }
	if (message === 'translation-model-changed') { return vscode.l10n.t('The translation model or settings changed. Retained parts were discarded. Select the language to start again.'); }
	if (message === 'statement-cache-publication-uncertain') { return vscode.l10n.t('The translation save could not be confirmed. The original statement is retained. Reopen the problem to check before translating again.'); }
	if (message.startsWith('statement-cache-')) { return vscode.l10n.t('The translation could not be saved. The original statement is retained. Check available storage and reopen the problem before trying again.'); }
	if (message.startsWith('statement-')) { return vscode.l10n.t('The statement is unavailable for translation. Reopen the problem and select the language again.'); }
	if (message.startsWith('translation-')) { return vscode.l10n.t('The translation service failed. The original statement is retained. Check the network or choose another translation service, then try again.'); }
	if (message === 'luogu-login-required') { return vscode.l10n.t('Sign in to Luogu from the OJ Connect sidebar.'); }
	if (message === 'oj-connect-receipt-unconfirmed') { return vscode.l10n.t('The submission receipt is still unconfirmed. Continue querying this attempt; no code will be resent.'); }
	if (message === 'lanqiao-login-required') { return vscode.l10n.t('Sign in to Lanqiao from the OJ Connect sidebar.'); }
	if (message === 'lanqiao-unsupported-problem') { return vscode.l10n.t('Only accessible public Lanqiao C/C++ standard input/output practice problems are supported.'); }
	if (message === 'luogu-receipt-unconfirmed') { return vscode.l10n.t('Choose Continue Querying to recheck the Luogu receipt. If no ID was returned, first open your new record in the integrated browser. No code will be resent.'); }
	if (message === 'nowcoder-receipt-unconfirmed' || message === 'lanqiao-receipt-unconfirmed') { return vscode.l10n.t('Could not confirm this submission. Check your submission history on the official site before submitting manually.'); }
	if (message === 'lanqiao-record-update-failed') { return vscode.l10n.t('Could not update this record. View the official record for the latest result.'); }
	if (message === 'lanqiao-language-config-changed') { return vscode.l10n.t('The current Lanqiao compiler catalogue could not be verified. Refresh the problem and choose an available compiler before submitting.'); }
	if (message === 'atcoder-login-required') { return vscode.l10n.t('Sign in to AtCoder from the OJ Connect sidebar.'); }
	if (message === 'codeforces-login-required') { return vscode.l10n.t('Sign in to Codeforces from the OJ Connect sidebar.'); }
	if (message === 'codeforces-browser-verification-required') { return vscode.l10n.t('Open Codeforces in the built-in browser and complete verification manually, then retry the appropriate action.'); }
	if (message === 'codeforces-practice-unavailable') { return vscode.l10n.t('Only ordinary ended public Codeforces contest problems in practice mode are supported.'); }
	if (message === 'codeforces-nonliteral-token') { return vscode.l10n.t('Codeforces submission preparation failed; no source was sent. The current submission form could not be safely verified.'); }
	if (message === 'codeforces-access-denied') { return vscode.l10n.t('Codeforces denied access (HTTP 403). Check the official site before trying again.'); }
	if (message === 'codeforces-rate-limited') { return vscode.l10n.t('Too many requests to Codeforces (HTTP 429). Wait before trying again.'); }
	if (message === 'codeforces-redirect') { return vscode.l10n.t('Codeforces redirected the request. Check your sign-in status on the official site.'); }
	if (message === 'codeforces-request-failed') { return vscode.l10n.t('Could not connect to Codeforces. Check the network and try again later.'); }
	if (message === 'codeforces-request-timeout') { return vscode.l10n.t('The Codeforces request timed out. Check the connection and try the action again.'); }
	if (message === 'codeforces-response-unavailable' || message === 'codeforces-empty-response') { return vscode.l10n.t('Codeforces did not return the expected page. Check the connection or open the official page, then retry the appropriate action.'); }
	if (message === 'codeforces-session-changed') { return vscode.l10n.t('The Codeforces login session changed. Refresh its account status, then try the action again.'); }
	if (message === 'codeforces-session-stopped') { return vscode.l10n.t('The Codeforces connection stopped. Reopen OJ Connect and try the action again.'); }
	if (message === 'codeforces-operation-cancelled') { return vscode.l10n.t('The Codeforces operation was cancelled. Try the action again.'); }
	if (message === 'codeforces-duplicate-source') { return vscode.l10n.t('Codeforces rejected this submission because you have already submitted exactly the same code for this problem. No new submission was created. View the earlier submission or choose another problem.'); }
	if (message === 'nowcoder-login-required') { return vscode.l10n.t('Sign in to Nowcoder from the OJ Connect sidebar.'); }
	if (message === 'nowcoder-browser-verification-required') { return vscode.l10n.t('Nowcoder requires manual verification. Open it in the built-in browser and complete verification manually.'); }
	if (message === 'nowcoder-language-config-missing') { return vscode.l10n.t('The Nowcoder compiler list is unavailable. Refresh the problem and choose an available compiler before submitting.'); }
	if (/^nowcoder-unsupported-(?:problem|contest)$/.test(message)) { return vscode.l10n.t('Only public Nowcoder ACM standard input/output problems and ended public individual contests are supported.'); }
	if (message === 'atcoder-form-timeout') { return vscode.l10n.t('The AtCoder submission form did not load in time. You can submit manually in the built-in browser.'); }
	if (message === 'atcoder-history-unavailable') { return vscode.l10n.t('Could not verify your AtCoder submission history. Check it on the official site before submitting manually.'); }
	if (message === 'atcoder-browser-verification-required') { return vscode.l10n.t('AtCoder verification timed out. Complete verification and submit manually in the built-in browser.'); }
	if (message === 'luogu-browser-verification-required') { return vscode.l10n.t('Luogu requires manual verification. Open it in the built-in browser and complete verification manually.'); }
	if (message === 'atcoder-verification-cancelled') { return vscode.l10n.t('AtCoder verification was cancelled.'); }
	if (message === 'luogu-read-http-404') { return vscode.l10n.t('Luogu could not find this record. Check your submission history before trying again.'); }
	if (message === 'luogu-push-failed' || message === 'luogu-push-timeout' || message === 'luogu-push-closed' || message === 'luogu-push-invalid-response') { return vscode.l10n.t('Luogu live updates stopped. Continue querying this record.'); }
	if (message === 'luogu-session-changed') { return vscode.l10n.t('The Luogu login session changed. Refresh its account status, then try the action again.'); }
	// Only locally defined, already localized guidance may pass through unchanged.
	const guidance = [
		vscode.l10n.t('Focus the C/C++ source editor.'), vscode.l10n.t('Focus a C/C++ source in a trusted local workspace.'),
		vscode.l10n.t('Trust this workspace before importing a problem.'), vscode.l10n.t('Open a folder before importing a problem.'),
		vscode.l10n.t('The problem import service is unavailable.'), vscode.l10n.t('The selected workspace changed.'),
		vscode.l10n.t('The problem import destination is no longer available.'), vscode.l10n.t('Invalid problem URL.'),
		vscode.l10n.t('The selected source is already associated with a different problem.'),
		vscode.l10n.t('OJ Connect cannot submit the problem saved for this source. Open its official page to submit.'),
		vscode.l10n.t('Could not load the Luogu verification image.'), vscode.l10n.t('This site is not available yet.'),
		vscode.l10n.t('The original source is unavailable. Reopen the problem from the source editor.')
	];
	if (guidance.includes(message)) { return message; }
	if (['oj-connect-operation-timeout', 'oj-connect-page-changed', 'oj-statement-timeout', 'lanqiao-request-timeout', 'lanqiao-request-failed', 'lanqiao-request-transient-network', 'lanqiao-request-invalid-response', 'lanqiao-request-cancelled'].includes(message) || /^lanqiao-http-[1-5]\d{2}$/.test(message)) {
		console.warn('[OJ Connect]', message);
		return vscode.l10n.t('The website operation stopped ({0}). Continue the appropriate action or try again later.', message);
	}
	return vscode.l10n.t('The website operation stopped. Continue the appropriate action or try again later.');
}

export function lanqiaoRecovery(error: unknown, hasRecord: boolean): string {
	if (errorCode(error) === 'lanqiao-login-required') { return 'lanqiao-login-required'; }
	return hasRecord ? 'lanqiao-record-update-failed' : 'lanqiao-receipt-unconfirmed';
}

export async function notifyError(error: unknown, options: { level?: 'error' | 'warning' | 'information'; notSent?: boolean; queryLabel?: string; query?: () => Promise<void>; unconfirmed?: boolean; openBrowser?: () => Promise<void>; submissionPage?: ProblemRef | RecordRef; current?: () => boolean } = {}): Promise<void> {
	const code = errorCode(error);
	const login = /^(luogu|atcoder|codeforces|nowcoder|lanqiao)-login-required$/.exec(code)?.[1];
	const verification = /^(luogu|codeforces|nowcoder)-browser-verification-required$/.exec(code)?.[1];
	const page = options.submissionPage;
	const signIn = vscode.l10n.t('Sign In'), query = vscode.l10n.t('Continue Querying');
	const browser = !page ? vscode.l10n.t('Open in Integrated Browser') : Object.hasOwn(page, 'problem') ? vscode.l10n.t('View Official Record') : vscode.l10n.t('Open Official Submission Page');
	const actions = [...(login ? [signIn] : verification || options.openBrowser || page ? [browser] : []), ...(options.query ? [query] : [])];
	const notSent = code !== verificationCancelled && code !== 'codeforces-nonliteral-token' && (options.notSent || error instanceof OperationError && error.delivery === 'not-sent');
	// The workbench merges notifications with identical text and actions, even for different attempts.
	const describe = (text: string) => vscode.l10n.t('OJ Connect: {0}', options.queryLabel ? options.queryLabel + ' · ' + text : text);
	const text = options.unconfirmed ? vscode.l10n.t('Receipt unconfirmed. {0} Continue querying later. No code will be resent.', userError(error)) : notSent ? vscode.l10n.t('No code was submitted: {0}', userError(error)) : userError(error);
	const message = notSent && !options.queryLabel ? text : describe(text);
	const level = login || verification || page ? 'warning' : options.level ?? 'error';
	const choice = await (level === 'warning' ? vscode.window.showWarningMessage(message, ...actions) : level === 'information' ? vscode.window.showInformationMessage(message, ...actions) : vscode.window.showErrorMessage(message, ...actions));
	if (options.current && !options.current()) { return; }
	try {
		if (login && choice === signIn) { await vscode.commands.executeCommand('_becoder.ojConnect.' + login + '.login'); }
		else if (page && choice === browser) { await vscode.commands.executeCommand('_becoder.ojConnect.openSubmissionPage', page); }
		else if (options.openBrowser && choice === browser) { await options.openBrowser(); }
		else if (verification && choice === browser) {
			const urls: Record<string, string> = { luogu: 'https://www.luogu.com.cn/', codeforces: 'https://codeforces.com/', nowcoder: 'https://ac.nowcoder.com/' };
			await vscode.commands.executeCommand('workbench.action.browser.open', { url: urls[verification], openToSide: true });
		} else if (options.query && choice === query) { await options.query(); return; }
		else { return; }
		// Opening the login or verification page consumes the original notification, not the attempt.
		if (options.query && (!options.current || options.current())) {
			const reminder = describe(isCodeforcesAccessError(error) ? vscode.l10n.t('When access is restored, continue querying here. No code will be resent.') : vscode.l10n.t('After signing in or completing verification, continue querying here. No code will be resent.'));
			if (await vscode.window.showWarningMessage(reminder, query) === query && (!options.current || options.current())) { await options.query(); }
		}
	} catch (next) { if (!options.current || options.current()) { await notifyError(next, { ...options, level: 'error', notSent: false }); } }
}
