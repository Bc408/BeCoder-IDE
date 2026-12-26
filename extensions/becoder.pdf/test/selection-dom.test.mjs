/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors.
 *  Licensed under the Apache License, Version 2.0. See ../LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
const require = createRequire(new URL('../../becoder.cph/package.json', import.meta.url));
const { JSDOM } = require('jsdom');

test('PDF page extraction waits for native full loading and rejects replaced document results', async () => {
	const module = await import('../preview-src/selection.mjs');
	assert.equal(typeof module.installPdfPageReading, 'function', 'Reuse loaded PDF.js document for page text');
	const dom = new JSDOM('<body></body>');
	try {
		const { window } = dom; const messages = []; let version = 0; let finishLoad; let finishText;
		const loaded = new Promise(resolve => { finishLoad = resolve; });
		const document = { numPages: 3, getDownloadInfo: () => loaded, getPage: async () => ({ getTextContent: async () => ({ items: [{ str: '题目', hasEOL: true }, { str: 'x\0 y' }] }) }) };
		let current = document;
		const reader = module.installPdfPageReading(window, message => messages.push(message), () => version, () => current);
		const pending = reader.documentLoaded(document, 0);
		const request = pageNumber => window.dispatchEvent(new window.MessageEvent('message', { origin: window.origin, data: { action: 'becoderPdfReadPage', request: 'request', version, pageNumber } }));
		request(2); await new Promise(resolve => setTimeout(resolve, 0)); assert.equal(messages.at(-1).error, 'beacon-page-not-ready');
		finishLoad({ length: 100 }); await pending; assert.equal(messages.at(-1).pageCount, 3);
		request(2); await new Promise(resolve => setTimeout(resolve, 0)); assert.equal(messages.at(-1).text, '题目\nx y');
		request(4); await new Promise(resolve => setTimeout(resolve, 0)); assert.equal(messages.at(-1).error, 'beacon-invalid-context-input');
		document.getPage = async () => ({ getTextContent: () => new Promise(resolve => { finishText = resolve; }) });
		request(1); await new Promise(resolve => setTimeout(resolve, 0)); version++; current = undefined;
		finishText({ items: [{ str: 'stale text' }] }); await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(messages.at(-1).error, 'beacon-page-changed'); assert.equal(messages.at(-1).text, undefined);
	} finally { dom.window.close(); }
});

test('PDF context-menu capture freezes text-layer selection and excludes toolbar text', async () => {
	const module = new URL('../preview-src/selection.mjs', import.meta.url); assert.ok(existsSync(module), 'PDF needs a DOM selection owner');
	const { installPdfSelectionCapture } = await import(module.href);
	const dom = new JSDOM('<body><button id="toolbar">toolbar</button><div id="viewer"><div class="page" data-page-number="2"><div class="textLayer"><span>selected text</span></div></div></div></body>');
	try {
		const { window } = dom; const { document } = window; const messages = []; let version = 0;
		installPdfSelectionCapture(document, window, message => messages.push(message), () => version);
		const text = document.querySelector('span').firstChild; const range = document.createRange(); range.selectNodeContents(text); window.getSelection().addRange(range);
		text.parentElement.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true }));
		assert.equal(JSON.parse(document.body.dataset.vscodeContext).beCoderPdfSelection, true);
		window.getSelection().removeAllRanges();
		window.dispatchEvent(new window.MessageEvent('message', { origin: window.origin, data: { action: 'becoderPdfCaptureSelection', request: 'one', version: 0 } }));
		assert.deepEqual(messages[0], { type: 'becoderPdfSelection', request: 'one', version: 0, text: 'selected text', firstPage: 2, lastPage: 2 });
		const toolbar = document.querySelector('button'); const other = document.createRange(); other.selectNodeContents(toolbar); window.getSelection().addRange(other);
		toolbar.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true }));
		assert.equal(JSON.parse(document.body.dataset.vscodeContext).beCoderPdfSelection, false);
		version = 1; window.dispatchEvent(new window.MessageEvent('message', { origin: window.origin, data: { action: 'becoderPdfCaptureSelection', request: 'late', version: 0 } }));
		assert.equal(messages.length, 1);
	} finally { dom.window.close(); }
});

test('pdf physical pages survive selection; menu IDs are single-use and never fall back', async () => {
	const { installPdfSelectionCapture } = await import('../preview-src/selection.mjs');
	const dom = new JSDOM(`<body><div id="viewer">
		<div class="page" data-page-number="2"><div class="textLayer"><span>before alpha</span></div><div>annotation</div></div>
		<div class="page" data-page-number="3"><div class="textLayer"><span>middle</span><br><span>line</span></div></div>
		<div class="page" data-page-number="4"><div class="textLayer"><span>beta after</span></div></div>
		<div class="page" data-page-number="5"><canvas></canvas></div></div></body>`);
	try {
		const { window } = dom, { document } = window, messages = [];
		let version = 0;
		installPdfSelectionCapture(document, window, message => messages.push(message), () => version);
		const [start, middle, , end] = [...document.querySelectorAll('span')].map(span => span.firstChild);
		const menu = target => {
			target.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true }));
			return JSON.parse(document.body.dataset.vscodeContext);
		};
		const take = captureId => {
			window.dispatchEvent(new window.MessageEvent('message', { origin: window.origin, data: { action: 'becoderPdfCaptureSelection', request: 'take', version, captureId } }));
			return messages.at(-1);
		};
		const selection = window.getSelection();
		selection.setBaseAndExtent(middle, 0, middle, 4);
		assert.equal(take(undefined).text, 'midd', 'the original Ask command also works without a menu');
		const old = menu(middle.parentElement);
		selection.setBaseAndExtent(end, 4, start, 7);
		const current = menu(end.parentElement);
		assert.ok(current.beCoderCaptureId && current.beCoderCaptureId !== old.beCoderCaptureId);
		assert.deepEqual(Object.keys(current).sort(), ['beCoderCaptureId', 'beCoderPdfSelection']);
		selection.setBaseAndExtent(start, 0, start, 6);
		assert.equal(take(old.beCoderCaptureId).text, '');
		const reply = take(current.beCoderCaptureId);
		assert.deepEqual([reply.captureId, reply.firstPage, reply.lastPage], [current.beCoderCaptureId, 2, 4]);
		assert.equal(reply.text.trim().split(/\s+/).join(' '), 'alpha middle line beta');
		assert.equal(take(current.beCoderCaptureId).text, '');
		const stale = menu(start.parentElement); version++;
		assert.equal(take(stale.beCoderCaptureId).text, '');
		assert.deepEqual(menu(document.querySelector('canvas')), { beCoderPdfSelection: false });
		selection.removeAllRanges(); assert.deepEqual(menu(start.parentElement), { beCoderPdfSelection: false });
	} finally { dom.window.close(); }
});

test('PDF sidebar, chapter picker and breadcrumbs share navigable hierarchy and same-page destinations', async () => {
	const { buildSync } = createRequire(import.meta.url)('esbuild');
	const { outputFiles } = buildSync({
		stdin: { contents: `export { Sidebar } from './sidebar'; export { getSections } from './outline';`, resolveDir: fileURLToPath(new URL('../preview-src/', import.meta.url)) },
		bundle: true, write: false, format: 'iife', globalName: 'reader', loader: { '.css': 'empty' }
	});
	const dom = new JSDOM('<body><div tabindex="0"></div></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
	const { window } = dom;
	try {
		window.ResizeObserver = class { observe() {} };
		const { Sidebar, getSections } = window.eval(outputFiles[0].text + '\nreader;');
		const frame = () => new Promise(resolve => window.requestAnimationFrame(resolve));
		const doc = { numPages: 100, getDestination: async name => name === 'chapter' ? [91, 'Fit'] : null, getPageIndex: async () => { throw new Error('invalid'); } };
		const node = (title, dest, ...items) => ({ title, dest, items });
		const source = [node('目录', [0]), node('卷', null, node('分组', 'missing', node('贪心', 'chapter', node('贪心', [91, 'XYZ']), node('越界', [100]))))];
		const sections = await getSections(doc, source);
		assert.deepEqual(Array.from(sections, item => [item.title, item.level, item.page]), [['目录', 0, 1], ['贪心', 0, 92], ['贪心', 1, 92]]);
		const jumps = [];
		const sidebar = new Sidebar({ container: window.document.querySelector('div'), scrollPageIntoView: target => jumps.push(target) }, {}, {}, { on() {} }, true, () => {});
		sidebar.setDocument(doc, 2);
		const list = window.document.querySelector('.pdf-nav-outline');
		Object.defineProperty(list, 'clientHeight', { value: 360 });
		sidebar.setOutline(doc, sections);
		const rows = () => [...list.querySelectorAll('[role=treeitem]')];
		await frame();
		assert.deepEqual(rows().map(row => [row.title, row.getAttribute('aria-level')]), [['目录', '1'], ['贪心', '1'], ['贪心', '2']]);
		assert.deepEqual(Array.from(sidebar.getOutline().entries, item => item.parent), [-1, -1, 1]);
		rows()[1].querySelector('.pdf-nav-twist').click();
		await frame();
		assert.equal(rows().length, 2);
		sidebar.revealBookmark(2);
		await frame();
		assert.equal(rows().length, 3);
		assert.equal(sidebar.getOutline().index, 2);
		assert.equal(jumps[0].destArray[1], 'XYZ');
		assert.equal((await getSections(doc, [node('空目录', null)])).length, 0);
	} finally { window.close(); }
});
