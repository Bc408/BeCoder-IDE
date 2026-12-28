/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IConfirmation, IConfirmationResult, IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { TestDialogService } from '../../../../../platform/dialogs/test/common/testDialogService.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IBrowserViewCaptureScreenshotOptions, IBrowserViewDialog, IBrowserViewDialogResponse, IBrowserViewNavigationEvent } from '../../../../../platform/browserView/common/browserView.js';
import { IBrowserViewModel } from '../../common/browserView.js';
import { WebContentsViewHost } from '../../electron-browser/webContentsViewHost.js';

suite('WebContentsViewHost', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createHost(configurationService: IConfigurationService = new TestConfigurationService(), dialogService: IDialogService = new TestDialogService()): WebContentsViewHost {
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IKeybindingService, new MockKeybindingService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IDialogService, dialogService);
		return store.add(instantiationService.createInstance(WebContentsViewHost, mainWindow, () => { }));
	}

	test('shows a canvas dialog only while its host is visible and ignores cancelled UI answers', async () => {
		const changes = store.add(new Emitter<IBrowserViewDialog | undefined>());
		const request: IBrowserViewDialog = { requestId: 'canvas-confirm', type: 'confirm', origin: 'https://example.test', message: 'Continue on the canvas?' };
		const answered = new DeferredPromise<void>();
		const answers: { requestId: string; response: IBrowserViewDialogResponse }[] = [];
		const dialogs: { options: IConfirmation; result: DeferredPromise<IConfirmationResult> }[] = [];
		const service = new class extends TestDialogService {
			override confirm(options: IConfirmation): Promise<IConfirmationResult> {
				const result = new DeferredPromise<IConfirmationResult>();
				dialogs.push({ options, result });
				return result.p;
			}
		}();
		const model = upcastPartial<IBrowserViewModel>({
			url: 'https://example.test',
			onDidChangeDialog: changes.event,
			onDidChangeVisibility: Event.None,
			onDidKeyCommand: Event.None,
			onDidNavigate: Event.None,
			onDidChangeLoadingState: Event.None,
			onWillDispose: Event.None,
			setVisible: async () => { },
			captureScreenshot: () => new Promise<VSBuffer>(() => { }),
			respondToDialog: async (requestId, response) => {
				answers.push({ requestId, response });
				await answered.complete();
			},
		});
		const host = createHost(undefined, service);
		host.setModel(model);
		assert.strictEqual(changes.hasListeners(), false);
		const hiddenCount = dialogs.length;
		host.setVisible(true);
		changes.fire(request);
		changes.fire(request);
		const visibleCount = dialogs.length;
		host.setVisible(false, true);
		assert.strictEqual(changes.hasListeners(), false);
		const cancelledOnHide = dialogs[0].options.token?.isCancellationRequested;
		await dialogs[0].result.complete({ confirmed: false });
		host.setVisible(true);
		assert.strictEqual(dialogs.length, 1);
		changes.fire({ ...request, requestId: 'restored' });
		await dialogs[1].result.complete({ confirmed: true });
		await answered.p;
		host.setModel(undefined);
		changes.fire(request);
		assert.deepStrictEqual({ hiddenCount, visibleCount, cancelledOnHide, shown: dialogs.length, answers }, {
			hiddenCount: 0, visibleCount: 1, cancelledOnHide: true, shown: 2,
			answers: [{ requestId: 'restored', response: { accept: true } }],
		});
	});

	test('a visible home tab can present a provisional sign-in before the native page is shown', () => {
		const changes = store.add(new Emitter<IBrowserViewDialog | undefined>());
		const messages: string[] = [];
		const shown: boolean[] = [];
		const host = createHost(undefined, upcastPartial<IDialogService>({
			input: async options => { messages.push(options.message); return { confirmed: false }; },
		}));
		host.setVisible(true);
		host.setModel(upcastPartial<IBrowserViewModel>({
			url: 'about:blank', loading: true, visible: false,
			onDidChangeDialog: changes.event, onDidChangeVisibility: Event.None, onDidKeyCommand: Event.None,
			onDidNavigate: Event.None, onDidChangeLoadingState: Event.None, onWillDispose: Event.None,
			setVisible: async value => { shown.push(value); },
		}));
		changes.fire({ type: 'login', origin: 'https://example.test:9443', requestId: 'before-commit' });
		assert.strictEqual(messages.length, 1);
		assert.ok(messages[0].includes('https://example.test:9443'));
		assert.deepStrictEqual(shown, []);
		host.setModel(undefined);
		assert.strictEqual(changes.hasListeners(), false);
	});

	test('hides the page a frame after its container, unless the container itself is hidden', async () => {
		const calls: boolean[] = [];
		let visible = false;
		const model = upcastPartial<IBrowserViewModel>({
			url: 'https://example.test',
			error: undefined,
			screenshot: undefined,
			focused: false,
			get visible() { return visible; },
			onDidChangeVisibility: Event.None,
			onDidKeyCommand: Event.None,
			onDidChangeDialog: Event.None,
			onDidNavigate: Event.None,
			onDidChangeLoadingState: Event.None,
			onWillDispose: Event.None,
			setVisible: async (value: boolean) => {
				calls.push(value);
				visible = value;
			},
			// The host keeps the last screenshot as its placeholder; a pending capture keeps this test free of timers.
			captureScreenshot: () => new Promise<VSBuffer>(() => { }),
		});
		const host = createHost();

		host.setModel(model);
		host.setVisible(true);
		host.setVisible(false);
		const beforeFrame = [...calls];
		await new Promise(resolve => mainWindow.requestAnimationFrame(resolve));
		const afterFrame = [...calls];
		host.setVisible(true);
		host.setVisible(false, true);

		assert.deepStrictEqual({ beforeFrame, afterFrame, immediate: calls }, {
			beforeFrame: [true],
			afterFrame: [true, false],
			immediate: [true, false, true, false],
		});
	});

	test('hides the page at once when its container is hidden after a deferred hide in the same frame', async () => {
		const calls: boolean[] = [];
		let visible = false;
		const model = upcastPartial<IBrowserViewModel>({
			url: 'https://example.test',
			error: undefined,
			screenshot: undefined,
			focused: false,
			get visible() { return visible; },
			onDidChangeVisibility: Event.None,
			onDidKeyCommand: Event.None,
			onDidChangeDialog: Event.None,
			onDidNavigate: Event.None,
			onDidChangeLoadingState: Event.None,
			onWillDispose: Event.None,
			setVisible: async (value: boolean) => {
				calls.push(value);
				visible = value;
			},
			captureScreenshot: () => new Promise<VSBuffer>(() => { }),
		});
		const host = createHost();

		host.setModel(model);
		host.setVisible(true);
		// A layout hides the page for the next frame, then its container is hidden in the same frame.
		host.setVisible(false);
		host.setVisible(false, true);
		const beforeFrame = [...calls];
		await new Promise(resolve => mainWindow.requestAnimationFrame(resolve));

		assert.deepStrictEqual({ beforeFrame, visibleAfterFrame: visible }, {
			beforeFrame: [true, false],
			visibleAfterFrame: false,
		});
	});

	test('dims the page for overlays only when the setting is enabled', async () => {
		const model = upcastPartial<IBrowserViewModel>({
			url: 'https://example.test',
			error: undefined,
			screenshot: undefined,
			focused: false,
			visible: true,
			onDidChangeVisibility: Event.None,
			onDidKeyCommand: Event.None,
			onDidChangeDialog: Event.None,
			onDidNavigate: Event.None,
			onDidChangeLoadingState: Event.None,
			onWillDispose: Event.None,
			setVisible: async () => { },
			captureScreenshot: () => new Promise<VSBuffer>(() => { }),
		});
		const configurationService = new TestConfigurationService({ workbench: { browser: { dimOnOverlay: false } } });
		const host = createHost(configurationService);

		const place = (className: string) => {
			const element = mainWindow.document.createElement('div');
			element.className = className;
			element.style.cssText = 'position:fixed;left:0;top:0;width:100px;height:100px';
			mainWindow.document.body.appendChild(element);
			store.add({ dispose: () => element.remove() });
			return element;
		};
		const container = place('test-browser-container');
		host.onContainerCreated(container);
		host.setModel(model);
		host.setVisible(true);

		const menu = place('monaco-menu-container');
		host.layout();
		const disabled = host.pauseElement.classList.contains('visible');

		await configurationService.setUserConfiguration('workbench.browser.dimOnOverlay', true);
		configurationService.onDidChangeConfigurationEmitter.fire({ source: ConfigurationTarget.USER, affectedKeys: new Set(['workbench.browser.dimOnOverlay']), change: { keys: [], overrides: [] }, affectsConfiguration: () => true });
		const enabled = host.pauseElement.classList.contains('visible');

		menu.remove();
		host.layout();
		const cleared = host.pauseElement.classList.contains('visible');

		await configurationService.setUserConfiguration('workbench.browser.dimOnOverlay', false);
		place('notifications-center');
		host.layout();
		const notification = host.pauseElement.classList.contains('visible') && host.pauseElement.classList.contains('show-message');

		assert.deepStrictEqual({ disabled, enabled, cleared, notification }, { disabled: false, enabled: true, cleared: false, notification: true });
	});

	for (const [overlayClasses, paused] of [
		[['beacon-auxiliary-panel'], false],
		[['monaco-menu-container'], false],
		[['monaco-dialog-modal-block'], false],
		[['monaco-menu-container', 'notification-toast-container'], true],
	] as const) {
		test(`F3a 分离网页遮挡与变暗: hides the page under ${overlayClasses.join(' and ')} ${paused ? 'and shows' : 'without showing'} that it is paused`, async () => {
			const calls: boolean[] = [];
			const scrolls: number[] = [];
			const frame = new DeferredPromise<VSBuffer>();
			const nextFrame = new DeferredPromise<VSBuffer>();
			const navigation = store.add(new Emitter<IBrowserViewNavigationEvent>());
			let visible = false;
			const model = upcastPartial<IBrowserViewModel>({
				url: 'https://example.test',
				error: undefined,
				screenshot: undefined,
				focused: false,
				get visible() { return visible; },
				onDidChangeVisibility: Event.None,
				onDidKeyCommand: Event.None,
				onDidChangeDialog: Event.None,
				onDidNavigate: navigation.event,
				onDidChangeLoadingState: Event.None,
				onWillDispose: Event.None,
				setVisible: async (value: boolean) => {
					calls.push(value);
					visible = value;
				},
				scrollBehindPanel: async (_x, _y, _dx, dy) => {
					scrolls.push(dy);
					if (dy === 0) { return VSBuffer.fromString('anchor'); }
					return scrolls.length === 1 ? frame.p : nextFrame.p;
				},
				captureScreenshot: () => new Promise<VSBuffer>(() => { }),
			});
			const host = createHost();
			const container = $('div');
			container.style.cssText = 'position: fixed; left: 0; top: 0; width: 100px; height: 100px;';
			// Each overlay is on top at the center of where it covers the page, which is where overlays are hit-tested.
			const overlays = overlayClasses.map((overlayClass, index) => {
				const overlay = $(`div.${overlayClass}`);
				overlay.style.cssText = index === 0
					? 'position: fixed; inset: 0; z-index: 10000;'
					: 'position: fixed; left: 60px; top: 60px; width: 40px; height: 40px; z-index: 10001;';
				return overlay;
			});
			host.pauseElement.style.cssText = 'position:absolute;inset:0';
			container.append(host.pauseElement);
			const beacon = overlayClasses[0] === 'beacon-auxiliary-panel';
			if (beacon) { overlays[0].style.width = '40px'; }
			mainWindow.document.body.appendChild(container);
			store.add(toDisposable(() => { container.remove(); overlays.forEach(overlay => overlay.remove()); }));
			host.onContainerCreated(container);
			host.setModel(model);
			host.setVisible(true);

			mainWindow.document.body.append(...overlays);
			for (let frame = 0; frame < 2; frame++) {
				await new Promise(resolve => mainWindow.requestAnimationFrame(resolve));
			}

			assert.deepStrictEqual({ calls, paused: host.pauseElement.classList.contains('visible') }, { calls: [true, false], paused });
			assert.strictEqual(host.pauseElement.classList.contains('occluded'), true);
			const wheel = (ctrlKey = false) => host.pauseElement.dispatchEvent(new WheelEvent('wheel', { clientX: 70, clientY: 50, deltaY: 90, ctrlKey, cancelable: true }));
			assert.strictEqual(wheel(true), true);
			assert.strictEqual(wheel(), !beacon);
			await new Promise(resolve => mainWindow.requestAnimationFrame(resolve));
			assert.deepStrictEqual(scrolls, beacon ? [90] : []);
			if (beacon) {
				wheel(); wheel();
				await frame.complete(VSBuffer.fromString('current'));
				await new Promise(resolve => mainWindow.requestAnimationFrame(resolve));
				assert.deepStrictEqual(scrolls, [90, 180]);
				const first = host.screenshotElement.style.backgroundImage;
				assert.ok(first);
				navigation.fire(upcastPartial<IBrowserViewNavigationEvent>({ url: 'https://example.test/#section' }));
				await nextFrame.complete(VSBuffer.fromString('stale'));
				await new Promise(resolve => mainWindow.requestAnimationFrame(resolve));
				assert.deepStrictEqual(scrolls, [90, 180, 0]);
				const current = host.screenshotElement.style.backgroundImage;
				assert.ok(current && current !== first);
				wheel();
				overlays[0].remove(); host.layout();
				await new Promise(resolve => mainWindow.requestAnimationFrame(resolve));
				assert.strictEqual(host.screenshotElement.style.backgroundImage, current);
			}
			if (overlays.length > 1) {
				overlays[1].remove();
				host.layout();
				assert.deepStrictEqual([visible, host.pauseElement.classList.contains('visible'), host.pauseElement.classList.contains('occluded')], [false, false, true]);
				mainWindow.document.body.appendChild(overlays[1]);
				host.layout();
				overlays[0].remove();
				host.layout();
				assert.deepStrictEqual([visible, host.pauseElement.classList.contains('visible'), host.pauseElement.classList.contains('show-message')], [false, true, true]);
				overlays[1].remove();
				host.layout();
				assert.deepStrictEqual(calls, [true, false, true]);
			}
		});
	}

	test('requests only the visible page in the placeholder screenshot', () => {
		const requests: (IBrowserViewCaptureScreenshotOptions | undefined)[] = [];
		const model = upcastPartial<IBrowserViewModel>({
			url: 'https://example.test',
			error: undefined,
			screenshot: undefined,
			focused: false,
			visible: true,
			onDidChangeVisibility: Event.None,
			onDidKeyCommand: Event.None,
			onDidChangeDialog: Event.None,
			onDidNavigate: Event.None,
			onDidChangeLoadingState: Event.None,
			onWillDispose: Event.None,
			setVisible: async () => { },
			captureScreenshot: (options?: IBrowserViewCaptureScreenshotOptions) => {
				requests.push(options);
				return new Promise<VSBuffer>(() => { });
			},
		});
		const host = createHost();

		host.setVisible(true);
		host.setModel(model);
		assert.ok(requests.length);
		assert.deepStrictEqual(requests[0], { quality: 80 });
	});

	test('F1 迁移宿主与真实会话: A → home → B → A discards late screenshots and focus', async () => {
		const host = createHost();
		const old = new DeferredPromise<VSBuffer>();
		const captures: string[] = [];
		const page = (url: string) => {
			let visible = false;
			return upcastPartial<IBrowserViewModel>({
				url, get visible() { return visible; },
				onDidChangeVisibility: Event.None, onDidKeyCommand: Event.None, onDidChangeDialog: Event.None,
				onDidNavigate: Event.None, onDidChangeLoadingState: Event.None, onWillDispose: Event.None,
				setVisible: async value => { visible = value; },
				captureScreenshot: async () => {
					captures.push(url);
					return captures.length === 1 ? old.p : VSBuffer.fromString(url);
				},
			});
		};
		const a = page('https://a.test');
		host.setVisible(true);
		host.setModel(a);
		host.setModel(page('about:blank'));
		assert.strictEqual(host.tryFocus(), false);
		assert.strictEqual(host.screenshotElement.style.display, 'none');
		host.setModel(page('https://b.test'));
		host.setModel(a);
		await Promise.resolve();
		const image = host.screenshotElement.style.backgroundImage;
		assert.ok(image);
		await old.complete(VSBuffer.fromString('obsolete'));
		await Promise.resolve();
		assert.strictEqual(host.screenshotElement.style.backgroundImage, image);
		assert.deepStrictEqual(captures, ['https://a.test', 'https://b.test', 'https://a.test']);
		host.setVisible(false, true);
		assert.strictEqual(host.tryFocus(), false);
	});
});
