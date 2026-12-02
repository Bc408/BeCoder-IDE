/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { OjAdapter } from '../adapters/adapter';
import type { LoginSummary, SiteId } from '../domain';
export const sites: readonly SiteId[] = ['luogu', 'atcoder', 'codeforces', 'nowcoder', 'lanqiao'];
export interface LoginRow extends LoginSummary { readonly checkState: 'idle' | 'checking' | 'complete' | 'failed' }
export function loginText(row: LoginRow, states: Record<LoginSummary['state'], string>, checks: Record<LoginRow['checkState'], string>): string {
	const summary = row.state === 'unknown' ? '' : row.checkState !== 'complete' && row.label ? row.label : states[row.state] + (row.label ? ' · ' + row.label : '');
	return checks[row.checkState] ? [summary, checks[row.checkState]].filter(Boolean).join(' · ') : summary || states[row.state];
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
export async function loginRows(adapters: readonly OjAdapter[], signal: AbortSignal, onUpdate?: (row: LoginRow) => void): Promise<LoginRow[]> {
	return Promise.all(sites.map(async site => {
		const adapter = adapters.find(item => item.site === site);
		let row: LoginRow, abort: (() => void) | undefined;
		try {
			signal.throwIfAborted();
			if (!adapter) { row = { site, state: 'unavailable', checkState: 'complete' }; }
			else {
				const value = await Promise.race([adapter.loginSummary(signal), new Promise<never>((_resolve, reject) => { abort = () => reject(signal.reason); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) { abort(); } })]);
				row = value.site === site && ['signed-in', 'signed-out', 'unknown', 'unavailable'].includes(value.state) ? { ...value, checkState: value.state === 'unknown' ? 'failed' : 'complete' } : { site, state: 'unknown', checkState: 'failed' };
			}
		} catch { row = { site, state: 'unknown', checkState: 'failed' }; }
		finally { if (abort) { signal.removeEventListener('abort', abort); } }
		if (!signal.aborted) { onUpdate?.(row); }
		return row;
	}));
}
