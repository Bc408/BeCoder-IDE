/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as vscode from 'vscode';
import { verifyCurrentEdits } from './currentEdits';
import { execFileSync } from 'node:child_process';

async function eventually<T>(request: () => Thenable<T | undefined>, matches: (value: T) => boolean): Promise<T> {
	const end = Date.now() + 20000;
	let last: T | undefined;
	do {
		last = await request();
		if (last !== undefined && matches(last)) { return last; }
		await new Promise(resolve => setTimeout(resolve, 100));
	} while (Date.now() < end);
	throw new Error(`Native provider did not reach expected result: ${JSON.stringify(last)}`);
}

async function nativeUndo(document: vscode.TextDocument): Promise<void> {
	console.log(`NATIVE undo begin ${document.uri.toString()} version=${document.version} active=${vscode.window.activeTextEditor?.document.uri.toString()}`);
	await eventually(() => Promise.resolve(vscode.window.state.focused), focused => focused);
	await vscode.window.showTextDocument(document, { preserveFocus: false });
	assert.strictEqual(vscode.window.activeTextEditor?.document, document);
	await vscode.commands.executeCommand('undo');
	console.log(`NATIVE undo returned version=${document.version} text=${JSON.stringify(document.getText())}`);
}

export async function run(): Promise<void> {
	const changes = vscode.workspace.onDidChangeTextDocument(event => console.log(`NATIVE change ${event.document.uri.toString()} version=${event.document.version} reason=${event.reason} changes=${event.contentChanges.length}`));
	try {
		await runScenarios();
	} catch (error) {
		const detail = error instanceof Error ? error.stack : String(error);
		console.error(`NATIVE FAILURE ${detail}`);
		fs.writeFileSync(path.join(process.env['BECODER_NATIVE_FIXTURE']!, 'failure.txt'), detail ?? 'Unknown error');
		if (process.env['BECODER_NATIVE_INSPECT']) { await new Promise(resolve => setTimeout(resolve, 45000)); }
		throw error;
	} finally { changes.dispose(); }
}

async function runScenarios(): Promise<void> {
	const root = process.env['BECODER_NATIVE_FIXTURE']!;
	const extension = vscode.extensions.getExtension('llvm-vs-code-extensions.vscode-clangd')!;
	await extension.activate();
	await eventually(() => Promise.resolve(vscode.window.state.focused), focused => focused);
	assert.strictEqual(process.env['VSCODE_PORTABLE']?.toLowerCase(), process.env['BECODER_NATIVE_STORAGE']?.toLowerCase(), 'Actual packaged data root must be the owned application copy');
	console.log(`NATIVE extension=${extension.extensionPath}`);
	{
		const uri = vscode.Uri.file(path.join(root, 'language.cpp'));
		fs.writeFileSync(uri.fsPath, '#ifdef __cplusplus\nint cppMode;\n#else\nint cMode;\n#endif\n');
		let document = await vscode.workspace.openTextDocument(uri);
		document = await vscode.languages.setTextDocumentLanguage(document, 'plaintext');
		await vscode.window.showTextDocument(document);
		for (const [language, name] of [['cpp', 'cppMode'], ['c', 'cMode'], ['cpp', 'cppMode']] as const) {
			document = await vscode.languages.setTextDocumentLanguage(document, language);
			assert.strictEqual(vscode.window.activeTextEditor?.document, document);
			await eventually(() => vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', document.uri),
				items => items.some(item => item.name === name));
		}
		console.log('NATIVE PASS changing the current file language refreshes semantics without changing focus');
	}
	await verifyCurrentEdits(await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(root, 'a.cpp'))));
	for (const name of process.env['BECODER_BACKGROUND_SYMBOLS_PROBE'] ? [] : ['a.cpp', 'b.cpp', 'a.cpp']) {
		const document = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(root, name)));
		await vscode.window.showTextDocument(document);
		const symbols = await eventually(
			() => vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', document.uri),
			items => items.some(item => item.name.startsWith('solve(')));
		const solve = symbols.find(item => item.name.startsWith('solve('))!;
		assert.ok(solve.name.includes('int'));
		const call = document.positionAt(document.getText().lastIndexOf('solve('));
		const definitions = await eventually(
			() => vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>('vscode.executeDefinitionProvider', document.uri, call),
			items => items.length > 0);
		for (const item of definitions) { assert.strictEqual(('uri' in item ? item.uri : item.targetUri).toString(), document.uri.toString()); }
		const before = document.getText();
		const edits = await vscode.commands.executeCommand<vscode.WorkspaceEdit>('vscode.executeDocumentRenameProvider', document.uri, call, 'answer');
		assert.ok(edits && edits.size > 0);
		for (const [uri] of edits.entries()) { assert.strictEqual(uri.toString(), document.uri.toString()); }
		assert.ok(await vscode.workspace.applyEdit(edits));
		assert.ok(document.getText().includes('answer('));
		await nativeUndo(document);
		await eventually(() => Promise.resolve(document.getText()), text => text === before);
		const refs = await vscode.commands.executeCommand<vscode.Location[]>('vscode.executeReferenceProvider', document.uri, call);
		assert.strictEqual(refs?.length, 2);
		assert.ok(refs.every(item => item.uri.toString() === document.uri.toString() && document.getText(item.range) === 'solve'));
		console.log(`NATIVE PASS ${name}: symbols, exact navigation, rename, native undo`);
	}
	if (!process.env['BECODER_BACKGROUND_SYMBOLS_PROBE']) {
		const document = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(root, 'features.cpp')));
		await vscode.window.showTextDocument(document);
		const position = (token: string, offset = 0) => document.positionAt(document.getText().lastIndexOf(token) + offset);
		const hover = await eventually(() => vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', document.uri, position('solve(local')), items => items.length > 0);
		assert.match(hover.flatMap(item => item.contents).map(item => typeof item === 'string' ? item : item.value).join('\n'), /Overloaded contest helper/);
		await eventually(() => vscode.commands.executeCommand<vscode.SignatureHelp>('vscode.executeSignatureHelpProvider', document.uri, position('solve(local', 'solve('.length), '('), item => item.signatures.length >= 2);
		const signature = await eventually(() => vscode.commands.executeCommand<vscode.SignatureHelp>('vscode.executeSignatureHelpProvider', document.uri, position('solve(local.visibleMember,', 'solve(local.visibleMember,'.length), ','), item => item.signatures.some(signature => signature.label.includes('count')));
		assert.strictEqual(signature.activeParameter, 1);
		for (const [token, offset, expected, trigger] of [['local.visibleMember', 6, 'visibleMember', '.'], ['values.size', 7, 'size', '.'], ['visible.h', 3, 'visible.h', undefined]] as const) {
			const completion = await eventually(() => vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', document.uri, position(token, offset), trigger, 50), item => item.items.some(candidate => (typeof candidate.label === 'string' ? candidate.label : candidate.label.label).includes(expected)));
			assert.ok(completion.items.every(item => !item.additionalTextEdits?.length), 'Initial and resolved completion never auto-includes');
			assert.ok(!completion.items.some(item => /memberA|memberB/.test(typeof item.label === 'string' ? item.label : item.label.label)));
		}
		for (const [token, expected] of [['headerValue()', /[\\/]visible\.h$/], ['vector<int>', /[\\/]bits[\\/]stl_vector\.h$/]] as const) {
			const locations = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>('vscode.executeDefinitionProvider', document.uri, position(token));
			assert.ok(locations?.some(item => expected.test(('uri' in item ? item.uri : item.targetUri).fsPath)), `${token}: ${JSON.stringify(locations)}`);
		}
		const before = document.getText();
		const format = await vscode.commands.executeCommand<vscode.TextEdit[]>('vscode.executeFormatDocumentProvider', document.uri, { tabSize: 2, insertSpaces: true });
		assert.ok(format?.length, 'Actual formatting returns edits for the current document');
		const edit = new vscode.WorkspaceEdit(); edit.set(document.uri, format);
		assert.ok(await vscode.workspace.applyEdit(edit));
		await nativeUndo(document); await eventually(() => Promise.resolve(document.getText()), text => text === before);
		console.log('NATIVE PASS documented hover, overload/active parameter, members, standard library, manual header completion, visible headers, formatting and native undo');
	}
	if (!process.env['BECODER_BACKGROUND_SYMBOLS_PROBE']) {
		const uri = vscode.Uri.file(path.join(root, 'orphan.cpp'));
		const original = 'int solve(int n) { return n + 1; }\nint main() { return solve(1); }\n';
		fs.writeFileSync(uri.fsPath, original);
		const document = await vscode.workspace.openTextDocument(uri);
		await vscode.window.showTextDocument(document);
		const dirty = new vscode.WorkspaceEdit(); dirty.insert(uri, new vscode.Position(0, 0), '// dirty\n');
		assert.ok(await vscode.workspace.applyEdit(dirty));
		const before = document.getText(), expression = before.indexOf('n + 1');
		const actions = await eventually(() => vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', uri, new vscode.Range(document.positionAt(expression), document.positionAt(expression + 5))), items => items.some(item => /swap.*operand/i.test(item.title)));
		const action = actions.find(item => /swap.*operand/i.test(item.title))!;
		fs.unlinkSync(uri.fsPath);
		assert.ok(document.isDirty && !document.isClosed);
		await assert.rejects(Promise.resolve(vscode.commands.executeCommand(action.command!.command, ...(action.command!.arguments ?? []))));
		assert.strictEqual(document.getText(), before, 'Deleting an open dirty source invalidates already prepared edits');
		fs.writeFileSync(uri.fsPath, original);
		await eventually(() => vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', uri), items => items.some(item => item.name.startsWith('solve(')));
		await assert.rejects(Promise.resolve(vscode.commands.executeCommand(action.command!.command, ...(action.command!.arguments ?? []))));
		console.log('NATIVE PASS deleted dirty source and same-path recreation reject old actions');
	}
	const configuration = vscode.workspace.getConfiguration('becoder.runner');
	for (const language of ['c', 'cpp'] as const) {
		const flagsKey = `${language}Flags`, standardKey = language === 'c' ? 'cStandard' : 'cppStandard';
		const flags = configuration.inspect(flagsKey)?.globalValue, standard = configuration.inspect(standardKey)?.globalValue;
		const document = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(root, `config.${language}`)));
		await vscode.window.showTextDocument(document);
		const symbols = () => vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', document.uri);
		try {
			for (const [options, selectedStandard, expected, absent] of [
				[['-DDEBUG', '-UDEBUG', '-O2', '-O0'], language === 'c' ? 'c11' : 'c++17', ['debugOff', 'unoptimized', 'olderStandard'], ['debugOn', 'optimized', 'newerStandard']],
				[['-UDEBUG', '-DDEBUG', '-O0', '-O2'], language === 'c' ? 'c17' : 'c++20', ['debugOn', 'optimized', 'newerStandard'], ['debugOff', 'unoptimized', 'olderStandard']],
				[[], language === 'c' ? 'c17' : 'c++20', ['debugOff', 'unoptimized', 'newerStandard'], ['debugOn', 'optimized', 'olderStandard']]
			] as const) {
				await configuration.update(flagsKey, [...options], vscode.ConfigurationTarget.Global);
				await configuration.update(standardKey, selectedStandard, vscode.ConfigurationTarget.Global);
				const result = await eventually(symbols, items => expected.every(name => items.some(item => item.name === name)));
				assert.ok(absent.every(name => !result.some(item => item.name === name)));
			}
			await configuration.update(flagsKey, ['-Iother'], vscode.ConfigurationTarget.Global);
			await eventually(async () => (await symbols()) ?? [], items => items.length === 0);
			await configuration.update(flagsKey, ['-DDEBUG'], vscode.ConfigurationTarget.Global);
			await eventually(symbols, items => items.some(item => item.name === 'debugOn'));
			console.log(`NATIVE PASS ${language}: actual standard, ordered macros/optimization, empty flags and invalid-setting recovery`);
		} finally {
			await configuration.update(flagsKey, flags, vscode.ConfigurationTarget.Global);
			await configuration.update(standardKey, standard, vscode.ConfigurationTarget.Global);
		}
	}
	if (process.platform === 'win32' && !process.env['BECODER_BACKGROUND_SYMBOLS_PROBE']) {
		const document = vscode.window.activeTextEditor!.document;
		const ready = () => vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', document.uri);
		await eventually(ready, items => items.some(item => item.name.startsWith('main(')));
		const children = () => JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process -Filter "ParentProcessId = ${process.pid} AND Name = 'clangd.exe'" | Select-Object -ExpandProperty ProcessId) | ConvertTo-Json -Compress`], { windowsHide: true, encoding: 'utf8' }).trim() || '[]') as number | number[];
		const before = children();
		const pids = Array.isArray(before) ? before : [before];
		assert.strictEqual(pids.length, 1, 'Exactly one owned language process before crash');
		const column = vscode.window.activeTextEditor!.viewColumn;
		const panel = vscode.window.createWebviewPanel('becoder.clangd.test.focus', 'Focus fixture', vscode.ViewColumn.Beside, {});
		try {
			await eventually(() => Promise.resolve(panel.active && !vscode.window.activeTextEditor &&
				vscode.window.visibleTextEditors.some(editor => editor.document === document)), Boolean);
			await eventually(ready, items => items.some(item => item.name.startsWith('main(')));
			assert.deepStrictEqual(children(), before, 'A visible source keeps its PID while a non-code panel has focus');
			await vscode.window.showTextDocument(document, { viewColumn: column });
			await eventually(ready, items => items.some(item => item.name.startsWith('main(')));
			assert.deepStrictEqual(children(), before, 'Returning to the source must reuse the same PID');
			panel.reveal();
			await eventually(() => Promise.resolve(panel.active && !vscode.window.activeTextEditor), Boolean);
			const text = await vscode.workspace.openTextDocument({ language: 'plaintext' });
			await vscode.window.showTextDocument(text, { viewColumn: column, preserveFocus: true });
			await eventually(() => Promise.resolve(children()), value => Array.isArray(value) && value.length === 0);
			assert.ok(panel.active, 'Hiding the source releases clangd without another active code editor');
			console.log('NATIVE PASS visible source retained PID', before, 'then released while hidden');
		} finally { panel.dispose(); }
		await vscode.window.showTextDocument(document, { viewColumn: column });
		await eventually(ready, items => items.some(item => item.name.startsWith('main(')));
		const restarted = children();
		const activePids = Array.isArray(restarted) ? restarted : [restarted];
		assert.strictEqual(activePids.length, 1);
		process.kill(activePids[0]);
		await eventually(ready, items => items.some(item => item.name.startsWith('main(')));
		const after = children();
		assert.notDeepStrictEqual(after, restarted, 'Unexpected server closure must recover a fresh process');
		console.log('NATIVE PASS unexpected clangd exit recovers current program');
	}
	const notebook = await vscode.workspace.openNotebookDocument(vscode.Uri.file(path.join(root, 'programs.bcnb')));
	for (const index of [1, 2, 1]) {
		await vscode.window.showNotebookDocument(notebook, { selections: [new vscode.NotebookRange(index, index + 1)] });
		await vscode.commands.executeCommand('notebook.cell.edit');
		const cell = notebook.cellAt(index), document = cell.document;
		const symbols = await eventually(
			() => vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', document.uri),
			items => items.some(item => item.name.startsWith('solve(')));
		assert.ok(symbols.find(item => item.name.startsWith('solve('))!.name.includes('int'));
		if (process.env['BECODER_BACKGROUND_SYMBOLS_PROBE']) {
			const background = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', notebook.cellAt(2).document.uri);
			console.log(`NATIVE background-cell-symbols=${JSON.stringify(background?.map(item => item.name))}`);
			const foreground = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', document.uri);
			console.log(`NATIVE foreground-cell-symbols=${JSON.stringify(foreground?.map(item => item.name))}`);
			assert.ok(background?.some(item => item.name.startsWith('solve(')), 'Opened sibling cell symbols must remain available to native Notebook outline without stealing current service');
			return;
		}
		const call = document.positionAt(document.getText().lastIndexOf('solve('));
		const definitions = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>('vscode.executeDefinitionProvider', document.uri, call);
		assert.ok(definitions?.length);
		for (const item of definitions) { assert.strictEqual(('uri' in item ? item.uri : item.targetUri).toString(), document.uri.toString()); }
		const before = document.getText(), sibling = notebook.cellAt(index === 1 ? 2 : 1).document, siblingBefore = sibling.getText();
		const edits = await vscode.commands.executeCommand<vscode.WorkspaceEdit>('vscode.executeDocumentRenameProvider', document.uri, call, 'answer');
		assert.ok(edits && edits.size > 0);
		for (const [uri] of edits.entries()) { assert.strictEqual(uri.toString(), document.uri.toString()); }
		assert.ok(await vscode.workspace.applyEdit(edits));
		assert.ok(document.getText().includes('answer('));
		assert.strictEqual(sibling.getText(), siblingBefore);
		await nativeUndo(document);
		await eventually(() => Promise.resolve(document.getText()), text => text === before);
		assert.strictEqual(sibling.getText(), siblingBefore);
		assert.ok(!vscode.window.visibleTextEditors.some(editor => editor.document.uri.fsPath.includes('program-')));
		console.log(`NATIVE PASS cell ${index}: symbols, real-cell navigation, rename and native undo; sibling unchanged`);
	}
	for (const index of [2, 1]) {
		await vscode.window.showNotebookDocument(notebook, { selections: [new vscode.NotebookRange(index, index + 1)] });
		await eventually(() => vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', notebook.cellAt(index).document.uri), items => items.some(item => item.name.startsWith('solve(')));
	}
	console.log('NATIVE PASS Notebook selection changes current program without entering cell edit mode');
	const cellDocument = notebook.cellAt(1).document;
	const sourceBefore = cellDocument.getText();
	const expression = sourceBefore.indexOf('n + global');
	const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', cellDocument.uri,
		new vscode.Range(cellDocument.positionAt(expression), cellDocument.positionAt(expression + 'n + global'.length)));
	console.log(`NATIVE actions=${JSON.stringify(actions?.map(item => ({ title: item.title, command: item.command, disabled: item.disabled })))}`);
	const swap = actions?.find(item => /swap.*operand/i.test(item.title));
	assert.ok(swap?.command, 'Actual clangd SwapBinaryOperands must be available');
	await vscode.commands.executeCommand(swap.command.command, ...(swap.command.arguments ?? []));
	await eventually(() => Promise.resolve(cellDocument.getText()), text => text.includes('global + n'));
	await nativeUndo(cellDocument);
	await eventually(() => Promise.resolve(cellDocument.getText()), text => text === sourceBefore);
	console.log('NATIVE PASS actual server command, validated current-cell transaction and native undo');
	const errorEdit = new vscode.WorkspaceEdit();
	errorEdit.insert(cellDocument.uri, new vscode.Position(0, 0), 'int broken = not_declared;\n');
	assert.ok(await vscode.workspace.applyEdit(errorEdit));
	await eventually(() => Promise.resolve(vscode.languages.getDiagnostics(cellDocument.uri)), diagnostics => diagnostics.some(item => item.source === 'BeCoder GCC' && item.message.includes('not_declared')));
	assert.ok(!vscode.languages.getDiagnostics(notebook.cellAt(2).document.uri).some(item => item.message.includes('not_declared')));
	await nativeUndo(cellDocument);
	await eventually(() => Promise.resolve(vscode.languages.getDiagnostics(cellDocument.uri)), diagnostics => diagnostics.length === 0);
	console.log('NATIVE PASS GCC cell error maps to real cell, sibling remains clean and correction clears error');
	const backgroundSymbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', notebook.cellAt(2).document.uri);
	console.log(`NATIVE background-cell-symbols=${JSON.stringify(backgroundSymbols?.map(item => item.name))}`);
	const currentSymbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', cellDocument.uri);
	console.log(`NATIVE current-cell-symbols-after-background=${JSON.stringify(currentSymbols?.map(item => item.name))}`);
	assert.ok(!backgroundSymbols?.length, 'A background request must not acquire the current service');
	assert.ok(currentSymbols?.some(item => item.name.startsWith('solve(')), 'Current-cell symbols survive a background request');
	assert.strictEqual(notebook.cellAt(0).document.getText(), '# Independent programs');
	assert.strictEqual(notebook.cellCount, 4, 'Native Markdown, program and input cells remain intact');
	const firstError = new vscode.WorkspaceEdit(); firstError.insert(cellDocument.uri, new vscode.Position(0, 0), 'int persistent = error_in_first_notebook;\n');
	assert.ok(await vscode.workspace.applyEdit(firstError));
	await eventually(() => Promise.resolve(vscode.languages.getDiagnostics(cellDocument.uri)), items => items.some(item => item.message.includes('error_in_first_notebook')));
	const data = new vscode.NotebookData([new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'int x = error_in_second_notebook;', 'cpp')]);
	const other = await vscode.workspace.openNotebookDocument('becoder-notebook', data);
	await vscode.window.showNotebookDocument(other, { selections: [new vscode.NotebookRange(0, 1)] });
	await eventually(() => Promise.resolve(vscode.languages.getDiagnostics(other.cellAt(0).document.uri)), items => items.some(item => item.message.includes('error_in_second_notebook')));
	const structure = new vscode.WorkspaceEdit(); structure.set(other.uri, [vscode.NotebookEdit.insertCells(1, [new vscode.NotebookCellData(vscode.NotebookCellKind.Markup, '# Other note', 'markdown')])]);
	assert.ok(await vscode.workspace.applyEdit(structure));
	await eventually(() => Promise.resolve(vscode.languages.getDiagnostics(other.cellAt(0).document.uri)), items => items.some(item => item.message.includes('error_in_second_notebook')));
	assert.ok(vscode.languages.getDiagnostics(cellDocument.uri).some(item => item.message.includes('error_in_first_notebook')), 'Changing another notebook does not erase this notebook diagnostic');
	await vscode.window.showNotebookDocument(notebook, { selections: [new vscode.NotebookRange(2, 3)] });
	const siblingError = new vscode.WorkspaceEdit(); siblingError.insert(notebook.cellAt(2).document.uri, new vscode.Position(0, 0), 'int sibling = error_in_selected_container;\n');
	assert.ok(await vscode.workspace.applyEdit(siblingError));
	await eventually(() => Promise.resolve(vscode.languages.getDiagnostics(notebook.cellAt(2).document.uri)), items => items.some(item => item.message.includes('error_in_selected_container')));
	const flags = configuration.inspect<string[]>('cppFlags')?.globalValue;
	try {
		await configuration.update('cppFlags', [...(configuration.get<string[]>('cppFlags') ?? []), '-DCONTAINER_CHECK'], vscode.ConfigurationTarget.Global);
		await eventually(() => Promise.resolve(vscode.languages.getDiagnostics(notebook.cellAt(2).document.uri)), items => items.some(item => item.message.includes('error_in_selected_container')));
	} finally { await configuration.update('cppFlags', flags, vscode.ConfigurationTarget.Global); }
	console.log('NATIVE PASS GCC current Notebook container selection and diagnostics surviving unrelated notebook structure edits');

}
