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

async function createColdPanel(options: { selected?: boolean; copy?: () => Promise<void>; immediateReady?: boolean; complete?: boolean } = {}) {
	const messages: { type: string; startLine?: number }[] = [];
	const errors: string[] = [];
	const roundtrips: Promise<unknown>[] = [];
	const copying: Promise<unknown>[] = [];
	let start!: () => Promise<void>;
	let receive: ((message: { type: string }) => Promise<void>) | undefined;
	let select: (() => void) | undefined;
	let dispose!: () => void;
	let page: { send(message: object): void } | undefined;
	let copies = 0;
	let html = '';
	const editor = { options: { tabSize: 4 }, selection: { start: { line: 0 } }, selections: [{ isEmpty: options.selected === false }], document: { uri: { path: '/first.cpp' } } };
	const panel = {
		webview: {
			get html() { return html; },
			set html(value: string) { html = value; if (options.immediateReady && receive) { roundtrips.push(receive({ type: 'ready' })); } },
			postMessage(message: { type: string }) { messages.push(message); page?.send(message); return Promise.resolve(true); },
			onDidReceiveMessage(handler: typeof receive) { receive = handler; return { dispose() { receive = undefined; } }; }
		},
		onDidDispose(handler: () => void) { dispose = handler; return { dispose() { } }; }
	};
	const vscode = {
		env: { language: 'en' }, Uri: { file: (value: string) => value }, ViewColumn: { Beside: 2 }, workspace: { name: 'coding' },
		window: {
			activeTextEditor: editor,
			createWebviewPanel: () => panel,
			onDidChangeTextEditorSelection(handler: (event: { selections: typeof editor.selections }) => unknown) {
				select = () => { roundtrips.push(Promise.resolve(handler({ selections: editor.selections }))); };
				return { dispose() { select = undefined; } };
			},
			showErrorMessage: (message: string) => errors.push(message),
			showInformationMessage() { }
		},
		commands: {
			registerCommand(_id: string, handler: typeof start) { start = handler; },
			executeCommand: () => { copies++; const result = Promise.resolve(options.copy?.()); copying.push(result); return result; }
		}
	};
	const extensionModule = { exports: {} as { activate(context: { subscriptions: unknown[]; extensionPath: string }): void } };
	vm.runInNewContext(extensionSource, {
		module: extensionModule,
		require: (id: string) => id === 'vscode' ? vscode : id === './util' ? {
			readHtml: async () => '<html></html>',
			getSettings: (_group: string, keys: string[]) => Object.fromEntries(keys.map(key => [key, {
				realLineNumbers: true, tabSize: 4, shutterAction: 'copy', target: 'container'
			}[key]]))
		} : require(id)
	}, { filename: path.join(extensionRoot, 'src/extension.js') });
	extensionModule.exports.activate({ subscriptions: [], extensionPath: extensionRoot });
	await start();
	return {
		messages, errors, editor,
		get copies() { return copies; },
		get selectionListening() { return !!select; },
		select: () => select?.(),
		dispose: () => dispose(),
		settle: async () => { await Promise.all(roundtrips); await Promise.all(copying); },
		loadFrontend() {
			const nodes = new Map<string, { style: object; click?: () => Promise<void>; addEventListener(type: string, callback: () => Promise<void>): void; [key: string]: unknown }>();
			const node = (id: string) => {
				if (!nodes.has(id)) { nodes.set(id, { style: {}, addEventListener(type: string, callback: () => Promise<void>) { this[type] = callback; } }); }
				return nodes.get(id)!;
			};
			const listeners = new Map<string, (event: object) => void>();
			let pasted = 0;
			let copied = 0;
			const pageContext = vm.createContext({
				$: node, $$: () => [], setVar() { }, redraw() { }, once: async () => { }, pasteCode() { },
				window: { addEventListener: (type: string, callback: (event: object) => void) => listeners.set(type, callback) },
				document: { readyState: options.complete ? 'complete' : 'interactive', addEventListener() { }, execCommand: () => pasted++ },
				acquireVsCodeApi: () => ({ postMessage: (message: { type: string }) => { if (receive) { roundtrips.push(receive(message)); } } }),
				domtoimage: { toPng: async () => 'data:image/png;base64,aW1hZ2U=' },
				Blob, atob, Uint8Array, ClipboardItem: class { },
				navigator: { clipboard: { write: async () => copied++ } }
			});
			page = { send: message => listeners.get('message')?.({ data: message }) };
			const index = fs.readFileSync(path.join(extensionRoot, 'webview/src/index.js'), 'utf8').replace(/^import .*;\r?\n/gm, '');
			vm.runInContext(snapSource + '\n' + index, pageContext);
			return {
				get pasted() { return pasted; },
				get copied() { return copied; },
				load: () => listeners.get('load')?.({}),
				take: () => node('#save').click?.()
			};
		}
	};
}

test('CodeSnap waits for a cold page before delivering the first selection', async () => {
	const host = await createColdPanel();
	assert.strictEqual(host.messages.length, 0, 'A page without its listener cannot consume the initial update');
	const page = host.loadFrontend();
	assert.strictEqual(host.copies, 0, 'The asynchronous image library must finish loading first');
	page.load();
	await host.settle();
	assert.strictEqual(page.pasted, 1);
	await page.take();
	assert.strictEqual(page.copied, 1);
	assert.deepStrictEqual(host.errors, []);
});

test('CodeSnap reads the current selection when the delayed page becomes ready', async () => {
	const host = await createColdPanel();
	host.editor.selection.start.line = 9;
	host.select();
	const page = host.loadFrontend();
	page.load();
	await host.settle();
	assert.strictEqual(host.copies, 1);
	assert.strictEqual(host.messages[0].startLine, 9);
	assert.strictEqual(page.pasted, 1);
});

test('CodeSnap opened without a selection waits for a later selection', async () => {
	const host = await createColdPanel({ selected: false });
	const page = host.loadFrontend();
	await page.take();
	page.load();
	await host.settle();
	assert.strictEqual(host.copies, 0);
	host.editor.selections[0].isEmpty = false;
	host.select();
	await host.settle();
	assert.strictEqual(page.pasted, 1);
	await page.take();
	assert.strictEqual(page.copied, 1);
});

test('CodeSnap installs the ready handler before a fast page can load', async () => {
	const host = await createColdPanel({ immediateReady: true });
	await host.settle();
	assert.strictEqual(host.messages.length, 1);
	assert.strictEqual(host.messages[0].type, 'update');
	assert.deepStrictEqual(host.errors, []);
});

test('CodeSnap initializes a page whose load event has already finished', async () => {
	const host = await createColdPanel({ complete: true });
	const page = host.loadFrontend();
	await host.settle();
	assert.strictEqual(page.pasted, 1);
	assert.strictEqual(host.copies, 1);
});

test('CodeSnap discards a clipboard completion after its panel closes', async () => {
	const copying = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	const host = await createColdPanel({ copy: () => { started.resolve(); return copying.promise; } });
	const page = host.loadFrontend();
	page.load();
	await started.promise;
	host.dispose();
	copying.resolve();
	await host.settle();
	assert.strictEqual(host.messages.length, 0);
	assert.strictEqual(host.selectionListening, false);
});
