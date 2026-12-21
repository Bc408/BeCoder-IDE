/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { OjAdapter } from '../adapters/adapter';
import type { LoginSummary, SiteId } from '../domain';
export const sites: readonly SiteId[] = ['luogu', 'atcoder', 'codeforces', 'nowcoder', 'lanqiao'];
export interface LoginRow extends LoginSummary { readonly checkState: 'idle' | 'checking' | 'complete' | 'failed'; readonly unconfirmed?: boolean }
/** Only an account can be shown as last known. A failed read cannot confirm a previous logout. */
export function mergeLoginRow(previous: LoginRow, result: LoginRow): LoginRow {
	if (result.checkState === 'failed' && previous.site === result.site && previous.state === 'signed-in') {
		return { ...previous, checkState: 'failed', unconfirmed: true };
	}
	return result;
}
export function loginText(row: LoginRow, states: Record<LoginSummary['state'], string>, checks: Record<LoginRow['checkState'], string>): string {
	if (row.state === 'unknown') { return row.unconfirmed ? checks.failed : checks[row.checkState] || states[row.state]; }
	return states[row.state] + (row.label ? ' · ' + row.label : '');
}
export function loginPresentation(row: LoginRow, states: Record<LoginSummary['state'], string>, checks: Record<LoginRow['checkState'], string>, confirmation: { label: string; detail: string }): { text: string; badge: string; title: string } {
	const text = loginText(row, states, checks);
	const unconfirmed = (row.unconfirmed || row.checkState === 'failed') && row.state === 'signed-in';
	return { text, badge: unconfirmed ? confirmation.label : '', title: text + (unconfirmed ? ' · ' + confirmation.detail : '') };
}
export async function openAccount(row: LoginSummary, execute: (command: string) => Promise<unknown>, refresh: () => Promise<void>, open: (url: string) => Promise<void>): Promise<boolean> {
	if (row.state === 'unavailable') { return false; }
	const profiles = { codeforces: /^https:\/\/codeforces\.com\/profile\/[a-zA-Z0-9_.-]+$/, luogu: /^https:\/\/www\.luogu\.com\.cn\/user\/[1-9]\d*$/, atcoder: /^https:\/\/atcoder\.jp\/users\/[a-zA-Z0-9_]+$/, nowcoder: /^https:\/\/ac\.nowcoder\.com\/acm\/contest\/profile\/[1-9]\d*$/ };
	try {
		if (row.site !== 'lanqiao' && row.state === 'signed-in' && row.profileUrl && profiles[row.site].test(row.profileUrl)) { await open(row.profileUrl); }
		else { await execute('_becoder.ojConnect.' + row.site + '.login'); }
	}
	finally { await refresh(); }
	return true;
}
export async function loginRows(adapters: readonly OjAdapter[], signal: AbortSignal, onUpdate?: (row: LoginRow) => void, selected: readonly SiteId[] = sites): Promise<LoginRow[]> {
	return Promise.all(selected.map(async site => {
		const adapter = adapters.find(item => item.site === site);
		let row: LoginRow, abort: (() => void) | undefined;
		try {
			signal.throwIfAborted();
			if (!adapter) { row = { site, state: 'unavailable', checkState: 'complete' }; }
			else {
				const value = await Promise.race([adapter.loginSummary(signal), new Promise<never>((_resolve, reject) => { abort = () => reject(signal.reason); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) { abort(); } })]);
				if (value.site === site && value.state === 'signed-in') {
					row = { site, state: value.state, checkState: 'complete', ...(value.label ? { label: value.label } : {}), ...(value.profileUrl ? { profileUrl: value.profileUrl } : {}) };
				} else if (value.site === site && (value.state === 'signed-out' || value.state === 'unavailable')) {
					row = { site, state: value.state, checkState: 'complete' };
				} else {
					row = { site, state: 'unknown', checkState: 'failed' };
				}
			}
		} catch { row = { site, state: 'unknown', checkState: 'failed' }; }
		finally { if (abort) { signal.removeEventListener('abort', abort); } }
		if (!signal.aborted) { onUpdate?.(row); }
		return row;
	}));
}
