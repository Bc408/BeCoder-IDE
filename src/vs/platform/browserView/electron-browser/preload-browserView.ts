/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/* eslint-disable no-restricted-globals */
/* eslint-disable no-restricted-syntax */

/**
 * Preload script for pages loaded in Integrated Browser.
 *
 * It forwards workbench keybindings while leaving native editing shortcuts to
 * the page, and exposes selected text inside Electron's isolated world for the
 * browser find widget, selected quotes and scrolling behind the workbench panel. Only the replacement for the native prompt is page-facing.
 */
function init() {
	const { contextBridge, ipcRenderer } = require('electron');
	let dialogProbeToken: string | undefined;
	const nativeConfirm = window.confirm;

	// Integrated Browser does not support passkeys. Advertise that before site
	// scripts probe support, rather than starting conditional WebAuthn and then
	// showing a native chooser or a permissions-policy error on the login page.
	contextBridge.executeInMainWorld({
		func: () => {
			Object.defineProperty(window, 'PublicKeyCredential', { value: undefined, configurable: true, writable: true });
			for (const method of ['get', 'create'] as const) {
				const original = navigator.credentials?.[method];
				if (original) {
					Object.defineProperty(navigator.credentials, method, {
						configurable: true,
						writable: true,
						value: (options?: CredentialRequestOptions & CredentialCreationOptions) => {
							if (options?.publicKey) {
								return Promise.reject(new DOMException('Passkeys are not supported in Integrated Browser.', 'NotSupportedError'));
							}
							return original.call(navigator.credentials, options);
						}
					});
				}
			}
		}
	});

	const nativeCtrlCmdKeybindings = {
		mac: {
			always: new Set(['arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'backspace', 'delete']),
			noShift: new Set(['a', 'c', 'v', 'x', 'z']),
			withShift: new Set(['v', 'z']),
		},
		nonMac: {
			always: new Set(['arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'home', 'end', 'backspace', 'delete']),
			noShift: new Set(['a', 'c', 'v', 'x', 'z', 'y']),
			withShift: new Set(['v', 'z']),
		}
	};

	window.addEventListener('keydown', event => {
		if (!(event instanceof KeyboardEvent) || !event.isTrusted || event.defaultPrevented) {
			return;
		}

		const isNonEditingKey =
			event.key === 'Escape' ||
			/^F\d+$/.test(event.key) ||
			event.key.startsWith('Audio') ||
			event.key.startsWith('Media') ||
			event.key.startsWith('Browser');

		if (!(event.ctrlKey || event.altKey || event.metaKey) && !isNonEditingKey) {
			return;
		}

		if (event.key === 'Control' || event.key === 'Shift' || event.key === 'Alt' || event.key === 'Meta') {
			return;
		}

		if (event.key === 'Insert' || event.key === 'Help') {
			return;
		}

		const isMac = navigator.platform.indexOf('Mac') >= 0;
		if (event.altKey && !event.ctrlKey && !event.metaKey) {
			if (isMac || /^Numpad\d+$/.test(event.code)) {
				return;
			}
		}

		if (event.key === 'F10' && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
			return;
		}

		const ctrlCmd = isMac ? event.metaKey : event.ctrlKey;
		if (ctrlCmd && !event.altKey) {
			let key = event.key.toLowerCase();
			// Prefer remapped Latin letters, falling back to the physical key for non-Latin layouts.
			if (!/^[a-z]$/.test(key) && /^Key[A-Z]$/.test(event.code)) {
				key = event.code.slice(3).toLowerCase();
			}
			const keySetsToCheck = [
				nativeCtrlCmdKeybindings[isMac ? 'mac' : 'nonMac'].always,
				nativeCtrlCmdKeybindings[isMac ? 'mac' : 'nonMac'][event.shiftKey ? 'withShift' : 'noShift'],
			];
			if (keySetsToCheck.some(set => set.has(key))) {
				return;
			}

			if (isMac && event.ctrlKey && !event.shiftKey && key === ' ') {
				return;
			}
		}

		event.preventDefault();
		event.stopPropagation();
		ipcRenderer.send('vscode:browserView:keydown', {
			key: event.key,
			keyCode: event.keyCode,
			code: event.code,
			ctrlKey: event.ctrlKey,
			shiftKey: event.shiftKey,
			altKey: event.altKey,
			metaKey: event.metaKey,
			repeat: event.repeat
		});
	});

	// Electron's own prompt throws. Still let Blink decide whether a modal is allowed in this frame.
	const pagePrompt = (message = '', defaultValue = ''): string | null => {
		dialogProbeToken ??= ipcRenderer.sendSync('vscode:browserView:dialogProbe');
		if (!dialogProbeToken || !nativeConfirm(dialogProbeToken)) {
			return null;
		}
		return ipcRenderer.sendSync('vscode:browserView:prompt', String(message), String(defaultValue));
	};
	contextBridge.exposeInMainWorld('__vscode_helpers', { prompt: pagePrompt });
	contextBridge.executeInMainWorld({
		func: () => {
			window.prompt = (window as typeof window & { __vscode_helpers: { prompt: typeof pagePrompt } }).__vscode_helpers.prompt;
		}
	});

	// Only the isolated browser world can request a quote. Recover structure from the
	// selected range, never from page HTML, and check it against Chromium's visible text.
	function getQuote() {
		const selection = window.getSelection();
		if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) { return; }
		const plain = selection.toString();
		if (!plain.trim() || plain.length > 131072) { return; }
		const range = selection.getRangeAt(0);
		const common = range.commonAncestorContainer;
		const parent = common instanceof Element ? common : common.parentElement;
		const formula = 'mjx-container, .katex';
		const root = parent?.closest(`${formula}, pre, h1, h2, h3, h4, h5, h6`) ?? parent;
		if (!root || root.closest('input, textarea, select, [contenteditable]')) { return; }
		const blocks: { kind: 'heading' | 'code'; start: number; end: number }[] = [];
		let text = '', visible = '', separator = '', nodes = 0, hasMath = false;
		const separate = () => {
			if (!text || !separator) { return; }
			// Do not trim the end of a recorded code block or move its offsets.
			if (blocks.at(-1)?.end !== text.length) { text = text.trimEnd(); }
			if (!text.endsWith(separator)) { text += text.endsWith('\n') ? separator.slice(1) : separator; }
		};
		const append = (value: string, rendered = value) => {
			if (separator && !value.trim()) { return; }
			separate();
			text += separator ? value.trimStart() : value;
			separator = '';
			visible += rendered;
		};
		const visit = (node: Node, code: boolean): boolean => {
			if (text.length > 262144) { return false; }
			if (node instanceof Text) {
				const data = node.data.slice(node === range.startContainer ? range.startOffset : 0, node === range.endContainer ? range.endOffset : undefined);
				append(code ? data : data.replace(/[\t\r\n ]+/g, ' '));
				return true;
			}
			if (!(node instanceof Element) || node.matches('script, style, template, input, textarea, select, [contenteditable], [hidden]')) { return true; }
			const style = getComputedStyle(node);
			if (style.display === 'none' || style.visibility !== 'visible' || style.userSelect === 'none') { return true; }
			// Chromium supplies cell tabs and block line breaks that are absent from text nodes.
			// Preserve the native selection rather than joining values or changing code.
			if (style.display === 'table-cell' || (code && style.display !== 'inline' && style.display !== 'contents')) { return false; }
			if (!code && node.matches(formula)) {
				const math = node.querySelector<HTMLElement>(':scope > mjx-math');
				const tex = (math?.getAttribute('data-latex') ?? node.querySelector('.katex-mathml annotation[encoding="application/x-tex"]')?.textContent)?.trim();
				const rendered = (math ?? node as HTMLElement).innerText;
				if (!tex || tex.length > 8192 || !rendered?.trim() || /\\[\])]/.test(tex)) { return false; }
				const display = node.getAttribute('display') === 'true' || node.parentElement?.classList.contains('katex-display');
				if (display) { separator = '\n\n'; }
				append(display ? `\\[${tex}\\]` : `\\(${tex}\\)`, rendered);
				if (display) { separator = '\n\n'; }
				hasMath = true;
				return true;
			}
			if (node.matches('br')) { append('\n'); return true; }
			const kind = node.matches('pre') ? 'code' : node.matches('h1,h2,h3,h4,h5,h6') ? 'heading' : undefined;
			const boundary = kind || node.matches('p, blockquote') ? '\n\n' : !code && node.matches('div,li,tr,section') ? '\n' : '';
			if (boundary.length > separator.length) { separator = boundary; }
			if (kind) {
				separate();
				separator = '';
			}
			const start = text.length;
			for (const child of node.childNodes) {
				if (++nodes > 20000 || (range.intersectsNode(child) && !visit(child, code || kind === 'code'))) { return false; }
			}
			if (kind && text.length > start) {
				if ((blocks.at(-1)?.end ?? 0) > start) { return false; }
				blocks.push({ kind, start, end: text.length });
			}
			if (boundary.length > separator.length) { separator = boundary; }
			return true;
		};
		const compact = (value: string) => value.replace(/[\s\u200b]/g, '');
		if (!visit(root, false) || text.length > 262144 || (!hasMath && !blocks.length) || compact(visible) !== compact(plain)) { return; }
		return { plain, text, blocks };
	}

	const isolatedHelpers = {
		getQuote,
		scrollAt(x: number, y: number, dx: number, dy: number): boolean {
			// Wheel coordinates are relative to the viewport, independent of workbench zoom.
			for (let node = document.elementFromPoint(x * innerWidth, y * innerHeight); node; node = node.parentElement) {
				const style = getComputedStyle(node);
				const root = node === document.scrollingElement;
				const left = root || /auto|scroll/.test(style.overflowX) ? dx : 0;
				const top = root || /auto|scroll/.test(style.overflowY) ? dy : 0;
				if (!left && !top) { continue; }
				const { scrollLeft, scrollTop } = node;
				node.scrollBy({ left, top, behavior: 'instant' });
				if (scrollLeft !== node.scrollLeft || scrollTop !== node.scrollTop) { return true; }
				if (root || (top && style.overscrollBehaviorY !== 'auto') || (left && style.overscrollBehaviorX !== 'auto')) { break; }
			}
			return false;
		},
		getSelectedText(): string {
			try {
				return window.getSelection()?.toString() ?? '';
			} catch {
				return '';
			}
		}
	};

	try {
		contextBridge.exposeInIsolatedWorld(999, 'browserViewAPI', isolatedHelpers);
	} catch (error) {
		console.error(error);
	}
}

init();
