/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { AuxiliaryRuntime } from './auxiliaryRuntime';
import type { AuxModels, QuoteBlock } from './auxiliaryProtocol';
import type { AuxMaterial } from './auxiliaryTasks';
import type { ChatRuntime, SelectionCapture } from './chatRuntime';
import { settingsError, type Connections } from './connections';
import type { BeaconContextClient } from './context';
import { registerDiagnosticAnalysis } from './diagnosticAnalysis';

interface Host {
	dictionary?: import('./dictionarySettings').DictionarySettings;
	dictionarySettings?(): Promise<void>;
	extensionUri: vscode.Uri;
	connections: Connections;
	native: BeaconContextClient;
	chat(): ChatRuntime | undefined;
	visible(): boolean;
	settings(): Promise<void>;
	editorSelection(resource?: vscode.Uri): SelectionCapture | undefined;
	addSelection(selected: SelectionCapture): Promise<void>;
}
interface Selection { contents: string; isCurrent(): boolean }
interface PdfSelection extends Selection { uri: string; firstPage?: number }
interface Answer { captureId: string; viewKey: string; id: number; revision: number; text: string }
interface BrowserSelection { action: 'quote' | 'translate'; text: string; intent: number; blocks?: readonly QuoteBlock[] }
const windowCommand = '_becoder.beacon.auxiliary';
const invoke = <T = void>(message: unknown) => vscode.commands.executeCommand<T>(windowCommand, message);

function captureId(context: unknown): string | undefined {
	const id = (context as { beCoderCaptureId?: unknown } | undefined)?.beCoderCaptureId;
	return typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id) ? id : undefined;
}

async function pdfSelection(id: string): Promise<PdfSelection | undefined> {
	const extension = vscode.extensions.getExtension<{ captureSelection(id: string): Promise<PdfSelection | undefined> }>('becoder.pdf');
	const result = extension && await (await extension.activate()).captureSelection(id);
	return result && typeof result.contents === 'string' && result.contents.trim() && result.isCurrent() && vscode.Uri.parse(result.uri).scheme === 'file' ? result : undefined;
}

export function registerAuxiliary(host: Host) {
	let alive = true, epoch = 0;
	let runtime: AuxiliaryRuntime | undefined, answer: Answer | undefined;
	const browsers = new Set<string>();
	function close(instance: string, notify = true): void {
		if (!runtime || runtime.instance !== instance) { return; }
		const current = runtime;
		runtime = undefined; epoch++;
		current.dispose();
		if (notify) { void invoke({ type: 'dispose', instance }).then(undefined, () => {}); }
	}
	function failed(instance: string): void {
		if (!alive || runtime?.instance !== instance) { return; }
		close(instance);
		void vscode.window.showInformationMessage(vscode.l10n.t('Could not open the Beacon window. Please try again.'));
	}
	let modelRevision = 0;
	function publishModels(): void {
		if (!runtime) { return; }
		const { provider, model, displayName, choices, revision, loading, capabilities } = host.connections.snapshot;
		const message: AuxModels = { type: 'auxiliaryModels', instance: runtime.instance, revision: ++modelRevision,
			connection: { provider, model, displayName, choices, revision, loading, capabilities } };
		void invoke(message).then(undefined, () => failed(message.instance));
	}
	function create(): AuxiliaryRuntime {
		const owner: AuxiliaryRuntime = new AuxiliaryRuntime({
			project: (view, activeIntent) => { void invoke({ ...view, activeIntent }).then(undefined, () => failed(view.instance)); },
			close: () => close(owner.instance), settings: () => { void host.settings(); },
			selectModel: (index, revision) => {
				// Resolve the index against exactly the list shown, never a provider supplied by the Webview.
				const current = host.connections.snapshot;
				const choice = current.choices?.[index];
				if (current.loading || current.revision !== revision || !choice) { publishModels(); return; }
				void host.connections.apply({ type: 'selectModel', provider: choice.provider, id: choice.id, revision, requestId: Date.now() }).catch(error => {
					if (runtime === owner) { void vscode.window.showInformationMessage(settingsError(error)); }
				});
			},
			readScope: () => host.native.readScope(), model: diagnostic => host.connections.auxiliaryRequest(diagnostic),
			dictionary: host.dictionary,
			dictionarySettings: () => { void (host.dictionarySettings ?? host.settings)(); },
			lookup: async (word, signal) => {
				const root = vscode.Uri.joinPath(host.extensionUri, 'resources', 'dictionary');
				return (await import('./offlineDictionary')).lookupWord(root.fsPath, word, signal);
			},
			prepareTranslation: async () => { await host.connections.ensureLoaded(); },
			connection: () => host.connections.translationConnection('selection'),
			translate: async (...args) => (await import('./selectionTranslation')).translateSelection(...args)
		});
		return owner;
	}
	async function open(material: AuxMaterial, intent: number, isCurrent: () => boolean, diagnostic?: Parameters<AuxiliaryRuntime['open']>[2], verify?: () => Thenable<boolean>): Promise<void> {
		if (!alive || !Number.isSafeInteger(intent) || intent <= 0 || !isCurrent()) { return; }
		const version = epoch;
		if (material.kind !== 'word') { await host.connections.ensureLoaded(); }
		if (!alive || version !== epoch) { return; }
		const current = await invoke<number>({ type: 'current', intent });
		// A preview may have changed during the focus check. Verify its token last.
		if (verify && !await verify()) { return; }
		if (!alive || version !== epoch || !isCurrent()) { return; }
		const owner = runtime ??= create();
		// Start mounting the workbench panel before publishing. Neither an admission nor a competing
		// rejection waits on its ready promise. Failed creation retires all siblings.
		void invoke({ type: 'open', instance: owner.instance, intent }).then(undefined, () => failed(owner.instance));
		owner.open(material, intent, diagnostic, current === intent);
		// The picker can refresh independently. A blocked credential store must not block local reading.
		if (material.kind === 'word') { void host.connections.ensureLoaded().catch(() => {}); }
	}
	async function translate(selection: Selection, intent: number, version: number, page?: number, verify?: () => Thenable<boolean>): Promise<void> {
		const { classifySelection } = await import('./selectionTranslation');
		if (!alive || version !== epoch || !selection.isCurrent() || !selection.contents.trim()) { return; }
		const { raw, word } = classifySelection(selection.contents);
		const input: AuxMaterial = word ? { kind: 'word', raw, word }
			: { kind: 'translation', raw, page };
		await open(input, intent, () => selection.isCurrent(), undefined, verify);
	}
	async function allowed(uri: vscode.Uri, version: number): Promise<boolean> {
		if (uri.scheme === 'file') {
			try { await vscode.commands.executeCommand('_becoder.beacon.context', 'checkPageAccess', { source: uri.fsPath }); }
			catch {
				if (alive && version === epoch) { void vscode.window.showInformationMessage(vscode.l10n.t('This page is excluded from Beacon access.')); }
				return false;
			}
		}
		return alive && version === epoch;
	}
	async function translateEditor(resource?: vscode.Uri): Promise<void> {
		const selection = host.editorSelection(resource), version = epoch;
		if (!selection) { return; }
		const intent = await invoke<number>({ type: 'intent' });
		if (intent && await allowed(selection.uri, version)) { await translate(selection, intent, version); }
	}
	function takeAnswer(id: string | undefined) {
		const frozen = answer;
		if (!frozen || frozen.captureId !== id) { return; }
		answer = undefined;
		const current = () => alive && host.visible() && !!host.chat()?.hasAnswer(frozen.viewKey, frozen.id, frozen.revision);
		if (!current()) { return; }
		return { frozen, selected: { contents: frozen.text, isCurrent: current } };
	}
	async function askAuxiliary(context: unknown): Promise<void> {
		const id = captureId(context);
		const selected = id && runtime?.captureQuoteText(id);
		if (!selected) { return; }
		await host.addSelection({ ...selected, uri: vscode.Uri.parse('becoder:quote'), name: vscode.l10n.t('Quote selection') });
	}
	async function askAnswer(context: unknown): Promise<void> {
		const captured = takeAnswer(captureId(context));
		if (!captured) { return; }
		// Attach only the highlighted text to this conversation. No editor or auxiliary focus intent.
		await host.chat()?.addSelection({ ...captured.selected, uri: vscode.Uri.parse('becoder:answer'),
			name: vscode.l10n.t('Beacon answer selection') }, captured.frozen.viewKey);
	}
	async function fromMenu(context: unknown, kind: 'pdf' | 'problem' | 'answer' | 'reading' | 'auxiliary', action: 'quote' | 'translate'): Promise<void> {
		const id = captureId(context);
		if (!alive || !id) { return; }
		const version = epoch;
		const intent = await invoke<number>({ type: 'intent', captureId: id });
		if (!alive || version !== epoch || !intent) { return; }
		const use = async (selection: Selection, material?: AuxMaterial, page?: number, verify?: () => Thenable<boolean>) => {
			if (!alive || version !== epoch || !selection.contents.trim() || !selection.isCurrent()) { return; }
			if (action === 'translate') { return translate(selection, intent, version, page, verify); }
			await open(material ?? { kind: 'quote', selection: selection.contents }, intent, () => selection.isCurrent(), undefined, verify);
		};
		if (kind === 'reading') {
			try {
				const selected = await vscode.commands.executeCommand<{ contents: string; uri: string } | undefined>('_becoder.beacon.takeReadingSelection', id);
				if (!selected) { return; }
				const uri = vscode.Uri.parse(selected.uri);
				if ((uri.scheme !== 'file' && uri.scheme !== 'untitled') || !await allowed(uri, version)) { return; }
				await use({ contents: selected.contents, isCurrent: () => alive && version === epoch }, undefined, undefined,
					() => vscode.commands.executeCommand<boolean>('_becoder.beacon.isReadingSelectionCurrent', id));
			} finally { await vscode.commands.executeCommand('_becoder.beacon.releaseReadingSelection', id); }
			return;
		}
		if (kind === 'auxiliary') {
			const selected = runtime?.captureSelection(id);
			if (selected) { await use(selected, selected.material); }
			return;
		}
		if (kind === 'pdf') {
			const selected = await pdfSelection(id);
			if (selected && await allowed(vscode.Uri.parse(selected.uri), version)) { await use(selected, undefined, selected.firstPage); }
			return;
		}
		if (kind === 'problem') {
			const extension = vscode.extensions.getExtension<{ captureProblemSelection(id: string, includeStatement: boolean): Promise<(Selection & { statement?: string }) | undefined> }>('becoder.oj-connect');
			const selected = extension && await (await extension.activate()).captureProblemSelection(id, action === 'quote');
			if (selected && action === 'translate') { await use(selected); }
			else if (selected?.statement?.trim()) { await use(selected, { kind: 'quote', selection: selected.contents, context: selected.statement }); }
			return;
		}
		const captured = takeAnswer(id);
		if (!captured) { return; }
		const { frozen, selected } = captured;
		if (action === 'translate') { return use(selected); }
		const pair = host.chat()?.quote(frozen.viewKey, frozen.id, frozen.revision);
		if (pair) { await use(selected, { kind: 'quote', ...pair, selection: frozen.text }); }
	}
	async function browser(id: unknown): Promise<void> {
		if (!alive || typeof id !== 'string' || id.length !== 36 || browsers.has(id)) { return; }
		const version = epoch;
		browsers.add(id);
		try {
			const selection = await vscode.commands.executeCommand<BrowserSelection | undefined>('_becoder.beacon.takeBrowserSelection', id);
			const isCurrent = () => alive && version === epoch && browsers.has(id);
			if (!selection || !isCurrent() || !selection.text.trim()) { return; }
			const source = { contents: selection.text, isCurrent };
			if (selection.action === 'translate') { await translate(source, selection.intent, version); }
			if (selection.action === 'quote') { await open({ kind: 'quote', selection: selection.text, blocks: selection.blocks }, selection.intent, isCurrent); }
		} finally {
			browsers.delete(id);
			await vscode.commands.executeCommand('_becoder.beacon.releaseBrowserSelection', id);
		}
	}
	const command = vscode.commands.registerCommand;
	const registrations = [
		registerDiagnosticAnalysis((input, intent) => { void open(input.material, intent, input.isCurrent, input).catch(() => {}); }, () => epoch),
		command('_becoder.beacon.browserSelection', browser),
		command('_becoder.beacon.invalidateBrowserSelection', (id: string) => { browsers.delete(id); }),
		command('_becoder.beacon.auxiliaryAction', (message: { instance: string; type: string }) => {
			if (!runtime || runtime.instance !== message?.instance) { return; }
			if (message.type === 'dispose') { close(message.instance, false); }
			else if (message.type === 'ready') { publishModels(); runtime.publish(); void runtime.refresh(); }
			else { runtime.action(message); }
		}),
		command('becoder.beacon.translateEditorSelection', translateEditor),
		command('becoder.beacon.quotePdfSelection', context => fromMenu(context, 'pdf', 'quote')),
		command('becoder.beacon.translatePdfSelection', context => fromMenu(context, 'pdf', 'translate')),
		command('becoder.beacon.quoteProblemSelection', context => fromMenu(context, 'problem', 'quote')),
		command('becoder.beacon.translateProblemSelection', context => fromMenu(context, 'problem', 'translate')),
		command('becoder.beacon.askAnswerSelection', askAnswer),
		command('becoder.beacon.quoteSelection', context => fromMenu(context, 'answer', 'quote')),
		command('becoder.beacon.translateAnswerSelection', context => fromMenu(context, 'answer', 'translate')),
		command('becoder.beacon.quoteReadingSelection', context => fromMenu(context, 'reading', 'quote')),
		command('becoder.beacon.translateReadingSelection', context => fromMenu(context, 'reading', 'translate')),
		command('becoder.beacon.askAuxiliarySelection', askAuxiliary),
		command('becoder.beacon.quoteAuxiliarySelection', context => fromMenu(context, 'auxiliary', 'quote')),
		command('becoder.beacon.translateAuxiliarySelection', context => fromMenu(context, 'auxiliary', 'translate'))
	];
	return {
		capture(value?: unknown) {
			const candidate = value as Answer | undefined;
			answer = candidate && typeof candidate.text === 'string' && candidate.text.trim() && typeof candidate.captureId === 'string'
				&& host.chat()?.hasAnswer(candidate.viewKey, candidate.id, candidate.revision) ? candidate : undefined;
		},
		publishModels,
		refresh: () => runtime?.refresh(),
		dispose() {
			if (!alive) { return; }
			alive = false; answer = undefined; browsers.clear();
			if (runtime) { close(runtime.instance); }
			for (const disposable of registrations) { disposable.dispose(); }
		}
	};
}
