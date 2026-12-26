/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import * as vscode from 'vscode';
import { PDFSelectionBridge } from './selectionBridge';
import type { ExtensionMessage } from './messages';

interface PdfSection {
	readonly title: string;
	readonly level: number;
	readonly page: number | undefined;
}

type WebviewMessage =
	| { readonly type: 'ready' }
	| { readonly type: 'loaded'; readonly pageCount: number; readonly pageLabels: readonly string[] | null; readonly outline: readonly PdfSection[] }
	| { readonly type: 'view'; readonly page: number; readonly scale: number }
	| { readonly type: 'open'; readonly target: string }
	| { readonly type: 'becoderPdfDocumentReady'; readonly version: number; readonly pageCount: number }
	| { readonly type: 'becoderPdfSelection' | 'becoderPdfPage' }
	| { readonly type: 'password'; readonly incorrect: boolean; readonly load: number }
	| { readonly type: 'error' };

// Quick input shows one prompt at a time, so a new one would close the one shown, e.g. in a diff of
// two encrypted versions
let passwordPrompts: Promise<unknown> = Promise.resolve();

export function activate(context: vscode.ExtensionContext) {
	const manager = new PdfPreviewManager(context.extensionUri, context.subscriptions);
	return {
		captureSelection: (captureId?: string) => manager.captureSelection(captureId),
		listPages: () => manager.listPages(),
		readPage: (id: string, version: string, page: number) => manager.readPage(id, version, page),
	};
}

/**
 * Opens PDF files in {@link PdfPreview previews}, and runs the commands and shows the status of the
 * preview that is active.
 */
class PdfPreviewManager implements vscode.CustomReadonlyEditorProvider {

	private readonly _pageEntry = vscode.window.createStatusBarItem('status.pdfPreview.page', vscode.StatusBarAlignment.Right, 102);
	private readonly _zoomEntry = vscode.window.createStatusBarItem('status.pdfPreview.zoom', vscode.StatusBarAlignment.Right, 101);
	private _active: PdfPreview | undefined;
	private readonly _previews = new Map<string, PdfPreview>();
	private _hasOutline = false;

	constructor(private readonly _extensionRoot: vscode.Uri, subscriptions: vscode.Disposable[]) {
		this._pageEntry.name = vscode.l10n.t("PDF Page");
		this._pageEntry.tooltip = vscode.l10n.t("Go to Page");
		this._pageEntry.command = 'pdfPreview.goToPage';
		this._zoomEntry.name = vscode.l10n.t("PDF Zoom");
		this._zoomEntry.tooltip = vscode.l10n.t("Select Zoom Level");
		this._zoomEntry.command = 'pdfPreview.selectZoom';

		const commands: Record<string, (preview: PdfPreview) => unknown> = {
			'pdfPreview.zoomIn': preview => preview.post({ type: 'zoom', value: 1 }),
			'pdfPreview.zoomOut': preview => preview.post({ type: 'zoom', value: -1 }),
			'pdfPreview.selectZoom': preview => this._selectZoom(preview),
			'pdfPreview.goToPage': preview => this._goToPage(preview),
			'pdfPreview.goToSection': preview => this._goToSection(preview),
			'pdfPreview.sidebar': preview => preview.post({ type: 'sidebar' }),
			'pdfPreview.rotate': preview => preview.post({ type: 'rotate' }),
			'pdfPreview.find': preview => preview.post({ type: 'find' }),
			'pdfPreview.findNext': preview => preview.post({ type: 'next', previous: false }),
			'pdfPreview.findPrevious': preview => preview.post({ type: 'next', previous: true }),
			'pdfPreview.saveAs': () => vscode.commands.executeCommand('workbench.action.files.saveAs'),
		};
		subscriptions.push(
			this._pageEntry,
			this._zoomEntry,
			vscode.window.registerCustomEditorProvider('pdf.view', this, { supportsMultipleEditorsPerDocument: true, webviewOptions: { retainContextWhenHidden: true } }),
			...Object.entries(commands).map(([id, run]) => vscode.commands.registerCommand(id, () => this._active && run(this._active))),
		);
	}

	public openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
		return { uri, dispose: () => { } };
	}

	public resolveCustomEditor(document: vscode.CustomDocument, panel: vscode.WebviewPanel): void {
		const preview: PdfPreview = new PdfPreview(this._extensionRoot, document.uri, panel, () => this._update(preview));
		this._previews.set(preview.id, preview);
		this._update(preview);
	}

	private _update(preview: PdfPreview): void {
		if (preview.bridge.closed) {
			this._previews.delete(preview.id);
		}
		const active = preview.isActive ? preview : this._active === preview ? undefined : this._active;
		if (active !== this._active) {
			this._active = active;
		}
		if (this._hasOutline !== !!active?.outline.length) {
			this._hasOutline = !this._hasOutline;
			void vscode.commands.executeCommand('setContext', 'pdfPreview.hasOutline', this._hasOutline);
		}
		if (active?.pageCount) {
			this._pageEntry.text = vscode.l10n.t("Page {0} of {1}", active.page, active.pageCount);
			this._zoomEntry.text = `${Math.round(active.scale * 100)}%`;
			this._pageEntry.show();
			this._zoomEntry.show();
		} else {
			this._pageEntry.hide();
			this._zoomEntry.hide();
		}

	}

	private async _selectZoom(preview: PdfPreview): Promise<void> {
		const pick = await vscode.window.showQuickPick([
			{ label: vscode.l10n.t("Fit Width"), value: 'page-width' },
			{ label: vscode.l10n.t("Fit Page"), value: 'page-fit' },
			...[0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map(scale => ({ label: `${scale * 100}%`, value: String(scale) })),
		], { placeHolder: vscode.l10n.t("Select zoom level") });
		if (pick) {
			preview.post({ type: 'zoom', value: pick.value });
		}
	}

	private async _goToPage(preview: PdfPreview): Promise<void> {
		const page = await vscode.window.showInputBox({
			prompt: vscode.l10n.t("Type a page number between 1 and {0}", preview.pageCount),
			// Page labels take precedence over page numbers, so start with the label of the current page
			value: preview.pageLabels?.[preview.page - 1] || String(preview.page),
			validateInput: value => preview.isPage(value) ? undefined : vscode.l10n.t("This document has no page {0}.", value),
		});
		if (page) {
			preview.post({ type: 'goToPage', page });
		}
	}

	private async _goToSection(preview: PdfPreview): Promise<void> {
		const pick = await vscode.window.showQuickPick(preview.outline.map((section, index) => ({
			label: '\u00a0'.repeat(section.level * 4) + section.title,
			description: section.page ? vscode.l10n.t("Page {0}", section.page) : undefined,
			index,
		})), { placeHolder: vscode.l10n.t("Go to a section of the document") });
		if (pick) {
			preview.post({ type: 'goToSection', index: pick.index });
		}
	}

	public async captureSelection(captureId?: string) {
		const preview = this._active;
		if (!preview?.isActive || (captureId !== undefined && (typeof captureId !== 'string' || !captureId))) {
			return undefined;
		}
		const captured = await preview.bridge.capture(captureId).catch(() => undefined);
		if (!captured) {
			return undefined;
		}
		const isCurrent = () => this._active === preview && preview.isActive && preview.bridge.current(captured.version);
		return isCurrent() ? {
			uri: preview.resource.toString(), contents: captured.text,
			firstPage: captured.firstPage, lastPage: captured.lastPage, isCurrent,
		} : undefined;
	}

	public listPages() {
		return Array.from(this._previews.values(), preview => ({
			id: preview.id, kind: 'pdf', uri: preview.resource.toString(), title: preview.panel.title || 'PDF',
			version: String(preview.bridge.version), pageCount: preview.bridge.pageCount,
			...(!preview.bridge.pageCount ? { reason: 'beacon-page-not-ready' } : {}),
		}));
	}

	public async readPage(id: string, version: string, pageNumber: number) {
		const preview = this._previews.get(id);
		const page = this.listPages().find(item => item.id === id);
		if (!preview || !page) {
			throw new Error('beacon-page-closed');
		}
		if (page.version !== version) {
			throw new Error('beacon-page-changed');
		}
		try {
			const { text } = await preview.bridge.readPage(pageNumber);
			if (!preview.bridge.current(Number(version))) {
				throw new Error(preview.bridge.closed ? 'beacon-page-closed' : 'beacon-page-changed');
			}
			return { ...page, pageNumber, contents: text, totalCharacters: text.length };
		} catch (error) {
			if (error instanceof Error && error.message.startsWith('pdf-selection-')) {
				throw new Error(error.message.replace('pdf-selection-', 'beacon-page-'));
			}
			throw error;
		}
	}
}

/**
 * Shows a PDF file in a webview with pdf.js, and reloads it when the file changes.
 */
class PdfPreview {

	public pageCount = 0;
	public pageLabels: readonly string[] | null = null;
	public outline: readonly PdfSection[] = [];
	public page = 1;
	public scale = 1;
	public readonly id = `pdf:${randomUUID()}`;
	public readonly bridge: PDFSelectionBridge;

	private readonly _disposables: vscode.Disposable[] = [];
	private _reloadTimer: ReturnType<typeof setTimeout> | undefined;
	private _passwordPrompt: vscode.CancellationTokenSource | undefined;
	private _loads = 0;
	private _isDisposed = false;

	constructor(
		extensionRoot: vscode.Uri,
		public readonly resource: vscode.Uri,
		public readonly panel: vscode.WebviewPanel,
		private readonly _onDidChange: () => void,
	) {
		this.bridge = new PDFSelectionBridge((message: unknown) => panel.webview.postMessage(message), () => !this._isDisposed);
		const root = vscode.Uri.joinPath(extensionRoot, 'preview-out');
		panel.webview.options = { enableScripts: true, localResourceRoots: [root] };

		const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.joinPath(resource, '..'), '*'));
		const reload = (uri: vscode.Uri) => {
			if (uri.toString() === resource.with({ fragment: '' }).toString()) {
				this._scheduleReload();
			}
		};
		this._disposables.push(
			watcher, watcher.onDidChange(reload), watcher.onDidCreate(reload), watcher.onDidDelete(reload),
			panel.webview.onDidReceiveMessage((message: WebviewMessage) => this._onMessage(message)),
			panel.onDidChangeViewState(() => _onDidChange()),
			panel.onDidDispose(() => this._dispose()),
		);
		panel.webview.html = getHtml(panel.webview, root);
	}

	public get isActive(): boolean {
		return !this._isDisposed && this.panel.active && this.panel.visible;
	}

	/**
	 * Whether `value` is the number or the label of a page.
	 */
	public isPage(value: string): boolean {
		const page = Number(value);
		return !!this.pageLabels?.includes(value) || (Number.isInteger(page) && page >= 1 && page <= this.pageCount);
	}

	public post(message: ExtensionMessage): void {
		if (!this._isDisposed) {
			void this.panel.webview.postMessage(message);
		}
	}

	private async _onMessage(message: WebviewMessage): Promise<void> {
		switch (message.type) {
			case 'ready':
				// A new webview, e.g. after the editor was hidden, shows no document yet
				if (this._loads) {
					this.bridge.invalidate();
				}
				this._clear();
				void this._load();
				break;
			case 'loaded':
				({ pageCount: this.pageCount, pageLabels: this.pageLabels, outline: this.outline } = message);
				break;
			case 'view':
				({ page: this.page, scale: this.scale } = message);
				break;
			case 'open':
				return this._openSibling(message.target);
			case 'becoderPdfDocumentReady':
				this.bridge.ready(message.version);
				this.bridge.documentReady(message.version, message.pageCount);
				return;
			case 'becoderPdfPage':
			case 'becoderPdfSelection':
				this.bridge.receive(message);
				return;
			case 'password': {
				this._passwordPrompt?.cancel();
				const prompt = this._passwordPrompt = new vscode.CancellationTokenSource();
				const answer = passwordPrompts.then(() => prompt.token.isCancellationRequested ? undefined : vscode.window.showInputBox({
					password: true,
					ignoreFocusOut: true,
					prompt: message.incorrect
						? vscode.l10n.t("The password is incorrect. Enter the password of {0}.", basename(this.resource))
						: vscode.l10n.t("Enter the password of {0}.", basename(this.resource)),
				}, prompt.token));
				passwordPrompts = answer.catch(() => undefined);
				const password = await answer;
				prompt.dispose();
				// The load tells the webview whether the answer is for the document it shows
				return this.post(password === undefined
					? { type: 'message', text: vscode.l10n.t("The PDF is protected with a password."), load: message.load }
					: { type: 'password', password, load: message.load });
			}
			case 'error':
				this._clear();
				this.post({ type: 'message', text: vscode.l10n.t("The file is not a valid PDF document.") });
				break;
		}
		this._onDidChange();
	}

	private _clear(): void {
		this.pageCount = 0;
		this.pageLabels = null;
		this.outline = [];
	}

	private async _load(): Promise<void> {
		const load = ++this._loads;
		const data = await vscode.workspace.fs.readFile(this.resource).then(undefined, () => new Uint8Array());
		if (this._isDisposed || load !== this._loads) {
			return; // A newer read started meanwhile
		}
		if (this.pageCount && !isCompletePdf(data)) {
			return; // Keep showing the document while the file is being written
		}
		// A prompt for the password of the previous version is no longer needed
		this._passwordPrompt?.cancel();
		// Send a copy: a Node.js buffer would be sent as JSON, and a view would send all of the
		// buffer it is part of
		const config = vscode.workspace.getConfiguration('pdf', this.resource);
		const zoom = config.get('defaultZoomValue', 'auto');
		this.post({
			type: 'load', data: new Uint8Array(data), version: this.bridge.version,
			zoom: Number(zoom) > 0 ? String(Number(zoom) / 100) : zoom,
			sidebar: config.get('sidebarViewOnLoad', 0), fragment: this.resource.fragment,
		});
	}

	private _scheduleReload(): void {
		clearTimeout(this._reloadTimer);
		this._loads++;
		this.bridge.invalidate();
		this._passwordPrompt?.cancel();
		this._reloadTimer = setTimeout(() => void this._load(), 100);
	}

	private async _openSibling(target: string): Promise<void> {
		if (this.resource.scheme !== 'file' || typeof target !== 'string') {
			return;
		}
		try {
			const url = new URL(target);
			const name = decodeURIComponent(url.pathname.slice('/sibling/'.length));
			if (url.origin !== 'https://pdf.invalid' || !url.pathname.startsWith('/sibling/') || url.search || !/^[^/\\:\x00-\x1f]+\.pdf$/i.test(name)) {
				return;
			}
			const uri = vscode.Uri.joinPath(this.resource, '..', name);
			if ((await lstat(uri.fsPath)).isFile() && !this._isDisposed) {
				await vscode.commands.executeCommand('vscode.open', uri.with({ fragment: decodeURIComponent(url.hash.slice(1)) }));
			}
		} catch {
			// An invalid, missing or non-local target is not a navigation request.
		}
	}

	private _dispose(): void {
		this._isDisposed = true;
		this.bridge.dispose();
		clearTimeout(this._reloadTimer);
		this._passwordPrompt?.cancel();
		vscode.Disposable.from(...this._disposables).dispose();
		this._onDidChange();
	}
}

/**
 * Whether `data` has the PDF signature in its first and the end of file marker in its last 1024
 * bytes. A file that is still being written lacks the marker.
 */
function isCompletePdf(data: Uint8Array): boolean {
	const text = (start: number, end?: number) => String.fromCharCode(...data.subarray(start, end));
	return text(0, 1024 + 5).includes('%PDF-') && text(-1024).includes('%%EOF');
}

function basename(resource: vscode.Uri): string {
	return resource.path.slice(resource.path.lastIndexOf('/') + 1);
}

function getHtml(webview: vscode.Webview, root: vscode.Uri): string {
	const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
	const rootUri = webview.asWebviewUri(root).toString();
	return `<!DOCTYPE html>
<html lang="${vscode.env.language}">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' 'wasm-unsafe-eval'; worker-src blob:; connect-src ${webview.cspSource}; img-src ${webview.cspSource} blob: data:; style-src ${webview.cspSource}; font-src ${webview.cspSource} data:">
	<link rel="stylesheet" href="${rootUri}/index.css">
</head>
<body>
	<div id="viewerContainer" tabindex="0"><div id="viewer" class="pdfViewer"></div></div>
	<div id="message" role="alert"></div>
	<script type="module" src="${rootUri}/index.js" nonce="${nonce}"></script>
</body>
</html>`;
}
