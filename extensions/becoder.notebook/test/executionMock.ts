/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const disposable = () => ({ dispose() { } });
export class EventEmitter<T> {
	private readonly listeners = new Set<(value: T) => void>();
	readonly event = (listener: (value: T) => void) => { this.listeners.add(listener); return { dispose: () => this.listeners.delete(listener) }; };
	fire(value: T): void { this.listeners.forEach(listener => listener(value)); }
	dispose(): void { this.listeners.clear(); }
}
export const state: { controller?: any; changed?: (event: any) => void; closed?: (document: any) => void; runner?: any; collect?: boolean; executions: { cell: any; starts: (number | undefined)[]; ends: [boolean | undefined, number | undefined][] }[]; cancellations: Map<string, () => void>; commands: Map<string, (...args: any[]) => unknown> } = { commands: new Map(), cancellations: new Map(), executions: [] };
export const notices: string[] = [];
const notebookChanges = new EventEmitter<any>();
const notebookCloses = new EventEmitter<any>();
state.changed = event => notebookChanges.fire(event);
state.closed = document => notebookCloses.fire(document);
export const NotebookCellKind = { Markup: 1, Code: 2 };
export const NotebookControllerAffinity = { Preferred: 2 };
export const workspace = {
	isTrusted: true, notebookDocuments: [] as any[],
	textDocuments: [] as any[],
	registerNotebookSerializer: disposable, onDidOpenNotebookDocument: disposable,
	onDidCloseNotebookDocument: notebookCloses.event,
	onDidChangeNotebookDocument: notebookChanges.event,
	getWorkspaceFolder: () => undefined,
	createFileSystemWatcher: () => ({ ...disposable(), onDidCreate: disposable, onDidDelete: disposable })
};
export const window = { activeTextEditor: undefined, showWarningMessage: (message: string) => { notices.push(message); return Promise.resolve(); }, showInformationMessage: (message: string) => { notices.push(message); return Promise.resolve(); }, onDidChangeActiveTextEditor: disposable };
export const languages = { registerDocumentPasteEditProvider: disposable };
export const commands = {
	registerCommand: (id: string, handler: (...args: any[]) => unknown) => { state.commands.set(id, handler); return disposable(); },
	executeCommand: async (id: string, operation?: string) => {
		return id === '_becoder.notebook.resource' ? 'resource' : id === '_becoder.beacon.context' ? state.collect && operation === 'beginActivity' ? 'activity' : undefined : true;
	}
};
export const extensions = { getExtension: () => ({ activate: async () => state.runner }) };
export const notebooks = {
	createNotebookController: () => state.controller = {
		...disposable(), updateNotebookAffinity() { }, createNotebookCellExecution: (cell: any) => {
			const key = cell.document.uri.toString();
			if (state.executions.some(entry => entry.cell.document.uri.toString() === key && !entry.ends.length)) { throw new Error('Duplicate cell execution'); }
			const entry = { cell, starts: [] as (number | undefined)[], ends: [] as [boolean | undefined, number | undefined][] };
			state.executions.push(entry);
			return {
				start(time?: number) { entry.starts.push(time); },
				end(success?: boolean, time?: number) { entry.ends.push([success, time]); state.cancellations.delete(key); },
				token: { onCancellationRequested: (callback: () => void) => { state.cancellations.set(key, callback); return { dispose() { state.cancellations.delete(key); } }; } },
				replaceOutput: async (outputs: unknown[]) => { cell.outputs = [...outputs]; },
				replaceOutputItems: async (items: unknown[], output: NotebookCellOutput) => { output.items = [...items]; },
				appendOutput: async (output: NotebookCellOutput) => { cell.outputs.push(output); },
				appendOutputItems: async (items: unknown | unknown[], output: NotebookCellOutput) => { output.items.push(...(Array.isArray(items) ? items : [items])); }
			};
		}
	}
};
export class NotebookCellOutput { constructor(public items: unknown[], public metadata?: unknown) { } }
export const NotebookCellOutputItem = { text: (text: string, mime = 'text/plain') => ({ data: new TextEncoder().encode(text), mime }) };
export const l10n = { t: (message: string, ...args: unknown[]) => message.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)])) };
export const DocumentDropOrPasteEditKind = { Empty: { append: () => ({}) } };
export class NotebookData { constructor(public cells: unknown[]) { } }
export class NotebookCellData { constructor(public kind: number, public value: string, public languageId: string) { } }
export class NotebookRange { constructor(public start: number, public end: number) { } }
export class WorkspaceEdit { set() { throw new Error('Unexpected document mutation'); } }
export const NotebookEdit = { updateCellMetadata: () => { throw new Error('Unexpected cell metadata mutation'); }, replaceCells: () => { throw new Error('Unexpected cell mutation'); } };
export const Uri = { file: () => { throw new Error('Unexpected file open'); }, parse: () => { throw new Error('Unexpected URI resolution'); } };
export class DocumentPasteEdit { constructor() { throw new Error('Unexpected paste'); } }
