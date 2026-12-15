/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ManagedDocumentRegistry } from '../../src/managedDocuments';

test('snapshots reject changed versions, configuration, server and same-URI replacement objects', () => {
	const registry = new ManagedDocumentRegistry();
	const document = { uri: { toString: () => 'vscode-notebook-cell:/notes#one', scheme: 'vscode-notebook-cell' }, version: 1, languageId: 'cpp', isClosed: false, getText: () => 'int a;' } as any;
	registry.select(document);
	const first = registry.capture(document)!;
	assert.ok(registry.isCurrent(first));
	document.version++;
	assert.ok(!registry.isCurrent(first));
	const changed = registry.capture(document)!;
	registry.configurationChanged();
	assert.ok(!registry.isCurrent(changed));
	const configured = registry.capture(document)!;
	registry.serverChanged(); assert.ok(!registry.isCurrent(configured));
	const running = registry.capture(document)!;
	registry.select({ ...document }); assert.ok(!registry.isCurrent(running));
	assert.strictEqual(registry.capture(document), undefined);
});

test('a background request never changes the selected program', () => {
	const registry = new ManagedDocumentRegistry();
	const a = { uri: { toString: () => 'vscode-notebook-cell:/notes#one', scheme: 'vscode-notebook-cell' }, version: 1, languageId: 'cpp', isClosed: false, getText: () => '' } as any;
	registry.select(a);
	assert.strictEqual(registry.capture({ ...a }), undefined);
	assert.ok(registry.capture(a));
	registry.select(undefined); assert.strictEqual(registry.capture(a), undefined);
});
test('protocol file URIs map encoded drive letters back to the real document', () => {
	const registry = new ManagedDocumentRegistry();
	const document = { uri: { toString: () => 'vscode-notebook-cell:/notes.bcnb#one' } } as any;
	registry.select(document); registry.bindProtocolUri('file:///c%3A/private/program.cpp');
	assert.strictEqual(registry.toSourceUri('file:///C:/private/program.cpp'), document.uri.toString());
	assert.strictEqual(registry.toSourceUri('file:///C:/private/header.h'), 'file:///C:/private/header.h');
});

test('an old service cannot capture the newly selected document, even after returning to the same object', () => {
	const registry = new ManagedDocumentRegistry();
	const document = { uri: { toString: () => 'vscode-notebook-cell:/notes#one', scheme: 'vscode-notebook-cell' }, version: 1, languageId: 'cpp', isClosed: false, getText: () => 'int a;' } as any;
	registry.select(document);
	const generation = registry.capture(document)!.serverGeneration;
	document.version++;
	assert.ok(registry.capture(document, generation));
	registry.serverChanged();
	assert.strictEqual(registry.capture(document, generation), undefined);
	assert.ok(registry.capture(document));
});


test('a missing or replaced real file invalidates snapshots before watcher delivery', t => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-identity-'));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
	const file = path.join(directory, 'a.cpp');
	fs.writeFileSync(file, 'int a;');
	const registry = new ManagedDocumentRegistry();
	const document = { uri: { scheme: 'file', fsPath: file, toString: () => pathToFileURL(file).toString() }, version: 1, languageId: 'cpp', isClosed: false, getText: () => 'int a;' } as any;
	registry.select(document);
	const snapshot = registry.capture(document)!;
	assert.ok(registry.isCurrent(snapshot));
	fs.renameSync(file, path.join(directory, 'old.cpp'));
	assert.strictEqual(registry.capture(document), undefined);
	assert.ok(!registry.isCurrent(snapshot));
	fs.writeFileSync(file, 'int a;');
	assert.strictEqual(registry.capture(document, snapshot.serverGeneration), undefined, 'the old process cannot bind a request to a replaced file');
	registry.serverChanged();
	registry.select(document);
	assert.ok(registry.capture(document));
	assert.ok(!registry.isCurrent(snapshot), 'a new file at the same path is a different lifetime');
});
