/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import markdownService from '../markdownService';
import { localizeLabels } from './labels';
import { randomBytes, randomUUID } from 'crypto';
import { panelMessage, safeState, type PanelState, type PanelAction } from './model';
import { notifyError, userError } from '../messages';

export function labels(): Record<string, string> {
	return localizeLabels(message => vscode.l10n.t(message));
}

export class Panel implements vscode.Disposable {
	readonly panel: vscode.WebviewPanel;
	private readonly subscriptions: vscode.Disposable[] = [];
	private closed = false;
	private selectionVersion = 0;
	private frozenCaptureId?: string;
	private readonly pendingSelections = new Map<string, (captureId?: string, contents?: unknown, statement?: unknown) => void>();
	constructor(context: vscode.ExtensionContext, readonly state: PanelState, action: (value: PanelAction) => Promise<void>, onClose: () => void, readingColumn: vscode.ViewColumn = vscode.ViewColumn.Beside, recordLayoutId?: string) {
		const resources = vscode.Uri.joinPath(context.extensionUri, 'dist');
		const configuration = vscode.workspace.getConfiguration('becoder.ojConnect');
		state.acmMode = configuration.get<boolean>('acmMode', false) === true;
		// This private option is only forwarded for our record view. Do not serialize
		// the ticket into the webview state or resolve a stale column in the extension.
		const showOptions = state.kind === 'record' && recordLayoutId !== undefined
			? { viewColumn: vscode.ViewColumn.Active, preserveFocus: true, recordLayoutId }
			: { viewColumn: readingColumn, preserveFocus: true };
		this.panel = vscode.window.createWebviewPanel('becoder.ojConnect.' + state.kind, state.kind === 'problem' ? state.problem!.title : state.record ? '#' + state.record.id : state.sourceName, showOptions, { enableScripts: true, localResourceRoots: [resources] });
		const webview = this.panel.webview, nonce = randomBytes(20).toString('hex');
		const resource = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(resources, name));
		webview.html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; script-src 'nonce-${nonce}' 'wasm-unsafe-eval'; connect-src ${webview.cspSource}; worker-src blob:;"><link rel="stylesheet" href="${resource('katex.min.css')}"><link rel="stylesheet" href="${resource('webview.css')}"></head><body><main id="app"></main><script nonce="${nonce}">window.__OJ_STATE__=${safeState(state)};</script><script nonce="${nonce}" src="${resource('webview.js')}"></script></body></html>`;
		this.subscriptions.push(webview.onDidReceiveMessage(raw => {
			if (this.closed) { return; }
			if (raw?.type === 'problemSelectionFrozen') {
				if (this.state.kind === 'problem' && raw.version === this.selectionVersion && Object.keys(raw).length === 3
					&& typeof raw.captureId === 'string' && /^[a-f0-9-]{36}$/i.test(raw.captureId)) {
					this.frozenCaptureId = raw.captureId;
				}
				return;
			}
			if (raw?.type === 'problemSelection') {
				if (Object.keys(raw).length === (Object.hasOwn(raw, 'statement') ? 5 : 4)) { this.pendingSelections.get(raw.request)?.(raw.captureId, raw.contents, raw.statement); }
				return;
			}
			const request = raw && raw.type === 'ojAction' && typeof raw.uuid === 'string' && /^[a-f0-9-]{36}$/i.test(raw.uuid) && Object.keys(raw).length === 3 ? raw : undefined;
			const value = panelMessage(request ? request.data : raw); if (!value) { return; }
			if (value.action === 'ready') { this.invalidateSelections(); this.update({}); return; }
			const respond = (error?: string, data?: unknown) => { if (request && !this.closed) { void webview.postMessage({ uuid: request.uuid, data, error }); } };
			const operation = value.action === 'renderContent' ? value.format === 'markdown' ? markdownService.renderTree(value.content, this.state.problem?.ref.site === 'lanqiao') : markdownService.renderHtmlTree(value.content, this.state.problem?.ref.url ?? 'https://invalid.invalid/') : action(value);
			void operation.then(data => respond(undefined, data), error => {
				const message = userError(error); void notifyError(error); respond(message);
			});
		}), vscode.workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('becoder.ojConnect.acmMode')) { this.update({ acmMode: vscode.workspace.getConfiguration('becoder.ojConnect').get<boolean>('acmMode', false) === true }); }
		}), this.panel.onDidDispose(() => { this.closed = true; this.invalidateSelections(); onClose(); this.subscriptions.splice(0).forEach(value => value.dispose()); }));
	}
	get isActiveProblem(): boolean {
		return !this.closed && this.state.kind === 'problem' && this.panel.active && this.panel.visible;
	}
	private invalidateSelections(): void {
		this.selectionVersion++;
		this.frozenCaptureId = undefined;
		for (const finish of this.pendingSelections.values()) { finish(); }
	}
	async captureProblemSelection(captureId: string, includeStatement: boolean) {
		const version = this.selectionVersion;
		const isCurrent = () => this.isActiveProblem && this.selectionVersion === version;
		if (!isCurrent() || !captureId || captureId !== this.frozenCaptureId) { return undefined; }
		this.frozenCaptureId = undefined;
		const request = randomUUID();
		const selection = await new Promise<{ contents: string; statement?: string } | undefined>(resolve => {
			const finish = (id?: string, text?: unknown, statement?: unknown) => {
				if (!this.pendingSelections.delete(request)) { return; }
				clearTimeout(timer);
				if (id !== captureId || typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 8 * 1024 * 1024) { resolve(undefined); return; }
				if (!includeStatement) { resolve({ contents: text }); return; }
				resolve(typeof statement === 'string' && statement.trim() && Buffer.byteLength(statement) <= 8 * 1024 * 1024 ? { contents: text, statement } : undefined);
			};
			const timer = setTimeout(() => finish(), 5000);
			this.pendingSelections.set(request, finish);
			try {
				void this.panel.webview.postMessage({ type: 'captureProblemSelection', request, captureId, includeStatement }).then(sent => { if (!sent) { finish(); } }, () => finish());
			} catch { finish(); }
		});
		return selection && isCurrent() ? { ...selection, isCurrent } : undefined;
	}
	update(value: Partial<PanelState>): void {
		if (this.closed) { return; }
		// Compiler catalogue updates reuse the same bodies and samples; a fresh statement does not.
		if (this.state.kind === 'problem' && ((Object.hasOwn(value, 'locale') && value.locale !== this.state.locale)
			|| (value.problem && (value.problem.bodies !== this.state.problem?.bodies || value.problem.samples !== this.state.problem?.samples)))) {
			this.invalidateSelections();
		}
		Object.assign(this.state, value);
		if (this.state.kind === 'problem' && value.problem) { this.panel.title = value.problem.title; }
		if (this.state.kind === 'record' && value.record) { this.panel.title = '#' + value.record.id; }
		const state = this.state.kind === 'problem' ? { ...this.state, selectionVersion: this.selectionVersion } : this.state;
		void this.panel.webview.postMessage({ type: 'state', state });
	}
	reveal(readingColumn?: vscode.ViewColumn): void { if (!this.closed) { this.panel.reveal(readingColumn, true); } }
	dispose(): void { this.panel.dispose(); }
}
