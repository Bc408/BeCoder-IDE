/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { URI } from '../../../../../base/common/uri.js';
import { ExtensionIdentifier, IExtensionDescription, TargetPlatform } from '../../../../../platform/extensions/common/extensions.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { dedupExtensions } from '../../common/extensionsUtil.js';

function extension(id: string, version: string, isBuiltin: boolean, location: string): IExtensionDescription {
	const [publisher, name] = id.split('.', 2);
	return {
		name,
		publisher,
		version,
		engines: { vscode: '^1.0.0' },
		identifier: new ExtensionIdentifier(id),
		extensionLocation: URI.file(location),
		isBuiltin,
		isUnderDevelopment: false,
		isUserBuiltin: false,
		activationEvents: ['*'],
		main: 'index.js',
		targetPlatform: TargetPlatform.UNDEFINED,
		extensionDependencies: [],
		preRelease: false,
	};
}

suite('D1 统一安装、扫描和加载策略: dedupExtensions', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const protectedExtensions = [
		'becoder.becoder-setup', 'becoder.runner', 'becoder.gcc-diagnostics', 'becoder.cph', 'becoder.beacon', 'becoder.oj-connect', 'becoder.notebook',
		'llvm-vs-code-extensions.vscode-clangd', 'vscode.cpp', 'mathematic.vscode-pdf', 'adpyke.codesnap', 'becoder.one-monokai', 'ms-ceintl.vscode-language-pack-zh-hans'
	];
	const logService = new NullLogService();

	for (const id of protectedExtensions) {
		test(`keeps the bundled ${id} over newer user and workspace copies regardless of case`, () => {
			const builtin = extension(id, '1.0.0', true, `/builtin/${id}`);
			for (const copyId of [id, id.toUpperCase()]) {
				const user = extension(copyId, '99.0.0', false, `/user/${id}`);
				const workspace = extension(copyId, '99.0.0', false, `/workspace/${id}`);
				const result = dedupExtensions([builtin], [user], [workspace], [], logService, protectedExtensions);
				assert.strictEqual(result.length, 1);
				assert.strictEqual(result[0].extensionLocation, builtin.extensionLocation);
				assert.strictEqual(user.isBuiltin, false);
			}
		});
	}

	test('reserves product IDs even when the system scan returns no matching builtin', () => {
		const user = extension('pub.example', '2.0.0', false, '/user/example');
		const workspace = extension('pub.example', '3.0.0', false, '/workspace/example');
		assert.deepStrictEqual(dedupExtensions([], [user], [workspace], [], logService, ['Pub.Example']), []);
	});

	test('uses the product list alone and retains ordinary version selection', () => {
		const builtin = extension('becoder.runner', '1.0.0', true, '/builtin/runner');
		const user = extension('becoder.runner', '2.0.0', false, '/user/runner');
		assert.strictEqual(dedupExtensions([builtin], [user], [], [], logService, undefined)[0], user);
		assert.strictEqual(user.isBuiltin, true);
		const workspace = extension('pub.other', '1.0.0', false, '/workspace/other');
		const other = extension('pub.other', '2.0.0', true, '/builtin/other');
		assert.strictEqual(dedupExtensions([other], [], [workspace], [], logService, protectedExtensions)[0], workspace);
	});

	test('still allows an extension under development to replace a protected builtin', () => {
		const builtin = extension('becoder.becoder-setup', '1.0.0', true, '/builtin/setup');
		const development = extension('BeCoder.BeCoder-Setup', '0.1.0', false, '/development/setup');
		const result = dedupExtensions([builtin], [], [], [development], logService, protectedExtensions);
		assert.strictEqual(result.length, 1);
		assert.strictEqual(result[0].extensionLocation, development.extensionLocation);
		assert.strictEqual(development.isBuiltin, true);
	});
});
