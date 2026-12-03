/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import type { SourcePreparationRequest } from 'becoder-source';
import { selectDisplayText } from './localize';

export function readSourceTemplate(): string | undefined {
	const configuration = vscode.workspace.getConfiguration(undefined, null);
	const enabled = configuration.inspect<boolean>('becoder.templateEnabled');
	if ((enabled?.globalValue ?? enabled?.defaultValue ?? false) !== true) { return undefined; }
	const setting = configuration.inspect<unknown>('becoder.template');
	const value = setting?.globalValue !== undefined ? setting.globalValue : setting?.defaultValue;
	if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 1 || !Object.hasOwn(value, 'body')) { throw invalidTemplate(); }
	const body = (value as { body: unknown }).body;
	if (typeof body === 'string') { return body; }
	if (Array.isArray(body) && body.every(line => typeof line === 'string')) { return body.join('\n'); }
	throw invalidTemplate();
}

function invalidTemplate(): Error {
	// allow-any-unicode-next-line
	return new Error(selectDisplayText('Set becoder.template to an object containing only body (a string or string array).', '请将 becoder.template 设置为仅含 body 的对象，body 为字符串或字符串数组。'));
}

function eligible(document: vscode.TextDocument, initialVersion: number | undefined, editor: vscode.TextEditor): boolean {
	return initialVersion !== undefined && !document.isClosed && vscode.workspace.textDocuments.includes(document)
		&& document.version === initialVersion && !document.isDirty && document.getText() === ''
		&& editor.document === document && vscode.window.visibleTextEditors.includes(editor);
}

export async function initializeSourceTemplate(document: vscode.TextDocument, initialVersion: number | undefined, editor: vscode.TextEditor, body: string, request: SourcePreparationRequest, assertSourceCurrent: () => void): Promise<void> {
	const check = () => { request.signal.throwIfAborted(); request.assertCurrent(); assertSourceCurrent(); };
	check();
	if (!body || !eligible(document, initialVersion, editor)) { return; }
	// The native operation has no cancellation token. Its owner must await settlement before releasing its lease.
	const inserted = await editor.insertSnippet(new vscode.SnippetString(body), new vscode.Position(0, 0));
	check();
	if (!inserted && eligible(document, initialVersion, editor)) {
		// allow-any-unicode-next-line
		throw new Error(selectDisplayText('Source template initialization failed. The created source was retained.', '源码模板初始化失败，已保留创建的源码文件。'));
	}
}
