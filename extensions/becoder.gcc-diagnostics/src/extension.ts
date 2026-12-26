/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

import { compilerSettings } from './compilerConfiguration';

import { CompilerRun, CompilerRunner, DiagnosticTarget, diagnosticInputKey } from './compilerRunner';
import { ParsedGccError, byteRangeToUtf16 } from './diagnosticModel';
import { DependencyIndex, localIncludes } from './dependencyIndex';
import { DiagnosticStore, PublishedDiagnostics } from './diagnosticStore';
import { LatestRequestCoordinator, Trigger, VersionedTarget } from './latestCoordinator';
import { bundledCompiler } from './toolchain';
import { notebookDiagnosticTarget, notebookTargetIsCurrent } from './notebookTargets';
import type { NotebookLanguageDocumentApi } from '../../becoder.notebook/src/languageDocuments';

const openDelayMs = 1000;
const editDelayMs = 800;
const diagnosticSource = 'BeCoder GCC';
const maximumToolchainRetryAttempts = 300;
type ScheduledTarget = DiagnosticTarget & VersionedTarget;

function eligibleTarget(document: vscode.TextDocument): DiagnosticTarget | undefined {
	if (document.isClosed || document.uri.scheme !== 'file' || document.isUntitled || !fs.existsSync(document.fileName)
		|| !['c', 'cpp'].includes(document.languageId)) {
		return undefined;
	}
	const extension = path.extname(document.fileName).toLowerCase();
	if (extension !== '.c' && !['.cc', '.cpp', '.cxx'].includes(extension)) {
		return undefined;
	}
	return {
		uri: document.uri.toString(),
		version: document.version,
		filePath: document.fileName,
		language: document.languageId as 'c' | 'cpp',
		text: document.getText()
	};
}

function samePath(left: string, right: string): boolean {
	return path.resolve(left).replace(/\\/g, '/').toLowerCase() === path.resolve(right).replace(/\\/g, '/').toLowerCase();
}

function textForFile(filePath: string, target: DiagnosticTarget): string | undefined {
	if (samePath(filePath, target.filePath)) {
		return target.text;
	}
	const openDocument = vscode.workspace.textDocuments.find(document =>
		document.uri.scheme === 'file' && samePath(document.fileName, filePath));
	if (openDocument) {
		if (openDocument.isDirty) {
			return undefined;
		}
		return openDocument.getText();
	}
	try {
		return fs.readFileSync(filePath, 'utf8');
	} catch {
		return undefined;
	}
}

function vscodeRange(filePath: string, errorRange: ParsedGccError['range'], target: DiagnosticTarget): vscode.Range | undefined {
	const text = textForFile(filePath, target);
	if (text === undefined) {
		return undefined;
	}
	const converted = byteRangeToUtf16(text, errorRange);
	return new vscode.Range(
		converted.startLine,
		converted.startCharacter,
		converted.endLine,
		converted.endCharacter
	);
}

function toDiagnostic(error: ParsedGccError, target: DiagnosticTarget): { uri: vscode.Uri; diagnostic: vscode.Diagnostic } | undefined {
	const range = vscodeRange(error.range.start.filePath, error.range, target);
	if (!range) {
		return undefined;
	}
	const diagnostic = new vscode.Diagnostic(range, error.message, vscode.DiagnosticSeverity.Error);
	diagnostic.source = diagnosticSource;
	const related: vscode.DiagnosticRelatedInformation[] = [];
	for (const information of error.related) {
		const relatedRange = vscodeRange(information.range.start.filePath, information.range, target);
		if (relatedRange) {
			related.push(new vscode.DiagnosticRelatedInformation(
				new vscode.Location(samePath(information.range.start.filePath, target.filePath) ? vscode.Uri.parse(target.uri) : vscode.Uri.file(information.range.start.filePath), relatedRange),
				information.message
			));
		}
	}
	if (related.length > 0) {
		diagnostic.relatedInformation = related;
	}
	return { uri: samePath(error.range.start.filePath, target.filePath) ? vscode.Uri.parse(target.uri) : vscode.Uri.file(error.range.start.filePath), diagnostic };
}

export function activate(context: vscode.ExtensionContext): Pick<PublishedDiagnostics, 'resolvePublishedDiagnostic'> {
	const output = vscode.window.createOutputChannel('BeCoder GCC Diagnostics', { log: true });
	const collection = vscode.languages.createDiagnosticCollection(diagnosticSource);
	const store = new DiagnosticStore<vscode.Diagnostic>();
	const publications = new PublishedDiagnostics();
	const runner = new CompilerRunner(context);
	let configurationGeneration = 0;
	const dependencies = new DependencyIndex();
	const watchDirectories = new Map<string, Set<string>>();
	const watchers = new Map<string, vscode.FileSystemWatcher>();
	const headerVersions = new Map<string, string>();
	let notebookApi: NotebookLanguageDocumentApi | undefined;
	let disposed = false;
	let lastFailure = '';
	let lastEligibleDocumentUri: string | undefined;
	let toolchainRetryHandle: NodeJS.Timeout | undefined;
	let toolchainRetryAttempts = 0;
	const notebookTargets = new Map<string, ScheduledTarget>();
	const targetFor = (document: vscode.TextDocument): ScheduledTarget | undefined => {
		try {
			const source = notebookApi?.describe(document);
			const target = source
				? notebookDiagnosticTarget(source, compilerSettings(document.languageId as 'c' | 'cpp'), configurationGeneration, runner.fallbackDirectory)
				: eligibleTarget(document);
			if (!target) { return undefined; }
			const configured = target.configuration ? target : { ...target, configuration: compilerSettings(target.language), configurationGeneration };
			return { ...configured, inputKey: diagnosticInputKey(configured, document, dependencies.generation(configured.uri)) };
		} catch (error) {
			const reason = String(error);
			if (reason !== lastFailure) { lastFailure = reason; output.warn(reason); }
			return undefined;
		}
	};

	const stopToolchainRetry = (): void => {
		if (toolchainRetryHandle) {
			clearTimeout(toolchainRetryHandle);
			toolchainRetryHandle = undefined;
		}
		toolchainRetryAttempts = 0;
	};

	const refreshUris = (uris: Iterable<string>): void => {
		for (const uriString of uris) {
			const uri = vscode.Uri.parse(uriString);
			const merged = store.merged(uriString);
			if (merged.length === 0) {
				publications.invalidate(uriString);
				collection.delete(uri);
				continue;
			}
			const seen = new Set<string>();
			const unique = merged.filter(diagnostic => {
				const key = `${diagnostic.range.start.line}:${diagnostic.range.start.character}:${diagnostic.range.end.line}:${diagnostic.range.end.character}:${diagnostic.message}`;
				if (seen.has(key)) {
					return false;
				}
				seen.add(key);
				return true;
			});
			collection.set(uri, unique);
			publications.publish(uriString, unique);
		}
	};

	const coordinator = new LatestRequestCoordinator<ScheduledTarget, CompilerRun>(
		(target, signal, waitMs) => {
			dependencies.begin(target.uri);
			return runner.run(target, signal, waitMs);
		},
		(target, result, trigger, requestedAt) => {
			const current = vscode.workspace.textDocuments.find(document => document.uri.toString() === target.uri);
			if (!current || targetFor(current)?.inputKey !== target.inputKey) {
				return false;
			}
			const publishStarted = Date.now();
			const valid = dependencies.replace(target.uri, result.dependencies);
			watchTarget(target, result.dependencies);
			if (!valid) {
				dependencies.invalidate(target.uri);
				schedule(current, 0, 'invalidate');
				return false;
			}
			// GCC reads headers from disk. Do not attach a stale on-disk result to a dirty buffer.
			if (vscode.workspace.textDocuments.some(document => document.isDirty && document.uri.scheme === 'file'
				&& dependencies.affected(document.fileName).includes(target.uri))) {
				return false;
			}
			const grouped = new Map<string, vscode.Diagnostic[]>();
			let complete = true;
			for (const error of result.errors) {
				const converted = toDiagnostic(error, target);
				if (!converted) {
					complete = false;
					continue;
				}
				const key = converted.uri.toString();
				const diagnostics = grouped.get(key) ?? [];
				diagnostics.push(converted.diagnostic);
				grouped.set(key, diagnostics);
			}
			// Only the ordinary translation unit was compiled from this exact in-memory draft.
			if (target.notebookInstance === undefined) {
				publications.track(current, target.version, grouped.get(target.uri) ?? []);
			}
			refreshUris(store.replace(target.uri, grouped));
			lastFailure = '';
			stopToolchainRetry();
			const publishMs = Date.now() - publishStarted;
			const totalEditToDiagnosticMs = Date.now() - requestedAt;
			output.info(
				`${path.basename(target.filePath)} v${target.version}: errors=${result.errors.length} trigger=${trigger} ` +
				`debounceWaitMs=${result.metrics.debounceWaitMs} mirrorMs=${result.metrics.mirrorMs} compilerSpawnMs=${result.metrics.compilerSpawnMs} ` +
				`gccMs=${result.metrics.gccMs} parseMs=${result.metrics.parseMs} ` +
				`publishMs=${publishMs} totalEditToDiagnosticMs=${totalEditToDiagnosticMs} ` +
				`cancellations=${coordinator.cancellationCount}`
			);
			return complete && result.dependencies !== undefined;
		},
		(target, reason) => {
			if (reason !== lastFailure) {
				lastFailure = reason;
				output.warn(`${path.basename(target.filePath)} v${target.version}: ${reason}`);
			}
			if (reason.startsWith('Bundled compiler is unavailable:')) {
				scheduleToolchainRetry();
			}
		}
	);

	const removeOwner = (uri: vscode.Uri): void => {
		const key = uri.toString();
		notebookTargets.delete(key);
		dependencies.remove(key);
		if (watchDirectories.delete(key)) { updateWatchers(); }
		coordinator.cancelUri(key);
		refreshUris(store.remove(key));
	};
	const removeDiagnosticUri = (uri: vscode.Uri): void => {
		refreshUris(store.removeUri(uri.toString()));
	};
	const schedule = (document: vscode.TextDocument, delayMs: number, trigger: Trigger): void => {
		const target = targetFor(document);
		if (target) {
			lastEligibleDocumentUri = target.uri;
			if (target.notebookInstance) { notebookTargets.set(target.uri, target); }
			const hints = localIncludes(target.text, target.baseDirectory ?? path.dirname(target.filePath));
			dependencies.track(target.uri, target.inputKey, hints);
			watchTarget(target, undefined, hints);
			coordinator.schedule(target, delayMs, trigger);
		} else {
			removeOwner(document.uri);
			if (trigger === 'edit' && document.isDirty) { removeDiagnosticUri(document.uri); }
		}
	};
	const recentEligibleDocument = (): vscode.TextDocument | undefined => {
		const notebookEditor = vscode.window.activeNotebookEditor;
		const activeDocument = notebookEditor
			? notebookEditor.selection.start < notebookEditor.notebook.cellCount ? notebookEditor.notebook.cellAt(notebookEditor.selection.start).document : undefined
			: vscode.window.activeTextEditor?.document;
		if (activeDocument && targetFor(activeDocument)) {
			return activeDocument;
		}
		return vscode.workspace.textDocuments.find(document =>
			document.uri.toString() === lastEligibleDocumentUri
			&& Boolean(targetFor(document)));
	};
	const scheduleRecentEligible = (trigger: Trigger = 'focus'): void => {
		const document = recentEligibleDocument();
		if (document) {
			schedule(document, 0, trigger);
		}
	};
	const invalidate = (uri: vscode.Uri, created = false, dirty = false): void => {
		if (disposed || uri.scheme !== 'file' || uri.fsPath.startsWith(runner.fallbackDirectory + path.sep)) { return; }
		dependencies.changed(uri.fsPath);
		const affected = dependencies.affected(uri.fsPath, created);
		if (!affected.length) { return; }
		// A save and its filesystem notification can arrive in either order. Only
		// coalesce identical on-disk entities; a dirty edit invalidates immediately.
		const key = uri.toString();
		if (dirty) {
			headerVersions.delete(key);
		} else {
			try {
				const stat = fs.statSync(uri.fsPath, { bigint: true });
				const version = [stat.dev, stat.ino, stat.birthtimeNs, stat.mtimeNs, stat.ctimeNs, stat.size].join(':');
				if (headerVersions.get(key) === version) { return; }
				if (headerVersions.size >= 1024) { headerVersions.clear(); }
				headerVersions.set(key, version);
			} catch {
				headerVersions.delete(key);
			}
		}
		for (const source of affected) {
			dependencies.invalidate(source);
			coordinator.cancelUri(source);
			refreshUris(store.remove(source));
		}
		if (!dirty) {
			const current = recentEligibleDocument();
			if (current && affected.includes(current.uri.toString())) { schedule(current, 0, 'invalidate'); }
		}
	};
	const deletedFile = (uri: vscode.Uri): void => {
		headerVersions.delete(uri.toString());
		removeOwner(uri);
		removeDiagnosticUri(uri);
		invalidate(uri);
	};
	const observe = (pattern: vscode.GlobPattern): vscode.FileSystemWatcher => {
		const watcher = vscode.workspace.createFileSystemWatcher(pattern);
		watcher.onDidChange(uri => invalidate(uri));
		watcher.onDidCreate(uri => invalidate(uri, true));
		watcher.onDidDelete(deletedFile);
		return watcher;
	};
	// Relative non-recursive watchers also work for loose files outside an open folder.
	const updateWatchers = (): void => {
		const needed = new Set<string>();
		for (const directories of watchDirectories.values()) {
			for (const directory of directories) { needed.add(directory); }
		}
		for (const [directory, watcher] of watchers) {
			if (!needed.has(directory)) { watcher.dispose(); watchers.delete(directory); }
		}
		for (const directory of needed) {
			if (!watchers.has(directory)) { watchers.set(directory, observe(new vscode.RelativePattern(directory, '*'))); }
		}
	};
	const watchTarget = (target: ScheduledTarget, headers?: readonly string[], hints = localIncludes(target.text, target.baseDirectory ?? path.dirname(target.filePath))): void => {
		const directories = new Set<string>(headers === undefined ? watchDirectories.get(target.uri) : undefined);
		const files = [...(headers ?? []), ...hints];
		for (const directory of [target.baseDirectory ?? path.dirname(target.filePath), ...files.map(file => path.dirname(file))]) {
			if (directories.size >= 1024) { break; }
			if (directory !== runner.fallbackDirectory && !vscode.workspace.getWorkspaceFolder(vscode.Uri.file(directory))) {
				directories.add(directory);
			}
		}
		watchDirectories.set(target.uri, directories);
		updateWatchers();
	};
	const scheduleToolchainRetry = (): void => {
		if (toolchainRetryHandle || toolchainRetryAttempts >= maximumToolchainRetryAttempts) {
			return;
		}
		toolchainRetryHandle = setTimeout(() => {
			toolchainRetryHandle = undefined;
			toolchainRetryAttempts++;
			const document = recentEligibleDocument();
			if (!document) {
				stopToolchainRetry();
				return;
			}
			const target = targetFor(document);
			if (!target) {
				stopToolchainRetry();
				return;
			}
			if (fs.existsSync(bundledCompiler(context, target.language))) {
				stopToolchainRetry();
				schedule(document, 0, 'invalidate');
				return;
			}
			scheduleToolchainRetry();
		}, 1000);
	};

	context.subscriptions.push(
		output,
		collection,
		observe('**/*'),
		vscode.workspace.onDidChangeWorkspaceFolders(() => {
			for (const document of vscode.workspace.textDocuments) { removeOwner(document.uri); }
			scheduleRecentEligible('invalidate');
		}),
		vscode.workspace.onDidCreateFiles(event => event.files.forEach(uri => invalidate(uri, true))),
		vscode.workspace.onDidChangeConfiguration(event => {
			if (!['cStandard', 'cppStandard', 'cFlags', 'cppFlags'].some(name => event.affectsConfiguration('becoder.runner.' + name))) { return; }
			configurationGeneration++;
			for (const document of vscode.workspace.textDocuments) { removeOwner(document.uri); }
			scheduleRecentEligible('invalidate');
		}),
		vscode.workspace.onDidOpenTextDocument(document => schedule(document, openDelayMs, 'open')),
		vscode.workspace.onDidChangeTextDocument(event => {
			if (!event.contentChanges.length) { return; }
			publications.invalidate(event.document.uri.toString());
			invalidate(event.document.uri, false, event.document.isDirty);
			schedule(event.document, editDelayMs, 'edit');
		}),
		vscode.workspace.onDidSaveTextDocument(document => {
			if (targetFor(document)) {
				schedule(document, 0, 'save');
			} else {
				invalidate(document.uri);
			}
		}),
		vscode.workspace.onDidCloseTextDocument(document => {
			removeOwner(document.uri);
			if (document.isDirty) { invalidate(document.uri); }
		}),
		vscode.workspace.onDidDeleteFiles(event => event.files.forEach(deletedFile)),
		vscode.workspace.onDidRenameFiles(event => {
			for (const file of event.files) {
				deletedFile(file.oldUri);
				invalidate(file.newUri, true);
			}
		}),
		vscode.window.onDidChangeActiveTextEditor(() => scheduleRecentEligible()),
		vscode.window.onDidChangeActiveNotebookEditor(() => scheduleRecentEligible()),
		vscode.window.onDidChangeNotebookEditorSelection(() => scheduleRecentEligible()),
		{
			dispose: () => {
				disposed = true;
				stopToolchainRetry();
				coordinator.dispose();
				runner.dispose();
				for (const watcher of watchers.values()) { watcher.dispose(); }
				watchers.clear();
				watchDirectories.clear();
				headerVersions.clear();
				notebookTargets.clear();
				publications.clear();
				store.clear();
			}
		}
	);

	scheduleRecentEligible();
	const notebookExtension = vscode.extensions.getExtension<{ languageDocuments?: NotebookLanguageDocumentApi }>('becoder.notebook');
	if (notebookExtension) {
		void notebookExtension.activate().then(api => {
			if (disposed) { return; }
			notebookApi = api.languageDocuments;
			if (!notebookApi) { return; }
			context.subscriptions.push(notebookApi.onDidChange(() => {
				for (const [uri, target] of notebookTargets) {
					const document = vscode.workspace.textDocuments.find(document => document.uri.toString() === uri);
					if (!notebookTargetIsCurrent(target, document && notebookApi?.describe(document))) { removeOwner(vscode.Uri.parse(uri)); }
				}
				scheduleRecentEligible();
			}));
			scheduleRecentEligible();
		}, error => { if (!disposed) { output.warn(String(error)); } });
	}
	return { resolvePublishedDiagnostic: ref => publications.resolvePublishedDiagnostic(ref) };
}
