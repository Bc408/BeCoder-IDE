/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spy } from 'sinon';
import { ITreeNode } from '../../../../../base/browser/ui/tree/tree.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ConfigurationTarget, IConfigurationOverrides, IConfigurationValue } from '../../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IUserDataSyncEnablementService } from '../../../../../platform/userDataSync/common/userDataSync.js';
import { ISetting } from '../../../../services/preferences/common/preferences.js';
import { SettingsTarget } from '../../browser/preferencesWidgets.js';
import { ISettingChangeEvent, SettingTreeRenderers } from '../../browser/settingsTree.js';
import { SettingsTreeElement, SettingsTreeModel } from '../../browser/settingsTreeModels.js';
import { APPLY_ALL_PROFILES_SETTING } from '../../../../services/configuration/common/configuration.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';

suite('SettingsTree renderer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	suite('array overrides', () => {
		function renderArray(settingsTarget: SettingsTarget, locked = false) {
			const key = 'test.array';
			const userValue = ['local'];
			const policy = new TestConfigurationService(locked ? { [key]: ['managed'] } : {});
			const scoped = new TestConfigurationService({ [key]: userValue });
			const configuration = new class extends TestConfigurationService {
				isSettingAppliedForAllProfiles(): boolean { return false; }
				override inspect<T>(key: string, overrides?: IConfigurationOverrides): IConfigurationValue<T> {
					const inspected = super.inspect<T>(key, overrides);
					const policyValue = policy.getValue<T>(key);
					const scopedValue = scoped.getValue<T>(key);
					return {
						...inspected,
						defaultValue: [] as unknown as T,
						policyValue,
						workspaceValue: settingsTarget === ConfigurationTarget.WORKSPACE ? scopedValue : undefined,
						workspaceFolderValue: URI.isUri(settingsTarget) ? scopedValue : undefined,
						value: policyValue ?? scopedValue ?? inspected.userValue,
					};
				}
			}({ [key]: userValue, [APPLY_ALL_PROFILES_SETTING]: [] });
			for (const service of [policy, scoped, configuration]) {
				store.add(service.onDidChangeConfigurationEmitter);
			}
			const instantiationService = workbenchInstantiationService({ configurationService: () => configuration }, store);
			instantiationService.stub(IUserDataSyncEnablementService, { isEnabled: () => false });
			const model = store.add(instantiationService.createInstance(SettingsTreeModel, { settingsTarget }, true));
			model.update({
				id: 'test', label: 'Test',
				settings: [new class extends mock<ISetting>() {
					override key = key;
					override type = 'array';
					override arrayItemType = 'string';
					override description = [];
					override scope = ConfigurationScope.RESOURCE;
				}()],
			});
			const element = model.getElementsByName(key)![0];
			const renderers = store.add(instantiationService.createInstance(SettingTreeRenderers));
			const renderer = renderers.allRenderers.find(renderer => renderer.templateId === 'settings.array.template')!;
			const container = document.createElement('div');
			const template = renderer.renderTemplate(container);
			const templateLifetime = store.add(toDisposable(() => renderer.disposeTemplate(template)));
			const node = new class extends mock<ITreeNode<SettingsTreeElement, never>>() { override element = element; }();
			const render = () => renderer.renderElement(node, 0, template);
			render();
			const changes: Pick<ISettingChangeEvent, 'value' | 'manualReset'>[] = [];
			store.add(renderers.onDidChangeSetting(({ value, manualReset }) => changes.push({ value, manualReset })));
			const removeLastItem = () => {
				const remove = Array.from(container.querySelectorAll<HTMLElement>('[aria-label="Remove Item"]')).at(-1);
				assert.ok(remove, 'The configured array item must be removable');
				remove.click();
			};
			return { changes, removeLastItem, render, policy, key, element, container, template, templateLifetime };
		}

		for (const { name, target, expected } of [
			{ name: 'Workspace', target: ConfigurationTarget.WORKSPACE, expected: [] },
			{ name: 'Folder', target: URI.file('/workspace'), expected: [] },
			{ name: 'User', target: ConfigurationTarget.USER_LOCAL, expected: undefined },
		] as const) {
			test(`clearing a configured array respects the ${name} target`, () => {
				const { changes, removeLastItem } = renderArray(target);
				removeLastItem();
				assert.deepStrictEqual(changes, [{ value: expected, manualReset: false }]);
			});
		}

		test('releases the toolbar when its template is disposed', () => {
			const { template, templateLifetime } = renderArray(ConfigurationTarget.USER_LOCAL);
			const dispose = spy(template.toolbar, 'dispose');
			templateLifetime.dispose();
			assert.strictEqual(dispose.callCount, 1);
		});

		test('distinguishes informational deprecations from warnings on the same row', () => {
			const { container, element, render } = renderArray(ConfigurationTarget.USER_LOCAL);
			element.setting.deprecationMessage = 'Setting is deprecated.';
			for (const severity of ['info', 'warning'] as const) {
				element.setting.deprecationMessageSeverity = severity;
				render();
				const icon = container.querySelector('.setting-item-deprecation-message .codicon');
				assert.deepStrictEqual([icon?.className, icon?.getAttribute('role'), icon?.getAttribute('aria-label')], severity === 'info'
					? ['codicon codicon-info', 'img', 'Info']
					: ['codicon codicon-error', 'img', 'Warning']);
				assert.strictEqual(!!container.querySelector('.is-deprecated-info'), severity === 'info');
			}
		});

		test('managed lists stay read-only until policy removal', async () => {
			const { container, element, changes, policy, key, render, removeLastItem } = renderArray(ConfigurationTarget.USER_LOCAL, true);
			assert.deepStrictEqual(element.value, ['managed']);
			assert.strictEqual(container.querySelector('[aria-label="Remove Item"], [draggable="true"]'), null);
			await policy.setUserConfiguration(key, undefined);
			render();
			assert.deepStrictEqual(element.value, ['local']);
			removeLastItem();
			assert.deepStrictEqual(changes, [{ value: undefined, manualReset: false }]);
		});
	});
});
