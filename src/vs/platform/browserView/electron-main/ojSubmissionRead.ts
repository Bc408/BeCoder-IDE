/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Never pass an Electron error message, request URL or arbitrary code into diagnostics.
export const networkErrors = {
	ECONNRESET: 'transient-network',
	EAI_AGAIN: 'transient-network',
	EPIPE: 'transient-network',
	ETIMEDOUT: 'timeout',
	ERR_CONNECTION_ABORTED: 'transient-network',
	ERR_CONNECTION_CLOSED: 'transient-network',
	ERR_CONNECTION_RESET: 'transient-network',
	ERR_NETWORK_CHANGED: 'transient-network',
	ERR_NAME_NOT_RESOLVED: 'transient-network',
	ERR_DNS_SERVER_FAILED: 'transient-network',
	ERR_EMPTY_RESPONSE: 'transient-network',
	ERR_HTTP2_PROTOCOL_ERROR: 'transient-network',
	ERR_QUIC_PROTOCOL_ERROR: 'transient-network',
	ERR_TIMED_OUT: 'timeout',
	ERR_CONNECTION_TIMED_OUT: 'timeout',
	ERR_DNS_TIMED_OUT: 'timeout',
	ERR_CERT_AUTHORITY_INVALID: 'certificate',
	ERR_CERT_COMMON_NAME_INVALID: 'certificate',
	ERR_CERT_DATE_INVALID: 'certificate',
	ERR_CERT_INVALID: 'certificate',
	ERR_CERT_REVOKED: 'certificate',
	ERR_PROXY_CONNECTION_FAILED: 'proxy',
	ERR_TUNNEL_CONNECTION_FAILED: 'proxy',
	ERR_ABORTED: 'cancelled',
	ERR_CONNECTION_FAILED: 'connection',
	ERR_CONNECTION_REFUSED: 'connection',
	ERR_INTERNET_DISCONNECTED: 'connection',
	ERR_ADDRESS_UNREACHABLE: 'connection',
	ERR_SSL_PROTOCOL_ERROR: 'tls',
	ERR_SSL_VERSION_OR_CIPHER_MISMATCH: 'tls',
	ERR_BLOCKED_BY_CLIENT: 'blocked',
	ERR_ACCESS_DENIED: 'blocked',
	ERR_FAILED: 'other',
} as const;
export type NetworkCode = keyof typeof networkErrors;

export function ojNetworkCode(error: unknown): NetworkCode | undefined {
	for (let depth = 0; error instanceof Error && depth < 2; depth++, error = error.cause) {
		const native = (error as NodeJS.ErrnoException).code;
		if (typeof native === 'string' && Object.hasOwn(networkErrors, native)) { return native as NetworkCode; }
		const code = /(?:\bnet::|^)(ERR_[A-Z0-9_]{1,64})\b/.exec(error.message)?.[1];
		if (code && Object.hasOwn(networkErrors, code)) { return code as NetworkCode; }
	}
	return undefined;
}

export function waitForOjRead(ms: number, signal: AbortSignal): Promise<void> {
	signal.throwIfAborted();
	return new Promise<void>((resolve, reject) => {
		const abort = () => { clearTimeout(timer); reject(signal.reason); };
		const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
		signal.addEventListener('abort', abort, { once: true });
	});
}

/** One retry for fixed GETs, within the caller's original session and cancellation deadline. */
export async function fetchSubmissionPage(session: { fetch(url: string, init: RequestInit): Promise<Response> }, url: string, init: RequestInit & { signal: AbortSignal }, checkCurrent?: () => void): Promise<Response> {
	if ((init.method ?? 'GET') !== 'GET' || (init.body !== undefined && init.body !== null)) { throw new Error('invalid-submission-read'); }
	const read = () => {
		init.signal.throwIfAborted();
		checkCurrent?.();
		return session.fetch(url, { ...init, method: 'GET' });
	};
	try {
		const response = await read();
		if (![502, 503, 504].includes(response.status) || response.headers.has('Retry-After') || response.headers.has('cf-mitigated')) {
			return response;
		}
		void response.body?.cancel().catch(() => undefined);
	} catch (error) {
		const code = ojNetworkCode(error);
		if (!code || !['proxy', 'transient-network', 'timeout'].includes(networkErrors[code])) { throw error; }
	}
	await waitForOjRead(500, init.signal);
	return read();
}
