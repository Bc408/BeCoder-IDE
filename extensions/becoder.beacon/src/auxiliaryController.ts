/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { AuxiliaryRuntime } from './auxiliaryRuntime';
import type { AuxModels } from './auxiliaryProtocol';
import type { AuxMaterial } from './auxiliaryTasks';
import type { ChatRuntime, SelectionCapture } from './chatRuntime';
import { settingsError, type Connections } from './connections';
import type { BeaconContextClient } from './context';
import { registerDiagnosticAnalysis } from './diagnosticAnalysis';

interface Host {
	extensionUri: vscode.Uri;
	connections: Connections;
	native: BeaconContextClient;
	chat(): ChatRuntime | undefined;
	visible(): boolean;
	captureDraft(): () => boolean;
	settings(): Promise<void>;
	addSelection(capture: () => Promise<SelectionCapture | undefined>): Promise<void>;
}
interface Selection { contents: string; isCurrent(): boolean }
interface PdfSelection extends Selection { uri: string; firstPage?: number }
interface Answer { captureId: string; viewKey: string; id: number; revision: number; text: string }
interface BrowserSelection { action: 'ask' | 'translate'; text: string; intent: number }
const windowCommand = '_becoder.beacon.auxiliary';
const invoke = <T = void>(message: unknown) => vscode.commands.executeCommand<T>(windowCommand, message);

function captureId(context: unknown): string | undefined {
	const id = (context as { beCoderCaptureId?: unknown } | undefined)?.beCoderCaptureId;
	return typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id) ? id : undefined;
}

async function pdfSelection(id?: string): Promise<PdfSelection | undefined> {
	const extension = vscode.extensions.getExtension<{ captureSelection(id?: string): Promise<PdfSelection | undefined> }>('becoder.pdf');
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
			lookup: async (word, signal) => {
				const root = vscode.Uri.joinPath(host.extensionUri, 'resources', 'dictionary');
				return (await import('./offlineDictionary')).lookupWord(root.fsPath, word, signal);
			},
			connection: () => host.connections.translationConnection('selection'),
			translate: async (...args) => (await import('./selectionTranslation')).translateSelection(...args)
		});
		return owner;
	}
	async function open(material: AuxMaterial, intent: number, isCurrent: () => boolean, diagnostic?: Parameters<AuxiliaryRuntime['open']>[2]): Promise<void> {
		if (!alive || !Number.isSafeInteger(intent) || intent <= 0 || !isCurrent()) { return; }
		const version = epoch;
		if (material.kind !== 'word') { await host.connections.ensureLoaded(); }
		if (!alive || version !== epoch) { return; }
		const current = await invoke<number>({ type: 'current', intent });
		if (!alive || version !== epoch || !isCurrent()) { return; }
		const owner = runtime ??= create();
		// Start mounting the workbench panel before publishing. Neither an admission nor a competing
		// rejection waits on its ready promise. Failed creation retires all siblings.
		void invoke({ type: 'open', instance: owner.instance, intent }).then(undefined, () => failed(owner.instance));
		owner.open(material, intent, diagnostic, current === intent);
		// The picker can refresh independently. A blocked credential store must not block local reading.
		if (material.kind === 'word') { void host.connections.ensureLoaded().catch(() => {}); }
	}
	async function translate(selection: Selection, intent: number, version: number, page?: number): Promise<void> {
		const { classifySelection } = await import('./selectionTranslation');
		if (!alive || version !== epoch || !selection.isCurrent() || !selection.contents.trim()) { return; }
		const { raw, word } = classifySelection(selection.contents);
		const input: AuxMaterial = word ? { kind: 'word', raw, word }
			: { kind: 'translation', raw, page };
		await open(input, intent, () => selection.isCurrent());
	}
	async function fromMenu(context: unknown, kind: 'pdf' | 'problem' | 'quote' | 'answer'): Promise<void> {
		const id = captureId(context);
		if (!alive || !id) { return; }
		const version = epoch;
		const intent = await invoke<number>({ type: 'intent', captureId: id });
		if (!alive || version !== epoch || !intent) { return; }
		if (kind === 'pdf') {
			const selection = await pdfSelection(id);
			if (!alive || version !== epoch || !selection) { return; }
			try { await vscode.commands.executeCommand('_becoder.beacon.context', 'checkPageAccess', { source: vscode.Uri.parse(selection.uri).fsPath }); }
			catch {
				if (alive && version === epoch) { void vscode.window.showInformationMessage(vscode.l10n.t('This page is excluded from Beacon access.')); }
				return;
			}
			return translate(selection, intent, version, selection.firstPage);
		}
		if (kind === 'problem') {
			const extension = vscode.extensions.getExtension<{ captureProblemSelection(id: string): Promise<Selection | undefined> }>('becoder.oj-connect');
			const selection = extension && await (await extension.activate()).captureProblemSelection(id);
			if (selection) { await translate(selection, intent, version); }
			return;
		}
		const frozen = answer;
		if (!frozen || frozen.captureId !== id) { return; }
		answer = undefined;
		const current = () => host.visible() && !!host.chat()?.hasAnswer(frozen.viewKey, frozen.id, frozen.revision);
		if (!current()) { return; }
		if (kind === 'answer') { return translate({ contents: frozen.text, isCurrent: current }, intent, version); }
		const pair = host.chat()?.quote(frozen.viewKey, frozen.id, frozen.revision);
		if (pair) { await open({ kind: 'quote', ...pair, selection: frozen.text }, intent, current); }
	}
	async function browser(id: unknown): Promise<void> {
		if (!alive || typeof id !== 'string' || id.length !== 36 || browsers.has(id)) { return; }
		const version = epoch;
		browsers.add(id);
		const currentDraft = host.captureDraft();
		try {
			const selection = await vscode.commands.executeCommand<BrowserSelection | undefined>('_becoder.beacon.takeBrowserSelection', id);
			const isCurrent = () => alive && browsers.has(id);
			if (!selection || !isCurrent() || !selection.text.trim()) { return; }
			const source = { contents: selection.text, isCurrent };
			if (selection.action === 'translate') { await translate(source, selection.intent, version); }
			if (selection.action === 'ask' && currentDraft()) {
				const canFocus = async () => {
					try { return await invoke<number>({ type: 'current', intent: selection.intent }) === selection.intent; }
					catch { return false; }
				};
				await host.addSelection(async () => ({ ...source, canFocus, uri: vscode.Uri.parse('becoder-selection:browser'), name: vscode.l10n.t('Browser selection') }));
			}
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
		command('becoder.beacon.askPdfSelection', context => host.addSelection(async () => {
			const id = captureId(context);
			if (context !== undefined && !id) { return; }
			const result = await pdfSelection(id);
			return result && { ...result, uri: vscode.Uri.parse(result.uri), name: vscode.l10n.t('PDF selection') };
		})),
		command('becoder.beacon.translatePdfSelection', context => fromMenu(context, 'pdf')),
		command('becoder.beacon.translateProblemSelection', context => fromMenu(context, 'problem')),
		command('becoder.beacon.translateAnswerSelection', context => fromMenu(context, 'answer')),
		command('becoder.beacon.quoteSelection', context => fromMenu(context, 'quote'))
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
