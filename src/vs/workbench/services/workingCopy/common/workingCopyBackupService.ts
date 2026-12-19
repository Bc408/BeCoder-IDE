/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { dirname, isEqual, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { coalesce } from '../../../../base/common/arrays.js';
import { equals, deepClone } from '../../../../base/common/objects.js';
import { DeferredPromise, Promises, ResourceQueue } from '../../../../base/common/async.js';
import { IResolvedWorkingCopyBackup, IWorkingCopyBackupService } from './workingCopyBackup.js';
import { IFileService, FileOperationResult, FileSystemProviderCapabilities, FileType, toFileOperationResult } from '../../../../platform/files/common/files.js';
import { ResourceMap, ResourceSet } from '../../../../base/common/map.js';
import { isReadableStream, peekStream } from '../../../../base/common/stream.js';
import { bufferToStream, prefixedBufferReadable, prefixedBufferStream, readableToBuffer, streamToBuffer, VSBuffer, VSBufferReadable, VSBufferReadableStream } from '../../../../base/common/buffer.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Schemas } from '../../../../base/common/network.js';
import { hash } from '../../../../base/common/hash.js';
import { isEmptyObject } from '../../../../base/common/types.js';
import { IWorkingCopyBackupMeta, IWorkingCopyIdentifier, NO_TYPE_ID } from './workingCopy.js';
import { WORKING_COPY_BACKUP_TEMP_FILE_SUFFIX } from '../../../../platform/backup/common/backup.js';

export class WorkingCopyBackupsModel {

	private readonly cache = new ResourceMap<{ versionId?: number; meta?: IWorkingCopyBackupMeta; entryVersion?: string }>();

	static async create(backupRoot: URI, fileService: IFileService): Promise<WorkingCopyBackupsModel> {
		const model = new WorkingCopyBackupsModel(backupRoot, fileService);

		await model.resolve();

		return model;
	}

	private constructor(private backupRoot: URI, private fileService: IFileService) { }

	private async resolve(): Promise<void> {
		try {
			const backupRootStat = await this.fileService.resolve(this.backupRoot);
			if (backupRootStat.isDirectory && !backupRootStat.isSymbolicLink && backupRootStat.children) {
				await Promises.settled(backupRootStat.children
					.filter(child => child.isDirectory && !child.isSymbolicLink)
					.map(async backupSchemaFolder => {

						// Read backup directory for backups
						const backupSchemaFolderStat = await this.fileService.resolve(backupSchemaFolder.resource);

						// Remember known backups in our caches
						//
						// Note: this does NOT account for resolving
						// associated meta data because that requires
						// opening the backup and reading the meta
						// preamble. Instead, when backups are actually
						// resolved, the meta data will be added via
						// additional `update` calls.
						if (backupSchemaFolderStat.isDirectory && !backupSchemaFolderStat.isSymbolicLink && backupSchemaFolderStat.children) {
							await Promises.settled(backupSchemaFolderStat.children
								.filter(child => child.isFile && !child.isSymbolicLink && /^-?[0-9a-f]{1,8}$/.test(child.name))
								.map(child => this.addFromDisk(child.resource)));
						}
					}));
			}
		} catch (error) {
			// ignore any errors
		}
	}

	add(resource: URI, versionId = 0, meta?: IWorkingCopyBackupMeta): void {
		this.cache.set(resource, {
			versionId,
			meta: deepClone(meta)
		});
	}

	async addFromDisk(resource: URI, versionId?: number, meta?: IWorkingCopyBackupMeta): Promise<void> {
		// Record a committed backup even if the optional identity lookup fails. An
		// unverified entry can still be restored, but cannot authorize bulk deletion.
		this.add(resource, versionId, meta);
		const entry = this.cache.get(resource)!;
		try {
			const stat = await this.fileService.getProvider(resource.scheme)?.stat(resource);
			if (stat?.type === FileType.File) {
				entry.entryVersion = stat.entryVersion;
			}
		} catch {
			// Leave the entry unverified.
		}
	}

	getEntryVersion(resource: URI): string | undefined {
		return this.cache.get(resource)?.entryVersion;
	}

	update(resource: URI, meta?: IWorkingCopyBackupMeta): void {
		const entry = this.cache.get(resource);
		if (entry) {
			entry.meta = deepClone(meta);
		}
	}

	count(): number {
		return this.cache.size;
	}

	has(resource: URI, versionId?: number, meta?: IWorkingCopyBackupMeta): boolean {
		const entry = this.cache.get(resource);
		if (!entry) {
			return false; // unknown resource
		}

		if (typeof versionId === 'number' && versionId !== entry.versionId) {
			return false; // different versionId
		}

		if (meta && !equals(meta, entry.meta)) {
			return false; // different metadata
		}

		return true;
	}

	get(): URI[] {
		return Array.from(this.cache.keys());
	}

	remove(resource: URI): void {
		this.cache.delete(resource);
	}

	clear(): void {
		this.cache.clear();
	}
}

export abstract class WorkingCopyBackupService extends Disposable implements IWorkingCopyBackupService {

	declare readonly _serviceBrand: undefined;

	private impl: WorkingCopyBackupServiceImpl | InMemoryWorkingCopyBackupService;
	private readonly pendingOperations = new Set<Promise<void>>();
	private backupPathTransition: DeferredPromise<void> | undefined;

	constructor(
		backupWorkspaceHome: URI | undefined,
		@IFileService protected fileService: IFileService,
		@ILogService private readonly logService: ILogService
	) {
		super();

		this.impl = this._register(this.initialize(backupWorkspaceHome));
	}

	private initialize(backupWorkspaceHome: URI | undefined): WorkingCopyBackupServiceImpl | InMemoryWorkingCopyBackupService {
		if (backupWorkspaceHome) {
			return new WorkingCopyBackupServiceImpl(backupWorkspaceHome, this.fileService, this.logService);
		}

		return new InMemoryWorkingCopyBackupService();
	}

	reinitialize(backupWorkspaceHome: URI | undefined): void {

		// Re-init implementation (unless we are running in-memory)
		if (this.impl instanceof WorkingCopyBackupServiceImpl) {
			if (backupWorkspaceHome) {
				this.impl.initialize(backupWorkspaceHome);
			} else {
				this.impl = new InMemoryWorkingCopyBackupService();
			}
		}
	}

	hasBackupSync(identifier: IWorkingCopyIdentifier, versionId?: number, meta?: IWorkingCopyBackupMeta): boolean {
		return this.impl.hasBackupSync(identifier, versionId, meta);
	}

	backup(identifier: IWorkingCopyIdentifier, content?: VSBufferReadableStream | VSBufferReadable, versionId?: number, meta?: IWorkingCopyBackupMeta, token?: CancellationToken): Promise<void> {
		return this.trackOperation(() => this.impl.backup(identifier, content, versionId, meta, token));
	}

	discardBackup(identifier: IWorkingCopyIdentifier, token?: CancellationToken): Promise<void> {
		return this.trackOperation(() => this.impl.discardBackup(identifier, token));
	}

	discardBackups(filter?: { except: IWorkingCopyIdentifier[] }): Promise<void> {
		return this.trackOperation(() => this.impl.discardBackups(filter));
	}

	getBackups(): Promise<IWorkingCopyIdentifier[]> {
		return this.impl.getBackups();
	}

	resolve<T extends IWorkingCopyBackupMeta>(identifier: IWorkingCopyIdentifier): Promise<IResolvedWorkingCopyBackup<T> | undefined> {
		return this.impl.resolve(identifier);
	}

	toBackupResource(identifier: IWorkingCopyIdentifier): URI {
		return this.impl.toBackupResource(identifier);
	}

	joinBackups(): Promise<void> {
		if (this.backupPathTransition) {
			return this.backupPathTransition.p.then(() => this.joinBackups());
		}
		if (this.pendingOperations.size > 0) {
			return Promise.allSettled([...this.pendingOperations]).then(() => this.impl.joinBackups());
		}
		return this.impl.joinBackups();
	}

	/** Drains current writes and defers mutations until the backup directory has been migrated. */
	async withBackupPathTransition<T>(transition: () => Promise<T>): Promise<T> {
		if (this.backupPathTransition) {
			throw new Error('Backup path transition already in progress');
		}

		const pending = this.backupPathTransition = new DeferredPromise<void>();
		try {
			await Promises.settled([...this.pendingOperations]);
			return await transition();
		} finally {
			this.backupPathTransition = undefined;
			pending.complete();
		}
	}

	private trackOperation(operation: () => Promise<void>): Promise<void> {
		const pending = this.backupPathTransition ? this.backupPathTransition.p.then(operation) : operation();
		this.pendingOperations.add(pending);
		pending.then(
			() => this.pendingOperations.delete(pending),
			() => this.pendingOperations.delete(pending)
		);
		return pending;
	}
}

class WorkingCopyBackupServiceImpl extends Disposable implements IWorkingCopyBackupService {

	private static readonly PREAMBLE_END_MARKER = '\n';
	private static readonly PREAMBLE_END_MARKER_CHARCODE = '\n'.charCodeAt(0);
	private static readonly PREAMBLE_META_SEPARATOR = ' '; // using a character that is know to be escaped in a URI as separator
	private static readonly PREAMBLE_MAX_LENGTH = 10000;

	declare readonly _serviceBrand: undefined;

	private readonly ioOperationQueues = this._register(new ResourceQueue()); // queue IO operations to ensure write/delete file order

	private ready!: Promise<WorkingCopyBackupsModel>;
	private model: WorkingCopyBackupsModel | undefined = undefined;

	constructor(
		private backupWorkspaceHome: URI,
		@IFileService private readonly fileService: IFileService,
		@ILogService private readonly logService: ILogService
	) {
		super();

		this.initialize(backupWorkspaceHome);
	}

	initialize(backupWorkspaceResource: URI): void {
		this.backupWorkspaceHome = backupWorkspaceResource;

		this.ready = this.doInitialize();
	}

	private async doInitialize(): Promise<WorkingCopyBackupsModel> {

		// Create backup model
		this.model = await WorkingCopyBackupsModel.create(this.backupWorkspaceHome, this.fileService);

		return this.model;
	}

	hasBackupSync(identifier: IWorkingCopyIdentifier, versionId?: number, meta?: IWorkingCopyBackupMeta): boolean {
		if (!this.model) {
			return false;
		}

		const backupResource = this.toBackupResource(identifier);

		return this.model.has(backupResource, versionId, meta);
	}

	async backup(identifier: IWorkingCopyIdentifier, content?: VSBufferReadable | VSBufferReadableStream, versionId?: number, meta?: IWorkingCopyBackupMeta, token?: CancellationToken): Promise<void> {
		const model = await this.ready;
		if (token?.isCancellationRequested) {
			return;
		}

		const backupResource = this.toBackupResource(identifier);
		if (model.has(backupResource, versionId, meta)) {
			// return early if backup version id matches requested one
			return;
		}

		return this.ioOperationQueues.queueFor(backupResource, async () => {
			if (token?.isCancellationRequested) {
				return;
			}

			if (model.has(backupResource, versionId, meta)) {
				// return early if backup version id matches requested one
				// this can happen when multiple backup IO operations got
				// scheduled, racing against each other.
				return;
			}

			// Encode as: Resource + META-START + Meta + END
			// and respect max length restrictions in case
			// meta is too large.
			let preamble = this.createPreamble(identifier, meta);
			if (preamble.length >= WorkingCopyBackupServiceImpl.PREAMBLE_MAX_LENGTH) {
				preamble = this.createPreamble(identifier);
			}

			// Update backup with value
			const preambleBuffer = VSBuffer.fromString(preamble);
			let backupBuffer: VSBuffer | VSBufferReadableStream | VSBufferReadable;
			if (isReadableStream(content)) {
				backupBuffer = prefixedBufferStream(preambleBuffer, content);
			} else if (content) {
				backupBuffer = prefixedBufferReadable(preambleBuffer, content);
			} else {
				backupBuffer = VSBuffer.concat([preambleBuffer, VSBuffer.fromString('')]);
			}

			if (this.fileService.hasCapability(backupResource, FileSystemProviderCapabilities.FileAtomicRename)) {
				// Never reuse a stranded sibling or delete it by name on failure: after close it
				// may belong to someone else. Recovery ignores these unpublished entries.
				const temporaryResource = backupResource.with({ path: `${backupResource.path}.${generateUuid()}${WORKING_COPY_BACKUP_TEMP_FILE_SUFFIX}` });
				await this.fileService.createFile(temporaryResource, backupBuffer, { overwrite: false });
				if (token?.isCancellationRequested) {
					return;
				}
				try {
					await this.fileService.renameFileAtomic(temporaryResource, backupResource, { overwrite: true }, token);
				} catch (error) {
					if (token?.isCancellationRequested && isCancellationError(error)) {
						return;
					}
					throw error;
				}
			} else {
				await this.fileService.writeFile(backupResource, backupBuffer);
			}

			//
			// Update model
			//
			// Note: not checking for cancellation here because a successful
			// write into the backup file should be noted in the model to
			// prevent the model being out of sync with the backup file
			await model.addFromDisk(backupResource, versionId, meta);
		});
	}

	private createPreamble(identifier: IWorkingCopyIdentifier, meta?: IWorkingCopyBackupMeta): string {
		return `${identifier.resource.toString()}${WorkingCopyBackupServiceImpl.PREAMBLE_META_SEPARATOR}${JSON.stringify({ ...meta, typeId: identifier.typeId })}${WorkingCopyBackupServiceImpl.PREAMBLE_END_MARKER}`;
	}

	async discardBackups(filter?: { except: IWorkingCopyIdentifier[] }): Promise<void> {
		const model = await this.ready;
		const except = new ResourceSet((filter?.except ?? []).map(identifier => this.toBackupResource(identifier)));
		const folders = new ResourceMap<string>();
		let homeVersion: string | undefined;

		// A shutdown snapshot never owns the whole directory: other windows can
		// publish new drafts and failed writes can leave unrelated siblings.
		await Promises.settled(model.get().map(async resource => {
			const version = model.getEntryVersion(resource);
			if (!version || except.has(resource) || !isEqual(dirname(dirname(resource)), this.backupWorkspaceHome)) {
				return;
			}
			await this.ioOperationQueues.queueFor(resource, async () => {
				if (version !== model.getEntryVersion(resource)) {
					return; // a queued write replaced this draft
				}
				try {
					const folder = dirname(resource);
					const home = await this.directoryVersion(this.backupWorkspaceHome);
					const scheme = home && await this.directoryVersion(folder);
					if (!home || !scheme || !await this.isOwnedBackup(resource, version)) {
						return;
					}
					if (!await this.deleteVerified(resource, version, home, scheme)) {
						return;
					}
					homeVersion = home;
					folders.set(folder, scheme);
				} catch (error) {
					if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
						throw error;
					}
				}
				model.remove(resource);
			});
		}));

		if (!except.size && homeVersion) {
			const home = homeVersion;
			await Promises.settled([...folders].map(([folder, version]) => this.removeEmptyFolder(folder, version, home)));
			await this.removeEmptyFolder(this.backupWorkspaceHome, home, home);
		}
	}

	private async directoryVersion(folder: URI): Promise<string | undefined> {
		const stat = await this.fileService.getProvider(folder.scheme)?.stat(folder);
		return stat?.type === FileType.Directory ? stat.entryVersion : undefined;
	}

	private async isOwnedBackup(resource: URI, version: string): Promise<boolean> {
		const stat = await this.fileService.getProvider(resource.scheme)?.stat(resource);
		if (stat?.type !== FileType.File || stat.entryVersion !== version) {
			return false;
		}

		// A hash-shaped filename is not ownership. Require the bounded preamble
		// to identify this exact path, including the type id when present.
		const preamble = await this.readPreamble(resource);
		if (!preamble) {
			return false;
		}
		try {
			const identifier = URI.parse(preamble.resource, true);
			const meta = preamble.meta === undefined ? {} : JSON.parse(preamble.meta);
			if (!meta || typeof meta !== 'object' || Array.isArray(meta) || (meta.typeId !== undefined && typeof meta.typeId !== 'string')) {
				return false;
			}
			return isEqual(this.toBackupResource({ resource: identifier, typeId: meta.typeId ?? NO_TYPE_ID }), resource);
		} catch {
			return false;
		}
	}

	private async deleteVerified(resource: URI, expectedVersion: string, homeVersion: string, schemeVersion?: string): Promise<boolean> {
		const allowed = await this.fileService.canDelete(resource, { recursive: false });
		if (allowed !== true) {
			throw allowed;
		}
		if (await this.directoryVersion(this.backupWorkspaceHome) !== homeVersion ||
			(schemeVersion && await this.directoryVersion(dirname(resource)) !== schemeVersion)) {
			return false;
		}
		// Keep the provider's final identity check. The generic delete wrapper
		// forwards only the recursive, trash and atomic options.
		const provider = this.fileService.getProvider(resource.scheme)!;
		await provider.delete(resource, { expectedVersion, recursive: false, useTrash: false, atomic: false });
		return true;
	}

	private async removeEmptyFolder(folder: URI, version: string, homeVersion: string): Promise<void> {
		try {
			if (await this.directoryVersion(this.backupWorkspaceHome) !== homeVersion || await this.directoryVersion(folder) !== version) {
				return;
			}
			const provider = this.fileService.getProvider(folder.scheme);
			if (provider && !(await provider.readdir(folder)).length) {
				await this.deleteVerified(folder, version, homeVersion);
			}
		} catch (error) {
			// Folder cleanup is best effort. A new arrival can make it nonempty
			// even after validation; never fall back to recursive deletion.
			if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
				this.logService.trace(error);
			}
		}
	}

	discardBackup(identifier: IWorkingCopyIdentifier, token?: CancellationToken): Promise<void> {
		const backupResource = this.toBackupResource(identifier);

		return this.doDiscardBackup(backupResource, token);
	}

	private async doDiscardBackup(backupResource: URI, token?: CancellationToken): Promise<void> {
		const model = await this.ready;
		if (token?.isCancellationRequested) {
			return;
		}

		return this.ioOperationQueues.queueFor(backupResource, async () => {
			if (token?.isCancellationRequested) {
				return;
			}

			// Delete backup file ignoring any file not found errors
			await this.deleteIgnoreFileNotFound(backupResource);

			//
			// Update model
			//
			// Note: not checking for cancellation here because a successful
			// delete of the backup file should be noted in the model to
			// prevent the model being out of sync with the backup file
			model.remove(backupResource);
		});
	}

	private async deleteIgnoreFileNotFound(backupResource: URI): Promise<void> {
		try {
			await this.fileService.del(backupResource, { recursive: false });
		} catch (error) {
			if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
				throw error; // re-throw any other error than file not found which is OK
			}
		}
	}

	async getBackups(): Promise<IWorkingCopyIdentifier[]> {
		const model = await this.ready;

		// Ensure to await any pending backup operations
		await this.joinBackups();

		const backups = await Promise.all(model.get().map(backupResource => this.resolveIdentifier(backupResource, model)));

		return coalesce(backups);
	}

	private async resolveIdentifier(backupResource: URI, model: WorkingCopyBackupsModel): Promise<IWorkingCopyIdentifier | undefined> {
		let res: IWorkingCopyIdentifier | undefined = undefined;

		await this.ioOperationQueues.queueFor(backupResource, async () => {
			if (!model.has(backupResource)) {
				return; // require backup to be present
			}

			const preamble = await this.readPreamble(backupResource);
			if (!preamble) {
				return;
			}

			// Try to parse the meta preamble for figuring out
			// `typeId` and `meta` if defined.
			const { typeId, meta } = this.parsePreambleMeta(preamble.meta);

			// Update model entry with now resolved meta
			model.update(backupResource, meta);

			res = {
				typeId: typeId ?? NO_TYPE_ID,
				resource: URI.parse(preamble.resource)
			};
		});

		return res;
	}

	private async readPreamble(backupResource: URI): Promise<{ resource: string; meta?: string } | undefined> {
		const contents = (await this.fileService.readFile(backupResource, { length: WorkingCopyBackupServiceImpl.PREAMBLE_MAX_LENGTH })).value.toString();
		const end = contents.indexOf(WorkingCopyBackupServiceImpl.PREAMBLE_END_MARKER);
		if (end <= 0) {
			return undefined;
		}

		const preamble = contents.substring(0, end);
		const separator = preamble.indexOf(WorkingCopyBackupServiceImpl.PREAMBLE_META_SEPARATOR);
		return separator > 0 ? { resource: preamble.substring(0, separator), meta: preamble.substring(separator + 1) } : { resource: preamble };
	}

	async resolve<T extends IWorkingCopyBackupMeta>(identifier: IWorkingCopyIdentifier): Promise<IResolvedWorkingCopyBackup<T> | undefined> {
		const backupResource = this.toBackupResource(identifier);

		const model = await this.ready;

		let res: IResolvedWorkingCopyBackup<T> | undefined = undefined;

		await this.ioOperationQueues.queueFor(backupResource, async () => {
			if (!model.has(backupResource)) {
				return; // require backup to be present
			}

			// Load the backup content and peek into the first chunk
			// to be able to resolve the meta data
			const backupStream = await this.fileService.readFileStream(backupResource);
			const peekedBackupStream = await peekStream(backupStream.value, 1);
			const firstBackupChunk = VSBuffer.concat(peekedBackupStream.buffer);

			// We have seen reports (e.g. https://github.com/microsoft/vscode/issues/78500) where
			// if VSCode goes down while writing the backup file, the file can turn empty because
			// it always first gets truncated and then written to. In this case, we will not find
			// the meta-end marker ('\n') and as such the backup can only be invalid. We bail out
			// here if that is the case.
			const preambleEndIndex = firstBackupChunk.buffer.indexOf(WorkingCopyBackupServiceImpl.PREAMBLE_END_MARKER_CHARCODE);
			if (preambleEndIndex === -1) {
				this.logService.trace(`Backup: Could not find meta end marker in ${backupResource}. The file is probably corrupt (filesize: ${backupStream.size}).`);

				return undefined;
			}

			const preambelRaw = firstBackupChunk.slice(0, preambleEndIndex).toString();

			// Extract meta data (if any)
			let meta: T | undefined;
			const metaStartIndex = preambelRaw.indexOf(WorkingCopyBackupServiceImpl.PREAMBLE_META_SEPARATOR);
			if (metaStartIndex !== -1) {
				meta = this.parsePreambleMeta(preambelRaw.substr(metaStartIndex + 1)).meta as T;
			}

			// Update model entry with now resolved meta
			model.update(backupResource, meta);

			// Build a new stream without the preamble
			const firstBackupChunkWithoutPreamble = firstBackupChunk.slice(preambleEndIndex + 1);
			let value: VSBufferReadableStream;
			if (peekedBackupStream.ended) {
				value = bufferToStream(firstBackupChunkWithoutPreamble);
			} else {
				value = prefixedBufferStream(firstBackupChunkWithoutPreamble, peekedBackupStream.stream);
			}

			res = { value, meta };
		});

		return res;
	}

	private parsePreambleMeta<T extends IWorkingCopyBackupMeta>(preambleMetaRaw: string | undefined): { typeId: string | undefined; meta: T | undefined } {
		let typeId: string | undefined = undefined;
		let meta: T | undefined = undefined;

		if (preambleMetaRaw) {
			try {
				meta = JSON.parse(preambleMetaRaw);
				typeId = meta?.typeId;

				// `typeId` is a property that we add so we
				// remove it when returning to clients.
				if (typeof meta?.typeId === 'string') {
					delete meta.typeId;

					if (isEmptyObject(meta)) {
						meta = undefined;
					}
				}
			} catch (error) {
				// ignore JSON parse errors
			}
		}

		return { typeId, meta };
	}

	toBackupResource(identifier: IWorkingCopyIdentifier): URI {
		return joinPath(this.backupWorkspaceHome, identifier.resource.scheme, hashIdentifier(identifier));
	}

	joinBackups(): Promise<void> {
		return this.ioOperationQueues.whenDrained();
	}
}

export class InMemoryWorkingCopyBackupService extends Disposable implements IWorkingCopyBackupService {

	declare readonly _serviceBrand: undefined;

	private backups = new ResourceMap<{ resource: URI; typeId: string; content: VSBuffer; meta?: IWorkingCopyBackupMeta }>();

	hasBackupSync(identifier: IWorkingCopyIdentifier, versionId?: number): boolean {
		const backupResource = this.toBackupResource(identifier);

		return this.backups.has(backupResource);
	}

	async backup(identifier: IWorkingCopyIdentifier, content?: VSBufferReadable | VSBufferReadableStream, versionId?: number, meta?: IWorkingCopyBackupMeta, token?: CancellationToken): Promise<void> {
		const backupResource = this.toBackupResource(identifier);
		this.backups.set(backupResource, {
			resource: identifier.resource,
			typeId: identifier.typeId,
			content: content instanceof VSBuffer ? content : content ? isReadableStream(content) ? await streamToBuffer(content) : readableToBuffer(content) : VSBuffer.fromString(''),
			meta
		});
	}

	async resolve<T extends IWorkingCopyBackupMeta>(identifier: IWorkingCopyIdentifier): Promise<IResolvedWorkingCopyBackup<T> | undefined> {
		const backupResource = this.toBackupResource(identifier);
		const backup = this.backups.get(backupResource);
		if (backup) {
			return { value: bufferToStream(backup.content), meta: backup.meta as T | undefined };
		}

		return undefined;
	}

	async getBackups(): Promise<IWorkingCopyIdentifier[]> {
		return Array.from(this.backups.values()).map(backup => ({ typeId: backup.typeId, resource: backup.resource }));
	}

	async discardBackup(identifier: IWorkingCopyIdentifier): Promise<void> {
		this.backups.delete(this.toBackupResource(identifier));
	}

	async discardBackups(filter?: { except: IWorkingCopyIdentifier[] }): Promise<void> {
		const except = filter?.except;
		if (Array.isArray(except) && except.length > 0) {
			const exceptMap = new ResourceMap<boolean>();
			for (const exceptWorkingCopy of except) {
				exceptMap.set(this.toBackupResource(exceptWorkingCopy), true);
			}

			for (const backup of await this.getBackups()) {
				if (!exceptMap.has(this.toBackupResource(backup))) {
					await this.discardBackup(backup);
				}
			}
		} else {
			this.backups.clear();
		}
	}

	toBackupResource(identifier: IWorkingCopyIdentifier): URI {
		// Prevent single-letter URI schemes from being normalised as drive letters.
		return URI.from({ scheme: Schemas.inMemory, path: `/backup/${identifier.resource.toString()}`, query: JSON.stringify(identifier.typeId) });
	}

	async joinBackups(): Promise<void> {
		return;
	}
}

/*
 * Exported only for testing
 */
export function hashIdentifier(identifier: IWorkingCopyIdentifier): string {

	// IMPORTANT: for backwards compatibility, ensure that
	// we ignore the `typeId` unless a value is provided.
	// To preserve previous backups without type id, we
	// need to just hash the resource. Otherwise we use
	// the type id as a seed to the resource path.
	let resource: URI;
	if (identifier.typeId.length > 0) {
		const typeIdHash = hashString(identifier.typeId);
		if (identifier.resource.path) {
			resource = joinPath(identifier.resource, typeIdHash);
		} else {
			resource = identifier.resource.with({ path: typeIdHash });
		}
	} else {
		resource = identifier.resource;
	}

	return hashPath(resource);
}

function hashPath(resource: URI): string {
	const str = resource.scheme === Schemas.file || resource.scheme === Schemas.untitled ? resource.fsPath : resource.toString();

	return hashString(str);
}

function hashString(str: string): string {
	return hash(str).toString(16);
}
