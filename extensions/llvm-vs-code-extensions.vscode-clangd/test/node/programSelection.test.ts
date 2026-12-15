/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ManagedDocumentRegistry } from '../../src/managedDocuments';
import type * as vscode from 'vscode';
import type { NotebookLanguageDocumentApi } from '../../../becoder.notebook/src/languageDocuments';
import { CurrentProgram } from '../../src/currentProgram';
import { currentSelection, ProgramSelection, selectProgram, watchSourceFile, type RefreshReason } from '../../src/programSelection';

function model(scheme = 'file') {
	return { isClosed: false, languageId: 'cpp', version: 1, uri: { scheme, fsPath: __filename, toString: () => 'test:/program.cpp' } };
}

test('keeps only the visible previous program and does not elect another visible split', async () => {
	const a = model(), b = model();
	const editors = { activeTextEditor: { document: a } as { document: typeof a } | undefined, visibleTextEditors: [{ document: a }, { document: b }] };
	const programs = new ProgramSelection();
	const events: string[] = [];
	const service = new CurrentProgram<vscode.TextDocument, { stop(): Promise<void> }>(async () => {
		events.push('start');
		return { stop: async () => { events.push('stop'); } };
	});
	const refresh = async () => {
		const selected = currentSelection(editors as unknown as typeof vscode.window, programs.previous);
		if (programs.update(selected)) { service.select(programs.document); }
		await service.ready();
	};
	await refresh();
	for (const focus of ['statement', 'terminal', 'Beacon', 'CPH']) {
		editors.activeTextEditor = undefined;
		await refresh();
		assert.strictEqual(programs.document, a, focus);
		editors.activeTextEditor = { document: a };
		await refresh();
	}
	assert.deepStrictEqual(events, ['start']);
	editors.activeTextEditor = undefined;
	editors.visibleTextEditors = [{ document: b }];
	await refresh();
	assert.strictEqual(programs.document, undefined);
	assert.deepStrictEqual(events, ['start', 'stop']);
	editors.activeTextEditor = { document: b };
	await refresh();
	assert.strictEqual(programs.document, b);
	b.isClosed = true;
	await refresh();
	assert.strictEqual(programs.document, undefined);
	assert.strictEqual(selectProgram(b, a, () => true), b);
	await service.dispose();
});

test('Notebook visibility requires the original live cell and owner; selection wins over the former cell editor', () => {
	const a = model('vscode-notebook-cell'), b = model('vscode-notebook-cell');
	const cells = [{ document: a }, { document: b }];
	const notebook = { isClosed: false, cellCount: 2, cellAt: (index: number) => cells[index],
		getCells: ({ start, end }: { start: number; end: number }) => cells.slice(start, end) };
	const editor = { notebook, selection: { start: 1 }, visibleRanges: [{ start: 0, end: 2 }] };
	const editors = { activeNotebookEditor: editor as typeof editor | undefined, activeTextEditor: { document: a } as { document: typeof a } | undefined, visibleNotebookEditors: [editor] };
	let valid = true, contextGeneration = 1, notebookInstance = 'owner';
	const api = { describe: (document: unknown) => valid ? { notebookInstance, cellId: document === a ? 'a' : 'b', contextGeneration } : undefined } as unknown as NotebookLanguageDocumentApi;
	const first = currentSelection(editors as unknown as typeof vscode.window, undefined, api)!;
	const select = () => currentSelection(editors as unknown as typeof vscode.window, first, api);
	assert.strictEqual(first.document, b);
	editors.activeNotebookEditor = undefined;
	editors.activeTextEditor = undefined;
	b.version++;
	assert.strictEqual(select()?.identity, first.identity);
	contextGeneration++;
	assert.notStrictEqual(select()?.identity, first.identity);
	notebookInstance = 'replacement';
	assert.strictEqual(select(), undefined, 'a different Notebook must not inherit the old program');
	notebookInstance = 'owner';
	valid = false;
	assert.strictEqual(select(), undefined);
	valid = true;
	editor.visibleRanges = [{ start: 0, end: 1 }];
	assert.strictEqual(select(), undefined);
	editor.visibleRanges = [{ start: 0, end: 2 }];
	cells.splice(1, 1, { document: { ...b } });
	assert.strictEqual(select(), undefined);
});

test('same URI replacement changes lifetime; edits do not, explicit restart and recovery do', () => {
	const programs = new ProgramSelection();
	const a = model();
	const editor = { document: a };
	const editors = { activeTextEditor: editor, visibleTextEditors: [editor] } as unknown as typeof vscode.window;
	const selection = () => currentSelection(editors, programs.previous);
	assert.ok(programs.update(selection()));
	a.version++;
	assert.ok(!programs.update(selection()));
	editor.document = { ...a };
	assert.ok(programs.update(selection()));
	assert.ok(programs.update(selection(), 'restart'));
	assert.ok(programs.allowRecovery());
	assert.ok(programs.update(selection(), 'recovery'));
	assert.ok(!programs.allowRecovery());
	assert.ok(!programs.update(selection()), 'visibility and open events cannot trigger a second retry');
	assert.ok(!programs.update({ ...selection()!, active: false }, 'selection'), 'temporary focus is not a re-selection');
	assert.ok(programs.update(selection(), 'selection'));
	assert.ok(programs.allowRecovery());
});

test('coalesced change replaces the service only when the watched file identity changes', t => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-source-watch-'));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
	const file = path.join(directory, 'a.cpp');
	fs.writeFileSync(file, 'int a;');
	const document = { ...model(), uri: { scheme: 'file', fsPath: file, toString: () => pathToFileURL(file).toString() } };
	const editor = { document };
	const editors = { activeTextEditor: editor, visibleTextEditors: [editor] } as unknown as typeof vscode.window;
	const programs = new ProgramSelection();
	const registry = new ManagedDocumentRegistry();
	const refresh = (reason?: RefreshReason) => {
		const next = currentSelection(editors, programs.previous);
		if (!programs.update(next, reason)) { return; }
		registry.serverChanged();
		registry.select(next?.document, next?.notebook, next?.fileIdentity);
	};
	refresh();
	const source = programs.document!;
	const before = registry.capture(source)!;
	// Drive the production registration with the extension host's ignoreChangeEvents semantics.
	let change: (() => void) | undefined;
	const disposable = { dispose() {} };
	const workspace = {
		createFileSystemWatcher: (_pattern: vscode.GlobPattern, _ignoreCreate?: boolean, ignoreChange?: boolean) => ({
			onDidCreate: () => disposable, onDidDelete: () => disposable,
			onDidChange: (listener: () => void) => {
				if (!ignoreChange) { change = listener; }
				return { dispose() { change = undefined; } };
			},
			dispose() {}
		})
	} as unknown as Pick<typeof vscode.workspace, 'createFileSystemWatcher'>;
	const subscriptions = watchSourceFile(workspace, { pattern: 'a.cpp' } as vscode.RelativePattern, refresh);
	t.after(() => subscriptions.forEach(subscription => subscription.dispose()));
	fs.writeFileSync(file, 'int b;');
	document.version++;
	change?.();
	assert.strictEqual(registry.capture(source)?.serverGeneration, before.serverGeneration, 'an in-place save must not restart clangd');
	fs.renameSync(file, path.join(directory, 'old.cpp'));
	fs.writeFileSync(file, 'int b;');
	assert.strictEqual(registry.capture(source), undefined, 'the old service cannot use the replacement');
	change?.();
	const replaced = registry.capture(source);
	assert.ok(replaced, 'a coalesced Change alone must restore requests without a focus event');
	assert.notStrictEqual(replaced.fileIdentity, before.fileIdentity);
	assert.strictEqual(replaced.serverGeneration, before.serverGeneration + 1);
	change?.();
	assert.ok(registry.isCurrent(replaced), 'duplicate Change must not replace the new service');
	subscriptions.forEach(subscription => subscription.dispose());
	assert.strictEqual(change, undefined, 'a retired watcher no longer dispatches changes');
});
