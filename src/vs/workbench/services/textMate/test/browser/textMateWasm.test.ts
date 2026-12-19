/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { IWebWorkerClient, Proxied } from '../../../../../base/common/worker/webWorker.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { IWebWorkerService } from '../../../../../platform/webWorker/browser/webWorkerService.js';
import { ThreadedBackgroundTokenizerFactory } from '../../browser/backgroundTokenization/threadedBackgroundTokenizerFactory.js';
import type { TextMateTokenizationWorker } from '../../browser/backgroundTokenization/worker/textMateTokenizationWorker.worker.js';
import { TextMateWorkerTokenizer } from '../../browser/backgroundTokenization/worker/textMateWorkerTokenizer.js';
import type { TextMateWorkerHost } from '../../browser/backgroundTokenization/worker/textMateWorkerHost.js';
import { createTextMateWasmOnigLib, getTextMateWasmUri, loadTextMateWasm, selectTextMateBackend } from '../../browser/textMateWasm.js';

suite('TextMate backend selection', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	for (const scenario of ['off', 'success', 'foreground', 'background', 'missing']) {
		test(`initializes one backend: ${scenario}`, async () => {
			const loads: boolean[] = [];
			const workers: boolean[] = [];
			const failures: unknown[] = [];
			const foreground = await selectTextMateBackend(scenario !== 'off', async wasm => {
				loads.push(wasm);
				if (wasm && scenario === 'missing') {
					await loadTextMateWasm('data:application/wasm;base64,AA==');
				}
				if (wasm && scenario === 'foreground') {
					throw new Error('unavailable renderer');
				}
				return wasm ? 'wasm' : 'js';
			}, async wasm => {
				workers.push(wasm);
				if (wasm && scenario === 'background') {
					throw new Error('unavailable worker');
				}
			}, () => true, e => failures.push(e));
			const background = workers.at(-1) ? 'wasm' : 'js';
			const expected = scenario === 'success' ? 'wasm' : 'js';
			assert.deepStrictEqual([foreground, background], [expected, expected]);
			const attempts = scenario === 'off' ? [false] : scenario === 'success' ? [true] : [true, false];
			assert.deepStrictEqual([loads, workers, failures.length], [attempts, attempts, attempts.length - 1]);
		});
	}

	for (const failed of [false, true]) {
		test(`a retired worker cannot publish or restart a backend (failure: ${failed})`, async () => {
			const ready = new DeferredPromise<void>();
			let current = true;
			const starts: boolean[] = [];
			const pending = selectTextMateBackend(true, async () => 'old', wasm => {
				starts.push(wasm);
				return ready.p;
			}, () => current, () => assert.fail('obsolete failure reported'));
			current = false;
			if (failed) {
				await ready.error(new Error('disposed worker'));
			} else {
				await ready.complete();
			}
			assert.strictEqual(await pending, undefined);
			assert.deepStrictEqual(starts, [true]);
		});
	}

	for (const fallback of [false, true]) {
		test(`JS foreground is ready before a slow worker (WASM fallback: ${fallback})`, async () => {
			const worker = new DeferredPromise<void>();
			const starts: boolean[] = [];
			const failures: unknown[] = [];
			const foreground = selectTextMateBackend(fallback, async wasm => wasm ? 'wasm' : 'js', async wasm => {
				starts.push(wasm);
				if (wasm) {
					throw new Error('WASM worker unavailable');
				}
				return worker.p;
			}, () => true, error => failures.push(error));
			try {
				// The JS worker remains pending until the next turn, after all foreground microtasks.
				const result = await Promise.race([foreground, new Promise<void>(resolve => setTimeout(resolve, 0))]);
				assert.strictEqual(result, 'js');
				assert.deepStrictEqual(starts, fallback ? [true, false] : [false]);
				assert.strictEqual(failures.length, fallback ? 1 : 0);
			} finally {
				await worker.complete();
			}
		});
	}

	test('a broken JS worker still permits foreground tokenization', async () => {
		const errors: unknown[] = [];
		const result = await selectTextMateBackend(false, async () => 'js', async () => { throw new Error('worker unavailable'); }, () => true, e => errors.push(e));
		assert.deepStrictEqual([result, errors.length], ['js', 1]);
	});

	function createPendingWorker() {
		const ready = new DeferredPromise<void>();
		const calls: string[] = [];
		let host: TextMateWorkerHost;
		let controllerId: number;
		const proxy = upcastPartial<Proxied<TextMateTokenizationWorker>>({
			$init: data => {
				calls.push(data.textMateWasmUri ? 'wasm' : 'js');
				return ready.p;
			},
			$acceptNewModel: async data => {
				controllerId = data.controllerId;
				calls.push(`model:${data.lines.join()}`);
			},
			$acceptMaxTokenizationLineLength: async () => { },
			$retokenize: async () => { calls.push('request'); },
			$acceptRemovedModel: async () => { calls.push('remove'); },
		});
		const factory = disposables.add(new ThreadedBackgroundTokenizerFactory(
			() => { }, () => true, upcastPartial({}), new TestConfigurationService(),
			upcastPartial<ILanguageService>({ languageIdCodec: { encodeLanguageId: () => 1, decodeLanguageId: () => 'cpp' } }),
			upcastPartial<IEnvironmentService>({ isBuilt: false }), upcastPartial({}), upcastPartial({}),
			upcastPartial<IWebWorkerService>({
				createWorkerClient: <T extends object>() => upcastPartial<IWebWorkerClient<T>>({
					proxy: proxy as unknown as Proxied<T>,
					setChannel: (_, channel) => { host = channel as unknown as TextMateWorkerHost; },
					dispose: () => { calls.push('dispose'); },
				})
			})
		));
		let text = 'before';
		const model = upcastPartial<ITextModel>({
			uri: URI.parse('inmemory://test/main.cpp'), isDisposed: () => false, isTooLargeForSyncing: () => false,
			isAttachedToEditor: () => true, onDidChangeAttached: Event.None, onDidChangeContent: Event.None, onDidChangeLanguage: Event.None,
			getLanguageId: () => 'cpp', getVersionId: () => 1, getLinesContent: () => [text], getEOL: () => '\n',
			tokenization: upcastPartial<ITextModel['tokenization']>({ resetTokenization: () => { calls.push('reset'); } }),
		});
		const pending = factory.prepare(false);
		factory.setTextMateLib(upcastPartial({}));
		const create = () => factory.createBackgroundTokenizer(model, upcastPartial({}), constObservable(1000));
		const tokenizer = create();
		assert.ok(tokenizer);
		disposables.add(tokenizer);
		text = 'after';
		const sendLateTokens = () => host.$setTokensAndStates(controllerId, 1, new Uint8Array(), [], []);
		return { ready, pending, factory, calls, create, tokenizer, sendLateTokens };
	}

	test('a delayed JS worker attaches to the current snapshot without replay and ignores retired responses', async () => {
		const { ready, pending, factory, calls, tokenizer, sendLateTokens } = createPendingWorker();
		tokenizer.requestTokens(1, 2);
		await ready.complete();
		await pending;
		assert.deepStrictEqual(calls, ['js', 'model:after']);
		tokenizer.requestTokens(1, 2);
		factory.setGrammarDefinitions([]);
		tokenizer.requestTokens(1, 2);
		await sendLateTokens();
		tokenizer.dispose();
		assert.deepStrictEqual(calls, ['js', 'model:after', 'request', 'remove', 'dispose']);
	});

	test('a failed JS worker switches a waiting model to the default tokenizer once', async () => {
		const { ready, pending, calls, create } = createPendingWorker();
		const rejected = assert.rejects(pending, /unavailable/);
		await ready.error(new Error('unavailable'));
		await rejected;
		assert.strictEqual(create(), undefined);
		assert.deepStrictEqual(calls, ['js', 'dispose', 'reset']);
	});

	for (const retire of ['grammar', 'model', 'factory']) {
		test(`no late JS worker attachment after retiring the ${retire}`, async () => {
			const { ready, pending, factory, tokenizer, calls } = createPendingWorker();
			if (retire === 'grammar') {
				factory.setGrammarDefinitions([]);
			} else if (retire === 'model') {
				tokenizer.dispose();
			} else {
				factory.dispose();
			}
			await ready.complete();
			await pending;
			assert.deepStrictEqual(calls, retire === 'model' ? ['js'] : ['js', 'dispose']);
		});
	}

	test('changing language and disposing a worker invalidate pending state loads and release tokenizers', async () => {
		const lib = new DeferredPromise<typeof import('vscode-textmate')>();
		const loads: string[] = [];
		const tokenizer = new TextMateWorkerTokenizer(URI.parse('inmemory://test/main.cpp'), ['int n;'], '\n', 1, {
			getOrCreateGrammar: async languageId => ({ languageId, grammar: upcastPartial({}), initialState: upcastPartial({}), containsEmbeddedLanguages: false }),
			getTextMateLib: () => { loads.push('load'); return lib.p; },
			setTokensAndStates: () => assert.fail('obsolete tokens'),
			reportTokenizationTime: () => { },
		}, 'cpp', 1, 1000);
		await Promise.resolve();
		tokenizer.onLanguageId('c', 0);
		tokenizer.onLanguageId('cpp', 1);
		await Promise.resolve();
		tokenizer.dispose();
		await lib.complete(upcastPartial({}));
		assert.deepStrictEqual(loads, ['load', 'load']);
	});

	test('incremental tokenization matches a full pass through macros, comments, templates and raw strings', async () => {
		const tm = await loadTextMateWasm(getTextMateWasmUri(false));
		const registry = new tm.Registry({
			onigLib: createTextMateWasmOnigLib(),
			loadGrammar: async scopeName => tm.parseRawGrammar(JSON.stringify({
				scopeName,
				patterns: [
					{ name: 'comment.block', begin: '/\\*', end: '\\*/' },
					{ name: 'string.raw', begin: 'R"\\(', end: '\\)"' },
					{ name: 'keyword.macro', match: '^#define' },
					{ name: 'entity.name.type', match: 'vector|int' },
				]
			}), 'cpp.json')
		});
		try {
			const grammar = await registry.loadGrammar('source.cpp');
			assert.ok(grammar);
			const lines = ['#define F(x) (x)', '/* \u4e2d\u6587', ' */ int x;', 'vector<'.repeat(120) + 'int' + '>'.repeat(120), 'R"(text', 'end)";'];
			function tokenize(start: number, state = tm.INITIAL) {
				return lines.slice(start).map(line => {
					const result = grammar!.tokenizeLine(line, state);
					state = result.ruleStack;
					return result;
				});
			}
			const first = tokenize(0);
			lines[2] = 'int x;';
			lines[3] += ' */';
			const incremental = tokenize(2, first[1].ruleStack);
			const full = tokenize(0);
			assert.notDeepStrictEqual(first[2].tokens, full[2].tokens);
			assert.deepStrictEqual(incremental.map(r => r.tokens), full.slice(2).map(r => r.tokens));
		} finally {
			registry.dispose();
		}
	});
});
