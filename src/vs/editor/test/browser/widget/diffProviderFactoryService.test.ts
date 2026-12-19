/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestAccessibilityService } from '../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { NullTelemetryService } from '../../../../platform/telemetry/common/telemetryUtils.js';
import { DiffEditorOptions } from '../../../browser/widget/diffEditor/diffEditorOptions.js';
import { DiffEditorViewModel } from '../../../browser/widget/diffEditor/diffEditorViewModel.js';
import { WorkerBasedDocumentDiffProvider } from '../../../browser/widget/diffEditor/diffProviderFactoryService.js';
import { IDocumentDiff, nullDocumentDiff } from '../../../common/diff/documentDiffProvider.js';
import { TestEditorWorkerService } from '../../common/services/testEditorWorkerService.js';
import { createTextModel } from '../../common/testTextModel.js';

suite('Document diff snapshots', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const options = { ignoreTrimWhitespace: false, maxComputationTimeMs: 0, computeMoves: false };
	const changed = { ...nullDocumentDiff, identical: false };

	function setupProvider() {
		const original = store.add(createTextModel('before'));
		const modified = store.add(createTextModel('after'));
		const worker = new TestEditorWorkerService();
		const requests: { algorithm: string; result: DeferredPromise<IDocumentDiff> }[] = [];
		worker.computeDiff = (_original, _modified, _options, algorithm) => {
			const result = new DeferredPromise<IDocumentDiff>();
			requests.push({ algorithm, result });
			return result.p;
		};
		const provider = store.add(new WorkerBasedDocumentDiffProvider({}, worker, NullTelemetryService, new TestConfigurationService()));
		const compute = (token = CancellationToken.None) => provider.computeDiff(original, modified, options, token);
		return { original, modified, requests, provider, compute };
	}

	test('selecting WASM cannot reuse a cached default result', async () => {
		const { provider, requests, compute } = setupProvider();
		const first = compute();
		await requests[0].result.complete(changed);
		await first;
		provider.setOptions({ diffAlgorithm: 'advanced-wasm' });
		const next = compute();
		assert.deepStrictEqual(requests.map(r => r.algorithm), ['advanced', 'advanced-wasm']);
		await requests[1].result.complete(nullDocumentDiff);
		assert.strictEqual(await next, nullDocumentDiff);
		assert.strictEqual(await compute(), nullDocumentDiff);
	});

	for (const reason of ['original edit', 'modified edit', 'undo', 'switch back', 'cancel', 'dispose']) {
		test(`does not reuse an obsolete response after ${reason}`, async () => {
			const { original, modified, provider, requests, compute } = setupProvider();
			const source = store.add(new CancellationTokenSource());
			const pending = compute(source.token);
			switch (reason) {
				case 'original edit': original.setValue('new'); break;
				case 'modified edit': modified.setValue('new'); break;
				case 'undo': {
					const before = modified.getAlternativeVersionId();
					modified.pushEditOperations([], [{ range: modified.getFullModelRange(), text: 'new' }], () => null);
					await modified.undo();
					assert.strictEqual(modified.getAlternativeVersionId(), before);
					break;
				}
				case 'switch back':
					provider.setOptions({ diffAlgorithm: 'advanced-wasm' });
					provider.setOptions({ diffAlgorithm: 'advanced' });
					break;
				case 'cancel': source.cancel(); break;
				case 'dispose': provider.dispose(); break;
			}
			await requests[0].result.complete(nullDocumentDiff);
			assert.strictEqual((await pending).quitEarly, true);
			if (reason !== 'dispose') {
				const next = compute();
				assert.strictEqual(requests.length, 2);
				await requests[1].result.complete(changed);
				assert.strictEqual(await next, changed);
			}
		});
	}

	test('reverse order cannot overwrite the latest diff in the view', async () => {
		const { original, modified, requests, provider } = setupProvider();
		const settings = new DiffEditorOptions({}, new TestAccessibilityService());
		const view = store.add(new DiffEditorViewModel({ original, modified }, settings, {
			_serviceBrand: undefined,
			createDiffProvider: () => provider,
		}));
		assert.strictEqual(requests.length, 1);
		provider.setOptions({ diffAlgorithm: 'advanced-wasm' });
		assert.strictEqual(requests.length, 2);
		await requests[1].result.complete(nullDocumentDiff);
		await view.waitForDiff();
		const current = view.diff.get();
		await requests[0].result.complete(changed);
		await new Promise<void>(resolve => setTimeout(resolve, 0));
		assert.strictEqual(view.diff.get(), current);
	});
});
