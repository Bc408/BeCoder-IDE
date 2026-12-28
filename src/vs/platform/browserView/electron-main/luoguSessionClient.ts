/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// eslint-disable-next-line local/code-import-patterns -- Internal bundled extension DTOs.
import type { ProblemRef, ILuoguSourcePayload, SubmissionOutcome, RecordRef, RecordSnapshot } from 'becoder-oj-connect';
import { assertLuoguProblem } from '../common/luoguBridge.js';
import { luoguLanguages, luoguLogin, parseLuoguProblem, parseLuoguRecord } from '../common/luoguProtocol.js';
import { createHash } from 'crypto';
import { gunzipSync } from 'zlib';
import { fetchSubmissionPage } from './ojSubmissionRead.js';
import CsrfTokenManager from './luoguCsrfTokenManager.js';

export interface LuoguSessionPorts {
	trace?(event: string, details: Record<string, string | number | boolean>): void;
	synchronizeSession?(): Promise<void>;
	createSocket?(): Promise<WebSocket>;
	fetch(url: string, init: RequestInit): Promise<Response>;
	askCaptcha(requestId: string, signal: AbortSignal): Promise<string | undefined>;
	onSessionChange(listener: () => void): { dispose(): void };
}
function object(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) { throw new Error('luogu-invalid-response'); }
	return value as Record<string, unknown>;
}
function cancellable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
	signal.throwIfAborted();
	return new Promise((resolve, reject) => {
		const abort = () => reject(signal.reason ?? new Error('luogu-operation-cancelled'));
		signal.addEventListener('abort', abort, { once: true });
		void pending.then(value => { signal.removeEventListener('abort', abort); resolve(value); }, error => { signal.removeEventListener('abort', abort); reject(error); });
	});
}
const origin = 'https://www.luogu.com.cn';

/** Fixed Luogu operations in the browser's Session, independent of WebContents. */
export class LuoguSessionClient {
	private generation = 0;
	private disposed = false;
	private readonly requests = new Set<AbortController>();
	private readonly changes = new Set<() => void>();
	private readonly listener: { dispose(): void };
	private readonly csrf: CsrfTokenManager;
	private config: Promise<unknown> | undefined;
	private tags: { loadedAt: number; pending: Promise<unknown> } | undefined;
	private readonly prepared = new Map<string, { ownerKey: string; generation: number; languages: readonly { id: string }[] }>();
	private initialRecord: { url: string; context: Record<string, unknown> } | undefined;
	private readonly recordGenerations = new Map<string, { released: boolean }>();
	private readonly tracks = new Map<string, ReturnType<LuoguSessionClient['createTrack']>>();
	constructor(private readonly ports: LuoguSessionPorts, backgroundCsrf = true) {
		this.listener = ports.onSessionChange(() => this.invalidate());
		this.csrf = new CsrfTokenManager({
			fetchToken: async () => {
				const html = await this.request('/ranking', {}, value => value.text());
				const tags = html.match(/<meta\b[^>]*>/gi) ?? [];
				for (const tag of tags) {
					if (!/\bname\s*=\s*['"]csrf-token['"]/i.test(tag)) { continue; }
					const token = /\bcontent\s*=\s*(['"])(.*?)\1/i.exec(tag)?.[2];
					if (token) { return token.replace(/&quot;/g, '"').replace(/&amp;/g, '&'); }
				}
				throw new Error('luogu-csrf-unavailable');
			},
			onDidChangeSessions: listener => { this.changes.add(listener); return { dispose: () => this.changes.delete(listener) }; },
			reportError: () => undefined, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), now: Date.now,
			setInterval: (listener, ms) => setInterval(listener, ms), clearInterval
		});
		if (backgroundCsrf) { this.csrf.start(); }
	}
	invalidate(): void {
		this.initialRecord = undefined; this.generation++; for (const state of this.recordGenerations.values()) { state.released = true; } this.recordGenerations.clear(); this.config = undefined; this.prepared.clear();
		for (const track of this.tracks.values()) { track.dispose(new Error('luogu-session-changed')); }
		this.tracks.clear(); for (const listener of this.changes) { listener(); }
	}
	dispose(): void { this.initialRecord = undefined; this.disposed = true; this.generation++; for (const state of this.recordGenerations.values()) { state.released = true; } this.recordGenerations.clear(); for (const controller of this.requests) { controller.abort(); } this.requests.clear(); this.listener.dispose(); this.csrf.dispose(); for (const track of this.tracks.values()) { track.dispose(new Error('luogu-session-stopped')); } this.tracks.clear(); }
	private async request<T>(path: string, init: RequestInit, consume: (response: Response) => Promise<T>, options: { onDispatch?: () => void; checkRead?: () => void } = {}): Promise<T> {
		if (this.disposed) { throw new Error('luogu-session-stopped'); }
		const controller = new AbortController(), outer = init.signal; this.requests.add(controller);
		const abort = () => controller.abort(outer?.reason);
		outer?.addEventListener('abort', abort, { once: true });
		if (outer?.aborted) { abort(); }
		const timer = setTimeout(() => controller.abort(new Error('luogu-request-timeout')), 6000);
		try {
			controller.signal.throwIfAborted();
			const request = {
				...init, redirect: 'manual', credentials: 'include', signal: controller.signal,
				headers: { Referer: origin + '/', 'X-Requested-With': 'XMLHttpRequest', ...init.headers }
			} satisfies RequestInit;
			options.onDispatch?.();
			const response = options.checkRead ? await fetchSubmissionPage(this.ports, origin + path, request, options.checkRead) : await this.ports.fetch(origin + path, request);
			const value = await consume(response);
			options.checkRead?.();
			return value;
		} finally { this.requests.delete(controller); clearTimeout(timer); outer?.removeEventListener('abort', abort); }
	}
	private async context(url: string, signal: AbortSignal, submission?: { generation: number; record?: { released: boolean } }): Promise<Record<string, unknown>> {
		const parsed = new URL(url, origin); if (parsed.origin !== origin) { throw new Error('luogu-invalid-route'); }
		parsed.searchParams.set('_contentOnly', '1');
		const checkRead = submission && (() => {
			signal.throwIfAborted();
			if (submission.record?.released) { throw new Error('luogu-record-released'); }
			if (submission.generation !== this.generation) { throw new Error('luogu-session-changed'); }
		});
		return this.request(parsed.pathname + parsed.search, { signal, cache: 'no-store', headers: { 'x-lentille-request': 'content-only' } }, async response => {
			if (!response.ok) { throw new Error('luogu-read-http-' + response.status); }
			const text = await response.text(); if (text.length > 8 * 1024 * 1024) { throw new Error('luogu-response-too-large'); }
			return object(JSON.parse(text));
		}, { checkRead });
	}
	private configuration(): Promise<unknown> {
		if (!this.config) {
			const pending = this.request('/_lfe/config', {}, async response => {
				if (!response.ok) { throw new Error('luogu-config-http-' + response.status); }
				const text = await response.text(); if (text.length > 8 * 1024 * 1024) { throw new Error('luogu-response-too-large'); } return JSON.parse(text);
			});
			this.config = pending; void pending.catch(() => { if (this.config === pending) { this.config = undefined; } });
		}
		return this.config;
	}
	private tagConfiguration(): Promise<unknown> {
		// Upstream tagManager shares a 24-hour cache of the public fixed endpoint.
		if (!this.tags || Date.now() - this.tags.loadedAt >= 24 * 60 * 60 * 1000) {
			const pending = this.request('/_lfe/tags/zh-CN', {}, async response => {
				if (!response.ok) { throw new Error('luogu-tags-http-' + response.status); }
				const text = await response.text(); if (text.length > 8 * 1024 * 1024) { throw new Error('luogu-response-too-large'); }
				return JSON.parse(text);
			});
			this.tags = { loadedAt: Date.now(), pending };
			void pending.catch(() => { if (this.tags?.pending === pending) { this.tags = undefined; } });
		}
		return this.tags.pending;
	}
	async prepare(problem: ProblemRef, signal: AbortSignal) {
		assertLuoguProblem(problem); signal.throwIfAborted();
		const current = this.generation, context = await this.context(problem.url, signal, { generation: current });
		const user = context.user ? object(context.user) : undefined;
		if (!user || !Number.isSafeInteger(user.uid) || Number(user.uid) <= 0) { throw new Error('Sign in to Luogu in the browser.'); }
		const languages = luoguLanguages(context, await cancellable(this.configuration(), signal));
		if (current !== this.generation) { throw new Error('luogu-session-changed'); }
		const ownerKey = String(user.uid); this.prepared.set(problem.url, { ownerKey, generation: current, languages });
		return { ownerKey, languages, hasDraft: false };
	}
	async readProblem(problem: ProblemRef, signal: AbortSignal) {
		assertLuoguProblem(problem); const context = await this.context(problem.url, signal);
		const data = object(context.data ?? context.currentData), ids = object(data.problem).tags;
		const [config, tags] = await Promise.all([
			cancellable(this.configuration(), signal),
			Array.isArray(ids) && ids.length ? cancellable(this.tagConfiguration().catch(() => undefined), signal) : undefined
		]);
		signal.throwIfAborted();
		return { ...parseLuoguProblem(problem, context, tags), languages: luoguLanguages(context, config) };
	}
	async login(signal: AbortSignal) { return luoguLogin(await this.context('/ranking', signal)); }
	async captcha(signal: AbortSignal): Promise<string> {
		this.ports.trace?.('captcha-image-request', { generation: this.generation });
		return this.request('/lg4/captcha', { signal, cache: 'no-store' }, async response => {
			this.ports.trace?.('captcha-image-response', { status: response.status, generation: this.generation });
			if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) { throw new Error('luogu-captcha-unavailable'); }
			const data = await response.arrayBuffer(); if (data.byteLength > 1024 * 1024) { throw new Error('luogu-captcha-too-large'); }
			this.ports.trace?.('captcha-image-ready', { bytes: data.byteLength, imageHash: createHash('sha256').update(Buffer.from(data)).digest('hex').slice(0, 16) });
			return Buffer.from(data).toString('base64');
		});
	}
	// The official judge accepts a boolean optimization flag. Never fall back to the retired submission endpoint.
	async submit(problem: ProblemRef, payload: ILuoguSourcePayload, ownerKey: string, requestId: string, signal: AbortSignal, onCandidate?: (url: string) => void): Promise<SubmissionOutcome> {
		assertLuoguProblem(problem);
		if (!payload || typeof payload.source !== 'string' || !payload.source.trim() || Buffer.byteLength(payload.source) > 1024 * 1024 || !/^\d+(?::o2)?$/.test(payload.languageId)) { throw new Error('luogu-invalid-payload'); }
		let uncertain = false, captcha: string | undefined;
		let captchaFailures = 0;
		const failed = (reason: string): SubmissionOutcome => uncertain ? { kind: 'unconfirmed', problem, attemptId: requestId, message: reason } : { kind: 'not-sent', reason };
		try {
			const prepared = this.prepared.get(problem.url), current = this.generation, startedAt = Date.now();
			if (!prepared || prepared.ownerKey !== ownerKey || prepared.generation !== current || !prepared.languages.some(language => language.id === payload.languageId)) { throw new Error('luogu-session-changed'); }
			const [lang, optimization] = payload.languageId.split(':');
			for (; ;) {
				const token = await cancellable(this.csrf.getToken(), signal);
				if (this.ports.synchronizeSession) { await cancellable(this.ports.synchronizeSession(), signal); }
				signal.throwIfAborted();
				if (current !== this.generation) { throw new Error('luogu-session-changed'); }
				const endpoint = '/v4.api/judge/submit/' + problem.nativeId.split('@')[0] + new URL(problem.url).search;
				this.ports.trace?.('submit-dispatch', { requestId, generation: this.generation, hasCaptcha: captcha !== undefined, captchaLength: captcha?.length ?? 0 });
				const result = await this.request(endpoint, { method: 'POST', signal, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token }, body: JSON.stringify({ code: payload.source, lang: Number(lang), opt2: optimization === 'o2', captcha }) }, async response => {
					if (response.status >= 300 && response.status < 400) {
						const target = new URL(response.headers.get('location') ?? '/', origin);
						return { response, body: target.origin === origin && target.pathname.startsWith('/auth/login') ? { errorMessage: 'Sign in to Luogu in the browser.' } : {} };
					}
					const text = await response.text(); if (text.length > 8 * 1024 * 1024) { throw new Error('luogu-response-too-large'); }
					const body = object(JSON.parse(text)); return { response, body };
				}, { onDispatch: () => { uncertain = true; } });
				const { response, body } = result;
				const challenge = typeof body.errorType === 'string' && body.errorType.endsWith('\\CaptchaChallengeException');
				this.ports.trace?.('submit-response', { requestId, status: response.status, category: challenge ? 'captcha-rejected' : typeof body.errorMessage === 'string' ? 'other-rejection' : body.rid !== undefined ? 'candidate' : 'unknown', generation: this.generation });
				if (response.ok && Number.isSafeInteger(body.rid) && Number(body.rid) > 0) {
					const id = String(body.rid), url = origin + '/record/' + id;
					// A numeric receipt alone can point to a nonexistent record. Only confirm this user's exact submission.
					try {
						onCandidate?.(url);
						if (current !== this.generation) { throw new Error('luogu-session-changed'); }
						const sourceHash = createHash('sha256').update(payload.source.replace(/\r\n/g, '\n')).digest('hex');
						const record = await this.inspectReceipt(problem, url, signal, { ownerKey, sourceHash, startedAt });
						return { kind: 'record', record };
					} catch (error) {
						this.ports.trace?.('receipt-unconfirmed', { missing: error instanceof Error && error.message === 'luogu-read-http-404' });
						return failed('luogu-receipt-unconfirmed');
					}
				}
				if (response.status >= 500 || response.status === 408) { return failed('Luogu did not return a confirmed record.'); }
				uncertain = false;
				if (challenge && body.rid === undefined && (response.status === 400 || response.status === 403)) {
					if (!body.errorData || typeof body.errorData !== 'object' || object(body.errorData).type !== 'IMAGE') { return failed('luogu-browser-verification-required'); }
					if (captcha !== undefined && ++captchaFailures >= 3) { return failed('luogu-browser-verification-required'); }
					captcha = await this.ports.askCaptcha(requestId, signal);
					if (captcha === undefined) { return failed('Verification cancelled. No submission was accepted.'); }
					continue;
				}
				if (typeof body.errorMessage === 'string') { return failed(body.errorMessage); }
				uncertain = true; return failed('Luogu did not return a confirmed record.');
			}
		} catch (error) { return failed(error instanceof Error ? error.message : String(error)); }
	}
	async inspectReceipt(problem: ProblemRef, url: string, signal: AbortSignal, expected: { ownerKey: string; sourceHash: string; startedAt: number }): Promise<RecordRef> {
		assertLuoguProblem(problem);
		const match = /^https:\/\/www\.luogu\.com\.cn\/record\/([1-9]\d*)$/.exec(url);
		if (!match) { throw new Error('luogu-invalid-record'); }
		const id = match[1], generation = this.generation;
		const context = await this.context(url, signal, { generation });
		if (generation !== this.generation || this.disposed) { throw new Error('luogu-session-changed'); }
		const data = object(context.data ?? context.currentData), record = object(data.record);
		if (String(record.id) !== id || object(record.problem).pid !== problem.nativeId.split('@')[0] || data.canViewCode === false || typeof record.sourceCode !== 'string') { throw new Error('luogu-record-unverified'); }
		const contest = record.contest && typeof record.contest === 'object' ? String(object(record.contest).id) : undefined;
		if (contest !== problem.nativeId.split('@')[1] || typeof record.submitTime !== 'number' || !Number.isFinite(record.submitTime)) { throw new Error('luogu-record-context'); }
		const sourceHash = createHash('sha256').update(record.sourceCode.replace(/\r\n/g, '\n')).digest('hex');
		if (String(object(record.user).uid) !== expected.ownerKey || sourceHash !== expected.sourceHash || record.submitTime * 1000 < expected.startedAt - 5000) { throw new Error('luogu-record-unverified'); }
		this.initialRecord = { url, context: { data } };
		return { problem, id, url };
	}
	async readRecord(ref: RecordRef, signal: AbortSignal): Promise<RecordSnapshot> {
		assertLuoguProblem(ref.problem);
		if (!/^[1-9]\d*$/.test(ref.id) || ref.url !== origin + '/record/' + ref.id) { throw new Error('luogu-invalid-record'); }
		const epoch = this.generation;
		let state = this.recordGenerations.get(ref.url);
		if (!state) { state = { released: false }; this.recordGenerations.set(ref.url, state); }
		let track = this.tracks.get(ref.url);
		let context: Record<string, unknown>;
		if (track) {
			try { context = await track.next(signal); }
			catch (error) {
				if (track.failed && this.tracks.get(ref.url) === track) { this.tracks.delete(ref.url); }
				throw error;
			}
		} else if (this.initialRecord?.url === ref.url) {
			context = this.initialRecord.context;
			this.initialRecord = undefined;
		} else { context = await this.context(ref.url, signal, { generation: epoch, record: state }); }
		const config = await cancellable(this.configuration(), signal);
		signal.throwIfAborted();
		if (state.released || epoch !== this.generation) { throw new Error('luogu-record-released'); }
		const snapshot = parseLuoguRecord(ref, context, config);
		if (snapshot.phase === 'queued' || snapshot.phase === 'judging') {
			if (!track) {
				const socket = await this.ports.createSocket?.();
				if (!socket) { throw new Error('luogu-session-socket-unavailable'); }
				if (state.released || epoch !== this.generation || signal.aborted) { socket.close(); throw new Error('luogu-record-released'); }
				track = this.createTrack(ref, context, socket); this.tracks.set(ref.url, track);
			}
		} else if (track) {
			this.releaseRecord(ref);
			if (snapshot.phase === 'finished') { return parseLuoguRecord(ref, await this.context(ref.url, signal, { generation: epoch }), config); }
		}
		return snapshot;
	}
	releaseRecord(ref: RecordRef): void {
		if (this.initialRecord?.url === ref.url) { this.initialRecord = undefined; }
		const state = this.recordGenerations.get(ref.url); if (state) { state.released = true; this.recordGenerations.delete(ref.url); }
		this.tracks.get(ref.url)?.dispose(new Error('luogu-record-released')); this.tracks.delete(ref.url);
	}
	private createTrack(ref: RecordRef, initial: Record<string, unknown>, socket: WebSocket) {
		let context = initial, failure: Error | undefined;
		// ws2 frames carry a length-prefixed channel, a one-byte event type and an optional payload.
		const channel = Buffer.from('Record:' + ref.id);
		const subscription = Buffer.concat([Buffer.from([channel.length]), channel, Buffer.from([192])]);
		let heartbeat: ReturnType<typeof setInterval> | undefined;
		let pending: { resolve(value: Record<string, unknown>): void; reject(error: Error): void } | undefined;
		let queued: Record<string, unknown> | undefined;
		const dispose = (error: Error) => { if (failure) { return; } failure = error; clearTimeout(timer); clearInterval(heartbeat); pending?.reject(error); pending = undefined; socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null; socket.close(); };
		const timer = setTimeout(() => dispose(new Error('luogu-push-timeout')), 6000);
		const push = (raw: unknown) => {
			const record = { ...object(raw) };
			for (const key of ['memory', 'time', 'score']) { if (typeof record[key] === 'string' && String(record[key]).trim() && Number.isFinite(Number(record[key]))) { record[key] = Number(record[key]); } }
			if (!Number.isSafeInteger(record.status) || String(record.id) !== ref.id) { throw new Error('luogu-push-invalid-record'); }
			const data = object(context.data ?? context.currentData); context = { ...context, data: { ...data, record: { ...object(data.record), ...record } } };
			if (pending) { const waiter = pending; pending = undefined; waiter.resolve(context); } else { queued = context; }
		};
		const subscribe = () => {
			try { socket.send(subscription); } catch { dispose(new Error('luogu-push-failed')); }
		};
		socket.onopen = () => { heartbeat = setInterval(subscribe, 20000); subscribe(); };
		socket.onmessage = event => {
			try {
				if (!(event.data instanceof Uint8Array || event.data instanceof ArrayBuffer)) { throw new Error('luogu-push-invalid-response'); }
				const frame = event.data instanceof ArrayBuffer ? Buffer.from(event.data) : Buffer.from(event.data.buffer, event.data.byteOffset, event.data.byteLength);
				const size = frame[0];
				if (frame.length < 2 + size || frame.length > 8 * 1024 * 1024) { throw new Error('luogu-push-invalid-response'); }
				const type = frame[size + 1];
				if (size && !channel.equals(frame.subarray(1, 1 + size))) { return; }
				if (type === 0) { return; }
				if (!size || (type !== 1 && type !== 16)) { dispose(new Error('luogu-push-closed')); return; }
				const body = frame.subarray(size + 2);
				const json = body[0] === 31 && body[1] === 139 ? gunzipSync(body, { maxOutputLength: 8 * 1024 * 1024 }) : body;
				push(object(JSON.parse(json.toString('utf8'))).record);
				clearTimeout(timer);
			} catch { dispose(new Error('luogu-push-invalid-response')); }
		};
		socket.onerror = () => dispose(new Error('luogu-push-failed')); socket.onclose = () => dispose(new Error('luogu-push-closed'));
		return {
			get failed() { return failure !== undefined; },
			dispose, next: async (signal: AbortSignal): Promise<Record<string, unknown>> => {
				signal.throwIfAborted(); if (queued) { const value = queued; queued = undefined; return value; } if (failure) { throw failure; } if (pending) { throw new Error('luogu-record-busy'); }
				return new Promise((resolve, reject) => { const abort = () => { pending = undefined; reject(new Error('luogu-record-cancelled')); }; signal.addEventListener('abort', abort, { once: true }); pending = { resolve: value => { signal.removeEventListener('abort', abort); resolve(value); }, reject: error => { signal.removeEventListener('abort', abort); reject(error); } }; });
			}
		};
	}
}
