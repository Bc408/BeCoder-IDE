/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { pathToFileURL } from 'url';
import type { PreparedSource, SourceLookupRequest, SourcePreparationApi, SourcePreparationRequest } from 'becoder-source';
import { locateSourceFile } from './sourceLocator';
import { snapshotTarget } from './sourcePaths';
import { SourceStore } from './sourceStore';
import { initializeSourceTemplate, readSourceTemplate } from './sourceTemplate';

/** One implementation for both imports; naming and the request lease stay with their owners. */
export class SourcePreparation implements SourcePreparationApi {
	constructor(private readonly store = new SourceStore()) { }
	async locateSource(input: SourceLookupRequest): Promise<string | undefined> {
		const request = { ...input, target: snapshotTarget(input.target) };
		const located = locateSourceFile(request);
		if (!located.sourcePath) { return undefined; }
		const sourceUri = pathToFileURL(located.sourcePath).href;
		await request.assertAssociation(sourceUri, 'existing'); located.assertCurrent();
		return sourceUri;
	}
	async prepareSource(input: SourcePreparationRequest): Promise<PreparedSource> {
		const request = Object.freeze({ ...input, target: snapshotTarget(input.target), presentation: Object.freeze({ ...input.presentation }) });
		let located = locateSourceFile(request), sourceCreated = false, body: string | undefined;
		if (!located.sourcePath) {
			body = readSourceTemplate();
			const result = await this.store.openOrCreate(request.root, request.target, request.signal, request.assertCurrent,
				source => request.assertAssociation(pathToFileURL(source).href, 'beforeCreate'));
			located = result; sourceCreated = result.created;
		}
		located.assertCurrent();
		const sourceUri = pathToFileURL(located.sourcePath!).href;
		await request.assertAssociation(sourceUri, 'existing'); located.assertCurrent();
		const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(sourceUri));
		// Freeze eligibility before any layout await; saving or reopening cannot restore it.
		const initialVersion = sourceCreated && !document.isClosed && !document.isDirty && document.getText() === '' ? document.version : undefined;
		located.assertCurrent();
		let sourceColumn = vscode.ViewColumn.Beside;
		if (request.presentation.kind === 'problem') {
			const { kind: _kind, ...presentation } = request.presentation;
			const layout = await vscode.commands.executeCommand<{ sourceColumn: number }>('_becoder.ojConnect.prepareLayout', { sourceUri, ...presentation });
			located.assertCurrent();
			if (!layout || !Number.isInteger(layout.sourceColumn) || layout.sourceColumn < 1) { throw new Error('The source editor layout changed.'); }
			sourceColumn = layout.sourceColumn;
		}
		const editor = await vscode.window.showTextDocument(document, { viewColumn: sourceColumn, preview: false, preserveFocus: true });
		located.assertCurrent();
		if (sourceCreated && body !== undefined) { await initializeSourceTemplate(document, initialVersion, editor, body, request, located.assertCurrent); }
		located.assertCurrent();
		return { sourceUri, sourceCreated };
	}
}
