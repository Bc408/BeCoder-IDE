/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import type { DiagnosticTargetRef, PublishedDiagnostics } from '../../becoder.gcc-diagnostics/src/diagnosticStore';
import type { AuxMaterial, AuxRange } from './auxiliaryTasks';
import { redactContext } from './contextRedaction';

interface DiagnosticAnalysis {
	readonly material: Extract<AuxMaterial, { kind: 'diagnostic' }>;
	isCurrent(): boolean;
	onInvalidate(cb: () => void): vscode.Disposable;
}

interface DiagnosticClaim {
	readonly target: DiagnosticTargetRef;
	readonly intent: number;
}

function snapshotRange({ startLine, startColumn, endLine, endColumn }: AuxRange): AuxRange {
	return Object.freeze({ startLine, startColumn, endLine, endColumn });
}

const documentIds = new WeakMap<vscode.TextDocument, string>();

function captureDiagnostic(target: DiagnosticTargetRef, document: vscode.TextDocument): DiagnosticAnalysis['material'] {
	// Keep paths in the local verification protocol only. Repeated related locations still share an identity.
	let documentId = documentIds.get(document);
	if (!documentId) {
		documentId = randomUUID();
		documentIds.set(document, documentId);
	}
	const ids = new Map<string, string>([[target.uri, documentId]]);
	const related = target.related.map(note => {
		if (!ids.has(note.uri)) { ids.set(note.uri, randomUUID()); }
		return Object.freeze({ documentId: ids.get(note.uri)!, message: redactContext(note.message, true), range: snapshotRange(note.range) });
	});
	return Object.freeze({
		kind: 'diagnostic', documentId, version: target.version, language: target.language,
		code: redactContext(document.getText(), true), message: redactContext(target.message, true), range: snapshotRange(target.range),
		related: Object.freeze(related)
	});
}

export function registerDiagnosticAnalysis(open: (input: DiagnosticAnalysis, intent: number) => void, windowEpoch: () => number): vscode.Disposable {
	let alive = true;
	const stale = () => {
		if (alive) { void vscode.window.showInformationMessage(vscode.l10n.t('This error has changed. Reopen the latest diagnostic to analyze it.')); }
	};
	const registration = vscode.commands.registerCommand('_becoder.beacon.analyzeDiagnostic', async (actionId: unknown, ...extra: unknown[]) => {
		if (!alive || typeof actionId !== 'string' || actionId.length !== 36 || extra.length) { return; }
		// The diagnostic can stay valid across a close and reopen of the auxiliary panel.
		const epoch = windowEpoch();
		const currentWindow = () => alive && epoch === windowEpoch();
		const claim = await vscode.commands.executeCommand<DiagnosticClaim | undefined>('_becoder.beacon.claimDiagnostic', actionId);
		if (!currentWindow() || !claim || !Number.isSafeInteger(claim.intent) || claim.intent <= 0) { return; }
		const { target, intent } = claim;
		const gcc = vscode.extensions.getExtension<Pick<PublishedDiagnostics, 'resolvePublishedDiagnostic'>>('becoder.gcc-diagnostics');
		const hit = gcc?.isActive && gcc.exports?.resolvePublishedDiagnostic?.(target);
		if (!hit) { return stale(); }
		const { document } = hit;
		const isCurrent = () => currentWindow() && hit.isCurrent() && vscode.workspace.textDocuments.includes(document);
		const visible = () => isCurrent() && vscode.window.visibleTextEditors.some(editor => editor.document === document);
		if (!visible()) { return stale(); }
		try {
			await vscode.commands.executeCommand('_becoder.beacon.context', 'checkPageAccess', { source: document.uri.fsPath });
		} catch {
			if (currentWindow()) { void vscode.window.showInformationMessage(vscode.l10n.t('This page is excluded from Beacon access.')); }
			return;
		}
		// Confirm the same workbench marker after asynchronous access checks, including identical republications.
		if (!currentWindow()) { return; }
		const confirmed = visible() && await vscode.commands.executeCommand<boolean>('_becoder.beacon.confirmDiagnostic', actionId);
		if (!currentWindow()) { return; }
		if (confirmed !== true || !visible()) { return stale(); }
		const material = captureDiagnostic(target, document);
		open({ material, isCurrent, onInvalidate: cb => hit.onInvalidate(cb) }, intent);
	});
	return { dispose() { alive = false; registration.dispose(); } };
}
