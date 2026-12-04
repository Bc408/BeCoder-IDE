/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import * as path from 'path';
import { test } from 'node:test';
import { notebookDiagnosticTarget, notebookTargetIsCurrent } from '../src/notebookTargets';
import type { NotebookLanguageDocument } from '../../becoder.notebook/src/languageDocuments';
import { readCompilerSettings } from '../../becoder.shared/node/compilerConfiguration';

test('Notebook diagnostics use the real cell identity and only an owned fallback for unknown directories', () => {
	const document = { uri: { toString: () => 'vscode-notebook-cell:/a.bcnb#one' }, version: 7, languageId: 'cpp', isClosed: false, getText: () => 'int main(){ return missing; }' };
	const source = { document: document as unknown as NotebookLanguageDocument['document'], notebookInstance: 'instance-a', cellId: '../untrusted', contextGeneration: 3 };
	const target = notebookDiagnosticTarget(source, readCompilerSettings(() => undefined), 2, 'C:\\owned');
	assert.strictEqual(target.uri, document.uri.toString());
	assert.strictEqual(target.filePath, path.join('C:\\owned', 'program.cpp'));
	assert.strictEqual(target.baseDirectory, 'C:\\owned');
	assert.ok(notebookTargetIsCurrent(target, source));
	for (const changed of [ { ...source, cellId: 'other' }, { ...source, notebookInstance: 'reopened' }, { ...source, contextGeneration: 4 }, { ...source, baseDirectory: 'D:\\saved' } ]) {
		assert.ok(!notebookTargetIsCurrent(target, changed));
	}
	document.version++;
	assert.ok(!notebookTargetIsCurrent(target, source));
	assert.ok(!notebookTargetIsCurrent(target, undefined));
});
