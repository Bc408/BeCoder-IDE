/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { stub } from 'sinon';
import { getWindows } from '../../../../../base/browser/dom.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IQuickInput, IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IWorkspace, IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContributionsRegistry, Extensions as WorkbenchExtensions } from '../../../../common/contributions.js';
import { EditorExtensions, IEditorFactoryRegistry, IEditorSerializer } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorGroupsService, IEditorPart, IModalEditorPart } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ILifecycleService, LifecyclePhase } from '../../../../services/lifecycle/common/lifecycle.js';
import { UnattendedRestartService } from '../../../../services/lifecycle/common/unattendedRestart.js';
import { describeEditors, hasNonEditorWindow, isRestorableEditor, WorkbenchUnattendedRestartParticipants } from '../../browser/unattendedRestartParticipants.js';

suite('isRestorableEditor', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function serializer(canSerialize: boolean, value: string | undefined): IEditorSerializer {
		return {
			canSerialize: () => canSerialize,
			serialize: () => value,
			deserialize: () => undefined,
		};
	}

	test('requires the serializer to produce a value', () => {
		const editor = upcastPartial<EditorInput>({ typeId: 'test' });

		assert.deepStrictEqual({
			noSerializer: isRestorableEditor(editor, undefined),
			cannotSerialize: isRestorableEditor(editor, serializer(false, '{}')),
			serializesNothing: isRestorableEditor(editor, serializer(true, undefined)), // e.g. a notebook output editor that was never opened
			serializes: isRestorableEditor(editor, serializer(true, '{}')),
		}, {
			noSerializer: false,
			cannotSerialize: false,
			serializesNothing: false,
			serializes: true,
		});
	});
});

suite('describeEditors', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('names the editors with their kind', () => {
		assert.strictEqual(describeEditors([
			{ typeId: 'workbench.editors.webviewInput', editorId: 'releaseNotes', getName: () => 'Release Notes: 1.145.0' },
			{ typeId: 'workbench.input.interactive', editorId: undefined, getName: () => 'Interactive-1' },
		]), 'Release Notes: 1.145.0 [workbench.editors.webviewInput, releaseNotes], Interactive-1 [workbench.input.interactive]');
	});
});

suite('hasNonEditorWindow', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('only windows with an editor part are restored', () => {
		const mainWindow = 1;
		const editorWindow = 2;
		const issueReporterWindow = 3;
		const parts = [{ windowId: mainWindow }, { windowId: editorWindow }];

		assert.deepStrictEqual({
			mainWindowOnly: hasNonEditorWindow([mainWindow], parts),
			withEditorWindow: hasNonEditorWindow([mainWindow, editorWindow], parts),
			withIssueReporter: hasNonEditorWindow([mainWindow, editorWindow, issueReporterWindow], parts),
		}, {
			mainWindowOnly: false,
			withEditorWindow: false,
			withIssueReporter: true,
		});
	});
});

suite('WorkbenchUnattendedRestartParticipants', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createParticipants() {
		const service = new UnattendedRestartService(store.add(new NullLogService()));
		const showing = store.add(new Emitter<void>());
		const closed = store.add(new Emitter<void>());
		const dialogs = { onWillShowDialog: showing.event, onDidShowDialog: closed.event, hasDialog: false };
		const lifecycle = { phase: LifecyclePhase.Ready };
		const quickInput = upcastPartial<IQuickInputService>({});
		const editors: EditorInput[] = [];
		const groups = {
			activeModalEditorPart: undefined as IModalEditorPart | undefined,
			parts: Array.from(getWindows(), ({ window }) => upcastPartial<IEditorPart>({ windowId: window.vscodeWindowId })),
		};
		const configuration = new TestConfigurationService({ 'workbench.editor.restoreEditors': true });
		const workspace = { transient: false, configuration: undefined as URI | undefined };
		const contribution = store.add(new WorkbenchUnattendedRestartParticipants(
			service, upcastPartial<ILifecycleService>(lifecycle), upcastPartial<IDialogService>(dialogs), quickInput,
			upcastPartial<IEditorService>({ editors }), upcastPartial<IEditorGroupsService>(groups), configuration,
			upcastPartial<IWorkspaceContextService>({ getWorkspace: () => upcastPartial<IWorkspace>(workspace) }),
		));
		return { service, lifecycle, showing, closed, dialogs, quickInput, editors, groups, configuration, workspace, contribution };
	}

	test('requires both eventual lifecycle and completion of restored contributions', async () => {
		const registry = Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench);
		const restored = stub(registry, 'whenRestored').value(Promise.resolve());
		try {
			const { service, lifecycle } = createParticipants();
			lifecycle.phase = LifecyclePhase.Eventually;
			assert.deepStrictEqual((await service.canRestartUnattended()).blockers, ['workbench.starting']);
			lifecycle.phase = LifecyclePhase.Restored;
			assert.deepStrictEqual((await service.canRestartUnattended()).blockers, ['workbench.starting']);
			lifecycle.phase = LifecyclePhase.Eventually;
			assert.deepStrictEqual((await service.canRestartUnattended()).blockers, []);
		} finally {
			restored.restore();
		}
	});

	test('blocks a dialog already open before registration, nested dialogs and quick input', async () => {
		const { service, showing, closed, dialogs, quickInput, contribution } = createParticipants();
		dialogs.hasDialog = true;
		assert.deepStrictEqual((await service.canRestartUnattended()).blockers, ['workbench.dialogOpen', 'workbench.starting']);
		dialogs.hasDialog = false;
		showing.fire();
		showing.fire();
		closed.fire();
		quickInput.currentQuickInput = upcastPartial<IQuickInput>({});
		assert.deepStrictEqual((await service.canRestartUnattended()).blockers, ['workbench.dialogOpen', 'workbench.quickInputOpen', 'workbench.starting']);
		closed.fire();
		assert.deepStrictEqual((await service.canRestartUnattended()).blockers, ['workbench.quickInputOpen', 'workbench.starting']);
		contribution.dispose();
		assert.deepStrictEqual((await service.canRestartUnattended()).blockers, []);
	});

	test('temporary and transient workspaces block, as do modal and non-editor windows', async () => {
		const { service, workspace, groups } = createParticipants();
		workspace.transient = true;
		groups.activeModalEditorPart = upcastPartial<IModalEditorPart>({});
		assert.deepStrictEqual((await service.canRestartUnattended()).blockers, ['workbench.modalEditorOpen', 'workbench.starting', 'workspace.notRestorable']);
		workspace.transient = false;
		workspace.configuration = URI.from({ scheme: Schemas.tmp, path: '/workspace' });
		groups.activeModalEditorPart = undefined;
		groups.parts.length = 0;
		assert.deepStrictEqual((await service.canRestartUnattended()).blockers, ['workbench.floatingWindowNotRestorable', 'workbench.starting', 'workspace.notRestorable']);
	});

	test('only open editors require restoration and failures to serialize block', async () => {
		const { service, editors, configuration } = createParticipants();
		await configuration.setUserConfiguration('workbench.editor.restoreEditors', false);
		assert.deepStrictEqual((await service.canRestartUnattended()).blockers, ['workbench.starting']);
		editors.push(upcastPartial<EditorInput>({ typeId: 'test.unregistered', getName: () => 'Draft' }));
		assert.deepStrictEqual((await service.canRestartUnattended()).blockers, ['workbench.editorsNotRestored', 'workbench.starting']);
		await configuration.setUserConfiguration('workbench.editor.restoreEditors', true);
		assert.deepStrictEqual(await service.canRestartUnattended(), {
			blockers: ['workbench.editorNotRestorable', 'workbench.starting'],
			details: { 'workbench.editorNotRestorable': 'Draft [test.unregistered]' },
		});
		const factory = Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory);
		const serializer = stub(factory, 'getEditorSerializer').returns({
			canSerialize: () => true,
			serialize: () => { throw new Error('serialization failed'); },
			deserialize: () => undefined,
		});
		try {
			assert.deepStrictEqual((await service.canRestartUnattended()).blockers, ['participant.error', 'workbench.starting']);
		} finally {
			serializer.restore();
		}
	});
});
