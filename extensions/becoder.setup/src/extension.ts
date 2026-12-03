/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { FileVisibilityState, hideBeCoderFiles, isBeCoderHideActiveInAllScopes, showBeCoderFiles } from './fileVisibility';
import { registerSimpleSettings } from './simpleSettings';
import { initializeInstalledToolchain } from './toolchain';
import { registerGchGeneration, stopGchGeneration } from './gchGeneration';
import type { BeCoderIdeApi } from 'becoder-source';
import { SourcePreparation } from './sourcePreparation';

const FILE_VISIBILITY_STATE = 'becoder.fileVisibility.state.v1';

export async function deactivate(): Promise<void> {
	await stopGchGeneration();
}

export async function activate(context: vscode.ExtensionContext): Promise<BeCoderIdeApi> {
	registerSimpleSettings(context);
	registerGchGeneration(context);

	const updateHiddenFilesContext = (): void => {
		const workspaceFolders = vscode.workspace.workspaceFolders;
		const effectiveExcludes = workspaceFolders?.length
			? workspaceFolders.map(folder => vscode.workspace.getConfiguration('files', folder.uri).get<Record<string, unknown>>('exclude') ?? {})
			: [vscode.workspace.getConfiguration('files').get<Record<string, unknown>>('exclude') ?? {}];
		void vscode.commands.executeCommand(
			'setContext',
			'becoder.filesHiddenByBeCoder',
			isBeCoderHideActiveInAllScopes(
				getGlobalFileExcludes(),
				effectiveExcludes
			)
		);
	};
	let fileVisibilityOperation = Promise.resolve();
	const enqueueFileVisibilityOperation = (operation: () => Promise<void>): Promise<void> => {
		const result = fileVisibilityOperation.then(operation, operation);
		fileVisibilityOperation = result.then(() => undefined, () => undefined);
		return result.finally(updateHiddenFilesContext);
	};
	context.subscriptions.push(vscode.commands.registerCommand('becoder.showAllFiles', () => enqueueFileVisibilityOperation(() => showAllFiles(context))));
	context.subscriptions.push(vscode.commands.registerCommand('becoder.hideSetupFiles', () => enqueueFileVisibilityOperation(() => hideSetupFiles(context))));
	updateHiddenFilesContext();
	context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
		if (event.affectsConfiguration('files.exclude')) {
			updateHiddenFilesContext();
		}
	}));
	context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(updateHiddenFilesContext));

	initializeInstalledToolchain(context);
	return { sources: new SourcePreparation() };
}

function getGlobalFileExcludes(): Record<string, unknown> {
	return vscode.workspace.getConfiguration('files', null).inspect<Record<string, unknown>>('exclude')?.globalValue ?? {};
}

async function hideSetupFiles(context: vscode.ExtensionContext): Promise<void> {
	const previousExcludes = getGlobalFileExcludes();
	const previousState = context.globalState.get<FileVisibilityState>(FILE_VISIBILITY_STATE);
	const hidden = hideBeCoderFiles(previousExcludes, previousState);
	await context.globalState.update(FILE_VISIBILITY_STATE, hidden.state);
	try {
		await vscode.workspace.getConfiguration('files', null).update('exclude', hidden.excludes, vscode.ConfigurationTarget.Global);
	} catch (error) {
		try {
			await context.globalState.update(FILE_VISIBILITY_STATE, previousState);
		} catch {
			// Preserve the original configuration failure when conservative rollback also fails.
		}
		throw error;
	}
}

async function showAllFiles(context: vscode.ExtensionContext): Promise<void> {
	const excludes = showBeCoderFiles(getGlobalFileExcludes(), context.globalState.get<FileVisibilityState>(FILE_VISIBILITY_STATE));
	await vscode.workspace.getConfiguration('files', null).update('exclude', excludes, vscode.ConfigurationTarget.Global);
	await context.globalState.update(FILE_VISIBILITY_STATE, undefined);
}
