/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { parse } from '../../base/common/jsonc.js';
import { applyEdits, setProperty } from '../../base/common/jsonEdit.js';

export function updateCrashReporterConfiguration(argvContent: string, enableCrashReporter: boolean, generateId: () => string): string {
	const argv = parse<{ 'enable-crash-reporter'?: boolean }>(argvContent);
	if (argv['enable-crash-reporter'] === enableCrashReporter) {
		return argvContent;
	}

	const formattingOptions = { insertSpaces: false, tabSize: 4, eol: argvContent.includes('\r\n') ? '\r\n' : '\n' };
	let updated = applyEdits(argvContent, setProperty(argvContent, ['enable-crash-reporter'], enableCrashReporter, formattingOptions));
	if (argv['enable-crash-reporter'] === undefined) {
		updated = applyEdits(updated, setProperty(updated, ['crash-reporter-id'], generateId(), formattingOptions));
	}
	return updated;
}
