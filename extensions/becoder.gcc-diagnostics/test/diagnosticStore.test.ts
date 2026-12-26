/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { suite, test } from 'node:test';

import type * as vscode from 'vscode';
import { DiagnosticStore, PublishedDiagnostics, type DiagnosticTargetRef } from '../src/diagnosticStore';

suite('diagnostic ownership store', () => {
	test('merges shared-header diagnostics from multiple translation units', () => {
		const store = new DiagnosticStore<string>();
		assert.deepStrictEqual([...store.replace('file:///a.cpp', new Map([
			['file:///a.cpp', ['a source']],
			['file:///shared.h', ['a header']]
		]))].sort(), ['file:///a.cpp', 'file:///shared.h']);
		store.replace('file:///b.cpp', new Map([['file:///shared.h', ['b header']]]));
		assert.deepStrictEqual(store.merged('file:///shared.h'), ['a header', 'b header']);

		assert.deepStrictEqual([...store.remove('file:///a.cpp')].sort(), ['file:///a.cpp', 'file:///shared.h']);
		assert.deepStrictEqual(store.merged('file:///shared.h'), ['b header']);
	});

	test('atomically replaces an owner and reports old and new affected URIs', () => {
		const store = new DiagnosticStore<number>();
		store.replace('owner', new Map([['old', [1]]]));
		assert.deepStrictEqual([...store.replace('owner', new Map([['new', [2]]]))].sort(), ['new', 'old']);
		assert.deepStrictEqual(store.merged('old'), []);
		assert.deepStrictEqual(store.merged('new'), [2]);
	});

	test('removes a deleted diagnostic URI from every translation-unit owner', () => {
		const store = new DiagnosticStore<string>();
		store.replace('a', new Map([['shared.h', ['from a']]]));
		store.replace('b', new Map([['shared.h', ['from b']]]));
		assert.deepStrictEqual([...store.removeUri('shared.h')], ['shared.h']);
		assert.deepStrictEqual(store.merged('shared.h'), []);
		assert.deepStrictEqual([...store.removeUri('missing.h')], []);
	});
});

suite('GCC publication identity', () => {
	const uri = 'file:///solution.cpp';
	const range = { startLine: 0, startColumn: 1, endLine: 0, endColumn: 4 };
	const ref: DiagnosticTargetRef = {
		uri, version: 4, language: 'cpp', source: 'BeCoder GCC', severity: 0, message: 'expected ;', range,
		related: [{ uri: 'file:///inc.h', range, message: 'declared here' }]
	};
	function document() {
		return { uri: { scheme: 'file', toString: () => uri }, version: 4, languageId: 'cpp', isClosed: false } as vscode.TextDocument;
	}
	function diagnostic(message = ref.message, relatedUri = ref.related[0].uri) {
		const span = { start: { line: 0, character: 1 }, end: { line: 0, character: 4 } };
		return {
			source: ref.source, message, severity: 0, range: span,
			relatedInformation: [{ message: 'declared here', location: { uri: { toString: () => relatedUri }, range: span } }]
		} as vscode.Diagnostic;
	}

	test('two errors overlap: resolve only the exact published message, range and related positions', () => {
		const publications = new PublishedDiagnostics();
		const doc = document();
		const errors = [diagnostic('other'), diagnostic(ref.message, 'file:///other.h'), diagnostic()];
		publications.track(doc, ref.version, errors);
		publications.publish(uri, errors);
		const hit = publications.resolvePublishedDiagnostic(ref);
		assert.strictEqual(hit?.document, doc);
		assert.strictEqual(hit?.diagnostic, errors[2]);
		for (const changed of [{ message: 'unknown' }, { version: 3 }, { language: 'c' }, { source: 'clangd' }, { severity: 1 },
			{ range: { ...range, startColumn: 0 } }, { related: [] }, { related: [{ ...ref.related[0], message: 'other' }] },
			{ related: [{ ...ref.related[0], range: { ...range, endLine: 1 } }] }]) {
			assert.strictEqual(publications.resolvePublishedDiagnostic({ ...ref, ...changed } as DiagnosticTargetRef), undefined);
		}
		publications.publish(uri, [errors[0]]);
		assert.strictEqual(publications.resolvePublishedDiagnostic(ref), undefined, 'not in the final deduplicated collection');
		publications.publish(uri, [errors[2], errors[2]]);
		assert.strictEqual(publications.resolvePublishedDiagnostic(ref), undefined, 'ambiguous publication');
	});

	test('replacement, revocation and reopening never revive an old handle, even for identical text', () => {
		const publications = new PublishedDiagnostics();
		const doc = document(), error = diagnostic();
		publications.publish(uri, [error]);
		assert.strictEqual(publications.resolvePublishedDiagnostic(ref), undefined, 'not an ordinary translation unit');
		publications.track(doc, ref.version, [error]);
		publications.publish(uri, [error]);
		const first = publications.resolvePublishedDiagnostic(ref)!;
		let changes = 0;
		first.onInvalidate(() => changes++);
		first.onInvalidate(() => changes++).dispose();
		publications.publish(uri, [error]);
		assert.strictEqual(changes, 1);
		assert.strictEqual(first.isCurrent(), false);
		const second = publications.resolvePublishedDiagnostic(ref)!;
		Object.assign(doc, { version: 5 });
		assert.strictEqual(second.isCurrent(), false);
		publications.publish(uri, [error]);
		assert.strictEqual(publications.resolvePublishedDiagnostic({ ...ref, version: 5 }), undefined, 'cannot retag stale diagnostics on merge');
		Object.assign(doc, { isClosed: true });
		const reopened = document(), next = diagnostic();
		publications.track(reopened, ref.version, [next]);
		publications.publish(uri, [next]);
		const third = publications.resolvePublishedDiagnostic(ref)!;
		assert.strictEqual(third.document, reopened);
		assert.strictEqual(first.isCurrent(), false);
		publications.invalidate(uri);
		assert.strictEqual(third.isCurrent(), false);
		assert.strictEqual(publications.resolvePublishedDiagnostic(ref), undefined);
	});
});
