/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { PdfBreadcrumbs } from '../../browser/pdfBreadcrumbs.contribution.js';

suite('PDF breadcrumbs', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const entries = [
		{ title: 'Chapter', parent: -1 },
		{ title: 'Example', parent: 0, pageLabel: 'Page 2' },
		{ title: 'Example', parent: 0, pageLabel: 'Page 3' },
		{ title: 'Appendix', parent: -1, pageLabel: 'Page 6' },
	];

	function pane(isCurrentInput = () => true) {
		const messages = disposables.add(new Emitter<{ message: unknown }>());
		const sent: unknown[] = [];
		const model = disposables.add(new PdfBreadcrumbs(URI.file('/test.pdf'), {
			onMessage: messages.event,
			async postMessage(message) { sent.push(message); return true; },
		}, isCurrentInput));
		const receive = (message: unknown) => messages.fire({ message });
		const path = () => model.config.breadcrumbsDataSource.getBreadcrumbElements().map(item => item.label);
		return { model, receive, sent, path };
	}

	test('keeps folders and duplicate titles in document order, reveals only on confirmation', () => {
		const { model, receive, sent, path } = pane();
		receive({ type: 'pdfOutline', entries, version: 1, index: 1 });
		assert.deepStrictEqual(path(), ['Chapter', 'Example']);
		const roots = [...model.config.treeDataSource.getChildren(model)];
		assert.deepStrictEqual(roots.map(root => root.title), ['Chapter', 'Appendix']);
		const children = [...model.config.treeDataSource.getChildren(roots[0])];
		assert.deepStrictEqual(children.map(child => child.pageLabel), ['Page 2', 'Page 3']);
		model.preview().dispose();
		model.reveal(roots[0]);
		model.reveal(children[1]);
		assert.deepStrictEqual(sent, [{ type: 'pdfRequestOutline' }, { type: 'pdfRevealBookmark', version: 1, index: 2 }]);
	});

	test('an open picker survives a model refresh but cannot navigate a replaced editor', () => {
		let active = true;
		const { model, receive, sent } = pane(() => active);
		receive({ type: 'pdfOutline', entries, version: 4, index: 1 });
		const picked = model.activeElement!;
		receive({ type: 'pdfOutline', entries, version: 4, index: 1 });
		model.dispose();
		model.reveal(picked);
		active = false;
		model.reveal(picked);
		assert.deepStrictEqual(sent, [{ type: 'pdfRequestOutline' }, { type: 'pdfRevealBookmark', version: 4, index: 1 }]);
	});

	test('follows the active pane, drops stale picks on reload and clears an empty document', () => {
		const left = pane();
		const right = pane();
		for (const editor of [left, right]) {
			editor.receive({ type: 'pdfOutline', entries, version: 1, index: 1 });
		}
		const old = left.model.activeElement!;
		left.receive({ type: 'pdfActiveBookmark', version: 1, index: 3 });
		assert.deepStrictEqual(left.path(), ['Appendix']);
		assert.deepStrictEqual(right.path(), ['Chapter', 'Example']);
		left.receive({ type: 'pdfOutline', version: 2, entries: [], index: -1 });
		left.receive({ type: 'pdfOutline', version: 1, entries, index: 1 });
		assert.ok(left.model.isEmpty);
		assert.deepStrictEqual(left.path(), []);
		left.receive({ type: 'pdfOutline', version: 2, entries, index: -1 });
		left.receive({ type: 'pdfActiveBookmark', version: 1, index: 1 });
		left.model.reveal(old);
		assert.deepStrictEqual(left.path(), []);
		assert.deepStrictEqual(left.sent, [{ type: 'pdfRequestOutline' }]);
	});
});
