/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import type * as vscode from 'vscode';
import * as path from 'path';
import { randomUUID } from 'crypto';

export interface NotebookLanguageDocument {
	readonly document: vscode.TextDocument;
	readonly notebookInstance: string;
	readonly cellId: string;
	readonly baseDirectory?: string;
	readonly contextGeneration: number;
}
export interface NotebookLanguageDocumentApi {
	describe(document: vscode.TextDocument): NotebookLanguageDocument | undefined;
	readonly onDidChange: vscode.Event<void>;
}

/** Read-only views of existing cell identities and already selected directories. */
export class NotebookLanguageDocuments {
	private readonly instances = new WeakMap<vscode.NotebookDocument, { id: string; generation: number; notifiedGeneration: number; fingerprint: string }>();
	constructor(private readonly notebooks: () => readonly vscode.NotebookDocument[],
		private readonly creationRoot: (notebook: vscode.NotebookDocument) => string | undefined,
		private readonly notify: () => void) { }
	private state(notebook: vscode.NotebookDocument) {
		const baseDirectory = notebook.uri.scheme === 'file' ? path.dirname(notebook.uri.fsPath) : this.creationRoot(notebook);
		const fingerprint = JSON.stringify([notebook.uri.toString(), baseDirectory, notebook.getCells().map(cell =>
			[cell.document.uri?.toString(), cell.kind, cell.document.languageId, cell.metadata.becoder?.id])]);
		let state = this.instances.get(notebook);
		if (!state) { state = { id: randomUUID(), generation: 0, notifiedGeneration: 0, fingerprint }; this.instances.set(notebook, state); }
		else if (fingerprint !== state.fingerprint) { state.fingerprint = fingerprint; state.generation++; }
		return { state, baseDirectory };
	}
	describe(document: vscode.TextDocument): NotebookLanguageDocument | undefined {
		if (document.isClosed || !['c', 'cpp'].includes(document.languageId)) { return undefined; }
		for (const notebook of this.notebooks()) {
			if (notebook.isClosed || notebook.notebookType !== 'becoder-notebook') { continue; }
			const cells = notebook.getCells();
			const cell = cells.find(cell => cell.document === document && cell.kind === 2);
			const id: unknown = cell?.metadata.becoder?.id;
			if (!cell || typeof id !== 'string' || !id || cells.filter(cell => cell.metadata.becoder?.id === id).length !== 1) { continue; }
			const { state, baseDirectory } = this.state(notebook);
			return Object.freeze({ document, notebookInstance: state.id, cellId: id, baseDirectory, contextGeneration: state.generation });
		}
		return undefined;
	}
	changed(notebook: vscode.NotebookDocument): void {
		if (notebook.notebookType !== 'becoder-notebook') { return; }
		const known = this.instances.has(notebook);
		const { state } = this.state(notebook);
		// An earlier TextDocument listener may already have observed the new context.
		if (!known || state.notifiedGeneration !== state.generation) {
			state.notifiedGeneration = state.generation;
			this.notify();
		}
	}
	closed(notebook: vscode.NotebookDocument): void { this.instances.delete(notebook); this.notify(); }
}
