/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { OjAdapter } from '../adapters/adapter';
import type { LoginSummary, SiteId } from '../domain';
export const sites: readonly SiteId[] = ['luogu', 'atcoder', 'codeforces', 'nowcoder', 'lanqiao'];
export type LoginCheckSource = 'automatic' | 'manual';
export interface LoginRow extends LoginSummary {
	readonly checkState: 'idle' | 'checking' | 'complete' | 'failed';
	readonly lastConfirmedAt?: number;
	/** Keep the previous failure visible while a retry is still in flight. */
	readonly unconfirmed?: boolean;
}
/** Only an account can be shown as last known. A failed read cannot confirm a previous logout. */
export function mergeLoginRow(previous: LoginRow, result: LoginRow): LoginRow {
	if (result.checkState !== 'failed') { return result; }
	const retained = previous.site === result.site && previous.state === 'signed-in' ? previous : result;
	return { ...retained, checkState: 'failed', unconfirmed: true };
}
export function loginText(row: LoginRow, states: Record<LoginSummary['state'], string>, checks: Record<LoginRow['checkState'], string>): string {
	if (row.state === 'unknown') { return row.unconfirmed ? checks.failed : checks[row.checkState] || states[row.state]; }
	return states[row.state] + (row.label ? ' · ' + row.label : '');
}
export function loginPresentation(row: LoginRow, states: Record<LoginSummary['state'], string>, checks: Record<LoginRow['checkState'], string>, confirmation: { lastConfirmed: string; detail: string }): { text: string; title: string; ariaLabel: string } {
	const text = loginText(row, states, checks);
	let title = text;
	if (row.state === 'signed-in' && row.unconfirmed) {
		if (row.lastConfirmedAt !== undefined) {
			title += '\n' + confirmation.lastConfirmed + ' ' + new Date(row.lastConfirmedAt).toLocaleString();
		}
		title += '\n' + confirmation.detail;
	}
	const ariaLabel = row.checkState === 'checking' && text !== checks.checking ? checks.checking + ' ' + title : title;
	return { text, title, ariaLabel };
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
export async function loginRows(adapters: readonly OjAdapter[], signal: AbortSignal, onUpdate?: (row: LoginRow, needsVerification: boolean) => void, selected: readonly SiteId[] = sites, source: LoginCheckSource = 'automatic'): Promise<LoginRow[]> {
	return Promise.all(selected.map(async site => {
		const adapter = adapters.find(item => item.site === site);
		let row: LoginRow, abort: (() => void) | undefined;
		let needsVerification = false;
		try {
			signal.throwIfAborted();
			if (!adapter) { row = { site, state: 'unavailable', checkState: 'complete' }; }
			else {
				const manualCodeforces = source === 'manual' && site === 'codeforces';
				const read = manualCodeforces ? adapter.refreshLogin?.(signal) : adapter.loginSummary(signal);
				const value = await Promise.race([read, new Promise<never>((_resolve, reject) => {
					abort = () => reject(signal.reason);
					signal.addEventListener('abort', abort, { once: true });
					if (signal.aborted) { abort(); }
				})]);
				if (value?.site === site && value.state === 'signed-in') {
					row = { site, state: value.state, checkState: 'complete', lastConfirmedAt: Date.now(), ...(value.label ? { label: value.label } : {}), ...(value.profileUrl ? { profileUrl: value.profileUrl } : {}) };
				} else if (value?.site === site && (value.state === 'signed-out' || value.state === 'unavailable')) {
					row = { site, state: value.state, checkState: 'complete' };
				} else {
					needsVerification = manualCodeforces && value?.site === site && value.state === 'unknown' && Reflect.get(value, 'needsVerification') === true;
					row = { site, state: 'unknown', checkState: 'failed' };
				}
			}
		} catch { row = { site, state: 'unknown', checkState: 'failed' }; }
		finally { if (abort) { signal.removeEventListener('abort', abort); } }
		if (!signal.aborted) { onUpdate?.(row, needsVerification); }
		return row;
	}));
}
