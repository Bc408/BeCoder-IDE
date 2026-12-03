/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { suite, test } from 'node:test';

import { beCoderHiddenFiles, hideBeCoderFiles, isBeCoderHideActive, isBeCoderHideActiveInAllScopes, showBeCoderFiles } from '../src/fileVisibility';

suite('BeCoder file visibility', () => {
	test('hides the complete managed set and restores only changed values', () => {
		const initial = {
			'**/*.exe': false,
			'**/*.bin': { when: '$(basename).cpp' },
			'**/node_modules': true
		};
		const hidden = hideBeCoderFiles(initial, undefined);
		assert.deepStrictEqual(hidden.excludes, { ...initial, ...beCoderHiddenFiles });
		assert.strictEqual(isBeCoderHideActive(hidden.excludes), true);
		assert.deepStrictEqual(showBeCoderFiles(hidden.excludes, hidden.state), initial);
	});

	test('preserves user edits made while files are hidden', () => {
		const hidden = hideBeCoderFiles({ '**/keep': true }, undefined);
		const userEdited = {
			...hidden.excludes,
			'**/*.exe': false,
			'**/*.bin': { when: '$(basename).cpp' },
			'**/keep': false
		};
		assert.strictEqual(isBeCoderHideActive(userEdited), false);
		assert.deepStrictEqual(showBeCoderFiles(userEdited, hidden.state), {
			'**/*.exe': false,
			'**/*.bin': { when: '$(basename).cpp' },
			'**/keep': false
		});
	});

	test('recovers a complete hidden set when its restoration state was lost', () => {
		assert.strictEqual(isBeCoderHideActive({ ...beCoderHiddenFiles }), true);
		assert.deepStrictEqual(showBeCoderFiles({ ...beCoderHiddenFiles, '**/keep': true }, undefined), { '**/keep': true });
	});

	test('does not remove a partial hidden set when restoration state is absent', () => {
		const partial = { ...beCoderHiddenFiles, '**/*.exe': false, '**/keep': true };
		assert.strictEqual(isBeCoderHideActive(partial), false);
		assert.deepStrictEqual(showBeCoderFiles(partial, undefined), partial);
	});

	test('reports an effective workspace override as not fully hidden', () => {
		const hidden = hideBeCoderFiles({}, undefined);
		assert.strictEqual(isBeCoderHideActive(hidden.excludes, {
			...hidden.excludes,
			'**/*.exe': false
		}), false);
	});

	test('requires every multi-root folder scope to be fully hidden', () => {
		const hidden = hideBeCoderFiles({}, undefined);
		assert.strictEqual(isBeCoderHideActiveInAllScopes(hidden.excludes, [
			hidden.excludes,
			{ ...hidden.excludes, '**/*.exe': false }
		]), false);
		assert.strictEqual(isBeCoderHideActiveInAllScopes(hidden.excludes, [hidden.excludes, hidden.excludes]), true);
	});

	test('rehiding after a user edit makes the edit the new restoration value', () => {
		const first = hideBeCoderFiles({}, undefined);
		const edited = { ...first.excludes, '**/*.exe': false };
		const second = hideBeCoderFiles(edited, first.state);
		assert.deepStrictEqual(showBeCoderFiles(second.excludes, second.state), { '**/*.exe': false });
	});

});
