/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { suite, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type * as vscode from 'vscode';
import { PublishedDiagnostics, type DiagnosticTargetRef } from '../../becoder.gcc-diagnostics/src/diagnosticStore';
import { registerDiagnosticAnalysis } from '../src/diagnosticAnalysis';
import * as mock from './vscodeMock';

const analyze = '_becoder.beacon.analyzeDiagnostic';
const draft = '  FIRST\r\n' + 'int value;\r\n'.repeat(12000) + '/* password="hidden" */\r\nLAST  ';
const range = { startLine: 1, startColumn: 4, endLine: 1, endColumn: 9 };
const span = { start: { line: 1, character: 4 }, end: { line: 1, character: 9 } };

function fixture() {
	mock.reset('.');
	let reads = 0, confirmed = true, claimed = false, epoch = 0;
	const document = {
		uri: mock.Uri.file('/private/source.cpp'), version: 7, languageId: 'cpp', isClosed: false, isDirty: true,
		getText: (...args: unknown[]) => { assert.deepEqual(args, []); reads++; return draft; }
	};
	mock.workspace.textDocuments = [document];
	Object.assign(mock.window, { visibleTextEditors: [{ document }] });
	const other = mock.Uri.file('/private/header.h');
	const target: DiagnosticTargetRef = {
		uri: document.uri.toString(), version: 7, language: 'cpp', severity: 0, source: 'BeCoder GCC', message: 'error: Bearer SECRET', range,
		related: [{ uri: other.toString(), range, message: 'declared here: api_key=HIDDEN' }]
	};
	const error = {
		range: span, message: target.message, source: target.source, severity: target.severity,
		relatedInformation: [{ location: { uri: other, range: span }, message: target.related[0].message }]
	} as unknown as vscode.Diagnostic;
	const publications = new PublishedDiagnostics();
	publications.track(document as unknown as vscode.TextDocument, document.version, [error]);
	const replace = () => publications.publish(target.uri, [error]);
	replace();
	mock.extensions.getExtension = id => id === 'becoder.gcc-diagnostics' ? {
		isActive: true, exports: publications, activate: async () => { throw new Error('do not start GCC'); }
	} : undefined;
	let id = randomUUID();
	mock.commandHandlers.set('_becoder.beacon.claimDiagnostic', token => {
		if (claimed || token !== id) { return; }
		claimed = true;
		return { intent: 12, target };
	});
	mock.commandHandlers.set('_becoder.beacon.confirmDiagnostic', token => confirmed && claimed && token === id);
	const opened: Parameters<Parameters<typeof registerDiagnosticAnalysis>[0]>[] = [];
	const registration = registerDiagnosticAnalysis((...args) => opened.push(args), () => epoch);
	return {
		document, target, opened, reads: () => reads, registration, replace, invalidate: () => publications.invalidate(target.uri),
		retire: () => { epoch++; }, revoke: () => { confirmed = false; }, click: () => mock.commands.executeCommand(analyze, id),
		newClick: () => { id = randomUUID(); claimed = false; return mock.commands.executeCommand(analyze, id); }
	};
}

suite('Beacon GCC hover analysis', () => {
	test('only a claimed click freezes the complete dirty draft without exposing file paths or reading related files', async () => {
		const f = fixture();
		await mock.commands.executeCommand(analyze, f.target);
		await mock.commands.executeCommand(analyze, randomUUID());
		assert.equal(f.reads(), 0);
		await f.click();
		await f.click();
		assert.equal(f.opened.length, 1);
		const [[{ material, isCurrent }, intent]] = f.opened;
		assert.equal(intent, 12);
		assert.equal(isCurrent(), true);
		assert.equal(f.reads(), 1);
		assert.equal(material.code, draft.replace('hidden', '[redacted]'));
		assert.deepEqual([material.version, material.language, material.range], [7, 'cpp', range]);
		assert.deepEqual(material.related?.[0].range, range);
		assert.equal(material.message, 'error: Bearer [redacted]');
		assert.equal(material.related?.[0].message, 'declared here: api_key=[redacted]');
		assert.doesNotMatch(JSON.stringify(material), /private|file:|SECRET|HIDDEN/);
		assert.ok(Object.isFrozen(material) && Object.isFrozen(material.range) && Object.isFrozen(material.related?.[0].range));
		assert.deepEqual(mock.commandCalls.filter(call => call.id === '_becoder.beacon.context').map(call => call.args),
			[['checkPageAccess', { source: f.document.uri.fsPath }]]);
		f.registration.dispose();
	});

	test('independent clicks retain local document identity but reopening the same URI does not', async () => {
		const f = fixture();
		await f.click();
		await f.newClick();
		assert.equal(f.opened.length, 2);
		const [[first], [second]] = f.opened;
		assert.notEqual(first, second);
		assert.equal(first.material.documentId, second.material.documentId);
		f.registration.dispose();
		const next = fixture();
		await next.click();
		assert.notEqual(first.material.documentId, next.opened[0][0].material.documentId);
		next.registration.dispose();
	});

	test('dirty edit invalidates streaming; completed subscriptions can detach', async () => {
		const f = fixture();
		await f.click();
		assert.equal(f.opened.length, 1);
		const [[input]] = f.opened;
		let stopped = 0;
		input.onInvalidate(() => stopped++).dispose();
		const subscription = input.onInvalidate(() => stopped++);
		f.document.version++;
		f.invalidate();
		f.replace();
		assert.equal(input.isCurrent(), false);
		assert.equal(stopped, 1);
		subscription.dispose();
		f.registration.dispose();
	});

	for (const command of ['_becoder.beacon.claimDiagnostic', '_becoder.beacon.context', '_becoder.beacon.confirmDiagnostic']) {
		test('closing the auxiliary window during ' + command + ' retires only the old click', async () => {
			const f = fixture();
			const original = mock.commandHandlers.get(command)!;
			mock.commandHandlers.set(command, (...args) => {
				mock.commandHandlers.set(command, original);
				f.retire();
				return original(...args);
			});
			await f.click();
			assert.deepEqual([f.reads(), f.opened.length], [0, 0]);
			await f.newClick();
			assert.deepEqual([f.reads(), f.opened.length], [1, 1]);
			f.registration.dispose();
		});
	}

	for (const change of ['replaced', 'closed and reopened', 'edited', 'permission denied', 'hover changed', 'disposed']) {
		test(`${change} during access check prevents capture`, async () => {
			const f = fixture();
			let checked = false;
			mock.commandHandlers.set('_becoder.beacon.context', () => {
				checked = true;
				switch (change) {
					case 'replaced': f.replace(); break;
					case 'edited': f.document.version++; break;
					case 'closed and reopened': mock.workspace.textDocuments = [{ ...f.document }]; f.document.isClosed = true; break;
					case 'permission denied': throw new Error('protected');
					case 'hover changed': f.revoke(); break;
					case 'disposed': f.registration.dispose(); break;
				}
			});
			await f.click();
			assert.equal(checked, true);
			assert.deepEqual([f.reads(), f.opened.length], [0, 0]);
			f.registration.dispose();
		});
	}
});
