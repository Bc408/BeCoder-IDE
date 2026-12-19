/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type { GPUFeatureStatus } from 'electron';
import { EventEmitter } from 'events';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { GPUProcessMainService } from '../../../gpu/electron-main/gpuProcessMainService.js';
import { GPUCompositingState } from '../../electron-main/gpuCompositingState.js';

suite('GPU compositing state', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('does not advertise stale GPU capabilities during a restart', () => {
		const status = upcastPartial<GPUFeatureStatus>({ gpu_compositing: 'enabled' });
		const app = Object.assign(new EventEmitter(), { getGPUFeatureStatus: () => status });
		const gpu = store.add(new GPUProcessMainService(app));
		const state = store.add(new GPUCompositingState(gpu));
		const changes: boolean[] = [];
		store.add(state.onDidChange(enabled => changes.push(enabled)));

		assert.strictEqual(state.enabled, true);
		app.emit('child-process-gone', {}, { type: 'Utility' });
		assert.deepStrictEqual(changes, []);
		app.emit('child-process-gone', {}, { type: 'GPU' });
		assert.strictEqual(gpu.featureStatus, undefined);
		assert.strictEqual(state.enabled, false);
		app.emit('gpu-info-update');
		app.emit('gpu-info-update');
		assert.deepStrictEqual(changes, [false, true]);

		state.dispose();
		gpu.dispose();
		assert.deepStrictEqual([app.listenerCount('child-process-gone'), app.listenerCount('gpu-info-update')], [0, 0]);
	});

	test('treats failed startup and refresh queries as unknown until a successful GPU update', () => {
		let failing = true;
		const app = Object.assign(new EventEmitter(), {
			getGPUFeatureStatus() {
				if (failing) {
					throw new Error('GPU status unavailable');
				}
				return upcastPartial<GPUFeatureStatus>({ gpu_compositing: 'enabled' });
			}
		});
		const gpu = store.add(new GPUProcessMainService(app));
		const state = store.add(new GPUCompositingState(gpu));
		const changes: boolean[] = [];
		store.add(state.onDidChange(enabled => changes.push(enabled)));
		assert.strictEqual(state.enabled, false);
		for (failing of [false, true, true, false]) {
			app.emit('gpu-info-update');
			assert.strictEqual(state.enabled, !failing);
		}
		assert.deepStrictEqual(changes, [true, false, true]);
		gpu.dispose();
		assert.deepStrictEqual([app.listenerCount('child-process-gone'), app.listenerCount('gpu-info-update')], [0, 0]);
	});

	test('requires an explicit enabled status and snapshots mutable Electron results', () => {
		const status = upcastPartial<GPUFeatureStatus>({});
		const app = Object.assign(new EventEmitter(), { getGPUFeatureStatus: () => status });
		const gpu = store.add(new GPUProcessMainService(app));
		const state = store.add(new GPUCompositingState(gpu));
		const changes: boolean[] = [];
		store.add(state.onDidChange(enabled => changes.push(enabled)));

		assert.strictEqual(state.enabled, false);
		for (const value of ['disabled_software', 'enabled', 'disabled_software', 'unavailable_software']) {
			status.gpu_compositing = value;
			app.emit('gpu-info-update');
		}
		assert.deepStrictEqual(changes, [true, false]);
	});
});
