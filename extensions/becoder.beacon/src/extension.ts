/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { randomBytes } from 'crypto';
import * as vscode from 'vscode';
import { registerAuxiliary } from './auxiliaryController';
import { Connections, settingsError } from './connections';
import { DictionarySettings } from './dictionarySettings';
import { isProvider } from './connection';
import type { SettingsCommand } from './modelConfiguration';
import { BeaconContextClient, withPdfPages, type PdfPageApi } from './context';
import type { StatementTranslationTicket } from 'becoder-oj-connect';
import type { ChatRuntime, SelectionCapture } from './chatRuntime';
import type { TranslationRetryGate } from './translation';

let shutdown: (() => Promise<void>) | undefined;

export function deactivate(): Promise<void> | undefined { return shutdown?.(); }

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	let view: vscode.WebviewView | undefined;
	let configurationPanel: vscode.WebviewPanel | undefined;
	let settingsStamp = '';
	let alive = true;
	const native = new BeaconContextClient(withPdfPages(async (operation, input) => vscode.commands.executeCommand('_becoder.beacon.context', operation, input), () => {
		const pdf = vscode.extensions.getExtension<PdfPageApi>('becoder.pdf');
		return pdf?.isActive && typeof pdf.exports?.listPages === 'function' && typeof pdf.exports?.readPage === 'function' ? pdf.exports : undefined;
	}));
	const connectionLog = vscode.window.createOutputChannel(vscode.l10n.t('Beacon Connections'));
	context.subscriptions.push(connectionLog);
	const connections = new Connections(context, publish, event => connectionLog.appendLine(JSON.stringify(event)));
	const translationJobs = new Map<string, AbortController>();
	let translationRetries: TranslationRetryGate | undefined;
	let connectionsReady = false;
	let settingsContext: typeof native.state | undefined;
	let settingsContextRevision = 0;
	let chat: ChatRuntime | undefined;
	let chatLoad: Promise<ChatRuntime> | undefined;
	let restoring: ChatRuntime | undefined;
	let failed = false;
	let readyView: vscode.WebviewView | undefined;
	let closing: Promise<void> | undefined;
	const dictionary = new DictionarySettings(context.secrets, state => {
		if (alive) { void configurationPanel?.webview.postMessage({ type: 'dictionaryState', state }); }
	});
	const auxiliary = registerAuxiliary({ extensionUri: context.extensionUri, connections, native, chat: () => chat, visible: () => !!readyView?.visible, settings: openSettings, dictionary, dictionarySettings: () => openSettings(true), editorSelection, addSelection });
	context.subscriptions.push(auxiliary);

	async function ensureConnections(): Promise<void> {
		await connections.ensureLoaded();
		connectionsReady = true;
		publishSettings();
	}
	function settingsBusy(): boolean {
		return !settingsContext || settingsContext.runtimeBusy || !!chat?.busy();
	}
	function publishSettings(): void {
		if (!alive || !configurationPanel || !connectionsReady) { return; }
		const message = { type: 'settingsSnapshot', settings: connections.settings, context: settingsContext, busy: settingsBusy() };
		const stamp = JSON.stringify(message);
		if (settingsStamp !== stamp) { settingsStamp = stamp; void configurationPanel.webview.postMessage(message); }
	}
	function publish(): void {
		if (!alive) { return; }
		auxiliary.publishModels();
		if (chat) { chat.publish(); } else { publishSettings(); }
	}
	async function refreshSettingsContext(): Promise<void> {
		if (!alive || !configurationPanel) { return; }
		const panel = configurationPanel, revision = ++settingsContextRevision;
		settingsContext = undefined;
		publishSettings();
		// Keep model editing available, but never test a provider on an unknown runtime state.
		const scope = await native.readScope().catch(() => undefined);
		if (!alive || panel !== configurationPanel || revision !== settingsContextRevision) { return; }
		settingsContext = scope;
		publishSettings();
	}
	async function refreshContext(): Promise<void> {
		if (alive) { await Promise.all([refreshSettingsContext(), chat?.refreshContext(), auxiliary.refresh()]); }
	}

	function loadState(): void {
		if (alive && readyView) { void readyView.webview.postMessage({ type: 'chatLoad', state: failed ? 'failed' : 'loading' }); }
	}
	async function loadChat(current: () => boolean): Promise<ChatRuntime> {
		const [{ createChatRuntime }] = await Promise.all([import('./chatRuntime'), ensureConnections()]);
		if (!current()) { throw new Error('beacon-closed'); }
		await native.refresh();
		if (!current()) { throw new Error('beacon-closed'); }
		if (native.state.busy && !native.state.runtimeBusy) { await native.setBusy(false); }
		if (native.state.activeId) { await native.release(); }
		if (!current()) { throw new Error('beacon-closed'); }
		const binding = await native.bindHistory();
		if (!current()) { throw new Error('beacon-closed'); }
		const runtime = createChatRuntime({
			context, native, connections, changeSettings, publishSettings,
			active: current, closing: () => !alive,
			get webview() { return alive ? readyView?.webview : undefined; }
		}, binding);
		restoring = runtime;
		try {
			await runtime.restore();
			if (!current()) { throw new Error('beacon-closed'); }
		} catch (error) {
			if (alive) { await runtime.dispose(); }
			throw error;
		} finally { restoring = undefined; }
		chat = runtime;
		runtime.publish();
		return runtime;
	}
	function ensureChat(): Promise<ChatRuntime> {
		if (chat) { return Promise.resolve(chat); }
		if (!chatLoad) {
			failed = false;
			loadState();
			const origin = view;
			const current = () => alive && (!origin || view === origin);
			chatLoad = loadChat(current).catch(error => {
				if (current()) { failed = true; loadState(); }
				throw error;
			}).finally(() => {
				chatLoad = undefined;
				// A replacement page can become ready before the old binding is released.
				if (!current() && alive && readyView) { void ensureChat().catch(() => undefined); }
			});
		}
		return chatLoad;
	}

	function editorSelection(resource?: vscode.Uri): SelectionCapture | undefined {
		const editor = vscode.window.activeTextEditor;
		if (!editor || editor.selection.isEmpty || (resource && resource.toString() !== editor.document.uri.toString())) { return; }
		const { document, selection } = editor;
		const { version } = document;
		const contents = document.getText(selection);
		if (!contents.trim()) { return; }
		const notebook = vscode.workspace.notebookDocuments.find(book => book.getCells().some(cell => cell.document === document));
		return {
			uri: notebook?.uri ?? document.uri, contents, name: vscode.l10n.t('Editor selection'),
			isCurrent: () => vscode.window.activeTextEditor === editor && !document.isClosed && document.version === version
				&& (editor.selection === selection || selection.isEqual(editor.selection))
		};
	}

	async function addSelection(selected: SelectionCapture | undefined): Promise<void> {
		if (!alive || !selected) { return; }
		const origin = view, target = chat?.viewKey();
		let owner: typeof native.state;
		try { owner = chat ? native.captureScope() : await native.readScope(); }
		catch { void vscode.window.showInformationMessage(vscode.l10n.t('The selected page is no longer available. Select the text again.')); return; }
		if (!alive || !selected.isCurrent() || (origin && view !== origin)) { return; }
		const runtime = await ensureChat().catch(() => undefined);
		if (!runtime) {
			if (alive && !origin && !view && selected.isCurrent() && native.matchesWorkspace(owner)) { await vscode.commands.executeCommand('becoder.beacon.chat.focus'); }
			return;
		}
		if (!alive || (origin && view !== origin) || !native.matchesWorkspace(owner) || !selected.isCurrent()) { return; }
		await runtime.addSelection({ ...selected, isCurrent: () => alive && (!origin || view === origin) && selected.isCurrent() }, target ?? runtime.initialViewKey);
	}

	async function close(): Promise<void> {
		alive = false;
		auxiliary.dispose();
		dictionary.dispose();
		for (const job of translationJobs.values()) { job.abort(); }
		connections.dispose();
		// If restore is in flight, shutdown owns its cleanup and any release failure.
		const owner = chat ?? restoring;
		if (owner && chatLoad) { await chatLoad.catch(() => undefined); }
		await owner?.dispose();
	}
	const stop = () => closing ??= close();
	shutdown = stop;

	function html(webview: vscode.Webview, surface: 'chat' | 'configuration' = 'chat'): string {
		const dist = vscode.Uri.joinPath(context.extensionUri, 'dist');
		webview.options = { enableScripts: true, localResourceRoots: [dist] };
		const nonce = randomBytes(18).toString('base64');
		const asset = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(dist, name));
		return `<!DOCTYPE html><html lang="${vscode.env.language.startsWith('zh') ? 'zh-CN' : 'en'}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' 'wasm-unsafe-eval'; worker-src blob:; connect-src ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; img-src ${webview.cspSource} data:;"><link rel="stylesheet" href="${asset('beacon.css')}"></head><body data-surface="${surface}"><div id="root"></div><script nonce="${nonce}" src="${asset('beacon.js')}"></script></body></html>`;
	}
	async function changeSettings(message: unknown, webview: vscode.Webview | undefined): Promise<void> {
		const command = message as SettingsCommand;
		if (!command || typeof command !== 'object' || !Number.isSafeInteger(command.requestId)) { return; }
		try {
			if (command.type === 'testProvider' && settingsBusy()) { throw new Error('settings-pending'); }
			await connections.apply(command);
			if (!alive) { return; }
			if (webview === view?.webview && ['saveKey', 'saveConnection', 'saveModel', 'confirmModels', 'removeModel', 'toggleProvider', 'selectModel'].includes(command.type)) { chat?.notice(chat.busy() ? vscode.l10n.t('Model settings changes will take effect in the next response.') : vscode.l10n.t('Model settings saved.')); }
			publish();
			void webview?.postMessage({ type: 'settingsResult', requestId: command.requestId, ok: true });
		} catch (error) {
			const text = settingsError(error);
			if (webview === view?.webview) { chat?.notice(text); }
			publish();
			void webview?.postMessage({ type: 'settingsResult', requestId: command.requestId, ok: false, error: text });
		}
	}
	function loadSettings(): Promise<void> {
		void refreshContext();
		return ensureConnections();
	}
	let translationRequested = false;
	let settingsReady = false;
	function showTranslation(): void {
		if (translationRequested && settingsReady && configurationPanel) {
			translationRequested = false;
			void configurationPanel.webview.postMessage({ type: 'showTranslation' });
		}
	}
	function openSettings(translation = false): Promise<void> {
		if (translation === true) { translationRequested = true; }
		if (configurationPanel) { configurationPanel.reveal(vscode.ViewColumn.Active); showTranslation(); return loadSettings(); }
		const panel = vscode.window.createWebviewPanel('becoder.beacon.settings', vscode.l10n.t('Beacon Settings'), vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true });
		configurationPanel = panel;
		settingsStamp = '';
		const received = panel.webview.onDidReceiveMessage((message: unknown) => {
			if (!alive || configurationPanel !== panel || !message || typeof message !== 'object') { return; }
			const type = (message as { type?: string }).type;
			if (type === 'ready') {
				settingsReady = true; settingsStamp = ''; publishSettings(); showTranslation();
				void dictionary.refresh();
			}
			else if (type === 'dictionaryCommand') {
				const { requestId, action, key } = message as { requestId?: number; action?: unknown; key?: unknown };
				if (!settingsReady || !Number.isSafeInteger(requestId)) { return; }
				void dictionary.command(action, key).then(result => {
					if (alive && configurationPanel === panel) { void panel.webview.postMessage({ type: 'dictionaryResult', requestId, result }); }
				});
			}
			else if (type === 'openChat') { void vscode.commands.executeCommand('becoder.beacon.chat.focus'); }
			else if (!connectionsReady) { return; }
			else if (type === 'connectionKey') {
				const input = message as { requestId?: number; revision?: number; action?: string; provider?: unknown };
				const provider = input.provider === undefined ? 'deepseek' : input.provider;
				if (!isProvider(provider) || !Number.isSafeInteger(input.requestId) || !Number.isSafeInteger(input.revision) || !['copy', 'reveal'].includes(input.action ?? '')) { return; }
				void (async () => {
					try {
						const key = await connections.accessKey(input.action as 'copy' | 'reveal', input.revision!, provider);
						if (alive && configurationPanel === panel) { await panel.webview.postMessage({ type: 'connectionKey', provider, requestId: input.requestId, revision: input.revision, ...(input.action === 'reveal' ? { key } : { copied: true }) }); }
					} catch (error) {
						if (alive && configurationPanel === panel) { await panel.webview.postMessage({ type: 'connectionKey', provider, requestId: input.requestId, revision: input.revision, error: settingsError(error) }); }
					}
				})();
			}
			else { void changeSettings(message, panel.webview); }
		});
		const disposed = panel.onDidDispose(() => {
			connections.closeSettings(); received.dispose(); disposed.dispose();
			if (configurationPanel === panel) {
				configurationPanel = undefined; settingsReady = false; translationRequested = false; dictionary.cancelTest();
			}
		});
		context.subscriptions.push(panel, received, disposed);
		panel.webview.html = html(panel.webview, 'configuration');
		return loadSettings();
	}

	context.subscriptions.push(
		vscode.commands.registerCommand('_becoder.beacon.translateProblem', async (ticket: StatementTranslationTicket, requestId: string) => {
			if (!alive || typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId) || !ticket?.source || !['en', 'zh-CN'].includes(ticket.targetLanguage) || translationJobs.has(requestId)) { throw new Error('translation-invalid-source'); }
			const controller = new AbortController(); translationJobs.set(requestId, controller);
			// Abort the caller immediately; a concurrent settings panel still owns the shared refresh.
			const cancelled = Promise.withResolvers<never>();
			const abort = () => cancelled.reject(controller.signal.reason);
			controller.signal.addEventListener('abort', abort, { once: true });
			try {
				const [{ translateStatement, TranslationRetryGate }] = await Promise.race([Promise.all([import('./translation'), ensureConnections()]), cancelled.promise]);
				controller.signal.throwIfAborted();
				const retries = translationRetries ??= new TranslationRetryGate(() => connections.translationConnection(), async ticketId => { await vscode.commands.executeCommand('_becoder.ojConnect.statementCache', 'validateTranslation', { ticketId }); });
				const connection = connections.translationConnection();
				return await translateStatement(ticket, connection, controller.signal, (completed, total, phase) => { void vscode.commands.executeCommand('_becoder.ojConnect.translationProgress', { requestId, completed, total, phase }); }, {
					diagnostic: event => connectionLog.appendLine(JSON.stringify({ type: 'translation', requestId, provider: connection.provider, ...event })),
					retry: signal => retries.wait(requestId, connection, signal)
				});
			}
			finally { controller.signal.removeEventListener('abort', abort); translationJobs.delete(requestId); }
		}),
		vscode.commands.registerCommand('_becoder.beacon.retryProblemTranslation', (requestId: string) => { translationRetries?.resume(requestId); }),
		vscode.commands.registerCommand('_becoder.beacon.cancelProblemTranslation', (requestId: string) => { translationJobs.get(requestId)?.abort(); }),
		vscode.commands.registerCommand('_becoder.beacon.contextChanged', refreshContext),
		vscode.commands.registerCommand('_becoder.beacon.shutdown', stop),
		vscode.commands.registerCommand('_becoder.beacon.flush', () => chat?.flush()),
		vscode.window.onDidChangeWindowState(async state => {
			if (state.focused) { await refreshContext(); }
		}),
		vscode.workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('beacon.webEnabled')) { chat?.webAccessChanged(); }
		}),
		{ dispose: () => { void stop().catch(() => { /* deactivate returns the same rejection to the host. */ }); } },
		vscode.commands.registerCommand('becoder.beacon.open', async () => {
			if (failed && view?.visible) { await ensureChat().catch(() => undefined); }
			else if (view?.visible) {
				await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
			} else {
				await vscode.commands.executeCommand('becoder.beacon.chat.focus');
			}
		}),
		vscode.commands.registerCommand('becoder.beacon.settings', openSettings),
		vscode.commands.registerCommand('becoder.beacon.askSelection', (resource?: vscode.Uri) => addSelection(editorSelection(resource))),
		vscode.window.registerWebviewViewProvider('becoder.beacon.chat', {
			resolveWebviewView(resolved) {
				view = resolved; readyView = undefined; auxiliary.capture();
				const webview = resolved.webview;
				const receiveDisposable = webview.onDidReceiveMessage((message: unknown) => {
					if (!alive || view !== resolved || !message || typeof message !== 'object') { return; }
					const { type } = message as { type?: string };
					if (type === 'ready') {
						readyView = resolved;
						if (chat) { chat.publish(); }
						else if (chatLoad) { loadState(); }
						else { void ensureChat().catch(() => undefined); }
					} else if (type === 'retryChat' && failed) { void ensureChat().catch(() => undefined); }
					else if (type === 'settings') { void openSettings(); }
					else if (readyView === resolved && type === 'answerSelection') { auxiliary.capture(message); }
					else if (readyView === resolved) { chat?.receive(message); }
				});
				const dropDisposable = webview.onDidDropResources?.(event => {
					if (alive && readyView === resolved) { void chat?.drop(event.uris, event.isExternal); }
				});
				const disposed = resolved.onDidDispose(() => {
					receiveDisposable.dispose(); dropDisposable?.dispose(); disposed.dispose();
					if (view === resolved) { view = undefined; readyView = undefined; auxiliary.capture(); }
				});
				webview.html = html(webview);
			}
		}, { webviewOptions: { retainContextWhenHidden: true } })
	);
}
