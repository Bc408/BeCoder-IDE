/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as path from 'path';
import type { NotebookLanguageDocument } from '../../becoder.notebook/src/languageDocuments';
import type { CompilerSettings } from '../../becoder.shared/node/compilerConfiguration';
import type { DiagnosticTarget } from './compilerRunner';

export function notebookDiagnosticTarget(source: NotebookLanguageDocument, configuration: CompilerSettings,
	configurationGeneration: number, fallbackDirectory: string): DiagnosticTarget {
	const document = source.document;
	return {
		uri: document.uri.toString(), version: document.version, language: document.languageId as 'c' | 'cpp',
		filePath: path.join(fallbackDirectory, document.languageId === 'c' ? 'program.c' : 'program.cpp'),
		text: document.getText(), configuration, configurationGeneration,
		baseDirectory: source.baseDirectory ?? fallbackDirectory,
		notebookInstance: source.notebookInstance, cellId: source.cellId, contextGeneration: source.contextGeneration
	};
}

export function notebookTargetIsCurrent(target: DiagnosticTarget, source: NotebookLanguageDocument | undefined): boolean {
	return Boolean(source && !source.document.isClosed && source.document.uri.toString() === target.uri
		&& source.document.version === target.version && source.document.languageId === target.language
		&& source.notebookInstance === target.notebookInstance && source.cellId === target.cellId
		&& source.contextGeneration === target.contextGeneration
		&& (source.baseDirectory ?? path.dirname(target.filePath)) === target.baseDirectory);
}
