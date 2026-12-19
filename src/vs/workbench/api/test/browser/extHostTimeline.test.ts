/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type * as vscode from 'vscode';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { errorHandler, setUnexpectedErrorHandler } from '../../../../base/common/errors.js';
import { hasKey } from '../../../../base/common/types.js';
import { Emitter } from '../../../../base/common/event.js';
import { URI, UriComponents } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ExtensionIdentifier, IExtensionDescription } from '../../../../platform/extensions/common/extensions.js';
import { CommandsConverter, ExtHostCommands, ArgumentProcessor } from '../../common/extHostCommands.js';
import { MainThreadTimelineShape } from '../../common/extHost.protocol.js';
import { ExtHostTimeline } from '../../common/extHostTimeline.js';
import { MarkdownString, ThemeColor, ThemeIcon, TimelineItem, TimelineTriggerKind as ApiTimelineTriggerKind } from '../../common/extHostTypes.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';
import { createTimelineActionContext, TimelineOptions, TimelineProviderDescriptor, TimelineTriggerKind, WorkspaceTimelineProviderDescriptor } from '../../../contrib/timeline/common/timeline.js';
import { nullExtensionDescription } from '../../../services/extensions/common/extensions.js';
import { MarshalledId } from '../../../../base/common/marshallingIds.js';

suite('ExtHostTimeline', function () {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const uri = URI.parse('file:///timeline.txt');
	const options: TimelineOptions = { cacheResults: true, triggerKind: TimelineTriggerKind.Automatic };
	const converter = new class extends mock<CommandsConverter>() { };
	const providerId = 'test-timeline';
	const providerLabel = 'Test Timeline';

	function createExtension(id: string): IExtensionDescription {
		return { ...nullExtensionDescription, identifier: new ExtensionIdentifier(id) };
	}

	function createTimeline() {
		let argumentProcessor!: ArgumentProcessor;
		const commands = new class extends mock<ExtHostCommands>() {
			override registerArgumentProcessor(processor: ArgumentProcessor): void {
				argumentProcessor = processor;
			}
		};
		const calls: unknown[][] = [];
		const registrations: unknown[][] = [];
		const proxy = new class extends mock<MainThreadTimelineShape>() {
			override async $registerTimelineProvider(provider: TimelineProviderDescriptor, extensionId: string): Promise<void> {
				registrations.push(['timeline', provider, extensionId]);
			}
			override $unregisterTimelineProvider(): void { }
			override async $registerWorkspaceTimelineProvider(provider: WorkspaceTimelineProviderDescriptor, extensionId: string): Promise<void> {
				registrations.push(['workspaceTimeline', provider, extensionId]);
			}
			override $unregisterWorkspaceTimelineProvider(): void { }
			override $emitTimelineChangeEvent(id: string, uris: UriComponents[] | undefined): void {
				calls.push(['change', id, uris?.map(uri => URI.revive(uri).toString())]);
			}
			override $emitWorkspaceTimelineChangeEvent(id: string): void {
				calls.push(['workspaceChange', id]);
			}
		};
		const timeline = new ExtHostTimeline(SingleProxyRPCProtocol(proxy), commands);
		return { timeline, calls, registrations, proxy, processArgument: (arg: unknown, extension: IExtensionDescription | undefined) => argumentProcessor.processArgument(arg, extension) };
	}

	function toContext(handle: string, source: string, uri: URI | undefined) {
		return { $mid: MarshalledId.TimelineActionContext, handle, source, uri };
	}

	test('registers providers with the id and label passed at registration', function () {
		const { timeline, registrations } = createTimeline();
		const extension = createExtension('test.timeline');
		store.add(timeline.registerTimelineProvider(providerId, providerLabel, ['file', 'git'], { provideTimeline: () => undefined }, extension.identifier, converter));
		store.add(timeline.registerWorkspaceTimelineProvider(providerId, providerLabel, { provideWorkspaceTimeline: () => undefined }, extension.identifier, converter));

		assert.deepStrictEqual(registrations, [
			['timeline', { id: providerId, label: providerLabel, scheme: ['file', 'git'] }, 'test.timeline'],
			['workspaceTimeline', { id: providerId, label: providerLabel }, 'test.timeline'],
		]);
	});

	test('disposes cached timeline items with their provider', async function () {
		const { timeline, processArgument } = createTimeline();
		const extension = createExtension('test.timeline');
		const item = new TimelineItem('first item', 1);
		const provider = {
			provideTimeline: () => ({ items: [item] }),
		};
		const registration = store.add(timeline.registerTimelineProvider(providerId, providerLabel, 'file', provider, extension.identifier, converter));
		const result = await timeline.$getTimeline(providerId, uri, options, CancellationToken.None);
		assert.ok(result);
		const context = createTimelineActionContext(result.items[0], uri);
		assert.strictEqual(processArgument(context, extension), item);

		registration.dispose();
		const replacement = store.add(timeline.registerTimelineProvider(providerId, providerLabel, 'file', provider, extension.identifier, converter));
		assert.strictEqual(processArgument(context, extension), undefined);
		replacement.dispose();
	});

	test('rejected host registration releases the id and its listener without unregistering the winner', async () => {
		const { timeline, calls, proxy } = createTimeline();
		const extension = createExtension('test.owner');
		const changed = store.add(new Emitter<vscode.Uri | undefined>());
		const conflict = new Error('Registration conflict');
		const reported = new DeferredPromise<Error>();
		const previous = errorHandler.getUnexpectedErrorHandler();
		let unregisters = 0;
		proxy.$registerTimelineProvider = async () => { throw conflict; };
		proxy.$unregisterTimelineProvider = () => { unregisters++; };
		const register = () => store.add(timeline.registerTimelineProvider(providerId, providerLabel, 'file', { onDidChangeTimeline: changed.event, provideTimeline: () => undefined }, extension.identifier, converter));
		setUnexpectedErrorHandler(error => reported.complete(error));
		try {
			const failed = register();
			assert.strictEqual(await reported.p, conflict);
			changed.fire(uri);
			proxy.$registerTimelineProvider = async () => { };
			const retry = register();
			failed.dispose();
			changed.fire(uri);
			assert.deepStrictEqual({ calls, unregisters }, { calls: [['change', providerId, ['file:///timeline.txt']]], unregisters: 0 });
			retry.dispose();
			assert.strictEqual(unregisters, 1);
		} finally {
			setUnexpectedErrorHandler(previous);
		}
	});

	test('does not cache an in-flight timeline result after provider disposal', async function () {
		const { timeline, processArgument } = createTimeline();
		const extension = createExtension('test.timeline');
		const deferredResult = new DeferredPromise<{ items: TimelineItem[] }>();
		const provider = {
			provideTimeline: () => deferredResult.p,
		};
		const registration = store.add(timeline.registerTimelineProvider(providerId, providerLabel, 'file', provider, extension.identifier, converter));
		const resultPromise = timeline.$getTimeline(providerId, uri, options, CancellationToken.None);

		registration.dispose();
		const replacement = store.add(timeline.registerTimelineProvider(providerId, providerLabel, 'file', {
			...provider,
			provideTimeline: () => ({ items: [] }),
		}, extension.identifier, converter));
		deferredResult.complete({ items: [new TimelineItem('stale item', 1)] });

		assert.strictEqual(await resultPromise, undefined);
		assert.strictEqual(processArgument(toContext(`${providerId}|1`, providerId, uri), extension), undefined);
		replacement.dispose();
	});

	test('never returns or caches a cancelled workspace timeline', async function () {
		const { timeline, processArgument } = createTimeline();
		const extension = createExtension('test.timeline');
		const token = store.add(new CancellationTokenSource());
		const deferred = new DeferredPromise<vscode.Timeline>();
		store.add(timeline.registerWorkspaceTimelineProvider(providerId, providerLabel, {
			provideWorkspaceTimeline: (options, actualToken) => {
				assert.strictEqual(actualToken, token.token);
				assert.deepStrictEqual(options, { cursor: 'page', limit: 5, triggerKind: ApiTimelineTriggerKind.Automatic });
				return deferred.p;
			},
		}, extension.identifier, converter));
		const request = timeline.$getTimeline(providerId, undefined, { ...options, cursor: 'page', limit: 5 }, token.token);
		token.cancel();
		await deferred.complete({ items: [new TimelineItem('stale', 1)] });
		assert.strictEqual(await request, undefined);
		assert.strictEqual(processArgument(toContext(`${providerId}|1`, providerId, undefined), extension), undefined);
	});

	test('passes the original items to the providing extension and read-only copies to other extensions', async function () {
		const { timeline, processArgument } = createTimeline();
		const owner = createExtension('test.owner');
		const first: vscode.TimelineItem = new TimelineItem('first item', 2);
		first.id = 'first';
		first.description = 'description';
		first.contextValue = 'commit';
		first.resourceUri = URI.parse('git:/timeline.txt?first');
		first.command = { title: 'Open', command: 'test.open', arguments: [{ private: true }] };
		const second: vscode.TimelineItem = new TimelineItem('second item', 1);
		second.id = 'second';
		const provider = { provideTimeline: () => ({ items: [first, second] }) };
		const toInternal = new class extends mock<CommandsConverter>() {
			override toInternal(command: vscode.Command) {
				return { id: command.command, title: command.title };
			}
		};
		const registration = store.add(timeline.registerTimelineProvider(providerId, providerLabel, 'file', provider, owner.identifier, toInternal));
		const result = await timeline.$getTimeline(providerId, uri, options, CancellationToken.None);
		const [firstContext, secondContext] = result!.items.map(item => createTimelineActionContext(item, uri));

		const copy = processArgument(firstContext, createExtension('test.other')) as vscode.TimelineItem;
		const copies = processArgument([firstContext, secondContext], createExtension('test.other')) as vscode.TimelineItem[];
		assert.deepStrictEqual({
			owner: processArgument(firstContext, owner) === first,
			ownerSelection: (processArgument([firstContext, secondContext], owner) as vscode.TimelineItem[]).every((item, index) => item === [first, second][index]),
			copy: { ...copy },
			copyIsFrozen: Object.isFrozen(copy) && copy !== first,
			copies: copies.map(item => item.label),
			withoutExtension: processArgument(firstContext, undefined),
			selectionWithoutExtension: processArgument([firstContext, secondContext], undefined),
		}, {
			owner: true,
			ownerSelection: true,
			copy: {
				label: 'first item',
				timestamp: 2,
				id: 'first',
				iconPath: undefined,
				description: 'description',
				tooltip: undefined,
				resourceUri: first.resourceUri,
				contextValue: 'commit',
				accessibilityInformation: undefined,
			},
			copyIsFrozen: true,
			copies: ['first item', 'second item'],
			withoutExtension: undefined,
			selectionWithoutExtension: undefined,
		});
		registration.dispose();
	});

	for (const workspace of [false, true]) {
		test(`other hosts receive public single and selected ${workspace ? 'workspace' : 'resource'} items`, async () => {
			const firstHost = createTimeline();
			const secondHost = createTimeline();
			const provider = workspace ? secondHost : firstHost;
			const consumer = workspace ? firstHost : secondHost;
			const owner = createExtension('test.owner');
			const other = createExtension('test.consumer');
			const target = workspace ? undefined : uri;
			const first: vscode.TimelineItem = new TimelineItem(URI.parse('history:/first?rev=2'), 2);
			first.id = 'first';
			first.description = 'description';
			first.contextValue = 'revision';
			first.accessibilityInformation = { label: 'entry' };
			first.iconPath = new ThemeIcon('history', new ThemeColor('color'));
			const tooltip = new MarkdownString('details', true);
			tooltip.baseUri = URI.parse('file:///repo');
			first.tooltip = tooltip;
			const second: vscode.TimelineItem = new TimelineItem('second', 1);
			second.iconPath = { light: URI.parse('file:///light'), dark: URI.parse('file:///dark') };
			const provide = () => ({ items: [first, second] });
			store.add(workspace
				? provider.timeline.registerWorkspaceTimelineProvider(providerId, providerLabel, { provideWorkspaceTimeline: provide }, owner.identifier, converter)
				: provider.timeline.registerTimelineProvider(providerId, providerLabel, 'file', { provideTimeline: provide }, owner.identifier, converter));
			const result = await provider.timeline.$getTimeline(providerId, target, options, CancellationToken.None);
			const contexts = result!.items.map(item => createTimelineActionContext(item, target));
			const wire = JSON.stringify(contexts);
			const single = consumer.processArgument(JSON.parse(wire)[0], other) as vscode.TimelineItem;
			const selection = consumer.processArgument(JSON.parse(wire), other) as vscode.TimelineItem[];
			assert.strictEqual(provider.processArgument(JSON.parse(wire)[0], owner), first);
			assert.ok(single instanceof TimelineItem && Object.isFrozen(single));
			assert.deepStrictEqual([single.label, single.timestamp, single.id, single.description, single.contextValue, single.accessibilityInformation?.label, single.resourceUri?.toString(true)], [undefined, 2, 'first', 'description', 'revision', 'entry', 'history:/first?rev=2']);
			assert.ok(single.iconPath instanceof ThemeIcon && single.iconPath.color?.id === 'color');
			assert.ok(single.tooltip instanceof MarkdownString && single.tooltip.baseUri?.path === '/repo' && single.tooltip.value === 'details');
			assert.deepStrictEqual(selection.map(item => [item.label, item.timestamp, Object.isFrozen(item)]), [[undefined, 2, true], ['second', 1, true]]);
			assert.ok(selection[1].iconPath && hasKey(selection[1].iconPath, { dark: true }) && selection[1].iconPath.dark.path === '/dark');
		});
	}

	test('a single icon URI remains distinct from a light/dark pair using the same URI', async () => {
		const host = createTimeline();
		const consumer = createTimeline();
		const single: vscode.TimelineItem = new TimelineItem('single', 2);
		const pair: vscode.TimelineItem = new TimelineItem('pair', 1);
		single.iconPath = uri;
		pair.iconPath = { light: uri, dark: uri };
		store.add(host.timeline.registerTimelineProvider(providerId, providerLabel, 'file', { provideTimeline: () => ({ items: [single, pair] }) }, createExtension('test.owner').identifier, converter));
		const result = await host.timeline.$getTimeline(providerId, uri, options, CancellationToken.None);
		const wire = JSON.stringify(result!.items.map(item => createTimelineActionContext(item, uri)));
		const copies = consumer.processArgument(JSON.parse(wire), createExtension('test.other')) as vscode.TimelineItem[];
		assert.ok(URI.isUri(copies[0].iconPath));
		assert.ok(copies[1].iconPath && hasKey(copies[1].iconPath, { dark: true }) && URI.isUri(copies[1].iconPath.dark));
	});

	test('built-in menu snapshots omit private fields and commands', () => {
		const { processArgument } = createTimeline();
		const item = { handle: 'saved', source: 'timeline.localHistory', label: 'Save', timestamp: 1, privateValue: 'hidden', command: { id: 'open', title: 'Open', arguments: ['secret'] }, relativeTime: 'now' };
		const wire = JSON.stringify(createTimelineActionContext(item, uri));
		assert.doesNotMatch(wire, /secret|hidden|relativeTime|command/);
		const copy = processArgument(JSON.parse(wire), createExtension('consumer')) as vscode.TimelineItem;
		assert.ok(copy instanceof TimelineItem && Object.isFrozen(copy));
		assert.strictEqual(copy.label, 'Save');
		assert.strictEqual(copy.command, undefined);
	});

	test('passes items created from a resource without a label', async function () {
		const { timeline, processArgument } = createTimeline();
		const resourceUri = URI.parse('git:/timeline.txt?ref');
		const item: vscode.TimelineItem = new TimelineItem(resourceUri, 1);
		const registration = store.add(timeline.registerTimelineProvider(providerId, providerLabel, 'file', { provideTimeline: () => ({ items: [item] }) }, createExtension('test.owner').identifier, converter));
		const result = await timeline.$getTimeline(providerId, uri, options, CancellationToken.None);
		const copy = processArgument(createTimelineActionContext(result!.items[0], uri), createExtension('test.other')) as vscode.TimelineItem;

		assert.deepStrictEqual({
			item: { label: item.label, resourceUri: item.resourceUri?.toString() },
			converted: { label: result!.items[0].label, resourceUri: result!.items[0].resourceUri?.toString() },
			copy: { label: copy.label, resourceUri: copy.resourceUri?.toString() },
		}, {
			item: { label: undefined, resourceUri: 'git:/timeline.txt?ref' },
			converted: { label: undefined, resourceUri: 'git:/timeline.txt?ref' },
			copy: { label: undefined, resourceUri: 'git:/timeline.txt?ref' },
		});
		registration.dispose();
	});

	test('changing a copy for another extension does not change the original item', async function () {
		const { timeline, processArgument } = createTimeline();
		const owner = createExtension('test.owner');
		const item: vscode.TimelineItem = new TimelineItem('item', 1);
		item.tooltip = new MarkdownString('tooltip');
		item.tooltip.isTrusted = { enabledCommands: ['test.command'] };
		item.accessibilityInformation = { label: 'label' };
		item.iconPath = new ThemeIcon('git-commit', new ThemeColor('color'));
		const registration = store.add(timeline.registerTimelineProvider(providerId, providerLabel, 'file', { provideTimeline: () => ({ items: [item] }) }, owner.identifier, converter));
		const result = await timeline.$getTimeline(providerId, uri, options, CancellationToken.None);

		const copy = processArgument(createTimelineActionContext(result!.items[0], uri), createExtension('test.other')) as vscode.TimelineItem;
		const tryChange = (change: () => void) => { try { change(); } catch { /* frozen */ } };
		tryChange(() => (copy.tooltip as vscode.MarkdownString).appendMarkdown(' changed'));
		tryChange(() => ((copy.tooltip as vscode.MarkdownString).isTrusted as { enabledCommands: string[] }).enabledCommands.push('other.command'));
		tryChange(() => (copy.accessibilityInformation as { label: string }).label = 'changed');
		tryChange(() => ((copy.iconPath as ThemeIcon).color as ThemeColor).id = 'changed');

		const tooltip = item.tooltip as vscode.MarkdownString;
		assert.deepStrictEqual({
			tooltip: tooltip.value,
			isTrusted: tooltip.isTrusted,
			accessibilityInformation: item.accessibilityInformation,
			color: (item.iconPath as ThemeIcon).color?.id,
			copiedTooltip: (copy.tooltip as vscode.MarkdownString).value,
			ownerIsFrozen: Object.isFrozen(item) || Object.isFrozen(item.accessibilityInformation) || Object.isFrozen(item.iconPath),
		}, {
			tooltip: 'tooltip',
			isTrusted: { enabledCommands: ['test.command'] },
			accessibilityInformation: { label: 'label' },
			color: 'color',
			copiedTooltip: 'tooltip changed',
			ownerIsFrozen: false,
		});
		registration.dispose();
	});

	test('requests timelines with public options and forwards change events', async function () {
		const { timeline, calls } = createTimeline();
		const extension = createExtension('test.timeline');
		const requests: vscode.TimelineOptions[] = [];
		const onDidChangeTimeline = store.add(new Emitter<vscode.Uri | vscode.Uri[] | undefined>());
		const provider = {
			onDidChangeTimeline: onDidChangeTimeline.event,
			provideTimeline: (_uri: vscode.Uri, options: vscode.TimelineOptions) => {
				requests.push(options);
				return { items: [new TimelineItem('item', 1)], cursor: 'next' };
			},
		};
		const registration = store.add(timeline.registerTimelineProvider(providerId, providerLabel, 'file', provider, extension.identifier, converter));

		const result = await timeline.$getTimeline(providerId, uri, { cursor: 'start', limit: 10, triggerKind: TimelineTriggerKind.Invoke, cacheResults: true, resetCache: true }, CancellationToken.None);
		onDidChangeTimeline.fire(uri);
		onDidChangeTimeline.fire([uri, URI.parse('file:///other.txt')]);
		onDidChangeTimeline.fire(undefined);

		assert.deepStrictEqual({ requests, cursor: result?.cursor, calls }, {
			requests: [{ cursor: 'start', limit: 10, triggerKind: ApiTimelineTriggerKind.Invoke }],
			cursor: 'next',
			calls: [
				['change', providerId, ['file:///timeline.txt']],
				['change', providerId, ['file:///timeline.txt', 'file:///other.txt']],
				['change', providerId, undefined],
			],
		});
		registration.dispose();
	});

	test('workspace timeline providers share an id only with providers of the same extension', async function () {
		const { timeline, calls, processArgument } = createTimeline();
		const extension = createExtension('test.timeline');
		const item = new TimelineItem('workspace item', 1);
		const onDidChangeWorkspaceTimeline = store.add(new Emitter<void>());
		const workspaceRegistration = store.add(timeline.registerWorkspaceTimelineProvider(providerId, providerLabel, {
			onDidChangeWorkspaceTimeline: onDidChangeWorkspaceTimeline.event,
			provideWorkspaceTimeline: () => ({ items: [item] }),
		}, extension.identifier, converter));
		const fileRegistration = store.add(timeline.registerTimelineProvider(providerId, providerLabel, 'file', { provideTimeline: () => ({ items: [] }) }, extension.identifier, converter));

		const result = await timeline.$getTimeline(providerId, undefined, options, CancellationToken.None);
		onDidChangeWorkspaceTimeline.fire();

		assert.deepStrictEqual({
			workspaceItem: processArgument(createTimelineActionContext(result!.items[0], undefined), extension) === item,
			fileItem: processArgument(createTimelineActionContext(result!.items[0], uri), extension),
			calls,
		}, {
			workspaceItem: true,
			fileItem: undefined,
			calls: [['workspaceChange', providerId]],
		});
		assert.throws(() => timeline.registerWorkspaceTimelineProvider(providerId, providerLabel, { provideWorkspaceTimeline: () => undefined }, extension.identifier, converter));
		fileRegistration.dispose();
		assert.throws(() => timeline.registerTimelineProvider(providerId, providerLabel, 'file', { provideTimeline: () => undefined }, createExtension('test.other').identifier, converter));

		workspaceRegistration.dispose();
	});
});
