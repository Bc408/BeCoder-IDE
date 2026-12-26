/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as vscode from 'vscode';

export class DiagnosticStore<T> {
	private readonly owners = new Map<string, Map<string, readonly T[]>>();

	replace(owner: string, diagnostics: ReadonlyMap<string, readonly T[]>): Set<string> {
		const affected = new Set(this.owners.get(owner)?.keys() ?? []);
		for (const uri of diagnostics.keys()) {
			affected.add(uri);
		}
		this.owners.set(owner, new Map(diagnostics));
		return affected;
	}

	remove(owner: string): Set<string> {
		const affected = new Set(this.owners.get(owner)?.keys() ?? []);
		this.owners.delete(owner);
		return affected;
	}

	removeUri(uri: string): Set<string> {
		let removed = false;
		for (const diagnostics of this.owners.values()) {
			removed = diagnostics.delete(uri) || removed;
		}
		return removed ? new Set([uri]) : new Set();
	}

	merged(uri: string): readonly T[] {
		const merged: T[] = [];
		for (const diagnostics of this.owners.values()) {
			merged.push(...(diagnostics.get(uri) ?? []));
		}
		return merged;
	}

	clear(): Set<string> {
		const affected = new Set<string>();
		for (const diagnostics of this.owners.values()) {
			for (const uri of diagnostics.keys()) {
				affected.add(uri);
			}
		}
		this.owners.clear();
		return affected;
	}
}

interface DiagnosticRange {
	readonly startLine: number;
	readonly startColumn: number;
	readonly endLine: number;
	readonly endColumn: number;
}

/** Zero-based positions, as in the extension host. Never a request to open a URI. */
export interface DiagnosticTargetRef {
	readonly uri: string;
	readonly version: number;
	readonly language: 'c' | 'cpp';
	readonly source: 'BeCoder GCC';
	readonly severity: vscode.DiagnosticSeverity.Error;
	readonly message: string;
	readonly range: DiagnosticRange;
	readonly related: readonly { uri: string; range: DiagnosticRange; message: string }[];
}

interface PublishedDiagnostic {
	readonly document: vscode.TextDocument;
	readonly diagnostic: vscode.Diagnostic;
	isCurrent(): boolean;
	onInvalidate(listener: () => void): vscode.Disposable;
}

function sameRange(actual: vscode.Range, ref: DiagnosticRange): boolean {
	return actual.start.line === ref.startLine && actual.start.character === ref.startColumn
		&& actual.end.line === ref.endLine && actual.end.character === ref.endColumn;
}

function matches(error: vscode.Diagnostic, ref: DiagnosticTargetRef): boolean {
	const notes = error.relatedInformation ?? [];
	return error.source === ref.source && error.severity === ref.severity && error.message === ref.message
		&& sameRange(error.range, ref.range) && notes.length === ref.related.length && notes.every((note, index) => {
			const target = ref.related[index];
			return note.message === target.message && note.location.uri.toString() === target.uri && sameRange(note.location.range, target.range);
		});
}

/** Ownership is recorded at compile time, not inferred from the model version at a later merge. */
export class PublishedDiagnostics {
	private readonly origins = new WeakMap<vscode.Diagnostic, { document: vscode.TextDocument; version: number }>();
	private readonly current = new Map<string, { errors: readonly vscode.Diagnostic[]; listeners: Set<() => void> }>();

	track(document: vscode.TextDocument, version: number, errors: readonly vscode.Diagnostic[]): void {
		const origin = { document, version };
		for (const error of errors) { this.origins.set(error, origin); }
	}

	publish(uri: string, errors: readonly vscode.Diagnostic[]): void {
		this.invalidate(uri);
		if (errors.some(error => this.origins.has(error))) {
			this.current.set(uri, { errors, listeners: new Set() });
		}
	}

	invalidate(uri: string): void {
		const publication = this.current.get(uri);
		if (!publication) { return; }
		this.current.delete(uri);
		for (const listener of publication.listeners) {
			try { listener(); } catch { /* An optional consumer must not interrupt diagnostics. */ }
		}
		publication.listeners.clear();
	}

	clear(): void {
		for (const uri of this.current.keys()) { this.invalidate(uri); }
	}

	resolvePublishedDiagnostic(ref: DiagnosticTargetRef): PublishedDiagnostic | undefined {
		const publication = this.current.get(ref.uri);
		if (!publication || ref.source !== 'BeCoder GCC' || ref.severity !== 0 || (ref.language !== 'c' && ref.language !== 'cpp')) { return; }
		const candidates = publication.errors.filter(error => matches(error, ref));
		if (candidates.length !== 1) { return; }
		const diagnostic = candidates[0];
		const origin = this.origins.get(diagnostic);
		if (!origin || origin.version !== ref.version) { return; }
		const { document, version } = origin;
		const { uri, language } = ref;
		const isCurrent = () => this.current.get(uri) === publication && !document.isClosed && document.version === version
			&& document.uri.scheme === 'file' && document.uri.toString() === uri && document.languageId === language;
		if (!isCurrent()) { return; }
		return {
			document, diagnostic, isCurrent,
			onInvalidate(listener) {
				if (isCurrent()) { publication.listeners.add(listener); } else { listener(); }
				return { dispose: () => publication.listeners.delete(listener) };
			}
		};
	}
}
