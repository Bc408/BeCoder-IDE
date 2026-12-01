/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { LanguageOption, SubmissionProgress } from '../domain';
import type { SubmissionSession } from './adapter';

type SubmissionInput = Parameters<SubmissionSession['send']>[0];
interface SubmissionSessionDefinition {
	readonly languages: readonly LanguageOption[];
	readonly hasDraft: boolean;
	readonly sendingProgress: (input: SubmissionInput) => SubmissionProgress;
	readonly send: SubmissionSession['send'];
}
interface SubmissionSessionOptions extends SubmissionSessionDefinition {
	readonly cancel: () => Promise<void>;
	readonly release: () => Promise<void>;
}
interface SubmissionPreparation<T extends object> {
	readonly acquire: () => Promise<T>;
	readonly cancelPreparation?: () => Promise<void>;
	readonly inspect: (resource: T) => Promise<SubmissionSessionDefinition>;
	readonly cancel: (resource: T) => Promise<void>;
	readonly release: (resource: T) => Promise<void>;
}

// Cache before invoking the owner, including when it throws synchronously or calls back in.
function once(operation: () => Promise<void>, stage: 'cancel-preparation' | 'cancel' | 'release'): () => Promise<void> {
	let result: Promise<void> | undefined;
	return () => {
		if (!result) {
			let resolve!: (value: PromiseLike<void>) => void, reject!: (reason: unknown) => void;
			result = new Promise<void>((accept, fail) => { resolve = accept; reject = fail; });
			void result.catch(() => { console.warn('[OJ Connect] submission ' + stage + ' failed'); });
			try { resolve(operation()); } catch (error) { reject(error); }
		}
		return result;
	};
}

export function createSubmissionSession(options: SubmissionSessionOptions): SubmissionSession {
	let consumed = false, cancelRequested = false, disposeRequested = false;
	let unbind: (() => void) | undefined;
	const cancelOwner = once(options.cancel, 'cancel'), releaseOwner = once(options.release, 'release');
	const session: SubmissionSession = {
		languages: options.languages, hasDraft: options.hasDraft,
		cancel() { cancelRequested = true; return cancelOwner(); },
		dispose() { disposeRequested = true; unbind?.(); return releaseOwner(); },
		async send(input, progress, signal) {
			signal.throwIfAborted();
			const checkAvailable = () => { if (cancelRequested || disposeRequested) { throw new Error('Submission session is consumed.'); } };
			checkAvailable();
			if (consumed) { throw new Error('Submission session is consumed.'); }
			consumed = true;
			let settled = false;
			const report = (value: SubmissionProgress) => {
				if (settled || signal.aborted || cancelRequested || disposeRequested) { return; }
				try { progress(value); } catch { /* Display updates do not control delivery or its receipt. */ }
			};
			const cancel = () => { void session.cancel().catch(() => undefined); };
			unbind = () => { signal.removeEventListener('abort', cancel); unbind = undefined; };
			signal.addEventListener('abort', cancel, { once: true });
			try {
				report(options.sendingProgress(input));
				signal.throwIfAborted(); checkAvailable();
				return await options.send(input, report, signal);
			} finally { settled = true; unbind?.(); }
		}
	};
	return session;
}

export async function prepareSubmissionSession<T extends object>(signal: AbortSignal, options: SubmissionPreparation<T>): Promise<SubmissionSession> {
	signal.throwIfAborted();
	let resource: T | undefined, cancellation: Promise<void> | undefined;
	const cancelPreparation = once(() => options.cancelPreparation?.() ?? Promise.resolve(), 'cancel-preparation');
	const cancelResource = once(() => options.cancel(resource!), 'cancel');
	const release = once(() => options.release(resource!), 'release');
	const cancel = () => {
		if (resource) { cancellation = cancelResource(); }
		else { void cancelPreparation(); }
	};
	signal.addEventListener('abort', cancel, { once: true });
	try {
		resource = await options.acquire();
		signal.throwIfAborted();
		const definition = await options.inspect(resource);
		signal.throwIfAborted();
		return createSubmissionSession({ ...definition, cancel: () => options.cancel(resource!), release: () => options.release(resource!) });
	} catch (error) {
		if (resource) {
			try { await cancellation; } catch { /* Release must still run after a failed cancellation. */ }
			try { await release(); } catch { /* Preserve the preparation error. */ }
		}
		throw error;
	} finally { signal.removeEventListener('abort', cancel); }
}
