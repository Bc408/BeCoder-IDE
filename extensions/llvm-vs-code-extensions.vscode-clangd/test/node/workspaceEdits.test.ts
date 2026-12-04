/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateWorkspaceEdit } from '../../src/workspaceEdits';

test('whole edits reject headers, other documents and resource operations without trimming', () => {
	const change = { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: 'x' };
	const snapshot = { sourceUri: 'file:///a.cpp', version: 3 } as any;
	const registry = { isCurrent: () => true, toSourceUri: (uri: string) => uri === 'file:///private.cpp' ? snapshot.sourceUri : uri } as any;
	assert.strictEqual(validateWorkspaceEdit({ changes: { 'file:///private.cpp': [change] } }, snapshot, registry), undefined);
	assert.strictEqual(validateWorkspaceEdit({ changes: { 'file:///a.cpp': [change], 'file:///header.h': [change] } }, snapshot, registry), 'outOfScope');
	assert.strictEqual(validateWorkspaceEdit({ documentChanges: [{ kind: 'create', uri: 'file:///a.cpp' }] }, snapshot, registry), 'resourceOperation');
	assert.strictEqual(validateWorkspaceEdit({ documentChanges: [{ textDocument: { uri: 'file:///a.cpp', version: 2 }, edits: [change] }] }, snapshot, registry), 'stale');
	registry.isCurrent = () => false;
	assert.strictEqual(validateWorkspaceEdit({ changes: { 'file:///a.cpp': [change] } }, snapshot, registry), 'stale');
});
