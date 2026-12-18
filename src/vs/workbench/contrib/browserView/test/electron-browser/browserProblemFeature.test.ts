/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { getWindow } from '../../../../../base/browser/dom.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMenuService, MenuId, MenuRegistry, isIMenuItem, isISubmenuItem, MenuItemAction, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { BrowserViewCommandId } from '../../../../../platform/browserView/common/browserView.js';
import { ContextKeyExpression } from '../../../../../platform/contextkey/common/contextkey.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { BrowserActionGroup } from '../../electron-browser/browserEditor.js';
import { BrowserNavigationFeatures } from '../../electron-browser/features/browserNavigationFeatures.js';
import { browserProblemMenu, BrowserProblemContribution } from '../../electron-browser/features/browserProblemFeature.js';
import '../../electron-browser/features/browserTabManagementFeatures.js';

const taskUrl = 'https://atcoder.jp/contests/abc086/tasks/abc086_a';
const beginCommand = (kind: 'get' | 'cph') => kind === 'get' ? '_becoder.ojConnect.beginBrowserGet' : '_becoder.cph.beginBrowserImport';
const endCommand = (kind: 'get' | 'cph') => kind === 'get' ? '_becoder.ojConnect.endBrowserGet' : '_becoder.cph.endBrowserImport';

function fixture(store: Pick<DisposableStore, 'add'>, sharedCommands?: ConstructorParameters<typeof BrowserProblemContribution>[3]) {
	const attached = store.add(new Emitter<unknown>()), navigating = store.add(new Emitter<void>()), navigated = store.add(new Emitter<void>()), loading = store.add(new Emitter<{ loading: boolean }>());
	const closed = store.add(new Emitter<void>()), disposed = store.add(new Emitter<void>()), storage = store.add(new Emitter<void>());
	const invalidated = store.add(new Emitter<{ windowId: number; requestId: string }>());
	const context = new MockContextKeyService();
	context.createKey('activeEditor', 'workbench.editor.browser');
	context.contextMatchesRules = (rule: ContextKeyExpression | undefined) => !rule || rule.evaluate({ getValue: key => context.getContextKeyValue(key) });
	const model = { id: 'browser-fixture', url: taskUrl, loading: false, storageScope: 'global', onWillNavigate: navigating.event, onDidNavigate: navigated.event, onDidChangeLoadingState: loading.event, onDidClose: closed.event, onWillDispose: disposed.event };
	const input = { model, isDisposed: () => false, onWillDispose: Event.None };
	const editor = { model: model as typeof model | undefined, onDidChangeModel: attached.event, group: { id: 1 }, input };
	const commands: { id: string; args: unknown[] }[] = [];
	const reservations: { id: string; args: unknown[] }[] = [];
	const errors: unknown[] = [];
	const messages: string[] = [];
	const serviceCalls: { name: string; args: unknown[] }[] = [];
	let resolve = async (_url: string): Promise<unknown> => ({ site: 'atcoder', nativeId: 'abc086/abc086_a', url: taskUrl });
	let parse = async () => ({ url: taskUrl, json: '{}' });
	let execute = async (_id: string, _args: unknown[]): Promise<unknown> => undefined;
	let read = async (ref: unknown): Promise<unknown> => ({ ref });
	let releaseError: Error | undefined;
	let trusted = true;
	const settings = { byContest: true, statementOnLeft: false, directories: { luogu: 'luogu', codeforces: 'codeforces', atcoder: 'atcoder', nowcoder: 'nowcoder', lanqiao: 'lanqiao' } };
	const service = {
		getChannel: () => ({
			listen: (name: string) => { assert.strictEqual(name, 'onDidInvalidateBrowserOjProblem'); return invalidated.event; },
			call: async (name: string, args: unknown[]) => {
				serviceCalls.push({ name, args });
				if (name === 'getProblemParserPatterns') { return ['https://atcoder.jp/contests/*/tasks/*', 'https://codeforces.com/problemset/problem/*/*']; }
				if (name === 'resolveBrowserProblem') { return resolve(args[0] as string); }
				if (name === 'openLuoguSession') { if (model.storageScope === 'ephemeral') { throw new Error('OJ Connect requires a persistent browser session.'); } return 'luogu-session'; }
				if (name === 'openNowcoderSession') { if (model.storageScope === 'ephemeral') { throw new Error('OJ Connect requires a persistent browser session.'); } return 'nowcoder-session'; }
				if (name === 'readBrowserOjProblem') {
					const ref = await resolve(model.url) as { site: string };
					if (args[0] !== model.id || typeof args[3] !== 'string') { throw new Error('oj-connect-owner'); }
					return read(ref);
				}
				if (name === 'releaseBrowserOjProblem') { if (releaseError) { throw releaseError; } return; }
				if (name === 'cancelOjStatementRead') { return; }
				if (name === 'parseProblem') { return parse(); }
				throw new Error(name);
			}
		})
	};
	const commandService = sharedCommands ?? {
		executeCommand: async (id: string, ...args: unknown[]) => {
			if (id === beginCommand('get') || id === endCommand('get') || id === beginCommand('cph') || id === endCommand('cph')) { reservations.push({ id, args }); }
			else { commands.push({ id, args }); }
			const result = await execute(id, args);
			return id === beginCommand('get') || id === beginCommand('cph') ? result ?? true : result;
		}
	} as never;
	const contribution = store.add(new BrowserProblemContribution(editor as never, context, service as never,
		commandService,
		{ info: (message: string) => messages.push(message), error: (error: unknown) => errors.push(error) } as never,
		{ getValue: (key: string) => key.endsWith('groupByContest') ? settings.byContest : key.endsWith('statementOnLeft') ? settings.statementOnLeft : { atcoder: 'workspace-atcoder' }, inspect: () => ({ userValue: settings.directories }) } as never,
		{ onDidChangeStorageScope: storage.event } as never,
		{ isWorkspaceTrusted: () => trusted } as never));
	attached.fire({ model });
	const settled = async () => { for (let index = 0; index < 10; index++) { await Promise.resolve(); } };
	return {
		context, model, contribution, commands, reservations, commandService, errors, messages, serviceCalls, settled, settings, invalidated,
		setRead: (value: typeof read) => { read = value; }, setReleaseError: (value: Error | undefined) => { releaseError = value; },
		setTrusted: (value: boolean) => { trusted = value; },
		setResolve: (value: typeof resolve) => { resolve = value; }, setParse: (value: typeof parse) => { parse = value; }, setExecute: (value: typeof execute) => { execute = value; },
		detach: () => { editor.model = undefined; attached.fire({ model: undefined }); }, close: () => closed.fire(), disposeModel: () => disposed.fire(), changeStorage: () => storage.fire(),
		navigate: (url: string) => { navigating.fire(); model.url = url; navigated.fire(); }, startNavigation: () => navigating.fire(), loading: () => loading.fire({ loading: model.loading }),
		didNavigate: () => navigated.fire(), reload: () => { model.loading = true; loading.fire({ loading: true }); model.loading = false; loading.fire({ loading: false }); }
	};
}

suite('Browser problem actions', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	for (const phase of ['read', 'import', 'end'] as const) {
		test(`native Session invalidation cancels only the matching Get during ${phase}`, async () => {
			const f = fixture(store); await f.settled();
			const started = new DeferredPromise<void>(), pending = new DeferredPromise<void>();
			if (phase === 'read') { f.setRead(async ref => { await started.complete(); await pending.p; return { ref }; }); }
			else { f.setExecute(async id => { if (id === (phase === 'import' ? '_becoder.ojConnect.importFromBrowser' : endCommand('get'))) { await started.complete(); await pending.p; } }); }
			const run = f.contribution.run('get'); await started.p;
			const read = f.serviceCalls.find(call => call.name === 'readBrowserOjProblem')!, windowId = read.args[1] as number, requestId = read.args[3] as string;
			f.invalidated.fire({ windowId: windowId + 1, requestId }); f.invalidated.fire({ windowId, requestId: 'other-request' });
			assert.strictEqual(f.commands.some(call => call.id.endsWith('cancelBrowserImport')), false);
			f.invalidated.fire({ windowId, requestId });
			await pending.complete(); await run;
			assert.deepStrictEqual(f.commands.filter(call => call.id === '_becoder.ojConnect.cancelBrowserImport').map(call => call.args), [[requestId]]);
			assert.strictEqual(f.serviceCalls.filter(call => call.name === 'releaseBrowserOjProblem').length, 1);
			assert.strictEqual(f.invalidated.hasListeners(), false);
			assert.deepStrictEqual(f.errors, []);
			if (phase === 'read') { assert.strictEqual(f.commands.some(call => call.id === '_becoder.ojConnect.importFromBrowser'), false); }
		});
	}
	for (const failure of ['end', 'release'] as const) {
		test(`native Get release and extension end both run when ${failure} cleanup fails`, async () => {
			const f = fixture(store); await f.settled();
			if (failure === 'end') { f.setExecute(async id => { if (id === endCommand('get')) { throw new Error('end failed'); } }); }
			else { f.setReleaseError(new Error('release failed')); }
			await f.contribution.run('get');
			assert.strictEqual(f.reservations.filter(call => call.id === endCommand('get')).length, 1);
			assert.strictEqual(f.serviceCalls.filter(call => call.name === 'releaseBrowserOjProblem').length, 1);
			assert.strictEqual(f.invalidated.hasListeners(), false);
			assert.strictEqual(f.errors.length, 1);
			f.setExecute(async () => undefined); f.setReleaseError(undefined);
			await f.contribution.run('get');
			assert.strictEqual(f.serviceCalls.filter(call => call.name === 'readBrowserOjProblem').length, 2, 'cleanup failure still retires the local import owner');
		});
	}
	test('untrusted Get prompts before any extension command or native problem read', async () => {
		const f = fixture(store); await f.settled(); f.setTrusted(false);
		const before = f.serviceCalls.length;
		f.setExecute(async () => { throw new Error('untrusted extension cannot activate'); });
		await f.contribution.run('get');
		assert.deepStrictEqual(f.errors, []);
		assert.deepStrictEqual(f.messages, ['Trust this workspace before importing a problem.']);
		assert.deepStrictEqual(f.commands, []); assert.deepStrictEqual(f.reservations, []);
		assert.strictEqual(f.serviceCalls.length, before);
	});
	for (const site of ['luogu', 'nowcoder'] as const) {
		test(`${site} temporary-session Get is independent of CPH admission`, async () => {
			const f = fixture(store); await f.settled();
			f.model.storageScope = 'ephemeral';
			f.setResolve(async () => ({ site, nativeId: 'fixture', url: taskUrl }));
			f.setExecute(async id => { if (id === '_becoder.cph.beginBrowserImport') { throw new Error('CPH is busy.'); } return true; });
			await f.contribution.run('get');
			assert.deepStrictEqual(f.errors, []);
			assert.ok(f.commands.some(command => command.id === '_becoder.ojConnect.importFromBrowser'));
			assert.strictEqual(f.serviceCalls.some(call => call.name === 'openLuoguSession' || call.name === 'openNowcoderSession'), false);
		});
	}
	test('Get survives switching tabs during asynchronous preparation before publication', async () => {
		const f = fixture(store); await f.settled();
		f.setExecute(async id => { if (id === '_becoder.beacon.context') { f.detach(); } return undefined; });
		await f.contribution.run('get');
		assert.deepStrictEqual(f.errors, []);
		assert.ok(f.commands.some(command => command.id === '_becoder.ojConnect.importFromBrowser'));
		assert.strictEqual(f.commands.some(command => command.id.endsWith('cancelBrowserImport')), false);
	});
	for (const kind of ['get', 'cph'] as const) {
		test(`${kind} obtains its own admission before any statement or parser work`, async () => {
			const f = fixture(store); await f.settled();
			const entered = new DeferredPromise<void>(), ready = new DeferredPromise<boolean>();
			f.setExecute(async id => { if (id === beginCommand(kind)) { await entered.complete(); return ready.p; } return undefined; });
			const run = f.contribution.run(kind); await Promise.race([entered.p, run]);
			assert.strictEqual(f.reservations[0]?.id, beginCommand(kind));
			assert.strictEqual(f.commands.length, 0, 'even acquisition scope is captured only after workspace admission');
			assert.strictEqual(f.serviceCalls.some(call => call.name === 'readBrowserOjProblem' || call.name === 'parseProblem'), false);
			await ready.complete(true); await run;
			assert.deepStrictEqual(f.reservations.map(value => value.id), [beginCommand(kind), endCommand(kind)]);
			assert.strictEqual(f.reservations[0].args[0], f.reservations[1].args[0]);
		});
		test(`${kind} never parses or replays a workspace reservation refused by another window`, async () => {
			const f = fixture(store); await f.settled();
			f.setExecute(async id => { if (id === beginCommand(kind)) { throw new Error('workspace busy'); } });
			await f.contribution.run(kind);
			assert.strictEqual(f.errors.length, 1);
			assert.strictEqual(f.commands.length, 0);
			assert.strictEqual(f.serviceCalls.some(call => call.name === 'readBrowserOjProblem' || call.name === 'parseProblem'), false);
			assert.strictEqual(f.reservations.filter(value => value.id === beginCommand(kind)).length, 1);
		});
	}
	test('navigation while waiting for workspace admission cancels the exact reservation and cannot read later', async () => {
		const f = fixture(store); await f.settled();
		const entered = new DeferredPromise<void>(), ready = new DeferredPromise<boolean>();
		f.setExecute(async id => { if (id === beginCommand('get')) { await entered.complete(); return ready.p; } return undefined; });
		const run = f.contribution.run('get'); await Promise.race([entered.p, run]);
		assert.strictEqual(f.reservations[0]?.id, beginCommand('get'));
		f.navigate('https://example.com/'); await ready.complete(true); await run;
		assert.deepStrictEqual(f.commands.map(value => value.id), ['_becoder.ojConnect.cancelBrowserImport']);
		assert.strictEqual(f.commands[0].args[0], f.reservations[0].args[0]);
		assert.strictEqual(f.reservations.at(-1)?.id, endCommand('get'));
		assert.deepStrictEqual(f.errors, []);
	});
	test('a dismissed workspace choice ends its reservation without reading or importing', async () => {
		const f = fixture(store); await f.settled();
		f.setExecute(async id => id === '_becoder.cph.beginBrowserImport' ? false : undefined);
		await f.contribution.run('cph');
		assert.deepStrictEqual(f.commands, []);
		assert.deepStrictEqual(f.reservations.map(value => value.id), ['_becoder.cph.beginBrowserImport', '_becoder.cph.endBrowserImport']);
		assert.strictEqual(f.serviceCalls.some(call => call.name === 'parseProblem' || call.name === 'readBrowserOjProblem'), false);
		assert.strictEqual(f.context.getContextKeyValue('browserProblemImportBusy'), false);
	});
	test('a failed admission and failed cleanup report one import error and retire the local owner', async () => {
		const f = fixture(store); await f.settled();
		f.setExecute(async id => { if (id === beginCommand('get') || id === endCommand('get')) { throw new Error('extension unavailable'); } });
		await f.contribution.run('get');
		assert.strictEqual(f.errors.length, 1);
		assert.strictEqual(f.context.getContextKeyValue('browserProblemImportBusy'), false);
		f.setExecute(async () => undefined); await f.contribution.run('get');
		assert.strictEqual(f.commands.filter(value => value.id === '_becoder.ojConnect.importFromBrowser').length, 1);
	});
	for (const firstKind of ['get', 'cph'] as const) {
		for (const secondKind of ['get', 'cph'] as const) {
			test(`${firstKind} rejects another browser's ${secondKind} before parsing and never replays it`, async () => {
				const first = fixture(store), second = fixture(store, first.commandService);
				await Promise.all([first.settled(), second.settled()]);
				const started = new DeferredPromise<void>(), pending = new DeferredPromise<void>();
				first.setExecute(async id => { if (id === '_becoder.beacon.context') { await started.complete(); await pending.p; } });
				const importing = first.contribution.run(firstKind); await started.p;
				const rejected = second.contribution.run(secondKind); await second.settled();
				await pending.complete(); await Promise.all([importing, rejected]);
				assert.strictEqual(second.messages.length, 1, 'the second browser reports the shared import occupancy');
				assert.strictEqual(second.serviceCalls.some(call => call.name === 'parseProblem' || call.name === 'readBrowserOjProblem'), false);
				assert.strictEqual(first.commands.filter(command => command.id === '_becoder.beacon.context').length, 1, 'the rejected action is never queued');
				assert.deepStrictEqual([...first.errors, ...second.errors], []);
				await second.contribution.run(secondKind);
				assert.strictEqual(first.commands.filter(command => command.id === '_becoder.beacon.context').length, 2, 'a new explicit action succeeds after release');
			});
		}
	}
	for (const ending of ['failure', 'cancellation'] as const) {
		test(`another browser can import after the shared owner ends by ${ending}`, async () => {
			const first = fixture(store), second = fixture(store, first.commandService);
			await Promise.all([first.settled(), second.settled()]);
			const started = new DeferredPromise<void>(), pending = new DeferredPromise<void>();
			first.setExecute(async id => { if (id === '_becoder.beacon.context') { await started.complete(); await pending.p; if (ending === 'failure') { throw new Error('context unavailable'); } } });
			if (ending === 'failure') { first.setParse(async () => { throw new Error('parse failed'); }); }
			const importing = first.contribution.run('cph'); await started.p;
			await second.contribution.run('get');
			if (ending === 'cancellation') { first.close(); }
			await pending.complete(); await importing;
			first.setExecute(async () => undefined);
			await second.contribution.run('get');
			assert.strictEqual(second.messages.length, 1, 'only the action attempted before release is rejected');
			assert.strictEqual(first.errors.length, ending === 'failure' ? 1 : 0);
			assert.strictEqual(first.commands.filter(command => command.id === '_becoder.ojConnect.importFromBrowser').length, 1);
			assert.deepStrictEqual(second.errors, []);
		});
	}
	test('disposing a former browser owner cannot release another browser import', async () => {
		const first = fixture(store), second = fixture(store, first.commandService), third = fixture(store, first.commandService);
		await Promise.all([first.settled(), second.settled(), third.settled()]);
		await first.contribution.run('get');
		const started = new DeferredPromise<void>(), pending = new DeferredPromise<void>();
		first.setExecute(async id => { if (id === '_becoder.beacon.context') { await started.complete(); await pending.p; } });
		const importing = second.contribution.run('cph'); await started.p;
		first.contribution.dispose();
		const rejected = third.contribution.run('get'); await third.settled();
		await pending.complete(); await Promise.all([importing, rejected]);
		assert.strictEqual(third.messages.length, 1);
		assert.strictEqual(third.serviceCalls.some(call => call.name === 'readBrowserOjProblem'), false);
		assert.strictEqual(first.commands.filter(command => command.id === '_becoder.ojConnect.importFromBrowser').length, 1, 'only the first completed Get was published');
	});
	for (const kind of ['get', 'cph'] as const) {
		test(`${kind} captures import settings before the first asynchronous preparation`, async () => {
			const f = fixture(store); await f.settled();
			f.settings.directories.atcoder = 'personal-atcoder';
			f.setExecute(async id => { if (id === '_becoder.beacon.context') { f.settings.byContest = false; f.settings.directories.atcoder = 'changed'; } });
			await f.contribution.run(kind);
			const command = f.commands.find(command => command.id === (kind === 'get' ? '_becoder.ojConnect.importFromBrowser' : '_becoder.ojConnect.importTarget'))!;
			const captured = command.args[kind === 'get' ? 3 : 2];
			assert.deepStrictEqual(captured, { byContest: true, directories: { luogu: 'luogu', codeforces: 'codeforces', atcoder: 'personal-atcoder', nowcoder: 'nowcoder', lanqiao: 'lanqiao' } });
		});
	}
	for (const [site, url, session] of [
		['luogu', 'https://www.luogu.com.cn/problem/P1001', 'browser-fixture'],
		['nowcoder', 'https://ac.nowcoder.com/acm/problem/18204', 'browser-fixture'],
		['atcoder', taskUrl, 'browser-fixture'],
		['codeforces', 'https://codeforces.com/problemset/problem/1/A', 'browser-fixture'],
		['lanqiao', 'https://www.lanqiao.cn/problems/254/learning/', 'browser-fixture']
	]) {
		test(`${site} Get Problem reads through its owned session and imports the document`, async () => {
			const f = fixture(store); await f.settled();
			f.setResolve(async () => ({ site, nativeId: 'fixture', url })); f.navigate(url); await f.settled();
			await f.contribution.run('get');
			assert.deepStrictEqual(f.errors, []);
			assert.strictEqual(f.serviceCalls.find(call => call.name === 'readBrowserOjProblem')?.args[0], session);
			assert.strictEqual(f.serviceCalls.find(call => call.name === 'readBrowserOjProblem')?.args[4], undefined, 'the native reader owns default source-family selection');
			assert.strictEqual(f.commands[0]?.id, '_becoder.beacon.context');
			assert.strictEqual(f.commands[1]?.id, '_becoder.ojConnect.importFromBrowser');
			assert.deepStrictEqual(f.commands[1]?.args[2], { scope: undefined, trigger: 'get-problem' });
		});
	}

	test('narrowing a browser pane keeps Get Problem and the split menu inline, ahead of optional tools', async () => {
		const f = fixture(store);
		await f.settled();
		const services = workbenchInstantiationService({ contextKeyService: () => f.context }, store);
		const invoked: string[] = [];
		services.stub(ICommandService, { executeCommand: async (id: string) => { invoked.push(id); return undefined; } });
		services.stub(IPreferencesService, {});
		services.stub(IMenuService, store.add(services.createInstance(MenuService)));
		store.add(MenuRegistry.appendMenuItem(MenuId.BrowserActionsToolbar, { group: BrowserActionGroup.Zoom, command: { id: 'test.browser.extra', title: 'Extra' } }));
		const feature = store.add(services.createInstance(BrowserNavigationFeatures, { onDidChangeModel: Event.None } as never));
		const host = document.createElement('div');
		host.className = 'monaco-workbench';
		const root = host.appendChild(document.createElement('div'));
		root.className = 'browser-root';
		root.appendChild(feature.widgets[0].element);
		document.body.appendChild(host);
		store.add({ dispose: () => host.remove() });
		const address = root.querySelector<HTMLElement>('.browser-url-container')!;
		const display = address.querySelector<HTMLElement>('.browser-url-display')!;
		display.textContent = taskUrl;
		const toolbar = root.querySelector<HTMLElement>('.browser-actions-toolbar')!;
		for (const width of [800, 360, 240, 220, 800]) {
			await new Promise<void>(resolve => getWindow(root).requestAnimationFrame(() => {
				root.style.width = width + 'px';
				const observer = new ResizeObserver(() => { observer.disconnect(); resolve(); });
				observer.observe(feature.widgets[0].element);
			}));
			const get = toolbar.querySelector<HTMLElement>(`[data-command-id="${BrowserViewCommandId.GetProblem}"] .action-label`);
			const arrow = toolbar.querySelector<HTMLElement>('.dropdown-action-container .action-label');
			assert.ok(get && arrow, 'both halves of the split action stay inline at ' + width);
			assert.ok(get.offsetWidth > 0 && arrow.offsetWidth > 0 && arrow.getBoundingClientRect().right <= root.getBoundingClientRect().right);
			assert.strictEqual(!!toolbar.querySelector('[data-command-id="test.browser.extra"]'), width === 800);
			const urlBounds = address.getBoundingClientRect();
			assert.ok(display.getBoundingClientRect().right <= urlBounds.right, 'URL text fits its field at ' + width);
			assert.ok(urlBounds.right < get.getBoundingClientRect().left, 'URL keeps clear of Get Problem at ' + width);
			if (width === 220) {
				for (const button of [get, arrow]) {
					const rect = button.getBoundingClientRect();
					const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
					assert.ok(button.contains(hit), 'both halves of the split action are clickable');
				}
				get.click();
			}
			if (width === 800) {
				assert.strictEqual(display.textContent, taskUrl);
				assert.strictEqual(display.scrollWidth, display.clientWidth);
			}
		}
		assert.deepStrictEqual(invoked, [BrowserViewCommandId.GetProblem]);
	});

	test('fixed split menu retains disabled Get and independent CPH action', async () => {
		const f = fixture(store); await f.settled();
		const item = MenuRegistry.getMenuItems(MenuId.BrowserActionsToolbar).find(item => isISubmenuItem(item) && item.submenu === browserProblemMenu)!;
		assert.ok(isISubmenuItem(item)); assert.strictEqual(item.isSplitButton, true);
		const entries = MenuRegistry.getMenuItems(browserProblemMenu).filter(isIMenuItem).sort((a, b) => a.order! - b.order!);
		assert.deepStrictEqual(entries.map(entry => entry.command.id), [BrowserViewCommandId.GetProblem, BrowserViewCommandId.ImportProblem]);
		const actions = () => entries.map(entry => new MenuItemAction(entry.command, undefined, undefined, undefined, undefined, f.context, {} as never));
		assert.deepStrictEqual(actions().map(action => action.enabled), [true, true]);
		f.setResolve(async () => undefined); f.navigate('https://codeforces.com/problemset/problem/1/A'); await f.settled();
		const submenu = new SubmenuItemAction(item, undefined, actions());
		assert.strictEqual(submenu.enabled, true); assert.deepStrictEqual(submenu.actions.map(action => action.enabled), [false, true]);
		f.navigate('https://example.com/'); await f.settled();
		assert.deepStrictEqual(actions().map(action => action.enabled), [false, false]);
		assert.deepStrictEqual(f.commands, [], 'URL capability must not activate an extension or request account data');
	});
	test('late capability cannot reenable actions during navigation or loading', async () => {
		const f = fixture(store); await f.settled();
		const pending = new DeferredPromise<unknown>(); f.setResolve(() => pending.p);
		f.loading(); f.startNavigation(); await pending.complete({ site: 'atcoder' }); await f.settled();
		assert.strictEqual(f.context.getContextKeyValue('browserCanGetProblem'), false);
		f.model.loading = true; f.loading(); await f.settled();
		assert.strictEqual(f.context.getContextKeyValue('browserCanImportCph'), false);
	});
	test('navigation during parsing prevents destination resolution and file import', async () => {
		const f = fixture(store); await f.settled();
		const parsed = new DeferredPromise<{ url: string; json: string }>(), started = new DeferredPromise<void>(); f.setParse(() => { void started.complete(); return parsed.p; });
		const run = f.contribution.run('cph'); await started.p; f.navigate('https://example.com/'); await parsed.complete({ url: taskUrl, json: '{}' }); await run;
		assert.deepStrictEqual(f.commands.map(command => command.id).filter(id => id !== '_becoder.cph.cancelBrowserImport'), ['_becoder.beacon.context']); assert.deepStrictEqual(f.errors, []);
	});
	test('navigation cancels only the matching pending extension command; concurrent imports are rejected', async () => {
		const f = fixture(store); await f.settled();
		const pending = new DeferredPromise<void>(), started = new DeferredPromise<void>();
		f.setExecute(async id => { if (id === '_becoder.ojConnect.importFromBrowser') { await started.complete(); await pending.p; } });
		const run = f.contribution.run('get'); await started.p;
		await f.contribution.run('cph');
		f.navigate('https://example.com/'); await pending.complete(); await run;
		assert.deepStrictEqual(f.commands.map(command => command.id), ['_becoder.beacon.context', '_becoder.ojConnect.importFromBrowser', '_becoder.ojConnect.cancelBrowserImport']);
		assert.strictEqual(f.commands[1].args[1], f.commands[2].args[0]);
		assert.strictEqual(f.context.getContextKeyValue('browserProblemImportBusy'), false);
		assert.deepStrictEqual(f.errors, []);
	});
	test('CPH import preserves the fifth acquisition parameter captured before parsing', async () => {
		const f = fixture(store); await f.settled();
		const originalScope = { slot: 'one', root: 'C:/practice', workspaceIdentity: 'root-one', rootSelectionEpoch: 1 };
		let current: unknown = originalScope;
		f.setExecute(async id => id === '_becoder.beacon.context' ? current : undefined);
		f.setParse(async () => { current = undefined; return { url: taskUrl, json: '{}' }; });
		await f.contribution.run('cph');
		const imported = f.commands.find(command => command.id === '_becoder.cph.importProblem')!;
		assert.deepStrictEqual(imported.args.slice(0, 3), ['{}', taskUrl, undefined]);
		assert.equal(typeof imported.args[3], 'string');
		assert.deepStrictEqual(imported.args[4], { scope: originalScope, trigger: 'import-cph' });
		assert.equal(f.commands.filter(command => command.id === '_becoder.beacon.context').length, 1);
	});

	for (const site of ['luogu', 'atcoder', 'codeforces', 'nowcoder', 'lanqiao']) {
		test(`${site} Get survives the browser pane detaching while the statement is published`, async () => {
			const f = fixture(store); await f.settled();
			f.setResolve(async () => ({ site, nativeId: 'fixture', url: taskUrl }));
			f.setExecute(async id => { if (id === '_becoder.ojConnect.importFromBrowser') { f.detach(); } });
			await f.contribution.run('get');
			assert.deepStrictEqual(f.commands.map(command => command.id), ['_becoder.beacon.context', '_becoder.ojConnect.importFromBrowser']);
			assert.deepStrictEqual(f.errors, []);
		});
	}
	for (const kind of ['get', 'cph'] as const) {
		test(`${kind} freezes reading orientation and browser group before asynchronous preparation`, async () => {
			const f = fixture(store); await f.settled();
			f.settings.statementOnLeft = true;
			f.setExecute(async id => { if (id === '_becoder.beacon.context') { f.settings.statementOnLeft = false; } });
			await f.contribution.run(kind);
			const command = f.commands.find(command => command.id === (kind === 'get' ? '_becoder.ojConnect.importFromBrowser' : '_becoder.cph.importProblem'))!;
			assert.deepStrictEqual(command.args[kind === 'get' ? 4 : 5], { readingGroupId: 1, statementOnLeft: true, ...(kind === 'get' ? { browserGetRequestId: command.args[1] } : {}) });
		});
	}
	for (const invalidation of ['navigate', 'close', 'disposeModel', 'changeStorage'] as const) {
		test(`${invalidation} still cancels the import after an intended pane detach`, async () => {
			const f = fixture(store); await f.settled();
			const started = new DeferredPromise<void>(), pending = new DeferredPromise<void>();
			f.setExecute(async id => { if (id === '_becoder.ojConnect.importFromBrowser') { f.detach(); await started.complete(); await pending.p; } });
			const run = f.contribution.run('get'); await started.p;
			assert.deepStrictEqual(f.commands.map(command => command.id), ['_becoder.beacon.context', '_becoder.ojConnect.importFromBrowser']);
			if (invalidation === 'navigate') { f.navigate('https://example.com/'); } else { f[invalidation](); }
			await pending.complete(); await run;
			assert.strictEqual(f.commands.at(-1)?.id, '_becoder.ojConnect.cancelBrowserImport');
			assert.strictEqual(f.commands[1].args[1], f.commands.at(-1)?.args[0]);
			assert.deepStrictEqual(f.errors, []);
		});
	}
	for (const kind of ['get', 'cph'] as const) {
		for (const invalidation of ['didNavigate', 'reload'] as const) {
			test(`${kind} publication cancels after native ${invalidation} without a will-navigate event`, async () => {
				const f = fixture(store); await f.settled();
				const started = new DeferredPromise<void>(), pending = new DeferredPromise<void>();
				const importing = kind === 'get' ? '_becoder.ojConnect.importFromBrowser' : '_becoder.cph.importProblem';
				f.setExecute(async id => { if (id === importing) { f.detach(); await started.complete(); await pending.p; } });
				const run = f.contribution.run(kind); await started.p;
				f[invalidation](); await pending.complete(); await run;
				const imported = f.commands.find(command => command.id === importing)!;
				assert.strictEqual(f.commands.at(-1)?.id, kind === 'get' ? '_becoder.ojConnect.cancelBrowserImport' : '_becoder.cph.cancelBrowserImport');
				assert.strictEqual(f.commands.at(-1)?.args[0], imported.args[kind === 'get' ? 1 : 3]);
				assert.deepStrictEqual(f.errors, []);
			});
		}
		test(`${kind} publication is not cancelled by a loading-finished notification`, async () => {
			const f = fixture(store); await f.settled();
			f.setExecute(async id => { if (id === (kind === 'get' ? '_becoder.ojConnect.importFromBrowser' : '_becoder.cph.importProblem')) { f.detach(); f.loading(); } });
			await f.contribution.run(kind);
			assert.strictEqual(f.commands.some(command => command.id.endsWith('cancelBrowserImport')), false);
			assert.deepStrictEqual(f.errors, []);
		});
	}
});
