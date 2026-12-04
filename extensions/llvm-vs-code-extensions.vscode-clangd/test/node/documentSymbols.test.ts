/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { labelDocumentSymbols } from '../../src/documentSymbols';
test('overload labels preserve identity ranges and nested hierarchy', () => {
	const range = { start: { line: 0, character: 0 }, end: { line: 1, character: 0 } };
	const child = { name: 'solve', detail: 'int (int)', kind: 12, range, selectionRange: range, children: [] };
	const symbols = [{ ...child, kind: 5, name: 'Node', detail: '', children: [child, { ...child, detail: 'int (double, int)' }] }];
	const labelled = labelDocumentSymbols(symbols);
	assert.strictEqual(labelled[0].name, 'Node');
	assert.deepStrictEqual(labelled[0].children.map(item => item.name), ['solve(int)', 'solve(double, int)']);
	assert.strictEqual(labelled[0].children[0].range, range);
	assert.strictEqual(labelled[0].children[0].selectionRange, range);
	assert.strictEqual(child.name, 'solve');
});
