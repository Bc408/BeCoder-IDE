/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { createCommandUri, IMarkdownString } from '../../../../../base/common/htmlContent.js';
import { markdownEscapeEscapedIcons } from '../../../../../base/common/iconLabels.js';
import { marked, type Token } from '../../../../../base/common/marked/marked.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/virtualScheduling/index.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDialogService, IPrompt } from '../../../../../platform/dialogs/common/dialogs.js';
import { AllowedExtensionsService } from '../../../../../platform/extensionManagement/common/allowedExtensionsService.js';
import { AllowedExtensionsConfigKey, IAllowedExtensionsService, IExtensionGalleryService, IGalleryExtension, InstallExtensionResult } from '../../../../../platform/extensionManagement/common/extensionManagement.js';
import { IExtensionsScannerService } from '../../../../../platform/extensionManagement/common/extensionsScannerService.js';
import { ExtensionType, IExtensionManifest, TargetPlatform } from '../../../../../platform/extensions/common/extensions.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { InMemoryStorageService, IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { UriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentityService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustRequestService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { testWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { TestContextService, TestProductService, TestUserDataProfileService } from '../../../../test/common/workbenchTestServices.js';
import { IExtensionManifestPropertiesService } from '../../../extensions/common/extensionManifestPropertiesService.js';
import { IUserDataProfileService } from '../../../userDataProfile/common/userDataProfile.js';
import { IExtensionManagementServer, IExtensionManagementServerService, IProfileAwareExtensionManagementService, IResourceExtension, IWorkbenchExtensionManagementService } from '../../common/extensionManagement.js';
import { ExtensionManagementService } from '../../common/extensionManagementService.js';

const injectedCommandUri = 'command:workbench.action.files.newUntitledFile';
const detailsLink = 'https://marketplace.example/items?itemName=pub.ext';
const publisherLink = 'https://marketplace.example/publishers/pub';
const verifyPublisherLink = 'https://aka.ms/vscode-verify-publisher';

function collectLinks(tokens: Token[] | undefined, links: string[] = []): string[] {
	for (const token of tokens ?? []) {
		if (token.type === 'link') {
			links.push(token.href);
		}
		collectLinks((token as { tokens?: Token[] }).tokens, links);
		collectLinks((token as { items?: Token[] }).items, links);
	}
	return links;
}

function aGalleryExtension(overrides: Partial<IGalleryExtension> = {}): IGalleryExtension {
	return {
		type: 'gallery',
		name: 'ext',
		identifier: { id: 'pub.ext' },
		version: '1.0.0',
		displayName: 'Ext',
		publisherId: 'pub-id',
		publisher: 'pub',
		publisherDisplayName: 'Pub',
		private: false,
		properties: {} as IGalleryExtension['properties'],
		detailsLink,
		publisherLink,
		...overrides
	} as IGalleryExtension;
}

const localServer: IExtensionManagementServer = {
	id: 'local',
	label: 'local',
	extensionManagementService: <IProfileAwareExtensionManagementService>{
		onInstallExtension: Event.None,
		onDidInstallExtensions: Event.None,
		onUninstallExtension: Event.None,
		onDidUninstallExtension: Event.None,
		onDidChangeProfile: Event.None,
		onDidUpdateExtensionMetadata: Event.None,
		onProfileAwareDidInstallExtensions: Event.None,
		onProfileAwareDidUninstallExtension: Event.None,
		onProfileAwareDidUpdateExtensionMetadata: Event.None,
	},
};

suite('ExtensionManagementService - publisher trust dialog', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	let testObject: ExtensionManagementService;
	let prompts: IPrompt<void>[];
	let manifest: IExtensionManifest;
	let otherExtensions: IGalleryExtension[];

	setup(() => {
		prompts = [];
		manifest = { name: 'ext', publisher: 'pub', version: '1.0.0', engines: { vscode: '*' } };
		otherExtensions = [];
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IFileService, disposables.add(new FileService(new NullLogService())));
		instantiationService.stub(IProductService, TestProductService);
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(IAllowedExtensionsService, disposables.add(new AllowedExtensionsService(TestProductService, instantiationService.get(IConfigurationService))));
		instantiationService.stub(IWorkspaceContextService, new TestContextService());
		instantiationService.stub(IStorageService, disposables.add(new InMemoryStorageService()));
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IExtensionManagementServerService, <Partial<IExtensionManagementServerService>>{
			localExtensionManagementServer: localServer,
			webExtensionManagementServer: null,
		});
		instantiationService.stub(IExtensionGalleryService, <Partial<IExtensionGalleryService>>{
			getManifest: async () => manifest,
			getExtensions: async () => otherExtensions
		});
		instantiationService.stub(IDialogService, <Partial<IDialogService>>{
			prompt: async <T>(prompt: IPrompt<T>) => {
				prompts.push(prompt as IPrompt<void>);
				return { result: undefined };
			}
		});
		testObject = disposables.add(instantiationService.createInstance(ExtensionManagementService));
		instantiationService.stub(IWorkbenchExtensionManagementService, testObject);
	});

	async function requestTrust(extension: IGalleryExtension): Promise<IMarkdownString> {
		prompts.length = 0;
		await testObject.requestPublisherTrust([{ extension, options: {} }]);
		assert.strictEqual(prompts.length, 1);
		const custom = prompts[0].custom;
		const markdown = custom && typeof custom === 'object' ? custom.markdownDetails?.[0].markdown : undefined;
		assert.ok(markdown);
		return markdown;
	}

	test('links the extension and the publisher to their gallery pages', async () => {
		const markdown = await requestTrust(aGalleryExtension({ displayName: 'My Extension', publisherDisplayName: 'My Publisher' }));

		assert.deepStrictEqual(collectLinks(marked.lexer(markdown.value)), [detailsLink, publisherLink, publisherLink, verifyPublisherLink]);
	});

	test('crafted names cannot add links', async () => {
		const names = [
			`Name](${injectedCommandUri})[x`,
			`Name](https://evil.example/login)[x`,
			`<${injectedCommandUri}>`,
			`<a href="https://evil.example">Name</a>`,
			'Name\n> quote',
			'Name\n1. item',
		];
		for (const name of names) {
			const markdown = await requestTrust(aGalleryExtension({ displayName: name, publisherDisplayName: name }));

			assert.deepStrictEqual(collectLinks(marked.lexer(markdown.value)), [detailsLink, publisherLink, publisherLink, verifyPublisherLink], name);
		}
	});

	test('crafted names cannot add links when the extension has no gallery links', async () => {
		const names = [
			`Name](${injectedCommandUri})[x`,
			'Visit https://evil.example/x now',
			'www.evil.example',
			'mail@evil.example',
		];
		for (const name of names) {
			const markdown = await requestTrust(aGalleryExtension({ displayName: name, publisherDisplayName: name, publisherLink: undefined }));

			assert.deepStrictEqual(collectLinks(marked.lexer(markdown.value)), [detailsLink, verifyPublisherLink], name);
		}
	});

	test('names cannot render theme icons', async () => {
		const markdown = await requestTrust(aGalleryExtension({ displayName: 'Name $(verified-filled)', publisherDisplayName: 'Name $(verified-filled)' }));

		const html = marked.parse(markdownEscapeEscapedIcons(markdown.value), { async: false });
		assert.ok(!/(^|[^\\])\$\(verified-filled\)/.test(html), html);
	});

	test('only the extension.open command is trusted and the link to packed extensions keeps working', async () => {
		manifest = { ...manifest, extensionPack: ['other.pack'] };
		otherExtensions = [aGalleryExtension({ identifier: { id: 'other.pack', uuid: 'other-uuid' }, name: 'pack', publisher: 'other', publisherDisplayName: 'Other' })];
		const markdown = await requestTrust(aGalleryExtension({ publisherDisplayName: `Name](${injectedCommandUri})[x` }));

		assert.deepStrictEqual({ isTrusted: markdown.isTrusted, commandLinks: collectLinks(marked.lexer(markdown.value)).filter(link => link.startsWith('command:')) }, {
			isTrusted: { enabledCommands: ['extension.open'] },
			commandLinks: [createCommandUri('extension.open', 'pub.ext', 'extensionPack').toString()],
		});
	});
});

suite('ExtensionManagementService - resource installation', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const context = new TestContextService(testWorkspace(URI.parse('inmemory:/workspace')));
	const location = context.getWorkspace().folders[0].toResource('extension');
	const options = { isWorkspaceScoped: true };
	let service: ExtensionManagementService;
	let storage: InMemoryStorageService;
	let fileService: FileService;
	let scans: number;
	let scanned: IResourceExtension;
	let onTrust: () => void;
	let requests: number;
	let results: InstallExtensionResult[];
	let servers: { localExtensionManagementServer: IExtensionManagementServer | null; webExtensionManagementServer: IExtensionManagementServer | null };

	function resource(id = 'pub.ext', version = '1.0.0'): IResourceExtension {
		const [publisher, name] = id.split('.');
		return { type: 'resource', identifier: { id }, location, manifest: { publisher, name, version, engines: { vscode: '*' } } };
	}

	setup(async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(location.scheme, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.createFolder(location);
		const product = { ...TestProductService, protectedExtensions: ['becoder.notebook'], extensionBlacklist: ['blocked.ext'] };
		const configuration = new TestConfigurationService({ [AllowedExtensionsConfigKey]: { '*': true, 'pub.ext': ['1.0.0'], 'denied.ext': false } });
		instantiationService.stub(IProductService, product);
		instantiationService.stub(IConfigurationService, configuration);
		instantiationService.stub(IAllowedExtensionsService, disposables.add(new AllowedExtensionsService(product, configuration)));
		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(IUriIdentityService, disposables.add(new UriIdentityService(fileService)));
		instantiationService.stub(IUserDataProfileService, new TestUserDataProfileService());
		instantiationService.stub(IWorkspaceContextService, context);
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		instantiationService.stub(ILogService, new NullLogService());
		storage = disposables.add(new InMemoryStorageService());
		instantiationService.stub(IStorageService, storage);
		servers = { localExtensionManagementServer: localServer, webExtensionManagementServer: null };
		instantiationService.stub(IExtensionManagementServerService, servers);
		instantiationService.stub(IExtensionManifestPropertiesService, { canExecuteOnWeb: () => false });
		scans = 0;
		scanned = resource();
		instantiationService.stub(IExtensionsScannerService, <Partial<IExtensionsScannerService>>{
			scanExistingExtension: async (uri, type) => {
				scans++;
				assert.strictEqual(uri.toString(), location.toString());
				assert.strictEqual(type, ExtensionType.User);
				return { ...scanned, type, isBuiltin: false, targetPlatform: TargetPlatform.UNIVERSAL, metadata: undefined, isValid: true, validations: [], preRelease: false, forceAutoUpdate: false };
			}
		});
		requests = 0;
		onTrust = () => { };
		instantiationService.stub(IWorkspaceTrustRequestService, <Partial<IWorkspaceTrustRequestService>>{
			requestWorkspaceTrust: async () => {
				requests++;
				onTrust();
				return true;
			}
		});
		service = disposables.add(instantiationService.createInstance(ExtensionManagementService));
		results = [];
		disposables.add(service.onDidInstallExtensions(e => results.push(...e)));
	});

	async function assertRejectedBeforeInstall(extension: IResourceExtension, isWorkspaceScoped = true): Promise<void> {
		const reason = await service.canInstall(extension);
		const error: unknown = await service.installResourceExtension(extension, { isWorkspaceScoped }).catch(error => error);
		assert.ok(error instanceof Error);
		assert.ok(reason !== true);
		assert.strictEqual(error.message, reason.value);
		assert.strictEqual(requests, 0);
		assert.strictEqual(scans, 0);
		assert.deepStrictEqual(results, []);
		await assertEmpty();
	}

	async function assertEmpty(): Promise<void> {
		assert.deepStrictEqual(await service.getInstalledWorkspaceExtensions(true), []);
		assert.strictEqual(storage.get('workspaceExtensions.locations', StorageScope.WORKSPACE), undefined);
		assert.ok(results.every(result => !result.local));
	}

	test('refuses protected and blocked resources before asking for trust or persisting', async () => {
		for (const id of ['BeCoder.NoteBook', 'Blocked.Ext', 'denied.ext']) {
			scanned = resource(id);
			await assertRejectedBeforeInstall(scanned);
			await assertRejectedBeforeInstall(scanned, false);
		}
	});

	test('refuses a manifest that disagrees with the resource identifier', async () => {
		const extension = { ...resource('becoder.notebook'), identifier: resource().identifier };
		await assertRejectedBeforeInstall(extension);
	});

	test('rejects an unavailable host with the same reason as canInstall', async () => {
		servers.localExtensionManagementServer = null;
		servers.webExtensionManagementServer = { ...localServer, id: 'web' };
		await assertRejectedBeforeInstall(scanned);
	});

	test('installs an ordinary resource with a case-equivalent rescan and persists its location', async () => {
		onTrust = () => scanned = resource('Pub.Ext');
		const extension = await service.installResourceExtension(resource(), options);
		assert.strictEqual(extension.identifier.id, 'Pub.Ext');
		assert.deepStrictEqual(await service.getInstalledWorkspaceExtensions(false), [extension]);
		assert.deepStrictEqual(service.getInstalledWorkspaceExtensionLocations().map(uri => uri.toString()), [location.toString()]);
		assert.deepStrictEqual(results.map(result => result.local), [extension]);
	});

	for (const [change, replacement] of [
		['a protected ID', resource('BeCoder.Notebook')],
		['another allowed ID', resource('other.ext')],
		['a disallowed version', resource('pub.ext', '2.0.0')],
		['a mismatched manifest', { ...resource('becoder.notebook'), identifier: resource().identifier }],
	] as const) {
		test(`rejects ${change} on rescan after workspace trust without writing`, async () => {
			onTrust = () => scanned = replacement;
			await assert.rejects(service.installResourceExtension(resource(), options));
			assert.strictEqual(requests, 1);
			assert.strictEqual(results.length, 1);
			assert.ok(results[0].error);
			await assertEmpty();
		});
	}

	test('a failed replacement preserves the installed resource and its saved location', async () => {
		const original = await service.installResourceExtension(resource(), options);
		const stored = storage.get('workspaceExtensions.locations', StorageScope.WORKSPACE);
		onTrust = () => scanned = resource('other.ext');
		await assert.rejects(service.installResourceExtension(resource(), options));
		assert.deepStrictEqual(await service.getInstalledWorkspaceExtensions(true), [original]);
		assert.strictEqual(storage.get('workspaceExtensions.locations', StorageScope.WORKSPACE), stored);
	});

	for (const id of ['becoder.notebook', 'pub.ext']) {
		test(`checks identity before enabling a recovered workspace extension: ${id}`, async () => {
			const enabled: string[] = [];
			disposables.add(service.onDidEnableExtensions(extensions => enabled.push(...extensions.map(e => e.identifier.id))));
			scanned = { ...resource(), manifest: { ...resource().manifest, main: './missing.js' } };
			const original = await service.installResourceExtension(scanned, options);
			assert.strictEqual(original.isValid, false);
			scanned = resource(id);
			await runWithFakedTimers({}, async () => {
				const changed = Event.toPromise(fileService.onDidFilesChange);
				await fileService.createFile(URI.joinPath(location, 'package.json'));
				await changed;
				await timeout(1001); // Advance virtual time past the file change throttle.
			});
			assert.strictEqual(scans, 2);
			assert.deepStrictEqual(enabled, id === 'pub.ext' ? [id] : []);
			assert.deepStrictEqual((await service.getInstalledWorkspaceExtensions(true)).map(e => e.identifier.id), ['pub.ext']);
		});
	}

	test('a policy denial is not evidence of publisher trust', () => {
		assert.strictEqual(service.isPublisherTrusted(aGalleryExtension({ identifier: { id: 'denied.ext', uuid: 'denied-uuid' }, publisher: 'denied' })), false);
		assert.strictEqual(service.isPublisherTrusted(aGalleryExtension()), true);
	});
});
