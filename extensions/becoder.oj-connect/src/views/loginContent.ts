/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { LoginSummary, SiteId } from '../domain';
import { loginPresentation, type LoginRow } from './loginModel';

export function loginContent(rows: readonly LoginRow[], names: Record<SiteId, string>, states: Record<LoginSummary['state'], string>, icons: Record<SiteId, string>, source: string, nonce: string, mode = { enabled: false, label: 'ACM Mode' }, contests = { enabled: true, label: 'Create Subfolders for Contests' }, statement = { enabled: false, label: 'Show Statement on the Left' }, checks: Record<LoginRow['checkState'], string> = { idle: '', checking: 'Checking…', complete: '', failed: 'Temporarily unable to confirm' }, confirmation = { lastConfirmed: 'Last confirmed:', detail: 'Showing the last confirmed account. Could not verify it this time.' }): string {
	const escape = (value: string) => value.replace(/[&<>"']/g, char => ({ 38: '&amp;', 60: '&lt;', 62: '&gt;', 34: '&quot;', 39: '&#39;' }[char.charCodeAt(0)]!));
	return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${source}; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';"><style nonce="${nonce}">
		body { padding: 4px 12px; color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); user-select: none; }
		.account { display: grid; grid-template-columns: 20px max-content minmax(0,1fr); align-items: center; gap: 8px; min-height: 30px; }
		.account-gap { height: 30px; }
		.acm-mode { display: flex; align-items: center; gap: 8px; min-height: 30px; cursor: pointer; }
		.acm-mode input { margin: 0; }
		img { width: 18px; height: 18px; object-fit: contain; border-radius: 2px; }
		[data-site="atcoder"] img { background: #fafafa; }
		button { border: 0; padding: 3px 0; background: transparent; color: var(--vscode-textLink-foreground); font: inherit; cursor: pointer; }
		button:hover { color: var(--vscode-textLink-activeForeground); text-decoration: underline; }
		button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
		button:disabled { color: var(--vscode-disabledForeground); cursor: default; text-decoration: none; }
		.status { display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--vscode-descriptionForeground); white-space: nowrap; }
		.identity { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
		.spinner { display: none; flex: none; width: 12px; height: 12px; box-sizing: border-box; border: 2px solid var(--vscode-textLink-foreground, currentColor); border-right-color: transparent; border-radius: 50%; }
		[data-check-state="checking"] .spinner { display: block; animation: login-spin 1s linear infinite; }
		@keyframes login-spin { to { transform: rotate(360deg); } }
		.vscode-reduce-motion .account .spinner { animation: none; }
		@media (prefers-reduced-motion: reduce) { .account .spinner { animation: none; } }
		@media (max-width: 220px) { body { padding-inline: 4px; } .account { gap: 4px; } }
	</style></head><body>${rows.map(row => {
		const display = loginPresentation(row, states, checks, confirmation);
		return `<div class="account" data-site="${row.site}" data-state="${row.state}" data-check-state="${row.checkState}"><img src="${escape(icons[row.site])}" alt=""><button type="button" aria-describedby="status-${row.site}" ${row.state === 'unavailable' ? 'disabled' : ''}>${escape(names[row.site])}</button><span class="status" id="status-${row.site}" role="status" aria-busy="${row.checkState === 'checking'}" aria-label="${escape(display.ariaLabel)}" title="${escape(display.title)}"><span class="identity">${escape(display.text)}</span><span class="spinner" aria-hidden="true"></span></span></div>`;
	}).join('')}<div class="account-gap" aria-hidden="true"></div><label class="acm-mode"><input type="checkbox"${mode.enabled ? ' checked' : ''}>${escape(mode.label)}</label><label class="acm-mode group-by-contest"><input type="checkbox"${contests.enabled ? ' checked' : ''}>${escape(contests.label)}</label><label class="acm-mode statement-on-left"><input type="checkbox"${statement.enabled ? ' checked' : ''}>${escape(statement.label)}</label>
	<script nonce="${nonce}">
		const api = acquireVsCodeApi();
		const acmMode = document.querySelector('.acm-mode input');
		acmMode.addEventListener('change', () => api.postMessage({ action: 'setAcmMode', enabled: acmMode.checked }));
		const groupByContest = document.querySelector('.group-by-contest input');
		groupByContest.addEventListener('change', () => api.postMessage({ action: 'setGroupByContest', enabled: groupByContest.checked }));
		const statementOnLeft = document.querySelector('.statement-on-left input');
		statementOnLeft.addEventListener('change', () => api.postMessage({ action: 'setStatementOnLeft', enabled: statementOnLeft.checked }));
		for (const row of document.querySelectorAll('.account')) {
			row.querySelector('button').addEventListener('click', () => api.postMessage({ site: row.dataset.site }));
		}
		window.addEventListener('message', event => {
			if (typeof event.data.acmMode === 'boolean') { acmMode.checked = event.data.acmMode; }
			if (typeof event.data.groupByContest === 'boolean') { groupByContest.checked = event.data.groupByContest; }
			if (typeof event.data.statementOnLeft === 'boolean') { statementOnLeft.checked = event.data.statementOnLeft; }
			for (const item of event.data.rows || []) {
				const row = [...document.querySelectorAll('.account')].find(row => row.dataset.site === item.site);
				if (!row) { continue; }
				row.dataset.state = item.state;
				row.dataset.checkState = item.checkState;
				row.querySelector('button').disabled = item.state === 'unavailable';
				const status = row.querySelector('.status'), identity = row.querySelector('.identity');
				const checking = item.checkState === 'checking', title = item.title || item.text, label = item.ariaLabel || title;
				if (checking && status.getAttribute('aria-busy') !== 'true') { status.setAttribute('aria-busy', 'true'); }
				if (identity.textContent !== item.text) { identity.textContent = item.text; }
				if (status.title !== title) { status.title = title; }
				if (status.getAttribute('aria-label') !== label) { status.setAttribute('aria-label', label); }
				if (!checking && status.getAttribute('aria-busy') !== 'false') { status.setAttribute('aria-busy', 'false'); }
			}
		});
		api.postMessage({ ready: true });
	</script></body></html>`;
}
