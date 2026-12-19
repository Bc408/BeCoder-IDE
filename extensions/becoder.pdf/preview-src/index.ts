/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AnnotationEditorType, AnnotationMode, getDocument, GlobalWorkerOptions, PasswordResponses, type PDFDocumentLoadingTask, type PDFDocumentProxy } from 'pdfjs-dist';
import { EventBus, PDFFindController, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import './index.css';

import type { ExtensionMessage } from '../src/messages';
import { installPdfPageReading, installPdfSelectionCapture } from './selection.mjs';
import { Sidebar } from './sidebar';

type Destination = string | unknown[];

const vscode = acquireVsCodeApi<{ readonly location: string }>();
const assets = new URL('pdfjs/', import.meta.url).href;
const container = document.getElementById('viewerContainer') as HTMLDivElement;
const message = document.getElementById('message')!;

// The worker can't load files through the service worker of the webview, so start it from its
// source and let pdf.js load CMaps and fonts on the page (`useWorkerFetch: false`)
const workerStarted = fetch(`${assets}pdf.worker.min.mjs`).then(response => response.text()).then(source => {
	GlobalWorkerOptions.workerPort = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })), { type: 'module' });
});

const eventBus = new EventBus();
// Resolve relative PDF links against a synthetic directory, never the user's filesystem.
class ReaderLinks extends PDFLinkService {
	override addLinkAttributes(link: HTMLAnchorElement, url: string): void {
		if (!url.startsWith('https://pdf.invalid/sibling/')) {
			return;
		}
		link.href = '#';
		link.addEventListener('click', event => {
			event.preventDefault();
			vscode.postMessage({ type: 'open', target: url });
		});
	}
}

const linkService = new ReaderLinks({ eventBus });
const findController = new PDFFindController({ eventBus, linkService });
const style = getComputedStyle(document.documentElement);
const viewer = new PDFViewer({
	container,
	eventBus,
	linkService,
	findController,
	annotationMode: AnnotationMode.ENABLE,
	annotationEditorMode: AnnotationEditorType.DISABLE,
	imageResourcesPath: new URL('images/', import.meta.url).href,
	// Show documents in the colors of high contrast themes, like other editors
	pageColors: document.body.className.includes('vscode-high-contrast')
		? { background: style.getPropertyValue('--vscode-editor-background'), foreground: style.getPropertyValue('--vscode-editor-foreground') }
		: undefined,
});
linkService.setViewer(viewer);
const sidebar = new Sidebar(viewer, linkService, findController, eventBus, document.documentElement.lang.toLowerCase().startsWith('zh'), index => {
	vscode.postMessage({ type: 'pdfActiveBookmark', version, index });
});

// The native breadcrumb model may attach after the document is already visible.
function publishOutline(): void {
	vscode.postMessage({ type: 'pdfOutline', version, ...sidebar.getOutline() });
}

let version = -1;
let current: PDFDocumentProxy | undefined;
const send = (value: unknown) => vscode.postMessage(value);
installPdfSelectionCapture(document, window, send, () => version);
const pages = installPdfPageReading(window, send, () => version, () => current);

let loadingTask: PDFDocumentLoadingTask | undefined;
let loads = Promise.resolve();
let latestLoad = 0;
let sectionDestinations: Destination[] = [];
let setPassword: ((password: string) => void) | undefined;

async function load(request: Extract<ExtensionMessage, { type: 'load' }>, id: number): Promise<void> {
	await workerStarted;
	// Documents share the worker, which pdf.js only allows once the previous document is destroyed
	await loadingTask?.destroy();
	if (id !== latestLoad) {
		return; // A newer version of the file arrived meanwhile
	}
	const task = loadingTask = getDocument({
		data: request.data,
		docBaseUrl: 'https://pdf.invalid/sibling/current.pdf',
		wasmUrl: `${assets}wasm/`,
		iccUrl: `${assets}iccs/`,
		cMapUrl: `${assets}cmaps/`,
		standardFontDataUrl: `${assets}standard_fonts/`,
		useWorkerFetch: false,
		enableXfa: false,
	});
	task.onPassword = (callback: (password: string) => void, reason: number) => {
		setPassword = callback;
		vscode.postMessage({ type: 'password', incorrect: reason === PasswordResponses.INCORRECT_PASSWORD, load: id });
	};

	try {
		const pdfDocument = await task.promise;
		if (id !== latestLoad) {
			return;
		}
		current = pdfDocument;
		void pages.documentLoaded(pdfDocument, version);
		// Restore the position after a reload or after the editor was hidden
		const location = vscode.getState()?.location || request.fragment;
		const restore = () => {
			if (id !== latestLoad) {
				return;
			}
			viewer.currentScaleValue = request.zoom;
			if (location) {
				// The new version of the file may have fewer pages
				linkService.setHash(location.replace(/^page=\d+/, page => `page=${Math.min(Number(page.slice(5)), pdfDocument.numPages)}`));
			}
		};
		eventBus.on('pagesinit', () => {
			restore();
			// Until all pages are known, pages have the size of the first one, so like the viewer of
			// pdf.js, restore the position again when some pages have another size
			void viewer.pagesPromise?.then(() => location && !viewer.hasEqualPageSizes && id === latestLoad && restore());
		}, { once: true });
		viewer.setDocument(pdfDocument);
		sidebar.setDocument(pdfDocument, request.sidebar);
		linkService.setDocument(pdfDocument);
		message.textContent = '';

		const [pageLabels, outline] = await Promise.all([
			pdfDocument.getPageLabels().catch(() => null),
			pdfDocument.getOutline().catch(() => null),
		]);
		const sections = await getSections(pdfDocument, outline);
		if (id !== latestLoad) {
			return;
		}
		viewer.setPageLabels(pageLabels);
		sidebar.setOutline(pdfDocument, outline, sections);
		publishOutline();
		sectionDestinations = sections.map(section => section.destination);
		vscode.postMessage({ type: 'loaded', pageCount: pdfDocument.numPages, pageLabels, outline: sections.map(({ title, level, page }) => ({ title, level, page })) });
	} catch {
		// Unless a newer document replaced this one
		if (!task.destroyed && id === latestLoad) {
			vscode.postMessage({ type: 'error' });
		}
	}
}

/**
 * Returns the sections of the outline of `pdfDocument` that point to a place in the document.
 */
async function getSections(pdfDocument: PDFDocumentProxy, outline: Awaited<ReturnType<PDFDocumentProxy['getOutline']>> | null) {
	const sections: { title: string; level: number; destination: Destination }[] = [];
	const stack = (outline ?? []).map(item => ({ item, level: 0 })).reverse();
	while (stack.length) {
		const { item, level } = stack.pop()!;
		if (item.dest) {
			sections.push({ title: item.title, level, destination: item.dest });
		}
		for (let i = item.items.length - 1; i >= 0; --i) {
			stack.push({ item: item.items[i], level: level + 1 });
		}
	}
	return Promise.all(sections.map(async section => ({ ...section, page: await getPageNumber(pdfDocument, section.destination).catch(() => undefined) })));
}

async function getPageNumber(pdfDocument: PDFDocumentProxy, destination: Destination): Promise<number> {
	const [page] = (typeof destination === 'string' ? await pdfDocument.getDestination(destination) : destination) ?? [];
	return typeof page === 'number' ? page + 1 : await pdfDocument.getPageIndex(page as Parameters<PDFDocumentProxy['getPageIndex']>[0]) + 1;
}

let view = '';
eventBus.on('updateviewarea', ({ location }: { location: { pageNumber: number; pdfOpenParams: string } }) => {
	vscode.setState({ location: location.pdfOpenParams.slice(1) });
	// Scrolling within a page changes neither the page nor the zoom
	const current = `${location.pageNumber} ${viewer.currentScale}`;
	if (current !== view) {
		view = current;
		sidebar.updatePage(location.pageNumber);
		vscode.postMessage({ type: 'view', page: location.pageNumber, scale: viewer.currentScale });
	}
});
window.addEventListener('message', ({ data, origin }: MessageEvent<ExtensionMessage>) => {
	if (origin !== window.origin || !data) {
		return;
	}
	switch (data.type) {
		case 'load': {
			const id = ++latestLoad;
			current = undefined;
			version = data.version;
			view = '';
			sectionDestinations = [];
			setPassword = undefined;
			sidebar.setDocument(null, 0);
			publishOutline();
			viewer.setDocument(null);
			// A document that waits for its password would hold up the next one
			void loadingTask?.destroy();
			loads = loads.then(() => load(data, id)).catch(() => {
				if (id === latestLoad) {
					vscode.postMessage({ type: 'error' });
				}
			});
			break;
		}
		case 'message':
			if (data.load === undefined || data.load === latestLoad) {
				message.textContent = data.text;
			}
			break;
		case 'password':
			if (data.load === latestLoad) {
				setPassword?.(data.password);
			}
			break;
		case 'zoom':
			if (typeof data.value === 'number') {
				viewer.updateScale({ steps: data.value });
			} else {
				viewer.currentScaleValue = data.value;
			}
			break;
		case 'goToPage':
			viewer.currentPageLabel = data.page;
			break;
		case 'pdfRequestOutline':
			publishOutline();
			break;
		case 'pdfRevealBookmark':
			if (version === data.version) {
				sidebar.revealBookmark(data.index);
			}
			break;
		case 'goToSection':
			void linkService.goToDestination(sectionDestinations[data.index]);
			break;
		case 'sidebar':
			sidebar.toggle();
			break;
		case 'rotate':
			viewer.pagesRotation = (viewer.pagesRotation + 90) % 360;
			sidebar.rotate();
			break;
		case 'find':
			sidebar.search();
			break;
		case 'next':
			sidebar.next(data.previous);
			break;
	}
});

// Zoom with Ctrl or Cmd and the mouse wheel, which is also what pinching on a trackpad sends
container.addEventListener('wheel', event => {
	if (event.ctrlKey || event.metaKey) {
		event.preventDefault();
		viewer.updateScale({ scaleFactor: Math.exp(-Math.max(-25, Math.min(25, event.deltaY)) / 100), origin: [event.clientX, event.clientY], drawingDelay: 400 });
	}
}, { passive: false });

// Fit the pages to the editor again when it is resized
new ResizeObserver(() => {
	if (!current || !viewer.pagesCount) {
		return;
	}
	const scale = viewer.currentScaleValue;
	if (scale === 'auto' || scale === 'page-width' || scale === 'page-fit') {
		viewer.currentScaleValue = scale;
	}
	viewer.update();
}).observe(container);

// Keyboard navigation scrolls the focused element, so move focus from the webview to the document
window.addEventListener('focus', () => {
	if (document.activeElement === document.body) {
		container.focus();
	}
});

vscode.postMessage({ type: 'ready' });
