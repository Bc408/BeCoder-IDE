/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { test } from 'node:test';
import type { IAtCoderSourcePayload, SubmissionEvaluation } from 'becoder-oj-connect';
import { SubmissionController, type SubmissionHost } from '../src/workflowController';
import { AtCoderAdapter, type AtCoderHost } from '../src/adapters/atcoder/adapter';
import { defaultDirectories } from '../src/settings';
import { OjPreferences } from '../src/preferences';

const snapshot = { uri: 'file:///C:/c++/atcoder/abc086_a.cpp', fileName: 'abc086_a.cpp', version: 7, family: 'cpp' as const, source: 'first\r\n稿\r\n' };

test('pending observation cannot delay receipt cleanup or a new submission', async () => {
	const f = fixture(), publication = Promise.withResolvers<void>(), secondSend = Promise.withResolvers<void>();
	let observations = 0, finishes = 0, settled = false;
	f.host.onRecord = () => { observations++; return publication.promise; };
	f.host.beginEvaluation = () => ({ update() { }, finish() { finishes++; } });
	const send = f.bridge.sendAndConfirm;
	f.bridge.sendAndConfirm = async (...args) => {
		const outcome = await send(...args);
		if (outcome.kind !== 'record') { throw new Error('expected record'); }
		return { ...outcome, observed: { attemptId: 'observation', snapshot: { ref: outcome.record, phase: 'finished', rawStatus: 'AC', sourceVerification: 'matched' } } };
	};
	f.host.runWithProgress = async (_name, operation) => operation(() => undefined);
	const first = f.controller.submit(snapshot).then(value => { settled = true; return value; });
	let next: ReturnType<typeof f.controller.submit> | undefined;
	try {
		await new Promise(resolve => setImmediate(resolve));
		assert.strictEqual(observations, 1);
		assert.strictEqual(settled, true);
		assert.strictEqual(f.releases(), 1);
		assert.strictEqual(f.reveals(), 1);
		assert.strictEqual(finishes, 1);
		const immediate = f.bridge.sendAndConfirm;
		f.bridge.sendAndConfirm = async (...args) => { await secondSend.promise; return immediate(...args); };
		next = f.controller.submit(snapshot); void next.catch(() => undefined);
		await new Promise(resolve => setImmediate(resolve));
		publication.resolve(); await first;
		await assert.rejects(f.controller.submit(snapshot), /already in progress/);
	} finally { publication.resolve(); secondSend.resolve(); await first; await next; }
});

function fixture() {
	const sent: IAtCoderSourcePayload[] = [];
	let releases = 0, reveals = 0, cancels = 0;
	const bridge: AtCoderHost = {
		openTask: async url => ({ handle: 'opaque', url }),
		inspectTask: async () => ({ languages: [{ id: '6017', label: 'C++17' }], hasDraft: false }),
		sendAndConfirm: async (_page, payload) => { sent.push(payload); return { kind: 'record', record: { problem: { site: 'atcoder', nativeId: 'abc086/abc086_a', url: _page.url }, id: '11', url: 'https://atcoder.jp/contests/abc086/submissions/11' } }; },
		readProblem: async () => { throw new Error('unused'); }, readRecord: async () => { throw new Error('unused'); }, reconcile: async () => { throw new Error('unused'); }, loginSummary: async () => ({ site: 'atcoder', state: 'unknown' }),
		cancel: async () => { cancels++; }, release: async () => { releases++; }
	};
	const host: SubmissionHost = {
		adapters: [new AtCoderAdapter(bridge)], directories: () => defaultDirectories,
		requestProblem: async () => undefined,
		chooseLanguage: async () => '6017', confirmDraft: async () => true,
		openRecord: async () => { reveals++; }, runWithProgress: async (_name, operation) => operation(() => undefined)
	};
	const values = new Map<string, unknown>();
	const preferences = new OjPreferences({ get: <T>(key: string) => values.get(key) as T | undefined, update: async (key, value) => { values.set(key, value); } });
	return { controller: new SubmissionController(host, preferences), bridge, host, sent, releases: () => releases, reveals: () => reveals, cancels: () => cancels };
}
test('a first submission uses the same upward compiler default as the statement and preserves an explicit choice', async () => {
	const f = fixture();
	const catalogues: string[][] = [];
	Object.assign(f.host, { onLanguages: (_problem: unknown, options: { id: string }[]) => { catalogues.push(options.map(option => option.id)); } });
	f.bridge.inspectTask = async () => ({ languages: [{ id: '6017', label: 'C++17 (GCC 7)' }, { id: '6023', label: 'C++23 (GCC 15.2)' }], hasDraft: false });
	f.host.chooseLanguage = async () => { throw new Error('A default compiler should already be selected.'); };
	await f.controller.submit(snapshot);
	assert.deepStrictEqual(catalogues, [['6017', '6023']], 'fresh options must reach open statements even when the picker is skipped');
	assert.strictEqual(f.sent[0].languageId, '6023');
	assert.strictEqual(f.controller.preferredLanguage('atcoder', 'cpp'), '6023');
	await f.controller.selectLanguage('atcoder', 'cpp', '6017');
	await f.controller.submit(snapshot);
	assert.strictEqual(f.sent[1].languageId, '6017', 'an explicit older standard must not be replaced');
});

test('a compiler write blocks only matching submissions and never replays them', async () => {
	const f = fixture(), saving = Promise.withResolvers<void>();
	const values = new Map<string, unknown>([['atcoder.cppCompiler', '23']]);
	const preferences = new OjPreferences({
		get: <T>(key: string) => values.get(key) as T | undefined,
		update: async (key, value) => { if (key === 'atcoder.cppCompiler') { await saving.promise; } values.set(key, value); }
	});
	const controller = new SubmissionController(f.host, preferences);
	let prepared = 0;
	f.bridge.inspectTask = async () => { prepared++; return { languages: [{ id: '23', label: 'C++23' }, { id: '20', label: 'C++20' }], hasDraft: false }; };
	const selection = controller.selectLanguage('atcoder', 'cpp', '20');
	try {
		await assert.rejects(controller.submit(snapshot), /saving.*compiler/i);
		assert.strictEqual(prepared, 0);
		await controller.selectLanguage('atcoder', 'c', '17');
		await assert.rejects(controller.selectLanguage('atcoder', 'cpp', '23'), /saving.*compiler/i);
	} finally { saving.resolve(); await selection; }
	assert.strictEqual(f.sent.length, 0);
	await controller.submit(snapshot);
	assert.deepStrictEqual(f.sent.map(value => value.languageId), ['20']);
});

test('failed compiler writes release the selection and never send or expose settings errors', async () => {
	const f = fixture();
	let saved: unknown, fail = true;
	const preferences = new OjPreferences({
		get: <T>() => saved as T | undefined,
		update: async (_key, value) => { if (fail) { throw new Error('private settings path'); } saved = value; }
	});
	const controller = new SubmissionController(f.host, preferences);
	await assert.rejects(controller.submit(snapshot), { message: 'oj-connect-compiler-save-failed', delivery: 'not-sent' });
	assert.strictEqual(f.sent.length, 0);
	fail = false;
	await controller.selectLanguage('atcoder', 'cpp', '6017');
	await controller.submit(snapshot);
	assert.strictEqual(f.sent.length, 1);
});

test('changing compilers during source revalidation cannot dispatch the old selection', async () => {
	const f = fixture();
	f.bridge.inspectTask = async () => ({ languages: [{ id: '23', label: 'C++23' }, { id: '20', label: 'C++20' }], hasDraft: false });
	await f.controller.selectLanguage('atcoder', 'cpp', '23');
	await assert.rejects(f.controller.submit(snapshot, undefined, undefined, undefined, undefined, () => f.controller.selectLanguage('atcoder', 'cpp', '20')), /compiler.*changed/i);
	assert.strictEqual(f.sent.length, 0);
	assert.strictEqual(f.releases(), 1);
	await f.controller.submit(snapshot);
	assert.deepStrictEqual(f.sent.map(value => value.languageId), ['20']);
});

test('AtCoder progress follows only the active handle and retains the selected language and source byte count', async () => {
	const f = fixture(), adapter = f.host.adapters[0] as AtCoderAdapter, send = f.bridge.sendAndConfirm;
	const evaluations: SubmissionEvaluation[] = [], phases: string[] = [];
	f.host.beginEvaluation = value => {
		evaluations.push(value);
		return { update(next) { evaluations.push(next); }, finish() { } };
	};
	f.host.runWithProgress = async (_name, operation) => operation(value => phases.push(value.phase));
	f.bridge.sendAndConfirm = async (page, payload) => {
		adapter.updateProgress('foreign', 'confirming');
		adapter.updateProgress(page.handle, 'invalid');
		adapter.updateProgress(page.handle, 'verifying');
		adapter.updateProgress(page.handle, 'sending');
		adapter.updateProgress(page.handle, 'confirming');
		return send(page, payload);
	};
	assert.strictEqual((await f.controller.submit(snapshot))?.kind, 'record');
	adapter.updateProgress('opaque', 'verifying');
	assert.deepStrictEqual(phases, ['preparing', 'interaction', 'sending', 'confirming']);
	assert.deepStrictEqual(evaluations.map(value => value.phase), ['preparing', 'verifying', 'sending', 'confirming']);
	for (const value of evaluations) {
		assert.strictEqual(value.language, 'C++17');
		assert.strictEqual(value.codeLength, '10 B');
		assert.strictEqual(value.problem.nativeId, 'abc086/abc086_a');
	}
	assert.strictEqual(f.sent.length, 1);
});

test('snapshot is fixed before asynchronous language choice and normalized without saving', async () => {
	const f = fixture(), draft = { ...snapshot };
	f.host.chooseLanguage = async () => { draft.source = 'later'; draft.version++; return '6017'; };
	await f.controller.submit(draft);
	assert.strictEqual(f.sent[0].source, 'first\n稿\n');
	assert.strictEqual(draft.source, 'later');
	assert.strictEqual(f.reveals(), 1); assert.strictEqual(f.releases(), 1);
});
test('cancelled language choice and refused existing draft send nothing', async () => {
	const f = fixture(); f.host.chooseLanguage = async () => undefined;
	await f.controller.submit(snapshot); assert.strictEqual(f.sent.length, 0); assert.strictEqual(f.releases(), 1);
	const g = fixture(); g.bridge.inspectTask = async () => ({ languages: [{ id: '6017', label: 'C++23' }], hasDraft: true });
	g.host.confirmDraft = async () => false;
	await g.controller.submit(snapshot); assert.strictEqual(g.sent.length, 0);
});
test('concurrent shortcut and cancel during pending choice cannot send', async () => {
	const f = fixture(); let finish!: (value: string) => void, entered!: () => void;
	const ready = new Promise<void>(resolve => { entered = resolve; });
	f.host.chooseLanguage = () => { entered(); return new Promise(resolve => { finish = resolve; }); };
	const waiting = f.controller.submit(snapshot); await ready;
	await assert.rejects(f.controller.submit(snapshot), /progress/);
	await f.controller.cancel(); finish('6017');
	assert.strictEqual(await waiting, undefined); assert.strictEqual(f.sent.length, 0); assert.strictEqual(f.cancels(), 1);
});
test('dispose before open returns releases late page without inspection or sending', async () => {
	const f = fixture(); let finish!: (value: { handle: string; url: string }) => void;
	f.bridge.openTask = () => new Promise(resolve => { finish = resolve; });
	const waiting = f.controller.submit(snapshot);
	await f.controller.dispose(); finish({ handle: 'late', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' });
	assert.strictEqual(await waiting, undefined); assert.strictEqual(f.sent.length, 0); assert.strictEqual(f.releases(), 1);
});
test('other site directory never falls back to AtCoder', async () => {
	const f = fixture();
	await assert.rejects(f.controller.submit({ ...snapshot, uri: 'file:///C:/c++/luogu/abc086_a.cpp' }), /available.*luogu/);
	assert.strictEqual(f.sent.length, 0);
});

test('confirmed submission releases its page and busy state before the result panel finishes', async () => {
	const f = fixture();
	let open!: () => void, opened!: () => void;
	const ready = new Promise<void>(resolve => { opened = resolve; });
	f.host.openRecord = () => { opened(); return new Promise(resolve => { open = resolve; }); };
	const first = f.controller.submit(snapshot);
	await ready;
	assert.strictEqual(f.releases(), 1, 'a slow result panel must not retain the task page');
	let choose!: (value: string) => void;
	f.host.chooseLanguage = () => new Promise(resolve => { choose = resolve; });
	// A different source family forces a fresh language choice to hold the next task.
	f.bridge.inspectTask = async () => ({ languages: [{ id: '5001', label: 'C11' }], hasDraft: false });
	const second = f.controller.submit({ ...snapshot, family: 'c', fileName: 'abc086_a.c' });
	await new Promise(resolve => setImmediate(resolve));
	open(); await first;
	await assert.rejects(f.controller.submit(snapshot), /progress/, 'old completion must not clear the new task');
	f.host.openRecord = async () => undefined;
	choose('5001'); await second;
	assert.strictEqual(f.releases(), 2);
});

for (const result of ['record', 'cancelled-record', 'send-error'] as const) {
	test('cleanup failure preserves a receipt or the primary send error: ' + result, async () => {
		const f = fixture(), sending = f.bridge.sendAndConfirm;
		let releases = 0, cancels = 0;
		f.bridge.release = async () => { releases++; throw new Error('release failed'); };
		f.bridge.cancel = async () => { cancels++; throw new Error('cancel failed'); };
		f.bridge.sendAndConfirm = async (page, payload) => {
			if (result === 'send-error') { throw new Error('original send failure'); }
			if (result === 'cancelled-record') { await assert.rejects(f.controller.cancel(), /cancel failed/); }
			return sending(page, payload);
		};
		if (result === 'send-error') {
			await assert.rejects(f.controller.submit(snapshot), error => error instanceof Error && error.message === 'original send failure' && Reflect.get(error, 'delivery') === 'unconfirmed');
		} else { assert.strictEqual((await f.controller.submit(snapshot))?.kind, 'record'); assert.strictEqual(f.reveals(), 1); }
		assert.strictEqual(releases, 1);
		assert.strictEqual(cancels, result === 'cancelled-record' ? 1 : 0);
	});
}

test('old request cleanup cannot clear a newer submission', async () => {
	const f = fixture(), released = Promise.withResolvers<void>(), releasing = Promise.withResolvers<void>();
	const opened = Promise.withResolvers<void>(), close = Promise.withResolvers<void>();
	const choosing = Promise.withResolvers<void>(), choose = Promise.withResolvers<string>();
	let releases = 0;
	f.bridge.release = async () => { if (++releases === 1) { releasing.resolve(); await released.promise; } };
	f.host.openRecord = async () => { opened.resolve(); await close.promise; };
	const first = f.controller.submit(snapshot);
	let second: ReturnType<typeof f.controller.submit> | undefined;
	try {
		await releasing.promise;
		await assert.rejects(f.controller.submit(snapshot), /already in progress/);
		released.resolve(); await opened.promise;
		f.bridge.inspectTask = async () => ({ languages: [{ id: '5001', label: 'C11' }], hasDraft: false });
		f.host.chooseLanguage = () => { choosing.resolve(); return choose.promise; };
		second = f.controller.submit({ ...snapshot, family: 'c', fileName: 'abc086_a.c' });
		await choosing.promise;
		close.resolve(); await first;
		await assert.rejects(f.controller.submit(snapshot), /already in progress/);
	} finally { released.resolve(); close.resolve(); choose.resolve('5001'); await Promise.allSettled([first, second]); }
	assert.strictEqual(releases, 2);
});
