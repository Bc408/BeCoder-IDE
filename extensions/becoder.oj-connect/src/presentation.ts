/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface ImportPresentation { readonly readingGroupId?: number; readonly statementOnLeft?: boolean }
export interface SourceLayout { readonly sourceColumn: number; readonly readingColumn: number }

/** Keep one explicit action's browser origin and preference independent of later navigation. */
export function readPresentation(input?: unknown): ImportPresentation {
	if (input === undefined) { return {}; }
	if (!input || typeof input !== 'object' || Array.isArray(input)) { throw new Error('Invalid problem presentation.'); }
	const value = input as Record<string, unknown>;
	if (Object.keys(value).some(key => key !== 'readingGroupId' && key !== 'statementOnLeft') || value.readingGroupId !== undefined && (!Number.isSafeInteger(value.readingGroupId) || (value.readingGroupId as number) < 0) || value.statementOnLeft !== undefined && typeof value.statementOnLeft !== 'boolean') { throw new Error('Invalid problem presentation.'); }
	return Object.freeze({ ...(value.readingGroupId !== undefined ? { readingGroupId: value.readingGroupId as number } : {}), ...(value.statementOnLeft !== undefined ? { statementOnLeft: value.statementOnLeft as boolean } : {}) });
}
