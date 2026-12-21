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
		if (value === 'missing-header' || value === 'missing-controls' || value === 'conflicting-controls' || value === 'invalid-profile' || value === 'invalid-document') { return unknown(value); }
		return unknown('read-timeout');
	} catch { return unknown('read-failed'); }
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
				if (target.current() && result.summary.state !== 'unknown') { target.last = result.summary; }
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
