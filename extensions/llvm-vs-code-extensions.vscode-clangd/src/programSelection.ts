/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import type * as vscode from 'vscode';
import type { NotebookLanguageDocumentApi } from '../../becoder.notebook/src/languageDocuments';
import { type NotebookDocumentIdentity, sourceFileIdentity } from './managedDocuments';

export function selectProgram<K>(active: K | undefined, previous: K | undefined, isVisibleAndValid: (key: K) => boolean): K | undefined {
	return active ?? (previous !== undefined && isVisibleAndValid(previous) ? previous : undefined);
}

type Editors = Pick<typeof vscode.window, 'activeTextEditor' | 'activeNotebookEditor' | 'visibleTextEditors' | 'visibleNotebookEditors'>;

interface Selection {
	readonly document: vscode.TextDocument;
	readonly notebook?: NotebookDocumentIdentity;
	readonly fileIdentity?: string;
	readonly identity: string;
	readonly active: boolean;
}

/** The active Notebook selection wins even while its former cell editor still has focus. */
export function currentSelection(editors: Editors, previous: Selection | undefined, api?: NotebookLanguageDocumentApi): Selection | undefined {
	const notebookEditor = editors.activeNotebookEditor;
	const active = notebookEditor
		? notebookEditor.selection.start < notebookEditor.notebook.cellCount ? notebookEditor.notebook.cellAt(notebookEditor.selection.start).document : undefined
		: editors.activeTextEditor?.document;
	const eligible = (document: vscode.TextDocument | undefined): Selection | undefined => {
		if (!document || document.isClosed || !['c', 'cpp'].includes(document.languageId)) { return undefined; }
		const file = document.uri.scheme === 'file';
		const notebook = file ? undefined : api?.describe(document);
		if (file) {
			if (!editors.visibleTextEditors.some(editor => editor.document === document)) { return undefined; }
		} else if (!notebook || !editors.visibleNotebookEditors.some(editor => !editor.notebook.isClosed &&
			editor.visibleRanges.some(range => editor.notebook.getCells(range).some(cell => cell.document === document)))) {
			return undefined;
		}
		// Retain a watcher on a visible orphaned model, but never start a service without a real file.
		const fileIdentity = file ? sourceFileIdentity(document) : undefined;
		const identity = JSON.stringify([document.uri.toString(), document.languageId, fileIdentity,
			notebook?.notebookInstance, notebook?.cellId, notebook?.baseDirectory, notebook?.contextGeneration]);
		return { document, notebook, fileIdentity, identity, active: document === active };
	};
	const target = eligible(active);
	const original = !target && previous && previous.document !== active ? eligible(previous.document) : undefined;
	return selectProgram(target, original, candidate => candidate.notebook?.notebookInstance === previous?.notebook?.notebookInstance
		&& candidate.notebook?.cellId === previous?.notebook?.cellId);
}

export type RefreshReason = 'check' | 'selection' | 'restart' | 'recovery';

export function watchSourceFile(workspace: Pick<typeof vscode.workspace, 'createFileSystemWatcher'>,
	pattern: vscode.RelativePattern, refresh: (reason?: RefreshReason) => void): vscode.Disposable[] {
	const watcher = workspace.createFileSystemWatcher(pattern);
	// A same-path delete and create may arrive as a single change. Recheck identity without forcing a restart on save.
	return [watcher, watcher.onDidChange(() => refresh()), watcher.onDidCreate(() => refresh('restart')), watcher.onDidDelete(() => refresh('restart'))];
}

/** Passive visibility events must never retry a repeatedly failing server. */
export class ProgramSelection {
	private selected: Selection | undefined;
	private unexpectedStops = 0;
	private startFailed = false;

	get previous(): Selection | undefined { return this.selected; }
	get document(): vscode.TextDocument | undefined { return this.selected?.document; }
	allowRecovery(): boolean { return ++this.unexpectedStops === 1; }
	failedStart(): void { this.startFailed = true; }

	update(next: Selection | undefined, reason: RefreshReason = 'check'): boolean {
		const same = this.document === next?.document && this.selected?.identity === next?.identity;
		const retry = reason === 'selection' && next?.active && this.unexpectedStops > 1;
		if (same && !this.startFailed && !retry && reason !== 'restart' && reason !== 'recovery') { return false; }
		if (!same || reason !== 'recovery') { this.unexpectedStops = 0; }
		this.selected = next;
		this.startFailed = false;
		return true;
	}
}
