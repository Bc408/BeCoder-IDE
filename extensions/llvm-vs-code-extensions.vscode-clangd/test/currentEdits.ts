/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import * as protocol from 'vscode-languageclient/node';
import { CurrentDocumentEdits } from '../src/currentDocumentEdits';
import { ManagedDocumentRegistry } from '../src/managedDocuments';

/** Exercises complete server transactions, including late and unsolicited edits. */
export async function verifyCurrentEdits(document: vscode.TextDocument): Promise<void> {
	const original = document.getText();
	const registry = new ManagedDocumentRegistry();
	registry.select(document);
	const source = document.uri.toString();
	const change = { range: protocol.Range.create(0, 0, 0, 0), newText: 'UNEXPECTED' };
	const local = { changes: { [source]: [change] } };
	const foreign = { changes: { [source]: [change], 'file:///other.h': [change] } };
	let apply!: (params: protocol.ApplyWorkspaceEditParams) => protocol.ApplyWorkspaceEditResult;
	let respond: (method: string) => unknown = () => [];
	let disposedHandlers = 0;
	let converting: (() => Promise<void>) | undefined;
	const client = {
		onNotification: () => ({ dispose() { disposedHandlers++; } }),
		onRequest: (_type: unknown, handler: typeof apply) => { apply = handler; return { dispose() { disposedHandlers++; } }; },
		sendRequest: (type: { method: string }) => Promise.resolve().then(() => respond(type.method)),
		code2ProtocolConverter: { asTextDocumentIdentifier: () => ({ uri: source }), asPosition: () => ({ line: 0, character: 0 }), asRange: () => protocol.Range.create(0, 0, 0, 0) },
		protocol2CodeConverter: {
			asCodeAction: (raw: protocol.CodeAction) => Promise.resolve(new vscode.CodeAction(raw.title)),
			asWorkspaceEdit: async (raw: protocol.WorkspaceEdit) => { await converting?.(); const result = new vscode.WorkspaceEdit(); for (const [uri, edits] of Object.entries(raw.changes ?? {})) { result.set(vscode.Uri.parse(uri), edits.map(edit => new vscode.TextEdit(new vscode.Range(edit.range.start.line, edit.range.start.character, edit.range.end.line, edit.range.end.character), edit.newText))); } return Promise.resolve(result); }
		}
	} as unknown as protocol.LanguageClient;
	const edits = new CurrentDocumentEdits(client, registry, registry.capture(document)!.serverGeneration);
	const cancellation = new vscode.CancellationTokenSource();
	const provide = () => edits.provide(document, new vscode.Range(0, 0, 0, 0), { diagnostics: [], only: undefined, triggerKind: vscode.CodeActionTriggerKind.Invoke }, cancellation.token);
	const command = { title: 'Tweak', command: 'clangd.applyTweak', arguments: [] };
	const id = (action: vscode.CodeAction) => action.command!.arguments![0] as string;
	try {
		assert.strictEqual(apply({ edit: local }).applied, false, 'Unsolicited applyEdit cannot edit');
		respond = () => foreign;
		await assert.rejects(edits.rename(document, new vscode.Position(0, 0), 'x', cancellation.token), /current document|当前文档/);
		respond = () => { registry.configurationChanged(); return local; };
		assert.strictEqual(await edits.rename(document, new vscode.Position(0, 0), 'x', cancellation.token), undefined);
		respond = () => [{ title: 'Foreign', edit: foreign }, { title: 'Resource', edit: { documentChanges: [{ kind: 'create', uri: source }] } }, { title: 'Mixed', edit: local, command }, { title: 'Unknown', command: { ...command, command: 'server.unsupported' } }];
		assert.ok((await provide()).every(action => action.disabled && !action.command && !action.edit));
		respond = () => [{ title: 'Resolve', data: {} }];
		const [unresolved] = await provide();
		respond = () => { registry.configurationChanged(); return { title: 'Late', edit: local }; };
		assert.strictEqual(await edits.resolve(unresolved, cancellation.token), undefined);
		respond = () => [{ title: 'Cancel resolve', data: {} }];
		const [cancelled] = await provide();
		const cancelError = new protocol.ResponseError(protocol.LSPErrorCodes.RequestCancelled, 'cancelled');
		respond = () => { throw cancelError; };
		await assert.rejects(edits.resolve(cancelled, cancellation.token), error => error === cancelError);
		respond = () => { registry.configurationChanged(); throw cancelError; };
		assert.strictEqual(await edits.resolve(cancelled, cancellation.token), undefined);
		assert.strictEqual(document.getText(), original);
		for (const scenario of ['foreign', 'twice', 'late', 'failed']) {
			respond = () => [{ title: scenario, command }];
			const [action] = await provide();
			respond = () => {
				apply({ edit: scenario === 'foreign' ? foreign : local });
				if (scenario === 'twice') { apply({ edit: local }); }
				if (scenario === 'late') { registry.configurationChanged(); }
				if (scenario === 'failed') { throw new Error('command failed'); }
			};
			await assert.rejects(edits.execute(id(action)), /current document|当前文档|command failed/);
			assert.strictEqual(document.getText(), original);
		}
		respond = () => [{ title: 'Late second applyEdit', command }];
		const [lateSecond] = await provide();
		let entered!: () => void, release!: () => void;
		const paused = new Promise<void>(resolve => entered = resolve);
		const resume = new Promise<void>(resolve => release = resolve);
		converting = async () => { entered(); await resume; };
		respond = () => { apply({ edit: local }); };
		const pending = edits.execute(id(lateSecond));
		await paused;
		apply({ edit: foreign });
		release();
		await assert.rejects(pending, /current document|当前文档/);
		converting = undefined;
		assert.strictEqual(document.getText(), original, 'A second edit during conversion rejects the entire transaction');
		respond = () => [{ title: 'Expired', edit: local }];
		const [expired] = await provide();
		registry.configurationChanged();
		await assert.rejects(edits.execute(id(expired)), /current document|当前文档/);
		cancellation.cancel();
		assert.deepStrictEqual(await provide(), []);
	} finally { edits.dispose(); cancellation.dispose(); }
	assert.strictEqual(disposedHandlers, 2, 'Disposal removes server handlers');
	assert.strictEqual(apply({ edit: local }).applied, false, 'A disposed transaction rejects server edits');
	respond = () => [{ title: 'Retired', edit: local }];
	const retired = new vscode.CancellationTokenSource();
	try {
		assert.deepStrictEqual(await edits.provide(document, new vscode.Range(0, 0, 0, 0), { diagnostics: [], only: undefined, triggerKind: vscode.CodeActionTriggerKind.Invoke }, retired.token), [], 'A retired service cannot create new actions');
	} finally { retired.dispose(); }
	assert.strictEqual(document.getText(), original, 'Rejected complete edits never write a local subset');
	console.log('NATIVE PASS complete-edit rejection, stale rename/resolve, resource/mixed/unknown actions, unsolicited applyEdit and disposal');
}
