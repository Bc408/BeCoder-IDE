/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import * as Platform from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationResolverService } from '../../../../services/configurationResolver/common/configurationResolver.js';
import { IOutputService } from '../../../../services/output/common/output.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { RunAutomaticTasks } from '../../browser/runAutomaticTasks.js';
import { TaskService } from '../../browser/taskService.js';
import { ITaskService, IWorkspaceFolderTaskResult } from '../../common/taskService.js';
import { ITaskSystemInfo } from '../../common/taskSystem.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestWorkspaceTrustManagementService } from '../../../../test/common/workbenchTestServices.js';
import { ContributedTask, RunOnOptions, Task, TaskScope, TaskSourceKind } from '../../common/tasks.js';

class TestTaskService extends TaskService {
	get whenTaskSystemReady(): Promise<void> {
		return this._whenTaskSystemReady;
	}

	removeTaskSystem(key: string): void {
		this._taskSystemInfos.delete(key);
		const emitter = Reflect.get(this, '_onDidChangeTaskSystemInfo') as Emitter<void>;
		emitter.fire();
	}
}

suite('Task system readiness', function () {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let commandsBeforeTest: ReturnType<typeof CommandsRegistry.getCommands>;
	setup(() => commandsBeforeTest = CommandsRegistry.getCommands());
	teardown(() => {
		sinon.restore();
		const commands = CommandsRegistry.getCommands();
		assert.strictEqual(commands.size, commandsBeforeTest.size);
		for (const [id, command] of commandsBeforeTest) {
			assert.strictEqual(commands.get(id), command, id);
		}
	});

	function createTaskService() {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IOutputService, { getChannel: () => undefined });
		instantiationService.stub(IConfigurationResolverService, { contributeVariable: () => { } });
		instantiationService.stub(ITerminalService, { whenConnected: Promise.resolve(), instances: [] });
		const registerCommand = sinon.spy(CommandsRegistry, 'registerCommand');
		let taskService: TestTaskService;
		try {
			taskService = store.add(instantiationService.createInstance(TestTaskService));
		} finally {
			for (const call of registerCommand.getCalls()) {
				store.add(call.returnValue);
			}
			registerCommand.restore();
		}
		taskService.registerSupportedExecutions(true, true, true);
		instantiationService.stub(ITaskService, taskService);
		return { taskService, instantiationService };
	}

	function taskSystemInfo(platform: Platform.Platform): ITaskSystemInfo {
		return {
			platform,
			context: undefined,
			uriProvider: path => URI.file(path),
			resolveVariables: async () => undefined,
			findExecutable: async () => undefined,
		};
	}

	test('local readiness resolves on the first task system registration', async () => {
		const { taskService } = createTaskService();
		taskService.registerTaskSystem(Schemas.file, taskSystemInfo(Platform.Platform.Linux));
		await taskService.whenTaskSystemReady;
		assert.strictEqual(taskService.hasTaskSystemInfo, true);
	});

	for (const preparation of ['discovery', 'permission', 'resolution'] as const) {
		test(`revoking trust invalidates automatic tasks pending ${preparation}, even after trust is restored`, async () => {
			const instantiationService = workbenchInstantiationService(undefined, store);
			const trust = store.add(new TestWorkspaceTrustManagementService());
			instantiationService.stub(IWorkspaceTrustManagementService, trust);
			const configurationService = instantiationService.get(IConfigurationService);
			sinon.stub(configurationService, 'inspect').returns({ value: 'on', userValue: 'on' });
			sinon.stub(configurationService, 'getValue').returns(preparation === 'permission' ? 'off' : 'on');
			const pending = new DeferredPromise<void>();
			const entered = new DeferredPromise<void>();
			const pause = async () => {
				await entered.complete();
				await pending.p;
			};
			const launches: Task[] = [];
			instantiationService.stub(ITaskService, new class extends mock<ITaskService>() {
				override readonly isReconnected = true;
				override readonly hasTaskSystemInfo = true;
				override readonly onDidChangeTaskSystemInfo = Event.None;
				override async getWorkspaceTasks() {
					if (preparation === 'discovery') {
						await pause();
					}
					return new Map<string, IWorkspaceFolderTaskResult>();
				}
				override async run(task: Task | undefined) {
					if (task) {
						launches.push(task);
					}
					return { exitCode: 0 };
				}
			});
			const task = new ContributedTask('automatic', {
				kind: TaskSourceKind.Extension, label: 'test', extension: 'test', scope: TaskScope.Workspace, workspaceFolder: undefined
			}, 'automatic', 'test', { type: 'test', _key: 'automatic' }, {}, false, { runOn: RunOnOptions.folderOpen }, {});
			sinon.stub(RunAutomaticTasks.prototype, '_findAutoTasks' as keyof RunAutomaticTasks).value(() => ({
				tasks: preparation === 'resolution' ? [pause().then(() => task)] : [task],
				taskNames: [task._label],
				locations: new Map()
			}));
			sinon.stub(RunAutomaticTasks.prototype, '_showPrompt' as keyof RunAutomaticTasks).value(async () => {
				await pause();
				return true;
			});
			store.add(instantiationService.createInstance(RunAutomaticTasks));
			await entered.p;
			await trust.setWorkspaceTrust(false);
			await trust.setWorkspaceTrust(true);
			await pending.complete();
			await timeout(0);
			assert.deepStrictEqual(launches, []);
		});
	}

	for (const reason of ['timeout', 'dispose', 'trust'] as const) {
		test(`B2: releases the pending automatic task configuration listener on ${reason}`, async () => {
			const instantiationService = workbenchInstantiationService(undefined, store);
			const trust = store.add(new TestWorkspaceTrustManagementService());
			instantiationService.stub(IWorkspaceTrustManagementService, trust);
			const configuration = instantiationService.get(IConfigurationService);
			sinon.stub(configuration, 'inspect').returns({ value: 'on', userValue: 'on' });
			const changed = store.add(new Emitter<void>());
			let discoveries = 0;
			instantiationService.stub(ITaskService, new class extends mock<ITaskService>() {
				override readonly isReconnected = true;
				override readonly hasTaskSystemInfo = true;
				override readonly onDidChangeTaskConfig = changed.event;
				override async getWorkspaceTasks() {
					discoveries++;
					return new Map<string, IWorkspaceFolderTaskResult>();
				}
			});
			const clock = sinon.useFakeTimers();
			try {
				const automatic = store.add(instantiationService.createInstance(RunAutomaticTasks));
				await clock.tickAsync(0);
				assert.strictEqual(changed.hasListeners(), true);
				if (reason === 'dispose') {
					automatic.dispose();
				} else if (reason === 'trust') {
					await trust.setWorkspaceTrust(false);
					await trust.setWorkspaceTrust(true);
				} else {
					await clock.tickAsync(10000);
				}
				assert.strictEqual(changed.hasListeners(), false);
				changed.fire();
				await clock.tickAsync(10000);
				assert.strictEqual(discoveries, 1);
			} finally {
				clock.restore();
			}
		});
	}

	for (const readinessBeforeDisposal of ['waiting', 'ready', 'lost'] as const) {
		test(`disposing automatic tasks stops pending readiness work (readiness before disposal: ${readinessBeforeDisposal})`, async () => {
			const { taskService, instantiationService } = createTaskService();
			await timeout(0);
			const workspaceTasks = new DeferredPromise<Map<string, IWorkspaceFolderTaskResult>>();
			const getWorkspaceTasks = sinon.stub(taskService, 'getWorkspaceTasks').returns(workspaceTasks.p);
			const onDidChangeTaskSystemInfo = taskService.onDidChangeTaskSystemInfo;
			let eventListeners = 0;
			sinon.stub(taskService, 'onDidChangeTaskSystemInfo').value((listener: () => void) => {
				eventListeners++;
				const registration = onDidChangeTaskSystemInfo(listener);
				return toDisposable(() => {
					eventListeners--;
					registration.dispose();
				});
			});
			const automaticTasks = store.add(instantiationService.createInstance(RunAutomaticTasks));
			assert.strictEqual(eventListeners, 1);
			if (readinessBeforeDisposal !== 'waiting') {
				taskService.registerTaskSystem(Schemas.file, taskSystemInfo(Platform.Platform.Windows));
				if (readinessBeforeDisposal === 'lost') {
					taskService.removeTaskSystem(Schemas.file);
				}
			}
			automaticTasks.dispose();
			await timeout(0);
			assert.deepStrictEqual({ eventListeners, discoveryCalls: getWorkspaceTasks.callCount }, { eventListeners: 0, discoveryCalls: 0 });
		});
	}

});
