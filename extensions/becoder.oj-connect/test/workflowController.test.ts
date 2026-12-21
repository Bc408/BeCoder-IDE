/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { test } from 'node:test';
import type { OjAdapter, SubmissionSession } from '../src/adapters/adapter';
import type { ISourceSnapshot, ProblemRef, RecordRef } from '../src/domain';
import { SubmissionController, type SubmissionHost } from '../src/workflowController';
import { defaultDirectories, readDirectories } from '../src/settings';
import { luoguProblem } from '../src/adapters/luogu/task';
import { atCoderProblem } from '../src/adapters/atcoder/task';
import { OjPreferences } from '../src/preferences';
import { OperationError } from '../src/operationError';

const snapshot = { uri: 'file:///C:/cpp/luogu/P1001.cpp', fileName: 'P1001.cpp', version: 3, family: 'cpp' as const, source: 'first\r\n稿\r\n' };

for (const synchronous of [false, true]) {
	test('observation callbacks may throw or reject without controlling delivery: onRecord, synchronous=' + synchronous, async () => {
		const f = fixture(); let calls = 0;
		f.host.onRecord = () => { calls++; if (synchronous) { throw new Error('observation failed'); } return Promise.reject(new Error('observation failed')); };
		const prepare = f.luogu.prepare;
		f.luogu.prepare = async (...args) => {
			const session = await prepare(...args);
			return { ...session, send: async (input, progress, signal) => {
				progress({ phase: 'confirming', message: '', evaluation: { problem: args[0], phase: 'judging', attemptId: 'observation', codeLength: '1 B' } });
				const result = await session.send(input, progress, signal);
				if (result.kind !== 'record') { throw new Error('expected record'); }
				return { ...result, observed: { attemptId: 'observation', snapshot: { ref: result.record, phase: 'finished', rawStatus: 'AC', sourceVerification: 'matched' } } };
			} };
		};
		assert.strictEqual((await f.controller.submit(snapshot))?.kind, 'record');
		await new Promise(resolve => setImmediate(resolve));
		assert.strictEqual(calls, 1); assert.strictEqual(f.released(), 1); assert.strictEqual(f.records.length, 1);
	});
}

for (const completion of ['cancelled', 'unconfirmed', 'send-error'] as const) {
	test('a failing progress display cannot prevent resource cleanup: ' + completion, async () => {
		const f = fixture(), sending = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>();
		let settled = false, observed = 0;
		f.host.beginEvaluation = () => { observed++; throw new Error('preview failed'); };
		f.host.runWithProgress = (_name, operation) => operation(() => { throw new Error('display failed'); });
		const prepare = f.luogu.prepare;
		f.luogu.prepare = async (...args) => {
			const session = await prepare(...args);
			return { ...session, send: async (_input, progress) => {
				progress({ phase: 'confirming', message: '', evaluation: { problem: args[0], phase: 'judging', attemptId: 'observation', codeLength: '1 B' } });
				entered.resolve(); await sending.promise;
				if (completion === 'send-error') { throw new Error('primary send failure'); }
				return { kind: 'unconfirmed', problem: args[0], attemptId: 'observation', message: 'pending' };
			} };
		};
		const submission = f.controller.submit(snapshot);
		const checked = (completion === 'send-error' ? assert.rejects(submission, /primary send failure/) : submission.then(result => { assert.strictEqual(result?.kind, 'unconfirmed'); })).then(() => { settled = true; });
		try {
			await entered.promise;
			if (completion === 'cancelled') { await f.controller.cancel(); }
			sending.resolve(); await new Promise(resolve => setImmediate(resolve));
			assert.strictEqual(settled, true); assert.strictEqual(observed, 1); assert.strictEqual(f.released(), 1);
			assert.strictEqual(f.cancelled(), completion === 'cancelled' ? 1 : 0);
		} finally { sending.resolve(); await checked; }
	});
}
function fixture() {
	const sent: { site: string; snapshot: ISourceSnapshot; languageId: string }[] = [];
	const records: RecordRef[] = [];
	let selected = 0, released = 0, cancelled = 0;
	const make = (site: 'luogu' | 'atcoder', resolve: (input: string) => ProblemRef | undefined): OjAdapter => ({
		site, resolve, fileName: () => 'P1001.cpp', readProblem: async () => { throw new Error('unused'); }, loginSummary: async () => ({ site, state: 'unknown' }),
		prepare: async problem => ({
			languages: [{ id: site === 'luogu' ? '28:o2' : '6017', label: 'C++17', family: 'cpp' }, { id: site === 'luogu' ? '2' : '6016', label: 'C11', family: 'c' }], hasDraft: false,
			send: async input => { sent.push({ site, snapshot: input.snapshot, languageId: input.languageId }); return { kind: 'record', record: { problem, id: '11', url: site === 'luogu' ? 'https://www.luogu.com.cn/record/11' : 'https://atcoder.jp/contests/' + problem.nativeId.split('/')[0] + '/submissions/11' } }; },
			cancel: async () => { cancelled++; }, dispose: async () => { released++; }
		}),
		readRecord: async () => { throw new Error('unused'); }, reconcile: async () => { throw new Error('unused'); }
	});
	const luogu = make('luogu', luoguProblem), atcoder = make('atcoder', atCoderProblem);
	const host: SubmissionHost = {
		adapters: [luogu, atcoder], directories: () => defaultDirectories, requestProblem: async () => undefined,
		chooseLanguage: async options => { selected++; return options[0].id; }, confirmDraft: async () => true,
		runWithProgress: async (_name, operation) => operation(() => undefined), openRecord: async ref => { records.push(ref); }
	};
	const values = new Map<string, unknown>();
	const preferences = new OjPreferences({ get: <T>(key: string) => values.get(key) as T | undefined, update: async (key, value) => { values.set(key, value); } });
	return { controller: new SubmissionController(host, preferences), host, luogu, atcoder, sent, records, selected: () => selected, released: () => released, cancelled: () => cancelled };
}

for (const completion of ['record', 'login-required'] as const) {
	test('manual problem selection reports its validated site before preparation: ' + completion, async () => {
		const f = fixture(), problem = atCoderProblem('https://atcoder.jp/contests/abc086/tasks/abc086_a')!;
		const selected: ProblemRef[] = [];
		f.host.requestProblem = async () => problem;
		const prepare = f.atcoder.prepare;
		f.atcoder.prepare = async (...args) => {
			assert.deepStrictEqual(selected, [problem], 'the selected site is available even when preparation fails');
			if (completion === 'login-required') { throw new Error('atcoder-login-required'); }
			return prepare(...args);
		};
		const submission = f.controller.submit({ ...snapshot, uri: 'file:///C:/cpp/scratch.cpp', fileName: 'scratch.cpp' }, undefined, undefined, undefined, value => { selected.push(value); });
		if (completion === 'login-required') { await assert.rejects(submission, /atcoder-login-required/); }
		else { assert.strictEqual((await submission)?.kind, 'record'); assert.strictEqual(f.sent.length, 1); }
		assert.deepStrictEqual(selected, [problem]);
	});
}

test('manual problem selection retains the submission lock and ignores a cancelled selection', async () => {
	const f = fixture(), selection = Promise.withResolvers<ProblemRef | undefined>();
	let requested = 0;
	const selected: ProblemRef[] = [];
	f.host.requestProblem = () => { requested++; return selection.promise; };
	const input = { ...snapshot, uri: 'file:///C:/cpp/scratch.cpp', fileName: 'scratch.cpp' };
	const submission = f.controller.submit(input, undefined, undefined, undefined, value => { selected.push(value); });
	await assert.rejects(f.controller.submit(input, undefined, undefined, undefined, () => { throw new Error('concurrent callback'); }), /already in progress/);
	assert.strictEqual(requested, 1);
	await f.controller.cancel();
	selection.resolve(atCoderProblem('https://atcoder.jp/contests/abc086/tasks/abc086_a'));
	assert.strictEqual(await submission, undefined);
	assert.deepStrictEqual(selected, []); assert.deepStrictEqual(f.sent, []);
});

test('both adapters share fixed source snapshot and remember languages separately', async () => {
	const f = fixture(), input = { ...snapshot };
	f.host.chooseLanguage = async options => { input.source = 'later'; return options[0].id; };
	await f.controller.submit(input);
	assert.strictEqual(f.sent[0].snapshot.source, 'first\n稿\n');
	assert.strictEqual(f.records[0].id, '11');
	assert.strictEqual(f.released(), 1);
	const g = fixture();
	await g.controller.submit(snapshot);
	await g.controller.submit({ ...snapshot, uri: 'file:///C:/cpp/atcoder/abc086_a.cpp' });
	await g.controller.submit(snapshot);
	assert.strictEqual(g.selected(), 2);
	assert.deepStrictEqual(g.sent.map(value => value.languageId), ['28:o2', '6017', '28:o2']);
});

test('submission resolves a contest source from its owning workspace before a colliding directory name', async () => {
	const f = fixture();
	Object.assign(f.host, { directories: () => readDirectories({ codeforces: 'abc386' }), workspaceRoot: () => 'C:/workspace' });
	await f.controller.submit({ ...snapshot, uri: 'file:///C:/workspace/atcoder/abc386/abc386_a.cpp', fileName: 'abc386_a.cpp' });
	assert.deepStrictEqual(f.sent.map(value => value.site), ['atcoder']);
});

test('Lanqiao opens its pending view only after preparation and upgrades only after a formal receipt', async () => {
	const f = fixture(), problem = { site: 'lanqiao' as const, nativeId: '254', url: 'https://www.lanqiao.cn/problems/254/learning/' };
	const record = { problem, id: '6aff1ff717e87398a15a4abf', url: 'https://www.lanqiao.cn/problems/254/submissions/6aff1ff717e87398a15a4abf/' };
	const events: string[] = [];
	let finish!: () => void, started!: () => void;
	const entered = new Promise<void>(resolve => { started = resolve; });
	f.host.beginEvaluation = value => {
		events.push(value.phase);
		assert.strictEqual(value.language, 'C++（g++17）');
		return { update: next => { events.push(next.phase); }, finish: outcome => { events.push(outcome?.kind ?? 'stopped'); } };
	};
	const adapter: OjAdapter = { ...f.luogu, site: 'lanqiao', resolve: () => problem, prepare: async () => {
		assert.strictEqual(events.length, 0, 'preparation must not create an empty evaluation page');
		return { languages: [{ id: 'cpp', label: 'C++（g++17）', family: 'cpp' }], hasDraft: false,
			send: async (_input, progress) => {
				progress({ phase: 'sending', message: 'Submitting to Lanqiao.' });
				progress({ phase: 'confirming', message: 'pending', evaluation: { problem, phase: 'judging', codeLength: '1 B' } });
				started(); await new Promise<void>(resolve => { finish = resolve; });
				return { kind: 'record', record };
			}, cancel: async () => { }, dispose: async () => { events.push('released'); }
		};
	} };
	Object.assign(f.host, { adapters: [adapter] });
	const submitting = f.controller.submit({ ...snapshot, uri: 'file:///C:/cpp/lanqiao/254.cpp', fileName: '254.cpp' }, problem);
	await entered;
	assert.deepStrictEqual(events, ['sending', 'judging']);
	assert.deepStrictEqual(f.records, []);
	finish(); await submitting;
	assert.deepStrictEqual(events, ['sending', 'judging', 'record', 'released']);
	assert.deepStrictEqual(f.records, [record]);
});

for (const kind of ['record', 'unconfirmed'] as const) {
	test('a different problem cannot take over a preview or register a pending ' + kind, async () => {
		const f = fixture(), other = luoguProblem('P1002')!, finished: unknown[] = [];
		const prepare = f.luogu.prepare;
		f.host.beginEvaluation = () => ({ update() { }, finish(outcome) { finished.push(outcome); return false; } });
		f.luogu.prepare = async (...args) => ({ ...await prepare(...args), send: async (_input, progress) => {
			progress({ phase: 'sending', message: '' });
			return kind === 'record' ? { kind, record: { problem: other, id: '22', url: 'https://www.luogu.com.cn/record/22' } }
				: { kind, problem: other, attemptId: 'other', message: 'pending' };
		} });
		await assert.rejects(f.controller.submit(snapshot), (error: unknown) => error instanceof OperationError && error.delivery === 'unconfirmed');
		assert.deepStrictEqual(finished, [undefined], 'stop the preview without handing it the unrelated receipt');
		assert.deepStrictEqual(f.records, []);
		assert.strictEqual(f.released(), 1);
	});
}

test('a closed submission preview suppresses reopening on a late formal receipt', async () => {
	const f = fixture(), problem = { site: 'lanqiao' as const, nativeId: '254', url: 'https://www.lanqiao.cn/problems/254/learning/' };
	const record = { problem, id: '6aff1ff717e87398a15a4abf', url: 'https://www.lanqiao.cn/problems/254/submissions/6aff1ff717e87398a15a4abf/' };
	f.host.beginEvaluation = () => ({ update() { }, finish: () => false });
	const adapter: OjAdapter = { ...f.luogu, site: 'lanqiao', prepare: async () => ({ languages: [{ id: 'cpp', label: 'C++（g++17）', family: 'cpp' }], hasDraft: false, send: async (_input, progress) => { progress({ phase: 'sending', message: 'Submitting.' }); return { kind: 'record', record }; }, cancel: async () => { }, dispose: async () => { } }) };
	Object.assign(f.host, { adapters: [adapter] });
	assert.strictEqual((await f.controller.submit({ ...snapshot, uri: 'file:///C:/cpp/lanqiao/254.cpp', fileName: '254.cpp' }, problem))?.kind, 'record');
	assert.deepStrictEqual(f.records, [], 'closing a preview does not cancel delivery but does suppress a late reopen');
});

for (const problem of [
	{ site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' },
	{ site: 'atcoder', nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' },
	{ site: 'codeforces', nativeId: '1/A', url: 'https://codeforces.com/contest/1/problem/A' },
	{ site: 'nowcoder', nativeId: 'problem/1001', url: 'https://ac.nowcoder.com/acm/problem/1001' },
	{ site: 'lanqiao', nativeId: '254', url: 'https://www.lanqiao.cn/problems/254/learning/' }
] as const) {
	test(problem.site + ' starts one evaluation from sending progress and retains an unconfirmed attempt', async () => {
		const f = fixture(), entered = Promise.withResolvers<void>(), complete = Promise.withResolvers<void>();
		const starts: unknown[] = [], finishes: unknown[] = [];
		f.host.beginEvaluation = value => { starts.push(value); return { update() { }, finish: outcome => { finishes.push(outcome); return false; } }; };
		const adapter: OjAdapter = { ...f.luogu, site: problem.site, prepare: async () => {
			assert.deepStrictEqual(starts, []);
			return { languages: [{ id: problem.site === 'lanqiao' ? 'cpp' : '17', label: 'C++17', family: 'cpp' }], hasDraft: false, send: async (_input, progress) => {
				progress({ phase: 'sending', message: 'Submitting.' }); entered.resolve(); await complete.promise;
				return { kind: 'unconfirmed', problem, attemptId: 'pending-attempt', message: 'receipt pending' };
			}, cancel: async () => { }, dispose: async () => { } };
		} };
		Object.assign(f.host, { adapters: [adapter] });
		const submission = f.controller.submit(snapshot, problem);
		await entered.promise;
		try {
			assert.deepStrictEqual(starts, [{ problem, phase: 'sending', language: 'C++17', codeLength: '10 B' }]);
			assert.deepStrictEqual(finishes, []);
		} finally { complete.resolve(); await submission; }
		assert.deepStrictEqual(finishes, [{ kind: 'unconfirmed', problem, attemptId: 'pending-attempt', message: 'receipt pending' }]);
		assert.deepStrictEqual(f.records, []);
	});
}

for (const completion of ['prepare-error', 'language-cancel', 'draft-refused'] as const) {
	test('Lanqiao ' + completion + ' never creates an evaluation page', async () => {
		const f = fixture(), problem = { site: 'lanqiao' as const, nativeId: '254', url: 'https://www.lanqiao.cn/problems/254/learning/' };
		let opened = 0, sent = 0;
		f.host.beginEvaluation = () => { opened++; return { update() { }, finish() { } }; };
		f.host.chooseLanguage = async () => undefined;
		f.host.confirmDraft = async () => false;
		const adapter: OjAdapter = { ...f.luogu, site: 'lanqiao', prepare: async () => {
			if (completion === 'prepare-error') { throw new Error('lanqiao-login-required'); }
			return { languages: [{ id: completion === 'language-cancel' ? '17' : 'cpp', label: completion === 'language-cancel' ? 'Custom compiler' : 'C++17', family: 'cpp' }], hasDraft: completion === 'draft-refused', send: async () => { sent++; return { kind: 'not-sent', reason: 'unused' }; }, cancel: async () => { }, dispose: async () => { } };
		} };
		Object.assign(f.host, { adapters: [adapter] });
		if (completion === 'prepare-error') { await assert.rejects(f.controller.submit(snapshot, problem), error => error instanceof OperationError && error.stage === 'prepare' && error.delivery === 'not-sent' && error.message === 'lanqiao-login-required'); }
		else { assert.strictEqual(await f.controller.submit(snapshot, problem), undefined); }
		assert.strictEqual(opened, 0); assert.strictEqual(sent, 0);
	});
}

test('a final authentication failure closes its temporary evaluation as not sent', async () => {
	const f = fixture(), prepare = f.luogu.prepare, finishes: unknown[] = [];
	f.host.beginEvaluation = () => ({ update() { }, finish: outcome => { finishes.push(outcome); return false; } });
	f.luogu.prepare = async (...args) => ({ ...await prepare(...args), send: async (_input, progress) => {
		progress({ phase: 'sending', message: 'Submitting.' });
		throw new OperationError('send', 'not-sent', 'luogu-login-required');
	} });
	await assert.rejects(f.controller.submit(snapshot), /luogu-login-required/);
	assert.deepStrictEqual(finishes, [{ kind: 'not-sent', reason: 'luogu-login-required' }]);
	assert.strictEqual(f.released(), 1);
});

test('submission result presentation retains the invocation layout through asynchronous delivery', async () => {
	const f = fixture(), layouts: unknown[] = [], opened: unknown[][] = [];
	const pending = Promise.withResolvers<string>();
	const layout = { statementOnLeft: true, recordLayout: pending.promise };
	f.host.beginEvaluation = (...args: unknown[]) => { layouts.push(args[3]); return { update() { }, finish() { } }; };
	f.host.openRecord = async (...args: unknown[]) => { opened.push(args); };
	const prepare = f.luogu.prepare;
	f.luogu.prepare = async (...args) => {
		const session = await prepare(...args), send = session.send;
		session.send = async (input, progress, signal) => {
			progress({ phase: 'confirming', message: 'pending', evaluation: { problem: args[0], phase: 'judging', codeLength: '1 B' } });
			return send(input, progress, signal);
		};
		return session;
	};
	const sending = f.controller.submit(snapshot, undefined, undefined, layout);
	layout.statementOnLeft = false; layout.recordLayout = Promise.resolve('newer action');
	await sending;
	assert.strictEqual(f.released(), 1, 'a delayed native capture does not own the sending lock');
	assert.deepStrictEqual(layouts, [{ statementOnLeft: true, recordLayout: pending.promise }]);
	assert.strictEqual(opened[0][4], layouts[0], 'preview and receipt fallback share the original immutable placement');
	pending.resolve('original');
});

test('a formal receipt is observed before a closed preview releases it without another query', async () => {
	const f = fixture(), problem = { site: 'lanqiao' as const, nativeId: '254', url: 'https://www.lanqiao.cn/problems/254/learning/' };
	const record = { problem, id: '6aff1ff717e87398a15a4abf', url: 'https://www.lanqiao.cn/problems/254/submissions/6aff1ff717e87398a15a4abf/' };
	const scope = { slot: 'chosen', root: 'C:/cpp', workspaceIdentity: 'root-one', rootSelectionEpoch: 1 };
	const source = { ...snapshot, uri: 'file:///C:/cpp/lanqiao/254.cpp', fileName: '254.cpp' };
	const fact = { ref: record, phase: 'finished' as const, rawStatus: 'AC', sourceVerification: 'matched' as const };
	const observed: unknown[][] = [], order: string[] = [];
	Object.assign(f.host, { onRecord: async (...args: unknown[]) => { observed.push(args); order.push('observed'); } });
	f.host.beginEvaluation = () => ({ update() { }, finish: () => { order.push('closed-preview'); return false; } });
	const adapter: OjAdapter = { ...f.luogu, site: 'lanqiao', prepare: async () => ({ languages: [{ id: 'cpp', label: 'C++17', family: 'cpp' }], hasDraft: false,
		send: async (_input, progress) => { progress({ phase: 'sending', message: 'Submitting.' }); return { kind: 'record', record, observed: { attemptId: 'native-attempt', snapshot: fact } }; }, cancel: async () => { }, dispose: async () => { }
	}), readRecord: async () => assert.fail('observation must not query the website') };
	Object.assign(f.host, { adapters: [adapter] });
	assert.strictEqual((await f.controller.submit(source, problem, scope))?.kind, 'record');
	assert.deepStrictEqual(observed, [[fact, source.uri, scope, 'native-attempt']]);
	assert.deepStrictEqual(order, ['observed', 'closed-preview']);
	assert.deepStrictEqual(f.records, []);
});

test('a receipt observation failure leaves the accepted submission and its preview successful', async () => {
	const f = fixture();
	let observations = 0;
	Object.assign(f.host, { onRecord: async () => { observations++; throw new Error('Beacon unavailable'); } });
	const prepare = f.luogu.prepare;
	f.luogu.prepare = async (...args) => {
		const session = await prepare(...args);
		return { ...session, send: async (...sendArgs) => {
			const outcome = await session.send(...sendArgs);
			assert.strictEqual(outcome.kind, 'record');
			if (outcome.kind !== 'record') { throw new Error('expected record'); }
			return { ...outcome, observed: { attemptId: 'native-attempt', snapshot: { ref: outcome.record, phase: 'finished', rawStatus: 'AC', sourceVerification: 'matched' } } };
		} };
	};
	assert.strictEqual((await f.controller.submit(snapshot))?.kind, 'record');
	assert.strictEqual(observations, 1);
	assert.strictEqual(f.records[0]?.id, '11');
	assert.strictEqual(f.released(), 1);
});

test('a native receipt and its fallback result panel keep the same observation attempt', async () => {
	const f = fixture(), opened: unknown[][] = [];
	Object.assign(f.host, { openRecord: async (...args: unknown[]) => { opened.push(args); } });
	const prepare = f.luogu.prepare;
	f.luogu.prepare = async (...args) => {
		const session = await prepare(...args);
		return { ...session, send: async (...sendArgs) => {
			const outcome = await session.send(...sendArgs);
			if (outcome.kind !== 'record') { throw new Error('expected record'); }
			return { ...outcome, observed: { attemptId: 'native-attempt', snapshot: { ref: outcome.record, phase: 'finished', rawStatus: 'WA', sourceVerification: 'mismatch' } } };
		} };
	};
	await f.controller.submit(snapshot);
	assert.strictEqual(opened.length, 1);
	assert.strictEqual(opened[0][3], 'native-attempt', 'the fallback panel must not create a second mismatch observation');
	assert.deepStrictEqual(opened[0][5], { ref: opened[0][0], phase: 'finished', rawStatus: 'WA', sourceVerification: 'mismatch' }, 'the fallback panel receives the verified first snapshot');
});

test('native progress is displayed but never published as a verdict', async () => {
	const f = fixture(), problem = { site: 'lanqiao' as const, nativeId: '254', url: 'https://www.lanqiao.cn/problems/254/learning/' };
	const scope = { slot: 'chosen', root: 'C:/cpp', workspaceIdentity: 'root-one', rootSelectionEpoch: 1 };
	const evidence: unknown[][] = [];
	f.host.onRecord = (...args) => { evidence.push(args); };
	const phases: string[] = [];
	f.host.beginEvaluation = first => { phases.push(first.phase); return { update(next) { phases.push(next.phase); }, finish: () => false }; };
	const evaluation = { problem, phase: 'judging' as const, codeLength: '1 B', attemptId: 'native-attempt' };
	const adapter: OjAdapter = { ...f.luogu, site: 'lanqiao', prepare: async () => ({ languages: [{ id: 'cpp', label: 'C++17', family: 'cpp' }], hasDraft: false,
		send: async (_input, progress) => {
			progress({ phase: 'sending', message: 'synthetic display', evaluation: { ...evaluation, phase: 'sending', attemptId: undefined } });
			progress({ phase: 'confirming', message: 'native result', evaluation });
			return { kind: 'unconfirmed', problem, attemptId: 'native-attempt', message: 'pending' };
		}, cancel: async () => { }, dispose: async () => { }
	}) };
	Object.assign(f.host, { adapters: [adapter] });
	await f.controller.submit({ ...snapshot, uri: 'file:///C:/cpp/lanqiao/254.cpp' }, problem, scope);
	assert.deepStrictEqual(phases, ['sending', 'judging']);
	assert.deepStrictEqual(evidence, []);
});

test('AtCoder compiler choices persist across controllers and an expired choice asks again', async () => {
	const values = new Map<string, unknown>();
	const preferences = new OjPreferences({ get: <T>(key: string) => values.get(key) as T | undefined, update: async (key, value) => { values.set(key, value); } });
	const f = fixture(), prepare = f.atcoder.prepare;
	let compiler = '6017';
	f.atcoder.prepare = async (...args) => ({ ...await prepare(...args), languages: [{ id: compiler, label: 'C++23', family: 'cpp' }] });
	const source = { ...snapshot, uri: 'file:///C:/cpp/atcoder/abc086_a.cpp', fileName: 'abc086_a.cpp' };
	await new SubmissionController(f.host, preferences).submit(source);
	await new SubmissionController(f.host, preferences).submit(source);
	assert.strictEqual(f.selected(), 0, 'the first available default is reused without a picker');
	compiler = '7017';
	await new SubmissionController(f.host, preferences).submit(source);
	assert.strictEqual(f.selected(), 1, 'an expired saved choice still requires an explicit replacement');
	assert.deepStrictEqual(f.sent.map(value => value.languageId), ['6017', '6017', '7017']);
});

test('the statement language selector and keyboard submission use the same preference', async () => {
	const f = fixture();
	await f.controller.selectLanguage('luogu', 'cpp', '28:o2');
	await f.controller.submit(snapshot);
	assert.strictEqual(f.selected(), 0);
	assert.strictEqual(f.sent[0].languageId, '28:o2');
	assert.strictEqual(f.controller.preferredLanguage('luogu', 'cpp'), '28:o2');
});

test('an offline symbolic compiler resolves only against a fresh exact official label before sending', async () => {
	const f = fixture(), prepare = f.atcoder.prepare;
	const values = new Map<string, unknown>([['atcoder.cCompiler', 'catalogue:atcoder-c23-gcc']]);
	const preferences = new OjPreferences({ get: <T>(key: string) => values.get(key) as T | undefined, update: async (key, value) => { values.set(key, value); } });
	f.atcoder.prepare = async (...args) => ({ ...await prepare(...args), languages: [{ id: '6123', label: 'C23 (GCC 14.2.0)', family: 'c' }] });
	const input = { ...snapshot, uri: 'file:///C:/cpp/atcoder/abc086_a.c', fileName: 'abc086_a.c', family: 'c' as const };
	await new SubmissionController(f.host, preferences).submit(input);
	assert.strictEqual(f.selected(), 0, 'an exact current official match preserves the prior explicit choice');
	assert.strictEqual(f.sent[0].languageId, '6123');
	assert.strictEqual(preferences.language('atcoder', 'c'), '6123', 'only the current numeric website ID is persisted after validation');
	values.set('atcoder.cCompiler', 'catalogue:atcoder-c23-gcc');
	f.atcoder.prepare = async (...args) => ({ ...await prepare(...args), languages: [{ id: '7123', label: 'C23 (GCC 15.0.0)', family: 'c' }] });
	let choices = 0;
	f.host.chooseLanguage = async () => { choices++; return undefined; };
	await new SubmissionController(f.host, preferences).submit(input);
	assert.strictEqual(choices, 1, 'a changed compiler requires an explicit replacement instead of an approximate label match');
	assert.strictEqual(f.sent.length, 1);
	f.host.chooseLanguage = async () => 'catalogue:atcoder-c23-gcc';
	await assert.rejects(new SubmissionController(f.host, preferences).submit(input), /no longer available/);
	assert.strictEqual(f.sent.length, 1, 'a symbolic selection never reaches the sending host');
});
test('late preparation after cancellation is cancelled and disposed without sending', async () => {
	const f = fixture();
	const prepare = f.luogu.prepare;
	let finish!: (session: SubmissionSession) => void, entered!: () => void;
	const started = new Promise<void>(resolve => { entered = resolve; });
	f.luogu.prepare = async (...args) => { const session = await prepare(...args); entered(); return new Promise(resolve => { finish = () => resolve(session); }); };
	const pending = f.controller.submit(snapshot);
	await started;
	await assert.rejects(f.controller.submit(snapshot), /progress/);
	await f.controller.cancel(); finish(undefined!); await pending;
	assert.strictEqual(f.sent.length, 0);
	assert.strictEqual(f.cancelled(), 1);
	assert.strictEqual(f.released(), 1);
});
test('draft refusal and cancelled language selection do not send', async () => {
	const f = fixture(), original = f.luogu.prepare;
	f.luogu.prepare = async (...args) => ({ ...await original(...args), hasDraft: true });
	f.host.confirmDraft = async () => false;
	await f.controller.submit(snapshot);
	assert.strictEqual(f.sent.length, 0);
	const g = fixture(); g.host.chooseLanguage = async () => undefined;
	await g.controller.submit(snapshot); assert.strictEqual(g.sent.length, 0);
});
test('uncertain send and record presentation failure never retry the source', async () => {
	const f = fixture(), prepare = f.luogu.prepare;
	f.luogu.prepare = async (...args) => ({
		...await prepare(...args), send: async input => {
			f.sent.push({ site: 'luogu', snapshot: input.snapshot, languageId: input.languageId });
			return { kind: 'unconfirmed', problem: luoguProblem('P1001')!, attemptId: 'attempt', message: 'Connection lost' };
		}
	});
	assert.strictEqual((await f.controller.submit(snapshot))?.kind, 'unconfirmed');
	assert.strictEqual(f.sent.length, 1); assert.strictEqual(f.records.length, 0);
	const g = fixture(); g.host.openRecord = async () => { throw new Error('panel closed'); };
	await assert.rejects(g.controller.submit(snapshot), /panel closed/);
	assert.strictEqual(g.sent.length, 1); assert.strictEqual(g.released(), 1);
});

test('cancellation after acceptance retains the formal receipt', async () => {
	const f = fixture(), prepare = f.luogu.prepare;
	f.luogu.prepare = async (...args) => {
		const session = await prepare(...args);
		return {
			...session, send: async (...sendArgs) => {
				const result = await session.send(...sendArgs);
				await f.controller.cancel();
				return result;
			}
		};
	};
	assert.strictEqual((await f.controller.submit(snapshot))?.kind, 'record');
	assert.strictEqual(f.records[0]?.id, '11');
	assert.strictEqual(f.sent.length, 1);
});

test('cancellation after sending retains the unconfirmed attempt without resending', async () => {
	const f = fixture(), prepare = f.luogu.prepare;
	f.luogu.prepare = async (...args) => {
		const session = await prepare(...args);
		return {
			...session, send: async input => {
				f.sent.push({ site: 'luogu', snapshot: input.snapshot, languageId: input.languageId });
				await f.controller.cancel();
				return { kind: 'unconfirmed', problem: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, attemptId: 'sent-attempt', message: 'Connection lost' };
			}
		};
	};
	assert.deepStrictEqual(await f.controller.submit(snapshot), {
		kind: 'unconfirmed', problem: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, attemptId: 'sent-attempt', message: 'Connection lost'
	});
	assert.strictEqual(f.sent.length, 1);
	assert.strictEqual(f.records.length, 0);
	assert.strictEqual(f.cancelled(), 1);
	assert.strictEqual(f.released(), 1);
});

test('deactivation suppresses a late unconfirmed attempt', async () => {
	const f = fixture(), prepare = f.luogu.prepare;
	f.luogu.prepare = async (...args) => {
		const session = await prepare(...args);
		return {
			...session, send: async () => {
				await f.controller.dispose();
				return { kind: 'unconfirmed', problem: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, attemptId: 'sent-attempt', message: 'Connection lost' };
			}
		};
	};
	assert.strictEqual(await f.controller.submit(snapshot), undefined);
	assert.strictEqual(f.records.length, 0);
	assert.strictEqual(f.released(), 1);
});

test('deactivation cannot reopen a result panel from a late accepted receipt', async () => {
	const f = fixture(), prepare = f.luogu.prepare;
	f.luogu.prepare = async (...args) => {
		const session = await prepare(...args);
		return {
			...session, send: async (...sendArgs) => {
				const result = await session.send(...sendArgs);
				await f.controller.dispose();
				return result;
			}
		};
	};
	assert.strictEqual(await f.controller.submit(snapshot), undefined);
	assert.strictEqual(f.records.length, 0);
});
