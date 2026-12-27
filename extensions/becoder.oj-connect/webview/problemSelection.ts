/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readContentBody, readContentSelection } from '../../becoder.shared/browser/content/selection';
import { vscode } from './request';

const excluded = 'button, input, textarea, select, [contenteditable], [role="button"], [role="alert"], [role="status"], [aria-busy="true"], .copyButton';

function selectedText(body: HTMLElement, target: EventTarget | null) {
	const selection = window.getSelection();
	if (selection?.rangeCount !== 1 || selection.isCollapsed || !(target instanceof Element) || !body.contains(target) || target.closest(excluded)) { return undefined; }
	const range = selection.getRangeAt(0);
	if (!body.contains(range.commonAncestorContainer) || !range.intersectsNode(target)) { return undefined; }
	for (const control of body.querySelectorAll(excluded)) {
		if (range.intersectsNode(control)) { return undefined; }
	}
	const contents = readContentSelection(selection, range);
	return contents.trim() ? { range: range.cloneRange(), contents, captureId: crypto.randomUUID() } : undefined;
}

/** Only announce the menu token. Text stays in this rendering until a matching host request. */
export function installProblemSelection(body: HTMLElement, version: number) {
	let frozen: ReturnType<typeof selectedText>;
	const contextMenu = (event: MouseEvent) => {
		frozen = selectedText(body, event.target);
		const context = JSON.parse(document.body.dataset.vscodeContext ?? '{}');
		context.beCoderProblemSelection = !!frozen;
		if (frozen) {
			context.beCoderCaptureId = frozen.captureId;
			vscode.postMessage({ type: 'problemSelectionFrozen', captureId: frozen.captureId, version });
		} else { delete context.beCoderCaptureId; }
		document.body.dataset.vscodeContext = JSON.stringify(context);
	};
	const receive = ({ origin, data }: MessageEvent) => {
		if (origin !== window.origin || data?.type !== 'captureProblemSelection' || typeof data.request !== 'string' || typeof data.captureId !== 'string') { return; }
		let contents = '', statement: string | undefined;
		if (frozen && frozen.captureId === data.captureId) {
			const { range } = frozen;
			if (!range.collapsed && body.isConnected && body.contains(range.commonAncestorContainer)) {
				contents = frozen.contents;
				if (data.includeStatement === true) { statement = readContentBody(body, excluded); }
			}
			frozen = undefined;
		}
		vscode.postMessage({ type: 'problemSelection', request: data.request, captureId: data.captureId, contents, ...(statement !== undefined && { statement }) });
	};
	document.addEventListener('contextmenu', contextMenu);
	window.addEventListener('message', receive);
	return () => {
		document.removeEventListener('contextmenu', contextMenu);
		window.removeEventListener('message', receive);
		const context = JSON.parse(document.body.dataset.vscodeContext ?? '{}');
		delete context.beCoderProblemSelection;
		delete context.beCoderCaptureId;
		if (Object.keys(context).length) { document.body.dataset.vscodeContext = JSON.stringify(context); }
		else { delete document.body.dataset.vscodeContext; }
	};
}
