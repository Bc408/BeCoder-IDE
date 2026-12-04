/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { URI } from '../../../../base/common/uri.js';
import { IConfigurationService, isConfigured } from '../../../../platform/configuration/common/configuration.js';
import { beCoderNotebookType } from '../../becoder/common/beCoderNotebook.js';

export function resolveNotebookLineNumbers(configurationService: IConfigurationService, resource: URI | undefined, viewType: string | undefined): 'on' | 'off' {
	const inspected = configurationService.inspect<'on' | 'off'>('notebook.lineNumbers', { resource });
	if (isConfigured(inspected) || inspected.memoryValue !== undefined || inspected.policyValue !== undefined) {
		return inspected.value ?? 'off';
	}
	return viewType === beCoderNotebookType ? 'on' : (inspected.defaultValue ?? 'off');
}
