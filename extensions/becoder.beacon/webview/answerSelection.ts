/* Copyright (c) BeCoder contributors. Licensed under MIT. */

import { readContentSelection } from '../../becoder.shared/browser/content/selection';

const excluded = 'button, input, textarea, select, [contenteditable], [role="button"], [role="toolbar"]';

function captureAnswer(target: EventTarget | null) {
	if (!(target instanceof Element) || target.closest(excluded)) { return; }
	const body = target.closest<HTMLElement>('.assistant > .markdown[data-answer-revision]');
	const selection = window.getSelection();
	if (!body || !selection || selection.rangeCount !== 1 || selection.isCollapsed) { return; }
	const range = selection.getRangeAt(0);
	if (!body.contains(range.commonAncestorContainer) || !range.intersectsNode(target)) { return; }
	for (const element of body.querySelectorAll(excluded)) {
		if (range.intersectsNode(element)) { return; }
	}
	const text = readContentSelection(selection, range);
	if (!text.trim()) { return; }
	return { id: Number(body.dataset.answerId), revision: Number(body.dataset.answerRevision), text, captureId: crypto.randomUUID() };
}

/** Menu arguments contain no answer, selection, workspace or conversation identity. */
export function installAnswerSelection(viewKey: () => string, post: (message: unknown) => void): () => void {
	const menu = (event: MouseEvent) => {
		const answer = captureAnswer(event.target);
		if (answer) {
			document.body.dataset.vscodeContext = JSON.stringify({ beCoderAnswerSelection: true, beCoderCaptureId: answer.captureId });
			post({ type: 'answerSelection', viewKey: viewKey(), ...answer });
		} else {
			delete document.body.dataset.vscodeContext;
		}
	};
	document.addEventListener('contextmenu', menu);
	return () => document.removeEventListener('contextmenu', menu);
}
