/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as vscode from 'vscode';
import * as path from 'path';
import { ClangdContext, type ManagedProgram } from './clangd-context';
import { compilerSettings } from './compilerConfiguration';
import { CurrentProgram } from './currentProgram';
import { ManagedDocumentRegistry } from './managedDocuments';
import { currentSelection, ProgramSelection, type RefreshReason, watchSourceFile } from './programSelection';
import { currentActionCommand } from './currentDocumentEdits';
import type { NotebookLanguageDocumentApi } from '../../becoder.notebook/src/languageDocuments';

let stop: (() => Promise<void>) | undefined;
export async function deactivate(): Promise<void> { await stop?.(); }

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	const output = vscode.window.createOutputChannel('BeCoder C/C++ Intelligence');
	const registry = new ManagedDocumentRegistry();
	let notebookApi: NotebookLanguageDocumentApi | undefined;
	const programs = new ProgramSelection();
	let disposed = false;
	let watchedFile: string | undefined;
	let fileWatchers: vscode.Disposable[] = [];
	const watchSource = (document: vscode.TextDocument | undefined) => {
		const file = document?.uri.scheme === 'file' && ['c', 'cpp'].includes(document.languageId) ? document.uri.fsPath : undefined;
		if (file === watchedFile) { return; }
		for (const disposable of fileWatchers) { disposable.dispose(); }
		fileWatchers = []; watchedFile = file;
		if (file) {
			const pattern = new vscode.RelativePattern(path.dirname(file), path.basename(file));
			fileWatchers = watchSourceFile(vscode.workspace, pattern, reason => {
				if (file === watchedFile) { refresh(reason); }
			});
		}
	};
	const service = new CurrentProgram<ManagedProgram, ClangdContext>(async (program, signal) =>
		ClangdContext.create(context.globalStoragePath, output, program, signal, () => {
			if (disposed || signal.aborted) { return; }
			if (programs.allowRecovery()) { refresh('recovery'); }
			else {
				registry.serverChanged(); service.select(undefined);
				output.appendLine(vscode.l10n.t('The language service stopped repeatedly. Select the document again to retry.'));
			}
		}), output);
	const shutdown = () => {
		if (!disposed) {
			disposed = true;
			registry.serverChanged();
			registry.select(undefined);
			for (const disposable of fileWatchers) { disposable.dispose(); }
		}
		return service.dispose();
	};
	stop = shutdown;
	// The host disposes subscriptions without waiting for deactivate().
	context.subscriptions.push({ dispose: () => {
		if (!disposed) { void shutdown().catch(error => console.error(error)); }
	} });
	const refresh = (reason: RefreshReason = 'check') => {
		if (disposed) { return; }
		const selection = currentSelection(vscode.window, programs.previous, notebookApi);
		if (!programs.update(selection, reason)) { return; }
		const document = selection?.document;
		watchSource(document);
		registry.serverChanged();
		registry.select(document, selection?.notebook, selection?.fileIdentity);
		try {
			const snapshot = document && registry.capture(document);
			service.select(document && snapshot ? { document, registry, settings: compilerSettings(document.languageId as 'c' | 'cpp'), baseDirectory: snapshot.baseDirectory, serverGeneration: snapshot.serverGeneration } : undefined);
		} catch (error) { service.select(undefined); output.appendLine(String(error)); }
		void service.ready().catch(error => {
			if (!disposed) { programs.failedStart(); output.appendLine(String(error)); }
		});
	};
	context.subscriptions.push(
		vscode.commands.registerCommand(currentActionCommand, async (id: string) => {
			const running = service.current?.value;
			if (!running) { throw new Error(vscode.l10n.t('The current document language service is not ready.')); }
			await running.executeAction(id);
		}),
		vscode.window.onDidChangeActiveTextEditor(() => refresh('selection')),
		vscode.window.onDidChangeActiveNotebookEditor(() => refresh('selection')),
		vscode.window.onDidChangeNotebookEditorSelection(event => refresh(event.notebookEditor === vscode.window.activeNotebookEditor ? 'selection' : 'check')),
		vscode.window.onDidChangeVisibleTextEditors(() => refresh()),
		vscode.window.onDidChangeVisibleNotebookEditors(() => refresh()),
		vscode.window.onDidChangeNotebookEditorVisibleRanges(() => refresh()),
		vscode.workspace.onDidCloseNotebookDocument(() => refresh()),
		vscode.workspace.onDidOpenTextDocument(() => refresh()),
		vscode.workspace.onDidCloseTextDocument(document => { if (document === programs.document) { refresh('restart'); } }),
		vscode.workspace.onDidDeleteFiles(event => { if (event.files.some(uri => uri.fsPath === watchedFile)) { refresh('restart'); } }),
		vscode.workspace.onDidRenameFiles(event => { if (event.files.some(file => file.oldUri.fsPath === watchedFile)) { refresh('restart'); } }),
		vscode.workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('becoder.runner')) { registry.configurationChanged(); refresh('restart'); }
		})
	);
	const styleWatcher = vscode.workspace.createFileSystemWatcher('**/{.clang-format,_clang-format}');
	context.subscriptions.push(styleWatcher, styleWatcher.onDidChange(() => refresh('restart')), styleWatcher.onDidCreate(() => refresh('restart')), styleWatcher.onDidDelete(() => refresh('restart')));
	refresh();
	const notebookExtension = vscode.extensions.getExtension<{ languageDocuments?: NotebookLanguageDocumentApi }>('becoder.notebook');
	if (notebookExtension) {
		try {
			notebookApi = (await notebookExtension.activate()).languageDocuments;
			if (disposed) { return; }
			if (notebookApi) { context.subscriptions.push(notebookApi.onDidChange(() => refresh())); }
			refresh();
		} catch (error) { if (!disposed) { output.appendLine(String(error)); } }
	}
}
