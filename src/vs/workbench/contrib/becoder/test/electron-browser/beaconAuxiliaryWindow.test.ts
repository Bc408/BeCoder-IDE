/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { CodeWindow, mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ExtensionIdentifier, IExtensionDescription } from '../../../../../platform/extensions/common/extensions.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { CommandService } from '../../../../services/commands/common/commandService.js';
import { NullExtensionService } from '../../../../services/extensions/common/extensions.js';
import { IStatusbarEntry, StatusbarAlignment } from '../../../../services/statusbar/browser/statusbar.js';
import { IWebviewElement, WebviewInitInfo } from '../../../webview/browser/webview.js';
import { webviewGenericCspSource } from '../../../webview/common/webview.js';
import { BeaconAuxiliaryWindow, registerBeaconSelectionIntents } from '../../electron-browser/beaconAuxiliaryWindow.js';

suite('Beacon auxiliary window', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function fixture(builtin = true) {
		const layout = store.add(new Emitter<void>());
		const area = { top: 35, width: 1200, height: 800 };
		const messages = store.add(new Emitter<{ message: unknown }>());
		const webviewDisposed = store.add(new Emitter<void>());
		const failure = store.add(new Emitter<{ message: string }>());
		const opening = new DeferredPromise<void>();
		const mounted = new DeferredPromise<void>();
		const remounted = new DeferredPromise<void>();
		const posted: unknown[] = [], actions: unknown[] = [];
		const entries = new Set<IStatusbarEntry>();
		const container = document.createElement('div');
		let opens = 0, disposed = 0, focuses = 0, html = '', focused = true;
		let info: WebviewInitInfo | undefined;
		const contextKeys = new MockContextKeyService();
		const host = store.add(new BeaconAuxiliaryWindow({
			contextKeys,
			layout: { container, area: () => area, onChange: layout.event },
			extensions: { getExtension: async id => {
				if (builtin) { await opening.p; }
				return { isBuiltin: builtin, identifier: new ExtensionIdentifier(id), extensionLocation: URI.file('C:/extensions/becoder.beacon') } as IExtensionDescription;
			} },
			webviews: { createWebviewElement: init => {
				opens++; info = init;
				return {
					onMessage: messages.event, onFatalError: failure.event, onDidDispose: webviewDisposed.event,
					focus: () => { assert.ok(focused); focuses++; },
					setContextKeyService: (service: unknown) => assert.strictEqual(service, contextKeys),
					setHtml: (value: string) => html = value,
					mountTo: (surface: HTMLElement, window: CodeWindow) => {
						assert.strictEqual(window, mainWindow);
						assert.ok(container.contains(surface));
						void (opens === 1 ? mounted : remounted).complete();
					},
					postMessage: async (message: unknown) => { posted.push(message); return true; },
					dispose: () => disposed++
				} as unknown as IWebviewElement;
			} },
			statusbar: { addEntry: (entry, _id, alignment, priority) => {
				assert.strictEqual(alignment, StatusbarAlignment.RIGHT);
				assert.deepStrictEqual(priority, { location: { id: 'status.notifications', priority: Number.NEGATIVE_INFINITY }, alignment: StatusbarAlignment.LEFT });
				assert.match(entry.text, /^\$\([\w-]+\)$/);
				assert.ok(entry.ariaLabel && entry.tooltip && entry.command);
				entries.add(entry);
				return { dispose: () => entries.delete(entry), update: () => { } };
			} },
			hasFocus: () => focused,
			dispatch: action => actions.push(action)
		}));
		const resolve = () => opening.complete();
		const ready = (instance = 'first') => messages.fire({ message: { type: 'ready', instance } });
		const start = (instance = 'first') => host.handle({ type: 'open', instance, intent: host.issueIntent() });
		const open = async () => {
			const pending = start();
			await resolve();
			await mounted.p;
			ready();
			await pending;
		};
		const panel = () => container.querySelector<HTMLElement>('.beacon-auxiliary-panel')!;
		const control = (action: string) => messages.fire({ message: { type: 'window', instance: 'first', action } });
		return { host, start, open, container, layout, area, messages, failure, ready, resolve, mounted, remounted, control, actions, posted, entries, panel,
			webviewDisposed, blur: () => { focused = false; }, counts: () => ({ opens, disposed, focuses }), assets: () => ({ info, html }) };
	}

	test('a missing capture cannot mint a fresh intent or replace the latest user action', async () => {
		const f = fixture();
		const intent = await f.host.handle({ type: 'intent' });
		assert.strictEqual(await f.host.handle({ type: 'intent', captureId: 'missing' }), 0);
		assert.strictEqual(await f.host.handle({ type: 'current', intent }), intent);
		const newer = await f.host.handle({ type: 'intent' });
		assert.strictEqual(await f.host.handle({ type: 'current', intent }), 0);
		assert.strictEqual(await f.host.handle({ type: 'current', intent: newer }), newer);
		f.host.invalidateIntent();
		assert.strictEqual(await f.host.handle({ type: 'current', intent: newer }), 0);
	});

	test('cold selection pre-signs before activation; later input cannot be revived by the handler', async () => {
		const f = fixture();
		const id = 'becoder.beacon.translatePdfSelection';
		const captureId = 'snapshot';
		const activation = new DeferredPromise<void>();
		const commands = store.add(new CommandService(store.add(new TestInstantiationService()), new class extends NullExtensionService {
			override activateByEvent(event: string) {
				return event === `onCommand:${id}` ? activation.p : Promise.resolve();
			}
		}, new NullLogService()));
		store.add(registerBeaconSelectionIntents(commands, () => f.host));
		const calls: string[] = [];
		store.add(commands.onWillExecuteCommand(() => calls.push('willExecute')));
		const pending = commands.executeCommand<number>(id, { beCoderCaptureId: captureId });
		assert.deepStrictEqual(calls, []);
		f.host.invalidateIntent();
		store.add(CommandsRegistry.registerCommand(id, () => f.host.handle({ type: 'intent', captureId })));
		await activation.complete();
		const intent = await pending;
		assert.ok(intent > 0);
		assert.deepStrictEqual(calls, ['willExecute']);
		assert.strictEqual(await f.host.handle({ type: 'current', intent }), 0);
		assert.strictEqual(await f.host.handle({ type: 'intent', captureId }), 0);
		const opening = f.host.handle({ type: 'open', intent, instance: 'first' });
		await f.resolve();
		await f.mounted.p;
		f.ready();
		await opening;
		assert.strictEqual(f.counts().focuses, 0);
		assert.strictEqual(f.panel().inert, false);
	});

	test('selection intents are single-use, owner-local and confined to supported selection commands', async () => {
		const f = fixture(), other = fixture();
		const commands = store.add(new CommandService(store.add(new TestInstantiationService()), new NullExtensionService(), new NullLogService()));
		store.add(registerBeaconSelectionIntents(commands, () => f.host));
		for (const name of ['translatePdfSelection', 'translateProblemSelection', 'quoteSelection', 'translateAnswerSelection',
			'quotePdfSelection', 'quoteProblemSelection', 'quoteReadingSelection', 'translateReadingSelection',
			'quoteAuxiliarySelection', 'translateAuxiliarySelection', 'askPdfSelection', 'unknown']) {
			const id = `becoder.beacon.${name}`;
			store.add(CommandsRegistry.registerCommand(id, () => { }));
			await commands.executeCommand(id, { beCoderCaptureId: name });
			const claim = { type: 'intent', captureId: name };
			assert.strictEqual(await other.host.handle(claim), 0);
			const intent = await f.host.handle(claim);
			assert.strictEqual(!!intent, name !== 'unknown' && name !== 'askPdfSelection');
			assert.strictEqual(await f.host.handle(claim), 0);
			assert.strictEqual(await f.host.handle({ type: 'current', intent }), intent);
		}
	});

	test('cold open preserves newer intent', async () => {
		const f = fixture();
		const first = f.start(), second = f.start();
		f.host.invalidateIntent(); // editor changed and typing resumed
		await f.resolve();
		await f.mounted.p;
		f.ready();
		await Promise.all([first, second]);
		assert.strictEqual(f.counts().opens, 1);
		assert.strictEqual(f.counts().focuses, 0);
		assert.strictEqual(f.panel().inert, false);
		assert.deepStrictEqual(f.actions, [{ type: 'ready', instance: 'first' }]);
		assert.ok(!f.posted.some(value => (value as { type: string }).type === 'focus'));
	});

	test('only the newest issued intent activates once and blur prevents activation', async () => {
		const f = fixture();
		const a = f.start(), b = f.start();
		await f.resolve();
		await f.mounted.p;
		f.ready();
		await Promise.all([a, b]);
		await f.host.handle({ ...view, activeIntent: 2 });
		assert.strictEqual(f.counts().focuses, 1);
		f.blur();
		await f.start();
		assert.strictEqual(f.counts().focuses, 1);
		await assert.rejects(f.host.handle({ type: 'open', instance: 'first', intent: 777 }));
	});

	test('a late first projection cannot use the next focus grant', async () => {
		const f = fixture();
		await f.open();
		await f.start();
		await f.host.handle({ ...view, activeIntent: 1 });
		assert.strictEqual(f.counts().focuses, 0);
		await f.host.handle({ ...view, revision: 4, activeId: 'b', activeIntent: 2, tabs: [...view.tabs, { id: 'b' }] });
		assert.strictEqual(f.counts().focuses, 1);
	});

	test('closing during creation or before ready invalidates late work', async () => {
		for (const mounted of [false, true]) {
			const f = fixture();
			const pending = f.start();
			await Promise.resolve();
			if (mounted) { await f.resolve(); await f.mounted.p; }
			f.host.disposeWindow('first');
			await assert.rejects(pending);
			if (!mounted) { await f.resolve(); }
			f.ready();
			await Promise.resolve();
			assert.deepStrictEqual(f.counts(), { opens: +mounted, disposed: +mounted, focuses: 0 });
			assert.deepStrictEqual(f.actions, [{ type: 'dispose', instance: 'first' }]);
			assert.strictEqual(f.panel(), null);
		}
	});

	test('the auxiliary stylesheet and assets use the Webview CSP source, not the invalid file+ host', async () => {
		const f = fixture();
		await f.open();
		const { html } = f.assets();
		const content = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1];
		assert.ok(content);
		const directives = content.split(';').map(rule => rule.trim());
		assert.ok(directives.includes(`style-src ${webviewGenericCspSource} 'unsafe-inline'`));
		assert.ok(directives.includes(`font-src ${webviewGenericCspSource}`));
		assert.ok(directives.includes(`img-src ${webviewGenericCspSource} data:`));
		assert.ok(directives.includes(`connect-src ${webviewGenericCspSource}`));
	});

	test('only bundled assets mount; fatal load failure releases everything exactly once', async () => {
		const foreign = fixture(false);
		await assert.rejects(foreign.start());
		assert.strictEqual(foreign.counts().opens, 0);
		const f = fixture();
		const pending = f.start();
		await f.resolve();
		await f.mounted.p;
		const { info, html } = f.assets();
		assert.deepStrictEqual(info?.contentOptions.localResourceRoots?.map(root => root.path), ['/C:/extensions/becoder.beacon/dist']);
		assert.strictEqual(info?.contentOptions.enableCommandUris, false);
		assert.match(html, /script-src 'nonce-[^']+'/);
		assert.match(html, /data-surface="auxiliary" data-instance="first"/);
		assert.match(html, /dist\/beacon\.js/);
		assert.match(html, /dist\/beacon\.css/);
		f.failure.fire({ message: 'not forwarded' });
		await assert.rejects(pending);
		f.ready();
		f.host.reset();
		assert.deepStrictEqual(f.counts(), { opens: 1, disposed: 1, focuses: 0 });
		assert.deepStrictEqual(f.actions, [{ type: 'dispose', instance: 'first' }]);
	});

	test('each workbench owns a single non-modal panel with no popup or shared recovery icon', async () => {
		const a = fixture(), b = fixture();
		const popup = sinon.stub(mainWindow, 'open').returns(null);
		try {
			await Promise.all([a.open(), b.open()]);
			await a.start();
			assert.strictEqual(popup.callCount, 0);
			assert.strictEqual(a.counts().opens, 1);
			assert.notStrictEqual(a.panel(), b.panel());
			a.control('minimize'); a.control('minimize');
			assert.deepStrictEqual([a.entries.size, b.entries.size], [1, 0]);
			a.host.disposeWindow('other');
			a.host.reset();
			assert.deepStrictEqual([a.entries.size, b.entries.size, a.counts().disposed, b.counts().disposed], [0, 0, 1, 0]);
		} finally { popup.restore(); }
	});

	test('drag, eight resize grips, workbench bounds and local maximize/restore', async () => {
		const f = fixture();
		await f.open();
		const panel = f.panel();
		const bounds = () => [panel.style.left, panel.style.top, panel.style.width, panel.style.height].map(x => parseFloat(x));
		const drag = (phase: string, dx: number, dy: number) => f.messages.fire({ message: { type: 'drag', instance: 'first', phase, dx, dy } });
		assert.deepStrictEqual(bounds(), [300, 185, 600, 500]);
		drag('start', 5000, -5000); drag('move', NaN, 1);
		assert.deepStrictEqual(bounds(), [600, 35, 600, 500]);
		drag('end', 0, 0);
		const grips = panel.querySelectorAll<HTMLElement>('.beacon-resize');
		assert.strictEqual(grips.length, 8);
		for (const grip of grips) {
			const capture = sinon.stub(grip, 'setPointerCapture');
			const options = { pointerId: 2, isPrimary: true };
			grip.dispatchEvent(new PointerEvent('pointerdown', options));
			assert.ok(capture.calledOnceWith(2));
			grip.dispatchEvent(new PointerEvent('pointermove', { ...options, clientX: 10, clientY: 10 }));
			assert.notDeepStrictEqual(bounds(), [300, 185, 600, 500]);
			grip.dispatchEvent(new PointerEvent('pointermove', options));
			grip.dispatchEvent(new PointerEvent('lostpointercapture', options));
			capture.restore();
		}
		f.control('toggleMaximize');
		assert.deepStrictEqual(bounds(), [0, 35, 1200, 800]);
		assert.deepStrictEqual(f.posted.at(-1), { type: 'windowState', instance: 'first', maximized: true });
		drag('start', 200, 200);
		f.control('toggleMaximize');
		assert.deepStrictEqual(bounds(), [300, 185, 600, 500]);
		Object.assign(f.area, { width: 260, height: 210 }); f.layout.fire();
		assert.deepStrictEqual(bounds(), [0, 35, 260, 210]);
	});

	function animatedFixture() {
		const f = fixture();
		f.container.className = 'monaco-workbench monaco-enable-motion';
		f.container.style.cssText = 'position: fixed; inset: 0;';
		document.body.appendChild(f.container);
		store.add({ dispose: () => f.container.remove() });
		// Unit tests do not load the workbench stylesheet.
		const styles = f.container.appendChild(document.createElement('style'));
		styles.textContent = '.beacon-auxiliary-panel { position: absolute; } .beacon-auxiliary-surface { position: absolute; inset: 0; }';
		const icon = f.container.appendChild(document.createElement('div'));
		icon.id = 'status.beaconAuxiliary';
		icon.style.cssText = 'position: absolute; left: 1080px; top: 840px; width: 20px; height: 20px;';
		const surface = () => f.panel().querySelector<HTMLElement>('.beacon-auxiliary-surface')!;
		const animation = () => {
			const animations = surface().getAnimations();
			assert.strictEqual(animations.length, 1);
			return animations[0];
		};
		const finish = async () => {
			const current = animation();
			current.finish();
			await current.finished;
		};
		return { ...f, surface, animation, finish };
	}

	test('docks toward the status icon, reverses in flight and never hides a restored panel', async () => {
		const f = animatedFixture();
		await f.open();
		await f.finish();
		const surface = f.surface();
		const normal = surface.getBoundingClientRect();
		f.control('minimize');
		const out = f.animation();
		out.pause();
		out.currentTime = Number(out.effect!.getTiming().duration) / 2;
		const mid = surface.getBoundingClientRect();
		assert.ok(mid.width > 0 && mid.width < normal.width && mid.left > normal.left && mid.top > normal.top);
		assert.ok(f.panel().inert);
		f.host.restore();
		assert.ok(Math.abs(surface.getBoundingClientRect().width - mid.width) < 1);
		await f.finish();
		assert.strictEqual(f.panel().style.visibility, 'visible');
		assert.deepStrictEqual(surface.getBoundingClientRect().toJSON(), normal.toJSON());
		f.control('minimize');
		await f.finish();
		assert.strictEqual(f.panel().style.visibility, 'hidden');
		f.host.restore();
		await f.finish();
		assert.strictEqual(f.surface(), surface);
		assert.strictEqual(f.entries.size, 0);
		assert.strictEqual(f.counts().focuses, 0);
	});

	test('maximize and restore animate, drag snaps to the pointer, close retires tasks before fading out', async () => {
		const f = animatedFixture();
		await f.open();
		await f.finish();
		f.control('toggleMaximize');
		await f.finish();
		f.control('toggleMaximize');
		f.animation();
		f.messages.fire({ message: { type: 'drag', instance: 'first', phase: 'start', dx: 8, dy: 4 } });
		assert.strictEqual(f.surface().getAnimations().length, 0);
		f.control('close');
		assert.deepStrictEqual(f.actions.at(-1), { type: 'dispose', instance: 'first' });
		assert.ok(f.panel().inert);
		await f.finish();
		assert.strictEqual(f.panel(), null);
		assert.strictEqual(f.counts().disposed, 1);
	});

	test('a new instance replaces a closing surface even before the exit animation settles', async () => {
		const f = animatedFixture();
		await f.open();
		await f.finish();
		const old = f.panel();
		f.host.disposeWindow('first');
		assert.strictEqual(f.panel(), old);
		const pending = f.start('second');
		assert.strictEqual(old.isConnected, false);
		await f.remounted.p;
		f.ready('second');
		await pending;
		await f.finish();
		assert.notStrictEqual(f.panel(), old);
		assert.strictEqual(f.panel().inert, false);
		assert.strictEqual(f.counts().disposed, 1);
		f.host.disposeWindow('second');
		f.host.reset();
		assert.strictEqual(f.panel(), null);
		assert.strictEqual(f.counts().disposed, 2);
	});

	test('reduced motion applies all panel transitions immediately', async () => {
		const f = animatedFixture();
		f.container.classList.replace('monaco-enable-motion', 'monaco-reduce-motion');
		await f.open();
		for (const action of ['toggleMaximize', 'toggleMaximize', 'minimize']) {
			f.control(action);
			assert.strictEqual(f.surface().getAnimations().length, 0);
		}
		assert.strictEqual(f.panel().style.visibility, 'hidden');
		f.host.restore();
		assert.strictEqual(f.panel().style.visibility, 'visible');
		f.control('close');
		assert.strictEqual(f.panel(), null);
	});

	test('minimize retains one projection, restore never steals focus, close retires all tabs', async () => {
		const f = fixture();
		await f.open();
		const panel = f.panel();
		f.control('minimize');
		assert.strictEqual(panel.inert, true);
		const project = { ...view, tabs: [{ id: 't' }, { id: 'u' }] };
		await f.host.handle(project); await f.host.handle(project);
		assert.deepStrictEqual(f.posted, [{ type: 'minimized', instance: 'first', value: true }, project]);
		assert.strictEqual(f.entries.size, 1);
		f.host.restore();
		assert.deepStrictEqual(f.posted.at(-1), { type: 'minimized', instance: 'first', value: false });
		assert.strictEqual(f.panel(), panel);
		assert.strictEqual(panel.inert, false);
		assert.strictEqual(f.entries.size, 0);
		f.control('close'); f.control('close');
		assert.strictEqual(f.panel(), null);
		assert.deepStrictEqual(f.counts(), { opens: 1, disposed: 1, focuses: 0 });
		assert.deepStrictEqual(f.actions, [{ type: 'ready', instance: 'first' }, { type: 'dispose', instance: 'first' }]);
	});

	const view = { type: 'auxiliaryView', instance: 'first', revision: 2, activeId: 't', tabs: [{ id: 't' }] };

	test('a focus grant follows the first flat view once, never a stream or a stale projection', async () => {
		const f = fixture();
		await f.open();
		assert.deepStrictEqual(f.posted, []);
		await f.host.handle({ ...view, activeIntent: 1, focus: 88, maximized: true });
		const next = { ...view, revision: 3 };
		await f.host.handle(next);
		await f.host.handle(view);
		assert.deepStrictEqual(f.posted, [view, { type: 'focus', instance: 'first' }, next]);
	});

	for (const order of ['open-first', 'view-first'] as const) {
		test('a warm activation focuses only the newly projected active tab: ' + order, async () => {
			const f = fixture();
			await f.open();
			await f.host.handle({ ...view, activeIntent: 1 });
			assert.strictEqual(f.counts().focuses, 1);
			f.posted.length = 0;
			const intent = f.host.issueIntent();
			const open = { type: 'open', instance: view.instance, intent };
			const stream = { ...view, revision: 3 };
			const next = { ...view, revision: 4, activeId: 'b', tabs: [...view.tabs, { id: 'b' }] };
			if (order === 'open-first') { await f.host.handle(open); }
			await f.host.handle({ ...stream, activeIntent: 1 });
			assert.strictEqual(f.counts().focuses, 1);
			await f.host.handle({ ...next, activeIntent: intent });
			if (order === 'view-first') { await f.host.handle(open); }
			await f.host.handle({ ...next, revision: 5 });
			assert.deepStrictEqual(f.posted, [stream, next, { type: 'focus', instance: view.instance }, { ...next, revision: 5 }]);
			assert.strictEqual(f.counts().focuses, 2);
		});
	}

	test('an explicit new task restores a minimized panel even when the browser holds focus', async () => {
		const f = fixture();
		await f.open();
		f.control('minimize');
		f.blur();
		const quote = f.host.issueIntent();
		f.host.invalidateFocus();
		assert.strictEqual(await f.host.handle({ type: 'current', intent: quote }), quote);
		await f.host.handle({ type: 'open', instance: 'first', intent: quote });
		assert.strictEqual(f.panel().inert, false);
		assert.strictEqual(f.entries.size, 0);
		await f.host.handle({ ...view, activeIntent: 2 });
		assert.strictEqual(f.counts().focuses, 0);
		f.control('minimize');
		const intent = f.host.issueIntent();
		f.host.invalidateIntent();
		await f.host.handle({ type: 'open', instance: 'first', intent });
		assert.strictEqual(f.panel().inert, true);
	});

	test('opening from minimized waits for the new tab and later input revokes that focus', async () => {
		const f = fixture();
		await f.open();
		await f.host.handle({ ...view, activeIntent: 1 });
		f.control('minimize');
		await f.start();
		assert.strictEqual(f.entries.size, 0);
		f.host.invalidateIntent();
		await f.host.handle({ ...view, revision: 3, activeId: 'b', activeIntent: 2, tabs: [...view.tabs, { id: 'b' }] });
		assert.strictEqual(f.counts().focuses, 1);
	});

	test('a user switching away before first projection cancels pending focus', async () => {
		const f = fixture();
		await f.open();
		f.blur();
		await f.host.handle({ ...view, activeIntent: 1 });
		assert.deepStrictEqual(f.posted, [view]);
	});

	test('stream revisions never discard an edit, send or closeTab on a live tab', async () => {
		const f = fixture();
		await f.open();
		await f.host.handle(view);
		const tab = { instance: 'first', tabId: 't' };
		const edit = { type: 'draft', ...tab, text: '草稿', draftRevision: 1 };
		const send = { ...edit, type: 'send' };
		const close = { type: 'closeTab', ...tab };
		await f.host.handle({ ...view, revision: 9 });
		for (const message of [{ ...edit, revision: 2 }, send, close]) { f.messages.fire({ message }); }
		assert.deepStrictEqual(f.actions, [{ type: 'ready', instance: 'first' }, edit, send, close]);
		assert.ok(f.panel());
	});

	test('only forwards scoped selection data from the visible active tab; no host context from the renderer', async () => {
		const f = fixture();
		await f.open();
		await f.host.handle({ ...view, tabs: [{ id: 't' }, { id: 'u' }] });
		const capture = { type: 'captureSelection', instance: 'first', tabId: 't', revision: 2,
			captureId: '1a52176a-2ff0-4114-bfd3-99ec37fe0781', part: 0, text: 'selection' };
		const clear = { type: 'clearSelection', instance: 'first', tabId: 't' };
		for (const fields of [{ part: -1 }, { part: '0' }, { part: 'draft' }, { text: ' ' }, { revision: 3 }, { captureId: 'bad' },
			{ instance: 'other' }, { tabId: 'u' }, { tabId: 'closed' }, { context: 'hidden' }, { answer: 'hidden' }]) {
			f.messages.fire({ message: { ...capture, ...fields } });
		}
		for (const message of [capture, clear]) { f.messages.fire({ message }); }
		f.control('minimize');
		f.messages.fire({ message: capture });
		assert.deepStrictEqual(f.actions.slice(1), [capture, clear]);
	});

	test('routes only bounded word actions', async () => {
		const f = fixture();
		await f.open();
		await f.host.handle(view);
		const tab = { instance: 'first', tabId: 't' };
		const selectWord = { type: 'selectWord', ...tab, index: 0, listRevision: 7 };
		await f.host.handle({ ...view, revision: 9 });
		f.messages.fire({ message: selectWord });
		assert.deepStrictEqual(f.actions.at(-1), selectWord);
		const last = { ...selectWord, index: Number.MAX_SAFE_INTEGER, listRevision: 0 };
		f.messages.fire({ message: last });
		for (const value of [undefined, null, '1', -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
			f.messages.fire({ message: { ...selectWord, index: value } });
			f.messages.fire({ message: { ...selectWord, listRevision: value } });
		}
		for (const message of [{ type: 'selectWord', ...tab, index: 0, revision: 7 }, { ...selectWord, modelRevision: 7 },
			{ ...selectWord, type: 'selectModel', modelRevision: 7 }, { ...selectWord, type: 'stop', generation: 1 }]) {
			f.messages.fire({ message });
		}
		assert.deepStrictEqual(f.actions.slice(1), [selectWord, last]);
	});

	test('send carries both word fields or neither and draft never carries them', async () => {
		const f = fixture();
		await f.open();
		await f.host.handle(view);
		const draft = { type: 'draft', instance: 'first', tabId: 't', text: '追问', draftRevision: 3 };
		const send = { ...draft, type: 'send' };
		const wordSend = { ...send, wordIndex: 0, listRevision: Number.MAX_SAFE_INTEGER };
		for (const message of [draft, send, wordSend]) { f.messages.fire({ message }); }
		for (const value of [undefined, null, '1', -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
			f.messages.fire({ message: { ...wordSend, wordIndex: value } });
			f.messages.fire({ message: { ...wordSend, listRevision: value } });
		}
		for (const message of [{ ...send, wordIndex: 0 }, { ...send, listRevision: 7 }, { ...send, wordIndex: undefined, listRevision: undefined },
			{ ...wordSend, type: 'draft' }, { ...wordSend, index: 0 }, { ...wordSend, draftRevision: -1 }, { ...wordSend, text: null }]) {
			f.messages.fire({ message });
		}
		assert.deepStrictEqual(f.actions.slice(1), [draft, send, wordSend]);
	});

	test('word actions reject extra payloads, closed tabs and old window instances', async () => {
		const f = fixture();
		await f.open();
		await f.host.handle(view);
		const tab = { instance: 'first', tabId: 't' };
		const actions = [
			{ type: 'selectWord', ...tab, index: 1, listRevision: 4 },
			{ type: 'send', ...tab, text: '追问', draftRevision: 2, wordIndex: 1, listRevision: 4 }
		];
		for (const action of actions) {
			for (const extra of [{ path: 'words.json' }, { entry: { word: 'leaf' } }, { command: 'open' }]) {
				f.messages.fire({ message: { ...action, ...extra } });
			}
		}
		const close = { type: 'closeTab', ...tab };
		f.messages.fire({ message: close });
		await f.host.handle({ ...view, revision: 3, activeId: 'u', tabs: [{ id: 'u' }] });
		for (const message of actions) { f.messages.fire({ message }); }
		assert.deepStrictEqual(f.actions.slice(1), [close]);
		f.control('close');
		const pending = f.start('second');
		await f.remounted.p;
		f.ready('second');
		await pending;
		await f.host.handle({ ...view, instance: 'second' });
		const before = f.actions.length;
		for (const message of actions) { f.messages.fire({ message }); }
		assert.strictEqual(f.actions.length, before);
	});

	test('model choices are independent of stream focus and only route a live indexed selection', async () => {
		const f = fixture();
		await f.open();
		const connection = { provider: 'custom', model: 'a', choices: [{ provider: 'custom', id: 'a', name: 'A' }], loading: false, revision: 7 };
		const models = { type: 'auxiliaryModels', instance: 'first', revision: 2, connection };
		await f.host.handle({ ...models, connection: { ...connection, baseURL: 'private', parameters: {}, keyConfigured: true } });
		await f.host.handle({ ...models, revision: 1 });
		await f.host.handle({ ...models, instance: 'other', revision: 3 });
		assert.deepStrictEqual(f.posted, [models]);
		await f.host.handle({ ...view, activeIntent: 1 });
		assert.deepStrictEqual(f.posted, [models, view, { type: 'focus', instance: 'first' }]);
		const select = { type: 'selectModel', instance: 'first', tabId: 't', index: 0, modelRevision: 7 };
		for (const message of [{ ...select, index: -1 }, { ...select, index: 0.5 }, { ...select, modelRevision: '7' },
			{ ...select, tabId: 'old' }, { ...select, provider: 'custom', id: 'b' }, { ...select, type: 'settings' }, select]) {
			f.messages.fire({ message });
		}
		assert.deepStrictEqual(f.actions, [{ type: 'ready', instance: 'first' }, select]);
	});

	test('regenerate sends only the active tab, generation and completed turn index', async () => {
		const f = fixture();
		await f.open();
		await f.host.handle({ ...view, tabs: [{ id: 't' }, { id: 'other' }] });
		const redo = { type: 'regenerate', instance: 'first', tabId: 't', generation: 2, index: 0 };
		for (const invalid of [undefined, null, '1', -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
			f.messages.fire({ message: { ...redo, generation: invalid } });
			f.messages.fire({ message: { ...redo, index: invalid } });
		}
		for (const patch of [{ generation: 0 }, { text: 'override' }, { tabId: 'other' }, { instance: 'old' }]) {
			f.messages.fire({ message: { ...redo, ...patch } });
		}
		f.messages.fire({ message: redo });
		assert.deepStrictEqual(f.actions.slice(1), [redo]);
	});

	test('stop carries a required generation, never substituted from a newer stream', async () => {
		const f = fixture();
		await f.open();
		await f.host.handle({ ...view, tabs: [{ id: 't', generation: 1 }] });
		const stop = { type: 'stop', instance: 'first', tabId: 't' };
		const old = { ...stop, generation: 1 };
		await f.host.handle({ ...view, revision: 8, tabs: [{ id: 't', generation: 2 }] });
		for (const message of [stop, ...[undefined, null, '1', 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1].map(generation => ({ ...stop, generation })),
			{ ...old, type: 'retry' }, { ...old, type: 'draft', text: 'x', draftRevision: 2 }, { ...old, instance: 'other' }, { ...old, tabId: 'retired' }]) {
			f.messages.fire({ message });
		}
		const current = { ...stop, generation: 2 };
		const retry = { ...stop, type: 'retry' };
		for (const message of [old, current, retry]) { f.messages.fire({ message }); }
		assert.deepStrictEqual(f.actions, [{ type: 'ready', instance: 'first' }, old, current, retry]);
	});

	test('rejects unknown instances, retired tabs, arbitrary commands and malformed edits', async () => {
		const f = fixture();
		await f.open();
		await f.host.handle(view);
		const edit = { type: 'draft', instance: 'first', tabId: 't', text: '草稿', draftRevision: 1 };
		for (const message of [{ ...edit, instance: 'other' }, { ...edit, type: 'executeCommand' }, { ...edit, draftRevision: -1 }, { ...edit, targetWindowId: 23 }, { ...edit, tabId: 'other' }, { ...edit, type: 'dispose' }, { ...edit, type: 'send', text: undefined }]) {
			f.messages.fire({ message });
		}
		await f.host.handle({ ...view, revision: 3, activeId: 'b', tabs: [{ id: 'b' }] });
		f.messages.fire({ message: edit });
		assert.deepStrictEqual(f.actions, [{ type: 'ready', instance: 'first' }]);
	});

	test('a diagnostic ticket retired before the extension claims it fails before opening into the new instance', async () => {
		const f = fixture();
		await f.open();
		const old = f.host.issueIntent();
		f.control('close');
		const pending = f.start('second');
		await f.remounted.p;
		f.ready('second');
		await pending;
		await assert.rejects(f.host.handle({ type: 'current', intent: old }), /beacon-auxiliary-intent/);
		assert.strictEqual(f.counts().disposed, 1);
		assert.strictEqual(f.panel().inert, false);
	});

	test('unexpected Webview disposal drops the binding and invalidates unused tickets', async () => {
		const f = fixture();
		await f.open();
		const intent = await f.host.handle({ type: 'intent' });
		f.webviewDisposed.fire();
		assert.strictEqual(f.panel(), null);
		f.host.reset();
		assert.deepStrictEqual(f.actions, [{ type: 'ready', instance: 'first' }, { type: 'dispose', instance: 'first' }]);
		assert.strictEqual(f.panel(), null);
		await assert.rejects(f.host.handle({ type: 'open', instance: 'first', intent }), /beacon-auxiliary-intent/);
	});
});
