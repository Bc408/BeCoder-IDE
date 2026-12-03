/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { EditorActivation } from '../../../../../platform/editor/common/editor.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { GroupDirection, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IBrowserViewWorkbenchService } from '../../common/browserView.js';
import { EditorCloseContext } from '../../../../common/editor.js';
import { registerBrowserGetLayout } from '../../electron-browser/features/browserProblemLayout.js';
import '../../electron-browser/features/browserProblemFeature.js';

const sourceUri = URI.file('C:/practice/problem.cpp');
const url = 'https://atcoder.jp/contests/abc086/tasks/abc086_a';
type Input = { resource: URI; url?: string; dirty?: string; onWillDispose?: Event<void>; isDisposed?: () => boolean; model?: { url: string; storageScope: string; loading: boolean; onWillNavigate: Event<void>; onDidNavigate: Event<void>; onDidChangeLoadingState: Event<{ loading: boolean }>; onDidClose: Event<void>; onWillDispose: Event<void> } };
type OpenOptions = { pinned?: boolean; preserveFocus?: boolean; activation?: EditorActivation };
type CloseEvent = { groupId: number; editor: Input; context: EditorCloseContext; index: number; sticky: boolean };

interface Group {
	id: number;
	editors: Input[];
	activeEditor: Input | undefined;
	readonly count: number;
	readonly onWillDispose: Event<void>;
	readonly onWillCloseEditor: Event<CloseEvent>;
	contains(input: Input): boolean;
	findEditors(resource: URI): Input[];
	focus(): void;
	moveEditor(input: Input, target: Group, options?: OpenOptions): boolean;
}

interface Part {
	groups: Group[];
	findGroup(scope: { direction: GroupDirection }, source: Group): Group | undefined;
	addGroup(source: Group, direction: GroupDirection): Group;
	removeGroup(group: Group): void;
}

function fixture(store: Pick<DisposableStore, 'add'>) {
	let nextId = 1, failMove = false;
	let afterOpen = async (_input: Input): Promise<boolean> => true;
	const opens: { input: Input; group: Group; pinned: boolean; preserveFocus: boolean; activation: EditorActivation | undefined }[] = [];
	const moves: { input: Input; target: Group; options: OpenOptions | undefined }[] = [];
	const known = new Map<string, Input>();
	const parts: Part[] = [];
	const closeEvents = new Map<Group, Emitter<CloseEvent>>();
	let activeGroup: Group;
	const closeEditor = (group: Group, input: Input, context = EditorCloseContext.UNKNOWN) => {
		const index = group.editors.indexOf(input);
		closeEvents.get(group)!.fire({ groupId: group.id, editor: input, context, index, sticky: false });
		group.editors.splice(index, 1);
		if (group.activeEditor === input) { group.activeEditor = group.editors[0]; }
	};
	function makeGroup(part: Part, editors: Input[]): Group {
		const willClose = store.add(new Emitter<CloseEvent>());
		const group: Group = {
			id: nextId++, editors, activeEditor: editors[0], get count() { return editors.length; }, onWillDispose: Event.None, onWillCloseEditor: willClose.event,
			contains: (input: Input) => editors.some(editor => editor === input || editor.resource.toString() === input.resource.toString()),
			findEditors: (resource: URI) => editors.filter(editor => editor.resource.toString() === resource.toString()).map(editor => Object.assign(editor, { onWillDispose: editor.onWillDispose ?? Event.None, isDisposed: editor.isDisposed ?? (() => false) })),
			focus: () => { activeGroup = group; },
			moveEditor: (input: Input, target: Group, options?: OpenOptions) => {
				moves.push({ input, target, options });
				if (failMove) { return false; }
				target.editors.push(input);
				closeEditor(group, input, EditorCloseContext.MOVE);
				return true;
			}
		};
		closeEvents.set(group, willClose);
		part.groups.push(group);
		return group;
	}
	function makePart(): Part {
		const groups: Group[] = [];
		const part: Part = {
			groups,
			findGroup: (scope: { direction: GroupDirection }, source: Group) => groups[groups.indexOf(source) + (scope.direction === GroupDirection.LEFT ? -1 : 1)],
			addGroup: (source: Group, direction: GroupDirection) => {
				assert.ok(direction === GroupDirection.LEFT || direction === GroupDirection.RIGHT, 'OJ pairs are horizontal');
				const added = makeGroup(part, []); groups.pop(); groups.splice(groups.indexOf(source) + (direction === GroupDirection.LEFT ? 0 : 1), 0, added); return added;
			},
			removeGroup: (group: Group) => { groups.splice(groups.indexOf(group), 1); }
		};
		parts.push(part); return part;
	}
	const main = makePart();
	activeGroup = makeGroup(main, []);
	const groups = {
		get activeGroup(): Group { return activeGroup; },
		get groups(): Group[] { return parts.flatMap(part => part.groups); },
		getGroup: (id: number): Group | undefined => groups.groups.find(group => group.id === id),
		getGroups: (): Group[] => groups.groups,
		getPart: (group: Group): Part => parts.find(part => part.groups.includes(group))!,
	};
	const editors = {
		openEditor: async (input: Input & { options?: OpenOptions }, optionsOrGroup: Group | OpenOptions, target?: Group) => {
			const group = target ?? optionsOrGroup as Group;
			const options = target ? optionsOrGroup as OpenOptions : input.options ?? {};
			if (!group.contains(input)) { group.editors.push(input); }
			group.activeEditor = input;
			opens.push({ input, group, pinned: !!options.pinned, preserveFocus: !!options.preserveFocus, activation: options.activation });
			// Explicit-group opens default to ACTIVATE in editorGroupFinder even with preserveFocus.
			if (!options.preserveFocus || options.activation === EditorActivation.ACTIVATE || (activeGroup !== group && options.activation === undefined)) { activeGroup = group; }
			return await afterOpen(input) ? { group, input } : undefined;
		}
	};
	const browsers = {
		onDidChangeStorageScope: Event.None,
		getKnownBrowserViews: () => known,
		getOrCreateLazy: (id: string, state: { url: string }) => {
			const input = { resource: URI.parse('vscode-browser://' + id), url: state.url }; known.set(id, input); return input;
		}
	};
	const run = async (suffix: string, request: unknown) => {
		const command = CommandsRegistry.getCommand('_becoder.ojConnect.' + suffix);
		assert.ok(command, 'Native OJ presentation command is available');
		const services = new ServiceCollection([IEditorGroupsService, groups as never], [IEditorService, editors as never], [IBrowserViewWorkbenchService, browsers as never]);
		const instantiation = new InstantiationService(services, true);
		try { return await instantiation.invokeFunction(accessor => command.handler(accessor, request) as unknown as Promise<{ sourceColumn: number; readingColumn: number }>); }
		finally { instantiation.dispose(); }
	};
	return { main, groups, browsers, known, opens, moves, run, makePart, closeEditor, add: (part: Part, inputs: Input[]) => makeGroup(part, inputs), activate: (group: Group) => { activeGroup = group; }, failMove: () => { failMove = true; }, setAfterOpen: (value: typeof afterOpen) => { afterOpen = value; } };
}

suite('OJ source and reading layout', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	for (const statementOnLeft of [false, true]) {
		test(`readonly layout reports the prepared pair without any mutations, statementOnLeft=${statementOnLeft}`, async () => {
			const f = fixture(store), reading = f.main.groups[0];
			const expected = await f.run('prepareLayout', { sourceUri: sourceUri.toString(), readingGroupId: reading.id, statementOnLeft });
			const active = f.groups.activeGroup, opens = f.opens.length, moves = f.moves.length, groups = [...f.groups.groups];
			f.activate(reading);
			assert.deepStrictEqual(await f.run('readLayout', { sourceUri: sourceUri.toString(), readingGroupId: reading.id, statementOnLeft }), expected);
			assert.strictEqual(f.groups.activeGroup, reading);
			assert.strictEqual(f.opens.length, opens); assert.strictEqual(f.moves.length, moves);
			assert.deepStrictEqual(f.groups.groups, groups);
			f.activate(active);
			assert.deepStrictEqual(await f.run('readLayout', { sourceUri: sourceUri.toString(), statementOnLeft }), expected);
			f.main.removeGroup(reading);
			await assert.rejects(f.run('readLayout', { sourceUri: sourceUri.toString(), readingGroupId: reading.id, statementOnLeft }), /closed/i);
			assert.strictEqual(f.opens.length, opens); assert.strictEqual(f.moves.length, moves);
		});
	}
	test('readonly layout rejects an absent source and stays within the active auxiliary part', async () => {
		const f = fixture(store);
		await assert.rejects(f.run('readLayout', { sourceUri: sourceUri.toString() }), /changed/i);
		assert.strictEqual(f.groups.groups.length, 1); assert.deepStrictEqual(f.opens, []);
		await f.run('prepareLayout', { sourceUri: sourceUri.toString() });
		const auxiliary = f.makePart(), reading = f.add(auxiliary, []);
		f.activate(reading);
		const expected = await f.run('prepareLayout', { sourceUri: sourceUri.toString(), readingGroupId: reading.id, statementOnLeft: true });
		const opens = f.opens.length, moves = f.moves.length;
		assert.deepStrictEqual(await f.run('readLayout', { sourceUri: sourceUri.toString(), readingGroupId: reading.id, statementOnLeft: true }), expected);
		assert.strictEqual(f.groups.getPart(f.groups.activeGroup), auxiliary);
		assert.strictEqual(f.opens.length, opens); assert.strictEqual(f.moves.length, moves);
	});
	test('a retired Get cannot start a delayed layout or move the source', async () => {
		const f = fixture(store), reading = f.main.groups[0];
		await assert.rejects(f.run('prepareLayout', { sourceUri: sourceUri.toString(), readingGroupId: reading.id, browserGetRequestId: 'retired-get' }), /cancel|unavailable/i);
		assert.deepStrictEqual(f.opens, []); assert.deepStrictEqual(f.moves, []);
		assert.strictEqual(f.main.groups.length, 1);
	});
	test('Get invalidation while opening a source cannot focus its delayed layout', async () => {
		const f = fixture(store), reading = f.main.groups[0], controller = new AbortController();
		store.add(registerBrowserGetLayout('pending-get', controller.signal));
		const started = new DeferredPromise<void>(), pending = new DeferredPromise<boolean>();
		f.setAfterOpen(async () => { await started.complete(); return pending.p; });
		const opening = f.run('prepareLayout', { sourceUri: sourceUri.toString(), readingGroupId: reading.id, browserGetRequestId: 'pending-get' });
		await started.p; controller.abort(); await pending.complete(true);
		await assert.rejects(opening, /cancel|unavailable/i);
		assert.strictEqual(f.groups.activeGroup, reading);
	});
	test('Get layout cancellation is confined to its own request', async () => {
		const f = fixture(store), reading = f.main.groups[0], current = new AbortController(), other = new AbortController();
		store.add(registerBrowserGetLayout('current-get', current.signal)); store.add(registerBrowserGetLayout('other-get', other.signal));
		f.setAfterOpen(async () => { other.abort(); return true; });
		const layout = await f.run('prepareLayout', { sourceUri: sourceUri.toString(), readingGroupId: reading.id, browserGetRequestId: 'current-get' });
		assert.strictEqual(f.groups.activeGroup, f.groups.groups[layout.sourceColumn - 1]);
	});
	test('a live Get may prepare its layout before its request is retired', async () => {
		const f = fixture(store), controller = new AbortController(), request = registerBrowserGetLayout('live-get', controller.signal);
		try { await f.run('prepareLayout', { sourceUri: sourceUri.toString(), browserGetRequestId: 'live-get' }); }
		finally { request.dispose(); }
		await assert.rejects(f.run('prepareLayout', { sourceUri: sourceUri.toString(), browserGetRequestId: 'live-get' }), /cancel|unavailable/i);
	});
	for (const statementOnLeft of [false, true]) {
		test(`browser anchored pair moves its active source without cancelling, statementOnLeft=${statementOnLeft}`, async () => {
			const f = fixture(store), reading = f.main.groups[0];
			const browser = { resource: URI.parse('vscode-browser://original'), url };
			const source = { resource: sourceUri, dirty: 'unsaved code' };
			reading.editors.push(browser, source); reading.activeEditor = source;
			const result = await f.run('prepareLayout', { sourceUri: sourceUri.toString(), readingGroupId: reading.id, statementOnLeft });
			assert.deepStrictEqual(result, statementOnLeft ? { sourceColumn: 2, readingColumn: 1 } : { sourceColumn: 1, readingColumn: 2 });
			const sourceGroup = f.groups.groups[result.sourceColumn - 1];
			assert.deepStrictEqual(reading.editors, [browser]);
			assert.deepStrictEqual(sourceGroup.editors, [source]);
			assert.strictEqual(source.dirty, 'unsaved code');
			assert.strictEqual(sourceGroup.activeEditor, source);
			assert.strictEqual(f.groups.activeGroup, sourceGroup);
		});
		test(`browser anchored pair keeps unrelated tabs and dirty source, statementOnLeft=${statementOnLeft}`, async () => {
			const f = fixture(store), reading = f.main.groups[0];
			const browser = { resource: URI.parse('vscode-browser://original'), url };
			reading.editors.push(browser);
			const other = { resource: URI.file('C:/practice/other.cpp') }, source = { resource: sourceUri, dirty: 'unsaved code' };
			const existing = f.add(f.main, [other, source]);
			const result = await f.run('prepareLayout', { sourceUri: sourceUri.toString(), readingGroupId: reading.id, statementOnLeft });
			const sourceGroup = f.groups.groups[result.sourceColumn - 1];
			assert.strictEqual(f.main.groups.indexOf(sourceGroup), f.main.groups.indexOf(reading) + (statementOnLeft ? 1 : -1));
			assert.deepStrictEqual(reading.editors, [browser]);
			assert.ok(existing.editors.includes(other));
			assert.strictEqual(sourceGroup.activeEditor, source);
			assert.strictEqual(source.dirty, 'unsaved code');
			assert.strictEqual(f.groups.activeGroup, sourceGroup);
			assert.strictEqual(f.opens.at(-1)?.pinned, true);
			assert.strictEqual(f.opens.at(-1)?.activation, EditorActivation.PRESERVE);
			for (const move of f.moves) { assert.strictEqual(move.options?.activation, EditorActivation.PRESERVE); }
		});
		test(`source shortcut chooses the reading neighbour, statementOnLeft=${statementOnLeft}`, async () => {
			const f = fixture(store), source = f.main.groups[0];
			source.editors.push({ resource: sourceUri });
			const result = await f.run('prepareLayout', { sourceUri: sourceUri.toString(), statementOnLeft });
			assert.deepStrictEqual(result, statementOnLeft ? { sourceColumn: 2, readingColumn: 1 } : { sourceColumn: 1, readingColumn: 2 });
			assert.strictEqual(f.groups.activeGroup, source);
		});
	}
	test('source shortcut reuses the source group inside the active auxiliary part', async () => {
		const f = fixture(store), mainSource = f.main.groups[0];
		mainSource.editors.push({ resource: sourceUri, dirty: 'main source' });
		const auxiliary = f.makePart(), auxSource = f.add(auxiliary, [{ resource: sourceUri, dirty: 'aux source' }]), active = f.add(auxiliary, []);
		f.activate(active);
		const result = await f.run('prepareLayout', { sourceUri: sourceUri.toString() });
		assert.deepStrictEqual(result, { sourceColumn: 2, readingColumn: 3 });
		assert.strictEqual(f.groups.activeGroup, auxSource);
		assert.strictEqual(f.main.groups.length, 1);
	});
	test('an auxiliary browser pair preserves the source tab in another editor part', async () => {
		const f = fixture(store), mainSource = f.main.groups[0], input = { resource: sourceUri, dirty: 'unsaved code' };
		mainSource.editors.push(input);
		const auxiliary = f.makePart(), reading = f.add(auxiliary, []); f.activate(reading);
		const result = await f.run('prepareLayout', { sourceUri: sourceUri.toString(), readingGroupId: reading.id });
		assert.deepStrictEqual(mainSource.editors, [input]);
		assert.strictEqual(input.dirty, 'unsaved code');
		assert.strictEqual(f.groups.getPart(f.groups.groups[result.sourceColumn - 1]), auxiliary);
	});
	test('failed source move rejects presentation instead of reporting a completed pair', async () => {
		const f = fixture(store), reading = f.main.groups[0];
		const source = { resource: sourceUri, dirty: 'keep' }, original = f.add(f.main, [source]);
		f.failMove();
		await assert.rejects(f.run('prepareLayout', { sourceUri: sourceUri.toString(), readingGroupId: reading.id }), /move/i);
		assert.deepStrictEqual(original.editors, [source]);
		assert.deepStrictEqual(f.opens, []);
		assert.strictEqual(f.main.groups.length, 2, 'The empty group created by the failed move is removed');
	});
	test('stale browser group fails before opening the source', async () => {
		const f = fixture(store);
		await assert.rejects(f.run('prepareLayout', { sourceUri: sourceUri.toString(), readingGroupId: 999 }), /group/i);
		assert.deepStrictEqual(f.opens, []);
	});
	for (const request of [
		{ sourceUri: 'untitled:problem.cpp' },
		{ sourceUri: sourceUri.toString() + '?extra=1' },
		{ sourceUri: sourceUri.toString(), statementOnLeft: 'yes' },
		{ sourceUri: sourceUri.toString(), readingGroupId: 1.5 },
	]) {
		test(`invalid layout input is rejected before creating a group: ${JSON.stringify(request)}`, async () => {
			const f = fixture(store);
			await assert.rejects(f.run('prepareLayout', request));
			assert.strictEqual(f.main.groups.length, 1);
			assert.deepStrictEqual(f.opens, []);
		});
	}
	test('CPH files retain their configured language at the shared layout boundary', async () => {
		const f = fixture(store);
		await f.run('prepareLayout', { sourceUri: URI.file('C:/practice/problem.py').toString() });
		assert.strictEqual(f.opens[0].input.resource.path, '/c:/practice/problem.py');
	});
	for (const anchored of [false, true]) {
		test(`failed source opening removes only its newly created empty group, anchored=${anchored}`, async () => {
			const f = fixture(store), initial = f.main.groups[0];
			f.setAfterOpen(async input => { const group = f.opens.at(-1)!.group; group.editors.splice(group.editors.indexOf(input), 1); return false; });
			await assert.rejects(f.run('prepareLayout', { sourceUri: sourceUri.toString(), ...(anchored ? { readingGroupId: initial.id } : {}) }), /layout/i);
			assert.deepStrictEqual(f.main.groups, [initial]);
		});
	}
	test('browser fallback preserves original pages and reuses only the exact URL in the reading group', async () => {
		const f = fixture(store), source = f.main.groups[0]; source.editors.push({ resource: sourceUri });
		const reading = f.add(f.main, []), original = { resource: URI.parse('vscode-browser://original'), url: url + '?other=1' };
		reading.editors.push(original); f.known.set('original', original);
		const elsewhere = f.add(f.main, []), sameUrlElsewhere = { resource: URI.parse('vscode-browser://elsewhere'), url };
		elsewhere.editors.push(sameUrlElsewhere); f.known.set('elsewhere', sameUrlElsewhere);
		await f.run('openBrowserForSource', { sourceUri: sourceUri.toString(), url });
		const created = reading.editors.find(input => input !== original)!;
		assert.strictEqual(created.url, url);
		assert.deepStrictEqual(elsewhere.editors, [sameUrlElsewhere]);
		assert.strictEqual(original.url, url + '?other=1');
		await f.run('openBrowserForSource', { sourceUri: sourceUri.toString(), url });
		assert.deepStrictEqual(reading.editors, [original, created]);
		assert.strictEqual(f.groups.activeGroup, source);
		assert.strictEqual(f.opens.at(-1)?.preserveFocus, true);
		assert.strictEqual(f.opens.at(-1)?.activation, EditorActivation.PRESERVE);
	});
	test('provisional browser opening keeps the source group active while it awaits completion', async () => {
		const f = fixture(store), source = f.main.groups[0]; source.editors.push({ resource: sourceUri });
		f.add(f.main, []);
		const started = new DeferredPromise<void>(), pending = new DeferredPromise<void>();
		f.setAfterOpen(async input => { if (input.url) { await started.complete(); await pending.p; } return true; });
		const operation = f.run('openBrowserForSource', { sourceUri: sourceUri.toString(), url });
		await started.p;
		const activeWhileOpening = f.groups.activeGroup, activation = f.opens.at(-1)?.activation;
		await pending.complete(); await operation;
		assert.strictEqual(activeWhileOpening, source);
		assert.strictEqual(activation, EditorActivation.PRESERVE);
		assert.strictEqual(f.groups.activeGroup, source);
	});
	test('failed browser open reports failure and leaves focus on the source', async () => {
		const f = fixture(store), source = f.main.groups[0]; source.editors.push({ resource: sourceUri });
		f.setAfterOpen(async input => { if (!input.url) { return true; } f.opens.at(-1)!.group.editors.length = 0; return false; });
		await assert.rejects(f.run('openBrowserForSource', { sourceUri: sourceUri.toString(), url }), /open/i);
		assert.strictEqual(f.groups.activeGroup, source);
		assert.deepStrictEqual(f.main.groups, [source]);
	});
	test('closing the reading group during browser opening cannot return column zero', async () => {
		const f = fixture(store), source = f.main.groups[0]; source.editors.push({ resource: sourceUri });
		f.setAfterOpen(async input => { if (input.url) { f.main.groups.pop(); } return true; });
		await assert.rejects(f.run('openBrowserForSource', { sourceUri: sourceUri.toString(), url }), /layout|group/i);
		assert.strictEqual(f.groups.activeGroup, source);
	});
	test('closing the source during browser opening cannot focus another tab in its surviving group', async () => {
		const f = fixture(store), sourceGroup = f.main.groups[0], source = { resource: sourceUri }, other = { resource: URI.file('C:/practice/other.cpp') };
		sourceGroup.editors.push(source, other); sourceGroup.activeEditor = source;
		const reading = f.add(f.main, []), started = new DeferredPromise<void>(), pending = new DeferredPromise<void>();
		f.setAfterOpen(async input => { if (input.url) { await started.complete(); await pending.p; } return true; });
		const operation = f.run('openBrowserForSource', { sourceUri: sourceUri.toString(), url });
		await started.p;
		sourceGroup.editors.splice(sourceGroup.editors.indexOf(source), 1); sourceGroup.activeEditor = other; f.activate(reading);
		await pending.complete();
		await assert.rejects(operation, /changed|source|closed/i);
		assert.strictEqual(f.groups.activeGroup, reading);
		assert.deepStrictEqual(sourceGroup.editors, [other]);
	});
	test('browser fallback rejects credentials before changing the layout', async () => {
		const f = fixture(store);
		await assert.rejects(f.run('openBrowserForSource', { sourceUri: sourceUri.toString(), url: 'https://user:password@atcoder.jp/' }), /URL/i);
		assert.strictEqual(f.main.groups.length, 1);
		assert.deepStrictEqual(f.opens, []);
	});
	for (const invalidation of ['navigate', 'didNavigate', 'reload', 'close', 'tabClose', 'scope'] as const) {
		test(`delayed source opening cannot steal focus or create a browser after ${invalidation}`, async () => {
			const f = fixture(store), reading = f.main.groups[0];
			const invalidated = store.add(new Emitter<void>()), started = new DeferredPromise<void>(), pending = new DeferredPromise<void>();
			const loading = store.add(new Emitter<{ loading: boolean }>());
			const model = { url, storageScope: 'global', loading: false, onWillNavigate: invalidation === 'navigate' ? invalidated.event : Event.None, onDidNavigate: invalidation === 'didNavigate' ? invalidated.event : Event.None, onDidChangeLoadingState: loading.event, onDidClose: invalidation === 'close' ? invalidated.event : Event.None, onWillDispose: Event.None };
			const browser = { resource: URI.parse('vscode-browser://captured'), url, model, onWillDispose: Event.None, isDisposed: () => false };
			reading.editors.push(browser); reading.activeEditor = browser; f.known.set('captured', browser);
			if (invalidation === 'scope') { f.browsers.onDidChangeStorageScope = invalidated.event; }
			f.setAfterOpen(async () => { await started.complete(); await pending.p; return true; });
			const operation = f.run('openBrowserForSource', { sourceUri: sourceUri.toString(), url, readingGroupId: reading.id });
			await started.p;
			if (invalidation === 'reload') { model.loading = true; loading.fire({ loading: true }); model.loading = false; loading.fire({ loading: false }); }
			else if (invalidation === 'tabClose') { f.closeEditor(reading, browser); }
			else { invalidated.fire(); }
			await pending.complete();
			await assert.rejects(operation, /changed|closed|cancel/i);
			assert.strictEqual(f.groups.activeGroup, reading);
			assert.strictEqual(f.known.size, 1);
			assert.strictEqual(f.opens[0].preserveFocus, true);
			assert.strictEqual(f.opens[0].activation, EditorActivation.PRESERVE);
		});
	}
});
