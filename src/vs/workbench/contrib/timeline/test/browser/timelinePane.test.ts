/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { URI } from '../../../../../base/common/uri.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IProgressService, Progress } from '../../../../../platform/progress/common/progress.js';
import { TimelineActionRunner, TimelineKeyboardNavigationLabelProvider, TimelinePane, TimelinePaneCommands, TimelineTreeRenderer } from '../../browser/timelinePane.js';
import { Event } from '../../../../../base/common/event.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { ITimelineService, Timeline, TimelineEditable, TimelineItem, TimelineRequest, TimelineTriggerKind } from '../../common/timeline.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { extUri, isEqual } from '../../../../../base/common/resources.js';
import { toAction } from '../../../../../base/common/actions.js';
import { MarshalledId } from '../../../../../base/common/marshallingIds.js';
import { FuzzyScore } from '../../../../../base/common/filters.js';
import { ITreeNode } from '../../../../../base/browser/ui/tree/tree.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { DEFAULT_LABELS_CONTAINER, ResourceLabels } from '../../../../browser/labels.js';
import { IDecoration, IDecorationsService } from '../../../../services/decorations/common/decorations.js';
import { TestDecorationsService, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';

interface TestTimelinePane {
	setVisible: TimelinePane['setVisible'];
	setUri: TimelinePane['setUri'];
	dispose: TimelinePane['dispose'];
	loadTimeline: TimelinePane['loadTimeline'];
	loadTimelineForSource: TimelinePane['loadTimelineForSource'];
	onProvidersChanged: TimelinePane['onProvidersChanged'];
	onEditableChanged: TimelinePane['onEditableChanged'];
	onConfigurationChanged: TimelinePane['onConfigurationChanged'];
	onTimelineChanged: TimelinePane['onTimelineChanged'];
	onSelectionChanged: TimelinePane['onSelectionChanged'];
	loadMore: TimelinePane['loadMore'];
	refresh: TimelinePane['refresh'];
	pendingRequests: TimelinePane['pendingRequests'];
	timelinesBySource: TimelinePane['timelinesBySource'];
	excludedSources: TimelinePane['excludedSources'];
	readonly message: TimelinePane['message'];
}

suite('TimelinePane', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const uri = URI.file('/timeline.txt');

	function createPane() {
		const results = new Map<string, Promise<Timeline | undefined>>();
		const requests: TimelineRequest[] = [];
		const treeCalls: string[] = [];
		let editable: TimelineEditable | undefined;
		let selection: TimelineItem[] = [];
		let children: Parameters<TimelinePane['tree']['setChildren']>[1] = [];
		const pane: TestTimelinePane = Object.assign(Object.create(TimelinePane.prototype), {
			uri,
			pendingRequests: new Map(),
			timelinesBySource: new Map(),
			excludedSources: new Set(),
			multiSelection: [],
			_maxItemCount: 20,
			_visibleItemCount: 0,
			_pendingRefresh: false,
			_isEmpty: true,
			$container: document.createElement('div'),
			$message: document.createElement('div'),
			_store: new DisposableStore(),
			_isVisible: true,
			_followActiveEditor: false,
			_onDidChangeBodyVisibility: { fire: () => { } },
			isExpanded: () => true,
			onDidFocus: Event.None,
			editorService: { onDidActiveEditorChange: Event.None },
			extensionService: { activateByEvent: async () => { } },
			workspaceContext: { set: () => { } },
			updateActions: () => { },
			updateFilename: () => { },
			configurationService: new TestConfigurationService(),
			contextKeyService: new MockContextKeyService(),
			labelService: upcastPartial<ILabelService>({ getUriBasenameLabel: () => 'timeline.txt' }),
			uriIdentityService: upcastPartial<IUriIdentityService>({ extUri }),
			progressService: upcastPartial<IProgressService>({ withProgress: (_options, task) => task(Progress.None) }),
			tree: new class extends mock<TimelinePane['tree']>() {
				override setChildren(_element: null, elements: Parameters<TimelinePane['tree']['setChildren']>[1]): void {
					treeCalls.push('setChildren');
					children = [...elements ?? []];
				}
				override rerender(element?: Parameters<TimelinePane['tree']['rerender']>[0]): void {
					treeCalls.push(element ? `rerender ${element.handle}` : 'rerender');
				}
				override hasElement(): boolean {
					return true;
				}
				override getSelection() {
					return selection;
				}
				override domFocus(): void {
					treeCalls.push('domFocus');
				}
			},
			timelineService: upcastPartial<ITimelineService>({
				get editable() { return editable; },
				setEditable: (item, data) => { editable = data ? { item, data } : undefined; },
				getSources: () => [...results.keys()].map(id => ({ id, label: id })),
				getTimeline: (source, uri, options, tokenSource) => {
					const request = { source, uri, options, tokenSource, result: results.get(source)! };
					requests.push(request);
					return request;
				},
			}),
		});
		store.add(pane);
		return {
			pane, results, requests, treeCalls,
			setEditable: (value: TimelineEditable | undefined) => { editable = value; },
			getEditable: () => editable,
			setSelection: (value: TimelineItem[]) => { selection = value; },
			getItems: () => [...children ?? []].filter(child => child.element.handle !== 'vscode-command:loadMore').map(child => child.element.label),
			getLabels: () => [...children ?? []].map(child => child.element.label),
			getLoadMore: () => {
				const element = [...children ?? []].find(child => child.element.handle === 'vscode-command:loadMore')!.element;
				return element as Parameters<TimelinePane['loadMore']>[0];
			},
		};
	}

	async function addPageableProvider(pane: TestTimelinePane, results: Map<string, Promise<Timeline | undefined>>) {
		results.set('B', Promise.resolve({
			source: 'B',
			items: [{ handle: 'B|first', source: 'B', label: 'First item', timestamp: 1 }],
			cursor: 'next',
		}));
		pane.loadTimelineForSource('B', uri, true);
		await timeout(0);
	}

	function page(label: string, cursor?: string): Timeline {
		return { source: 'B', items: [{ source: 'B', handle: `B|${label}`, timestamp: 2, label }], cursor };
	}

	test('replacing a registered source clears old items and cancels its in-flight page', async () => {
		const { pane, results, requests, getItems, getLoadMore } = createPane();
		await addPageableProvider(pane, results);
		const old = new DeferredPromise<Timeline>();
		results.set('B', old.p);
		pane.loadMore(getLoadMore());
		const replacement = new DeferredPromise<Timeline>();
		results.set('B', replacement.p);
		pane.onProvidersChanged({ added: ['B'] });
		assert.deepStrictEqual(getItems(), []);
		assert.strictEqual(requests[1].tokenSource.token.isCancellationRequested, true);
		assert.strictEqual(requests[2].options.cursor, undefined);
		await replacement.complete(page('replacement'));
		await old.complete(page('retired'));
		await timeout(0);
		assert.deepStrictEqual(getItems(), ['replacement']);
	});

	test('a change during pagination requests the newest items and ignores the late page', async () => {
		const { pane, results, requests, getItems, getLoadMore } = createPane();
		await addPageableProvider(pane, results);
		const old = new DeferredPromise<Timeline>();
		results.set('B', old.p);
		pane.loadMore(getLoadMore());
		results.set('B', Promise.resolve(page('latest')));
		pane.onTimelineChanged({ id: 'B', workspace: false, uris: [uri] });
		await old.complete(page('obsolete'));
		await timeout(0);
		assert.strictEqual(requests[1].tokenSource.token.isCancellationRequested, true);
		assert.deepStrictEqual(requests.map(request => request.options.cursor), [undefined, 'next', undefined]);
		assert.deepStrictEqual(getItems(), ['latest']);
	});

	for (const workspace of [false, true]) {
		test(`refreshes a ${workspace ? 'workspace' : 'resource'} after an absent result and during its first load`, async () => {
			const { pane, results, requests, getItems } = createPane();
			const first = new DeferredPromise<Timeline>();
			results.set('B', first.p);
			pane.setUri(workspace ? undefined : uri);
			const event = { id: 'B', workspace, uris: undefined };
			results.set('B', Promise.resolve(undefined));
			pane.onTimelineChanged(event);
			await first.complete(page('obsolete'));
			await timeout(0);
			assert.strictEqual(requests[0].tokenSource.token.isCancellationRequested, true);
			assert.deepStrictEqual(getItems(), []);
			results.set('B', Promise.resolve(page('new')));
			pane.onTimelineChanged(event);
			await timeout(0);
			assert.deepStrictEqual(getItems(), ['new']);
		});
	}

	for (const workspace of [false, true]) {
		test(`a pinned ${workspace ? 'workspace' : 'resource'} refreshes changes and removals while hidden`, async () => {
			const { pane, results, requests, getItems } = createPane();
			results.set('B', Promise.resolve(page('before')));
			pane.setUri(workspace ? undefined : uri);
			await timeout(0);
			pane.setVisible(false);
			results.set('B', Promise.resolve(page('after')));
			pane.onTimelineChanged({ id: 'B', workspace, uris: undefined });
			assert.strictEqual(requests.length, 1);
			pane.setVisible(true);
			await timeout(0);
			assert.deepStrictEqual(getItems(), ['after']);
			pane.setVisible(false);
			results.delete('B');
			pane.onProvidersChanged({ removed: ['B'] });
			pane.setVisible(true);
			assert.deepStrictEqual(getItems(), []);
		});
	}

	test('switching targets drops old actions immediately and ignores a late result for the original target', async () => {
		const { pane, results, requests, getItems } = createPane();
		await addPageableProvider(pane, results);
		const folder = new DeferredPromise<Timeline>();
		results.set('B', folder.p);
		pane.setUri(URI.file('/folder'));
		assert.deepStrictEqual(getItems(), []);
		results.set('B', Promise.resolve(page('workspace')));
		pane.setUri(undefined);
		await folder.complete(page('folder'));
		await timeout(0);
		assert.strictEqual(requests[1].tokenSource.token.isCancellationRequested, true);
		assert.deepStrictEqual(getItems(), ['workspace']);
	});

	test('disposing a pane cancels outstanding requests and ignores their completion', async () => {
		const { pane, results, requests, treeCalls } = createPane();
		const deferred = new DeferredPromise<Timeline>();
		results.set('B', deferred.p);
		await pane.loadTimeline(true);
		pane.dispose();
		treeCalls.length = 0;
		await deferred.complete(page('late'));
		await timeout(0);
		assert.strictEqual(requests[0].tokenSource.token.isCancellationRequested, true);
		assert.deepStrictEqual([pane.pendingRequests.size, pane.timelinesBySource.size, treeCalls], [0, 0, []]);
	});

	test('can page past an empty first page and removes the button after an empty last page', async () => {
		const { pane, results, requests, getLabels, getLoadMore } = createPane();
		results.set('B', Promise.resolve({ source: 'B', items: [], cursor: 'middle' }));
		await pane.loadTimeline(true);
		await timeout(0);
		assert.deepStrictEqual(getLabels(), ['Load more']);
		assert.strictEqual(pane.message, undefined);
		results.set('B', Promise.resolve(page('middle', 'last')));
		pane.loadMore(getLoadMore());
		await timeout(0);
		results.set('B', Promise.resolve({ source: 'B', items: [] }));
		pane.loadMore(getLoadMore());
		await timeout(0);
		assert.deepStrictEqual(requests.map(request => request.options.cursor), [undefined, 'middle', 'last']);
		assert.deepStrictEqual(getLabels(), ['middle']);
	});

	test('merges an empty page with another source and stops at a non-advancing cursor', async () => {
		const { pane, results, getLabels, getLoadMore } = createPane();
		results.set('A', Promise.resolve({ source: 'A', items: [{ source: 'A', handle: 'A|one', label: 'one', timestamp: 1 }] }));
		results.set('B', Promise.resolve({ source: 'B', items: [], cursor: 'next' }));
		await pane.loadTimeline(true);
		await timeout(0);
		assert.deepStrictEqual(getLabels(), ['one', 'Load more']);
		pane.loadMore(getLoadMore());
		await timeout(0);
		assert.deepStrictEqual(getLabels(), ['one']);
	});

	test('disposing the pane ends its inline edit so that a new pane can refresh', async () => {
		const { pane, results, setEditable, getEditable } = createPane();
		await addPageableProvider(pane, results);
		setEditable({ item: { source: 'B', handle: 'B|first' }, data: { validationMessage: () => null, onFinish: async () => { } } });
		pane.onEditableChanged();
		pane.dispose();
		assert.strictEqual(getEditable(), undefined);
	});

	test('cancelling the current request ends the loading state even if its provider has not returned', async () => {
		const { pane, results, requests, getItems } = createPane();
		const deferred = new DeferredPromise<Timeline>();
		results.set('B', deferred.p);
		await pane.loadTimeline(true);
		requests[0].tokenSource.cancel();
		assert.strictEqual(pane.message, 'No timeline information was provided.');
		await deferred.complete(page('cancelled'));
		await timeout(0);
		assert.deepStrictEqual(getItems(), []);
	});

	test('successive change events keep the previously loaded page size', async () => {
		const { pane, results, requests } = createPane();
		results.set('B', Promise.resolve({ source: 'B', items: Array.from({ length: 30 }, (_, i) => page(String(i)).items[0]) }));
		await pane.loadTimeline(true);
		await timeout(0);
		results.set('B', new DeferredPromise<Timeline>().p);
		pane.onTimelineChanged({ id: 'B', workspace: false, uris: [uri] });
		pane.onTimelineChanged({ id: 'B', workspace: false, uris: [uri] });
		assert.deepStrictEqual(requests.map(request => request.options.limit), [20, 30, 30]);
	});

	test('removing a pending provider releases pagination for a surviving provider', async () => {
		const { pane, results, requests, getLoadMore } = createPane();
		await addPageableProvider(pane, results);
		const deferred = new DeferredPromise<Timeline | undefined>();
		results.set('A', deferred.p);
		pane.loadTimelineForSource('A', uri, true);
		const removedRequest = requests[requests.length - 1];

		results.delete('A');
		pane.onProvidersChanged({ removed: ['A'] });
		assert.strictEqual(getLoadMore().loading, false);
		// The extension host discards results from a disposed provider.
		await deferred.complete(undefined);
		await timeout(0);

		const loadMore = getLoadMore();
		assert.strictEqual(loadMore.loading, false);
		assert.strictEqual(removedRequest.tokenSource.token.isCancellationRequested, true);
		results.set('B', new DeferredPromise<Timeline | undefined>().p);
		pane.loadMore(loadMore);
		assert.deepStrictEqual(requests.map(request => [request.source, request.options.cursor]), [['B', undefined], ['A', undefined], ['B', 'next']]);
	});

	for (const hasStaleItems of [false, true]) {
		test(`late ${hasStaleItems ? 'nonempty' : 'undefined'} result cannot affect a replacement provider request`, async () => {
			const { pane, results, requests, getLoadMore } = createPane();
			await addPageableProvider(pane, results);
			const oldResult = new DeferredPromise<Timeline | undefined>();
			results.set('A', oldResult.p);
			pane.loadTimelineForSource('A', uri, true);
			pane.onProvidersChanged({ removed: ['A'] });

			const replacementResult = new DeferredPromise<Timeline | undefined>();
			results.set('A', replacementResult.p);
			pane.onProvidersChanged({ added: ['A'] });
			const replacementRequest = requests[requests.length - 1];
			pane.refresh();
			await oldResult.complete(hasStaleItems ? {
				source: 'A', items: [{ handle: 'A|stale', source: 'A', label: 'Stale item', timestamp: 3 }],
			} : undefined);
			await timeout(0);

			assert.strictEqual(pane.pendingRequests.get('A')?.request, replacementRequest);
			assert.strictEqual(pane.timelinesBySource.has('A'), false);
			assert.strictEqual(getLoadMore().loading, true);

			await replacementResult.complete({
				source: 'A', items: [{ handle: 'A|replacement', source: 'A', label: 'Replacement item', timestamp: 2 }],
			});
			await timeout(0);
			assert.deepStrictEqual(pane.timelinesBySource.get('A')?.items.map(item => item.handle), ['A|replacement']);
			assert.strictEqual(getLoadMore().loading, false);
		});
	}

	test('stops loading when the last provider to answer provides no timeline', async () => {
		const load = async (items: TimelineItem[]) => {
			const { pane, results, getLabels } = createPane();
			const noTimeline = new DeferredPromise<Timeline | undefined>();
			results.set('B', Promise.resolve({ source: 'B', items }));
			results.set('A', noTimeline.p);
			await pane.loadTimeline(true);
			await timeout(0);
			await noTimeline.complete(undefined);
			await timeout(0);
			return { labels: getLabels(), message: pane.message };
		};

		assert.deepStrictEqual({
			withoutItems: await load([]),
			withItems: await load([{ handle: 'B|first', source: 'B', label: 'First item', timestamp: 1 }]),
		}, {
			withoutItems: { labels: [], message: 'No timeline information was provided.' },
			withItems: { labels: ['First item'], message: undefined },
		});
	});

	test('removes the items of a provider that provides no timeline after a change', async () => {
		const { pane, results, getLabels } = createPane();
		await addPageableProvider(pane, results);
		results.set('B', Promise.resolve(undefined));

		pane.onTimelineChanged({ id: 'B', workspace: false, uris: [uri] });
		await timeout(0);

		assert.deepStrictEqual(getLabels(), []);
	});

	test('re-renders the edited item and defers refreshing until editing ends', async () => {
		const { pane, results, treeCalls, setEditable } = createPane();
		await addPageableProvider(pane, results);
		const editable: TimelineEditable = { item: { source: 'B', handle: 'B|first' }, data: { validationMessage: () => null, onFinish: async () => { } } };
		const record = (action: () => void) => {
			treeCalls.length = 0;
			action();
			return [...treeCalls];
		};

		assert.deepStrictEqual({
			start: record(() => { setEditable(editable); pane.onEditableChanged(); }),
			cancel: record(() => { setEditable(undefined); pane.onEditableChanged(); }),
			refreshWhileEditing: record(() => { setEditable(editable); pane.onEditableChanged(); pane.refresh(); }),
			finish: record(() => { setEditable(undefined); pane.onEditableChanged(); }),
		}, {
			start: ['rerender B|first'],
			cancel: ['rerender B|first', 'domFocus'],
			refreshWhileEditing: ['rerender B|first'],
			finish: ['setChildren', 'domFocus'],
		});
	});

	test('explains why the timeline is empty', () => {
		const { pane, results } = createPane();
		const messageFor = (sources: string[], excludedSources: string[]) => {
			results.clear();
			for (const source of sources) {
				results.set(source, Promise.resolve(undefined));
			}
			pane.excludedSources = new Set(excludedSources);
			pane.refresh();
			return pane.message;
		};

		assert.deepStrictEqual({
			noProviders: messageFor([], []),
			noProvidersWithStaleFilter: messageFor([], ['git']),
			staleFilterWithOtherProvider: messageFor(['other'], ['git']),
			allProvidersFiltered: messageFor(['git'], ['git']),
			someProvidersFiltered: messageFor(['git', 'other'], ['git']),
		}, {
			noProviders: 'No timeline information was provided.',
			noProvidersWithStaleFilter: 'No timeline information was provided.',
			staleFilterWithOtherProvider: 'No timeline information was provided.',
			allProvidersFiltered: 'All timeline sources have been filtered out.',
			someProvidersFiltered: 'No filtered timeline information was provided.',
		});
	});

	test('reloads a changed timeline with a limit covering the loaded items', async () => {
		const { pane, results, requests } = createPane();
		await addPageableProvider(pane, results);
		results.set('B', new DeferredPromise<Timeline | undefined>().p);

		pane.onTimelineChanged({ id: 'B', workspace: false, uris: [URI.file('/other.txt')] });
		pane.onTimelineChanged({ id: 'B', workspace: true, uris: undefined });
		pane.onTimelineChanged({ id: 'B', workspace: false, uris: [uri] });

		assert.deepStrictEqual(requests.map(request => [request.source, request.options.cursor, request.options.limit, request.options.triggerKind]), [
			['B', undefined, 20, TimelineTriggerKind.Automatic],
			['B', undefined, 20, TimelineTriggerKind.Automatic],
		]);
	});

	test('reloads a source whose providers changed', async () => {
		const { pane, results, requests } = createPane();
		await addPageableProvider(pane, results);
		results.set('B', new DeferredPromise<Timeline | undefined>().p);

		pane.onProvidersChanged({ removed: ['B'], added: ['B'] });

		assert.deepStrictEqual(requests.map(request => [request.source, request.options.cursor]), [['B', undefined], ['B', undefined]]);
	});

	test('re-renders items when the file decoration settings change', () => {
		const { pane, treeCalls } = createPane();
		const change = (key: string) => upcastPartial<IConfigurationChangeEvent>({ affectsConfiguration: (section: string) => section === key });

		pane.onConfigurationChanged(change('timeline.pageOnScroll'));
		pane.onConfigurationChanged(change('explorer.decorations'));

		assert.deepStrictEqual(treeCalls, ['rerender']);
	});

	test('re-renders the inline actions of items entering or leaving a multi-selection', async () => {
		const { pane, results, treeCalls, setSelection } = createPane();
		await addPageableProvider(pane, results);
		const [first, second, third] = ['B|1', 'B|2', 'B|3'].map((handle): TimelineItem => ({ source: 'B', handle, label: handle, timestamp: 1 }));
		const record = (selection: TimelineItem[]) => {
			treeCalls.length = 0;
			setSelection(selection);
			pane.onSelectionChanged();
			return [...treeCalls];
		};

		assert.deepStrictEqual({
			single: record([first]),
			multiple: record([first, second]),
			extended: record([first, second, third]),
			single2: record([third]),
		}, {
			single: [],
			multiple: ['rerender B|1', 'rerender B|2'],
			extended: ['rerender B|1', 'rerender B|2', 'rerender B|3'],
			single2: ['rerender B|1', 'rerender B|2', 'rerender B|3'],
		});
	});

	test('inline and context menus of an item get the same selection context', () => {
		const overlays: Record<string, unknown>[] = [];
		const commands = store.add(new TimelinePaneCommands(
			upcastPartial<TimelinePane>({ id: 'timeline' }),
			upcastPartial<ITimelineService>({ onDidChangeProviders: Event.None, getSources: () => [] }),
			upcastPartial<IStorageService>({ get: () => '[]' }),
			upcastPartial<IContextKeyService>({ createOverlay: overlay => { overlays.push(Object.fromEntries(overlay)); return upcastPartial<IContextKeyService>({}); } }),
			upcastPartial<IMenuService>({ getMenuActions: () => [] }),
		));
		const item = (handle: string, resourceUri?: URI): TimelineItem => ({ source: 'B', handle, label: handle, timestamp: 1, contextValue: 'commit', resourceUri });
		const selection = [item('B|1', uri), item('B|2', uri)];

		commands.getItemActions(selection[0], selection);
		commands.getItemContextActions(selection[0], selection);
		commands.getItemActions(item('B|3'), undefined);

		const multiSelected = { view: 'timeline', timelineItem: 'commit', listMultiSelection: true, listDoubleSelection: true, timelineCanCompareSelection: true };
		assert.deepStrictEqual(overlays, [
			multiSelected,
			multiSelected,
			{ view: 'timeline', timelineItem: 'commit', listMultiSelection: false, listDoubleSelection: false, timelineCanCompareSelection: false },
		]);
	});

	test('runs commands with the selected items of the provider of the item', async () => {
		const item = (source: string, handle: string): TimelineItem => ({
			source, handle, registrationId: `registration-${source}`, id: handle, label: handle, timestamp: 1,
			description: 'revision', tooltip: 'revision details', contextValue: 'change', resourceUri: uri,
			icon: uri, iconDark: uri, singleIcon: true, accessibilityInformation: { label: handle, role: 'treeitem' },
			command: { id: 'private.command', title: 'Open', arguments: ['private argument'] }, relativeTime: 'now',
		});
		const [first, second, other, unselected] = [item('A', 'first'), item('A', 'second'), item('B', 'other'), item('A', 'unselected')];
		const calls: unknown[][] = [];
		const action = toAction({ id: 'test', label: 'Test', run: (...args: unknown[]) => { calls.push(args); } });
		const expectedContext = (handle: string, target: URI | undefined) => ({
			$mid: MarshalledId.TimelineActionContext, handle, source: 'A', uri: target, registrationId: 'registration-A',
			item: {
				id: handle, label: handle, timestamp: 1, description: 'revision', tooltip: 'revision details',
				contextValue: 'change', resourceUri: uri, icon: uri, iconDark: undefined, themeIcon: undefined,
				accessibilityInformation: { label: handle, role: 'treeitem' },
			},
		});

		let selection: TimelineItem[] = [first, second, other];
		const runner = store.add(new TimelineActionRunner(() => selection));
		await runner.run(action, { uri, item: first });
		await runner.run(action, { uri, item: unselected });
		await runner.run(action, { uri: undefined, item: first });
		selection = [first];
		await runner.run(action, { uri, item: first });

		assert.deepStrictEqual(calls, [
			[expectedContext('first', uri), uri, 'A', [expectedContext('first', uri), expectedContext('second', uri)]],
			[expectedContext('unselected', uri), uri, 'A', undefined],
			[expectedContext('first', undefined), undefined, 'A', [expectedContext('first', undefined), expectedContext('second', undefined)]],
			[expectedContext('first', uri), uri, 'A', undefined],
		]);
	});
});

suite('TimelineTreeRenderer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const resource = URI.file('/folder/derived.txt');

	function createRenderer() {
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({ explorer: { decorations: { colors: true, badges: true } } }),
		}, store);
		const themeService = new TestThemeService(undefined, { hasFileIcons: true, hasFolderIcons: true, hidesExplorerArrows: false });
		instantiationService.stub(IThemeService, themeService);
		instantiationService.stub(IDecorationsService, new class extends TestDecorationsService {
			override getDecoration(uri: URI): IDecoration | undefined {
				return isEqual(uri, resource) ? { tooltip: 'Modified', strikethrough: false, labelClassName: 'test-decoration', badgeClassName: 'test-badge', iconClassName: 'test-icon', isTextBadge: true, dispose: () => { } } : undefined;
			}
		});
		instantiationService.stub(ITimelineService, upcastPartial<ITimelineService>({ editable: undefined }));
		const labels = store.add(instantiationService.createInstance(ResourceLabels, DEFAULT_LABELS_CONTAINER));
		const commands = upcastPartial<TimelinePaneCommands>({ getItemActions: () => [] });
		const renderer = store.add(instantiationService.createInstance(TimelineTreeRenderer, commands, labels, null, document.createElement('div'), () => []));
		return { renderer, themeService };
	}

	function render(renderer: TimelineTreeRenderer, item: Partial<TimelineItem>) {
		const template = renderer.renderTemplate(document.createElement('div'));
		const node = upcastPartial<ITreeNode<TimelineItem, FuzzyScore>>({ element: { source: 'B', handle: 'B|1', timestamp: 1, ...item } });
		renderer.renderElement(node, 0, template);
		const label = template.resourceLabel.element;
		const result = {
			label: label.querySelector('.monaco-icon-name-container')?.textContent,
			icon: template.icon.className,
			fileIcon: label.classList.contains('file-icon'),
			decoration: label.classList.contains('test-decoration'),
		};
		renderer.disposeElement(node, 0, template);
		renderer.disposeTemplate(template);
		return result;
	}

	test('derives the label, icon and decorations of items without a label from their resource', () => {
		const { renderer, themeService } = createRenderer();
		const rendered = {
			label: render(renderer, { label: 'Commit', resourceUri: resource }),
			labelWithIcon: render(renderer, { label: '$(check) Commit' }),
			derived: render(renderer, { resourceUri: resource }),
			derivedWithIconSyntax: render(renderer, { resourceUri: URI.file('/folder/$(check).txt') }),
			derivedWithIcon: render(renderer, { resourceUri: resource, themeIcon: { id: 'git-commit' } }),
			derivedWithFileIcon: render(renderer, { resourceUri: resource, themeIcon: { id: 'file' } }),
			empty: render(renderer, {}),
		};
		themeService.setFileIconTheme({ hasFileIcons: false, hasFolderIcons: false, hidesExplorerArrows: false });

		assert.deepStrictEqual({ ...rendered, derivedWithoutFileIconTheme: render(renderer, { resourceUri: resource }) }, {
			label: { label: 'Commit', icon: 'custom-view-tree-node-item-icon', fileIcon: false, decoration: false },
			labelWithIcon: { label: ' Commit', icon: 'custom-view-tree-node-item-icon', fileIcon: false, decoration: false },
			derived: { label: 'derived.txt', icon: '', fileIcon: true, decoration: true },
			derivedWithIconSyntax: { label: '$(check).txt', icon: '', fileIcon: true, decoration: false },
			derivedWithIcon: { label: 'derived.txt', icon: 'custom-view-tree-node-item-icon codicon codicon-git-commit', fileIcon: false, decoration: true },
			derivedWithFileIcon: { label: 'derived.txt', icon: '', fileIcon: true, decoration: true },
			empty: { label: '', icon: 'custom-view-tree-node-item-icon', fileIcon: false, decoration: false },
			derivedWithoutFileIconTheme: { label: 'derived.txt', icon: 'custom-view-tree-node-item-icon', fileIcon: true, decoration: true },
		});
	});

	test('navigates by keyboard with the label derived from the resource', () => {
		const provider = new TimelineKeyboardNavigationLabelProvider();
		const labelOf = (item: Partial<TimelineItem>) => provider.getKeyboardNavigationLabel({ source: 'B', handle: 'B|1', timestamp: 1, ...item }).toString();

		assert.deepStrictEqual(
			[labelOf({ label: 'Commit', resourceUri: resource }), labelOf({ resourceUri: resource }), labelOf({ label: '', resourceUri: resource }), labelOf({})],
			['Commit', 'derived.txt', 'derived.txt', '']
		);
	});
});
