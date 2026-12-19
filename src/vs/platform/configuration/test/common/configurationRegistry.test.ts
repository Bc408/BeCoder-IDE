/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { Extensions as ConfigurationExtensions, IConfigurationNode, IConfigurationRegistry, isConfigurationDefaultSourceEquals } from '../../common/configurationRegistry.js';
import { Registry } from '../../../registry/common/platform.js';
import { PolicyCategory } from '../../../../base/common/policy.js';
import { recordConfigurationRegistry, restoreConfigurationRegistryAfterSuite } from './configurationRegistryTestUtils.js';

suite('ConfigurationRegistry', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
	const reset = restoreConfigurationRegistryAfterSuite();

	setup(() => reset());
	teardown(() => reset());

	test('configuration override', async () => {
		configurationRegistry.registerConfiguration({
			'id': '_test_default',
			'type': 'object',
			'properties': {
				'config': {
					'type': 'object',
				}
			}
		});
		configurationRegistry.registerDefaultConfigurations([{ overrides: { 'config': { a: 1, b: 2 } } }]);
		configurationRegistry.registerDefaultConfigurations([{ overrides: { '[lang]': { a: 2, c: 3 } } }]);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['config'].default, { a: 1, b: 2 });
		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['[lang]'].default, { a: 2, c: 3 });
	});

	test('configuration override defaults - prevent overriding default value', async () => {
		configurationRegistry.registerConfiguration({
			'id': '_test_default',
			'type': 'object',
			'properties': {
				'config.preventDefaultValueOverride': {
					'type': 'object',
					default: { a: 0 },
					'disallowConfigurationDefault': true
				}
			}
		});

		configurationRegistry.registerDefaultConfigurations([{ overrides: { 'config.preventDefaultValueOverride': { a: 1, b: 2 } } }]);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['config.preventDefaultValueOverride'].default, { a: 0 });
	});

	test('configuration override defaults - merges defaults', async () => {
		configurationRegistry.registerDefaultConfigurations([{ overrides: { '[lang]': { a: 1, b: 2 } } }]);
		configurationRegistry.registerDefaultConfigurations([{ overrides: { '[lang]': { a: 2, c: 3 } } }]);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['[lang]'].default, { a: 2, b: 2, c: 3 });
	});

	test('configuration defaults - merge object default overrides', async () => {
		configurationRegistry.registerConfiguration({
			'id': '_test_default',
			'type': 'object',
			'properties': {
				'config': {
					'type': 'object',
				}
			}
		});
		configurationRegistry.registerDefaultConfigurations([{ overrides: { 'config': { a: 1, b: 2 } } }]);
		configurationRegistry.registerDefaultConfigurations([{ overrides: { 'config': { a: 2, c: 3 } } }]);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['config'].default, { a: 2, b: 2, c: 3 });
	});

	test('registering multiple settings with same policy', async () => {
		configurationRegistry.registerConfiguration({
			'id': '_test_default',
			'type': 'object',
			'properties': {
				'policy1': {
					'type': 'object',
					policy: {
						name: 'policy',
						category: PolicyCategory.Extensions,
						minimumVersion: '1.0.0',
						localization: { description: { key: '', value: '' }, }
					}
				},
				'policy2': {
					'type': 'object',
					policy: {
						name: 'policy',
						category: PolicyCategory.Extensions,
						minimumVersion: '1.0.0',
						localization: { description: { key: '', value: '' }, }
					}
				}
			}
		});
		const actual = configurationRegistry.getConfigurationProperties();
		assert.ok(actual['policy1'] !== undefined);
		assert.ok(actual['policy2'] === undefined);
	});

	test('a policyReference attaches a subordinate setting to an owning policy', async () => {
		configurationRegistry.registerConfiguration({
			'id': '_test_default',
			'type': 'object',
			'properties': {
				'policy.owner': {
					'type': 'boolean',
					policy: {
						name: 'sharedPolicy',
						category: PolicyCategory.Extensions,
						minimumVersion: '1.0.0',
						localization: { description: { key: 'owner', value: '' }, }
					}
				},
				'policy.subordinate': {
					'type': 'boolean',
					policyReference: {
						name: 'sharedPolicy',
					}
				}
			}
		});
		const actual = configurationRegistry.getConfigurationProperties();
		assert.ok(actual['policy.owner'] !== undefined);
		assert.ok(actual['policy.subordinate'] !== undefined);
		assert.strictEqual(configurationRegistry.getPolicyConfigurations().get('sharedPolicy'), 'policy.owner');
		assert.deepStrictEqual([...(configurationRegistry.getPolicyReferenceConfigurations().get('sharedPolicy') ?? [])], ['policy.subordinate']);
	});

	test('hidden policy owners and references follow registration and replacement', () => {
		const policy = { name: 'hiddenPolicy', category: PolicyCategory.Extensions, minimumVersion: '1.0.0', localization: { description: { key: 'owner', value: '' } } } as const;
		const owner = configurationRegistry.registerConfiguration({
			properties: {
				'hidden.owner': { type: 'boolean', included: false, policy },
				'hidden.ref': { type: 'boolean', included: false, experiment: { mode: 'auto' }, policyReference: { name: policy.name } }
			}
		});
		const successor = configurationRegistry.registerConfiguration({
			properties: {
				'hidden.ref': { type: 'boolean', default: true, included: false, experiment: { mode: 'auto' }, policyReference: { name: policy.name } },
				'hidden.other': { type: 'boolean', included: false, policyReference: { name: policy.name } }
			}
		});
		configurationRegistry.deregisterConfigurations([owner]);
		assert.strictEqual(configurationRegistry.getExcludedConfigurationProperties()['hidden.ref']?.default, true);
		assert.strictEqual(configurationRegistry.getExcludedConfigurationProperties()['hidden.owner'], undefined);
		assert.deepStrictEqual(configurationRegistry.getPolicyReferenceConfigurations().get(policy.name), new Set(['hidden.ref', 'hidden.other']));
		configurationRegistry.registerConfiguration({ properties: { 'visible.next': { type: 'boolean', policy } } });
		assert.strictEqual(configurationRegistry.getPolicyConfigurations().get(policy.name), 'visible.next');
		configurationRegistry.deregisterConfigurations([successor]);
		assert.strictEqual(configurationRegistry.getPolicyReferenceConfigurations().has(policy.name), false);
	});

	for (const hiddenFirst of [true, false]) {
		test(`shared policy references survive deregistering the ${hiddenFirst ? 'hidden' : 'visible'} declaration first`, () => {
			const policyReference = { name: 'doubleRegisteredPolicy' } as const;
			const key = 'policy.shared';
			const hidden = configurationRegistry.registerConfiguration({ properties: { [key]: { type: 'boolean', included: false, policyReference } } });
			const visible = configurationRegistry.registerConfiguration({ properties: { [key]: { type: 'boolean', policyReference } } });
			configurationRegistry.deregisterConfigurations([hiddenFirst ? hidden : visible]);
			assert.deepStrictEqual(configurationRegistry.getPolicyReferenceConfigurations().get(policyReference.name), new Set([key]));
			configurationRegistry.deregisterConfigurations([hiddenFirst ? visible : hidden]);
			assert.strictEqual(configurationRegistry.getPolicyReferenceConfigurations().has(policyReference.name), false);
		});
	}

	test('restoring nodes with identical sections keeps the original hidden setting owner', () => {
		const first = configurationRegistry.registerConfiguration({ properties: { 'hidden.first': { type: 'string', included: false } } });
		configurationRegistry.registerConfiguration({ properties: { 'hidden.second': { type: 'string', included: false } } });
		const restore = recordConfigurationRegistry();
		reset();
		restore();
		configurationRegistry.deregisterConfigurations([first]);
		assert.strictEqual(configurationRegistry.getExcludedConfigurationProperties()['hidden.first'], undefined);
		assert.strictEqual(configurationRegistry.getExcludedConfigurationProperties()['hidden.second']?.type, 'string');
	});

	test('a policyReference does not require its owner to be registered', async () => {
		configurationRegistry.registerConfiguration({
			'id': '_test_default',
			'type': 'object',
			'properties': {
				'policy.orphanReference': {
					'type': 'boolean',
					policyReference: {
						name: 'externallyOwnedPolicy',
					}
				}
			}
		});
		const actual = configurationRegistry.getConfigurationProperties();
		assert.ok(actual['policy.orphanReference'] !== undefined);
		assert.strictEqual(configurationRegistry.getPolicyConfigurations().get('externallyOwnedPolicy'), undefined);
		assert.deepStrictEqual([...(configurationRegistry.getPolicyReferenceConfigurations().get('externallyOwnedPolicy') ?? [])], ['policy.orphanReference']);
	});

	test('a setting declaring both policy and policyReference is rejected', async () => {
		configurationRegistry.registerConfiguration({
			'id': '_test_default',
			'type': 'object',
			'properties': {
				'policy.both': {
					'type': 'boolean',
					policy: {
						name: 'policyBoth',
						category: PolicyCategory.Extensions,
						minimumVersion: '1.0.0',
						localization: { description: { key: 'both', value: '' }, }
					},
					policyReference: {
						name: 'policyBothReference',
					}
				}
			}
		});
		const actual = configurationRegistry.getConfigurationProperties();
		assert.ok(actual['policy.both'] === undefined);
		assert.strictEqual(configurationRegistry.getPolicyConfigurations().get('policyBoth'), undefined);
		assert.strictEqual(configurationRegistry.getPolicyReferenceConfigurations().get('policyBothReference'), undefined);
	});

	test('configuration defaults - deregister merged object default override', async () => {
		configurationRegistry.registerConfiguration({
			'id': '_test_default',
			'type': 'object',
			'properties': {
				'config': {
					'type': 'object',
				}
			}
		});

		const overrides1 = [{ overrides: { 'config': { a: 1, b: 2 } }, source: { id: 'source1', displayName: 'source1' } }];
		const overrides2 = [{ overrides: { 'config': { a: 2, c: 3 } }, source: { id: 'source2', displayName: 'source2' } }];

		configurationRegistry.registerDefaultConfigurations(overrides1);
		configurationRegistry.registerDefaultConfigurations(overrides2);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['config'].default, { a: 2, b: 2, c: 3 });

		configurationRegistry.deregisterDefaultConfigurations(overrides2);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['config'].default, { a: 1, b: 2 });

		configurationRegistry.deregisterDefaultConfigurations(overrides1);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['config'].default, {});
	});

	test('configuration defaults - deregister merged object default override without source', async () => {
		configurationRegistry.registerConfiguration({
			'id': '_test_default',
			'type': 'object',
			'properties': {
				'config': {
					'type': 'object',
				}
			}
		});

		const overrides1 = [{ overrides: { 'config': { a: 1, b: 2 } } }];
		const overrides2 = [{ overrides: { 'config': { a: 2, c: 3 } } }];

		configurationRegistry.registerDefaultConfigurations(overrides1);
		configurationRegistry.registerDefaultConfigurations(overrides2);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['config'].default, { a: 2, b: 2, c: 3 });

		configurationRegistry.deregisterDefaultConfigurations(overrides2);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['config'].default, { a: 1, b: 2 });

		configurationRegistry.deregisterDefaultConfigurations(overrides1);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['config'].default, {});
	});

	test('configuration defaults - deregister merged object default language overrides', async () => {
		configurationRegistry.registerConfiguration({
			'id': '_test_default',
			'type': 'object',
			'properties': {
				'config': {
					'type': 'object',
				}
			}
		});

		const overrides1 = [{ overrides: { '[lang]': { 'config': { a: 1, b: 2 } } }, source: { id: 'source1', displayName: 'source1' } }];
		const overrides2 = [{ overrides: { '[lang]': { 'config': { a: 2, c: 3 } } }, source: { id: 'source2', displayName: 'source2' } }];

		configurationRegistry.registerDefaultConfigurations(overrides1);
		configurationRegistry.registerDefaultConfigurations(overrides2);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['[lang]'].default, { 'config': { a: 2, b: 2, c: 3 } });

		configurationRegistry.deregisterDefaultConfigurations(overrides2);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['[lang]'].default, { 'config': { a: 1, b: 2 } });

		configurationRegistry.deregisterDefaultConfigurations(overrides1);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['[lang]'], undefined);
	});

	test('configuration defaults - string source', async () => {
		configurationRegistry.registerConfiguration({
			'id': '_test_default',
			'type': 'object',
			'properties': {
				'config': {
					'type': 'object',
				}
			}
		});

		const overrides1 = [{ overrides: { 'config': { a: 1, b: 2 } }, source: 'source1' }];
		const overrides2 = [{ overrides: { 'config': { a: 2, c: 3 } }, source: 'source2' }];

		configurationRegistry.registerDefaultConfigurations(overrides1);
		configurationRegistry.registerDefaultConfigurations(overrides2);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['config'].default, { a: 2, b: 2, c: 3 });
		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['config'].defaultValueSource instanceof Map, true);

		configurationRegistry.deregisterDefaultConfigurations(overrides2);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['config'].default, { a: 1, b: 2 });

		configurationRegistry.deregisterDefaultConfigurations(overrides1);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['config'].default, {});
	});

	test('configuration defaults - deregister with string source and extension source', async () => {
		configurationRegistry.registerConfiguration({
			'id': '_test_default',
			'type': 'object',
			'properties': {
				'config': {
					'type': 'object',
				}
			}
		});

		const overrides1 = [{ overrides: { 'config': { a: 1, b: 2 } }, source: 'stringSource' }];
		const overrides2 = [{ overrides: { 'config': { a: 2, c: 3 } }, source: { id: 'extSource', displayName: 'Extension Source' } }];

		configurationRegistry.registerDefaultConfigurations(overrides1);
		configurationRegistry.registerDefaultConfigurations(overrides2);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['config'].default, { a: 2, b: 2, c: 3 });

		configurationRegistry.deregisterDefaultConfigurations(overrides1);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['config'].default, { a: 2, c: 3 });

		configurationRegistry.deregisterDefaultConfigurations(overrides2);

		assert.deepStrictEqual(configurationRegistry.getConfigurationProperties()['config'].default, {});
	});

	test('restoring a recorded registry keeps the declared defaults and the hidden settings of its configurations', () => {
		const node: IConfigurationNode = {
			'id': '_test_restore',
			'type': 'object',
			'properties': {
				'restore.overridden': { 'type': 'boolean', 'default': false },
				'restore.hiddenExperiment': { 'type': 'boolean', 'default': false, 'included': false, 'experiment': { mode: 'auto' } },
			}
		};
		configurationRegistry.registerConfiguration(node);
		configurationRegistry.registerDefaultConfigurations([{ overrides: { 'restore.overridden': true } }]);
		const state = () => ({
			overriddenDefault: configurationRegistry.getConfigurationProperties()['restore.overridden']?.default,
			hiddenExperiment: configurationRegistry.getExcludedConfigurationProperties()['restore.hiddenExperiment']?.experiment,
		});
		const registered = state();

		const restore = recordConfigurationRegistry();
		reset();
		restore();
		const restored = state();
		configurationRegistry.deregisterDefaultConfigurations(configurationRegistry.getRegisteredDefaultConfigurations());
		const withoutOverride = state();
		configurationRegistry.deregisterConfigurations([node]);
		const withoutNode = state();

		const hidden = { hiddenExperiment: { mode: 'auto' } };
		assert.deepStrictEqual({ registered, restored, withoutOverride, withoutNode }, {
			registered: { overriddenDefault: true, ...hidden },
			restored: { overriddenDefault: true, ...hidden },
			// The declared default, not the overridden one
			withoutOverride: { overriddenDefault: false, ...hidden },
			// The hidden settings belong to their node again
			withoutNode: { overriddenDefault: undefined, hiddenExperiment: undefined },
		});
	});

	suite('isConfigurationDefaultSourceEquals', () => {

		test('both undefined', () => {
			assert.strictEqual(isConfigurationDefaultSourceEquals(undefined, undefined), true);
		});

		test('one undefined', () => {
			assert.strictEqual(isConfigurationDefaultSourceEquals('source', undefined), false);
			assert.strictEqual(isConfigurationDefaultSourceEquals(undefined, 'source'), false);
			assert.strictEqual(isConfigurationDefaultSourceEquals({ id: 'ext' }, undefined), false);
			assert.strictEqual(isConfigurationDefaultSourceEquals(undefined, { id: 'ext' }), false);
		});

		test('same string source', () => {
			assert.strictEqual(isConfigurationDefaultSourceEquals('source', 'source'), true);
		});

		test('different string sources', () => {
			assert.strictEqual(isConfigurationDefaultSourceEquals('source1', 'source2'), false);
		});

		test('same extension source', () => {
			assert.strictEqual(isConfigurationDefaultSourceEquals({ id: 'ext' }, { id: 'ext' }), true);
		});

		test('different extension sources', () => {
			assert.strictEqual(isConfigurationDefaultSourceEquals({ id: 'ext1' }, { id: 'ext2' }), false);
		});

		test('string vs extension source', () => {
			assert.strictEqual(isConfigurationDefaultSourceEquals('ext', { id: 'ext' }), false);
			assert.strictEqual(isConfigurationDefaultSourceEquals({ id: 'ext' }, 'ext'), false);
		});

		test('same reference', () => {
			const source = { id: 'ext', displayName: 'Extension' };
			assert.strictEqual(isConfigurationDefaultSourceEquals(source, source), true);
		});
	});
});
