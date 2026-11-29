/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ProblemRef } from './domain';
import { validDirectoryName } from './settings';

const numericId = /^[1-9]\d{0,31}$/;
const atCoderId = /^[a-zA-Z0-9_-]{1,100}$/;

/** Only explicit official problem routes grant contest identity; titles never do. */
export function contestIdentity(problem: ProblemRef): string | undefined {
	let url: URL;
	try { url = new URL(problem.url); } catch { return undefined; }
	if (url.username || url.password || url.hash) { return undefined; }
	let id: string | undefined;
	if (problem.site === 'codeforces') {
		const match = /^([1-9]\d{0,31})\/([A-Z][A-Z0-9]*)$/i.exec(problem.nativeId);
		if (match && url.origin === 'https://codeforces.com' && [...url.searchParams.keys()].every(key => key === 'locale') && (url.pathname === '/contest/' + match[1] + '/problem/' + match[2] || url.pathname === '/problemset/problem/' + match[1] + '/' + match[2])) { id = match[1]; }
	} else if (problem.site === 'atcoder') {
		const pair = problem.nativeId.split('/');
		if (pair.length === 2 && atCoderId.test(pair[0]) && atCoderId.test(pair[1]) && url.origin === 'https://atcoder.jp' && !url.search && url.pathname === '/contests/' + pair[0] + '/tasks/' + pair[1]) { id = pair[0].toLowerCase(); }
	} else if (problem.site === 'nowcoder') {
		const match = /^contest\/([1-9]\d{0,31})\/([A-Z][A-Z0-9]*)$/i.exec(problem.nativeId);
		if (match && url.origin === 'https://ac.nowcoder.com' && !url.search && url.pathname === '/acm/contest/' + match[1] + '/' + match[2]) { id = match[1]; }
	} else if (problem.site === 'luogu') {
		const match = /^([A-Z0-9_]+)@([1-9]\d{0,31})$/i.exec(problem.nativeId);
		if (match && url.origin === 'https://www.luogu.com.cn' && url.pathname === '/problem/' + match[1] && url.searchParams.getAll('contestId').length === 1 && url.searchParams.get('contestId') === match[2] && [...url.searchParams.keys()].every(key => key === 'contestId')) { id = match[2]; }
	}
	return id === undefined ? undefined : problem.site + ':' + id;
}

/** The metadata reader uses the same bounded, per-site identity vocabulary. */
export function validContestId(site: unknown, id: unknown): id is string {
	return typeof id === 'string' && (site === 'atcoder' ? atCoderId.test(id) && id === id.toLowerCase() : (site === 'codeforces' || site === 'nowcoder' || site === 'luogu') && numericId.test(id));
}

function division(value: string): string | undefined {
	const match = /^Div\.?\s*([1-4])(?:\s*\+\s*Div\.?\s*([1-4]))?$/i.exec(value.trim());
	if (!match) { return undefined; }
	if (!match[2]) { return 'd' + match[1]; }
	return new Set([match[1], match[2]]).size === 2 && [match[1], match[2]].every(value => value === '1' || value === '2') ? 'd12' : undefined;
}

function validDate(year: string, month: string, day: string): boolean {
	const y = Number(year), m = Number(month), d = Number(day);
	return y >= 1 && m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function withoutDates(title: string): string {
	// A sentinel keeps range connectors removable only when both endpoints were complete dates.
	const marker = '\u0000';
	return title.replace(/(?<!\d)(\d{4})\u5e74\s*(\d{1,2})\u6708\s*(\d{1,2})\u65e5(?!\d)/g, (whole, y: string, m: string, d: string) => validDate(y, m, d) ? marker : whole)
		.replace(/(?<!\d)(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?!\d)/g, (whole, y: string, _separator: string, m: string, d: string) => validDate(y, m, d) ? marker : whole)
		.replace(/(?<!\d)(\d{4})(\d{2})(\d{2})(?!\d)/g, (whole, y: string, m: string, d: string) => validDate(y, m, d) ? marker : whole)
		.replace(/\u0000\s*[-\u2013\u2014~\uff5e\u81f3\u5230]+\s*\u0000/g, marker).replace(/\u0000/g, ' ');
}

function clean(value: string): string {
	return value.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').replace(/[A-Z]/g, char => char.toLowerCase())
		.replace(/\s+/g, ' ').replace(/_+/g, '_').replace(/^[\s._\-\u2013\u2014~\uff5e:\uff1a()\uff08\uff09\[\]\u3010\u3011]+|[\s._\-\u2013\u2014~\uff5e:\uff1a()\uff08\uff09\[\]\u3010\u3011]+$/g, '');
}

/** Deterministic first-name proposal; the project record owns all subsequent imports. */
export function contestDirectoryName(problem: ProblemRef, title?: string): string | undefined {
	const identity = contestIdentity(problem);
	if (!identity) { return undefined; }
	const id = identity.slice(identity.indexOf(':') + 1), normalized = (title ?? '').normalize('NFC').trim();
	let result: string | undefined;
	if (problem.site === 'atcoder') { result = id; }
	else if (problem.site === 'codeforces') {
		const global = /^Codeforces\s+Global\s+Round\s+#?([1-9]\d*)$/i.exec(normalized);
		const round = /^(Educational\s+)?Codeforces\s+Round\s+#?([1-9]\d*)\s*\(\s*(?:Rated\s+for\s+)?(Div\.?\s*[^)]+)\s*\)$/i.exec(normalized);
		const div = round && division(round[3]);
		result = global ? 'cfglobal' + global[1] : round && div ? (round[1] ? 'cfedu' : 'cf') + round[2] + '_' + div : 'cf_' + id;
	} else {
		const seriesTitle = normalized.replace(/^\u3010([^\u3011]*)\u3011/, '[$1]').replace(/^\u3016([^\u3017]*)\u3017/, '[$1]').replace(/^\uff3b([^\uff3d]*)\uff3d/, '[$1]');
		const lgr = problem.site === 'luogu' ? /^(?:\[\s*LGR\s*[- ]\s*([1-9]\d*)\s*[- ]\s*(Div\.?\s*[1-4])\s*\](?:\s*.*)?|LGR\s*[- ]\s*([1-9]\d*)\s*\(\s*(Div\.?\s*[1-4])\s*\))$/i.exec(seriesTitle) : undefined;
		if (lgr) { result = 'lgr' + (lgr[1] ?? lgr[3]) + '_' + division(lgr[2] ?? lgr[4]); }
		else {
			const suffix = '_' + id;
			const readable = clean(withoutDates(normalized));
			let prefix = '';
			for (const char of readable) { if (prefix.length + char.length > 255 - suffix.length) { break; } prefix += char; }
			prefix = clean(prefix);
			result = prefix ? prefix + suffix : id;
		}
	}
	if (!validDirectoryName(result)) { throw new Error('Invalid contest directory name.'); }
	return result;
}
