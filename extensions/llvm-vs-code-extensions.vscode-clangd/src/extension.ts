/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as vscode from 'vscode';
import * as path from 'path';
import { ClangdContext, type ManagedProgram } from './clangd-context';
import { compilerSettings } from './compilerConfiguration';
import { CurrentProgram } from './currentProgram';
import { ManagedDocumentRegistry, type NotebookDocumentIdentity } from './managedDocuments';
import { currentActionCommand } from './currentDocumentEdits';
import type { NotebookLanguageDocumentApi } from '../../becoder.notebook/src/languageDocuments';

let stop: (() => Promise<void>) | undefined;
export async function deactivate(): Promise<void> { await stop?.(); }

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	const output = vscode.window.createOutputChannel('BeCoder C/C++ Intelligence');
	context.subscriptions.push(output);
	const registry = new ManagedDocumentRegistry();
	let notebookApi: NotebookLanguageDocumentApi | undefined;
	let selected: vscode.TextDocument | undefined;
	let identity: string | undefined;
	let unexpectedRestarts = 0;
	let disposed = false;
	let watchedFile: string | undefined;
	let fileWatchers: vscode.Disposable[] = [];
	const watchSource = (document: vscode.TextDocument | undefined) => {
		const file = document?.uri.scheme === 'file' && ['c', 'cpp'].includes(document.languageId) ? document.uri.fsPath : undefined;
		if (file === watchedFile) { return; }
		for (const disposable of fileWatchers) { disposable.dispose(); }
		fileWatchers = []; watchedFile = file;
		if (file) {
			const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(path.dirname(file), path.basename(file)), false, true, false);
			fileWatchers.push(watcher, watcher.onDidCreate(() => refresh(true)), watcher.onDidDelete(() => refresh(true)));
		}
	};
	const service = new CurrentProgram<ManagedProgram, ClangdContext>(async (program, signal) =>
		ClangdContext.create(context.globalStoragePath, output, program, signal, () => {
			if (disposed || signal.aborted) { return; }
			if (unexpectedRestarts++ === 0) { refresh(true, true); }
			else {
				registry.serverChanged(); service.select(undefined); identity = undefined;
				output.appendLine(vscode.l10n.t('The language service stopped repeatedly. Select the document again to retry.'));
			}
		}));
	stop = () => service.dispose();
	context.subscriptions.push({ dispose: () => { disposed = true; for (const disposable of fileWatchers) { disposable.dispose(); } void service.dispose().catch(error => output.appendLine(String(error))); } });
	const refresh = (force = false, recovery = false) => {
		if (disposed) { return; }
		const editorDocument = vscode.window.activeTextEditor?.document;
		const notebookEditor = vscode.window.activeNotebookEditor;
		const notebookDocument = notebookEditor && notebookEditor.selection.start < notebookEditor.notebook.cellCount ? notebookEditor.notebook.cellAt(notebookEditor.selection.start).document : undefined;
		// Container selection can move before the previous cell editor loses focus.
		// The active Notebook owns its selected program even outside cell edit mode.
		let document = notebookEditor ? notebookDocument : editorDocument;
		// Keep watching an orphaned open model so same-path recreation can restart.
		watchSource(document);
		const notebook = document && notebookApi?.describe(document);
		if (!document || document.isClosed || !['c', 'cpp'].includes(document.languageId) || (document.uri.scheme !== 'file' && !notebook)) { document = undefined; }
		const nextIdentity = document && JSON.stringify([document.uri.toString(), document.languageId, notebook?.notebookInstance, notebook?.cellId, notebook?.baseDirectory, notebook?.contextGeneration]);
		if (!force && document === selected && nextIdentity === identity) { return; }
		if (!recovery) { unexpectedRestarts = 0; }
		selected = document; identity = nextIdentity;
		registry.serverChanged();
		registry.select(document, notebook as NotebookDocumentIdentity | undefined);
		try {
			const snapshot = document && registry.capture(document);
			service.select(document && snapshot ? { document, registry, settings: compilerSettings(document.languageId as 'c' | 'cpp'), baseDirectory: snapshot.baseDirectory, serverGeneration: snapshot.serverGeneration } : undefined);
		} catch (error) { service.select(undefined); output.appendLine(String(error)); }
		void service.ready().catch(error => { identity = undefined; output.appendLine(String(error)); });
	};
	context.subscriptions.push(
		vscode.commands.registerCommand(currentActionCommand, async (id: string) => {
			const running = service.current?.value;
			if (!running) { throw new Error(vscode.l10n.t('The current document language service is not ready.')); }
			await running.executeAction(id);
		}),
		vscode.window.onDidChangeActiveTextEditor(() => refresh()),
		vscode.window.onDidChangeActiveNotebookEditor(() => refresh()),
		vscode.window.onDidChangeNotebookEditorSelection(() => refresh()),
		vscode.workspace.onDidOpenTextDocument(() => refresh()),
		vscode.workspace.onDidCloseTextDocument(document => { if (document === selected) { refresh(true); } }),
		vscode.workspace.onDidDeleteFiles(event => { if (event.files.some(uri => uri.fsPath === watchedFile)) { refresh(true); } }),
		vscode.workspace.onDidRenameFiles(event => { if (event.files.some(file => file.oldUri.fsPath === watchedFile)) { refresh(true); } }),
		vscode.workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('becoder.runner')) { registry.configurationChanged(); refresh(true); }
		})
	);
	const styleWatcher = vscode.workspace.createFileSystemWatcher('**/{.clang-format,_clang-format}');
	context.subscriptions.push(styleWatcher, styleWatcher.onDidChange(() => refresh(true)), styleWatcher.onDidCreate(() => refresh(true)), styleWatcher.onDidDelete(() => refresh(true)));
	refresh();
	const notebookExtension = vscode.extensions.getExtension<{ languageDocuments?: NotebookLanguageDocumentApi }>('becoder.notebook');
	if (notebookExtension) {
		try {
			notebookApi = (await notebookExtension.activate()).languageDocuments;
			if (disposed) { return; }
			if (notebookApi) { context.subscriptions.push(notebookApi.onDidChange(() => refresh())); }
			refresh();
		} catch (error) { output.appendLine(String(error)); }
	}
}
