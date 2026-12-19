/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Registry } from '../../../registry/common/platform.js';
import { Extensions, IConfigurationRegistry } from '../../common/configurationRegistry.js';

function emptyConfigurationRegistry(registry: IConfigurationRegistry): void {
	// Deregistering a default override resets the default of the setting it overrides, so do it while the settings are registered
	registry.deregisterDefaultConfigurations(registry.getRegisteredDefaultConfigurations());
	registry.deregisterConfigurations([...registry.getConfigurations()]);
}

/**
 * Records what the global configuration registry contains.
 * @returns a function that empties the registry and registers what it contained again
 */
export function recordConfigurationRegistry(): () => void {
	const registry = Registry.as<IConfigurationRegistry>(Extensions.Configuration);
	const configurations = [...registry.getConfigurations()];
	const defaults = registry.getRegisteredDefaultConfigurations();

	return () => {
		emptyConfigurationRegistry(registry);
		// The recorded configurations were validated when they were first registered
		registry.registerConfigurations(configurations, false);
		registry.registerDefaultConfigurations(defaults);
	};
}

/**
 * Records what the global configuration registry contains before the current suite, and restores it after the suite.
 * Modules register settings when they are loaded, and tests that run later in the same process rely on them.
 * @returns a function that empties the registry, for the tests of the suite that start from an empty registry
 */
export function restoreConfigurationRegistryAfterSuite(): () => void {
	const registry = Registry.as<IConfigurationRegistry>(Extensions.Configuration);
	let restore: (() => void) | undefined;

	suiteSetup(() => {
		restore = recordConfigurationRegistry();
	});

	suiteTeardown(() => {
		restore?.();
	});

	return () => emptyConfigurationRegistry(registry);
}
