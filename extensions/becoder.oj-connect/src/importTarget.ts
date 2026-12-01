/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ProblemRef } from './domain';
import { validDirectoryName } from './settings';
import { browserProblem } from './browserProblem';
import { contestDirectoryName } from './contestNaming';
import { resolveContestDirectory } from './contestDirectoryStore';

export interface ImportTarget { directory: string; fileName: string; subdirectory?: string }
export interface ImportOptions { byContest?: boolean; contestTitle?: string; root?: string; signal?: AbortSignal; readOnly?: boolean }

/** Names are display hints; the stable contest ID always remains the grouping authority. */
export function problemImportTarget(problem: ProblemRef, directory: string, fileName: string, options: ImportOptions = {}): ImportTarget {
	if (!validDirectoryName(directory)) { throw new Error('Invalid site directory setting.'); }
	fileName = fileName.toLowerCase();
	let subdirectory: string | undefined;
	if (options.byContest) {
		subdirectory = options.root ? resolveContestDirectory(options.root, directory, problem, options.contestTitle, options.signal ?? new AbortController().signal, options.readOnly) : contestDirectoryName(problem, options.contestTitle);
	}
	return { directory, ...(subdirectory ? { subdirectory } : {}), fileName };
}

/** Companion categories carry a site prefix, never a local path or an independent identity. */
export function companionContestTitle(json: unknown, problem: ProblemRef): string | undefined {
	if (typeof json !== 'string' || json.length > 8 * 1024 * 1024) { return undefined; }
	try {
		const value = JSON.parse(json);
		const ref = typeof value?.url === 'string' ? browserProblem(value.url) : undefined;
		if (ref?.site !== problem.site || ref.nativeId !== problem.nativeId || typeof value.group !== 'string' || value.group.length > 4096) { return undefined; }
		const prefix = { nowcoder: 'NowCoder', atcoder: 'AtCoder', codeforces: 'Codeforces', luogu: 'Luogu', lanqiao: 'Lanqiao' }[problem.site] + ' - ';
		return value.group.startsWith(prefix) ? value.group.slice(prefix.length).trim() || undefined : undefined;
	} catch { return undefined; }
}
