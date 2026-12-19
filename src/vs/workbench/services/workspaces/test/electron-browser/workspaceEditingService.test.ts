/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { bufferToReadable, streamToBuffer, VSBuffer } from '../../../../../base/common/buffer.js';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { Workspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { IWorkspacesService } from '../../../../../platform/workspaces/common/workspaces.js';
import { IWorkbenchConfigurationService } from '../../../configuration/common/configuration.js';
import { INativeWorkbenchEnvironmentService } from '../../../environment/electron-browser/environmentService.js';
import { IExtensionService } from '../../../extensions/common/extensions.js';
import { ILifecycleService } from '../../../lifecycle/common/lifecycle.js';
import { IWorkingCopyBackupService } from '../../../workingCopy/common/workingCopyBackup.js';
import { WorkingCopyBackupService } from '../../../workingCopy/common/workingCopyBackupService.js';
import { NativeWorkspaceEditingService } from '../../electron-browser/workspaceEditingService.js';

class TestBackupService extends WorkingCopyBackupService { }

suite('NativeWorkspaceEditingService - backup migration', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const failure of ['migration', 'storage']) {
		test(`B1 backup - edits during a ${failure} failure follow the committed workspace across restart`, async () => {
			const instantiation = store.add(new TestInstantiationService());
			const logService = new NullLogService();
			const files = store.add(new FileService(logService));
			const provider = store.add(new InMemoryFileSystemProvider());
			store.add(files.registerProvider('file', provider));
			const oldRoot = URI.file('/backups/old');
			const newRoot = URI.file('/backups/new');
			const backups = store.add(new TestBackupService(oldRoot, files, logService));
			const original = { typeId: '', resource: URI.file('/first.cpp') };
			const edited = { typeId: '', resource: URI.file('/second.cpp') };
			await backups.backup(original, bufferToReadable(VSBuffer.fromString('original')), 1);
			const oldWorkspace = new Workspace('old', [], URI.file('/untitled.code-workspace'));
			const nextWorkspace = { id: 'next', configPath: URI.file('/next.code-workspace') };
			let active = oldWorkspace;
			let queued: Promise<void> | undefined;
			let running = true;
			instantiation.stub(ILogService, logService);
			instantiation.stub(ILifecycleService, { onBeforeShutdown: Event.None });
			instantiation.stub(IWorkspaceContextService, { getWorkspace: () => active, getWorkbenchState: () => WorkbenchState.WORKSPACE });
			instantiation.stub(IWorkbenchConfigurationService, {
				initialize: async workspace => {
					active = workspace.id === 'old' ? oldWorkspace : new Workspace('next', [], nextWorkspace.configPath);
				}
			});
			instantiation.stub(INativeWorkbenchEnvironmentService, { userRoamingDataHome: URI.file('/user') });
			instantiation.stub(IWorkingCopyBackupService, backups);
			instantiation.stub(IExtensionService, {
				stopExtensionHosts: async () => { running = false; return true; },
				startExtensionHosts: async () => { running = true; },
			});
			instantiation.stub(IWorkspacesService, {
				getWorkspaceIdentifier: async () => nextWorkspace,
				enterWorkspace: async () => {
					queued = backups.backup(edited, bufferToReadable(VSBuffer.fromString('queued')), 1);
					if (failure === 'migration') {
						throw new Error('migration failed');
					}
					await provider.rename(oldRoot, newRoot, { overwrite: false });
					return { workspace: nextWorkspace, backupPath: newRoot.fsPath };
				},
			});
			instantiation.stub(IStorageService, { switch: async () => { throw new Error('storage failed'); } });
			const service = store.add(instantiation.createInstance(NativeWorkspaceEditingService));
			await assert.rejects(service.enterWorkspace(nextWorkspace.configPath), new RegExp(`${failure} failed`));
			assert.ok(queued);
			await queued;
			assert.ok(running);
			const moved = failure === 'storage';
			const restarted = store.add(new TestBackupService(moved ? newRoot : oldRoot, files, logService));
			for (const [identifier, content] of [[original, 'original'], [edited, 'queued']] as const) {
				const draft = await restarted.resolve(identifier);
				assert.ok(draft);
				assert.strictEqual((await streamToBuffer(draft.value)).toString(), content);
			}
			assert.strictEqual(await files.exists(moved ? oldRoot : newRoot), false);
			assert.strictEqual(active.id, moved ? 'next' : 'old');
		});
	}
});
