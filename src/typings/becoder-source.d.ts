/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

declare module 'becoder-source' {
	export interface SourceTarget { readonly directories: readonly string[]; readonly stem: string }
	export interface PreparedSource { readonly sourceUri: string; readonly sourceCreated: boolean }
	export interface SourceImportLease { readonly root: string; assertCurrent(): void; release(): Promise<void> }
	export interface SourceLookupRequest {
		readonly root: string;
		readonly target: SourceTarget;
		readonly signal: AbortSignal;
		readonly associatedSourceUri?: string;
		assertCurrent(): void;
		assertAssociation(sourceUri: string): Promise<void>;
	}
	export type SourcePresentation = { readonly kind: 'beside' } | {
		readonly kind: 'problem'; readonly readingGroupId?: number;
		readonly statementOnLeft?: boolean; readonly browserGetRequestId?: string;
	};
	export interface SourcePreparationRequest extends SourceLookupRequest { readonly presentation: SourcePresentation }
	export interface SourcePreparationApi {
		locateSource(request: SourceLookupRequest): Promise<string | undefined>;
		prepareSource(request: SourcePreparationRequest): Promise<PreparedSource>;
	}
	export interface BeCoderIdeApi { readonly sources: SourcePreparationApi }
}
