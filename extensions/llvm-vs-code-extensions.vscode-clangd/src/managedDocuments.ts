/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as path from 'path';
import * as fs from 'fs';
import type * as vscode from 'vscode';
import type { CompilerLanguage } from '../../becoder.shared/node/compilerConfiguration';

export interface ManagedDocumentSnapshot {
	readonly sourceUri: string;
	readonly version: number;
	readonly language: CompilerLanguage;
	readonly fileIdentity?: string;
	readonly baseDirectory?: string;
	readonly configurationGeneration: number;
	readonly serverGeneration: number;
	readonly notebookInstance?: string;
	readonly cellId?: string;
	readonly notebookContextGeneration?: number;
}
export interface NotebookDocumentIdentity {
	readonly notebookInstance: string;
	readonly cellId: string;
	readonly baseDirectory?: string;
	readonly contextGeneration: number;
}

export function sourceFileIdentity(document: vscode.TextDocument): string | undefined {
	try {
		const stat = fs.statSync(document.uri.fsPath, { bigint: true });
		if (!stat.isFile()) { return undefined; }
		return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
	} catch { return undefined; }
}

export class ManagedDocumentRegistry {
	private fileIdentity: string | undefined;
	private document: vscode.TextDocument | undefined;
	private notebook: NotebookDocumentIdentity | undefined;
	private configurationGeneration = 0;
	private serverGeneration = 0;
	private protocolUri: string | undefined;
	private readonly owners = new WeakMap<ManagedDocumentSnapshot, vscode.TextDocument>();

	select(document: vscode.TextDocument | undefined, notebook?: NotebookDocumentIdentity,
		fileIdentity = document?.uri.scheme === 'file' ? sourceFileIdentity(document) : undefined): void {
		this.fileIdentity = fileIdentity;
		this.document = document;
		this.notebook = notebook;
	}
	configurationChanged(): void { this.configurationGeneration++; }
	serverChanged(): void { this.serverGeneration++; }
	bindProtocolUri(uri: string): void { this.protocolUri = uri; }
	toSourceUri(uri: string): string {
		return this.document && (sameUri(uri, this.protocolUri) || sameUri(uri, this.document.uri.toString())) ? this.document.uri.toString() : uri;
	}
	toProtocolUri(uri: string): string {
		return uri === this.document?.uri.toString() && this.protocolUri ? this.protocolUri : uri;
	}

	capture(document: vscode.TextDocument, serverGeneration = this.serverGeneration): ManagedDocumentSnapshot | undefined {
		if (serverGeneration !== this.serverGeneration || document !== this.document || document.isClosed || !['c', 'cpp'].includes(document.languageId)) { return undefined; }
		const fileIdentity = document.uri.scheme === 'file' ? sourceFileIdentity(document) : undefined;
		// A replaced path must not admit requests from the old process before its watcher fires.
		if (document.uri.scheme === 'file' && (!fileIdentity || fileIdentity !== this.fileIdentity)) { return undefined; }
		const snapshot: ManagedDocumentSnapshot = Object.freeze({
			sourceUri: document.uri.toString(), version: document.version,
			language: document.languageId as CompilerLanguage, fileIdentity,
			baseDirectory: this.notebook?.baseDirectory ?? (document.uri.scheme === 'file' ? path.dirname(document.uri.fsPath) : undefined),
			configurationGeneration: this.configurationGeneration, serverGeneration: this.serverGeneration,
			notebookInstance: this.notebook?.notebookInstance, cellId: this.notebook?.cellId,
			notebookContextGeneration: this.notebook?.contextGeneration
		});
		this.owners.set(snapshot, document);
		return snapshot;
	}

	isCurrent(snapshot: ManagedDocumentSnapshot): boolean {
		const document = this.owners.get(snapshot);
		const current = document && this.capture(document);
		return Boolean(current && Object.keys(snapshot).every(key =>
			current[key as keyof ManagedDocumentSnapshot] === snapshot[key as keyof ManagedDocumentSnapshot]));
	}
}

function sameUri(left: string, right: string | undefined): boolean {
	if (!right) { return false; }
	const normal = (uri: string) => {
		try { return decodeURIComponent(uri).replace(/^file:\/\/\/([A-Z]):/, (_, drive: string) => `file:///${drive.toLowerCase()}:`); }
		catch { return uri; }
	};
	return normal(left) === normal(right);
}
