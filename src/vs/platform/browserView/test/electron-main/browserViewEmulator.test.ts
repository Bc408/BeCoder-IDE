/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { EventEmitter } from 'events';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { BrowserViewEmulator } from '../../electron-main/browserViewEmulator.js';
import type { BrowserView } from '../../electron-main/browserView.js';

suite('Browser appearance and device media', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function fixture(session = { userAgent: 'fixture' }, onCommand?: (method: string) => Promise<void> | undefined) {
		let userAgent = session.userAgent;
		const commands: { method: string; params: unknown }[] = [];
		const contents = Object.assign(new EventEmitter(), {
			session, getUserAgent: () => userAgent, getURL: () => 'https://example.com/', isDestroyed: (): boolean => false,
			setUserAgent: (value: string) => { userAgent = value; }, enableDeviceEmulation: () => { }, disableDeviceEmulation: () => { }
		});
		const browser = {
			webContents: contents, debugger: {
				registerCommandInterceptor: () => ({ dispose() { } }),
				sendCommandRaw: async (method: string, params: unknown) => {
					commands.push({ method, params });
					return onCommand?.(method);
				}
			}
		} as unknown as BrowserView;
		const emulator = store.add(new BrowserViewEmulator(browser, new NullLogService()));
		const media = () => commands.filter(command => command.method === 'Emulation.setEmulatedMedia').at(-1)?.params;
		const autoDark = () => commands.filter(command => command.method === 'Emulation.setAutoDarkModeOverride');
		const settled = async () => { for (let i = 0; i < 10; i++) { await Promise.resolve(); } };
		return { emulator, contents, commands, media, autoDark, settled };
	}

	test('a device user agent stays in its tab and resets to its original value', async () => {
		const session = { userAgent: 'original' };
		const a = fixture(session);
		await a.emulator.setDevice({ userAgent: 'Custom UA' });
		const b = fixture(session);
		assert.deepStrictEqual([a.contents.getUserAgent(), b.contents.getUserAgent()], ['Custom UA', 'original']);
		await a.emulator.setDevice({ mobile: true, userAgent: 'Mobile UA' });
		a.contents.emit('did-navigate');
		await a.settled();
		assert.deepStrictEqual([a.contents.getUserAgent(), b.contents.getUserAgent(), session.userAgent], ['Mobile UA', 'original', 'original']);
		await a.emulator.setDevice({ mobile: true, userAgent: '' });
		assert.strictEqual(a.contents.getUserAgent(), 'original');
		await a.emulator.setDevice({ userAgent: 'Another UA' });
		await a.emulator.setDevice(undefined);
		assert.strictEqual(a.contents.getUserAgent(), 'original');
	});

	test('closing a tab stops pending media updates and further device overrides', async () => {
		for (const close of ['destroy', 'dispose']) {
			const f = fixture();
			const pending = f.emulator.setDevice({ mobile: true });
			if (close === 'destroy') {
				f.contents.isDestroyed = () => true;
			} else {
				f.emulator.dispose();
			}
			const sent = f.commands.length;
			await pending;
			await f.emulator.setDevice({ userAgent: 'Late UA' });
			await f.settled();
			assert.deepStrictEqual([f.contents.getUserAgent(), f.commands.length], ['fixture', sent], close);
		}
	});

	test('closing a target during either media command ends the update without sending another command', async () => {
		for (const method of ['Emulation.setEmulatedMedia', 'Emulation.setAutoDarkModeOverride']) {
			const pending = Promise.withResolvers<void>();
			const f = fixture(undefined, command => command === method ? pending.promise : undefined);
			const update = f.emulator.setColorScheme('dark');
			await f.settled();
			assert.strictEqual(f.commands.at(-1)?.method, method);
			const sent = f.commands.length;
			if (method === 'Emulation.setEmulatedMedia') {
				f.contents.isDestroyed = () => true;
			} else {
				f.emulator.dispose();
			}
			pending.reject(new Error('Target closed while handling command'));
			await update;
			assert.strictEqual(f.commands.length, sent);
		}
	});

	test('a media command failure on a live target still reaches the caller', async () => {
		const error = new Error('Target closed while handling command');
		const f = fixture(undefined, async () => { throw error; });
		await assert.rejects(f.emulator.setColorScheme('dark'), reason => reason === error);
		assert.strictEqual(f.autoDark().length, 0);
	});

	test('dark theme enables automatic page darkening and light theme disables it', async () => {
		const f = fixture();
		await f.emulator.setColorScheme('dark');
		await f.emulator.setColorScheme('light');
		assert.deepStrictEqual(f.autoDark().map(command => command.params), [{ enabled: true }, { enabled: false }]);
	});

	test('navigation restores automatic darkening after device emulation changes', async () => {
		const f = fixture();
		await f.emulator.setColorScheme('dark');
		await f.emulator.setDevice({ mobile: true });
		await f.settled();
		await f.emulator.setDevice(undefined);
		await f.settled();
		const beforeNavigation = f.autoDark().length;
		f.contents.emit('did-navigate');
		await f.settled();
		assert.strictEqual(f.autoDark().length, beforeNavigation + 1);
		assert.deepStrictEqual(f.autoDark().at(-1)?.params, { enabled: true });
	});

	test('rapid theme changes leave both media and automatic darkening on the latest theme', async () => {
		const f = fixture();
		await Promise.all([f.emulator.setColorScheme('dark'), f.emulator.setColorScheme('light')]);
		assert.deepStrictEqual(f.media(), { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
		assert.deepStrictEqual(f.autoDark().at(-1)?.params, { enabled: false });
	});

	test('color preference survives enabling and disabling mobile emulation', async () => {
		const f = fixture();
		await f.emulator.setColorScheme('dark');
		assert.deepStrictEqual(f.media(), { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
		await f.emulator.setDevice({ mobile: true });
		await f.settled();
		assert.deepStrictEqual(f.media(), { features: [{ name: 'prefers-color-scheme', value: 'dark' }, { name: 'pointer', value: 'coarse' }] });
		await f.emulator.setDevice(undefined);
		await f.settled();
		assert.deepStrictEqual(f.media(), { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
	});

	test('navigation restores the latest preference without a device profile', async () => {
		const f = fixture();
		await f.emulator.setColorScheme('dark');
		await f.emulator.setColorScheme('light');
		f.contents.emit('did-navigate');
		await f.settled();
		assert.deepStrictEqual(f.media(), { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
	});

	test('dispose removes the navigation listener', () => {
		const f = fixture();
		assert.strictEqual(f.contents.listenerCount('did-navigate'), 1);
		f.emulator.dispose();
		assert.strictEqual(f.contents.listenerCount('did-navigate'), 0);
	});
});
