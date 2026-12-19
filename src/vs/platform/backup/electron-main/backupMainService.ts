/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { isEqual } from '../../../base/common/extpath.js';
import { Schemas } from '../../../base/common/network.js';
import { basename, dirname, join } from '../../../base/common/path.js';
import { isLinux } from '../../../base/common/platform.js';
import { extUriBiasedIgnorePathCase } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import { Promises } from '../../../base/node/pfs.js';
import { IBackupMainService } from './backup.js';
import { ISerializedBackupWorkspaces, IEmptyWindowBackupInfo, isEmptyWindowBackupInfo, deserializeWorkspaceInfos, deserializeFolderInfos } from '../node/backup.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { IStateService } from '../../state/node/state.js';
import { HotExitConfiguration, IFilesConfiguration } from '../../files/common/files.js';
import { ILogService } from '../../log/common/log.js';
import { IFolderBackupInfo, isFolderBackupInfo, IWorkspaceBackupInfo, WORKING_COPY_BACKUP_TEMP_FILE_SUFFIX } from '../common/backup.js';
import { isWorkspaceIdentifier } from '../../workspace/common/workspace.js';
import { createEmptyWorkspaceIdentifier } from '../../workspaces/node/workspaces.js';

export class BackupMainService implements IBackupMainService {

	declare readonly _serviceBrand: undefined;

	private static readonly backupWorkspacesMetadataStorageKey = 'backupWorkspaces';

	protected backupHome: string;

	private workspaces: IWorkspaceBackupInfo[] = [];
	private folders: IFolderBackupInfo[] = [];
	private emptyWindows: IEmptyWindowBackupInfo[] = [];
	private readonly unavailableEmptyWindows = new Set<string>();

	// Comparers for paths and resources that will
	// - ignore path casing on Windows/macOS
	// - respect path casing on Linux
	private readonly backupUriComparer = extUriBiasedIgnorePathCase;
	private readonly backupPathComparer = { isEqual: (pathA: string, pathB: string) => isEqual(pathA, pathB, !isLinux) };

	constructor(
		@IEnvironmentMainService environmentMainService: IEnvironmentMainService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ILogService private readonly logService: ILogService,
		@IStateService private readonly stateService: IStateService
	) {
		this.backupHome = environmentMainService.backupHome;
	}

	async initialize(): Promise<void> {

		// read backup workspaces
		const serializedBackupWorkspaces = this.stateService.getItem<ISerializedBackupWorkspaces>(BackupMainService.backupWorkspacesMetadataStorageKey) ?? { workspaces: [], folders: [], emptyWindows: [] };

		// validate empty workspaces backups first
		this.unavailableEmptyWindows.clear();
		this.emptyWindows = await this.validateEmptyWorkspaces(serializedBackupWorkspaces.emptyWindows);

		// validate workspace backups
		this.workspaces = await this.validateWorkspaces(deserializeWorkspaceInfos(serializedBackupWorkspaces));

		// validate folder backups
		this.folders = await this.validateFolders(deserializeFolderInfos(serializedBackupWorkspaces));

		// store metadata in case some workspaces or folders have been removed
		this.storeWorkspacesMetadata();
	}

	protected getWorkspaceBackups(): IWorkspaceBackupInfo[] {
		if (this.isHotExitOnExitAndWindowClose()) {
			// Only non-folder windows are restored on main process launch when
			// hot exit is configured as onExitAndWindowClose.
			return [];
		}

		return this.workspaces.slice(0); // return a copy
	}

	protected getFolderBackups(): IFolderBackupInfo[] {
		if (this.isHotExitOnExitAndWindowClose()) {
			// Only non-folder windows are restored on main process launch when
			// hot exit is configured as onExitAndWindowClose.
			return [];
		}

		return this.folders.slice(0); // return a copy
	}

	isHotExitEnabled(): boolean {
		return this.getHotExitConfig() !== HotExitConfiguration.OFF;
	}

	private isHotExitOnExitAndWindowClose(): boolean {
		return this.getHotExitConfig() === HotExitConfiguration.ON_EXIT_AND_WINDOW_CLOSE;
	}

	private getHotExitConfig(): string {
		const config = this.configurationService.getValue<IFilesConfiguration>();

		return config?.files?.hotExit || HotExitConfiguration.ON_EXIT;
	}

	getEmptyWindowBackups(): IEmptyWindowBackupInfo[] {
		return this.emptyWindows.filter(info => !this.unavailableEmptyWindows.has(info.backupFolder));
	}

	registerWorkspaceBackup(workspaceInfo: IWorkspaceBackupInfo): string;
	registerWorkspaceBackup(workspaceInfo: IWorkspaceBackupInfo, migrateFrom: string): Promise<string>;
	registerWorkspaceBackup(workspaceInfo: IWorkspaceBackupInfo, migrateFrom?: string): string | Promise<string> {
		const backupPath = join(this.backupHome, workspaceInfo.workspace.id);
		if (typeof migrateFrom === 'string') {
			// Only publish the new identity after the directory belongs to this window.
			return this.moveBackupFolder(backupPath, migrateFrom).then(() => this.registerWorkspaceBackup(workspaceInfo));
		}

		if (!this.workspaces.some(workspace => workspaceInfo.workspace.id === workspace.workspace.id)) {
			this.workspaces.push(workspaceInfo);
			this.storeWorkspacesMetadata();
		}

		return backupPath;
	}

	private async backupFolderExists(backupPath: string): Promise<boolean> {
		if (!this.backupPathComparer.isEqual(dirname(backupPath), this.backupHome)) {
			throw new Error(`Invalid backup path: ${backupPath}`);
		}
		try {
			const stat = await fs.lstat(backupPath);
			if (!stat.isDirectory() || stat.isSymbolicLink()) {
				throw new Error(`Expected a backup directory at ${backupPath}`);
			}
			return true;
		} catch (error) {
			if (error.code === 'ENOENT') {
				return false;
			}
			throw error;
		}
	}

	private async moveBackupFolder(backupPath: string, moveFromPath: string): Promise<void> {
		const hasSource = await this.backupFolderExists(moveFromPath);
		if (this.backupPathComparer.isEqual(backupPath, moveFromPath)) {
			return;
		}

		if (await this.backupFolderExists(backupPath)) {
			await this.convertToEmptyWindowBackup(backupPath);
			// This move is already committed, even if the next rename fails.
			this.storeWorkspacesMetadata();
		}

		if (hasSource) {
			await Promises.renameAtomic(moveFromPath, backupPath, false /* no retry */);
		}
	}

	registerFolderBackup(folderInfo: IFolderBackupInfo): string {
		if (!this.folders.some(folder => this.backupUriComparer.isEqual(folderInfo.folderUri, folder.folderUri))) {
			this.folders.push(folderInfo);
			this.storeWorkspacesMetadata();
		}

		return join(this.backupHome, this.getFolderHash(folderInfo));
	}

	registerEmptyWindowBackup(emptyWindowInfo: IEmptyWindowBackupInfo): string {
		if (!this.emptyWindows.some(emptyWindow => !!emptyWindow.backupFolder && this.backupPathComparer.isEqual(emptyWindow.backupFolder, emptyWindowInfo.backupFolder))) {
			this.emptyWindows.push(emptyWindowInfo);
			this.storeWorkspacesMetadata();
		}

		return join(this.backupHome, emptyWindowInfo.backupFolder);
	}

	private async validateWorkspaces(rootWorkspaces: IWorkspaceBackupInfo[]): Promise<IWorkspaceBackupInfo[]> {
		if (!Array.isArray(rootWorkspaces)) {
			return [];
		}

		const seenIds: Set<string> = new Set();
		const result: IWorkspaceBackupInfo[] = [];

		// Validate Workspaces
		for (const workspaceInfo of rootWorkspaces) {
			const workspace = workspaceInfo.workspace;
			if (!isWorkspaceIdentifier(workspace)) {
				return []; // wrong format, skip all entries
			}

			if (!workspace.id || basename(workspace.id) !== workspace.id || workspace.id === '.' || workspace.id === '..') {
				continue;
			}

			if (!seenIds.has(workspace.id)) {
				seenIds.add(workspace.id);

				const backupPath = join(this.backupHome, workspace.id);
				if (await this.retainBackup(backupPath, workspace.configPath)) {
					result.push(workspaceInfo);
				}
			}
		}

		return result;
	}

	private async validateFolders(folderWorkspaces: IFolderBackupInfo[]): Promise<IFolderBackupInfo[]> {
		if (!Array.isArray(folderWorkspaces)) {
			return [];
		}

		const result: IFolderBackupInfo[] = [];
		const seenIds: Set<string> = new Set();
		for (const folderInfo of folderWorkspaces) {
			const folderURI = folderInfo.folderUri;
			const key = this.backupUriComparer.getComparisonKey(folderURI);
			if (!seenIds.has(key)) {
				seenIds.add(key);

				const backupPath = join(this.backupHome, this.getFolderHash(folderInfo));
				if (await this.retainBackup(backupPath, folderURI)) {
					result.push(folderInfo);
				}
			}
		}

		return result;
	}

	private async retainBackup(backupPath: string, resource: URI): Promise<boolean> {
		const status = await this.scanBackupFolder(backupPath, true /* clean empty folders */);
		if (status !== 'present') {
			return status === 'unavailable'; // keep the registration for a later retry
		}
		if (resource.scheme !== Schemas.file || await Promises.exists(resource.fsPath)) {
			return true;
		}
		try {
			await this.convertToEmptyWindowBackup(backupPath);
			return false;
		} catch (error) {
			this.logService.error(error);
			return true; // the original directory still owns the drafts
		}
	}

	private async validateEmptyWorkspaces(emptyWorkspaces: IEmptyWindowBackupInfo[]): Promise<IEmptyWindowBackupInfo[]> {
		if (!Array.isArray(emptyWorkspaces)) {
			return [];
		}

		const result: IEmptyWindowBackupInfo[] = [];
		const seenIds: Set<string> = new Set();

		// Validate Empty Windows
		for (const backupInfo of emptyWorkspaces) {
			const backupFolder = backupInfo.backupFolder;
			if (typeof backupFolder !== 'string') {
				return [];
			}

			if (!backupFolder || basename(backupFolder) !== backupFolder || backupFolder === '.' || backupFolder === '..') {
				continue;
			}

			if (!seenIds.has(backupFolder)) {
				seenIds.add(backupFolder);

				const backupPath = join(this.backupHome, backupFolder);
				const status = await this.scanBackupFolder(backupPath, true /* clean empty folders */);
				if (status === 'unavailable') {
					this.unavailableEmptyWindows.add(backupFolder);
				}
				if (status !== 'empty') {
					result.push(backupInfo);
				}
			}
		}

		return result;
	}

	private prepareNewEmptyWindowBackup(): IEmptyWindowBackupInfo {

		// We are asked to prepare a new empty window backup folder.
		// Empty windows backup folders are derived from a workspace
		// identifier, so we generate a new empty workspace identifier
		// until we found a unique one.

		let emptyWorkspaceIdentifier = createEmptyWorkspaceIdentifier();
		while (this.emptyWindows.some(emptyWindow => !!emptyWindow.backupFolder && this.backupPathComparer.isEqual(emptyWindow.backupFolder, emptyWorkspaceIdentifier.id))) {
			emptyWorkspaceIdentifier = createEmptyWorkspaceIdentifier();
		}

		return { backupFolder: emptyWorkspaceIdentifier.id };
	}

	private async convertToEmptyWindowBackup(backupPath: string): Promise<void> {
		const newEmptyWindowBackupInfo = this.prepareNewEmptyWindowBackup();
		const newEmptyWindowBackupPath = join(this.backupHome, newEmptyWindowBackupInfo.backupFolder);
		await Promises.renameAtomic(backupPath, newEmptyWindowBackupPath, false /* no retry */);
		this.emptyWindows.push(newEmptyWindowBackupInfo);
	}

	async getDirtyWorkspaces(): Promise<Array<IWorkspaceBackupInfo | IFolderBackupInfo>> {
		const dirtyWorkspaces: Array<IWorkspaceBackupInfo | IFolderBackupInfo> = [];

		// Workspaces with backups
		for (const workspace of this.workspaces) {
			if ((await this.hasBackups(workspace))) {
				dirtyWorkspaces.push(workspace);
			}
		}

		// Folders with backups
		for (const folder of this.folders) {
			if ((await this.hasBackups(folder))) {
				dirtyWorkspaces.push(folder);
			}
		}

		return dirtyWorkspaces;
	}

	private async hasBackups(backupLocation: IWorkspaceBackupInfo | IEmptyWindowBackupInfo | IFolderBackupInfo): Promise<boolean> {
		let backupPath: string;

		// Empty
		if (isEmptyWindowBackupInfo(backupLocation)) {
			backupPath = join(this.backupHome, backupLocation.backupFolder);
		}

		// Folder
		else if (isFolderBackupInfo(backupLocation)) {
			backupPath = join(this.backupHome, this.getFolderHash(backupLocation));
		}

		// Workspace
		else {
			backupPath = join(this.backupHome, backupLocation.workspace.id);
		}

		return await this.scanBackupFolder(backupPath) === 'present';
	}

	private async scanBackupFolder(backupPath: string, cleanEmptyFolders = false): Promise<'present' | 'empty' | 'unavailable'> {
		try {
			if (!await this.backupFolderExists(backupPath)) {
				return 'empty';
			}

			const schemas = await Promises.readdir(backupPath, { withFileTypes: true });
			const emptyFolders: string[] = [];
			let unreadable = false;
			for (const schema of schemas) {
				if (!schema.isDirectory() || schema.isSymbolicLink()) {
					continue;
				}
				const folder = join(backupPath, schema.name);
				try {
					const children = await Promises.readdir(folder, { withFileTypes: true });
					if (children.some(child => child.isFile() && !child.name.endsWith(WORKING_COPY_BACKUP_TEMP_FILE_SUFFIX))) {
						return 'present';
					}
					if (children.length === 0) {
						emptyFolders.push(folder);
					}
				} catch {
					unreadable = true;
				}
			}

			if (unreadable) {
				return 'unavailable';
			}

			// Temporary files, unknown entries and failed reads must never trigger recursive removal.
			// Non-recursive rmdir also protects drafts created after the scan.
			if (cleanEmptyFolders && emptyFolders.length === schemas.length) {
				for (const folder of emptyFolders) {
					await fs.rmdir(folder);
				}
				await fs.rmdir(backupPath);
			}
		} catch (error) {
			if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY') {
				this.logService.warn(`Backup: Could not inspect or clean backup directory: ${error}`);
			}
			return 'unavailable';
		}

		return 'empty';
	}

	private storeWorkspacesMetadata(): void {
		const serializedBackupWorkspaces: ISerializedBackupWorkspaces = {
			workspaces: this.workspaces.map(({ workspace }) => {
				return {
					id: workspace.id,
					configURIPath: workspace.configPath.toString()
				};
			}),
			folders: this.folders.map(({ folderUri }) => {
				return {
					folderUri: folderUri.toString()
				};
			}),
			emptyWindows: this.emptyWindows.map(({ backupFolder }) => {
				return {
					backupFolder
				};
			})
		};

		this.stateService.setItem(BackupMainService.backupWorkspacesMetadataStorageKey, serializedBackupWorkspaces);
	}

	protected getFolderHash(folder: IFolderBackupInfo): string {
		const folderUri = folder.folderUri;

		let key: string;
		if (folderUri.scheme === Schemas.file) {
			key = isLinux ? folderUri.fsPath : folderUri.fsPath.toLowerCase(); // for backward compatibility, use the fspath as key
		} else {
			key = folderUri.toString().toLowerCase();
		}

		return createHash('md5').update(key).digest('hex'); // CodeQL [SM04514] Using MD5 to convert a file path to a fixed length
	}
}
