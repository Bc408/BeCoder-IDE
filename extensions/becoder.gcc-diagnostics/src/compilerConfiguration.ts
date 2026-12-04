/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as vscode from 'vscode';
import { compilerArguments, readCompilerSettings, type CompilerLanguage } from '../../becoder.shared/node/compilerConfiguration';

export function compilerSettings(language: CompilerLanguage) {
	const settings = readCompilerSettings(key => vscode.workspace.getConfiguration().inspect(key));
	compilerArguments(settings, language, 'diagnostics');
	return settings;
}
