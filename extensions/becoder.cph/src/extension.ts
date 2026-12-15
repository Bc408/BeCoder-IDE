/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { ImportController, type ImportDestination, type ImportPresentation } from './importController';
import { AssociationPhase, ImportResult, ProblemStore, ProblemStoreError } from './problemStore';
import { JudgeView, localSampleError } from './judgeView';
import { CphSampleProblem } from './problem';
import { acquireWorkspaceLease } from './workspaceLease';
import { BrowserImports, captureBrowserRoot } from './browserImport';
import type { BeCoderIdeApi, SourceTarget, SourceImportLease } from 'becoder-source';

type AssociationCheck = { readonly kind: 'missing' | 'invalid' | 'unreadable' }
	| { readonly kind: 'valid'; readonly url: string; readonly local: boolean; readonly revision: string };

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
		try {
			await new ProblemStore(path.dirname(document.uri.fsPath)).createLocal(document.uri.fsPath);
			await judgeView.openSource(document.uri.fsPath);
		} catch (error) { throw localSampleError(error); }
	}));
	context.subscriptions.push(vscode.commands.registerCommand('becoder.cph.runTestCases', async () => {
		const document = vscode.window.activeTextEditor?.document;
		if (!document || document.uri.scheme !== 'file' || !['c', 'cpp'].includes(document.languageId)) {
			await vscode.window.showInformationMessage(vscode.l10n.t('Open a C or C++ source file first.'));
			return;
		}
		if (!vscode.workspace.isTrusted) { throw new Error(vscode.l10n.t('Trust this workspace before running samples.')); }
		try {
			await new ProblemStore(path.dirname(document.uri.fsPath)).createLocal(document.uri.fsPath);
			await judgeView.runSource(document.uri.fsPath);
		} catch (error) { throw localSampleError(error); }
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
			else if (code === 'association-unverified') { error.message = vscode.l10n.t('The existing CPH problem link could not be verified. Its samples were kept.'); }
			else if (code === 'association-conflict') { error.message = vscode.l10n.t('The selected source is already associated with a different problem.'); }
			else if (code === 'invalid-record' || code === 'unreadable-record') { return localSampleError(error); }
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
		const result = await controller.import(json, pageUrl, destination, requestId, presentation).catch(error => { throw importError(error); });
		if (result && captured.scope) {
			try { await vscode.commands.executeCommand('_becoder.ojConnect.captureImportedProblem', result.problem.srcPath, pageUrl, captured); }
			catch { void vscode.window.showWarningMessage(vscode.l10n.t('Samples were imported, but Beacon could not acquire the full problem statement.')); }
		}
		return result;
	}));
	const sourceStore = (root: string, source: string): ProblemStore => {
		let store = new ProblemStore(root);
		const relative = path.relative(store.root, path.dirname(source));
		if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) {
			throw new ProblemStoreError('unsafe-path', vscode.l10n.t('The source must be inside an open workspace folder.'));
		}
		for (const segment of relative ? relative.split(path.sep) : []) {
			const child = store.readChild(segment);
			if (!child) { throw new ProblemStoreError('changed', vscode.l10n.t('The selected workspace changed.')); }
			store = child;
		}
		return store;
	};
	const importSamplesForSource = async (sourceUri: string, problem: CphSampleProblem, signal: AbortSignal, lease?: SourceImportLease): Promise<ImportResult> => {
		assertImportAvailable(); signal.throwIfAborted(); lease?.assertCurrent();
		const uri = vscode.Uri.parse(sourceUri);
		const folder = uri.scheme === 'file' ? vscode.workspace.getWorkspaceFolder(uri) : undefined;
		if (!folder || folder.uri.scheme !== 'file') { throw new Error(vscode.l10n.t('The source must be inside an open workspace folder.')); }
		const checkRoot = captureBrowserRoot(folder.uri.fsPath);
		const check = () => {
			signal.throwIfAborted(); checkRoot(); lease?.assertCurrent();
			if (!workspaceFolders().includes(folder.uri.fsPath)) { throw new ProblemStoreError('changed', 'The selected workspace changed.'); }
		};
		preciseImport = true;
		try {
			check();
			const store = sourceStore(folder.uri.fsPath, uri.fsPath);
			const borrowed = lease && fs.realpathSync(lease.root).toLowerCase() === store.root.toLowerCase() ? lease : undefined;
			const result = await store.importSamplesForSource(uri.fsPath, problem, async existing => {
				const replace = vscode.l10n.t('Replace Samples');
				const accepted = await vscode.window.showWarningMessage(vscode.l10n.t('This problem already exists. Replace its samples? Your source code will be kept.'), { modal: true, detail: existing.srcPath }, replace) === replace;
				check(); return accepted;
			}, signal, borrowed, check);
			check();
			if (result.problem.localLimitDefaults?.length) { void vscode.window.showInformationMessage(vscode.l10n.t('Missing website limits use CPH local defaults: time {0} ms, memory {1} MiB.', String(result.problem.timeLimit), String(result.problem.memoryLimit))); }
			imported.fire(result); check(); await judgeView.open(result.problem, true); check(); return result;
		} catch (error) { throw importError(error); } finally { preciseImport = false; }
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
	}, inspectSourceAssociation: async (sourceUri: string, phase: AssociationPhase): Promise<AssociationCheck> => {
		const uri = vscode.Uri.parse(sourceUri);
		if (!vscode.workspace.isTrusted || uri.scheme !== 'file' || uri.query || uri.fragment || !path.isAbsolute(uri.fsPath)
			|| !/\.(?:c|cpp|cc|cxx)$/i.test(uri.fsPath) || (phase !== 'beforeCreate' && phase !== 'existing')) {
			throw new ProblemStoreError('unsafe-path', vscode.l10n.t('The source must be inside an open workspace folder.'));
		}
		const folder = vscode.workspace.getWorkspaceFolder(uri);
		if (!folder || folder.uri.scheme !== 'file' || !workspaceFolders().includes(folder.uri.fsPath)) {
			throw new ProblemStoreError('unsafe-path', vscode.l10n.t('The source must be inside an open workspace folder.'));
		}
		const guard = captureBrowserRoot(folder.uri.fsPath);
		const store = sourceStore(folder.uri.fsPath, uri.fsPath);
		const record = await store.inspectExact(uri.fsPath, phase);
		guard(); store.assertCurrent();
		if (!workspaceFolders().includes(folder.uri.fsPath)) { throw new ProblemStoreError('changed', vscode.l10n.t('The selected workspace changed.')); }
		if (record.kind !== 'valid') { return { kind: record.kind }; }
		return { kind: 'valid', url: record.problem.url, local: record.problem.local === true, revision: record.revision };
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
