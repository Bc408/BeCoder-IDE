/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Action, toAction } from '../../../base/common/actions.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { IAccessibleViewService } from '../../../platform/accessibility/browser/accessibleView.js';
import { ICommandService } from '../../../platform/commands/common/commands.js';
import { IListService, WorkbenchList } from '../../../platform/list/browser/listService.js';
import { INotification, Severity } from '../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../platform/opener/common/opener.js';
import { NotificationAccessibleView } from '../../browser/parts/notifications/notificationAccessibleView.js';
import { INotificationViewItem, NotificationsModel } from '../../common/notifications.js';
import { workbenchInstantiationService } from './workbenchTestServices.js';

suite('NotificationAccessibleView', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setupNotification(notifications: INotification[] = [{ severity: Severity.Info, message: 'Synthetic notification' }]) {
		const container = document.createElement('div');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		const instantiationService = workbenchInstantiationService(undefined, store);
		const model = store.add(new NotificationsModel());
		const handles = [...notifications].reverse().map(notification => {
			const handle = model.addNotification(notification);
			store.add(toDisposable(() => handle.close()));
			return handle;
		}).reverse();
		const list = store.add(instantiationService.createInstance(
			WorkbenchList<INotificationViewItem>,
			'NotificationAccessibleView',
			container,
			{ getHeight: () => 22, getTemplateId: () => 'notification' },
			[{
				templateId: 'notification',
				renderTemplate: () => container,
				renderElement: () => { },
				disposeTemplate: () => { }
			}],
			{ accessibilityProvider: { getAriaLabel: item => item.message.raw, getWidgetAriaLabel: () => 'Notifications' } }
		));
		list.splice(0, 0, model.notifications);
		list.setFocus([0]);
		instantiationService.stub(IListService, { lastFocusedList: list });
		let nextCalls = 0;
		instantiationService.stub(IAccessibleViewService, { next: () => nextCalls++ });
		const opened: { uri: string; options: Parameters<IOpenerService['open']>[1] }[] = [];
		instantiationService.stub(IOpenerService, {
			open: async (uri, options) => {
				opened.push({ uri: uri.toString(), options });
				return true;
			},
		});
		instantiationService.stub(ICommandService, {
			executeCommand: async () => {
				list.setFocus([0]);
				return undefined;
			}
		});
		const implementation = new NotificationAccessibleView();
		return {
			handle: handles[0],
			handles,
			opened,
			getNextCalls: () => nextCalls,
			createProvider: () => {
				const provider = instantiationService.invokeFunction(accessor => implementation.getProvider(accessor));
				assert.ok(provider);
				store.add(provider);
				const onOpenDisposable = provider.onOpen?.();
				assert.ok(onOpenDisposable);
				return { provider, showing: store.add(onOpenDisposable) };
			}
		};
	}

	test('updates link actions and removes them when the message becomes plain text', async () => {
		const notification = setupNotification([{ severity: Severity.Info, message: '[Details](command:first)' }]);
		const { provider, showing } = notification.createProvider();
		let changes = 0;
		store.add(provider.onDidChangeContent!(() => changes++));

		notification.handle.updateMessage('[Details](command:second)');
		await provider.actions!.find(action => action.id.startsWith('notification.link.'))!.run();
		notification.handle.updateMessage('Details');
		const plainLinks = provider.actions!.filter(action => action.id.startsWith('notification.link.'));
		showing.dispose();
		notification.handle.updateMessage('Update after closing the view');

		assert.deepStrictEqual({ opened: notification.opened, plainLinks, changes }, {
			opened: [{ uri: 'command:second', options: { allowCommands: true } }],
			plainLinks: [],
			changes: 2,
		});
	});

	test('keeps navigation actions and close listeners with the currently displayed notification', async () => {
		const notification = setupNotification([
			{ severity: Severity.Info, message: '[First](command:first)' },
			{ severity: Severity.Info, message: '[Second](command:second)' },
		]);
		const { provider } = notification.createProvider();
		const secondContent = provider.provideNextContent!();
		const secondLink = provider.actions!.find(action => action.id.startsWith('notification.link.'))!;
		await secondLink.run();
		const firstContent = provider.providePreviousContent!();
		const firstLink = provider.actions!.find(action => action.id.startsWith('notification.link.'))!;
		await firstLink.run();
		notification.handles[1].close();
		const nextCallsAfterOtherCloses = notification.getNextCalls();
		notification.handles[0].close();

		assert.deepStrictEqual({
			secondContent: secondContent?.includes('Second'),
			firstContent: firstContent?.includes('First'),
			labels: [secondLink.label, firstLink.label],
			opened: notification.opened,
			nextCallsAfterOtherCloses,
			nextCalls: notification.getNextCalls(),
		}, {
			secondContent: true,
			firstContent: true,
			labels: ['Second', 'First'],
			opened: [{ uri: 'command:second', options: { allowCommands: true } }, { uri: 'command:first', options: { allowCommands: true } }],
			nextCallsAfterOtherCloses: 0,
			nextCalls: 1,
		});
	});

	test('respects enabled changes and does not clear active progress', async () => {
		let calls = 0;
		const action = store.add(new Action('cancel', 'Cancel', undefined, true, () => calls++));
		const notification = setupNotification([{ severity: Severity.Info, message: 'Working', actions: { primary: [action] } }]);
		const { provider } = notification.createProvider();
		const primary = () => provider.actions!.find(candidate => candidate.id === action.id)!;
		const canClear = () => provider.actions!.some(candidate => candidate.id === 'clearNotification');
		const progress = notification.handle.progress;
		progress.infinite();
		assert.strictEqual(canClear(), false);
		action.enabled = false;
		assert.strictEqual(primary().enabled, false);
		await primary().run();
		assert.deepStrictEqual([calls, notification.getNextCalls()], [0, 0]);
		progress.done();
		assert.strictEqual(canClear(), true);
		action.enabled = true;
		await primary().run();
		assert.deepStrictEqual([calls, notification.getNextCalls()], [1, 1]);
	});

	test('does not mutate existing actions when reopening or updating the accessible view', async () => {
		let calls = 0;
		const action = toAction({ id: 'original', label: 'Original Action', run: () => calls++ });
		const originalRun = action.run;
		const notification = setupNotification([{ severity: Severity.Info, message: 'Message', actions: { primary: [action] } }]);
		notification.createProvider().showing.dispose();
		const { provider } = notification.createProvider();
		notification.handle.updateMessage('[Help](https://example.com)');
		await provider.actions!.find(candidate => candidate.id === action.id)!.run();

		assert.deepStrictEqual({
			calls,
			originalRunPreserved: action.run === originalRun,
			originalClass: action.class,
			nextCalls: notification.getNextCalls(),
		}, {
			calls: 1,
			originalRunPreserved: true,
			originalClass: undefined,
			nextCalls: 1,
		});
	});
});
