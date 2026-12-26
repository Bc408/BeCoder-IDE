/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors.
 *  Licensed under the Apache License, Version 2.0. See ../LICENSE.
 *--------------------------------------------------------------------------------------------*/

/** Read only the selected portions of the loaded text layers, not annotations between pages. */
function selectedText(document, window, target) {
	const selection = window.getSelection();
	if (selection?.rangeCount !== 1 || selection.isCollapsed) { return undefined; }
	const range = selection.getRangeAt(0);
	const viewer = document.querySelector('#viewer');
	const layerOf = node => (node.nodeType === 1 ? node : node.parentElement)?.closest('.textLayer');
	const start = layerOf(range.startContainer), end = layerOf(range.endContainer);
	if (!start || !end || !viewer?.contains(start) || !viewer.contains(end)) { return undefined; }
	if (target && (!target.closest?.('.textLayer') || !range.intersectsNode(target))) { return undefined; }
	const parts = [];
	for (const layer of start === end ? [start] : viewer.querySelectorAll('.textLayer')) {
		if (!range.intersectsNode(layer)) { continue; }
		const number = Number(layer.closest('.page')?.dataset.pageNumber);
		if (!Number.isSafeInteger(number) || number < 1) { return undefined; }
		if (start === end) {
			const text = selection.toString();
			return text.trim() ? { text, firstPage: number, lastPage: number } : undefined;
		}
		const part = range.cloneRange();
		if (layer !== start) { part.setStart(layer, 0); }
		if (layer !== end) { part.setEnd(layer, layer.childNodes.length); }
		// Range.toString() drops PDF.js line breaks and can merge adjacent words.
		const fragment = part.cloneContents();
		for (const br of fragment.querySelectorAll('br')) { br.replaceWith('\n'); }
		const text = fragment.textContent;
		if (text.trim()) { parts.push({ number, text }); }
	}
	if (!parts.length) { return undefined; }
	return { text: parts.map(part => part.text).join('\n'), firstPage: parts[0].number, lastPage: parts.at(-1).number };
}

export function installPdfSelectionCapture(document, window, send, version) {
	let frozen;
	document.addEventListener('contextmenu', event => {
		const selected = selectedText(document, window, event.target);
		frozen = selected && { ...selected, version: version(), captureId: window.crypto.randomUUID() };
		const context = JSON.parse(document.body.dataset.vscodeContext ?? '{}');
		context.beCoderPdfSelection = !!frozen;
		if (frozen) { context.beCoderCaptureId = frozen.captureId; } else { delete context.beCoderCaptureId; }
		document.body.dataset.vscodeContext = JSON.stringify(context);
	});
	window.addEventListener('message', event => {
		const request = event.data;
		if (event.origin !== window.origin || request?.action !== 'becoderPdfCaptureSelection' || typeof request.request !== 'string' || request.version !== version()) { return; }
		// Only the original no-ID Ask command may read a selection without a menu.
		const { captureId } = request;
		let current;
		if (captureId === undefined && !frozen) {
			current = selectedText(document, window);
		} else if (frozen && (captureId === undefined || captureId === frozen.captureId)) {
			if (frozen.version === version()) { current = frozen; }
			frozen = undefined;
		}
		send({ type: 'becoderPdfSelection', request: request.request, version: version(), ...(captureId === undefined ? {} : { captureId }),
			text: current?.text ?? '', firstPage: current?.firstPage, lastPage: current?.lastPage });
	});
}

/** Use the viewer's existing worker/document, only after its native full download. */
export function installPdfPageReading(window, send, version, currentDocument) {
	let loadedDocument; let loadedVersion;
	window.addEventListener('message', async event => {
		const request = event.data;
		if (event.origin !== window.origin || request?.action !== 'becoderPdfReadPage' || typeof request.request !== 'string') { return; }
		const reply = { type: 'becoderPdfPage', request: request.request, version: request.version, pageNumber: request.pageNumber };
		const document = loadedDocument;
		try {
			if (request.version !== version()) { throw new Error('beacon-page-changed'); }
			if (!document || loadedVersion !== request.version || currentDocument() !== document) { throw new Error('beacon-page-not-ready'); }
			if (!Number.isSafeInteger(request.pageNumber) || request.pageNumber < 1 || request.pageNumber > document.numPages) { throw new Error('beacon-invalid-context-input'); }
			const page = await document.getPage(request.pageNumber);
			const { items } = await page.getTextContent();
			if (request.version !== version() || currentDocument() !== document) { throw new Error('beacon-page-changed'); }
			// Same string/EOL/null handling as PDFViewer.getAllText, restricted to one page.
			const text = items.map(item => (item.str ?? '') + (item.hasEOL ? '\n' : '')).join('').replaceAll('\0', '');
			send({ ...reply, text });
		} catch (error) {
			send({ ...reply, error: error instanceof Error && error.message.startsWith('beacon-') ? error.message : 'beacon-page-provider-unavailable' });
		}
	});
	return { async documentLoaded(document, capturedVersion) {
		if (!document) { return; }
		try {
			await document.getDownloadInfo();
			if (version() !== capturedVersion || currentDocument() !== document) { return; }
			loadedDocument = document; loadedVersion = capturedVersion;
			send({ type: 'becoderPdfDocumentReady', version: capturedVersion, pageCount: document.numPages });
		} catch { /* Native loading failure is shown by PDF.js; no disk fallback. */ }
	} };
}
