/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import { test } from 'node:test';
import vm from 'vm';

const extensionRoot = path.resolve(import.meta.dirname, '../../../extensions/aadityanarayan.code-snap');
const extensionSource = fs.readFileSync(path.join(extensionRoot, 'src/extension.js'), 'utf8');
const snapSource = fs.readFileSync(path.join(extensionRoot, 'webview/src/snap.js'), 'utf8')
	.replace(/^import .*;\r?\n/m, '')
	.replace(/^export /gm, '');
const require = createRequire(import.meta.url);

async function createSnapshot(language: string, write: () => Promise<void>) {
	const information: string[] = [];
	const errors: string[] = [];
	let start: (() => Promise<void>) | undefined;
	let receive: ((message: { type: string }) => Promise<void>) | undefined;
	const panel = {
		webview: {
			html: '',
			onDidReceiveMessage(handler: typeof receive) { receive = handler; }
		},
		onDidDispose() { }
	};
	const vscode = {
		env: { language },
		Uri: { file: (value: string) => value },
		ViewColumn: { Beside: 2 },
		window: {
			createWebviewPanel: () => panel,
			onDidChangeTextEditorSelection: () => ({ dispose() { } }),
			showInformationMessage: (message: string) => information.push(message),
			showErrorMessage: (message: string) => errors.push(message)
		},
		commands: { registerCommand(_id: string, handler: typeof start) { start = handler; } }
	};
	const extensionModule = { exports: {} as { activate(context: { subscriptions: unknown[]; extensionPath: string }): void } };
	vm.runInNewContext(extensionSource, {
		module: extensionModule,
		require: (id: string) => id === 'vscode' ? vscode : id === './util' ? { readHtml: async () => '' } : require(id)
	}, { filename: path.join(extensionRoot, 'src/extension.js') });
	extensionModule.exports.activate({ subscriptions: [], extensionPath: extensionRoot });
	assert.ok(start);
	await start();
	assert.ok(receive);
	const windowNode = { style: { resize: 'horizontal' } };
	const flash = { style: { display: 'none', opacity: '1' } };
	const variables: Record<string, string> = {};
	const writeStarted = Promise.withResolvers<void>();
	const takeSnap: (config: object) => Promise<void> = vm.runInNewContext(snapSource + '\n takeSnap;', {
		$: (selector: string) => selector === '#window' ? windowNode : selector === '#flash-fx' ? flash : {},
		$$: () => [],
		redraw() { },
		once: async () => { },
		setVar: (name: string, value: string) => variables[name] = value,
		acquireVsCodeApi: () => ({ postMessage: (message: { type: string }) => receive!(message) }),
		domtoimage: { toPng: async () => 'data:image/png;base64,aW1hZ2U=' },
		Blob, atob, Uint8Array,
		ClipboardItem: class { },
		navigator: { clipboard: { write: () => { writeStarted.resolve(); return write(); } } }
	}, { filename: path.join(extensionRoot, 'webview/src/snap.js') });
	return {
		information, errors, windowNode, variables, writeStarted: writeStarted.promise,
		take: () => takeSnap({ shutterAction: 'copy', target: 'container', backgroundColor: '#abb8c3' })
	};
}

test('CodeSnap notifies after the clipboard confirms the image write', async () => {
	const clipboard = Promise.withResolvers<void>();
	const snapshot = await createSnapshot('zh-cn', () => clipboard.promise);
	const taking = snapshot.take();
	await snapshot.writeStarted;
	assert.deepStrictEqual(snapshot.information, [], 'An unfinished clipboard write is not a successful copy');
	clipboard.resolve();
	await taking;
	assert.deepStrictEqual(snapshot.information, ['代码截图已复制到剪贴板，可直接粘贴。']);
	assert.deepStrictEqual(snapshot.errors, []);
});

test('CodeSnap uses English for the copied notification in an English interface', async () => {
	const snapshot = await createSnapshot('en', async () => { });
	await snapshot.take();
	assert.deepStrictEqual(snapshot.information, ['Code screenshot copied to clipboard. Ready to paste.']);
	assert.deepStrictEqual(snapshot.errors, []);
});

test('CodeSnap reports a rejected clipboard write without a success toast and restores the preview', async () => {
	const snapshot = await createSnapshot('zh-cn', async () => { throw new Error('Clipboard access denied'); });
	await snapshot.take();
	assert.deepStrictEqual(snapshot.information, []);
	assert.strictEqual(snapshot.errors.length, 1);
	assert.strictEqual(snapshot.windowNode.style.resize, 'horizontal');
	assert.strictEqual(snapshot.variables['container-background-color'], '#abb8c3');
});
