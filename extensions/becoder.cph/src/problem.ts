/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the GPL-3.0-or-later License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface Sample {
	readonly input: string;
	readonly output: string;
}

/** Explicit OJ Connect samples for an already selected source. Missing limits stay distinguishable. */
export interface CphSampleProblem {
	readonly name: string;
	readonly group: string;
	readonly url: string;
	readonly interactive: boolean;
	readonly tests: readonly Sample[];
	readonly timeLimitMs?: number;
	readonly memoryLimitMiB?: number;
}

export function sampleProblem(input: CphSampleProblem): { problem: ImportedProblem; defaults: ('time' | 'memory')[] } {
	const defaults: ('time' | 'memory')[] = [];
	if (input.timeLimitMs === undefined) { defaults.push('time'); }
	if (input.memoryLimitMiB === undefined) { defaults.push('memory'); }
	const problem = parseImportedProblem(JSON.stringify({ name: input.name, group: input.group, url: input.url, interactive: input.interactive, tests: input.tests,
		timeLimit: input.timeLimitMs ?? 3000, memoryLimit: input.memoryLimitMiB ?? 1024, batch: { id: 'oj-connect', size: 1 }, input: { type: 'stdin' }, output: { type: 'stdout' }, testType: 'single' }), input.url);
	return { problem, defaults };
}

/** Page data only. Local paths and compiler options never come from a page. */
export interface ImportedProblem {
	readonly name: string;
	readonly group: string;
	readonly url: string;
	readonly timeLimit: number;
	readonly memoryLimit: number;
	readonly interactive: boolean;
	readonly tests: readonly Sample[];
	readonly batch: { readonly id: string; readonly size: number };
	readonly input: { readonly type: 'stdin' };
	readonly output: { readonly type: 'stdout' };
	readonly testType: 'single';
	readonly local?: boolean;
}

const maximumPayloadBytes = 8 * 1024 * 1024;
const maximumSamples = 100;

function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error('Invalid problem object.');
	}
	return value as Record<string, unknown>;
}

function text(value: unknown, maximumLength: number, allowEmpty = false): string {
	if (typeof value !== 'string' || value.length > maximumLength || (!allowEmpty && !value.trim())) {
		throw new Error('Invalid problem text.');
	}
	return value;
}

function positiveNumber(value: unknown): number {
	if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 2147483647) {
		throw new Error('Invalid problem limit.');
	}
	return value;
}

/** Canonical identity within the selected workspace; query parameters remain significant. */
export function problemIdentity(value: string): string {
	const url = new URL(value);
	if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
		throw new Error('Invalid problem URL.');
	}
	url.hash = '';
	return url.href;
}

/** Known official display aliases may identify one task; contest context remains significant. */
export function sourceProblemIdentity(value: string): string {
	const url = new URL(problemIdentity(value));
	if (url.origin === 'https://www.luogu.com.cn') {
		const match = /^\/problem\/(P\d{4,5}|B\d{4}|[UT]\d{1,7}|CF\d{1,5}[A-Z]\d?|SP\d{1,7}|UVA\d{1,7}|AT_[a-zA-Z0-9_]+)\/?$/i.exec(url.pathname);
		const contest = url.searchParams.get('contestId');
		if (match && (!url.search || (url.searchParams.size === 1 && contest && /^[1-9]\d*$/.test(contest)))) {
			const pid = /^AT_/i.test(match[1]) ? 'AT_' + match[1].slice(3) : match[1].toUpperCase();
			return url.origin + '/problem/' + pid + (contest ? '?contestId=' + contest : '');
		}
	}
	if (url.origin === 'https://ac.nowcoder.com' && !url.search && /^\/acm\/(?:problem\/[1-9]\d*|contest\/[1-9]\d*\/[A-Z][A-Z0-9]*)\/?$/.test(url.pathname)) {
		return url.origin + url.pathname.replace(/\/$/, '');
	}
	if (url.origin === 'https://www.lanqiao.cn' && /^\/problems\/[1-9]\d{0,7}\/learning\/?$/.test(url.pathname)) {
		const entries = [...url.searchParams];
		if (new Set(url.searchParams.keys()).size === entries.length && entries.every(([key, id]) => ['page', 'first_category_id', 'second_category_id'].includes(key) && /^[1-9]\d{0,7}$/.test(id))) {
			return url.origin + url.pathname.replace(/\/?$/, '/');
		}
	}
	if (url.origin === 'https://codeforces.com' && [...url.searchParams.keys()].every(key => key === 'locale')) {
		const match = /^\/(?:contest\/([1-9]\d*)\/problem\/([A-Z][A-Z0-9]*)|problemset\/problem\/([1-9]\d*)\/([A-Z][A-Z0-9]*))\/?$/i.exec(url.pathname);
		if (match) { return 'https://codeforces.com/contest/' + (match[1] ?? match[3]) + '/problem/' + (match[2] ?? match[4]).toUpperCase(); }
	}
	if (url.origin === 'https://atcoder.jp' && /^\/contests\/[a-zA-Z0-9_-]+\/tasks\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname) && [...url.searchParams.keys()].every(key => key === 'lang')) { url.search = ''; url.pathname = url.pathname.replace(/\/$/, ''); }
	return url.href;
}

/** Only canonical task links justify a definite mismatch. Other links still protect existing samples. */
export function hasKnownProblemIdentity(value: string): boolean {
	const url = sourceProblemIdentity(value);
	return /^https:\/\/codeforces\.com\/contest\/[1-9]\d*\/problem\/[A-Z][A-Z0-9]*$/.test(url)
		|| /^https:\/\/atcoder\.jp\/contests\/[a-zA-Z0-9_-]+\/tasks\/[a-zA-Z0-9_-]+$/.test(url)
		|| /^https:\/\/www\.luogu\.com\.cn\/problem\/(?:P\d{4,5}|B\d{4}|[UT]\d{1,7}|CF\d{1,5}[A-Z]\d?|SP\d{1,7}|UVA\d{1,7}|AT_[a-zA-Z0-9_]+)(?:\?contestId=[1-9]\d*)?$/.test(url)
		|| /^https:\/\/ac\.nowcoder\.com\/acm\/(?:problem\/[1-9]\d*|contest\/[1-9]\d*\/[A-Z][A-Z0-9]*)$/.test(url)
		|| /^https:\/\/www\.lanqiao\.cn\/problems\/[1-9]\d{0,7}\/learning\/$/.test(url);
}

function sampleText(value: unknown): string {
	const data = text(value, maximumPayloadBytes, true).replace(/\r\n/g, '\n');
	// Preserve empty input (real EOF) and meaningful spaces/blank lines.
	return !data || data.endsWith('\n') ? data : `${data}\n`;
}

/** Validate again in the extension host, even when the browser already validated. */
export function parseImportedProblem(json: string, expectedUrl: string): ImportedProblem {
	if (typeof json !== 'string' || Buffer.byteLength(json, 'utf8') > maximumPayloadBytes) {
		throw new Error('Problem payload exceeds the import limit.');
	}
	const value = record(JSON.parse(json));
	const url = problemIdentity(text(value.url, 8192));
	if (url !== problemIdentity(expectedUrl)) {
		throw new Error('The problem page changed during import.');
	}
	if (typeof value.interactive !== 'boolean') {
		throw new Error('Missing problem interaction type.');
	}
	if (value.interactive) {
		throw new Error('Interactive problems are not supported.');
	}
	if (record(value.input).type !== 'stdin' || record(value.output).type !== 'stdout' || value.testType !== 'single') {
		throw new Error('Only standard input/output sample tests are supported.');
	}
	if (!Array.isArray(value.tests) || value.tests.length > maximumSamples) {
		throw new Error('Invalid sample list.');
	}
	const batch = record(value.batch);
	if (batch.size !== 1) {
		throw new Error('Only a single problem can be imported at a time.');
	}
	return {
		name: text(value.name, 1024),
		group: text(value.group, 1024, true),
		url,
		timeLimit: positiveNumber(value.timeLimit),
		memoryLimit: positiveNumber(value.memoryLimit),
		interactive: false,
		tests: value.tests.map(item => {
			const sample = record(item);
			return { input: sampleText(sample.input), output: sampleText(sample.output) };
		}),
		batch: { id: text(batch.id, 128), size: 1 },
		input: { type: 'stdin' },
		output: { type: 'stdout' },
		testType: 'single'
	};
}
