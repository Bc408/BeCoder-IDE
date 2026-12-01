/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';
import { SiteDirectories, SiteId } from './settings';
import type { ProblemRef, ProblemResolution } from 'becoder-oj-connect';

export type { ProblemResolution } from 'becoder-oj-connect';

export function assertProblemAssociation(resolution: ProblemResolution, associated: ProblemRef): void {
	if (resolution.kind === 'problem' && (resolution.problem.site !== associated.site || resolution.problem.nativeId !== associated.nativeId)) { throw new Error('oj-connect-source-conflict'); }
}

export function resolveProblem(filePath: string, directories: SiteDirectories, adapters: readonly { site: SiteId; resolve(input: string): ProblemRef | undefined }[], workspaceRoot?: string): ProblemResolution {
	const parent = path.dirname(filePath);
	const directorySite = (name: string) => (Object.keys(directories) as SiteId[]).find(key => directories[key].toLowerCase() === name.toLowerCase());
	const relative = workspaceRoot === undefined ? undefined : path.relative(workspaceRoot, filePath);
	const segments = relative?.split(path.sep);
	// Only the workspace-owned site/file or site/contest/file shape identifies an OJ folder.
	const workspaceSite = relative !== undefined && !path.isAbsolute(relative) && segments && (segments.length === 2 || segments.length === 3) && segments[0] !== '..' ? directorySite(segments[0]) : undefined;
	const nearbySites = [...new Set([parent, path.dirname(parent)].map(directory => directorySite(path.basename(directory))).filter((site): site is SiteId => site !== undefined))];
	// A reopened site/contest root cannot prove which conflicting name owns the source.
	if (nearbySites.length > 1 && (!workspaceSite || segments?.length !== 3)) { return { kind: 'inputRequired' }; }
	const site = workspaceSite ?? nearbySites[0];
	const name = path.basename(filePath);
	if (site) {
		const adapter = adapters.find(item => item.site === site);
		if (!adapter) { return { kind: 'unsupported', site }; }
		const problem = adapter.resolve(name);
		return problem ? { kind: 'problem', problem } : { kind: 'inputRequired', site };
	}
	const matches = adapters.filter(adapter => adapter.site !== 'nowcoder' && adapter.site !== 'codeforces' && adapter.site !== 'lanqiao').map(adapter => adapter.resolve(name)).filter((value): value is ProblemRef => !!value);
	return matches.length === 1 ? { kind: 'problem', problem: matches[0] } : { kind: 'inputRequired' };
}
