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
import { CphSampleProblem, sampleProblem } from './problem';
import { acquireWorkspaceLease } from './workspaceLease';
import { BrowserImports, captureBrowserRoot } from './browserImport';
import type { BeCoderIdeApi, SourceTarget, SourceImportLease } from 'becoder-source';

export const importProblemCommand = '_becoder.cph.importProblem';

/** Current-window entry point. No listener, protocol handler or external browser receiver. */
export function activate(context: vscode.ExtensionContext) {
	const imported = new vscode.EventEmitter<ImportResult>();
	context.subscriptions.push(imported);
	const judgeView = new JudgeView(context);
	let preciseImport = false;
	let sourceFollowingSuspended = 0;
	context.subscriptions.push(judgeView, vscode.window.registerWebviewViewProvider(JudgeView.id, judgeView, { webviewOptions: { retainContextWhenHidden: vscode.workspace.getConfiguration('becoder.cph').get('general.retainWebviewContext', false) } }));
	const showAssociated = async (editor: vscode.TextEditor | undefined) => {
		if (sourceFollowingSuspended || !vscode.workspace.isTrusted || controller.isBusy || preciseImport) { return; }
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
	const assertImportAvailable = (hasBrowserReservation = false): void => {
		if (!vscode.workspace.isTrusted) { throw new Error(vscode.l10n.t('Trust this workspace before importing a problem.')); }
		if (preciseImport || controller.isBusy || judgeView.isBusy || !hasBrowserReservation && browserImports.isBusy) { throw new Error(vscode.l10n.t('CPH is busy. Stop the current request first.')); }
		if (judgeView.hasUnsavedEdits) { throw new Error(vscode.l10n.t('Save the edited samples before opening another problem.')); }
	};
	const browserImports = new BrowserImports({ workspaceFolders, selectFolder, requestWorkspace, assertAvailable: () => assertImportAvailable(true) });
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
			const oj = vscode.extensions.getExtension<{ resolveImportTarget(url: string, json: string, root: string, settings: unknown, signal: AbortSignal, assertCurrent: () => void): SourceTarget | undefined }>('becoder.oj-connect');
			if (!oj || !destination.settings) { throw new Error(vscode.l10n.t('The problem import destination is no longer available.')); }
			const api = await oj.activate();
			assertCurrent(); signal.throwIfAborted();
			const resolved = api.resolveImportTarget(problem.url, JSON.stringify(problem), folder, destination.settings, signal, assertCurrent);
			if (!resolved) { throw new Error(vscode.l10n.t('The problem import destination is no longer available.')); }
			return resolved;
		},
		sources: async () => {
			const ide = vscode.extensions.getExtension<BeCoderIdeApi>('becoder.becoder-setup');
			if (!ide) { throw new Error(vscode.l10n.t('The problem import service is unavailable.')); }
			return (await ide.activate()).sources;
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
			if (presentation) { await vscode.commands.executeCommand('_becoder.ojConnect.readLayout', { sourceUri: source.toString(), ...presentation }); }
			signal.throwIfAborted();
			imported.fire(result);
			signal.throwIfAborted();
			await judgeView.open(result.problem, !!presentation);
			signal.throwIfAborted();
			if (presentation) { await vscode.commands.executeCommand('_becoder.ojConnect.readLayout', { sourceUri: source.toString(), ...presentation }); }
			signal.throwIfAborted();
		}
	});
	context.subscriptions.push(controller);
	context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(editor => { void showAssociated(editor); }));
	context.subscriptions.push(vscode.workspace.onDidCloseTextDocument(document => {
		if (sourceFollowingSuspended || controller.isBusy || preciseImport) { return; }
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
		assertImportAvailable(!!requestId);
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
	const importSamplesForSource = async (sourceUri: string, problem: CphSampleProblem, signal: AbortSignal, lease?: SourceImportLease): Promise<ImportResult> => {
		assertImportAvailable(); signal.throwIfAborted(); lease?.assertCurrent();
		const uri = vscode.Uri.parse(sourceUri);
		const folder = uri.scheme === 'file' ? vscode.workspace.getWorkspaceFolder(uri) : undefined;
		if (!folder || folder.uri.scheme !== 'file') { throw new Error(vscode.l10n.t('The source must be inside an open workspace folder.')); }
		const checkRoot = captureBrowserRoot(folder.uri.fsPath);
		const check = () => { signal.throwIfAborted(); checkRoot(); lease?.assertCurrent(); };
		preciseImport = true;
		try {
			let store = new ProblemStore(folder.uri.fsPath);
			const relative = path.relative(store.root, path.dirname(uri.fsPath));
			if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) { throw new Error(vscode.l10n.t('The source must be inside an open workspace folder.')); }
			for (const segment of relative ? relative.split(path.sep) : []) { check(); store = store.child(segment); }
			const borrowed = lease && fs.realpathSync(lease.root).toLowerCase() === store.root.toLowerCase() ? lease : undefined;
			const result = await store.importSamplesForSource(uri.fsPath, problem, async existing => {
				const replace = vscode.l10n.t('Replace Samples');
				const accepted = await vscode.window.showWarningMessage(vscode.l10n.t('This problem already exists. Replace its samples? Your source code will be kept.'), { modal: true, detail: existing.srcPath }, replace) === replace;
				check(); return accepted;
			}, signal, borrowed, check);
			check();
			if (result.problem.localLimitDefaults?.length) { void vscode.window.showInformationMessage(vscode.l10n.t('Missing website limits use CPH local defaults: time {0} ms, memory {1} MiB.', String(result.problem.timeLimit), String(result.problem.memoryLimit))); }
			imported.fire(result); check(); await judgeView.open(result.problem, true); check(); return result;
		} finally { preciseImport = false; }
	};
	context.subscriptions.push(vscode.commands.registerCommand('_becoder.cph.importSamplesForSource', async (raw: unknown) => {
		assertImportAvailable();
		if (!raw || typeof raw !== 'object' || typeof (raw as { sourceUri?: unknown }).sourceUri !== 'string') { throw new Error(vscode.l10n.t('Invalid problem import request.')); }
		const input = raw as { sourceUri: string; problem: CphSampleProblem };
		return importSamplesForSource(input.sourceUri, input.problem, new AbortController().signal);
	}));
	return { importSamplesForSource, onDidImportProblem: imported.event,
		withoutSourceFollowing: async <T>(operation: () => Promise<T>): Promise<T> => {
			sourceFollowingSuspended++;
			try { return await operation(); }
			finally { sourceFollowingSuspended--; }
		},
		assertImportAvailable: () => assertImportAvailable(),
		claimBrowserImport: (requestId: string) => { try { return browserImports.claim(requestId); } catch (error) { throw importError(error); } }, acquireImportLease: async (folder: string) => {
		if (!vscode.workspace.isTrusted || !vscode.workspace.workspaceFolders?.some(value => value.uri.scheme === 'file' && value.uri.fsPath === folder)) { throw new Error(vscode.l10n.t('The selected workspace changed.')); }
		const checkRoot = captureBrowserRoot(folder), root = fs.realpathSync(folder);
		const release = await acquireWorkspaceLease(root);
		let released = false;
		return { root, assertCurrent: () => {
			checkRoot();
			if (released || !vscode.workspace.isTrusted || !workspaceFolders().includes(folder)) { throw new Error(vscode.l10n.t('The selected workspace changed.')); }
		}, release: async () => { if (!released) { released = true; await release(); } } } satisfies SourceImportLease;
	}, readImportSource: async (root: string, target: SourceTarget, problem: CphSampleProblem) => {
		const guards = [captureBrowserRoot(root)];
		let directory = root;
		if (target.directories.length > 2) { throw new Error(vscode.l10n.t('Invalid problem import request.')); }
		for (const segment of target.directories) {
			if (!segment || segment === '.' || segment === '..' || path.basename(segment) !== segment) { throw new Error(vscode.l10n.t('Invalid problem import request.')); }
			directory = path.join(directory, segment);
			if (!fs.existsSync(directory)) { return undefined; }
			guards.push(captureBrowserRoot(directory));
		}
		const found = new ProblemStore(directory).readImportSource(sampleProblem(problem).problem);
		return found && { sourceUri: found.sourceUri, assertCurrent: () => { for (const guard of guards) { guard(); } found.assertCurrent(); } };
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
