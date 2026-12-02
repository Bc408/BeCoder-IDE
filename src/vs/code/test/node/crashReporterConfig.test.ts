/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { parse } from '../../../base/common/jsonc.js';
import { applyEdits, setProperty } from '../../../base/common/jsonEdit.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { updateCrashReporterConfiguration } from '../../node/crashReporterConfig.js';

suite('Crash reporter runtime configuration', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const reporterId = '12345678-1234-4abc-8def-1234567890ab';

	for (const [installedLocale, selectedLocale] of [['en', 'zh-cn'], ['zh-cn', 'en']]) {
		test(`keeps the installed ${installedLocale} locale editable across startup and language changes`, () => {
			let generatedIds = 0;
			const generateId = () => {
				generatedIds++;
				return reporterId;
			};
			const initial = updateCrashReporterConfiguration(`{"locale":"${installedLocale}"}`, false, generateId);
			assert.deepStrictEqual(parse(initial), {
				locale: installedLocale,
				'enable-crash-reporter': false,
				'crash-reporter-id': reporterId
			});

			const changedLocale = applyEdits(initial, setProperty(initial, ['locale'], selectedLocale, { insertSpaces: false, tabSize: 4, eol: '\n' }));
			const restarted = updateCrashReporterConfiguration(changedLocale, true, generateId);
			assert.deepStrictEqual(parse(restarted), {
				locale: selectedLocale,
				'enable-crash-reporter': true,
				'crash-reporter-id': reporterId
			});
			assert.strictEqual(generatedIds, 1);
		});
	}

	for (const [name, eol] of [['LF', '\n'], ['CRLF', '\r\n']]) {
		test(`preserves ${name} line endings, comments and unrelated runtime arguments`, () => {
			const initial = [
				'{',
				'\t// Keep the owner\'s rendering preference.',
				'\t"disable-hardware-acceleration": true,',
				'\t"locale": "en",',
				'\t"custom": { "text": "value }, with punctuation", "values": [1, 2] }',
				'}'
			].join(eol);
			const initialized = updateCrashReporterConfiguration(initial, false, () => reporterId);
			const updated = updateCrashReporterConfiguration(initialized, true, () => assert.fail('An existing reporter must keep its ID.'));
			assert.deepStrictEqual(parse(updated), {
				'disable-hardware-acceleration': true,
				locale: 'en',
				custom: { text: 'value }, with punctuation', values: [1, 2] },
				'enable-crash-reporter': true,
				'crash-reporter-id': reporterId
			});
			assert.ok(updated.includes('// Keep the owner\'s rendering preference.'));
			assert.ok(!updated.replaceAll(eol, '').includes('\n'));
			assert.ok(!updated.replaceAll(eol, '').includes('\r'));
		});
	}

	for (const spacing of ['', ' ']) {
		test(`updates existing single-line fields with ${spacing ? 'spaced' : 'compact'} separators without deleting adjacent arguments`, () => {
			const initial = `{"locale":"en","enable-crash-reporter":${spacing}false,"crash-reporter-id":"${reporterId}","custom":42}`;
			const updated = updateCrashReporterConfiguration(initial, true, () => assert.fail('An existing reporter must keep its ID.'));
			assert.deepStrictEqual(parse(updated), {
				locale: 'en',
				'enable-crash-reporter': true,
				'crash-reporter-id': reporterId,
				custom: 42
			});
		});
	}

	test('leaves unchanged reporter settings byte for byte', () => {
		const initial = `{"locale":"en","enable-crash-reporter":false,"crash-reporter-id":"${reporterId}"}`;
		assert.strictEqual(updateCrashReporterConfiguration(initial, false, () => assert.fail('An existing reporter must keep its ID.')), initial);
	});

	test('does not initialize an ID when the enablement field already exists', () => {
		const updated = updateCrashReporterConfiguration('{"locale":"en","enable-crash-reporter":false}', true, () => assert.fail('Only a missing enablement field initializes an ID.'));
		assert.deepStrictEqual(parse(updated), { locale: 'en', 'enable-crash-reporter': true });
	});

	test('retains the existing initialization condition when only the ID is present', () => {
		const updated = updateCrashReporterConfiguration('{"locale":"en","crash-reporter-id":"old-id"}', false, () => reporterId);
		assert.deepStrictEqual(parse(updated), { locale: 'en', 'crash-reporter-id': reporterId, 'enable-crash-reporter': false });
	});

	test('rejects malformed runtime configuration instead of repairing user data', () => {
		assert.throws(() => updateCrashReporterConfiguration('{"locale":"en,\n}', false, () => assert.fail('Invalid input must not initialize an ID.')), SyntaxError);
	});
});
