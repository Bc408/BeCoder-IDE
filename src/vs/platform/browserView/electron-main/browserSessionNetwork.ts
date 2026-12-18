/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { generateUuid } from '../../../base/common/uuid.js';
import type { BrowserNetworkState, BrowserNetworkResult } from '../common/browserView.js';
// eslint-disable-next-line local/code-import-patterns -- Internal type-only submission contract.
import type { SubmissionOutcome } from 'becoder-oj-connect';

type Network = Pick<Electron.Session, 'forceReloadProxyConfig' | 'clearHostResolverCache' | 'closeAllConnections'>;

/** One main-process owner for all windows. Never queue submissions or reconnects. */
export class BrowserSessionNetwork {
	private readonly leases = new Map<string, { sessionId: string; windowId: number }>();
	private readonly sending = new Map<string, number>();
	private readonly reconnecting = new Set<string>();

	state(sessionId: string): BrowserNetworkState {
		if (this.reconnecting.has(sessionId)) { return 'reconnecting'; }
		if (this.sending.has(sessionId)) { return 'submitting'; }
		for (const lease of this.leases.values()) {
			if (lease.sessionId === sessionId) { return 'submitting'; }
		}
		return 'ready';
	}

	begin(sessionId: string, windowId: number): string {
		if (this.reconnecting.has(sessionId)) { throw new Error('oj-connect-network-reconnecting'); }
		const token = generateUuid();
		this.leases.set(token, { sessionId, windowId });
		return token;
	}

	end(windowId: number, token: string): void {
		if (this.leases.get(token)?.windowId === windowId) { this.leases.delete(token); }
	}

	stop(windowId: number): void {
		for (const [token, lease] of this.leases) {
			if (lease.windowId === windowId) { this.leases.delete(token); }
		}
	}

	/** Native cancellation may settle after the workbench releases the prepared form. */
	async send(sessionId: string, operation: () => Promise<SubmissionOutcome>): Promise<SubmissionOutcome> {
		if (this.reconnecting.has(sessionId)) { return { kind: 'not-sent', reason: 'oj-connect-network-reconnecting' }; }
		this.sending.set(sessionId, (this.sending.get(sessionId) ?? 0) + 1);
		try { return await operation(); }
		finally {
			const count = this.sending.get(sessionId)! - 1;
			if (count) { this.sending.set(sessionId, count); } else { this.sending.delete(sessionId); }
		}
	}

	async reconnect(sessionId: string, network: Network): Promise<BrowserNetworkResult> {
		const state = this.state(sessionId);
		if (state !== 'ready') { return state; }
		this.reconnecting.add(sessionId);
		let phase: 'proxy' | 'dns' | 'connections' = 'proxy';
		try {
			await network.forceReloadProxyConfig();
			phase = 'dns';
			await network.clearHostResolverCache();
			phase = 'connections';
			await network.closeAllConnections();
			return 'completed';
		} catch { return phase; }
		finally { this.reconnecting.delete(sessionId); }
	}
}
