/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import type { WorkspaceEdit } from 'vscode-languageserver-protocol';
import type { ManagedDocumentRegistry, ManagedDocumentSnapshot } from './managedDocuments';

export type EditRejection = 'stale' | 'outOfScope' | 'resourceOperation';

/** Validate the complete protocol edit before conversion or any native application. */
export function validateWorkspaceEdit(edit: WorkspaceEdit, snapshot: ManagedDocumentSnapshot,
	registry: Pick<ManagedDocumentRegistry, 'isCurrent' | 'toSourceUri'>): EditRejection | undefined {
	if (!registry.isCurrent(snapshot)) { return 'stale'; }
	for (const uri of Object.keys(edit.changes ?? {})) {
		if (registry.toSourceUri(uri) !== snapshot.sourceUri) { return 'outOfScope'; }
	}
	for (const change of edit.documentChanges ?? []) {
		if (!('textDocument' in change)) { return 'resourceOperation'; }
		if (registry.toSourceUri(change.textDocument.uri) !== snapshot.sourceUri) { return 'outOfScope'; }
		if (change.textDocument.version !== null && change.textDocument.version !== snapshot.version) { return 'stale'; }
	}
	return undefined;
}
