/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type * as vscode from 'vscode';
import { ConnectionError, ConnectionErrors, ErrorCodes, LSPErrorCodes, ResponseError } from 'vscode-languageserver-protocol';
import { ManagedDocumentRegistry } from '../../src/managedDocuments';
import { isExpectedCancellation, RequestLifecycle } from '../../src/requestLifecycle';

class ClientCancellation extends Error {}

function fixture() {
	const registry = new ManagedDocumentRegistry();
	const document = { uri: { scheme: 'vscode-notebook-cell', toString: () => 'cell:/a' }, version: 1, languageId: 'cpp', isClosed: false } as unknown as vscode.TextDocument;
	registry.select(document);
	const snapshot = registry.capture(document)!;
	const controller = new AbortController();
	const requests = new RequestLifecycle(registry, controller.signal, ClientCancellation);
	const token = { isCancellationRequested: false };
	return { registry, document, snapshot, controller, requests, token };
}

test('rejects late resolve and edits before delivery, including a same-URI replacement', async () => {
	const { registry, document, snapshot, requests, token } = fixture();
	let release!: () => void;
	const wait = new Promise<void>(resolve => release = resolve);
	let appliedEdits = 0;
	const pending = requests.run(snapshot, token, async () => { await wait; return () => appliedEdits++; });
	registry.select({ ...document });
	release();
	(await pending)?.();
	assert.strictEqual(appliedEdits, 0);
	assert.strictEqual(await requests.run(snapshot, token, () => assert.fail('stale resolve must not start')), undefined);
});

test('discards returned values and typed cancellations only after cancellation or expiry', async () => {
	for (const error of [new ResponseError(LSPErrorCodes.RequestCancelled, 'cancel'),
		new ResponseError(LSPErrorCodes.ServerCancelled, 'server'), new ClientCancellation()]) {
		const { registry, snapshot, requests, token } = fixture();
		await assert.rejects(requests.run(snapshot, token, () => { throw error; }), reason => reason === error);
		assert.strictEqual(await requests.run(snapshot, token, () => { token.isCancellationRequested = true; throw error; }), undefined);
		token.isCancellationRequested = false;
		assert.strictEqual(await requests.run(snapshot, token, () => { registry.configurationChanged(); throw error; }), undefined);
	}
	const { snapshot, requests, token } = fixture();
	assert.strictEqual(await requests.run(snapshot, token, () => { token.isCancellationRequested = true; return 'late'; }), undefined);
});

test('connection release requires both explicit retirement and an invalid old generation', async () => {
	for (const error of [new ResponseError(ErrorCodes.PendingResponseRejected, 'pending'),
		new ResponseError(ErrorCodes.ConnectionInactive, 'inactive'), new ConnectionError(ConnectionErrors.Closed, 'closed'),
		new ConnectionError(ConnectionErrors.Disposed, 'disposed')]) {
		assert.strictEqual(isExpectedCancellation(error, true, true, false), false);
		assert.strictEqual(isExpectedCancellation(error, true, false, true), false);
		const { registry, snapshot, requests, controller, token } = fixture();
		await assert.rejects(requests.run(snapshot, token, () => { throw error; }), reason => reason === error);
		assert.strictEqual(await requests.run(snapshot, token, () => {
			registry.serverChanged(); controller.abort(); throw error;
		}), undefined);
	}
});

test('does not suppress current failures, message lookalikes or real errors during retirement', async () => {
	for (const error of [new Error('Request cancelled'), Object.assign(new Error('Connection is disposed.'), { code: ConnectionErrors.Disposed }),
		new ResponseError(LSPErrorCodes.RequestFailed, 'real failure'), new ConnectionError(ConnectionErrors.AlreadyListening, 'listening')]) {
		const { registry, snapshot, requests, controller, token } = fixture();
		await assert.rejects(requests.run(snapshot, token, () => { throw error; }), reason => reason === error);
		await assert.rejects(requests.run(snapshot, token, () => {
			registry.serverChanged(); controller.abort(); throw error;
		}), reason => reason === error);
	}
});
