/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface ImportPresentation { readonly readingGroupId?: number; readonly statementOnLeft?: boolean; readonly browserGetRequestId?: string }
export interface SourceLayout { readonly sourceColumn: number; readonly readingColumn: number }

/** Only asynchronous records carry a native, single-use placement. An empty
 * ticket means background-only, never a fallback to the active navigation path. */
export interface RecordPresentation extends ImportPresentation { readonly recordLayout?: Promise<string> }

export function readRecordPresentation(input: RecordPresentation): RecordPresentation {
	if (!input?.recordLayout) { return readPresentation(input); }
	const { recordLayout, ...preferences } = input;
	return Object.freeze({ ...readPresentation(preferences), recordLayout });
}

/** Keep one explicit action's browser origin and preference independent of later navigation. */
export function readPresentation(input?: unknown): ImportPresentation {
	if (input === undefined) { return {}; }
	if (!input || typeof input !== 'object' || Array.isArray(input)) { throw new Error('Invalid problem presentation.'); }
	const value = input as Record<string, unknown>;
	if (Object.keys(value).some(key => key !== 'readingGroupId' && key !== 'statementOnLeft' && key !== 'browserGetRequestId') || value.readingGroupId !== undefined && (!Number.isSafeInteger(value.readingGroupId) || (value.readingGroupId as number) < 0) || value.statementOnLeft !== undefined && typeof value.statementOnLeft !== 'boolean' || value.browserGetRequestId !== undefined && (typeof value.browserGetRequestId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(value.browserGetRequestId))) { throw new Error('Invalid problem presentation.'); }
	return Object.freeze({ ...(value.readingGroupId !== undefined ? { readingGroupId: value.readingGroupId as number } : {}), ...(value.statementOnLeft !== undefined ? { statementOnLeft: value.statementOnLeft as boolean } : {}), ...(value.browserGetRequestId !== undefined ? { browserGetRequestId: value.browserGetRequestId as string } : {}) });
}
