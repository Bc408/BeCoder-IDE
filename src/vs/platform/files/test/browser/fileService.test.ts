/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, raceCancellationError, timeout } from '../../../../base/common/async.js';
import { bufferToReadable, bufferToStream, VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../base/common/resources.js';
import { consumeStream, newWriteableStream, ReadableStreamEvents } from '../../../../base/common/stream.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { createFileSystemProviderError, FileChangesEvent, FileChangeType, FileOperationError, FileOperationResult, FileSystemProviderCapabilities, FileSystemProviderErrorCode, FileType, IFileAtomicDeleteOptions, IFileAtomicOptions, IFileAtomicReadOptions, IFileAtomicWriteOptions, IFileChange, IFileDeleteOptions, IFileOpenOptions, IFileReadStreamOptions, IFileSystemProviderCapabilitiesChangeEvent, IFileSystemProviderRegistrationEvent, IFileSystemProviderWithFileAtomicDeleteCapability, IFileSystemProviderWithFileAtomicReadCapability, IFileSystemProviderWithFileAtomicWriteCapability, IFileWriteOptions, IStat, isFileSystemWatcher } from '../../common/files.js';
import { FileService } from '../../common/fileService.js';
import { InMemoryFileSystemProvider } from '../../common/inMemoryFilesystemProvider.js';
import { NullFileSystemProvider } from '../common/nullFileSystemProvider.js';
import { NullLogService } from '../../../log/common/log.js';

class BufferedWriteFileSystemProvider extends InMemoryFileSystemProvider {
	override get capabilities(): FileSystemProviderCapabilities {
		return super.capabilities & ~FileSystemProviderCapabilities.FileReadWrite;
	}
}

class AtomicRenameFileSystemProvider extends InMemoryFileSystemProvider {
	override get capabilities(): FileSystemProviderCapabilities {
		return super.capabilities | FileSystemProviderCapabilities.FileAtomicRename;
	}

	async renameFileAtomic(from: URI, to: URI, options: { overwrite: boolean }): Promise<void> {
		return super.rename(from, to, options);
	}
}

suite('File Service', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('B1 迁移基础服务与桌面启动 - reads, writes and change events keep same-named sources separate', async () => {
		const service = disposables.add(new FileService(new NullLogService()));
		disposables.add(service.registerProvider('test', disposables.add(new InMemoryFileSystemProvider())));
		const first = URI.from({ scheme: 'test', path: '/竞赛 甲/练习/main.cpp' });
		const second = URI.from({ scheme: 'test', path: '/竞赛 乙/练习/main.cpp' });
		disposables.add(service.watch(first));
		disposables.add(service.watch(second));

		for (const [resource, other, text] of [[first, second, '甲'], [second, first, '乙'], [first, second, '修改甲']] as const) {
			const changed = Event.toPromise(Event.filter(service.onDidFilesChange, event => event.contains(resource, FileChangeType.UPDATED)));
			await service.writeFile(resource, VSBuffer.fromString(text));
			assert.strictEqual((await changed).affects(other), false);
		}
		assert.deepStrictEqual(await Promise.all([first, second].map(async file => (await service.readFile(file)).value.toString())), ['修改甲', '乙']);
	});

	suite('atomic move', () => {
		test('publication succeeds without re-reading metadata after the rename', async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			const source = URI.parse('test:/source');
			const target = URI.parse('test:/target');
			const provider = disposables.add(new class extends AtomicRenameFileSystemProvider {
				private published = false;
				override async renameFileAtomic(from: URI, to: URI, options: { overwrite: boolean }): Promise<void> {
					await super.renameFileAtomic(from, to, options);
					this.published = true;
				}
				override async stat(resource: URI): Promise<IStat> {
					if (this.published && isEqual(resource, target)) {
						throw new Error('metadata unavailable');
					}
					return super.stat(resource);
				}
			}());
			disposables.add(service.registerProvider('test', provider));
			await service.writeFile(source, VSBuffer.fromString('new'));
			await service.writeFile(target, VSBuffer.fromString('old'));
			await service.renameFileAtomic(source, target, { overwrite: true });
			assert.strictEqual(VSBuffer.wrap(await provider.readFile(target)).toString(), 'new');
		});

		test('rejects providers without atomic rename support before changing either file', async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			disposables.add(service.registerProvider('test', disposables.add(new InMemoryFileSystemProvider())));
			const source = URI.parse('test:/source');
			const target = URI.parse('test:/target');
			await service.writeFile(source, VSBuffer.fromString('new'));
			await service.writeFile(target, VSBuffer.fromString('old'));
			await assert.rejects(service.move(source, target, true, { atomic: true }), /atomic rename/);
			assert.deepStrictEqual([
				(await service.readFile(source)).value.toString(),
				(await service.readFile(target)).value.toString(),
			], ['new', 'old']);
		});

		test('preserves the target on rename failure and supports retry', async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			const provider = disposables.add(new class extends AtomicRenameFileSystemProvider {
				failRename = true;
				override async renameFileAtomic(from: URI, to: URI, options: { overwrite: boolean }): Promise<void> {
					if (this.failRename) {
						throw new Error('rename failed');
					}
					return super.renameFileAtomic(from, to, options);
				}
			}());
			disposables.add(service.registerProvider('test', provider));
			const source = URI.parse('test:/source');
			const target = URI.parse('test:/target');
			await service.writeFile(source, VSBuffer.fromString('new'));
			await service.writeFile(target, VSBuffer.fromString('old'));
			await assert.rejects(service.move(source, target, true, { atomic: true }), /rename failed/);
			const afterFailure = (await service.readFile(target)).value.toString();
			provider.failRename = false;
			await service.move(source, target, true, { atomic: true });

			assert.deepStrictEqual({
				afterFailure,
				afterRetry: (await service.readFile(target)).value.toString(),
				sourceExists: await service.exists(source),
			}, { afterFailure: 'old', afterRetry: 'new', sourceExists: false });
		});

		test('rejects cross-provider moves without changing either file', async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			disposables.add(service.registerProvider('test', disposables.add(new AtomicRenameFileSystemProvider())));
			disposables.add(service.registerProvider('other', disposables.add(new AtomicRenameFileSystemProvider())));
			const source = URI.parse('test:/source');
			const target = URI.parse('other:/target');
			await service.writeFile(source, VSBuffer.fromString('new'));
			await service.writeFile(target, VSBuffer.fromString('old'));
			await assert.rejects(service.move(source, target, true, { atomic: true }), /same file system provider/);
			assert.deepStrictEqual([
				(await service.readFile(source)).value.toString(),
				(await service.readFile(target)).value.toString(),
			], ['new', 'old']);
		});

		for (const sourceDirectory of [true, false]) {
			test(`rejects a ${sourceDirectory ? 'source' : 'target'} directory`, async () => {
				const service = disposables.add(new FileService(new NullLogService()));
				disposables.add(service.registerProvider('test', disposables.add(new AtomicRenameFileSystemProvider())));
				const source = URI.parse('test:/source');
				const target = URI.parse('test:/target');
				await service.createFolder(sourceDirectory ? source : target);
				await service.writeFile(sourceDirectory ? target : source, VSBuffer.fromString('preserved'));
				await assert.rejects(service.move(source, target, true, { atomic: true }), /only support/);
				assert.deepStrictEqual({
					sourceDirectory: (await service.stat(source)).isDirectory,
					targetDirectory: (await service.stat(target)).isDirectory,
					content: (await service.readFile(sourceDirectory ? target : source)).value.toString(),
				}, { sourceDirectory, targetDirectory: !sourceDirectory, content: 'preserved' });
			});
		}

		test('still requires overwrite permission', async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			disposables.add(service.registerProvider('test', disposables.add(new AtomicRenameFileSystemProvider())));
			const source = URI.parse('test:/source');
			const target = URI.parse('test:/target');
			await service.writeFile(source, VSBuffer.fromString('new'));
			await service.writeFile(target, VSBuffer.fromString('old'));
			await assert.rejects(service.move(source, target, false, { atomic: true }), error =>
				error instanceof FileOperationError && error.fileOperationResult === FileOperationResult.FILE_MOVE_CONFLICT);
			assert.strictEqual((await service.readFile(target)).value.toString(), 'old');
		});

		test('creates missing target parents for non-sibling moves', async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			disposables.add(service.registerProvider('test', disposables.add(new AtomicRenameFileSystemProvider())));
			const source = URI.parse('test:/source');
			const target = URI.parse('test:/new/parent/target');
			await service.writeFile(source, VSBuffer.fromString('content'));
			await service.move(source, target, true, { atomic: true });
			assert.deepStrictEqual({
				sourceExists: await service.exists(source),
				content: (await service.readFile(target)).value.toString(),
			}, { sourceExists: false, content: 'content' });
		});

		test('does not replace the target when the source is missing', async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			disposables.add(service.registerProvider('test', disposables.add(new AtomicRenameFileSystemProvider())));
			const target = URI.parse('test:/target');
			await service.writeFile(target, VSBuffer.fromString('old'));
			await assert.rejects(service.move(URI.parse('test:/missing'), target, true, { atomic: true }));
			assert.strictEqual((await service.readFile(target)).value.toString(), 'old');
		});

		test('does not rename after a target stat permission error', async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			const provider = disposables.add(new class extends AtomicRenameFileSystemProvider {
				denyTarget = false;
				renamed = false;
				override async stat(resource: URI) {
					if (this.denyTarget && resource.path === '/target') {
						throw createFileSystemProviderError('denied', FileSystemProviderErrorCode.NoPermissions);
					}
					return super.stat(resource);
				}
				override async renameFileAtomic(from: URI, to: URI, options: { overwrite: boolean }): Promise<void> {
					this.renamed = true;
					return super.renameFileAtomic(from, to, options);
				}
			}());
			disposables.add(service.registerProvider('test', provider));
			const source = URI.parse('test:/source');
			const target = URI.parse('test:/target');
			await service.writeFile(source, VSBuffer.fromString('new'));
			await service.writeFile(target, VSBuffer.fromString('old'));
			provider.denyTarget = true;
			await assert.rejects(service.move(source, target, true, { atomic: true }), /denied/);
			provider.denyTarget = false;
			assert.deepStrictEqual({
				renamed: provider.renamed,
				content: (await service.readFile(target)).value.toString(),
			}, { renamed: false, content: 'old' });
		});
	});

	test('resolveAll does not trace missing resources', async () => {
		const traces: (string | Error)[] = [];
		const logService = new class extends NullLogService {
			override trace(message: string | Error): void {
				traces.push(message);
			}
		}();
		const service = disposables.add(new FileService(logService));
		disposables.add(service.registerProvider('test', new class extends NullFileSystemProvider {
			override async stat(resource: URI): Promise<IStat> {
				if (resource.path === '/missing') {
					throw createFileSystemProviderError('missing', FileSystemProviderErrorCode.FileNotFound);
				}

				throw createFileSystemProviderError('unavailable', FileSystemProviderErrorCode.Unavailable);
			}
		}()));

		const result = await service.resolveAll([
			{ resource: URI.parse('test:///missing') },
			{ resource: URI.parse('test:///unavailable') },
		]);

		assert.deepStrictEqual({
			result,
			traces: traces.map(trace => trace.toString()),
		}, {
			result: [
				{ stat: undefined, success: false },
				{ stat: undefined, success: false },
			],
			traces: ['Unavailable (FileSystemError): unavailable'],
		});
	});

	test('provider registration', async () => {
		const service = disposables.add(new FileService(new NullLogService()));
		const resource = URI.parse('test://foo/bar');
		const provider = new NullFileSystemProvider();

		assert.strictEqual(await service.canHandleResource(resource), false);
		assert.strictEqual(service.hasProvider(resource), false);
		assert.strictEqual(service.getProvider(resource.scheme), undefined);

		const registrations: IFileSystemProviderRegistrationEvent[] = [];
		disposables.add(service.onDidChangeFileSystemProviderRegistrations(e => {
			registrations.push(e);
		}));

		const capabilityChanges: IFileSystemProviderCapabilitiesChangeEvent[] = [];
		disposables.add(service.onDidChangeFileSystemProviderCapabilities(e => {
			capabilityChanges.push(e);
		}));

		let registrationDisposable: IDisposable | undefined;
		let callCount = 0;
		disposables.add(service.onWillActivateFileSystemProvider(e => {
			callCount++;

			if (e.scheme === 'test' && callCount === 1) {
				e.join(new Promise(resolve => {
					registrationDisposable = service.registerProvider('test', provider);

					resolve();
				}));
			}
		}));

		assert.strictEqual(await service.canHandleResource(resource), true);
		assert.strictEqual(service.hasProvider(resource), true);
		assert.strictEqual(service.getProvider(resource.scheme), provider);

		assert.strictEqual(registrations.length, 1);
		assert.strictEqual(registrations[0].scheme, 'test');
		assert.strictEqual(registrations[0].added, true);
		assert.ok(registrationDisposable);

		assert.strictEqual(capabilityChanges.length, 0);

		provider.setCapabilities(FileSystemProviderCapabilities.FileFolderCopy);
		assert.strictEqual(capabilityChanges.length, 1);
		provider.setCapabilities(FileSystemProviderCapabilities.Readonly);
		assert.strictEqual(capabilityChanges.length, 2);

		await service.activateProvider('test');
		assert.strictEqual(callCount, 2); // activation is called again

		assert.strictEqual(service.hasCapability(resource, FileSystemProviderCapabilities.Readonly), true);
		assert.strictEqual(service.hasCapability(resource, FileSystemProviderCapabilities.FileOpenReadWriteClose), false);

		registrationDisposable.dispose();

		assert.strictEqual(await service.canHandleResource(resource), false);
		assert.strictEqual(service.hasProvider(resource), false);

		assert.strictEqual(registrations.length, 2);
		assert.strictEqual(registrations[1].scheme, 'test');
		assert.strictEqual(registrations[1].added, false);
	});

	test('watch', async () => {
		const service = disposables.add(new FileService(new NullLogService()));

		let disposeCounter = 0;
		disposables.add(service.registerProvider('test', new NullFileSystemProvider(() => {
			return toDisposable(() => {
				disposeCounter++;
			});
		})));
		await service.activateProvider('test');

		const resource1 = URI.parse('test://foo/bar1');
		const watcher1Disposable = service.watch(resource1);

		await timeout(0); // service.watch() is async
		assert.strictEqual(disposeCounter, 0);
		watcher1Disposable.dispose();
		assert.strictEqual(disposeCounter, 1);

		disposeCounter = 0;
		const resource2 = URI.parse('test://foo/bar2');
		const watcher2Disposable1 = service.watch(resource2);
		const watcher2Disposable2 = service.watch(resource2);
		const watcher2Disposable3 = service.watch(resource2);

		await timeout(0); // service.watch() is async
		assert.strictEqual(disposeCounter, 0);
		watcher2Disposable1.dispose();
		assert.strictEqual(disposeCounter, 0);
		watcher2Disposable2.dispose();
		assert.strictEqual(disposeCounter, 0);
		watcher2Disposable3.dispose();
		assert.strictEqual(disposeCounter, 1);

		disposeCounter = 0;
		const resource3 = URI.parse('test://foo/bar3');
		const watcher3Disposable1 = service.watch(resource3);
		const watcher3Disposable2 = service.watch(resource3, { recursive: true, excludes: [] });
		const watcher3Disposable3 = service.watch(resource3, { recursive: false, excludes: [], includes: [] });

		await timeout(0); // service.watch() is async
		assert.strictEqual(disposeCounter, 0);
		watcher3Disposable1.dispose();
		assert.strictEqual(disposeCounter, 1);
		watcher3Disposable2.dispose();
		assert.strictEqual(disposeCounter, 2);
		watcher3Disposable3.dispose();
		assert.strictEqual(disposeCounter, 3);

		service.dispose();
	});

	test('watch - with corelation', async () => {
		const service = disposables.add(new FileService(new NullLogService()));

		const provider = new class extends NullFileSystemProvider {
			private readonly _testOnDidChangeFile = new Emitter<readonly IFileChange[]>();
			override readonly onDidChangeFile: Event<readonly IFileChange[]> = this._testOnDidChangeFile.event;

			fireFileChange(changes: readonly IFileChange[]) {
				this._testOnDidChangeFile.fire(changes);
			}
		};

		disposables.add(service.registerProvider('test', provider));
		await service.activateProvider('test');

		const globalEvents: FileChangesEvent[] = [];
		disposables.add(service.onDidFilesChange(e => {
			globalEvents.push(e);
		}));

		const watcher0 = disposables.add(service.watch(URI.parse('test://watch/folder1'), { recursive: true, excludes: [], includes: [] }));
		assert.strictEqual(isFileSystemWatcher(watcher0), false);
		const watcher1 = disposables.add(service.watch(URI.parse('test://watch/folder2'), { recursive: true, excludes: [], includes: [], correlationId: 100 }));
		assert.strictEqual(isFileSystemWatcher(watcher1), true);
		const watcher2 = disposables.add(service.watch(URI.parse('test://watch/folder3'), { recursive: true, excludes: [], includes: [], correlationId: 200 }));
		assert.strictEqual(isFileSystemWatcher(watcher2), true);

		const watcher1Events: FileChangesEvent[] = [];
		disposables.add(watcher1.onDidChange(e => {
			watcher1Events.push(e);
		}));

		const watcher2Events: FileChangesEvent[] = [];
		disposables.add(watcher2.onDidChange(e => {
			watcher2Events.push(e);
		}));

		provider.fireFileChange([{ resource: URI.parse('test://watch/folder1'), type: FileChangeType.ADDED }]);
		provider.fireFileChange([{ resource: URI.parse('test://watch/folder2'), type: FileChangeType.ADDED, cId: 100 }]);
		provider.fireFileChange([{ resource: URI.parse('test://watch/folder2'), type: FileChangeType.ADDED, cId: 100 }]);
		provider.fireFileChange([{ resource: URI.parse('test://watch/folder3/file'), type: FileChangeType.UPDATED, cId: 200 }]);
		provider.fireFileChange([{ resource: URI.parse('test://watch/folder3'), type: FileChangeType.UPDATED, cId: 200 }]);

		provider.fireFileChange([{ resource: URI.parse('test://watch/folder4'), type: FileChangeType.ADDED, cId: 50 }]);
		provider.fireFileChange([{ resource: URI.parse('test://watch/folder4'), type: FileChangeType.ADDED, cId: 60 }]);
		provider.fireFileChange([{ resource: URI.parse('test://watch/folder4'), type: FileChangeType.ADDED, cId: 70 }]);

		assert.strictEqual(globalEvents.length, 1);
		assert.strictEqual(watcher1Events.length, 2);
		assert.strictEqual(watcher2Events.length, 2);
	});

	test('error from readFile bubbles through (https://github.com/microsoft/vscode/issues/118060) - async', async () => {
		testReadErrorBubbles(true);
	});

	test('error from readFile bubbles through (https://github.com/microsoft/vscode/issues/118060)', async () => {
		testReadErrorBubbles(false);
	});

	async function testReadErrorBubbles(async: boolean) {
		const service = disposables.add(new FileService(new NullLogService()));

		const provider = new class extends NullFileSystemProvider {
			override async stat(resource: URI): Promise<IStat> {
				return {
					mtime: Date.now(),
					ctime: Date.now(),
					size: 100,
					type: FileType.File
				};
			}

			override readFile(resource: URI): Promise<Uint8Array> {
				if (async) {
					return timeout(5, CancellationToken.None).then(() => { throw new Error('failed'); });
				}

				throw new Error('failed');
			}

			override open(resource: URI, opts: IFileOpenOptions): Promise<number> {
				if (async) {
					return timeout(5, CancellationToken.None).then(() => { throw new Error('failed'); });
				}

				throw new Error('failed');
			}

			override readFileStream(resource: URI, opts: IFileReadStreamOptions, token: CancellationToken): ReadableStreamEvents<Uint8Array> {
				if (async) {
					const stream = newWriteableStream<Uint8Array>(chunk => chunk[0]);
					timeout(5, CancellationToken.None).then(() => stream.error(new Error('failed')));

					return stream;

				}

				throw new Error('failed');
			}
		};

		disposables.add(service.registerProvider('test', provider));

		for (const capabilities of [FileSystemProviderCapabilities.FileReadWrite, FileSystemProviderCapabilities.FileReadStream, FileSystemProviderCapabilities.FileOpenReadWriteClose]) {
			provider.setCapabilities(capabilities);

			let e1;
			try {
				await service.readFile(URI.parse('test://foo/bar'));
			} catch (error) {
				e1 = error;
			}

			assert.ok(e1);

			let e2;
			try {
				const stream = await service.readFileStream(URI.parse('test://foo/bar'));
				await consumeStream(stream.value, chunk => chunk[0]);
			} catch (error) {
				e2 = error;
			}

			assert.ok(e2);
		}
	}

	test('readFileStream releases cancellation listeners when the provider throws synchronously', async () => {
		const service = disposables.add(new FileService(new NullLogService()));
		const provider = new class extends NullFileSystemProvider {
			override async stat(): Promise<IStat> {
				return { type: FileType.File, ctime: 0, mtime: 0, size: 1 };
			}

			override readFileStream(): ReadableStreamEvents<Uint8Array> {
				throw new Error('read failed');
			}
		};
		provider.setCapabilities(FileSystemProviderCapabilities.FileReadStream);
		disposables.add(service.registerProvider('test', provider));

		const emitter = disposables.add(new class extends Emitter<void> {
			get listenerCount(): number { return this._size; }
		}());
		const token: CancellationToken = {
			isCancellationRequested: false,
			onCancellationRequested: emitter.event,
		};

		const listenerCounts: number[] = [];
		for (let i = 0; i < 5; i++) {
			await assert.rejects(service.readFileStream(URI.parse('test:///resource'), undefined, token), /read failed/);
			listenerCounts.push(emitter.listenerCount);
		}

		assert.deepStrictEqual(listenerCounts, [0, 0, 0, 0, 0]);
	});

	test('readFile/readFileStream supports cancellation (https://github.com/microsoft/vscode/issues/138805)', async () => {
		const service = disposables.add(new FileService(new NullLogService()));

		let readFileStreamReady: DeferredPromise<void> | undefined = undefined;

		const provider = new class extends NullFileSystemProvider {

			override async stat(resource: URI): Promise<IStat> {
				return {
					mtime: Date.now(),
					ctime: Date.now(),
					size: 100,
					type: FileType.File
				};
			}

			override readFileStream(resource: URI, opts: IFileReadStreamOptions, token: CancellationToken): ReadableStreamEvents<Uint8Array> {
				const stream = newWriteableStream<Uint8Array>(chunk => chunk[0]);
				disposables.add(token.onCancellationRequested(() => {
					stream.error(new Error('Expected cancellation'));
					stream.end();
				}));

				readFileStreamReady!.complete();

				return stream;
			}
		};

		disposables.add(service.registerProvider('test', provider));

		provider.setCapabilities(FileSystemProviderCapabilities.FileReadStream);

		let e1;
		try {
			const cts = new CancellationTokenSource();
			readFileStreamReady = new DeferredPromise();
			const promise = service.readFile(URI.parse('test://foo/bar'), undefined, cts.token);
			await Promise.all([readFileStreamReady.p.then(() => cts.cancel()), promise]);
		} catch (error) {
			e1 = error;
		}

		assert.ok(e1);

		let e2;
		try {
			const cts = new CancellationTokenSource();
			readFileStreamReady = new DeferredPromise();
			const stream = await service.readFileStream(URI.parse('test://foo/bar'), undefined, cts.token);
			await Promise.all([readFileStreamReady.p.then(() => cts.cancel()), consumeStream(stream.value, chunk => chunk[0])]);
		} catch (error) {
			e2 = error;
		}

		assert.ok(e2);
	});

	for (const validationError of [false, true]) {
		test(`readFile waits for handle closure after ${validationError ? 'metadata failure' : 'cancellation during open'}`, async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			const cts = disposables.add(new CancellationTokenSource());
			const closeStarted = new DeferredPromise<void>();
			const finishClose = new DeferredPromise<void>();
			const calls: string[] = [];
			const provider = new class extends NullFileSystemProvider {
				override async stat(): Promise<IStat> {
					if (validationError) {
						throw new Error('metadata failed');
					}
					return { type: FileType.File, ctime: 0, mtime: 0, size: 1 };
				}

				override async open(): Promise<number> {
					calls.push('open');
					cts.cancel();
					return 42;
				}

				override async read(): Promise<number> {
					calls.push('read');
					return 0;
				}

				override async close(): Promise<void> {
					calls.push('close');
					closeStarted.complete();
					await finishClose.p;
				}
			};
			provider.setCapabilities(FileSystemProviderCapabilities.FileOpenReadWriteClose);
			disposables.add(service.registerProvider('test', provider));

			let settled = false;
			const result = service.readFile(URI.parse('test:///resource'), undefined, cts.token).finally(() => settled = true);
			const rejected = assert.rejects(result, validationError ? /metadata failed/ : /Canceled/);
			await closeStarted.p;
			const settledBeforeClose = settled;
			finishClose.complete();
			await rejected;

			assert.deepStrictEqual({ calls, settledBeforeClose }, {
				calls: ['open', 'close'],
				settledBeforeClose: false,
			});
		});
	}

	suite('safe transfers', () => {
		const source = URI.parse('source:/file');
		const target = URI.parse('target:/file');

		for (const when of ['read', 'delete'] as const) {
			test(`a cross-provider folder move preserves a new child created during ${when}`, async () => {
				const service = disposables.add(new FileService(new NullLogService()));
				const main = URI.joinPath(source, 'main.cpp');
				const late = URI.joinPath(source, 'second.cpp');
				let created = false;
				async function addChild(): Promise<void> {
					if (!created) {
						created = true;
						await service.writeFile(late, VSBuffer.fromString('keep'));
					}
				}
				disposables.add(service.registerProvider('source', disposables.add(new class extends InMemoryFileSystemProvider {
					override async read(fd: number, pos: number, data: Uint8Array, offset: number, length: number): Promise<number> {
						if (when === 'read') {
							await addChild();
						}
						return super.read(fd, pos, data, offset, length);
					}
					override async delete(resource: URI, options: IFileDeleteOptions): Promise<void> {
						if (when === 'delete' && isEqual(resource, source)) {
							await addChild();
						}
						return super.delete(resource, options);
					}
				}())));
				disposables.add(service.registerProvider('target', disposables.add(new InMemoryFileSystemProvider())));
				await service.writeFile(main, VSBuffer.fromString('copied'));
				await assert.rejects(service.move(source, target), /copied.*could not remove/i);
				assert.strictEqual((await service.readFile(late)).value.toString(), 'keep');
				assert.strictEqual((await service.readFile(URI.joinPath(target, 'main.cpp'))).value.toString(), 'copied');
				assert.strictEqual(await service.exists(URI.joinPath(target, 'second.cpp')), false);
			});
		}

		for (const replace of [false, true]) {
			test(`a cross-provider move keeps a ${replace ? 'replacement' : 'modified'} source with matching timestamps and size`, async () => {
				const service = disposables.add(new FileService(new NullLogService()));
				const main = URI.joinPath(source, 'main.cpp');
				disposables.add(service.registerProvider('source', disposables.add(new class extends InMemoryFileSystemProvider {
					override async stat(resource: URI): Promise<IStat> {
						return { ...await super.stat(resource), ctime: 1, mtime: 1 };
					}
				}())));
				disposables.add(service.registerProvider('target', disposables.add(new class extends InMemoryFileSystemProvider {
					changed = false;
					override async close(fd: number): Promise<void> {
						await super.close(fd);
						if (!this.changed) {
							this.changed = true;
							if (replace) {
								await service.del(main);
							}
							await service.writeFile(main, VSBuffer.fromString(replace ? 'old' : 'new'));
						}
					}
				}())));
				await service.writeFile(main, VSBuffer.fromString('old'));
				await assert.rejects(service.move(source, target), /copied.*could not remove/i);
				assert.strictEqual((await service.readFile(main)).value.toString(), replace ? 'old' : 'new');
				assert.strictEqual((await service.readFile(URI.joinPath(target, 'main.cpp'))).value.toString(), 'old');
			});
		}

		test('a source replaced inside the delete provider remains intact', async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			disposables.add(service.registerProvider('source', disposables.add(new class extends InMemoryFileSystemProvider {
				override async delete(resource: URI, options: IFileDeleteOptions): Promise<void> {
					await super.delete(resource, { recursive: false, atomic: false, useTrash: false });
					await super.writeFile(resource, VSBuffer.fromString('replacement').buffer, { create: true, overwrite: false, unlock: false, atomic: false });
					return super.delete(resource, options);
				}
			}())));
			disposables.add(service.registerProvider('target', disposables.add(new InMemoryFileSystemProvider())));
			await service.writeFile(source, VSBuffer.fromString('copied'));
			await assert.rejects(service.move(source, target), /copied.*could not remove/i);
			assert.deepStrictEqual(await Promise.all([source, target].map(async file => (await service.readFile(file)).value.toString())), ['replacement', 'copied']);
		});

		test('a provider without source identity still supports copy but cannot silently lose its source', async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			disposables.add(service.registerProvider('source', disposables.add(new class extends InMemoryFileSystemProvider {
				override async stat(resource: URI): Promise<IStat> {
					const { type, ctime, mtime, size } = await super.stat(resource);
					return { type, ctime, mtime, size };
				}
			}())));
			disposables.add(service.registerProvider('target', disposables.add(new InMemoryFileSystemProvider())));
			await service.writeFile(source, VSBuffer.fromString('input'));
			assert.ok((await service.canMove(source, target)) instanceof Error);
			await assert.rejects(service.move(source, target), /safely move/);
			assert.strictEqual(await service.exists(target), false);
			await service.copy(source, target);
			assert.deepStrictEqual(await Promise.all([source, target].map(async file => (await service.readFile(file)).value.toString())), ['input', 'input']);
		});

		test('a successful staged folder move removes only copied entries, bottom up', async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			const cts = disposables.add(new CancellationTokenSource());
			const deleted: [string, boolean][] = [];
			disposables.add(service.registerProvider('source', disposables.add(new class extends InMemoryFileSystemProvider {
				override async delete(resource: URI, options: IFileDeleteOptions): Promise<void> {
					deleted.push([resource.path, options.recursive]);
					return super.delete(resource, options);
				}
			}())));
			disposables.add(service.registerProvider('target', disposables.add(new InMemoryFileSystemProvider())));
			await service.writeFile(URI.joinPath(source, 'nested/main.cpp'), VSBuffer.fromString('copied'));
			await service.move(source, target, false, undefined, cts.token);
			assert.deepStrictEqual(deleted, [['/file/nested/main.cpp', false], ['/file/nested', false], ['/file', false]]);
			assert.strictEqual(await service.exists(source), false);
			assert.strictEqual((await service.readFile(URI.joinPath(target, 'nested/main.cpp'))).value.toString(), 'copied');
		});

		class ExtensionProvider extends InMemoryFileSystemProvider {
			buffered = false;
			override get capabilities(): FileSystemProviderCapabilities {
				return FileSystemProviderCapabilities.FileReadWrite | FileSystemProviderCapabilities.PathCaseSensitive | (this.buffered ? FileSystemProviderCapabilities.FileOpenReadWriteClose : 0);
			}
			override open(resource: URI, options: IFileOpenOptions): Promise<number> {
				assert.strictEqual(options.create, false, 'non-exclusive open must never be used for creation');
				return super.open(resource, options);
			}
		}

		for (const buffered of [false, true]) {
			for (const sameProvider of [false, true]) {
				test(`ordinary extension copy uses writeFile without overwriting (buffered: ${buffered}, same provider: ${sameProvider})`, async () => {
					const service = disposables.add(new FileService(new NullLogService()));
					const provider = disposables.add(new ExtensionProvider());
					disposables.add(service.registerProvider('target', provider));
					if (!sameProvider) {
						disposables.add(service.registerProvider('source', disposables.add(new InMemoryFileSystemProvider())));
					}
					const input = sameProvider ? URI.parse('target:/input') : source;
					await service.writeFile(input, VSBuffer.fromString('copied'));
					provider.buffered = buffered;
					assert.strictEqual(await service.canCopy(input, target), true);
					await service.copy(input, target);
					assert.strictEqual((await service.readFile(target)).value.toString(), 'copied');
				});
			}
		}

		test('a late extension target wins against an ordinary move without overwriting', async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			disposables.add(service.registerProvider('source', disposables.add(new InMemoryFileSystemProvider())));
			disposables.add(service.registerProvider('target', disposables.add(new class extends ExtensionProvider {
				override async writeFile(resource: URI, content: Uint8Array, options: IFileWriteOptions): Promise<void> {
					assert.deepStrictEqual([options.create, options.overwrite], [true, false]);
					await super.writeFile(resource, VSBuffer.fromString('late').buffer, options);
					return super.writeFile(resource, content, options);
				}
			}())));
			await service.writeFile(source, VSBuffer.fromString('input'));
			await assert.rejects(service.move(source, target), error => error instanceof FileOperationError && error.fileOperationResult === FileOperationResult.FILE_MOVE_CONFLICT);
			assert.deepStrictEqual(await Promise.all([source, target].map(async file => (await service.readFile(file)).value.toString())), ['input', 'late']);
		});

		test('an extension without exclusive create cannot stage or replace a file', async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			const cts = disposables.add(new CancellationTokenSource());
			disposables.add(service.registerProvider('source', disposables.add(new InMemoryFileSystemProvider())));
			disposables.add(service.registerProvider('target', disposables.add(new ExtensionProvider())));
			await service.writeFile(source, VSBuffer.fromString('input'));
			await assert.rejects(service.copy(source, target, false, cts.token), /cannot safely publish/);
			assert.strictEqual(await service.exists(target), false);
			await service.writeFile(target, VSBuffer.fromString('existing'));
			assert.ok((await service.canCopy(source, target, true)) instanceof Error);
			assert.ok((await service.canMove(source, target, true)) instanceof Error);
			await assert.rejects(service.copy(source, target, true), /cannot safely publish/);
			assert.strictEqual((await service.readFile(target)).value.toString(), 'existing');
		});

		test('a cancelled atomic publication does not rename after the last metadata read', async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			const cts = disposables.add(new CancellationTokenSource());
			const temporary = URI.parse('target:/temporary');
			const provider = disposables.add(new class extends AtomicRenameFileSystemProvider {
				cancelBeforePublish = false;
				override async stat(resource: URI): Promise<IStat> {
					if (this.cancelBeforePublish && isEqual(temporary, resource)) {
						cts.cancel();
					}
					return super.stat(resource);
				}
			}());
			disposables.add(service.registerProvider('target', provider));
			await service.writeFile(temporary, VSBuffer.fromString('new'));
			await service.writeFile(target, VSBuffer.fromString('old'));
			provider.cancelBeforePublish = true;
			await assert.rejects(service.renameFileAtomic(temporary, target, { overwrite: true }, cts.token), CancellationError);
			assert.deepStrictEqual(await Promise.all([temporary, target].map(async file => (await service.readFile(file)).value.toString())), ['new', 'old']);
		});

		for (const fail of [false, true]) {
			test(`move commits only a successful publication (failure: ${fail})`, async () => {
				const service = disposables.add(new FileService(new NullLogService()));
				const cts = disposables.add(new CancellationTokenSource());
				disposables.add(service.registerProvider('source', disposables.add(new InMemoryFileSystemProvider())));
				disposables.add(service.registerProvider('target', disposables.add(new class extends AtomicRenameFileSystemProvider {
					override async renameFileAtomic(from: URI, to: URI, options: { overwrite: boolean }): Promise<void> {
						assert.strictEqual(await service.exists(source), true);
						if (fail) {
							throw new Error('publication failed');
						}
						await super.renameFileAtomic(from, to, options);
						cts.cancel();
					}
				}())));
				await service.writeFile(source, VSBuffer.fromString('new'));
				await service.writeFile(target, VSBuffer.fromString('old'));
				const move = service.move(source, target, true, undefined, cts.token);
				if (fail) {
					await assert.rejects(move, /publication failed/);
					assert.strictEqual((await service.readFile(source)).value.toString(), 'new');
				} else {
					await move;
					assert.strictEqual(cts.token.isCancellationRequested, true);
					assert.strictEqual(await service.exists(source), false);
				}
				assert.strictEqual((await service.readFile(target)).value.toString(), fail ? 'old' : 'new');
			});
		}

		test('a failed folder listing never authorizes removing an unread source', async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			const cts = disposables.add(new CancellationTokenSource());
			disposables.add(service.registerProvider('source', disposables.add(new class extends InMemoryFileSystemProvider {
				override async readdir(): Promise<[string, FileType][]> {
					throw createFileSystemProviderError('denied', FileSystemProviderErrorCode.NoPermissions);
				}
			}())));
			disposables.add(service.registerProvider('target', disposables.add(new InMemoryFileSystemProvider())));
			const child = URI.parse('source:/file/input');
			await service.writeFile(child, VSBuffer.fromString('keep'));
			await assert.rejects(service.move(source, target, false, undefined, cts.token), /denied/);
			assert.strictEqual((await service.readFile(child)).value.toString(), 'keep');
			assert.strictEqual(await service.exists(target), false);
		});

		for (const mode of ['copy', 'move'] as const) {
			for (const folder of [false, true]) {
				test(`cancelled ${mode} preserves ${folder ? 'concurrent children' : 'the original target'}`, async () => {
					const service = disposables.add(new FileService(new NullLogService()));
					const cts = disposables.add(new CancellationTokenSource());
					const input = folder ? URI.parse('source:/file/input') : source;
					const protectedFile = folder ? URI.parse('target:/file/other.cpp') : target;
					disposables.add(service.registerProvider('source', disposables.add(new class extends InMemoryFileSystemProvider {
						override async read(fd: number, pos: number, data: Uint8Array, offset: number, length: number): Promise<number> {
							if (folder) {
								await service.writeFile(protectedFile, VSBuffer.fromString('keep'));
							}
							cts.cancel();
							return super.read(fd, pos, data, offset, length);
						}
					}())));
					disposables.add(service.registerProvider('target', disposables.add(new AtomicRenameFileSystemProvider())));
					await service.writeFile(input, VSBuffer.fromString('source'));
					if (!folder) {
						await service.writeFile(target, VSBuffer.fromString('keep'));
					}
					await assert.rejects(mode === 'copy' ? service.copy(source, target, !folder, cts.token) : service.move(source, target, !folder, undefined, cts.token), CancellationError);
					assert.deepStrictEqual(await Promise.all([input, protectedFile].map(async file => (await service.readFile(file)).value.toString())), ['source', 'keep']);
				});
			}

			test(`cancelled ${mode} never unlinks a replacement made during close`, async () => {
				const service = disposables.add(new FileService(new NullLogService()));
				const cts = disposables.add(new CancellationTokenSource());
				disposables.add(service.registerProvider('source', disposables.add(new InMemoryFileSystemProvider())));
				const provider = disposables.add(new class extends InMemoryFileSystemProvider {
					opened!: URI;
					override open(resource: URI, options: IFileOpenOptions): Promise<number> {
						this.opened = resource;
						return super.open(resource, options);
					}
					override async close(fd: number): Promise<void> {
						await super.close(fd);
						await this.delete(this.opened, { recursive: false, useTrash: false, atomic: false });
						await this.writeFile(this.opened, VSBuffer.fromString('replacement').buffer, { create: true, overwrite: false, unlock: false, atomic: false });
						cts.cancel();
					}
				}());
				disposables.add(service.registerProvider('target', provider));
				await service.writeFile(source, VSBuffer.fromString('source'));
				await assert.rejects(mode === 'copy' ? service.copy(source, target, false, cts.token) : service.move(source, target, false, undefined, cts.token), CancellationError);
				assert.strictEqual(VSBuffer.wrap(await provider.readFile(provider.opened)).toString(), 'replacement');
				assert.strictEqual((await service.readFile(source)).value.toString(), 'source');
				assert.strictEqual(await service.exists(target), false);
			});

			test(`${mode} never overwrites another writer publishing after validation`, async () => {
				const service = disposables.add(new FileService(new NullLogService()));
				const destination = disposables.add(new InMemoryFileSystemProvider());
				disposables.add(service.registerProvider('source', disposables.add(new class extends InMemoryFileSystemProvider {
					override async open(resource: URI, options: IFileOpenOptions): Promise<number> {
						await destination.writeFile(target, VSBuffer.fromString('concurrent').buffer, { create: true, overwrite: false, unlock: false, atomic: false });
						return super.open(resource, options);
					}
				}())));
				disposables.add(service.registerProvider('target', destination));
				await service.writeFile(source, VSBuffer.fromString('new'));
				await assert.rejects(service[mode](source, target, false), error => error instanceof FileOperationError && error.fileOperationResult === FileOperationResult.FILE_MOVE_CONFLICT);
				assert.deepStrictEqual(await Promise.all([source, target].map(async file => (await service.readFile(file)).value.toString())), ['new', 'concurrent']);
			});

			test(`${mode} rejects unsupported replacement before touching either file`, async () => {
				const service = disposables.add(new FileService(new NullLogService()));
				const cts = disposables.add(new CancellationTokenSource());
				disposables.add(service.registerProvider('source', disposables.add(new InMemoryFileSystemProvider())));
				const destination = disposables.add(new InMemoryFileSystemProvider());
				disposables.add(service.registerProvider('target', destination));
				await service.writeFile(source, VSBuffer.fromString('new'));
				await service.writeFile(target, VSBuffer.fromString('old'));
				await assert.rejects(mode === 'copy' ? service.copy(source, target, true, cts.token) : service.move(source, target, true, undefined, cts.token), /cannot safely publish/);
				assert.deepStrictEqual(await Promise.all([source, target].map(async file => (await service.readFile(file)).value.toString())), ['new', 'old']);
				assert.deepStrictEqual(await destination.readdir(URI.parse('target:/')), [['file', FileType.File]]);
			});

			test(`${mode} publishes a completed transfer before deleting the source`, async () => {
				const service = disposables.add(new FileService(new NullLogService()));
				const cts = disposables.add(new CancellationTokenSource());
				disposables.add(service.registerProvider('source', disposables.add(new InMemoryFileSystemProvider())));
				disposables.add(service.registerProvider('target', disposables.add(new InMemoryFileSystemProvider())));
				await service.writeFile(source, VSBuffer.fromString('new'));
				await (mode === 'copy' ? service.copy(source, target, false, cts.token) : service.move(source, target, false, undefined, cts.token));
				assert.strictEqual((await service.readFile(target)).value.toString(), 'new');
				assert.strictEqual(await service.exists(source), mode === 'copy');
			});

			test(`concurrent ${mode} never replaces the first successful transfer without permission`, async () => {
				const service = disposables.add(new FileService(new NullLogService()));
				const opened = new DeferredPromise<void>();
				const resume = new DeferredPromise<void>();
				const second = URI.parse('source:/second');
				disposables.add(service.registerProvider('source', disposables.add(new class extends InMemoryFileSystemProvider {
					override async open(resource: URI, options: IFileOpenOptions): Promise<number> {
						if (isEqual(source, resource)) {
							opened.complete();
							await resume.p;
						}
						return super.open(resource, options);
					}
				}())));
				disposables.add(service.registerProvider('target', disposables.add(new InMemoryFileSystemProvider())));
				await service.writeFile(source, VSBuffer.fromString('first'));
				await service.writeFile(second, VSBuffer.fromString('second'));
				const firstTransfer = service[mode](source, target, false);
				await opened.p;
				const secondTransfer = service[mode](second, target, false);
				const results = Promise.allSettled([firstTransfer, secondTransfer]);
				await service.stat(second);
				resume.complete();
				assert.deepStrictEqual((await results).map(result => result.status), ['fulfilled', 'rejected']);
				assert.deepStrictEqual(await Promise.all([target, second].map(async file => (await service.readFile(file)).value.toString())), ['first', 'second']);
			});
		}
	});

	for (const mode of ['copy', 'move'] as const) {
		test(`cancelling a ${mode} across providers stops the transfer and removes the partial target`, async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			const cts = disposables.add(new CancellationTokenSource());
			const sourceProvider = disposables.add(new class extends InMemoryFileSystemProvider {
				reads = 0;
				override async read(fd: number, pos: number, data: Uint8Array, offset: number, length: number): Promise<number> {
					this.reads++;
					cts.cancel();
					return super.read(fd, pos, data, offset, length);
				}
			}());
			disposables.add(service.registerProvider('source', sourceProvider));
			disposables.add(service.registerProvider('target', disposables.add(new InMemoryFileSystemProvider())));
			const source = URI.parse('source:/large');
			const target = URI.parse('target:/large');
			await service.writeFile(source, VSBuffer.alloc(1024 * 1024));

			await assert.rejects(mode === 'copy' ? service.copy(source, target, false, cts.token) : service.move(source, target, false, undefined, cts.token), CancellationError);

			assert.deepStrictEqual({
				reads: sourceProvider.reads,
				sourceExists: await service.exists(source),
				targetExists: await service.exists(target),
			}, { reads: 1, sourceExists: true, targetExists: false });
		});
	}

	test('cancelling a copy that waits for another copy of the same target keeps the other copy', async () => {
		const service = disposables.add(new FileService(new NullLogService()));
		const cts = disposables.add(new CancellationTokenSource());
		const firstOpening = new DeferredPromise<void>();
		const releaseFirst = new DeferredPromise<void>();
		disposables.add(service.registerProvider('source', disposables.add(new class extends InMemoryFileSystemProvider {
			override async open(resource: URI, opts: IFileOpenOptions): Promise<number> {
				if (resource.path === '/first') {
					firstOpening.complete();
					await releaseFirst.p;
				}
				return super.open(resource, opts);
			}
		}())));
		disposables.add(service.registerProvider('target', disposables.add(new InMemoryFileSystemProvider())));
		const target = URI.parse('target:/file');
		await service.writeFile(URI.parse('source:/first'), VSBuffer.fromString('first'));
		await service.writeFile(URI.parse('source:/second'), VSBuffer.fromString('second'));

		// The first copy holds the write queue of the target before creating it,
		// so the second copy still finds the target missing and waits in the queue
		const first = service.copy(URI.parse('source:/first'), target, false);
		await firstOpening.p;
		const second = service.copy(URI.parse('source:/second'), target, false, cts.token);
		await timeout(0);
		cts.cancel();
		releaseFirst.complete();

		await first;
		await assert.rejects(second, CancellationError);
		assert.strictEqual((await service.readFile(target)).value.toString(), 'first');
	});

	test('cancelling a folder copy across providers removes the folder it created', async () => {
		const service = disposables.add(new FileService(new NullLogService()));
		const cts = disposables.add(new CancellationTokenSource());
		disposables.add(service.registerProvider('source', disposables.add(new class extends InMemoryFileSystemProvider {
			override async read(fd: number, pos: number, data: Uint8Array, offset: number, length: number): Promise<number> {
				cts.cancel();
				return super.read(fd, pos, data, offset, length);
			}
		}())));
		disposables.add(service.registerProvider('target', disposables.add(new InMemoryFileSystemProvider())));
		for (const name of ['a', 'b']) {
			await service.writeFile(URI.parse(`source:/folder/${name}`), VSBuffer.alloc(1024 * 1024));
		}

		await assert.rejects(service.copy(URI.parse('source:/folder'), URI.parse('target:/folder'), false, cts.token), CancellationError);

		assert.strictEqual(await service.exists(URI.parse('target:/folder')), false);
	});

	test('cancelling a copy from a provider that reads whole files stops the read', async () => {
		const service = disposables.add(new FileService(new NullLogService()));
		const cts = disposables.add(new CancellationTokenSource());
		const readStarted = new DeferredPromise<void>();
		let readCancelled = false;
		disposables.add(service.registerProvider('source', disposables.add(new class extends InMemoryFileSystemProvider {
			override get capabilities(): FileSystemProviderCapabilities {
				return FileSystemProviderCapabilities.FileReadWrite | FileSystemProviderCapabilities.PathCaseSensitive;
			}

			override async readFile(resource: URI, opts?: IFileAtomicReadOptions, token?: CancellationToken): Promise<Uint8Array> {
				readStarted.complete();
				if (!token) {
					throw new Error('The read cannot be cancelled without a token');
				}

				try {
					return await raceCancellationError(new DeferredPromise<Uint8Array>().p, token);
				} catch (error) {
					readCancelled = true;
					throw error;
				}
			}
		}())));
		disposables.add(service.registerProvider('target', disposables.add(new InMemoryFileSystemProvider())));
		const source = URI.parse('source:/large');
		const target = URI.parse('target:/large');
		await service.writeFile(source, VSBuffer.alloc(1024));

		const copy = service.copy(source, target, false, cts.token);
		await readStarted.p;
		cts.cancel();
		await assert.rejects(copy, CancellationError);

		assert.deepStrictEqual({
			readCancelled,
			targetExists: await service.exists(target),
		}, { readCancelled: true, targetExists: false });
	});

	test('enforced atomic read/write/delete', async () => {
		const service = disposables.add(new FileService(new NullLogService()));

		const atomicResource = URI.parse('test://foo/bar/atomic');
		const nonAtomicResource = URI.parse('test://foo/nonatomic');

		let atomicReadCounter = 0;
		let atomicWriteCounter = 0;
		let atomicDeleteCounter = 0;

		const provider = new class extends NullFileSystemProvider implements IFileSystemProviderWithFileAtomicReadCapability, IFileSystemProviderWithFileAtomicWriteCapability, IFileSystemProviderWithFileAtomicDeleteCapability {

			override async stat(resource: URI): Promise<IStat> {
				return {
					type: FileType.File,
					ctime: Date.now(),
					mtime: Date.now(),
					size: 0
				};
			}

			override async readFile(resource: URI, opts?: IFileAtomicReadOptions): Promise<Uint8Array> {
				if (opts?.atomic) {
					atomicReadCounter++;
				}
				return new Uint8Array();
			}

			override readFileStream(resource: URI, opts: IFileReadStreamOptions, token: CancellationToken): ReadableStreamEvents<Uint8Array> {
				return newWriteableStream<Uint8Array>(chunk => chunk[0]);
			}

			enforceAtomicReadFile(resource: URI): boolean {
				return isEqual(resource, atomicResource);
			}

			override async writeFile(resource: URI, content: Uint8Array, opts: IFileAtomicWriteOptions): Promise<void> {
				if (opts.atomic) {
					atomicWriteCounter++;
				}
			}

			enforceAtomicWriteFile(resource: URI): IFileAtomicOptions | false {
				return isEqual(resource, atomicResource) ? { postfix: '.tmp' } : false;
			}

			override async delete(resource: URI, opts: IFileAtomicDeleteOptions): Promise<void> {
				if (opts.atomic) {
					atomicDeleteCounter++;
				}
			}

			enforceAtomicDelete(resource: URI): IFileAtomicOptions | false {
				return isEqual(resource, atomicResource) ? { postfix: '.tmp' } : false;
			}
		};

		provider.setCapabilities(
			FileSystemProviderCapabilities.FileReadWrite |
			FileSystemProviderCapabilities.FileOpenReadWriteClose |
			FileSystemProviderCapabilities.FileReadStream |
			FileSystemProviderCapabilities.FileAtomicRead |
			FileSystemProviderCapabilities.FileAtomicWrite |
			FileSystemProviderCapabilities.FileAtomicDelete
		);

		disposables.add(service.registerProvider('test', provider));

		await service.readFile(atomicResource);
		await service.readFile(nonAtomicResource);
		await service.readFileStream(atomicResource);
		await service.readFileStream(nonAtomicResource);

		await service.writeFile(atomicResource, VSBuffer.fromString(''));
		await service.writeFile(nonAtomicResource, VSBuffer.fromString(''));

		await service.writeFile(atomicResource, bufferToStream(VSBuffer.fromString('')));
		await service.writeFile(nonAtomicResource, bufferToStream(VSBuffer.fromString('')));

		await service.writeFile(atomicResource, bufferToReadable(VSBuffer.fromString('')));
		await service.writeFile(nonAtomicResource, bufferToReadable(VSBuffer.fromString('')));

		await service.del(atomicResource);
		await service.del(nonAtomicResource);

		assert.strictEqual(atomicReadCounter, 2);
		assert.strictEqual(atomicWriteCounter, 3);
		assert.strictEqual(atomicDeleteCounter, 1);
	});

	for (const [writeFails, streamFails] of [[false, false], [true, false], [false, true], [true, true]]) {
		test(`buffered stream waits for pending writes before closing (write error: ${writeFails}, stream error: ${streamFails})`, async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			const writeStarted = new DeferredPromise<void>();
			const finishWrite = new DeferredPromise<void>();
			const writeFinished = new DeferredPromise<void>();
			const events: string[] = [];
			const provider = new class extends NullFileSystemProvider {
				override async stat(): Promise<IStat> {
					return { type: FileType.File, ctime: 0, mtime: 0, size: 0 };
				}

				override async open(): Promise<number> {
					return 1;
				}

				override async write(_fd: number, _pos: number, _data: Uint8Array, _offset: number, length: number): Promise<number> {
					events.push('write started');
					writeStarted.complete();
					await finishWrite.p;
					events.push('write finished');
					writeFinished.complete();
					if (writeFails) {
						throw new Error('write failed');
					}
					return length;
				}

				override async close(): Promise<void> {
					events.push('close');
				}
			};
			provider.setCapabilities(FileSystemProviderCapabilities.FileOpenReadWriteClose);
			disposables.add(service.registerProvider('test', provider));

			const stream = newWriteableStream<VSBuffer>(chunks => VSBuffer.concat(chunks));
			disposables.add(toDisposable(() => stream.destroy()));
			stream.write(VSBuffer.fromString('content'));
			if (streamFails) {
				stream.error(new Error('stream failed'));
			}
			stream.end();

			const result = service.writeFile(URI.parse('test:///file'), stream).then(
				() => 'success',
				(error: Error) => error.message
			);
			await writeStarted.p;
			await timeout(0);
			finishWrite.complete();
			const outcome = await result;
			await writeFinished.p;

			const expectedError = streamFails ? 'stream failed' : writeFails ? 'write failed' : undefined;
			assert.deepStrictEqual({
				events,
				outcome: expectedError ? outcome.includes(expectedError) : outcome
			}, {
				events: ['write started', 'write finished', 'close'],
				outcome: expectedError ? true : 'success'
			});
		});
	}

	test('buffered stream serializes buffered chunks and completes partial writes', async () => {
		const service = disposables.add(new FileService(new NullLogService()));
		const writes: { pos: number; offset: number; length: number }[] = [];
		let activeWrites = 0;
		let maxActiveWrites = 0;
		const provider = disposables.add(new class extends BufferedWriteFileSystemProvider {
			override async write(fd: number, pos: number, data: Uint8Array, offset: number, length: number): Promise<number> {
				writes.push({ pos, offset, length });
				maxActiveWrites = Math.max(maxActiveWrites, ++activeWrites);
				try {
					await timeout(0);
					return await super.write(fd, pos, data, offset, Math.min(2, length));
				} finally {
					activeWrites--;
				}
			}
		}());
		disposables.add(service.registerProvider('test', provider));

		const stream = newWriteableStream<VSBuffer>(null);
		disposables.add(toDisposable(() => stream.destroy()));
		stream.write(VSBuffer.fromString('abc'));
		stream.write(VSBuffer.fromString('defg'));
		stream.end();

		const resource = URI.parse('test:///file');
		const stat = await service.writeFile(resource, stream);

		assert.deepStrictEqual({
			writes,
			maxActiveWrites,
			size: stat.size,
			content: VSBuffer.wrap(await provider.readFile(resource)).toString()
		}, {
			writes: [
				{ pos: 0, offset: 0, length: 3 },
				{ pos: 2, offset: 2, length: 1 },
				{ pos: 3, offset: 0, length: 4 },
				{ pos: 5, offset: 2, length: 2 }
			],
			maxActiveWrites: 1,
			size: 7,
			content: 'abcdefg'
		});
	});

	test('buffered stream resumes a producer waiting on backpressure across multiple chunks', async () => {
		const service = disposables.add(new FileService(new NullLogService()));
		const writes: { pos: number; content: string }[] = [];
		const provider = disposables.add(new class extends BufferedWriteFileSystemProvider {
			override async write(fd: number, pos: number, data: Uint8Array, offset: number, length: number): Promise<number> {
				writes.push({ pos, content: VSBuffer.wrap(data.subarray(offset, offset + length)).toString() });
				await timeout(0);
				return super.write(fd, pos, data, offset, length);
			}
		}());
		disposables.add(service.registerProvider('test', provider));

		const stream = newWriteableStream<VSBuffer>(chunks => VSBuffer.concat(chunks), { highWaterMark: 0 });
		disposables.add(toDisposable(() => stream.destroy()));
		const resource = URI.parse('test:///file');
		const result = service.writeFile(resource, stream);
		let backpressureCount = 0;
		const producer = (async () => {
			for (const chunk of ['one', 'two', 'three']) {
				const pending = stream.write(VSBuffer.fromString(chunk));
				if (pending) {
					backpressureCount++;
				}
				await pending;
			}
			stream.end();
		})();
		await Promise.all([result, producer]);

		assert.deepStrictEqual({
			writes,
			backpressureCount,
			content: VSBuffer.wrap(await provider.readFile(resource)).toString()
		}, {
			writes: [
				{ pos: 0, content: 'one' },
				{ pos: 3, content: 'two' },
				{ pos: 6, content: 'three' }
			],
			backpressureCount: 3,
			content: 'onetwothree'
		});
	});

	test('buffered stream writes the peeked prefix before resuming the remaining chunks', async () => {
		const service = disposables.add(new FileService(new NullLogService()));
		const writes: { pos: number; content: string }[] = [];
		const provider = disposables.add(new class extends InMemoryFileSystemProvider {
			override async write(fd: number, pos: number, data: Uint8Array, offset: number, length: number): Promise<number> {
				writes.push({ pos, content: VSBuffer.wrap(data.subarray(offset, offset + length)).toString() });
				await timeout(0);
				return super.write(fd, pos, data, offset, length);
			}
		}());
		disposables.add(service.registerProvider('test', provider));

		const stream = newWriteableStream<VSBuffer>(chunks => VSBuffer.concat(chunks), { highWaterMark: 0 });
		disposables.add(toDisposable(() => stream.destroy()));
		const resource = URI.parse('test:///file');
		const result = service.writeFile(resource, stream);
		const producer = (async () => {
			for (const chunk of ['a', 'b', 'c', 'd', 'ef', 'gh']) {
				await stream.write(VSBuffer.fromString(chunk));
			}
			stream.end();
		})();
		await Promise.all([result, producer]);

		assert.deepStrictEqual({
			writes,
			content: VSBuffer.wrap(await provider.readFile(resource)).toString()
		}, {
			writes: [
				{ pos: 0, content: 'abcd' },
				{ pos: 4, content: 'ef' },
				{ pos: 6, content: 'gh' }
			],
			content: 'abcdefgh'
		});
	});

	for (const failure of ['write', 'stream']) {
		test(`buffered stream releases the write queue after a ${failure} failure`, async () => {
			const service = disposables.add(new FileService(new NullLogService()));
			const writeStarted = new DeferredPromise<void>();
			const finishWrite = new DeferredPromise<void>();
			const events: string[] = [];
			const provider = disposables.add(new class extends BufferedWriteFileSystemProvider {
				override async open(resource: URI, options: IFileOpenOptions): Promise<number> {
					const fd = await super.open(resource, options);
					events.push(`open ${fd}`);
					return fd;
				}

				override async write(fd: number, pos: number, data: Uint8Array, offset: number, length: number): Promise<number> {
					events.push(`write ${fd}`);
					if (fd === 0) {
						writeStarted.complete();
						await finishWrite.p;
						if (failure === 'write') {
							throw new Error('write failed');
						}
					}
					return super.write(fd, pos, data, offset, length);
				}

				override async close(fd: number): Promise<void> {
					await super.close(fd);
					events.push(`close ${fd}`);
				}
			}());
			disposables.add(service.registerProvider('test', provider));

			const stream = newWriteableStream<VSBuffer>(chunks => VSBuffer.concat(chunks));
			disposables.add(toDisposable(() => stream.destroy()));
			stream.write(VSBuffer.fromString('first'));
			if (failure === 'stream') {
				stream.error(new Error('stream failed'));
			}
			stream.end();

			const resource = URI.parse('test:///file');
			const firstResult = assert.rejects(service.writeFile(resource, stream), new RegExp(`${failure} failed`));
			await writeStarted.p;
			const nextStream = bufferToStream(VSBuffer.fromString('recovery'));
			disposables.add(toDisposable(() => nextStream.destroy()));
			const nextResult = service.writeFile(resource, nextStream);
			await timeout(0);
			const eventsBeforeRelease = events.slice();
			finishWrite.complete();
			await Promise.all([firstResult, nextResult]);

			assert.deepStrictEqual({
				eventsBeforeRelease,
				events,
				content: VSBuffer.wrap(await provider.readFile(resource)).toString()
			}, {
				eventsBeforeRelease: ['open 0', 'write 0'],
				events: ['open 0', 'write 0', 'close 0', 'open 1', 'write 1', 'close 1'],
				content: 'recovery'
			});
		});
	}

	test('buffered stream closes an empty stream without writing', async () => {
		const service = disposables.add(new FileService(new NullLogService()));
		const events: string[] = [];
		const provider = disposables.add(new class extends BufferedWriteFileSystemProvider {
			override async write(fd: number, pos: number, data: Uint8Array, offset: number, length: number): Promise<number> {
				events.push('write');
				return super.write(fd, pos, data, offset, length);
			}

			override async close(fd: number): Promise<void> {
				await super.close(fd);
				events.push('close');
			}
		}());
		disposables.add(service.registerProvider('test', provider));

		const stream = bufferToStream(VSBuffer.alloc(0));
		disposables.add(toDisposable(() => stream.destroy()));
		const resource = URI.parse('test:///file');
		const stat = await service.writeFile(resource, stream);

		assert.deepStrictEqual({
			events,
			size: stat.size,
			content: VSBuffer.wrap(await provider.readFile(resource)).toString()
		}, {
			events: ['close'],
			size: 0,
			content: ''
		});
	});

});
