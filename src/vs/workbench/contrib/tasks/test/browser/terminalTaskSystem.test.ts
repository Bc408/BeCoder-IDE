/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { importAMDNodeModule } from '../../../../../amdX.js';
import { DeferredPromise, Sequencer, timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { LinkedMap } from '../../../../../base/common/map.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { URI } from '../../../../../base/common/uri.js';
import { WorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { MarkerService } from '../../../../../platform/markers/common/markerService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ITerminalInstance } from '../../../terminal/browser/terminal.js';
import { IShellLaunchConfig, ITerminalLaunchError } from '../../../../../platform/terminal/common/terminal.js';
import { TerminalCapability } from '../../../../../platform/terminal/common/capabilities/capabilities.js';
import { ShellIntegrationAddon } from '../../../../../platform/terminal/common/xterm/shellIntegrationAddon.js';
import { TestXtermLogger } from '../../../../../platform/terminal/test/common/terminalTestHelpers.js';
import { writeP } from '../../../terminal/browser/terminalTestHelpers.js';
import { TestWorkspaceTrustManagementService } from '../../../../test/common/workbenchTestServices.js';
import { TerminalTaskSystem } from '../../browser/terminalTaskSystem.js';
import { assertTaskWorkspaceTrust, ITaskResolver, ITaskSummary } from '../../common/taskSystem.js';
import { ContributedTask, DependsOrder, ITaskEvent, PanelKind, PresentationOptions, RevealKind, RuntimeType, Task, TaskEvent, TaskEventKind, TaskScope, TaskSourceKind } from '../../common/tasks.js';
import { ApplyToKind, FileLocationKind, ProblemMatcher } from '../../common/problemMatcher.js';

suite('TerminalTaskSystem shell integration', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('preserves task working directories in shell integration', async () => {
		const { Terminal } = await importAMDNodeModule<typeof import('@xterm/xterm')>('@xterm/xterm', 'lib/xterm.js');
		const xterm = store.add(new Terminal({ allowProposedApi: true, logger: TestXtermLogger }));
		const integration = store.add(new ShellIntegrationAddon('', true, undefined, undefined, new NullLogService()));
		xterm.loadAddon(integration);

		const unc = String.raw`\\server\share\home\project`;
		const folder = URI.file('/workspace/task;directory');
		const detected = [];
		for (const cwd of [unc, folder]) {
			await writeP(xterm, TerminalTaskSystem.prototype.taskShellIntegrationStartSequence(cwd));
			detected.push(integration.capabilities.get(TerminalCapability.CwdDetection)?.getCwd());
		}
		assert.deepStrictEqual(detected, [unc, folder.fsPath]);
	});
});

suite('TerminalTaskSystem workspace trust', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const folder = new WorkspaceFolder({ uri: URI.file('/workspace'), name: 'workspace', index: 0 });

	function createTask(id: string): ContributedTask {
		return new ContributedTask(id, {
			kind: TaskSourceKind.Extension, label: 'test', extension: 'test', scope: TaskScope.Folder, workspaceFolder: folder
		}, id, 'test', { type: 'test', _key: id }, {
			runtime: RuntimeType.Process, name: 'recorder', presentation: { ...PresentationOptions.defaults, panel: PanelKind.New }
		}, false, {}, {});
	}

	function createReuseFixture(background: boolean) {
		const task = createTask('reuse');
		task.command.presentation!.panel = background ? PanelKind.Shared : PanelKind.Dedicated;
		task.command.presentation!.reveal = RevealKind.Never;
		task.configurationProperties.isBackground = background;
		const matcher: ProblemMatcher = {
			owner: 'test', applyTo: ApplyToKind.allDocuments, fileLocation: FileLocationKind.Relative, filePrefix: '/workspace',
			pattern: { regexp: /^(.*):(\d+): (.*)$/, file: 1, line: 2, message: 3 },
			watching: { activeOnStart: true, beginsPattern: { regexp: /^begin$/ }, endsPattern: { regexp: /^end$/ } }
		};
		const events: TaskEventKind[] = [];
		const exit = store.add(new Emitter<number | ITerminalLaunchError | undefined>());
		const retryExit = store.add(new Emitter<number>());
		const listening = new DeferredPromise<void>();
		const drained = new DeferredPromise<void>();
		const line = store.add(new Emitter<string>({
			onDidAddFirstListener: () => listening.complete(),
			onDidRemoveLastListener: () => drained.complete()
		}));
		const terminal = {
			instanceId: 1, processReady: Promise.resolve(), onExit: exit.event, onLineData: line.event, onDisposed: Event.None,
			scrollToBottom: () => { }, isDisposed: false, reuseTerminal: async (): Promise<ITerminalLaunchError | undefined> => undefined
		};
		const key = task.getMapKey();
		const idle = new LinkedMap<string, string>();
		if (background) {
			idle.set('previous-task', '1');
		}
		const dedicated: Record<string, string> = background ? {} : { [key]: '1' };
		const terminals: Record<string, object> = { '1': { terminal, lastTask: background ? 'previous-task' : key } };
		const system = Object.assign(Object.create(TerminalTaskSystem.prototype), {
			_workspaceTrustManagementService: store.add(new TestWorkspaceTrustManagementService()),
			_activeTasks: {}, _busyTasks: {}, _taskStartTimes: new Map(), _taskDependencies: {}, _taskErrors: {},
			_showTaskLoadErrors: () => { },
			_logService: store.add(new NullLogService()),
			_markerService: store.add(new MarkerService()),
			_modelService: new class extends mock<IModelService>() {
				override readonly onModelAdded = Event.None;
				override readonly onModelRemoved = Event.None;
				override getModels() { return []; }
			},
			_terminalStatusManager: { addTerminal: () => { } },
			_taskProblemMonitor: { addTerminal: () => { } },
			_fireTaskEvent: (event: ITaskEvent) => events.push(event.kind),
			_resolveMatchers: async () => background ? [matcher] : [],
			_resolveOptions: async () => ({}),
			_resolveCommandAndArgs: async () => ({ command: 'recorder', args: [] }),
			_createShellLaunchConfig: async () => ({ type: 'Task' }),
			_executeCommand: (task: Task) => system._executeInTerminal(task, 'command', { values: new Map() }, folder),
			_sameTaskTerminals: dedicated, _idleTaskTerminals: idle, _terminals: terminals,
			_terminalCreationQueue: new Sequencer(),
			_doCreateTerminal: async () => ({ ...terminal, instanceId: 2, shellLaunchConfig: {}, onExit: retryExit.event })
		}) as Pick<TerminalTaskSystem, 'run' | 'terminate' | 'getLastInstance' | 'getBusyTasks'> & {
			_executeInTerminal(task: Task, trigger: string, resolver: { values: Map<string, string> }, folder: WorkspaceFolder): Promise<ITaskSummary>;
		};
		return {
			system, task, events, terminal, terminals, exit, retryExit, line, listening: listening.p, drained: drained.p,
			reusable: () => background ? idle.get(key) : dedicated[key],
			run: (target = task) => system.run(target, { resolve: async () => undefined })
		};
	}

	for (const background of [false, true]) {
		const mode = background ? 'background' : 'foreground';
		for (const failure of ['denied', 'failed after exit', 'threw'] as const) {
			test(`B2: ${mode} reuse ${failure} leaves no running task or listeners and permits immediate retry`, async () => {
				const { system, task, events, terminal, exit, retryExit, line, listening, drained, run } = createReuseFixture(background);
				terminal.reuseTerminal = async () => {
					if (failure === 'threw') {
						throw new Error(failure);
					}
					if (failure === 'failed after exit') {
						exit.fire({ message: failure });
					}
					return { message: failure };
				};
				await assert.rejects(run().promise, { message: failure });
				assert.deepStrictEqual({ events, busy: system.getBusyTasks().length, active: !!system.getLastInstance(task), exit: exit.hasListeners(), line: line.hasListeners() }, {
					events: [TaskEventKind.End], busy: 0, active: false, exit: false, line: false
				});
				const retry = run();
				await listening;
				exit.fire(9);
				assert.strictEqual(system.getLastInstance(task), retry.task);
				assert.strictEqual(retryExit.hasListeners(), true);
				retryExit.fire(0);
				assert.deepStrictEqual(await retry.promise, { exitCode: 0 });
				assert.strictEqual(retryExit.hasListeners(), false);
				await drained;
				assert.strictEqual(line.hasListeners(), false);
			});
		}

		for (const code of [7, 0, undefined]) {
			test(`B2: ${mode} reuse captures only the first exit (${code}) before successful launch returns`, async () => {
				const { system, task, events, terminal, terminals, exit, line, listening, drained, reusable, run } = createReuseFixture(background);
				terminal.reuseTerminal = async () => {
					exit.fire(code);
					exit.fire(99);
					if (code !== 7) {
						terminal.isDisposed = true;
						delete terminals['1'];
					}
					return undefined;
				};
				const result = await run().promise;
				assert.deepStrictEqual(result, { exitCode: code });
				assert.deepStrictEqual(events.filter(kind => [TaskEventKind.Start, TaskEventKind.Active, TaskEventKind.ProcessEnded, TaskEventKind.End].includes(kind)),
					[TaskEventKind.Start, TaskEventKind.Active, TaskEventKind.ProcessEnded, TaskEventKind.End]);
				assert.deepStrictEqual([system.getLastInstance(task), system.getBusyTasks(), exit.hasListeners(), reusable()], [undefined, [], false, code === 7 ? '1' : undefined]);
				assert.strictEqual(line.hasListeners(), false);
				if (code === 7) {
					terminal.reuseTerminal = async () => undefined;
					const next = run();
					await listening;
					assert.strictEqual(exit.hasListeners(), true);
					exit.fire(3);
					assert.deepStrictEqual(await next.promise, { exitCode: 3 });
					assert.strictEqual(exit.hasListeners(), false);
					assert.strictEqual(events.filter(kind => kind === TaskEventKind.End).length, 2);
					await drained;
				}
			});
		}

		test(`B2: ${mode} stop during reuse does not subscribe again after a buffered exit`, async () => {
			const { system, task, terminal, exit, events, reusable, run } = createReuseFixture(background);
			const entered = new DeferredPromise<void>();
			const launch = new DeferredPromise<undefined>();
			terminal.reuseTerminal = async () => {
				await entered.complete();
				return launch.p;
			};
			const execution = run();
			await entered.p;
			assert.deepStrictEqual([events, system.getBusyTasks(), exit.hasListeners()], [[], [], true]);
			const stopped = system.terminate(execution.task);
			exit.fire(0);
			await launch.complete(undefined);
			assert.deepStrictEqual(await execution.promise, { exitCode: 0 });
			assert.deepStrictEqual(await stopped, { success: true, task: execution.task });
			assert.deepStrictEqual([system.getLastInstance(task), system.getBusyTasks(), exit.hasListeners(), reusable()], [undefined, [], false, undefined]);
		});
	}

	test('B2: another task can exit independently while shared terminal reuse awaits launch confirmation', async () => {
		const { system, task, terminal, exit, retryExit, listening, run } = createReuseFixture(true);
		const entered = new DeferredPromise<void>();
		const launch = new DeferredPromise<undefined>();
		terminal.reuseTerminal = async () => {
			await entered.complete();
			return launch.p;
		};
		const first = run();
		await entered.p;
		const other = createTask('other');
		other.configurationProperties.isBackground = true;
		other.command.presentation!.panel = PanelKind.Shared;
		other.command.presentation!.reveal = RevealKind.Never;
		const second = run(other);
		await listening;
		retryExit.fire(2);
		assert.deepStrictEqual(await second.promise, { exitCode: 2 });
		assert.strictEqual(system.getLastInstance(task), first.task);
		assert.deepStrictEqual([exit.hasListeners(), retryExit.hasListeners()], [true, false]);
		exit.fire(5);
		await launch.complete(undefined);
		assert.deepStrictEqual(await first.promise, { exitCode: 5 });
		assert.deepStrictEqual([system.getLastInstance(task), system.getLastInstance(other), system.getBusyTasks(), exit.hasListeners()], [undefined, undefined, [], false]);
	});

	test('B2: a cancelled custom execution settles its early termination only once without releasing a replacement', async () => {
		const trust = store.add(new TestWorkspaceTrustManagementService());
		const task = createTask('custom');
		task.command.runtime = RuntimeType.CustomExecution;
		const events: TaskEventKind[] = [];
		const activeTasks: Record<string, object> = {};
		const system = Object.assign(Object.create(TerminalTaskSystem.prototype), {
			_workspaceTrustManagementService: trust,
			_activeTasks: activeTasks,
			_showTaskLoadErrors: () => { },
			_fireTaskEvent: (event: ITaskEvent) => events.push(event.kind),
			_logService: store.add(new NullLogService()),
			_executeCommand: async () => ({ exitCode: 0 })
		}) as TerminalTaskSystem;
		const run = system.run(task, { resolve: async () => undefined });
		const termination = system.terminate(run.task);
		const repeated = system.terminate(run.task);
		const replacement = { task: task.clone() };
		activeTasks[run.task.getMapKey()] = replacement;
		await trust.setWorkspaceTrust(false);
		await assert.rejects(run.promise, /workspace is no longer trusted/);
		assert.strictEqual(termination, repeated);
		assert.deepStrictEqual(await termination, { success: true, task: run.task });
		assert.deepStrictEqual(events, [TaskEventKind.CustomExecutionAccepted, TaskEventKind.CustomExecutionFinished]);
		assert.strictEqual(activeTasks[task.getMapKey()], replacement);
	});

	test('B2: disposing an old terminal preserves the replacement task and its reusable terminal', () => {
		const task = createTask('replacement');
		const key = task.getMapKey();
		const oldTerminal = { instanceId: 1 };
		const replacement = { instanceId: 2 };
		const active = { terminal: replacement, task };
		const system = Object.assign(Object.create(TerminalTaskSystem.prototype), {
			_activeTasks: { [key]: active },
			_busyTasks: { [key]: task },
			_terminals: { 1: { terminal: oldTerminal }, 2: { terminal: replacement } },
			_sameTaskTerminals: { [key]: '2' },
			_idleTaskTerminals: new Map([[key, '2']])
		}) as {
			_deleteTaskAndTerminal(terminal: object, data: { lastTask: string }): void;
			_activeTasks: Record<string, object>;
			_sameTaskTerminals: Record<string, string>;
			_idleTaskTerminals: Map<string, string>;
			getBusyTasks(): Task[];
		};
		system._deleteTaskAndTerminal(oldTerminal, { lastTask: key });
		assert.strictEqual(system._activeTasks[key], active);
		assert.deepStrictEqual(system.getBusyTasks(), [task]);
		assert.strictEqual(system._sameTaskTerminals[key], '2');
		assert.strictEqual(system._idleTaskTerminals.get(key), '2');
	});

	test('B2: late background exit cannot clear or rebind a replacement while final diagnostics drain', async () => {
		const task = createTask('watch');
		task.configurationProperties.isBackground = true;
		task.command.presentation!.panel = PanelKind.Dedicated;
		task.command.presentation!.reveal = RevealKind.Never;
		const key = task.getMapKey();
		const exit = store.add(new Emitter<number>());
		const terminal = { instanceId: 1, processReady: Promise.resolve(), onExit: exit.event };
		const busy = { [key]: task };
		const active: Record<string, object> = { [key]: { task } };
		const dedicated = { [key]: '2' };
		const started = new DeferredPromise<void>();
		const events: TaskEventKind[] = [];
		const system = Object.assign(Object.create(TerminalTaskSystem.prototype), {
			_workspaceTrustManagementService: store.add(new TestWorkspaceTrustManagementService()),
			_activeTasks: active,
			_busyTasks: busy,
			_taskStartTimes: new Map(),
			_sameTaskTerminals: dedicated,
			_markerService: store.add(new MarkerService()),
			_modelService: new class extends mock<IModelService>() {
				override readonly onModelAdded = Event.None;
				override readonly onModelRemoved = Event.None;
				override getModels() { return []; }
			},
			_terminalStatusManager: { addTerminal: () => { } },
			_taskProblemMonitor: { addTerminal: () => { } },
			_resolveMatchers: async () => [],
			_createTerminal: async () => [terminal, undefined],
			_fireTaskEvent: (event: ITaskEvent) => {
				events.push(event.kind);
				if (event.kind === TaskEventKind.Changed) {
					started.complete();
				}
			}
		}) as {
			_executeInTerminal(task: Task, trigger: string, resolver: { values: Map<string, string> }, folder: WorkspaceFolder): Promise<ITaskSummary>;
		};
		const result = system._executeInTerminal(task, 'command', { values: new Map() }, folder);
		await started.p;
		exit.fire(0);
		const replacement = { task: task.clone(), terminal: { instanceId: 2 } };
		active[key] = replacement;
		busy[key] = replacement.task;
		assert.deepStrictEqual(await result, { exitCode: 0 });
		assert.strictEqual(active[key], replacement);
		assert.strictEqual(busy[key], replacement.task);
		assert.strictEqual(dedicated[key], '2');
		assert.strictEqual(events.filter(kind => kind === TaskEventKind.End).length, 1);
	});

	for (const preparation of ['dependency resolution', 'dependency completion', 'input'] as const) {
		test(`does not start a command after trust is revoked during ${preparation}`, async () => {
			const trust = store.add(new TestWorkspaceTrustManagementService());
			const pending = new DeferredPromise<void>();
			const entered = new DeferredPromise<void>();
			const pause = async () => {
				await entered.complete();
				await pending.p;
			};
			const launches: string[] = [];
			const task = createTask('parent');
			const dependency = createTask('dependency');
			if (preparation !== 'input') {
				task.configurationProperties.dependsOn = [{ uri: folder.uri, task: dependency._id }];
				task.configurationProperties.dependsOrder = DependsOrder.sequence;
			}
			const resolver: ITaskResolver = {
				resolve: async () => {
					if (preparation === 'dependency resolution') {
						await pause();
					}
					return dependency;
				}
			};
			const system = Object.assign(Object.create(TerminalTaskSystem.prototype), {
				_workspaceTrustManagementService: trust,
				_activeTasks: {},
				_taskDependencies: {},
				_getInstances: () => [],
				_showTaskLoadErrors: () => { },
				_fireTaskEvent: () => { },
				_adoptConfigurationForDependencyTask: () => { },
				_executeDependencyTask: async () => {
					launches.push('dependency');
					await pause();
					return { exitCode: 0 };
				},
				_taskSystemInfoResolver: () => undefined,
				_acquireInput: async () => {
					await pause();
					return { variables: new Map<string, string>() };
				},
				_executeInTerminal: async (task: Task) => {
					launches.push(task._id);
					return { exitCode: 0 };
				},
				_logService: { error: () => { } }
			}) as TerminalTaskSystem;
			const execution = system.run(task, resolver).promise;
			const rejected = assert.rejects(execution, /workspace is no longer trusted/);
			await entered.p;
			await trust.setWorkspaceTrust(false);
			await pending.complete();
			await rejected;
			assert.deepStrictEqual(launches, preparation === 'dependency completion' ? ['dependency'] : []);
		});
	}

	test('releases the inactive listener when a background dependency is cancelled', async () => {
		const trust = store.add(new TestWorkspaceTrustManagementService());
		const emitter = store.add(new Emitter<ITaskEvent>());
		const pending = new DeferredPromise<void>();
		const task = createTask('background');
		task.configurationProperties.isBackground = true;
		const system = Object.assign(Object.create(TerminalTaskSystem.prototype), {
			_onDidStateChange: emitter,
			_executeTask: async () => {
				await pending.p;
				assertTaskWorkspaceTrust(trust);
				return { exitCode: 0 };
			}
		}) as {
			_executeDependencyTask(task: Task, resolver: ITaskResolver, trigger: string, liveDependencies: Set<string>, encounteredTasks: Map<string, Promise<ITaskSummary>>): Promise<ITaskSummary>;
		};
		const execution = system._executeDependencyTask(task, { resolve: async () => undefined }, 'command', new Set(), new Map());
		const rejected = assert.rejects(execution, /workspace is no longer trusted/);
		await trust.setWorkspaceTrust(false);
		await pending.complete();
		await rejected;
		assert.strictEqual(emitter.hasListeners(), false);
	});

	test('B2: cancelled terminal preparation rejects background readiness without publishing activity', async () => {
		const trust = store.add(new TestWorkspaceTrustManagementService());
		const emitter = store.add(new Emitter<ITaskEvent>());
		const events: TaskEventKind[] = [];
		const observer = store.add(emitter.event(event => events.push(event.kind)));
		const pending = new DeferredPromise<void>();
		const entered = new DeferredPromise<void>();
		const task = createTask('background');
		const matcher: ProblemMatcher = {
			owner: 'test', applyTo: ApplyToKind.allDocuments, fileLocation: FileLocationKind.Relative, filePrefix: '/workspace',
			pattern: { regexp: /^(.*):(\d+): (.*)$/, file: 1, line: 2, message: 3 },
			watching: { activeOnStart: true, beginsPattern: { regexp: /^begin$/ }, endsPattern: { regexp: /^end$/ } }
		};
		task.configurationProperties.isBackground = true;
		task.configurationProperties.problemMatchers = [matcher];
		const system = Object.assign(Object.create(TerminalTaskSystem.prototype), {
			_workspaceTrustManagementService: trust,
			_onDidStateChange: emitter,
			_activeTasks: {},
			_busyTasks: {},
			_taskDependencies: {},
			_taskErrors: {},
			_getInstances: () => [],
			_showTaskLoadErrors: () => { },
			_logService: store.add(new NullLogService()),
			_markerService: store.add(new MarkerService()),
			_modelService: new class extends mock<IModelService>() {
				override readonly onModelAdded = Event.None;
				override readonly onModelRemoved = Event.None;
				override getModels() { return []; }
			},
			_resolveMatchers: async () => [matcher, { ...matcher, owner: 'second' }],
			_executeCommand: () => system._executeInTerminal(task, 'command', { values: new Map() }, folder),
			_createTerminal: async () => {
				await entered.complete();
				await pending.p;
				assertTaskWorkspaceTrust(trust);
				throw new Error('Expected task cancellation');
			}
		}) as {
			getBusyTasks(): Task[];
			_executeInTerminal(task: Task, trigger: string, resolver: { values: Map<string, string> }, folder: WorkspaceFolder): Promise<ITaskSummary>;
			_executeDependencyTask(task: Task, resolver: ITaskResolver, trigger: string, liveDependencies: Set<string>, encounteredTasks: Map<string, Promise<ITaskSummary>>): Promise<ITaskSummary>;
			_getDependencyPromise(task: { task: Task; state: TaskEventKind; promise: Promise<ITaskSummary> }): Promise<ITaskSummary>;
		};
		const execution = system._executeDependencyTask(task, { resolve: async () => undefined }, 'command', new Set(), new Map());
		const rejected = assert.rejects(execution, /workspace is no longer trusted/);
		await entered.p;
		const busyWhilePreparing = system.getBusyTasks();
		const alreadyActiveRejected = assert.rejects(system._getDependencyPromise({ task, state: TaskEventKind.Active, promise: execution }), /workspace is no longer trusted/);
		await trust.setWorkspaceTrust(false);
		await pending.complete();
		await Promise.all([rejected, alreadyActiveRejected]);
		observer.dispose();
		assert.deepStrictEqual({
			busyWhilePreparing, busyTasks: system.getBusyTasks(), events, hasListeners: emitter.hasListeners()
		}, {
			busyWhilePreparing: [], busyTasks: [],
			events: [TaskEventKind.End],
			hasListeners: false
		});
	});

	for (const outcome of ['ready', 'exit successfully', 'exit unsuccessfully'] as const) {
		test(`preserves background dependency completion when tasks ${outcome}`, async () => {
			const emitter = store.add(new Emitter<ITaskEvent>());
			const pending = new DeferredPromise<ITaskSummary>();
			const task = createTask('background');
			task.configurationProperties.isBackground = true;
			task.configurationProperties.problemMatchers = ['$test'];
			const system = Object.assign(Object.create(TerminalTaskSystem.prototype), {
				_onDidStateChange: emitter
			}) as {
				_getDependencyPromise(task: { task: Task; state: TaskEventKind; promise: Promise<ITaskSummary> }): Promise<ITaskSummary>;
			};
			const readiness = system._getDependencyPromise({ task, state: TaskEventKind.Active, promise: pending.p });
			emitter.fire(outcome === 'ready' ? TaskEvent.inactive(task, 1) : TaskEvent.general(TaskEventKind.End, task));
			if (outcome !== 'ready') {
				await pending.complete({ exitCode: outcome === 'exit successfully' ? 0 : 7 });
			}
			const summary = await readiness;
			if (outcome === 'ready') {
				await pending.complete({ exitCode: 7 });
			}
			assert.deepStrictEqual({ summary, hasListeners: emitter.hasListeners() }, {
				summary: { exitCode: outcome === 'exit unsuccessfully' ? 7 : 0 }, hasListeners: false
			});
		});
	}

	test('observes pending parallel dependency failures after parent cancellation', async () => {
		const trust = store.add(new TestWorkspaceTrustManagementService());
		const entered = new DeferredPromise<void>();
		const pendingResolver = new DeferredPromise<Task>();
		const dependencyResult = new DeferredPromise<ITaskSummary>();
		const errors: Error[] = [];
		const task = createTask('parent');
		task.configurationProperties.dependsOn = [
			{ uri: folder.uri, task: 'first' },
			{ uri: folder.uri, task: 'second' }
		];
		const system = Object.assign(Object.create(TerminalTaskSystem.prototype), {
			_workspaceTrustManagementService: trust,
			_activeTasks: {},
			_taskDependencies: {},
			_getInstances: () => [],
			_showTaskLoadErrors: () => { },
			_fireTaskEvent: () => { },
			_adoptConfigurationForDependencyTask: () => { },
			_executeDependencyTask: () => dependencyResult.p,
			_logService: { error: (_message: string, error: Error) => errors.push(error) }
		}) as TerminalTaskSystem;
		const execution = system.run(task, {
			resolve: async (_uri, identifier) => {
				if (identifier === 'first') {
					return createTask('first');
				}
				await entered.complete();
				return pendingResolver.p;
			}
		}).promise;
		const rejected = assert.rejects(execution, /workspace is no longer trusted/);
		await entered.p;
		await trust.setWorkspaceTrust(false);
		await pendingResolver.complete(createTask('second'));
		await rejected;
		await dependencyResult.error(new Error('dependency cancelled'));
		await timeout(0);
		assert.deepStrictEqual(errors.map(error => error.message.includes('workspace is no longer trusted') ? 'parent cancelled' : error.message), ['parent cancelled', 'dependency cancelled']);
	});

	test('rechecks trust after launch configuration resolution before reusing a terminal', async () => {
		const trust = store.add(new TestWorkspaceTrustManagementService());
		const pending = new DeferredPromise<IShellLaunchConfig>();
		const entered = new DeferredPromise<void>();
		const launches: string[] = [];
		const task = createTask('test');
		task.command.presentation!.panel = PanelKind.Dedicated;
		const system = Object.assign(Object.create(TerminalTaskSystem.prototype), {
			_workspaceTrustManagementService: trust,
			_currentTask: {},
			_resolveOptions: async () => ({}),
			_resolveCommandAndArgs: async () => ({ command: 'recorder', args: [] }),
			_createShellLaunchConfig: async () => {
				await entered.complete();
				return pending.p;
			},
			_sameTaskTerminals: { [task.getMapKey()]: '1' },
			_terminals: {
				'1': { terminal: { scrollToBottom: () => { }, reuseTerminal: async () => { launches.push('reuse'); return undefined; } } }
			}
		}) as { _createTerminal(task: Task, resolver: { taskSystemInfo: undefined }, folder: WorkspaceFolder, onWillReuse: (terminal: ITerminalInstance) => void): Promise<[ITerminalInstance | undefined, Error | undefined]> };
		const execution = system._createTerminal(task, { taskSystemInfo: undefined }, folder, () => assert.fail('Unexpected terminal reuse'));
		const rejected = assert.rejects(execution, /workspace is no longer trusted/);
		await entered.p;
		await trust.setWorkspaceTrust(false);
		await pending.complete({ type: 'Task' });
		await rejected;
		assert.deepStrictEqual(launches, []);
	});

	test('queued terminal creation rechecks trust and a rejected creation does not block later work', async () => {
		const trust = store.add(new TestWorkspaceTrustManagementService());
		const pending = new DeferredPromise<void>();
		const entered = new DeferredPromise<void>();
		const launches: string[] = [];
		const system = Object.assign(Object.create(TerminalTaskSystem.prototype), {
			_workspaceTrustManagementService: trust,
			_currentTask: {},
			_resolveOptions: async () => ({}),
			_resolveCommandAndArgs: async () => ({ command: 'recorder', args: [] }),
			_createShellLaunchConfig: async () => ({ type: 'Task' }),
			_terminalCreationQueue: new Sequencer(),
			_terminals: {},
			_reconnectToTerminal: async () => {
				await entered.complete();
				await pending.p;
				return undefined;
			},
			_terminalService: {
				createTerminal: async () => {
					launches.push('create');
					return { instanceId: 1, shellLaunchConfig: { type: 'Task' }, onDisposed: Event.None };
				}
			},
			_logService: { trace: () => { } }
		}) as { _createTerminal(task: Task, resolver: { taskSystemInfo: undefined }, folder: WorkspaceFolder, onWillReuse: (terminal: ITerminalInstance) => void): Promise<[ITerminalInstance | undefined, Error | undefined]> };
		const execution = system._createTerminal(createTask('test'), { taskSystemInfo: undefined }, folder, () => assert.fail('Unexpected terminal reuse'));
		const rejected = assert.rejects(execution, /workspace is no longer trusted/);
		await entered.p;
		const queued = system._createTerminal(createTask('queued'), { taskSystemInfo: undefined }, folder, () => assert.fail('Unexpected terminal reuse'));
		const queuedRejected = assert.rejects(queued, /workspace is no longer trusted/);
		await trust.setWorkspaceTrust(false);
		await pending.complete();
		await rejected;
		await queuedRejected;
		await trust.setWorkspaceTrust(true);
		await system._createTerminal(createTask('next'), { taskSystemInfo: undefined }, folder, () => assert.fail('Unexpected terminal reuse'));
		assert.deepStrictEqual(launches, ['create']);
	});
});

suite('TerminalTaskSystem terminate', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const folder = new WorkspaceFolder({ uri: URI.file('/workspace'), name: 'workspace', index: 0 });

	for (const first of ['disposed', 'exit'] as const) {
		test(`B2: ${first} settles a termination once even if the other notification arrives late`, async () => {
			const task = new ContributedTask('single', {
				kind: TaskSourceKind.Extension, label: 'test', extension: 'test', scope: TaskScope.Folder, workspaceFolder: folder
			}, 'single', 'test', { type: 'test', _key: 'single' }, {
				runtime: RuntimeType.Process, name: 'recorder', presentation: PresentationOptions.defaults
			}, false, {}, {});
			const onExit = store.add(new Emitter<number | undefined>());
			const onDisposed = store.add(new Emitter<ITerminalInstance>());
			const events: TaskEventKind[] = [];
			let disposals = 0;
			const terminal = new class extends mock<ITerminalInstance>() {
				override instanceId = 1;
				override onExit = onExit.event;
				override onDisposed = onDisposed.event;
				override dispose() { disposals++; }
			};
			const system = Object.assign(Object.create(TerminalTaskSystem.prototype), {
				_workspaceTrustManagementService: store.add(new TestWorkspaceTrustManagementService()),
				_activeTasks: { [task.getMapKey()]: { task, terminal } },
				_reconnectToTerminal: async () => undefined,
				_terminalService: { createTerminal: async () => terminal },
				_fireTaskEvent: (event: ITaskEvent) => events.push(event.kind)
			}) as {
				_doCreateTerminal(task: Task, group: string | undefined, config: IShellLaunchConfig): Promise<ITerminalInstance>;
				terminate(task: Task): Promise<{ success: boolean; task: Task | undefined }>;
			};
			await system._doCreateTerminal(task, undefined, { type: 'Task' });
			const termination = system.terminate(task);
			const repeat = system.terminate(task);
			let settled = false;
			termination.then(() => settled = true);
			const exited = () => onExit.fire(undefined);
			const disposed = () => onDisposed.fire(terminal);
			const [notify, late] = first === 'disposed' ? [disposed, exited] : [exited, disposed];
			notify();
			await timeout(0);
			const finishedOnFirstNotification = settled;
			late();
			assert.deepStrictEqual(await termination, { success: true, task });
			assert.strictEqual(await repeat, await termination);
			assert.deepStrictEqual({ finishedOnFirstNotification, disposals, events }, { finishedOnFirstNotification: true, disposals: 1, events: [TaskEventKind.Terminated] });
			assert.deepStrictEqual([onExit.hasListeners(), onDisposed.hasListeners()], [false, false]);
		});
	}

	test('stops a task whose terminate was requested before its terminal was attached', async () => {
		const task = new ContributedTask('early', {
			kind: TaskSourceKind.Extension, label: 'test', extension: 'test', scope: TaskScope.Folder, workspaceFolder: folder
		}, 'early', 'test', { type: 'test', _key: 'early' }, {
			runtime: RuntimeType.Process, name: 'recorder', presentation: PresentationOptions.defaults
		}, false, {}, {});
		const onExit = new Emitter<number | undefined>();
		const log: string[] = [];
		const terminal = new class extends mock<ITerminalInstance>() {
			override instanceId = 1;
			override onExit = onExit.event;
			override onDisposed = Event.None;
			override dispose() {
				log.push('dispose');
				onExit.fire(undefined);
			}
		};
		const activeTask = { task, promise: new Promise<ITaskSummary>(() => { }), count: { count: 1 } };
		const system = Object.assign(Object.create(TerminalTaskSystem.prototype), {
			_activeTasks: { [task.getMapKey()]: activeTask },
			_fireTaskEvent: (event: ITaskEvent) => log.push(event.kind),
		}) as { terminate(task: Task): Promise<{ success: boolean; task: Task | undefined }>; _attachTerminal(activeTask: object, terminal: ITerminalInstance): void };

		const response = system.terminate(task);
		system._attachTerminal(activeTask, terminal);

		assert.deepStrictEqual({ response: await response, log }, { response: { success: true, task }, log: ['dispose', TaskEventKind.Terminated] });
		onExit.dispose();
	});
});
