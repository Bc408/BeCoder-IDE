/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ConfigurationTarget } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { SIZE_CUSTOMIZATIONS_SETTING } from '../../../../../platform/theme/common/sizeService.js';
import { TestColorTheme } from '../../../../../platform/theme/test/common/testThemeService.js';
import { WorkbenchSizeService } from '../../browser/workbenchSizeService.js';
import '../../common/themeConfiguration.js';
import { panelsCornerRadius, panelsSpacing, primarySideBarCornerRadius, toolsPanelCornerRadius } from '../../../../../platform/theme/common/sizeRegistry.js';

suite('WorkbenchSizeService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const theme = new TestColorTheme();

	function createService(value: unknown = {}) {
		const configuration = new TestConfigurationService({ workbench: { sizeCustomizations: value } });
		store.add(configuration.onDidChangeConfigurationEmitter);
		const log = store.add(new class extends NullLogService {
			readonly warnings: string[] = [];
			override warn(message: string): void { this.warnings.push(message); }
		}());
		const service = store.add(new WorkbenchSizeService(configuration, log));
		return { service, configuration, log };
	}

	test('registers the size customizations setting', () => {
		const property = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfigurationProperties()[SIZE_CUSTOMIZATIONS_SETTING];
		assert.deepStrictEqual({ type: property.type, default: property.default, allOf: property.allOf }, {
			type: 'object', default: {}, allOf: [{ $ref: 'vscode://schemas/size-customizations' }],
		});
	});

	for (const [radius, spacing, expected] of [
		[undefined, undefined, [4, 4]],
		[0, 0, [0, 0]],
		[8, 16, [8, 16]],
		[9, 17, [4, 4]],
		[-1, -1, [4, 4]],
		[3.5, '8', [4, 4]],
	] as const) {
		test(`resolves radius ${radius} and spacing ${spacing}`, () => {
			const { service } = createService(radius === undefined ? {} : { 'panels.cornerRadius': radius, 'panels.spacing': spacing });
			assert.deepStrictEqual([service.getSize(panelsCornerRadius, theme)?.value, service.getSize(panelsSpacing, theme)?.value], expected);
		});
	}

	test('removing an area override restores inheritance and independent panel settings', async () => {
		const { service, configuration } = createService({ 'panels.cornerRadius': 5, 'primarySideBar.cornerRadius': 0 });
		const sizes = () => [primarySideBarCornerRadius, toolsPanelCornerRadius, panelsSpacing].map(id => service.getSize(id, theme)?.value);
		assert.deepStrictEqual(sizes(), [0, 5, 4]);
		const changes: number[][] = [];
		store.add(service.onDidChangeSizes(() => changes.push(sizes().map(v => v!))));
		await configuration.setUserConfiguration(SIZE_CUSTOMIZATIONS_SETTING, { 'panels.cornerRadius': 7, 'panels.spacing': 12 });
		configuration.onDidChangeConfigurationEmitter.fire({
			affectedKeys: new Set([SIZE_CUSTOMIZATIONS_SETTING]),
			source: ConfigurationTarget.USER,
			affectsConfiguration: key => key === SIZE_CUSTOMIZATIONS_SETTING,
			change: { keys: [SIZE_CUSTOMIZATIONS_SETTING], overrides: [] },
		});
		assert.deepStrictEqual(changes, [[7, 7, 12]]);
	});
});
