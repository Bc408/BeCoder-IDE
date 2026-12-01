/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ExecutionObserver } from 'becoder-execution';
export type { ExecutionObserver } from 'becoder-execution';

export function safeExecutionObserver(observer: ExecutionObserver | undefined): ExecutionObserver | undefined {
	if (!observer) { return undefined; }
	return {
		start(snapshot, metadata) { try { observer.start(snapshot, metadata); } catch { /* Optional observer. */ } },
		event(value) { try { observer.event(value); } catch { /* Optional observer. */ } },
		finish(outcome) { try { void Promise.resolve(observer.finish(outcome)).catch(() => { }); } catch { /* Optional observer. */ } }
	};
}
