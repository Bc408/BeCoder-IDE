/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compilerArguments, readCompilerSettings } from '../../../becoder.shared/node/compilerConfiguration';

test('personal settings preserve empty arrays, ordering and a captured immutable snapshot', () => {
	const flags = ['-DDEBUG', '-UDEBUG', '-O0', '-O2', '-O2'];
	const settings = readCompilerSettings(key => ({ globalValue: key.endsWith('Flags') ? flags : undefined }));
	assert.deepStrictEqual(compilerArguments(settings, 'cpp', 'clangd'), [...flags, '-std=c++20']);
	flags.push('-O3');
	assert.deepStrictEqual(settings.cppFlags, flags.slice(0, -1));
	assert.ok(Object.isFrozen(settings.cppFlags));
	assert.deepStrictEqual(readCompilerSettings(key => ({ globalValue: key.endsWith('Flags') ? [] : undefined })).cppFlags, []);
});

test('defaults match C and C++ and resource or language overrides do not participate', () => {
	const settings = readCompilerSettings(() => undefined);
	assert.deepStrictEqual(settings.cFlags, ['-O2', '-Wall', '-DDEBUG']);
	assert.deepStrictEqual(settings.cppFlags, settings.cFlags);
	assert.strictEqual(settings.cStandard, 'c17');
	assert.strictEqual(settings.cppStandard, 'c++20');
});

test('invalid selected options report their exact key without shell or output arguments', () => {
	for (const flag of ['-o', '-std=c++11', '-Iother', '@file', '$(echo secret)', 42]) {
		assert.throws(() => compilerArguments({ ...readCompilerSettings(() => undefined), cppFlags: [flag as string] }, 'cpp', 'compile'), /becoder\.runner\.cppFlags/);
	}
	assert.throws(() => compilerArguments({ ...readCompilerSettings(() => undefined), cStandard: 'c99' }, 'c', 'diagnostics'), /becoder\.runner\.cStandard/);
});
