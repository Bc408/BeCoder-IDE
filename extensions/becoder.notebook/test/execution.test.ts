/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activate, deactivate } from '../src/extension';
import { state, notices, commands, workspace, Uri } from './executionMock';
import * as path from 'node:path';
import nativeFs, * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NotebookEdits } from '../src/editApi';
import { encodeNotebook } from '../src/model';
import { FileTools } from '../../becoder.beacon/src/fileTools';
import { runNotebookProgramGroup, type NotebookRunResult } from '../../danielpinto8zz6.c-cpp-compile-run/src/notebookProcess';
import { BeaconEvidence } from '../../danielpinto8zz6.c-cpp-compile-run/src/beaconEvidence';
import { beCoderNotebookStatusMime, beCoderNotebookStreamMime } from '../../../src/vs/workbench/contrib/becoder/common/beCoderNotebook';
import { NotebookLanguageDocuments } from '../src/languageDocuments';

test('Notebook mock broadcasts changes and close to all subscribers until disposed', () => {
	const received: string[] = [];
	const first = workspace.onDidChangeNotebookDocument(() => received.push('one'));
	const second = workspace.onDidChangeNotebookDocument(() => received.push('two'));
	const closeOne = workspace.onDidCloseNotebookDocument(() => received.push('close-one'));
	const closeTwo = workspace.onDidCloseNotebookDocument(() => received.push('close-two'));
	try {
		state.changed?.({}); state.closed?.({});
		assert.deepStrictEqual(received, ['one', 'two', 'close-one', 'close-two']);
		first.dispose(); closeOne.dispose(); received.length = 0;
		state.changed?.({}); state.closed?.({});
		assert.deepStrictEqual(received, ['two', 'close-two']);
	} finally { first.dispose(); second.dispose(); closeOne.dispose(); closeTwo.dispose(); }
});

test('language documents retain moved cells, distinguish copies and never guess unsaved directories', () => {
	const cells: any[] = [];
	const notebook: any = { uri: { scheme: 'untitled', toString: () => 'untitled:one.bcnb' }, notebookType: 'becoder-notebook', isClosed: false, getCells: () => cells };
	const make = (id: string): any => ({ kind: 2, notebook, metadata: { becoder: { id } }, document: { languageId: 'cpp', isClosed: false } });
	const first = make('first'), second = make('second'); cells.push(first, second);
	const selectedRoot: { value?: string } = {};
	let changes = 0;
	const api = new NotebookLanguageDocuments(() => [notebook], () => selectedRoot.value, () => changes++);
	const original = api.describe(first.document)!;
	assert.ok(original); assert.strictEqual(original.baseDirectory, undefined);
	cells.reverse(); api.changed(notebook);
	assert.strictEqual(api.describe(first.document)!.cellId, original.cellId);
	const copy = make('first'); cells.push(copy); api.changed(notebook);
	assert.strictEqual(api.describe(copy.document), undefined, 'pending duplicate identity must not acquire a language context');
	copy.metadata.becoder.id = 'copy'; api.changed(notebook);
	assert.notStrictEqual(api.describe(copy.document)!.cellId, original.cellId);
	selectedRoot.value = 'C:/selected'; api.changed(notebook);
	assert.strictEqual(api.describe(first.document)!.baseDirectory, selectedRoot.value);
	assert.notStrictEqual(api.describe(first.document)!.contextGeneration, original.contextGeneration);
	api.closed(notebook); notebook.isClosed = true;
	assert.strictEqual(api.describe(first.document), undefined);
	notebook.isClosed = false;
	assert.notStrictEqual(api.describe(first.document)!.notebookInstance, original.notebookInstance);
	assert.ok(changes > 0);
});

test('language and Save As changes invalidate context without depending on content or outputs', () => {
	let file = 'C:/one/programs.bcnb', languageId = 'cpp';
	const document: any = { uri: { scheme: 'file', get fsPath() { return file; }, toString: () => file }, notebookType: 'becoder-notebook', isClosed: false, getCells: () => [cell] };
	const source: any = { get languageId() { return languageId; }, isClosed: false, uri: { toString: () => 'cell:one' } };
	const cell: any = { kind: 2, metadata: { becoder: { id: 'one' } }, document: source };
	const api = new NotebookLanguageDocuments(() => [document], () => { throw Error('Saved notebooks must not ask for a root'); }, () => {});
	const first = api.describe(source)!;
	api.changed(document);
	assert.deepStrictEqual(api.describe(source), first);
	languageId = 'c'; api.changed(document);
	assert.notStrictEqual(api.describe(source)!.contextGeneration, first.contextGeneration);
	file = 'C:/two/new.bcnb'; api.changed(document);
	assert.strictEqual(api.describe(source)!.baseDirectory, path.dirname(file));
	languageId = 'becoder-input'; api.changed(document);
	assert.strictEqual(api.describe(source), undefined);
});

test('reading a changed cell before its Notebook event does not consume the invalidation', () => {
	const source: any = { languageId: 'c', isClosed: false, uri: { toString: () => 'cell:one' } };
	const cells: any[] = [{ kind: 2, metadata: { becoder: { id: 'one' } }, document: source }];
	const notebook: any = { uri: { scheme: 'untitled', toString: () => 'untitled:one.bcnb' }, notebookType: 'becoder-notebook', isClosed: false, getCells: () => cells };
	let root: string | undefined;
	let changes = 0;
	const api = new NotebookLanguageDocuments(() => [notebook], () => root, () => changes++);
	let previous = api.describe(source)!;
	for (const change of [
		() => { source.languageId = 'cpp'; },
		() => { cells.unshift({ kind: 1, metadata: {}, document: { languageId: 'markdown' } }); },
		() => { root = 'C:/selected'; }
	]) {
		change();
		// TextDocument open listeners can query the context before Notebook change.
		const current = api.describe(source)!;
		assert.ok(current.contextGeneration > previous.contextGeneration);
		const before = changes;
		api.changed(notebook);
		assert.strictEqual(changes, before + 1);
		api.changed(notebook);
		assert.strictEqual(changes, before + 1, 'Each observed context change is notified once');
		previous = current;
	}
});

const contentUri = (file: string) => ({ scheme: 'file', fsPath: file, toString: () => pathToFileURL(file).toString() });

function lifecycleNotebook(languages = ['cpp', 'becoder-input', 'becoder-input']) {
	const uri = (value: string) => ({ scheme: 'file', fsPath: value, path: value, toString: () => value });
	const document: any = { uri: uri('C:/practice/lifecycle.bcnb'), isClosed: false, notebookType: 'becoder-notebook', getCells: () => cells };
	const cells = languages.map((languageId, index) => ({ kind: 2, index, notebook: document, metadata: { becoder: { id: 'lifecycle-' + index, ...(languageId === 'becoder-input' ? { role: 'input', name: 'input-' + index } : {}) } }, document: { uri: uri('lifecycle-cell:' + index), languageId, getText: () => languageId === 'becoder-input' ? String(index) : 'int main(){}' }, outputs: [] }));
	const context = { subscriptions: [] as { dispose(): void }[] };
	state.executions.length = 0; state.cancellations.clear(); notices.length = 0;
	activate(context as never);
	return { document, cells, inputs: cells.filter(cell => cell.document.languageId === 'becoder-input'), async dispose() { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } } };
}

function lifecycleResult(status: 'completed' | 'runtime-error' | 'cancelled', input = '1'): NotebookRunResult {
	return { status, code: 'int main(){}', input, inputName: 'input', compileStdout: '', compileStderr: '', output: '', helperStderr: '', runtimeLimitMs: 2000, outputLimitBytes: 262144, truncated: false, omittedBytes: 0, startedAt: 1, endedAt: 2, exitCode: status === 'completed' ? 0 : status === 'runtime-error' ? 1 : undefined };
}

const streamText = (cell: any): string => cell.outputs.flatMap((output: any) => output.items).filter((item: any) => item.mime === beCoderNotebookStreamMime).map((item: any) => new TextDecoder().decode(item.data)).join('');

for (const preparation of ['captureCollectionScope', 'beginRun', 'beginActivity'] as const) {
	test(`Notebook lifecycle Stop during ${preparation} releases preparation and permits rerun`, async t => {
		const reached = Promise.withResolvers<void>(), released = Promise.withResolvers<void>();
		const execute = commands.executeCommand;
		let pause = true, runnerCalls = 0, resourceReleases = 0, activityReleases = 0;
		t.mock.method(commands, 'executeCommand', async (id: string, operation?: string) => {
			if (operation === preparation && pause) { reached.resolve(); await released.promise; }
			if (id === '_becoder.notebook.resource' && operation === 'release') { resourceReleases++; }
			if (operation === 'beginActivity') { return 'activity'; }
			if (operation === 'endActivity') { activityReleases++; }
			return execute(id, operation);
		});
		state.runner = { createEvidence: () => undefined, runNotebookProgramGroup: async () => { runnerCalls++; return { status: 'completed', results: [] }; } };
		const fixture = lifecycleNotebook();
		const running = state.controller.executeHandler(fixture.inputs, fixture.document);
		try {
			await reached.promise;
			for (const input of fixture.inputs) { assert.equal(typeof state.cancellations.get(input.document.uri.toString()), 'function', 'Stop must be connected before the first preparation await'); }
			state.cancellations.get(fixture.inputs[0].document.uri.toString())!();
			released.resolve(); await running;
			assert.equal(runnerCalls, 0, 'cancelled preparation must not enter Runner');
			assert.equal(resourceReleases, preparation === 'captureCollectionScope' ? 0 : 1);
			assert.equal(activityReleases, preparation === 'beginActivity' ? 1 : 0);
			assert.deepEqual(state.executions.map(entry => [entry.starts.length, entry.ends]), [[0, [[undefined, undefined]]], [0, [[undefined, undefined]]]]);
			assert.equal(state.cancellations.size, 0);
			pause = false;
			await state.controller.executeHandler(fixture.inputs, fixture.document);
			assert.equal(runnerCalls, 1, notices.join('\n'));
		} finally { released.resolve(); await running; await fixture.dispose(); }
	});
}

test('Notebook lifecycle Stop during output initialization leaves a terminal unrun attempt', async t => {
	const fixture = lifecycleNotebook();
	const entered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>();
	const create = state.controller.createNotebookCellExecution, execute = commands.executeCommand;
	const attempts = new Map<string, any>();
	let pause = true, runnerCalls = 0;
	t.mock.method(commands, 'executeCommand', async (id: string, target?: string, value?: any) => {
		if (id === '_becoder.notebook.cellMetadata' && value?.attempt) { attempts.set(target!, value.attempt); }
		return execute(id, target);
	});
	t.mock.method(state.controller, 'createNotebookCellExecution', (cell: unknown) => {
		const execution = create(cell), replace = execution.replaceOutput;
		t.mock.method(execution, 'replaceOutput', async (outputs: unknown[]) => {
			if (pause && cell === fixture.inputs[0]) { entered.resolve(); await released.promise; }
			await replace(outputs);
		});
		return execution;
	});
	state.runner = { runNotebookProgramGroup: async () => { runnerCalls++; return { status: 'completed', results: [] }; } };
	const running = state.controller.executeHandler(fixture.inputs, fixture.document);
	try {
		await entered.promise;
		state.cancellations.get(fixture.inputs[1].document.uri.toString())!();
		released.resolve(); await running;
		assert.equal(runnerCalls, 0);
		const attempt = attempts.get(fixture.inputs[0].document.uri.toString());
		assert.equal(attempt?.status, 'not-run');
		assert.equal(attempt?.reason, 'cancelled');
		assert.equal(attempt?.compileMs, undefined);
		assert.equal(attempt?.runMs, undefined);
		const status = fixture.inputs[0].outputs.flatMap((output: any) => output.items).find((item: any) => item.mime === beCoderNotebookStatusMime);
		assert.equal(JSON.parse(new TextDecoder().decode(status?.data)).status, 'not-run');
		assert.equal(attempts.has(fixture.inputs[1].document.uri.toString()), false);
		assert.deepEqual(state.executions.map(entry => entry.starts.length), [1, 0]);
		assert.equal(state.executions[0].ends.length, 1);
		assert.equal(state.executions[0].ends[0][0], undefined, 'an unrun input has no failed program result');
		assert.deepEqual(state.executions[1].ends, [[undefined, undefined]]);
		assert.equal(state.cancellations.size, 0);
		pause = false;
		await state.controller.executeHandler(fixture.inputs, fixture.document);
		assert.equal(runnerCalls, 1, notices.join('\n'));
	} finally { released.resolve(); await running; await fixture.dispose(); }
});

test('Notebook lifecycle Stop leaves later programs unstarted and ends their Pending executions', async () => {
	const fixture = lifecycleNotebook(['cpp', 'becoder-input', 'cpp', 'becoder-input']);
	let runnerCalls = 0;
	state.runner = { runNotebookProgramGroup: async (_request: unknown, signal: AbortSignal) => {
		runnerCalls++;
		state.cancellations.get(fixture.inputs[0].document.uri.toString())!();
		assert.equal(signal.aborted, true);
		return { status: 'cancelled', results: [] };
	} };
	try {
		await state.controller.executeHandler(fixture.inputs, fixture.document);
		assert.equal(runnerCalls, 1, notices.join('\n'));
		assert.deepEqual(state.executions.map(entry => [entry.starts.length, entry.ends.length]), [[1, 1], [0, 1]]);
		assert.deepEqual(state.executions[1].ends, [[undefined, undefined]]);
		assert.equal(state.cancellations.size, 0);
	} finally { await fixture.dispose(); }
});

test('Notebook lifecycle Stop cancels only its request in a shared document', async () => {
	const fixture = lifecycleNotebook();
	const entered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>();
	const signals: AbortSignal[] = [];
	state.runner = { runNotebookProgramGroup: async (_request: unknown, signal: AbortSignal) => {
		signals.push(signal); if (signals.length === 2) { entered.resolve(); }
		await released.promise;
		return { status: signal.aborted ? 'cancelled' : 'completed', results: [] };
	} };
	const first = state.controller.executeHandler([fixture.inputs[0]], fixture.document);
	const second = state.controller.executeHandler([fixture.inputs[1]], fixture.document);
	try {
		await entered.promise;
		state.cancellations.get(fixture.inputs[0].document.uri.toString())!();
		assert.deepEqual(signals.map(signal => signal.aborted), [true, false]);
		released.resolve(); await Promise.all([first, second]);
		assert.deepEqual(state.executions.map(entry => entry.ends.length), [1, 1]);
		assert.equal(state.cancellations.size, 0);
	} finally { released.resolve(); await Promise.all([first, second]); await fixture.dispose(); }
});

for (const failure of ['create', 'subscribe'] as const) {
	test(`Notebook lifecycle partial ${failure} failure releases owned executions and permits rerun`, async t => {
		const fixture = lifecycleNotebook();
		const create = state.controller.createNotebookCellExecution;
		let creations = 0, runnerCalls = 0;
		t.mock.method(state.controller, 'createNotebookCellExecution', (cell: unknown) => {
			creations++;
			if (creations === 2 && failure === 'create') { throw new Error('second execution creation failed'); }
			const execution = create(cell);
			if (creations === 2 && failure === 'subscribe') { execution.token.onCancellationRequested = () => { throw new Error('second execution subscription failed'); }; }
			return execution;
		});
		state.runner = { runNotebookProgramGroup: async () => { runnerCalls++; return { status: 'completed', results: [] }; } };
		try {
			await state.controller.executeHandler(fixture.inputs, fixture.document);
			assert.equal(runnerCalls, 0);
			assert.match(notices[0], /second execution (creation|subscription) failed/);
			assert.equal(state.executions.length, failure === 'create' ? 1 : 2);
			assert.ok(state.executions.every(entry => !entry.starts.length && entry.ends.length === 1));
			assert.equal(state.cancellations.size, 0);
			await state.controller.executeHandler(fixture.inputs, fixture.document);
			assert.equal(runnerCalls, 1, notices.join('\n'));
			assert.ok(state.executions.every(entry => entry.ends.length === 1));
		} finally { await fixture.dispose(); }
	});
}

test('Notebook lifecycle clear output stop and rerun keeps batches separate', async t => {
	const fixture = lifecycleNotebook(['cpp', 'becoder-input']);
	const entered = Promise.withResolvers<void>(), runnerReleased = Promise.withResolvers<void>();
	const writeEntered = Promise.withResolvers<void>(), writeReleased = Promise.withResolvers<void>();
	const create = state.controller.createNotebookCellExecution;
	let callbacks: any, signal: AbortSignal, runnerCalls = 0;
	t.mock.method(state.controller, 'createNotebookCellExecution', (cell: unknown) => {
		const execution = create(cell), append = execution.appendOutput;
		t.mock.method(execution, 'appendOutput', async (output: unknown) => { if (runnerCalls === 1) { writeEntered.resolve(); await writeReleased.promise; } await append(output); });
		return execution;
	});
	state.runner = { runNotebookProgramGroup: async (_request: unknown, currentSignal: AbortSignal, currentCallbacks: any) => {
		runnerCalls++; signal = currentSignal; callbacks = currentCallbacks;
		if (runnerCalls === 1) { entered.resolve(); await runnerReleased.promise; }
		else { callbacks.output(0, 'running', 'stdout', 'second batch'); }
		callbacks.finished(0, lifecycleResult(currentSignal.aborted ? 'cancelled' : 'completed'));
		return { status: currentSignal.aborted ? 'cancelled' : 'completed', results: [] };
	} };
	const running = state.controller.executeHandler(fixture.inputs, fixture.document);
	try {
		await entered.promise;
		callbacks.output(0, 'running', 'stdout', 'discard before clear');
		fixture.inputs[0].outputs = [];
		state.changed?.({ notebook: fixture.document, contentChanges: [], cellChanges: [{ cell: fixture.inputs[0], outputs: [] }] });
		callbacks.output(0, 'running', 'stdout', 'after clear');
		await writeEntered.promise;
		state.cancellations.get(fixture.inputs[0].document.uri.toString())!();
		assert.equal(signal!.aborted, true);
		runnerReleased.resolve();
		await state.controller.executeHandler(fixture.inputs, fixture.document);
		assert.equal(runnerCalls, 1, 'necessary output cleanup still owns the run slot; clicks are not queued');
		assert.equal(state.executions.length, 1);
		writeReleased.resolve(); await running;
		assert.equal(streamText(fixture.inputs[0]), 'after clear');
		await state.controller.executeHandler(fixture.inputs, fixture.document);
		assert.equal(runnerCalls, 2);
		assert.equal(streamText(fixture.inputs[0]), 'second batch');
		assert.deepEqual(state.executions.map(entry => entry.ends.length), [1, 1]);
		assert.equal(state.cancellations.size, 0);
	} finally { runnerReleased.resolve(); writeReleased.resolve(); await running; await fixture.dispose(); }
});

test('Notebook lifecycle close reopen and rerun ignores old document output', async t => {
	const fixture = lifecycleNotebook(['cpp', 'becoder-input']);
	const entered = Promise.withResolvers<void>(), runnerReleased = Promise.withResolvers<void>();
	const writeEntered = Promise.withResolvers<void>(), writeReleased = Promise.withResolvers<void>();
	const create = state.controller.createNotebookCellExecution;
	let callbacks: any, signal: AbortSignal, runnerCalls = 0;
	t.mock.method(state.controller, 'createNotebookCellExecution', (cell: unknown) => {
		const execution = create(cell), append = execution.appendOutput;
		t.mock.method(execution, 'appendOutput', async (output: unknown) => { if (runnerCalls === 1) { writeEntered.resolve(); await writeReleased.promise; } await append(output); });
		return execution;
	});
	state.runner = { runNotebookProgramGroup: async (_request: unknown, currentSignal: AbortSignal, currentCallbacks: any) => {
		runnerCalls++; signal = currentSignal; callbacks = currentCallbacks;
		if (runnerCalls === 1) { entered.resolve(); await runnerReleased.promise; }
		else { callbacks.output(0, 'running', 'stdout', 'reopened batch'); }
		callbacks.finished(0, lifecycleResult(currentSignal.aborted ? 'cancelled' : 'completed'));
		return { status: currentSignal.aborted ? 'cancelled' : 'completed', results: [] };
	} };
	const running = state.controller.executeHandler(fixture.inputs, fixture.document);
	try {
		await entered.promise;
		callbacks.output(0, 'running', 'stdout', 'old document output');
		await writeEntered.promise;
		fixture.document.isClosed = true; state.closed?.(fixture.document);
		assert.equal(signal!.aborted, true);
		const reopened: any = { ...fixture.document, isClosed: false, getCells: () => reopenedCells };
		const reopenedCells = fixture.cells.map(cell => ({ ...cell, notebook: reopened, document: { ...cell.document }, outputs: [] }));
		callbacks.output(0, 'running', 'stdout', 'old callback after close');
		runnerReleased.resolve();
		await state.controller.executeHandler([reopenedCells[1]], reopened);
		assert.equal(runnerCalls, 1, 'the same URI cannot overtake old cleanup');
		writeReleased.resolve(); await running;
		assert.deepEqual(reopenedCells[1].outputs, []);
		await state.controller.executeHandler([reopenedCells[1]], reopened);
		assert.equal(runnerCalls, 2, notices.join('\n'));
		assert.equal(streamText(reopenedCells[1]), 'reopened batch');
		assert.deepEqual(state.executions.map(entry => entry.ends.length), [1, 1]);
		assert.equal(state.cancellations.size, 0);
	} finally { runnerReleased.resolve(); writeReleased.resolve(); await running; await fixture.dispose(); }
});

for (const status of ['completed', 'runtime-error'] as const) {
	test(`Notebook lifecycle ${status} releases handles and permits rerun`, async t => {
		const fixture = lifecycleNotebook();
		const execute = commands.executeCommand;
		let runnerCalls = 0, resourceReleases = 0, runtimeReleases = 0;
		t.mock.method(commands, 'executeCommand', async (id: string, operation?: string) => {
			if (operation === 'beginRuntimeActivity') { return 'runtime'; }
			if (operation === 'endRuntimeActivity') { runtimeReleases++; }
			if (id === '_becoder.notebook.resource' && operation === 'release') { resourceReleases++; }
			return execute(id, operation);
		});
		state.runner = { runNotebookProgramGroup: async (request: any, _signal: AbortSignal, callbacks: any) => {
			runnerCalls++;
			for (const [index, input] of request.inputs.entries()) { callbacks.finished(index, lifecycleResult(status, input.text)); }
			return { status: 'completed', results: [] };
		} };
		try {
			await state.controller.executeHandler(fixture.inputs, fixture.document);
			await state.controller.executeHandler(fixture.inputs, fixture.document);
			assert.equal(runnerCalls, 2, notices.join('\n'));
			assert.equal(resourceReleases, 2); assert.equal(runtimeReleases, 2);
			assert.equal(state.executions.length, 4);
			assert.ok(state.executions.every(entry => entry.starts.length === 1 && entry.ends.length === 1 && entry.ends[0][0] === (status === 'completed')));
			assert.equal(state.cancellations.size, 0);
		} finally { await fixture.dispose(); }
	});
}

for (const alias of ['junction', 'case'] as const) {
	test(`Notebook ${alias} identity retains the loaded dirty content through ordinary file reads`, async t => {
		const root = await fs.mkdtemp(path.join(tmpdir(), 'becoder-notebook-owner-'));
		const owner = new NotebookEdits(async () => {}, new Set());
		t.mock.method(Uri, 'parse', (value: string) => contentUri(fileURLToPath(value)));
		try {
			const actual = path.join(root, 'actual'); await fs.mkdir(actual);
			const file = path.join(actual, 'notes.bcnb');
			await fs.writeFile(file, encodeNotebook({ cells: [{ kind: 2, languageId: 'cpp', value: 'saved program' }] }));
			const linked = path.join(root, 'alias');
			if (alias === 'junction') { await fs.symlink(actual, linked, 'junction'); }
			const document = { uri: contentUri(alias === 'junction' ? path.join(linked, 'notes.bcnb') : file.toUpperCase()), version: 1, isClosed: false, notebookType: 'becoder-notebook', metadata: {}, getCells: () => [{ kind: 2, document: { languageId: 'cpp', getText: () => 'dirty program' }, metadata: {}, outputs: [] }] };
			workspace.notebookDocuments = [document];
			const reader = new FileTools('workspace', [{ name: 'root', path: root }], undefined, { readRepresentation: (canonical, signal) => owner.readBeaconContent(contentUri(canonical).toString(), signal) });
			const result = await reader.execute({ operation: 'read', path: file }, new AbortController().signal);
			assert.equal(result.ok, true); assert.equal(JSON.parse(result.contents!).cells[0].source, 'dirty program');
		} finally { workspace.notebookDocuments = []; await owner.dispose(); assert.ok(root.startsWith(path.join(tmpdir(), 'becoder-notebook-owner-'))); await fs.rm(root, { recursive: true, force: true }); }
	});
}

for (const change of ['edit', 'close', 'replace'] as const) {
	test(`Notebook loaded owner ${change} during final verification rejects stale content`, async t => {
		const root = await fs.mkdtemp(path.join(tmpdir(), 'becoder-notebook-owner-'));
		const owner = new NotebookEdits(async () => {}, new Set());
		t.mock.method(Uri, 'parse', (value: string) => contentUri(fileURLToPath(value)));
		try {
			const file = path.join(root, 'notes.bcnb'); await fs.writeFile(file, encodeNotebook({ cells: [{ kind: 2, languageId: 'cpp', value: 'saved program' }] }));
			let captured = false;
			const document = { uri: contentUri(file), version: 1, isClosed: false, notebookType: 'becoder-notebook', metadata: {}, getCells: () => [{ kind: 2, document: { languageId: 'cpp', getText: () => { captured = true; return 'dirty program'; } }, metadata: {}, outputs: [] }] };
			workspace.notebookDocuments = [document];
			const stat = nativeFs.stat;
			t.mock.method(nativeFs, 'stat', async (...args: Parameters<typeof fs.stat>) => {
				const result = await stat(...args);
				if (captured) {
					if (change === 'edit') { document.version++; }
					if (change === 'close') { document.isClosed = true; }
					if (change === 'replace') { workspace.notebookDocuments = [{ ...document }]; }
				}
				return result;
			});
			const reader = new FileTools('workspace', [{ name: 'root', path: root }], undefined, { readRepresentation: (canonical, signal) => owner.readBeaconContent(contentUri(canonical).toString(), signal) });
			const result = await reader.execute({ operation: 'read', path: file }, new AbortController().signal);
			assert.equal(result.ok, false); assert.equal(result.code, 'conflict'); assert.equal(result.contents, undefined);
		} finally { workspace.notebookDocuments = []; await owner.dispose(); assert.ok(root.startsWith(path.join(tmpdir(), 'becoder-notebook-owner-'))); await fs.rm(root, { recursive: true, force: true }); }
	});
}

for (const scenario of ['scope-error', 'no-root', 'outside-root'] as const) {
	test(`Notebook collection scope ${scenario} preserves independent execution and the correct notification`, async t => {
		const uri = (value: string) => ({ scheme: 'file', fsPath: value, path: value, toString: () => value });
		const document: any = { uri: uri('C:/practice/scope.bcnb'), isClosed: false, notebookType: 'becoder-notebook', getCells: () => cells };
		const cells = ['cpp', 'becoder-input', 'cpp', 'becoder-input'].map((languageId, index) => ({ kind: 2, index, notebook: document, metadata: { becoder: { id: 'scope-' + index, ...(index % 2 ? { role: 'input', name: 'input' } : {}) } }, document: { uri: uri('scope-cell:' + index), languageId, getText: () => index % 2 ? '1' : 'int main(){}' }, outputs: [] }));
		const execute = commands.executeCommand;
		t.mock.method(commands, 'executeCommand', async (id: string, operation?: string) => {
			if (id === '_becoder.beacon.context' && operation === 'captureCollectionScope') {
				if (scenario === 'scope-error') { throw new Error('collection scope unavailable'); }
				return scenario === 'no-root' ? undefined : { slot: 'chosen', root: 'C:/other', workspaceIdentity: 'root', rootSelectionEpoch: 1 };
			}
			if (id === '_becoder.beacon.context' && operation === 'beginActivity') { return undefined; }
			return execute(id, operation);
		});
		let executions = 0;
		state.runner = { createEvidence: () => assert.fail('an excluded or failed collection has no evidence handle'), runNotebookProgramGroup: async () => { executions++; return { status: 'completed', results: [] }; } };
		const context = { subscriptions: [] as { dispose(): void }[] };
		try {
			notices.length = 0; activate(context as never);
			for (const count of [1, 2]) {
				await state.controller.executeHandler([cells[1], cells[3]], document);
				assert.equal(executions, count * 2, 'every frozen program still runs and the next action remains available');
				assert.equal(notices.length, scenario === 'scope-error' ? count : 0);
			}
			if (scenario === 'scope-error') { assert.equal(notices[0], 'This Notebook run record could not be saved to Beacon. Program execution is unaffected.'); }
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	});
}

test('a failed Notebook evidence capture warns once and leaves execution available', async () => {
	const uri = (value: string) => ({ scheme: 'file', fsPath: value, path: value, toString: () => value });
	const document: any = { uri: uri('C:/practice/failure.bcnb'), isClosed: false, notebookType: 'becoder-notebook', getCells: () => cells };
	const cells = ['cpp', 'becoder-input'].map((languageId, index) => ({ kind: 2, index, notebook: document, metadata: { becoder: { id: 'failure-' + index, ...(index ? { role: 'input', name: 'input' } : {}) } }, document: { uri: uri('failure-cell:' + index), languageId, getText: () => index ? '1' : 'int main(){}' }, outputs: [] }));
	let executions = 0;
	state.collect = true;
	state.runner = {
		createEvidence: (_handle: string, _producer: string, failed: (error: unknown) => void) => { failed(new Error('disk unavailable')); failed(new Error('disk unavailable')); return undefined; },
		runNotebookProgramGroup: async () => { executions++; return { status: 'completed', results: [] }; }
	};
	const context = { subscriptions: [] as { dispose(): void }[] };
	try {
		notices.length = 0; activate(context as never); await state.controller.executeHandler([cells[1]], document);
		assert.strictEqual(executions, 1); assert.strictEqual(notices.length, 1);
		assert.match(notices[0], /Notebook run record.*Beacon/);
		await state.controller.executeHandler([cells[1]], document); assert.strictEqual(executions, 2);
	} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } state.collect = false; }
});

test('selected input sends whole Notebook coordinates to Runner while retaining its internal program ordinal', async () => {
	const uri = (value: string) => ({ scheme: 'file', fsPath: value, path: value, toString: () => value });
	const document: any = { uri: uri('C:/practice/numbered.bcnb'), isClosed: false, notebookType: 'becoder-notebook', getCells: () => original };
	const cell = (index: number, languageId: string, value: string) => ({ kind: languageId === 'markdown' ? 1 : 2, index, notebook: document, metadata: { becoder: { id: 'numbered-' + index, ...(languageId === 'becoder-input' ? { role: 'input', name: 'same name' } : {}) } }, document: { uri: uri('numbered-cell:' + index), languageId, getText: () => value }, outputs: [] });
	const original = [cell(0, 'markdown', 'notes'), cell(1, 'cpp', 'first'), cell(2, 'becoder-input', '1'), cell(3, 'markdown', 'more'), cell(4, 'cpp', 'second'), cell(5, 'becoder-input', '2')];
	const observed: unknown[] = [];
	state.runner = { runNotebookProgramGroup: async (request: any) => { observed.push([request.code, request.codeNumber, request.codeCellNumber, request.inputs.map((input: any) => [input.text, input.cellNumber])]); return { status: 'completed', results: [] }; } };
	const context = { subscriptions: [] as { dispose(): void }[] };
	try { notices.length = 0; activate(context as never); await state.controller.executeHandler([original[5]], document); assert.deepEqual(observed, [['second', 2, 5, [['2', 6]]]], notices.join('\n')); }
	finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
});

for (const laterProgram of [false, true]) {
	test(`deleting an input during execution preserves the frozen ${laterProgram ? 'later program' : 'same program'} plan`, async () => {
		const uri = (value: string) => ({ scheme: 'file', fsPath: value, path: value, toString: () => value });
		const document: any = { uri: uri('C:/practice/study.bcnb'), isClosed: false, notebookType: 'becoder-notebook', getCells: () => present };
		const cell = (index: number, languageId: string, value: string) => ({ kind: 2, index, notebook: document, metadata: { becoder: { id: 'cell-' + index, ...(languageId === 'becoder-input' ? { role: 'input', name: 'input-' + index } : {}) } }, document: { uri: uri('cell:' + index), languageId, getText: () => value }, outputs: [] });
		const original = [cell(0, 'cpp', 'program-one'), cell(1, 'becoder-input', 'first'), ...(laterProgram ? [cell(2, 'cpp', 'program-two')] : []), cell(laterProgram ? 3 : 2, 'becoder-input', 'second')];
		let present = [...original], deleted = false; const executed: string[] = [];
		state.runner = { runNotebookProgramGroup: async (request: any, signal: AbortSignal, callbacks: any) => {
			for (const [index, input] of request.inputs.entries()) {
				if (!deleted) { deleted = true; const removed = original.at(-1)!; present = present.filter(cell => cell !== removed); state.changed?.({ notebook: document, contentChanges: [{ removedCells: [removed] }], cellChanges: [] }); }
				assert.equal(signal.aborted, false, 'Deleting an output destination is not a user stop');
				executed.push(input.text); callbacks.finished(index, { status: 'completed', input: input.text, output: '', truncated: false, omittedBytes: 0, endedAt: Date.now() });
			}
			return { status: 'completed', results: [] };
		} };
		const context = { subscriptions: [] as { dispose(): void }[] };
		try {
			notices.length = 0; activate(context as never);
			await state.controller.executeHandler(original.filter(cell => cell.document.languageId === 'becoder-input'), document);
			assert.deepEqual(executed, ['first', 'second'], notices.join('\n'));
			const removed = original.at(-1)!, execution = state.executions.find(entry => entry.cell === removed)!;
			assert.equal(execution.ends.length, 1);
			if (laterProgram) { assert.equal(execution.starts.length, 0); assert.deepEqual(removed.outputs, []); assert.deepEqual(execution.ends, [[undefined, undefined]]); }
		}
		finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } }
	});
}

for (const action of ['delete-current', 'delete-pending', 'stop', 'stop-delete', 'close'] as const) {
	test(`native ${action} cancellation preserves the correct frozen batch boundary`, async () => {
		const uri = (value: string) => ({ scheme: 'file', fsPath: value, path: value, toString: () => value });
		const document: any = { uri: uri(path.join(process.cwd(), 'cancellation.bcnb')), isClosed: false, notebookType: 'becoder-notebook', getCells: () => present };
		const cell = (index: number, languageId: string, value: string) => ({ kind: 2, index, notebook: document, metadata: { becoder: { id: 'cancel-' + index, ...(languageId === 'becoder-input' ? { role: 'input', name: 'input-' + index } : {}) } }, document: { uri: uri('cancel-cell:' + index), languageId, getText: () => value }, outputs: [] });
		const original = [cell(0, 'cpp', 'captured program'), cell(1, 'becoder-input', 'first'), cell(2, 'becoder-input', 'second')];
		let present = [...original], acted = false;
		const records: any[] = [], groups: Awaited<ReturnType<typeof runNotebookProgramGroup>>[] = [];
		const helperScript = `const fs=require('fs'),net=require('net');const socket=net.createConnection(process.argv[3]);socket.on('connect',()=>socket.write(JSON.stringify({type:'started',pid:process.pid})+'\\n'));socket.once('data',()=>{process.stdout.write(fs.readFileSync(process.argv[2],'utf8'));setTimeout(()=>{socket.write(JSON.stringify({type:'exit',code:0,runMs:100})+'\\n');socket.end();},100);});`;
		state.collect = true;
		state.runner = {
			createEvidence: (handle: string, producer: 'notebook', failed: (error: unknown) => void) => new BeaconEvidence(handle, producer, async (_operation, value: any) => { records.push(value.record); }, failed),
			runNotebookProgramGroup: async (request: any, signal: AbortSignal, callbacks: any) => {
				const result = await runNotebookProgramGroup(request, signal, {
					...callbacks,
					output: (index, phase, stream, text) => {
						callbacks.output(index, phase, stream, text);
						if (phase !== 'running' || !text || acted) { return; } acted = true;
						if (action === 'close') { document.isClosed = true; state.closed?.(document); }
						else {
							const target = original[action === 'delete-pending' ? 2 : 1];
							if (action === 'stop' || action === 'stop-delete') {
								state.cancellations.get(target.document.uri.toString())!();
								assert.equal(signal.aborted, true, 'An explicit stop must cancel immediately, before any deletion or RPC');
							}
							if (action !== 'stop') {
								// The native BeCoder deletion listener does not issue a cancellation token.
								present = present.filter(cell => cell !== target); state.changed?.({ notebook: document, contentChanges: [{ removedCells: [target] }], cellChanges: [] });
							}
						}
					}
				}, process.execPath, (_source, output) => ({ compiler: process.execPath, args: ['-e', 'require("fs").writeFileSync(process.argv[1],process.argv[2])', output, helperScript], environment: { ...process.env } as Record<string, string> }));
				groups.push(result); return result;
			}
		};
		const context = { subscriptions: [] as { dispose(): void }[] };
		try {
			notices.length = 0; activate(context as never);
			await state.controller.executeHandler(original.slice(1), document);
			assert.ok(acted, 'The real helper reached program execution');
			assert.equal(groups.length, 1, notices.join('\n')); assert.equal(records.length, 1, notices.join('\n'));
			const cancelled = action === 'stop' || action === 'stop-delete' || action === 'close';
			assert.equal(groups[0].status, cancelled ? 'cancelled' : 'completed');
			assert.deepEqual(groups[0].results.map(result => result.status), cancelled ? ['cancelled'] : ['completed', 'completed']);
			assert.equal(records[0].status, cancelled ? 'cancelled' : 'completed');
			assert.deepEqual(records[0].runs.map((run: any) => [run.status, run.skipReason]), cancelled ? [['cancelled', undefined], ['not-run', 'cancelled']] : [['completed', undefined], ['completed', undefined]]);
		} finally { await deactivate(); for (const item of context.subscriptions) { item.dispose(); } state.collect = false; state.cancellations.clear(); }
	});
}
