/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { ImportController, type ImportDestination, type ImportPresentation } from './importController';
import { ImportResult, ProblemStore } from './problemStore';
import { JudgeView } from './judgeView';
import { fillTemplate, problemFileStem, problemDisplayName } from './importPreferences';
import { CphSampleProblem } from './problem';
import { acquireWorkspaceLease } from './workspaceLease';
import { BrowserImports } from './browserImport';

export const importProblemCommand = '_becoder.cph.importProblem';

/** Current-window entry point. No listener, protocol handler or external browser receiver. */
export function activate(context: vscode.ExtensionContext) {
	const imported = new vscode.EventEmitter<ImportResult>();
	context.subscriptions.push(imported);
	const judgeView = new JudgeView(context);
	let preciseImport = false;
	context.subscriptions.push(judgeView, vscode.window.registerWebviewViewProvider(JudgeView.id, judgeView, { webviewOptions: { retainContextWhenHidden: vscode.workspace.getConfiguration('becoder.cph').get('general.retainWebviewContext', false) } }));
	const showAssociated = async (editor: vscode.TextEditor | undefined) => {
		if (!vscode.workspace.isTrusted || controller.isBusy || preciseImport) { return; }
		try {
			if (!editor || editor.document.uri.scheme !== 'file' || !['c', 'cpp'].includes(editor.document.languageId)) {
				return;
			}
			await judgeView.openAssociated(editor.document.uri.fsPath);
		}
		catch (error) { await vscode.window.showErrorMessage(String(error)); }
	};
	context.subscriptions.push(vscode.workspace.onDidChangeTextDocument(event => { void judgeView.refreshSource(event.document.uri.fsPath); }));
	context.subscriptions.push(vscode.commands.registerCommand('becoder.cph.openCurrent', async () => {
		const active = vscode.window.activeTextEditor?.document;
		const document = active?.uri.scheme === 'file' && ['c', 'cpp'].includes(active.languageId) ? active
			: judgeView.associatedSource ? await vscode.workspace.openTextDocument(vscode.Uri.file(judgeView.associatedSource)) : undefined;
		if (!document || document.uri.scheme !== 'file' || !['c', 'cpp'].includes(document.languageId)) {
			await vscode.window.showInformationMessage(vscode.l10n.t('Open a C or C++ source file first.'));
			return;
		}
		if (!vscode.workspace.isTrusted) { return; }
		await new ProblemStore(path.dirname(document.uri.fsPath)).createLocal(document.uri.fsPath);
		await judgeView.openSource(document.uri.fsPath);
	}));
	context.subscriptions.push(vscode.commands.registerCommand('becoder.cph.runTestCases', async () => {
		const document = vscode.window.activeTextEditor?.document;
		if (!document || document.uri.scheme !== 'file' || !['c', 'cpp'].includes(document.languageId)) {
			await vscode.window.showInformationMessage(vscode.l10n.t('Open a C or C++ source file first.'));
			return;
		}
		if (!vscode.workspace.isTrusted) { throw new Error(vscode.l10n.t('Trust this workspace before running samples.')); }
		const store = new ProblemStore(path.dirname(document.uri.fsPath));
		if (!store.load(document.uri.fsPath)) { await store.createLocal(document.uri.fsPath); }
		await judgeView.runSource(document.uri.fsPath);
	}));
	const workspaceFolders = () => (vscode.workspace.isTrusted ? vscode.workspace.workspaceFolders ?? [] : []).filter(folder => folder.uri.scheme === 'file').map(folder => folder.uri.fsPath);
	const selectFolder = async (folders: readonly string[]) => (await vscode.window.showQuickPick(folders.map(folder => ({ label: path.basename(folder), description: folder, folder })), {
		placeHolder: vscode.l10n.t('Choose a workspace folder for this problem')
	}))?.folder;
	const requestWorkspace = async () => {
		const open = vscode.l10n.t('Open Folder');
		if (await vscode.window.showInformationMessage(vscode.l10n.t('Open a folder before importing a problem.'), open) === open) {
			await vscode.commands.executeCommand('workbench.action.files.openFolder');
		}
	};
	const browserImports = new BrowserImports({ workspaceFolders, selectFolder, requestWorkspace, assertAvailable: () => {
		if (!vscode.workspace.isTrusted) { throw new Error(vscode.l10n.t('Trust this workspace before importing a problem.')); }
		if (preciseImport || controller.isBusy || judgeView.isBusy) { throw new Error(vscode.l10n.t('CPH is busy. Stop the current request first.')); }
		if (judgeView.hasUnsavedEdits) { throw new Error(vscode.l10n.t('Save the edited samples before opening another problem.')); }
	} });
	context.subscriptions.push(browserImports);
	const importError = (error: unknown): unknown => {
		if (error instanceof Error) {
			const code = (error as { code?: string }).code;
			if (code === 'busy') { error.message = vscode.l10n.t('Another problem import or sample save is active in this workspace.'); }
			else if (code === 'changed') { error.message = error.message === 'The browser import is no longer available.' ? vscode.l10n.t('The browser import is no longer available.') : vscode.l10n.t('The selected workspace changed.'); }
			else if (code === 'unsafe-path') { error.message = vscode.l10n.t('The selected workspace is unavailable or redirected. Reopen its original folder before importing.'); }
			else if (code === 'invalid-data') { error.message = vscode.l10n.t('Invalid problem import request.'); }
		}
		return error;
	};
	const controller = new ImportController({
		workspaceFolders, selectFolder, requestWorkspace,
		claimBrowserImport: requestId => browserImports.claim(requestId),
		resolveDestination: async (folder, problem, destination, signal, assertCurrent) => {
			const oj = vscode.extensions.getExtension<{ resolveImportTarget(url: string, json: string, root: string, settings: unknown, signal: AbortSignal, assertCurrent: () => void): ImportDestination | undefined }>('becoder.oj-connect');
			if (!oj || !destination.settings) { throw new Error(vscode.l10n.t('The problem import destination is no longer available.')); }
			const api = await oj.activate();
			assertCurrent(); signal.throwIfAborted();
			const resolved = api.resolveImportTarget(problem.url, JSON.stringify(problem), folder, destination.settings, signal, assertCurrent);
			if (!resolved) { throw new Error(vscode.l10n.t('The problem import destination is no longer available.')); }
			return resolved;
		},
		sourcePreferences: async (problem, folder, forcedLanguage) => {
			const configuration = vscode.workspace.getConfiguration('becoder.cph', vscode.Uri.file(folder));
			let language = configuration.get<string>('general.defaultLanguage', 'cpp');
			const useTemplate = language !== 'none';
			language = forcedLanguage ?? language;
			if (language === 'none') {
				language = await vscode.window.showQuickPick(['cpp', 'c'], { placeHolder: vscode.l10n.t('Choose the source language') }) ?? '';
				if (!language) { return undefined; }
			}
			if (language !== 'cpp' && language !== 'c') { throw new Error(vscode.l10n.t('Only C and C++ are supported.')); }
			const template = configuration.get<string>('general.defaultLanguageTemplateFileLocation', '');
			return { language, contents: '', stem: problemFileStem(problem, (key, fallback) => configuration.get(key, fallback)),
				name: problemDisplayName(problem, configuration.get('general.includeProblemIndex', false)),
				initialize: stored => {
					if (!useTemplate || !template) { return ''; }
					const filename = path.resolve(folder, template);
					if (!fs.existsSync(filename)) {
						void vscode.window.showErrorMessage(vscode.l10n.t('Template file does not exist: {0}', filename));
						return '';
					}
					const stat = fs.statSync(filename);
					if (!stat.isFile() || stat.size > 8 * 1024 * 1024) { throw new Error(vscode.l10n.t('Invalid template file.')); }
					const contents = fs.readFileSync(filename, 'utf8');
					return configuration.get('general.doTemplateFileVariableReplacement', false) ? fillTemplate(contents, stored) : contents;
				} };
		},
		confirmReplacement: async problem => {
			const replace = vscode.l10n.t('Replace Samples');
			return await vscode.window.showWarningMessage(
				vscode.l10n.t('This problem already exists. Replace its samples? Your source code will be kept.'),
				{ modal: true, detail: problem.srcPath }, replace
			) === replace;
		},
		showProblem: async (result, signal, presentation) => {
			signal.throwIfAborted();
			const source = vscode.Uri.file(result.problem.srcPath);
			const document = await vscode.workspace.openTextDocument(source);
			signal.throwIfAborted();
			const layout = presentation ? await vscode.commands.executeCommand<{ sourceColumn: number; readingColumn: number }>('_becoder.ojConnect.prepareLayout', { sourceUri: source.toString(), ...presentation }) : undefined;
			signal.throwIfAborted();
			if (presentation && (!layout || !Number.isSafeInteger(layout.sourceColumn) || layout.sourceColumn < 1)) { throw new Error(vscode.l10n.t('Invalid problem import request.')); }
			const editor = await vscode.window.showTextDocument(document, { preview: false, viewColumn: layout?.sourceColumn ?? vscode.ViewColumn.Beside, preserveFocus: !!presentation });
			signal.throwIfAborted();
			const placeholder = '$CURSOR_PLACEHOLDER';
			const index = document.getText().indexOf(placeholder);
			if (result.sourceCreated && !document.isDirty && index !== -1) {
				const start = document.positionAt(index);
				await editor.edit(edit => edit.delete(new vscode.Range(start, document.positionAt(index + placeholder.length))));
				signal.throwIfAborted();
				editor.selection = new vscode.Selection(start, start);
				editor.revealRange(new vscode.Range(start, start), vscode.TextEditorRevealType.InCenter);
			}
			signal.throwIfAborted();
			imported.fire(result);
			signal.throwIfAborted();
			await judgeView.open(result.problem);
			signal.throwIfAborted();
			if (presentation) { await vscode.commands.executeCommand('_becoder.ojConnect.prepareLayout', { sourceUri: source.toString(), ...presentation }); }
			signal.throwIfAborted();
		}
	});
	context.subscriptions.push(controller);
	context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(editor => { void showAssociated(editor); }));
	context.subscriptions.push(vscode.workspace.onDidCloseTextDocument(document => {
		if (controller.isBusy || preciseImport) { return; }
		if (judgeView.associatedSource === document.uri.fsPath) {
			const editor = vscode.window.activeTextEditor;
			if (editor && editor.document !== document && editor.document.uri.scheme === 'file' && ['c', 'cpp'].includes(editor.document.languageId)) {
				void showAssociated(editor);
			} else { void judgeView.clear().catch(error => vscode.window.showErrorMessage(String(error))); }
		}
	}));
	void showAssociated(vscode.window.activeTextEditor);
	context.subscriptions.push(vscode.commands.registerCommand('_becoder.cph.beginBrowserImport', async (requestId: string) => {
		try { return await browserImports.begin(requestId); } catch (error) { throw importError(error); }
	}));
	context.subscriptions.push(vscode.commands.registerCommand('_becoder.cph.endBrowserImport', (requestId: string) => browserImports.end(requestId)));
	context.subscriptions.push(vscode.commands.registerCommand('_becoder.cph.cancelBrowserImport', (requestId: string) => { browserImports.cancel(requestId); controller.cancel(requestId); }));
	context.subscriptions.push(vscode.commands.registerCommand(importProblemCommand, async (json: unknown, pageUrl: unknown, destination?: ImportDestination, requestId?: string, acquisition?: { scope: unknown; trigger: 'import-cph' }, presentation?: ImportPresentation) => {
		if (!requestId && browserImports.isBusy) { throw new Error(vscode.l10n.t('CPH is busy. Stop the current request first.')); }
		if (preciseImport) { throw new Error(vscode.l10n.t('CPH is busy. Stop the current request first.')); }
		if (judgeView.isBusy) { throw new Error(vscode.l10n.t('CPH is busy. Stop the current request first.')); }
		if (judgeView.hasUnsavedEdits) { throw new Error(vscode.l10n.t('Save the edited samples before opening another problem.')); }
		if (!vscode.workspace.isTrusted) {
			throw new Error(vscode.l10n.t('Trust this workspace before importing a problem.'));
		}
		if (typeof json !== 'string' || typeof pageUrl !== 'string') {
			throw new Error(vscode.l10n.t('Invalid problem import request.'));
		}
		const captured = acquisition ?? { scope: await vscode.commands.executeCommand('_becoder.beacon.context', 'captureCollectionScope').then(value => value, () => undefined), trigger: 'import-cph' as const };
		const result = await controller.import(json, pageUrl, destination, requestId, presentation);
		if (result && captured.scope) {
			try { await vscode.commands.executeCommand('_becoder.ojConnect.captureImportedProblem', result.problem.srcPath, pageUrl, captured); }
			catch { void vscode.window.showWarningMessage(vscode.l10n.t('Samples were imported, but Beacon could not acquire the full problem statement.')); }
		}
		return result;
	}));
	context.subscriptions.push(vscode.commands.registerCommand('_becoder.cph.importSamplesForSource', async (raw: unknown) => {
		if (!vscode.workspace.isTrusted || preciseImport || browserImports.isBusy || controller.isBusy || judgeView.isBusy || judgeView.hasUnsavedEdits) { throw new Error(vscode.l10n.t('CPH is busy, has unsaved samples, or the workspace is untrusted.')); }
		if (!raw || typeof raw !== 'object' || typeof (raw as { sourceUri?: unknown }).sourceUri !== 'string') { throw new Error(vscode.l10n.t('Invalid problem import request.')); }
		const input = raw as { sourceUri: string; problem: CphSampleProblem }, uri = vscode.Uri.parse(input.sourceUri);
		if (uri.scheme !== 'file' || !vscode.workspace.getWorkspaceFolder(uri)) { throw new Error(vscode.l10n.t('The source must be inside an open workspace folder.')); }
		preciseImport = true;
		try {
			const result = await new ProblemStore(path.dirname(uri.fsPath)).importSamplesForSource(uri.fsPath, input.problem, async existing => {
				const replace = vscode.l10n.t('Replace Samples');
				return await vscode.window.showWarningMessage(vscode.l10n.t('This problem already exists. Replace its samples? Your source code will be kept.'), { modal: true, detail: existing.srcPath }, replace) === replace;
			});
			if (result.problem.localLimitDefaults?.length) { void vscode.window.showInformationMessage(vscode.l10n.t('Missing website limits use CPH local defaults: time {0} ms, memory {1} MiB.', String(result.problem.timeLimit), String(result.problem.memoryLimit))); }
			// Do not run the source-template or placeholder initialization used by direct imports.
			imported.fire(result); await judgeView.open(result.problem); return result;
		} finally { preciseImport = false; }
	}));
	return { onDidImportProblem: imported.event, claimBrowserImport: (requestId: string) => { try { return browserImports.claim(requestId); } catch (error) { throw importError(error); } }, acquireImportLease: async (folder: string) => {
		if (!vscode.workspace.isTrusted || !vscode.workspace.workspaceFolders?.some(value => value.uri.scheme === 'file' && value.uri.fsPath === folder)) { throw new Error(vscode.l10n.t('The selected workspace changed.')); }
		return acquireWorkspaceLease(fs.realpathSync(folder));
	}, readProblemAssociation: async (sourceUri: string) => {
		if (!vscode.workspace.isTrusted) { return undefined; }
		const uri = vscode.Uri.parse(sourceUri);
		if (uri.scheme !== 'file' || !/\.(?:c|cpp|cc|cxx)$/i.test(uri.fsPath) || !vscode.workspace.workspaceFolders?.some(folder => {
			if (folder.uri.scheme !== 'file') { return false; }
			const relative = path.relative(folder.uri.fsPath, uri.fsPath);
			return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
		})) { return undefined; }
		const current = new ProblemStore(path.dirname(uri.fsPath)).load(uri.fsPath);
		return current && !current.problem.local ? { sourceUri, url: current.problem.url, revision: current.revision } : undefined;
	}, readBeaconAssociation: async (sourceUri: string) => {
		const uri = vscode.Uri.parse(sourceUri);
		if (uri.scheme !== 'file') { return undefined; }
		const current = new ProblemStore(path.dirname(uri.fsPath)).load(uri.fsPath);
		return current ? { sourceUri, url: current.problem.url, revision: current.revision } : undefined;
	} };
}
