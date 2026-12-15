/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as path from 'path';
import { test } from 'node:test';

import { DependencyIndex, localIncludes, parseDependencies } from '../src/dependencyIndex';

test('reads indirect Windows dependencies including make escapes, mixed separators and line continuations', () => {
	const root = path.resolve('中文 space');
	const mirror = path.resolve('private', 'main.cpp');
	const makePath = (file: string) => file.replaceAll(' ', '\\ ');
	const depfile = 'source: ' + makePath(mirror) + ' \\\r\n ' + makePath(root) + '/a.h \\\n '
		+ makePath(root) + '/中文\\ space\\ \\#dollar$$.hpp\r\n';
	assert.deepStrictEqual(parseDependencies(depfile, mirror), [path.join(root, 'a.h'), path.join(root, '中文 space #dollar$.hpp')]);
	assert.deepStrictEqual(parseDependencies('source: ' + makePath(mirror) + '\n', mirror), []);
	for (const invalid of ['', 'source: ', 'source: missing', 'source: ' + makePath(mirror) + '\nmalformed', 'source: ' + makePath(mirror) + ' truncated']) {
		assert.strictEqual(parseDependencies(invalid, mirror), undefined);
	}
});

test('invalidates shared and late dependencies, including the first pending check and absent headers', () => {
	const index = new DependencyIndex();
	const header = path.resolve('foo', 'shared.h');
	index.replace('a', [header]);
	index.replace('b', [header, path.resolve('bar.h')]);
	index.replace('c', []);
	index.replace('d', undefined);
	assert.deepStrictEqual(index.affected(header), ['a', 'b', 'd']);
	assert.deepStrictEqual(index.affected(path.resolve('missing.h'), true), ['a', 'b', 'c', 'd']);
	assert.deepStrictEqual(index.affected(path.resolve('bar.h')), ['b', 'd']);
	assert.deepStrictEqual(index.affected(path.resolve('irrelevant.log')), []);
	assert.deepStrictEqual(index.affected(path.resolve('precompiled.h.gch')), ['a', 'b', 'c', 'd']);
	index.replace('a', undefined);
	index.remove('d');
	assert.deepStrictEqual(index.affected(path.resolve('new.hpp')), ['a']);
	index.remove('a');
	assert.deepStrictEqual(index.affected(header), ['b']);
});

test('changing an input drops the old dependency list before the compiler can report new includes', () => {
	const index = new DependencyIndex();
	const header = path.resolve('transitive.hpp');
	index.track('a', 'version1');
	index.replace('a', []);
	index.track('a', 'version1');
	assert.deepStrictEqual(index.affected(header), []);
	index.track('a', 'version2');
	assert.deepStrictEqual(index.affected(header), ['a']);
	index.invalidate('a');
	assert.strictEqual(index.generation('a'), 1);
	assert.strictEqual(index.generation('b'), 0);
	index.remove('a');
	assert.strictEqual(index.generation('a'), 0);
	assert.deepStrictEqual(index.affected(header), []);
});

test('keeps a nonstandard include while the dependency list is incomplete, including another edit and a save', () => {
	const index = new DependencyIndex();
	const file = path.resolve('template.def');
	index.track('a', 'first');
	index.replace('a', [file]);
	assert.deepStrictEqual(index.affected(file), ['a']);
	index.invalidate('a');
	index.track('a', 'second');
	index.replace('a', undefined);
	assert.deepStrictEqual(index.affected(file), ['a']);
	index.replace('a', []);
	assert.deepStrictEqual(index.affected(file), []);
});

test('loose sources watch nested include directories even when a nonstandard header is missing', () => {
	const directory = path.resolve('loose');
	const hints = localIncludes('#include "inc/missing.hpp"\n# include "inc/template.custom"\n#include "../../outside.hpp"\n', directory);
	assert.deepStrictEqual(hints, [path.join(directory, 'inc', 'missing.hpp'), path.join(directory, 'inc', 'template.custom')]);
	const index = new DependencyIndex();
	index.track('a', 'input', hints);
	index.replace('a', undefined);
	for (const header of hints) { assert.deepStrictEqual(index.affected(header, true), ['a']); }
	assert.deepStrictEqual(index.affected(path.join(directory, 'main.cpp'), true), []);
});

test('rejects a result when a newly discovered transitive include changed while GCC was running', () => {
	const index = new DependencyIndex();
	const file = path.resolve('custom.anything');
	index.track('a', 'first');
	index.begin('a');
	index.changed(file);
	assert.strictEqual(index.replace('a', [file]), false);
	index.invalidate('a');
	index.begin('a');
	index.changed(path.resolve('unrelated.log'));
	assert.strictEqual(index.replace('a', [file]), true);
	assert.deepStrictEqual(index.affected(file), ['a']);
});
