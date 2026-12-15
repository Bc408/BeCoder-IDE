/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as vscode from 'vscode';
import * as protocol from 'vscode-languageclient/node';
import { randomUUID } from 'crypto';
import { ManagedDocumentRegistry, ManagedDocumentSnapshot } from './managedDocuments';
import { validateWorkspaceEdit } from './workspaceEdits';
import { RequestLifecycle } from './requestLifecycle';

export const currentActionCommand = 'becoder.clangd.applyCurrentAction';
const rejected = () => new Error(vscode.l10n.t('This operation cannot be applied safely to the current document. Changes to other documents are not allowed.'));
interface Action { snapshot: ManagedDocumentSnapshot; edit?: protocol.WorkspaceEdit; command?: protocol.Command }

/** Binds all automatic edits, including delayed server applyEdit, to their original document. */
export class CurrentDocumentEdits {
	private readonly actions = new Map<string, Action>();
	private readonly unresolved = new WeakMap<vscode.CodeAction, { snapshot: ManagedDocumentSnapshot; raw: protocol.CodeAction }>();
	private executing: { action: Action; edits: protocol.WorkspaceEdit[]; rejected: boolean; captureReason: string } | undefined;
	private diagnostics: protocol.PublishDiagnosticsParams | undefined;
	private disposed = false;
	private readonly disposables: vscode.Disposable[] = [];
	constructor(private readonly client: protocol.LanguageClient, private readonly registry: ManagedDocumentRegistry, private readonly serverGeneration: number,
		private readonly requests = new RequestLifecycle(registry, undefined, vscode.CancellationError)) {
		this.disposables.push(client.onNotification(protocol.PublishDiagnosticsNotification.type, params => { this.diagnostics = params; }));
		this.disposables.push(client.onRequest(protocol.ApplyWorkspaceEditRequest.type, params => {
			const execution = this.executing;
			if (this.disposed || !execution || execution.edits.length || validateWorkspaceEdit(params.edit, execution.action.snapshot, registry)) {
				if (execution) { execution.rejected = true; }
				return { applied: false, failureReason: 'BeCoder only allows complete edits to the current document.' };
			}
			execution.edits.push(params.edit);
			return { applied: false, failureReason: execution.captureReason };
		}));
	}
	private check(edit: protocol.WorkspaceEdit | undefined, snapshot: ManagedDocumentSnapshot): void {
		if (this.disposed || !this.registry.isCurrent(snapshot) || (edit && validateWorkspaceEdit(edit, snapshot, this.registry))) { throw rejected(); }
	}
	async rename(document: vscode.TextDocument, position: vscode.Position, newName: string, token: vscode.CancellationToken): Promise<vscode.WorkspaceEdit | undefined> {
		const snapshot = this.registry.capture(document, this.serverGeneration);
		if (this.disposed || !snapshot || token.isCancellationRequested) { return undefined; }
		const edit = await this.client.sendRequest(protocol.RenameRequest.type, {
			textDocument: this.client.code2ProtocolConverter.asTextDocumentIdentifier(document), position: this.client.code2ProtocolConverter.asPosition(position), newName
		}, token);
		if (!edit || token.isCancellationRequested || !this.registry.isCurrent(snapshot)) { return undefined; }
		this.check(edit, snapshot);
		const converted = await this.client.protocol2CodeConverter.asWorkspaceEdit(edit, token);
		if (token.isCancellationRequested || !this.registry.isCurrent(snapshot)) { return undefined; }
		this.check(edit, snapshot);
		return converted;
	}
	async provide(document: vscode.TextDocument, range: vscode.Range, context: vscode.CodeActionContext, token: vscode.CancellationToken): Promise<vscode.CodeAction[]> {
		const snapshot = this.registry.capture(document, this.serverGeneration);
		if (this.disposed || !snapshot || token.isCancellationRequested) { return []; }
		const result = await this.client.sendRequest(protocol.CodeActionRequest.type, {
			textDocument: this.client.code2ProtocolConverter.asTextDocumentIdentifier(document), range: this.client.code2ProtocolConverter.asRange(range),
			context: { diagnostics: this.diagnostics?.version === snapshot.version && this.registry.toSourceUri(this.diagnostics.uri) === snapshot.sourceUri ? this.diagnostics.diagnostics : [], ...(context.only ? { only: [context.only.value] } : {}) }
		}, token);
		if (this.disposed || !result || token.isCancellationRequested || !this.registry.isCurrent(snapshot)) { return []; }
		return Promise.all(result.map(raw => this.convert(raw, snapshot, token)));
	}
	private async convert(raw: protocol.CodeAction | protocol.Command, snapshot: ManagedDocumentSnapshot, token: vscode.CancellationToken): Promise<vscode.CodeAction> {
		const action = protocol.Command.is(raw) ? { title: raw.title, command: raw } : raw;
		const item = await this.client.protocol2CodeConverter.asCodeAction({ ...action, edit: undefined, command: undefined }, token);
		if (this.disposed || token.isCancellationRequested || !this.registry.isCurrent(snapshot) || validateWorkspaceEdit(action.edit ?? {}, snapshot, this.registry)
			|| (action.command && (action.command.command !== 'clangd.applyTweak' || action.edit))) {
			item.disabled = { reason: rejected().message };
			return item;
		}
		if (action.edit || action.command) {
			const id = randomUUID();
			this.actions.set(id, { snapshot, edit: action.edit, command: action.command });
			if (this.actions.size > 128) { this.actions.delete(this.actions.keys().next().value!); }
			item.command = { title: item.title, command: currentActionCommand, arguments: [id] };
		} else if (action.data !== undefined) {
			this.unresolved.set(item, { snapshot, raw: action });
		}
		return item;
	}
	async resolve(item: vscode.CodeAction, token: vscode.CancellationToken): Promise<vscode.CodeAction | undefined> {
		if (this.disposed || token.isCancellationRequested) { return undefined; }
		const binding = this.unresolved.get(item);
		if (!binding) { return item; }
		return this.requests.run(binding.snapshot, token, async () => {
			const raw = await this.client.sendRequest(protocol.CodeActionResolveRequest.type, binding.raw, token);
			if (token.isCancellationRequested || !this.registry.isCurrent(binding.snapshot)) { return undefined; }
			this.check(raw.edit, binding.snapshot);
			return this.convert(raw, binding.snapshot, token);
		});
	}
	async execute(id: string): Promise<void> {
		const action = this.actions.get(id);
		this.actions.delete(id);
		if (!action || this.executing) { throw rejected(); }
		this.check(action.edit, action.snapshot);
		await this.requests.run(action.snapshot, undefined, () => this.apply(action));
	}
	private async apply(action: Action): Promise<void> {
		const transaction = this.executing = { action, edits: action.edit ? [action.edit] : [], rejected: false, captureReason: `becoder-captured-${randomUUID()}` };
		try {
			if (action.command) {
				try {
					await this.client.sendRequest(protocol.ExecuteCommandRequest.type, { command: action.command.command, arguments: action.command.arguments });
				} catch (error) {
					// The bundled clangd applyTweak builds one complete WorkspaceEdit, then
					// reports our explicit applied:false response as this error. Nothing
					// is written until the captured complete response has been validated.
					// ClangdLSPServer.cpp at fc4aad7b5db3fff421df9a9637605b9ca5667881.
					if (!(error instanceof protocol.ResponseError) || error.message !== `edits were not applied: ${transaction.captureReason}` || transaction.edits.length !== 1) { throw error; }
				}
			}
			if (transaction.rejected) { throw rejected(); }
			const native = new vscode.WorkspaceEdit();
			for (const edit of transaction.edits) {
				this.check(edit, action.snapshot);
				const converted = await this.client.protocol2CodeConverter.asWorkspaceEdit(edit);
				for (const [uri, edits] of converted.entries()) { native.set(uri, [...native.get(uri), ...edits]); }
			}
			this.check(undefined, action.snapshot);
			if (transaction.rejected) { throw rejected(); }
			if (native.size && !await vscode.workspace.applyEdit(native)) { throw rejected(); }
		} finally { this.executing = undefined; }
	}
	dispose(): void {
		this.disposed = true;
		this.actions.clear();
		if (this.executing) { this.executing.rejected = true; }
		for (const disposable of this.disposables.splice(0)) { disposable.dispose(); }
	}
}
