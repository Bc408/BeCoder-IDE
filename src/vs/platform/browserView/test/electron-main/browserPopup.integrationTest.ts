/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { BrowserWindow } from 'electron';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { raceTimeout } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { IAuxiliaryWindowsMainService } from '../../../auxiliaryWindow/electron-main/auxiliaryWindows.js';
import { IEnvironmentMainService } from '../../../environment/electron-main/environmentMainService.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import { INativeHostMainService } from '../../../native/electron-main/nativeHostMainService.js';
import { IApplicationStorageMainService } from '../../../storage/electron-main/storageMainService.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import type { ICodeWindow } from '../../../window/electron-main/window.js';
import { IWindowsMainService } from '../../../windows/electron-main/windows.js';
import { BrowserViewStorageScope, getBrowserViewAuthenticationOrigin, IBrowserViewDialog } from '../../common/browserView.js';
import type { BrowserView } from '../../electron-main/browserView.js';
import { BrowserViewMainService } from '../../electron-main/browserViewMainService.js';

suite('Browser popup navigation', () => {
	let disposables: DisposableStore;
	let window: BrowserWindow;
	let service: BrowserViewMainService;
	let parent: BrowserView;
	let origin: string;
	let server: Server;

	setup(async () => {
		disposables = new DisposableStore();
		const { createServer } = await import('http');
		server = createServer((request, response) => {
			if (request.url === '/basic') {
				response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Fixture"' });
				response.end();
				return;
			}
			response.writeHead(200, { 'Content-Type': 'text/html' });
			response.end('<!doctype html><title>Contest popup fixture</title>');
		});
		await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
		origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		window = new BrowserWindow({ show: false });
		const owner = upcastPartial<ICodeWindow>({ win: window, onDidClose: Event.None, onWillLoad: Event.None });
		const instantiation = disposables.add(new InstantiationService(new ServiceCollection(
			[IWindowsMainService, upcastPartial<IWindowsMainService>({ getWindowById: id => id === window.id ? owner : undefined })],
			[IAuxiliaryWindowsMainService, upcastPartial<IAuxiliaryWindowsMainService>({})],
			[IEnvironmentMainService, upcastPartial<IEnvironmentMainService>({ workspaceStorageHome: URI.file('.') })],
			[IApplicationStorageMainService, upcastPartial<IApplicationStorageMainService>({ get: (_key, _scope, fallbackValue?: string) => fallbackValue! })],
			[INativeHostMainService, upcastPartial<INativeHostMainService>({})],
			[ITelemetryService, NullTelemetryService],
			[ILogService, new NullLogService()],
		), true));
		service = disposables.add(instantiation.createInstance(BrowserViewMainService));
		const id = generateUuid();
		await service.getOrCreateBrowserView(id, { owner: { mainWindowId: window.id }, sessionOptions: { scope: BrowserViewStorageScope.Ephemeral } });
		parent = service.tryGetBrowserView(id)!;
		await parent.loadURL(`${origin}/contest`);
	});

	teardown(async () => {
		disposables.dispose();
		window?.destroy();
		server?.closeAllConnections();
		await new Promise<void>(resolve => server.close(() => resolve()));
	});

	async function openProblem(script: string): Promise<BrowserView> {
		const created = Event.toPromise(service.onDidCreateBrowserView, disposables);
		await parent.webContents.executeJavaScript(`setTimeout(() => { ${script} }, 0)`, true);
		const { info, openOptions } = await created;
		assert.strictEqual(openOptions?.parentViewId, parent.id);
		const child = service.tryGetBrowserView(info.id)!;
		assert.strictEqual(child.session, parent.session);
		const target = `${origin}/problem`;
		if (child.getURL() !== target) {
			await raceTimeout(Event.toPromise(Event.filter(child.onDidNavigate, event => event.url === target), disposables), 2000);
		}
		assert.strictEqual(child.getURL(), target);
		assert.strictEqual(parent.getURL(), `${origin}/contest`);
		return child;
	}

	test('lets a blank popup navigate after the opener sets its session storage', async () => {
		const child = await openProblem(`
			const tab = window.open('about:blank', '_blank');
			tab.sessionStorage.setItem('fixture', 'preserved');
			tab.opener = null;
			tab.location.replace('/problem');
		`);
		assert.strictEqual(await child.webContents.executeJavaScript(`sessionStorage.getItem('fixture')`), 'preserved');
	});

	test('opens a direct problem URL in a child tab', async () => {
		await openProblem(`window.open('/problem', '_blank', 'noopener,noreferrer');`);
	});

	function showPage(): void {
		parent.layout({ windowId: window.id, x: 0, y: 0, width: 520, height: 300, zoomFactor: 1, cornerRadius: 0 });
		parent.setVisible(true);
	}

	test('duplicates a committed location into an independent temporary session', async () => {
		const url = `${origin}/a%20b?q=1#fragment`;
		await parent.loadURL(url);
		await parent.webContents.executeJavaScript(`localStorage.setItem('fixture', 'source')`);
		const id = generateUuid();
		const options = { owner: parent.owner, sessionOptions: { scope: BrowserViewStorageScope.Ephemeral }, duplicateFrom: parent.id, initialState: { url } };
		await service.getOrCreateBrowserView(id, options);
		const copy = service.tryGetBrowserView(id)!;
		if (copy.getURL() !== url || copy.webContents.isLoading()) {
			await Event.toPromise(Event.filter(copy.onDidChangeLoadingState, event => !event.loading), disposables);
		}
		assert.notStrictEqual(copy.session, parent.session);
		assert.strictEqual(copy.getURL(), url);
		assert.strictEqual(await copy.webContents.executeJavaScript(`localStorage.getItem('fixture')`), null);
		assert.strictEqual(copy.canGoBack(), false);
		await assert.rejects(service.getOrCreateBrowserView(id, options));
		await assert.rejects(service.getOrCreateBrowserView(generateUuid(), { ...options, sessionOptions: { scope: BrowserViewStorageScope.Global } }));
		await assert.rejects(service.getOrCreateBrowserView(generateUuid(), { ...options, initialState: { url: `${origin}/other` } }));
		await service.destroyBrowserView(parent.id);
		await assert.rejects(service.getOrCreateBrowserView(generateUuid(), options));
		assert.deepStrictEqual((await service.getBrowserViews()).map(info => info.id), [id]);
	});

	test('uses the actual top-level or provisional origin only for web authentication', () => {
		const pending = 'https://example.test:444';
		assert.strictEqual(getBrowserViewAuthenticationOrigin(`${origin}/basic`, origin, pending), origin);
		assert.strictEqual(getBrowserViewAuthenticationOrigin(`${pending}/basic`, origin, pending), pending);
		for (const other of ['https://example.test', 'https://other.test', 'file:///tmp', 'invalid', 'blob:https://example.test:444/abc']) {
			assert.strictEqual(getBrowserViewAuthenticationOrigin(other, origin, pending), undefined);
		}
	});

	test('scopes native alerts, confirms and prompt responses to the page', async () => {
		showPage();
		const requests: string[] = [];
		disposables.add(service.onDynamicDidChangeDialog(parent.id)(dialog => {
			if (!dialog) { return; }
			requests.push(`${dialog.type}:${dialog.origin}:${dialog.message}:${dialog.defaultPrompt ?? ''}`);
			void service.respondToDialog(parent.id, dialog.requestId, { accept: dialog.message !== 'cancel', promptText: '' });
		}));
		const result = await parent.webContents.executeJavaScript(`(() => { alert('hello'); return [confirm('yes'), prompt('empty', 'default'), prompt('cancel')]; })()`);
		assert.deepStrictEqual(result, [true, '', null]);
		assert.deepStrictEqual(requests, [`alert:${origin}:hello:`, `confirm:${origin}:yes:`, `prompt:${origin}:empty:default`, `prompt:${origin}:cancel:`]);
		assert.strictEqual(parent.getState().pendingDialog, undefined);
	});

	test('handles a first navigation from home before the native page can be shown', async () => {
		await parent.loadURL('about:blank');
		const changes: string[] = [];
		disposables.add(service.onDynamicDidChangeDialog(parent.id)(dialog => {
			if (dialog) {
				changes.push(`${dialog.type}:${dialog.origin}:${parent.getState().visible}`);
				void service.respondToDialog(parent.id, dialog.requestId, { accept: false });
			}
		}));
		await parent.loadURL(`${origin}/basic`);
		assert.deepStrictEqual(changes, [`login:${origin}:false`]);
		assert.strictEqual(parent.getURL(), `${origin}/basic`);
	});

	test('only a live presentation can answer a provisional website challenge; navigation cancels it once', async () => {
		await parent.loadURL('about:blank');
		const contents = parent.webContents as NodeJS.EventEmitter;
		const provisional = 'https://fixture.test:9443';
		const replySizes: number[] = [];
		let intercepted = 0;
		// Exercise the registered Electron handlers without sending a request to an external server.
		const challenge = (url: string, scheme = 'basic', isProxy = false) => contents.emit('login',
			{ preventDefault: () => intercepted++ }, { url }, { isProxy, scheme }, (...args: unknown[]) => replySizes.push(args.length));
		contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: provisional });
		challenge(provisional, 'basic', true);
		challenge(provisional, 'digest');
		challenge('https://other.test/');
		assert.deepStrictEqual({ intercepted, replySizes, pending: parent.dialogs.pendingDialog }, { intercepted: 2, replySizes: [0, 0], pending: undefined });
		challenge(`${provisional}/secret`);
		const pending = parent.dialogs.pendingDialog!;
		assert.strictEqual(pending.origin, provisional);
		await service.respondToDialog(parent.id, pending.requestId, { accept: false });
		assert.strictEqual(parent.dialogs.pendingDialog, pending);
		const shown: IBrowserViewDialog[] = [];
		const present = () => disposables.add(service.onDynamicDidChangeDialog(parent.id)(dialog => { if (dialog) { shown.push(dialog); } }));
		const first = present();
		await Promise.resolve();
		first.dispose();
		present();
		await Promise.resolve();
		assert.deepStrictEqual(shown.map(dialog => dialog.origin), [provisional, provisional]);
		await service.respondToDialog(parent.id, shown[0].requestId, { accept: false });
		assert.strictEqual(parent.dialogs.pendingDialog, pending);
		await service.respondToDialog(parent.id, shown[1].requestId, { accept: true, username: 'fixture', password: 'fixture' });
		assert.deepStrictEqual(replySizes, [0, 0, 2]);
		challenge(`${provisional}/next`);
		await parent.loadURL(`${origin}/another`);
		await service.respondToDialog(parent.id, shown[2].requestId, { accept: true, username: 'fixture', password: 'fixture' });
		assert.deepStrictEqual({ replySizes, pending: parent.dialogs.pendingDialog }, { replySizes: [0, 0, 2, 0], pending: undefined });
	});

	test('a background task stops for a website challenge without answering it', async () => {
		// The previous navigation's did-stop-loading would invalidate a simulated provisional origin.
		if (parent.webContents.isLoading()) {
			await new Promise<void>(resolve => parent.webContents.once('did-stop-loading', () => resolve()));
		}
		const prepare = () => service.prepareAtCoderTask(parent.id, window.id, 'https://atcoder.jp/contests/fixture/tasks/fixture_a');
		const preparing = prepare();
		const contents = parent.webContents as NodeJS.EventEmitter;
		const provisional = 'https://fixture.test';
		const replies: number[] = [];
		contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: provisional });
		contents.emit('login', { preventDefault() { } }, { url: provisional }, { isProxy: false, scheme: 'Basic' }, (...args: unknown[]) => replies.push(args.length));
		await assert.rejects(preparing, /atcoder-browser-verification-required/);
		assert.strictEqual(parent.dialogs.pendingDialog?.origin, provisional);
		await assert.rejects(prepare(), /atcoder-browser-verification-required/);
		assert.deepStrictEqual(replies, []);
		await service.destroyBrowserView(parent.id);
		assert.deepStrictEqual(replies, [0]);
	});

	test('an embedded document presents its own prompt and receives the exact empty answer', async () => {
		showPage();
		const requests: string[] = [];
		disposables.add(service.onDynamicDidChangeDialog(parent.id)(dialog => {
			if (dialog) {
				requests.push(`${dialog.type}:${dialog.origin}:${dialog.message}:${dialog.defaultPrompt}`);
				void service.respondToDialog(parent.id, dialog.requestId, { accept: true, promptText: '' });
			}
		}));
		const result = await raceTimeout(parent.webContents.executeJavaScript(`new Promise(resolve => {
			const frame = document.createElement('iframe');
			frame.onload = () => resolve(frame.contentWindow.prompt('请输入', '默认值'));
			frame.src = '/frame';
			document.body.appendChild(frame);
		})`), 3000);
		assert.strictEqual(result, '');
		assert.deepStrictEqual(requests, [`prompt:${origin}:请输入:默认值`]);
	});

	test('an HTTP challenge only displays a warning and never accepts website credentials', async () => {
		showPage();
		const changes: string[] = [];
		disposables.add(service.onDynamicDidChangeDialog(parent.id)(dialog => {
			if (!dialog) { return; }
			changes.push(`${dialog.type}:${dialog.origin}`);
			void service.respondToDialog(parent.id, dialog.requestId, { accept: false });
		}));
		await parent.loadURL(`${origin}/basic`);
		assert.deepStrictEqual(changes, [`login:${origin}`]);
	});
});
