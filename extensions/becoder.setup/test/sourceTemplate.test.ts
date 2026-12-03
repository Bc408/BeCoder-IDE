/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import { test } from 'node:test';

function read(values: Record<string, { globalValue?: unknown; defaultValue?: unknown }>) {
	const entry = path.resolve(__dirname, '../src/sourceTemplate.js'), exports: any = {}, nativeRequire = createRequire(entry);
	const reads: string[] = [];
	new vm.Script(`(function(require,exports){${fs.readFileSync(entry, 'utf8')}\n})`).runInThisContext()((id: string) => {
		if (id === 'vscode') { return { workspace: { getConfiguration: () => ({ inspect: (key: string) => { reads.push(key); return { ...values[key], workspaceValue: { body: 'bad' }, globalLanguageValue: { body: 'bad' } }; } }) } }; }
		if (id === './localize') { return { selectDisplayText: (en: string) => en }; }
		return nativeRequire(id);
	}, exports);
	return { reads, body: () => exports.readSourceTemplate() };
}

test('template settings preserve native snippet text and explicit empty body', () => {
	for (const body of ['', [], ['${1:name}', '$1 ${2|a,b|} $0'], '${TM_FILENAME_BASE/(.*)/${1:/upcase}/} \\$']) {
		const f = read({ 'becoder.templateEnabled': { globalValue: true }, 'becoder.template': { globalValue: { body } } });
		assert.strictEqual(f.body(), Array.isArray(body) ? body.join('\n') : body);
	}
	const f = read({ 'becoder.templateEnabled': { defaultValue: false }, 'becoder.template': { globalValue: { body: 'no' } } });
	assert.strictEqual(f.body(), undefined); assert.deepStrictEqual(f.reads, ['becoder.templateEnabled']);
});

test('personal templates use registered defaults and ignore workspace and language overrides', () => {
	const f = read({ 'becoder.templateEnabled': { defaultValue: true }, 'becoder.template': { defaultValue: { body: '$0' } } });
	assert.strictEqual(f.body(), '$0');
});

test('an invalid personal template never falls back to a registered body', () => {
	const f = read({ 'becoder.templateEnabled': { globalValue: true }, 'becoder.template': { globalValue: null, defaultValue: { body: '$0' } } });
	assert.throws(() => f.body(), /becoder.template/);
});
