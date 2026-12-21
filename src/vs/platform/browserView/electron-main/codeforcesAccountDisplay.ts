/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// eslint-disable-next-line local/code-import-patterns -- Internal type-only DTO for the bundled OJ extension.
import type { LoginSummary } from 'becoder-oj-connect';
import { raceTimeout } from '../../../base/common/async.js';
import { Disposable, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { BrowserViewStorageScope } from '../common/browserView.js';
import type { BrowserSession } from './browserSession.js';
import type { BrowserView } from './browserView.js';
import { codeforcesOrigin } from './codeforcesProtocol.js';

// Match the native account parser's unique profile rule. Never use the visited profile,
// link text, page body or logout URL to identify the user.
const readHeader = String.raw`(() => {
	if (location.origin !== 'https://codeforces.com' || window !== window.top) { return 'invalid-document'; }
	if (/^\s*(?:Just a moment|Attention Required)/i.test(document.title) || document.querySelector('form#challenge-form')) { return 'verification'; }
	const headers = document.querySelectorAll('#header');
	if (headers.length !== 1) { return 'missing-header'; }
	const header = headers[0];
	const controls = header.querySelector('.lang-chooser') || header;
	const owners = new Set();
	for (const link of controls.querySelectorAll('a[href^="/profile/"]')) {
		const handle = /^\/profile\/([A-Za-z0-9_.-]{3,24})$/.exec(link.getAttribute('href'))?.[1];
		if (!handle) { return 'invalid-profile'; }
		owners.add(handle);
		if (owners.size > 1) { return 'conflicting-controls'; }
	}
	const enter = header.querySelector('a[href="/enter"], a[href^="/enter?"]');
	const register = header.querySelector('a[href="/register"], a[href^="/register?"]');
	if (owners.size === 1) {
		return enter || register ? 'conflicting-controls' : { handle: owners.values().next().value };
	}
	if (enter && register && !controls.querySelector('a[href="/logout"], a[href^="/logout?"], a[href^="/logout/"]')) { return null; }
	return 'missing-controls';
})()`;

interface DisplayResult {
	readonly summary: LoginSummary;
	readonly reason?: string;
}

interface AccountPage {
	readonly view: BrowserView;
	readonly rebind: () => void;
	readonly windowId: number;
	readonly current: () => boolean;
	readonly read: () => Promise<DisplayResult>;
	// Used only to suppress redundant notifications, never as fresh evidence.
	last?: LoginSummary;
	pending?: Promise<DisplayResult>;
}

// Only the latest committed document may report an identity. Closing it never revives an older tab.
const pages = new WeakMap<BrowserSession, AccountPage>();

function unknown(reason: string): DisplayResult {
	return { summary: { site: 'codeforces', state: 'unknown' }, reason };
}

async function readAccountHeader(contents: Electron.WebContents): Promise<DisplayResult> {
	try {
		const value: unknown = await raceTimeout(contents.executeJavaScriptInIsolatedWorld(1007, [{ code: readHeader }]), 1500);
		if (value === null) { return { summary: { site: 'codeforces', state: 'signed-out' } }; }
		const handle: unknown = typeof value === 'object' ? Reflect.get(value, 'handle') : undefined;
		if (typeof handle === 'string' && /^[A-Za-z0-9_.-]{3,24}$/.test(handle)) {
			return { summary: { site: 'codeforces', state: 'signed-in', label: handle, profileUrl: codeforcesOrigin + '/profile/' + handle } };
		}
		// Only allow fixed diagnostic categories out of the renderer, not page content.
		if (value === 'verification' || value === 'missing-header' || value === 'missing-controls' || value === 'conflicting-controls' || value === 'invalid-profile' || value === 'invalid-document') { return unknown(value); }
		return unknown('read-timeout');
	} catch { return unknown('read-failed'); }
}

/** Observe a single, temporary homepage visit. It never competes with user tabs in pages. */
export async function readCodeforcesLoginPage(view: BrowserView, signal: AbortSignal): Promise<LoginSummary & { readonly needsVerification?: true }> {
	const contents = view.getWebContentsView().webContents;
	const fallback = unknown('unavailable').summary;
	if (signal.aborted || contents.isDestroyed()) { return fallback; }
	return new Promise(resolve => {
		let generation = 0, done = false, verification = false;
		const finish = (summary: LoginSummary & { readonly needsVerification?: true } = fallback) => {
			if (done) { return; }
			done = true;
			clearTimeout(timer);
			signal.removeEventListener('abort', stop);
			contents.off('destroyed', stop);
			contents.off('did-start-navigation', starting);
			contents.off('did-navigate', navigate);
			contents.off('dom-ready', ready);
			contents.off('did-stop-loading', ready);
			contents.off('did-fail-load', failed);
			resolve(summary);
		};
		const stop = () => finish();
		const navigate = () => { generation++; verification = false; };
		const starting = (event: Electron.WebContentsDidStartNavigationEventParams) => {
			if (event.isMainFrame && !event.isSameDocument) { navigate(); }
		};
		const failed = (_event: Electron.Event, code: number, _description: string, _url: string, main: boolean) => {
			if (main && code !== -3) { stop(); }
		};
		const ready = async () => {
			const current = ++generation;
			if (done || contents.isDestroyed()) { return; }
			const url = contents.getURL();
			if (!url || url === 'about:blank') { return; }
			const state = view.getState();
			if (!url.startsWith(codeforcesOrigin + '/') || state.lastError || state.certificateError) { stop(); return; }
			const result = await readAccountHeader(contents);
			if (done || generation !== current || contents.isDestroyed() || contents.getURL() !== url) { return; }
			verification = result.reason === 'verification';
			// An incomplete DOM at dom-ready is not a final answer. The load may
			// still populate the normal account controls before did-stop-loading.
			if (result.summary.state !== 'unknown' || (!verification && !contents.isLoading())) { finish(result.summary); }
		};
		// Give the website time to finish normal navigation. Never interact with the challenge.
		const timer = setTimeout(() => finish(verification ? { ...fallback, needsVerification: true } : fallback), 15000);
		signal.addEventListener('abort', stop, { once: true });
		contents.on('destroyed', stop);
		contents.on('did-start-navigation', starting);
		contents.on('did-navigate', navigate);
		contents.on('dom-ready', ready);
		// loadURL can already have completed while isLoadingMainFrame() is still true.
		contents.on('did-stop-loading', ready);
		contents.on('did-fail-load', failed);
		if (!contents.isLoadingMainFrame()) { void ready(); }
	});
}

export function forgetCodeforcesDisplay(session: BrowserSession, windowId?: number): void {
	if (windowId === undefined || pages.get(session)?.windowId === windowId) { pages.delete(session); }
}

// Account routes also change via same-document navigation, without another did-navigate.
// Retire any pending read but keep the navigating tab available for a fresh check.
export function resetCodeforcesDisplay(view: BrowserView): void {
	const page = pages.get(view.session);
	pages.delete(view.session);
	if (page?.view === view) { page.rebind(); }
}

export async function codeforcesDisplay(session: BrowserSession, windowId: number, native: LoginSummary): Promise<DisplayResult> {
	const page = pages.get(session);
	if (native.state !== 'unknown') {
		if (page?.windowId === windowId && page.last && (native.state !== page.last.state || native.label !== page.last.label)) { pages.delete(session); }
		return { summary: native };
	}
	if (!page || page.windowId !== windowId) { return unknown('no-current-page'); }
	if (!page.current()) { return unknown('invalid-document'); }
	const result = await page.read();
	return page.current() ? result : unknown('superseded');
}

/** Display only. Does not navigate, perform a request or change the submission client's identity. */
export function watchCodeforcesDisplay(view: BrowserView, windowId: number, changed: () => void): IDisposable {
	const session = view.session;
	if (session.storageScope !== BrowserViewStorageScope.Global && session.storageScope !== BrowserViewStorageScope.Workspace) { return Disposable.None; }
	const contents = view.getWebContentsView().webContents;
	let page: AccountPage | undefined;
	const eligible = () => {
		if (contents.isDestroyed() || view.owner.mainWindowId !== windowId || !contents.getURL().startsWith(codeforcesOrigin + '/')) { return false; }
		const state = view.getState();
		return !state.lastError && !state.certificateError;
	};
	const detach = () => {
		if (page && pages.get(session) === page) { pages.delete(session); }
		page = undefined;
	};
	const committed = () => {
		const last = pages.get(session);
		detach();
		if (!eligible()) { return; }
		const target: AccountPage = {
			view, windowId, rebind: committed,
			current: () => pages.get(session) === target && eligible(),
			last: last?.windowId === windowId ? last.last : undefined,
			read: () => target.pending ??= readAccountHeader(contents).then(result => {
				if (target.current()) {
					if (result.summary.state !== 'unknown') { target.last = result.summary; }
					// A verified page must notify the sidebar even if it returns to the same account.
					else if (result.reason === 'verification') { target.last = undefined; }
				}
				return result;
			}).finally(() => { target.pending = undefined; })
		};
		page = target;
		pages.set(session, target);
	};
	const ready = async () => {
		const target = page;
		if (!target?.current()) { return; }
		// A load finishing during the DOM-ready read may have populated the controls since then.
		if (target.pending) { await target.pending; }
		if (!target.current()) { return; }
		const previous = target.last;
		const { summary } = await target.read();
		if (target.current() && summary.state !== 'unknown' && (previous?.state !== summary.state || previous.label !== summary.label)) { changed(); }
	};
	contents.on('did-navigate', committed);
	contents.on('dom-ready', ready);
	contents.on('did-finish-load', ready);
	committed();
	if (page && !contents.isLoadingMainFrame()) { void ready(); }
	return toDisposable(() => {
		contents.removeListener('did-navigate', committed);
		contents.removeListener('dom-ready', ready);
		contents.removeListener('did-finish-load', ready);
		detach();
	});
}
