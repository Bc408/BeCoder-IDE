/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import type * as vscode from 'vscode';
import { ConnectionError, ConnectionErrors, ErrorCodes, LSPErrorCodes, ResponseError } from 'vscode-languageserver-protocol';
import type { ManagedDocumentRegistry, ManagedDocumentSnapshot } from './managedDocuments';

export function isExpectedCancellation(error: unknown, cancelled: boolean, stale: boolean, retiring: boolean): boolean {
	if (error instanceof ResponseError) {
		if (error.code === LSPErrorCodes.RequestCancelled || error.code === LSPErrorCodes.ServerCancelled) {
			return cancelled || stale;
		}
		return retiring && stale && (error.code === ErrorCodes.PendingResponseRejected || error.code === ErrorCodes.ConnectionInactive);
	}
	return retiring && stale && error instanceof ConnectionError && (error.code === ConnectionErrors.Closed || error.code === ConnectionErrors.Disposed);
}

/** A provider may finish after a document change, a cancellation or a service switch. */
export class RequestLifecycle {
	constructor(private readonly registry: ManagedDocumentRegistry, private readonly signal: AbortSignal | undefined,
		private readonly clientCancellation: typeof vscode.CancellationError) { }

	async run<T>(snapshot: ManagedDocumentSnapshot, token: Pick<vscode.CancellationToken, 'isCancellationRequested'> | undefined,
		request: () => vscode.ProviderResult<T>): Promise<T | undefined> {
		const current = () => !this.signal?.aborted && !token?.isCancellationRequested && this.registry.isCurrent(snapshot);
		if (!current()) { return undefined; }
		try {
			const value = await request();
			return current() ? value ?? undefined : undefined;
		} catch (error) {
			const cancelled = !!token?.isCancellationRequested;
			const stale = !this.registry.isCurrent(snapshot);
			// LanguageClient middleware may translate an LSP cancellation to vscode.CancellationError.
			if (((cancelled || stale) && error instanceof this.clientCancellation)
				|| isExpectedCancellation(error, cancelled, stale, !!this.signal?.aborted)) { return undefined; }
			throw error;
		}
	}
}
