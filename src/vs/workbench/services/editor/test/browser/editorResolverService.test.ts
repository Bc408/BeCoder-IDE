/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { Barrier } from '../../../../../base/common/async.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { EditorPart } from '../../../../browser/parts/editor/editorPart.js';
import { DEFAULT_EDITOR_ASSOCIATION, IUntypedEditorInput } from '../../../../common/editor.js';
import { DiffEditorInput } from '../../../../common/editor/diffEditorInput.js';
import { IExtensionService } from '../../../extensions/common/extensions.js';
import { EditorResolverService } from '../../browser/editorResolverService.js';
import { IEditorGroupsService } from '../../common/editorGroupsService.js';
import { IEditorResolverService, ResolvedStatus, RegisteredEditorPriority, diffEditorsAssociationsSettingId, editorsAssociationsSettingId } from '../../common/editorResolverService.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { FileOperationError, FileOperationResult } from '../../../../../platform/files/common/files.js';
import { NotificationPriority } from '../../../../../platform/notification/common/notification.js';
import { TestExtensionService, TestFileService } from '../../../../test/common/workbenchTestServices.js';
import { createEditorPart, ITestInstantiationService, TestFileEditorInput, TestServiceAccessor, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';

suite('EditorResolverService', () => {

	const TEST_EDITOR_INPUT_ID = 'testEditorInputForEditorResolverService';
	const disposables = new DisposableStore();

	teardown(() => disposables.clear());

	ensureNoDisposablesAreLeakedInTestSuite();

	async function createEditorResolverService(instantiationService: ITestInstantiationService = workbenchInstantiationService(undefined, disposables)): Promise<[EditorPart, EditorResolverService, TestServiceAccessor]> {
		const part = await createEditorPart(instantiationService, disposables);
		instantiationService.stub(IEditorGroupsService, part);

		const editorResolverService = instantiationService.createInstance(EditorResolverService);
		instantiationService.stub(IEditorResolverService, editorResolverService);
		disposables.add(editorResolverService);

		return [part, editorResolverService, instantiationService.createInstance(TestServiceAccessor)];
	}

	function constructDisposableFileEditorInput(uri: URI, typeId: string, store: DisposableStore): TestFileEditorInput {
		const editor = new TestFileEditorInput(uri, typeId);
		store.add(editor);
		return editor;
	}

	const MAX_FILE_SIZE = 64 * 1024;
	const SIZE_LIMITED_EDITOR_ID = 'vscode.markdown.editor';
	const CONDITIONAL_EDITOR_ID = 'test.conditionalEditor';

	function registerEditor(service: EditorResolverService, id: string, options: { priority?: RegisteredEditorPriority; when?: string; maxFileSize?: number } = {}): void {
		disposables.add(service.registerEditor(id === DEFAULT_EDITOR_ASSOCIATION.id ? '*' : '*.md', {
			id,
			label: id,
			priority: options.priority ?? RegisteredEditorPriority.option,
			when: ContextKeyExpr.deserialize(options.when),
			maxFileSize: options.maxFileSize,
		}, {}, {
			createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, id, disposables) }),
			createDiffEditorInput: ({ original, modified }) => ({
				editor: constructDisposableFileEditorInput(modified.resource ?? original.resource!, id, disposables),
			}),
		}));
	}

	function registerSizeLimitedEditors(service: EditorResolverService): void {
		registerEditor(service, DEFAULT_EDITOR_ASSOCIATION.id);
		registerEditor(service, SIZE_LIMITED_EDITOR_ID, { maxFileSize: MAX_FILE_SIZE });
	}

	async function resolveTypeId(service: EditorResolverService, part: EditorPart, input: IUntypedEditorInput): Promise<string> {
		const result = await service.resolveEditor(input, part.activeGroup);
		if (typeof result === 'number') {
			assert.fail(`Expected editor to resolve, got ${result}`);
		}
		return result.editor.typeId;
	}

	test('E2 按需启用 Markdown 可视化编辑 - maxFileSize limits automatic opens only', async () => {
		let size = 0;
		const fileService = disposables.add(new class extends TestFileService {
			override async stat(resource: URI) {
				return { ...await super.stat(resource), size };
			}
		}());
		const configurationService = new TestConfigurationService({ [editorsAssociationsSettingId]: { '*.md': SIZE_LIMITED_EDITOR_ID } });
		const instantiation = workbenchInstantiationService({ fileService: () => fileService, configurationService: () => configurationService }, disposables);
		const [part, service, accessor] = await createEditorResolverService(instantiation);
		registerSizeLimitedEditors(service);
		const notify = sinon.spy(accessor.notificationService, 'notify');
		const resource = URI.file('/large.md');
		const auto = async (bytes: number) => {
			size = bytes;
			return resolveTypeId(service, part, { resource });
		};
		assert.deepStrictEqual([await auto(65535), await auto(65536), await auto(65537)], [SIZE_LIMITED_EDITOR_ID, SIZE_LIMITED_EDITOR_ID, DEFAULT_EDITOR_ASSOCIATION.id]);
		assert.strictEqual(notify.lastCall.args[0].priority, NotificationPriority.SILENT);
		assert.strictEqual(await resolveTypeId(service, part, { resource, options: { override: SIZE_LIMITED_EDITOR_ID } }), SIZE_LIMITED_EDITOR_ID);
		assert.strictEqual(notify.callCount, 1);
		assert.deepStrictEqual(service.getAllUserAssociations(), [{ filenamePattern: '*.md', viewType: SIZE_LIMITED_EDITOR_ID }]);
	});

	test('maxFileSize checks use unsaved UTF-8 content and both sides of a diff', async () => {
		const configurationService = new TestConfigurationService({
			[editorsAssociationsSettingId]: { '*.md': SIZE_LIMITED_EDITOR_ID },
			[diffEditorsAssociationsSettingId]: { '*.md': SIZE_LIMITED_EDITOR_ID },
		});
		const [part, service, accessor] = await createEditorResolverService(workbenchInstantiationService({ configurationService: () => configurationService }, disposables));
		registerSizeLimitedEditors(service);
		const original = URI.file('/original.md');
		const modified = URI.file('/modified.md');
		const text = '中'.repeat(21845); // 65,535 UTF-8 bytes
		disposables.add(accessor.modelService.createModel(text + 'ab', null, original));
		disposables.add(accessor.modelService.createModel(text + 'a', null, modified));
		assert.strictEqual(await resolveTypeId(service, part, { resource: modified }), SIZE_LIMITED_EDITOR_ID);
		assert.strictEqual(await resolveTypeId(service, part, { resource: original }), DEFAULT_EDITOR_ASSOCIATION.id);
		const diff = { original: { resource: original }, modified: { resource: modified } };
		assert.strictEqual(await resolveTypeId(service, part, { ...diff }), DEFAULT_EDITOR_ASSOCIATION.id);
		assert.strictEqual(await resolveTypeId(service, part, { original: diff.modified, modified: diff.original }), DEFAULT_EDITOR_ASSOCIATION.id);
		assert.strictEqual(await resolveTypeId(service, part, { ...diff, options: { override: SIZE_LIMITED_EDITOR_ID } }), SIZE_LIMITED_EDITOR_ID);
	});

	test('maxFileSize checks allow new files but propagate other file errors', async () => {
		let operation = FileOperationResult.FILE_NOT_FOUND;
		const fileService = disposables.add(new class extends TestFileService {
			override async stat(_resource: URI): Promise<never> {
				throw new FileOperationError('Size check failed', operation);
			}
		}());
		const configurationService = new TestConfigurationService({ [editorsAssociationsSettingId]: { '*.md': SIZE_LIMITED_EDITOR_ID } });
		const [part, service] = await createEditorResolverService(workbenchInstantiationService({ fileService: () => fileService, configurationService: () => configurationService }, disposables));
		registerSizeLimitedEditors(service);
		assert.strictEqual(await resolveTypeId(service, part, { resource: URI.file('/new.md') }), SIZE_LIMITED_EDITOR_ID);
		operation = FileOperationResult.FILE_PERMISSION_DENIED;
		await assert.rejects(service.resolveEditor({ resource: URI.file('/denied.md') }, part.activeGroup), /Size check failed/);
	});

	async function createConditionalEditorResolverService() {
		const configurationService = new TestConfigurationService({ [editorsAssociationsSettingId]: { '*.md': CONDITIONAL_EDITOR_ID } });
		const contextKeyService = disposables.add(new ContextKeyService(configurationService));
		const condition = contextKeyService.createKey<boolean>('isEditContextSupported', false);
		const [part, service] = await createEditorResolverService(workbenchInstantiationService({ configurationService: () => configurationService, contextKeyService: () => contextKeyService }, disposables));
		registerEditor(service, DEFAULT_EDITOR_ASSOCIATION.id);
		registerEditor(service, CONDITIONAL_EDITOR_ID, { when: 'isEditContextSupported' });
		return { part, service, condition };
	}

	test('Editors whose when clause is false are not offered and their associations use the text editor', async () => {
		const { part, service, condition } = await createConditionalEditorResolverService();
		const resource = URI.file('/conditional.md');
		assert.deepStrictEqual(service.getEditors(resource).map(editor => editor.id), [DEFAULT_EDITOR_ASSOCIATION.id]);
		assert.deepStrictEqual(service.getEditors().map(editor => editor.id), [DEFAULT_EDITOR_ASSOCIATION.id]);
		assert.strictEqual(await resolveTypeId(service, part, { resource }), DEFAULT_EDITOR_ASSOCIATION.id);
		assert.strictEqual(await service.resolveEditor({ resource, options: { override: CONDITIONAL_EDITOR_ID } }, part.activeGroup), ResolvedStatus.NONE);
		condition.set(true);
		assert.ok(service.getEditors(resource).some(editor => editor.id === CONDITIONAL_EDITOR_ID));
		assert.strictEqual(await resolveTypeId(service, part, { resource }), CONDITIONAL_EDITOR_ID);
	});

	test('An association with an editor whose when clause is false uses the text editor even when another default editor matches', async () => {
		const { part, service } = await createConditionalEditorResolverService();
		registerEditor(service, 'other.default.editor', { priority: RegisteredEditorPriority.default });
		assert.strictEqual(await resolveTypeId(service, part, { resource: URI.file('/other.md') }), DEFAULT_EDITOR_ASSOCIATION.id);
	});

	test('Optional Markdown editor leaves source, preview and unrelated file associations alone', async () => {
		const [part, service] = await createEditorResolverService();
		registerSizeLimitedEditors(service);
		registerEditor(service, 'vscode.markdown.preview.editor');
		const resource = URI.file('/readme.md');
		assert.strictEqual(await resolveTypeId(service, part, { resource }), DEFAULT_EDITOR_ASSOCIATION.id);
		assert.strictEqual(await resolveTypeId(service, part, { resource, options: { override: 'vscode.markdown.preview.editor' } }), 'vscode.markdown.preview.editor');
		for (const extension of ['txt', 'pdf', 'bcnb']) {
			assert.deepStrictEqual(service.getEditors(URI.file(`/document.${extension}`)).map(editor => editor.id), [DEFAULT_EDITOR_ASSOCIATION.id]);
		}
	});

	test('a PDF opened on first launch waits for the bundled editor without a cached association', async () => {
		const extensionsRegistered = new Barrier();
		const instantiationService = workbenchInstantiationService({}, disposables);
		instantiationService.stub(IExtensionService, new class extends TestExtensionService {
			override whenInstalledExtensionsRegistered() {
				return extensionsRegistered.wait();
			}
		});
		const [part, service] = await createEditorResolverService(instantiationService);
		registerEditor(service, DEFAULT_EDITOR_ASSOCIATION.id);
		const resolution = resolveTypeId(service, part, { resource: URI.file('/contest.pdf') });
		disposables.add(service.registerEditor('*.pdf', {
			id: 'pdf.view', label: 'PDF', priority: RegisteredEditorPriority.default
		}, {}, {
			createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, 'pdf.view', disposables) })
		}));
		extensionsRegistered.open();
		assert.strictEqual(await resolution, 'pdf.view');
	});

	test('Editor registered while waiting for extensions on startup is resolved #325506', async () => {
		const extensionsRegistered = new Barrier();
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({
				[editorsAssociationsSettingId]: {
					'*.md': 'CUSTOM_MD_EDITOR'
				}
			})
		}, disposables);
		instantiationService.stub(IExtensionService, new class extends TestExtensionService {
			override whenInstalledExtensionsRegistered() {
				return extensionsRegistered.wait();
			}
		});
		const [part, service] = await createEditorResolverService(instantiationService);
		registerEditor(service, DEFAULT_EDITOR_ASSOCIATION.id);

		const resolution = service.resolveEditor({ resource: URI.file('test.md') }, part.activeGroup);

		// Simulates an extension contributed editor that is registered when extension points are handled
		disposables.add(service.registerEditor('*.md', {
			id: 'CUSTOM_MD_EDITOR',
			label: 'Custom Markdown Editor',
			priority: RegisteredEditorPriority.option
		}, {}, {
			createEditorInput: ({ resource }) => ({ editor: new TestFileEditorInput(resource, 'testCustomMarkdownEditorInput') })
		}));
		extensionsRegistered.open();

		const result = await resolution;
		if (typeof result === 'number') {
			assert.fail(`Expected editor to resolve, got ${result}`);
		}
		disposables.add(result.editor);
		assert.deepStrictEqual({ typeId: result.editor.typeId, override: result.options?.override }, { typeId: 'testCustomMarkdownEditorInput', override: 'CUSTOM_MD_EDITOR' });
	});

	function constructDisposableDiffEditorInput(accessor: TestServiceAccessor, original: { readonly resource?: URI }, modified: { readonly resource?: URI }, typeId: string): DiffEditorInput {
		return accessor.instantiationService.createInstance(
			DiffEditorInput,
			'name',
			'description',
			constructDisposableFileEditorInput(original.resource ?? URI.from({ scheme: Schemas.untitled }), typeId, disposables),
			constructDisposableFileEditorInput(modified.resource ?? URI.from({ scheme: Schemas.untitled }), typeId, disposables),
			undefined);
	}

	test('Simple Resolve', async () => {
		const [part, service] = await createEditorResolverService();
		const registeredEditor = service.registerEditor('*.test',
			{
				id: 'TEST_EDITOR',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: new TestFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID) }),
			}
		);

		const resultingResolution = await service.resolveEditor({ resource: URI.file('my://resource-basics.test') }, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(resultingResolution.editor.typeId, TEST_EDITOR_INPUT_ID);
			resultingResolution.editor.dispose();
		}
		registeredEditor.dispose();
	});

	test('Untitled Resolve', async () => {
		const UNTITLED_TEST_EDITOR_INPUT_ID = 'UNTITLED_TEST_INPUT';
		const [part, service] = await createEditorResolverService();
		const registeredEditor = service.registerEditor('*.test',
			{
				id: 'TEST_EDITOR',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: new TestFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID) }),
				createUntitledEditorInput: ({ resource, options }, group) => ({ editor: new TestFileEditorInput((resource ? resource : URI.from({ scheme: Schemas.untitled })), UNTITLED_TEST_EDITOR_INPUT_ID) }),
			}
		);

		// Untyped untitled - no resource
		let resultingResolution = await service.resolveEditor({ resource: undefined }, part.activeGroup);
		assert.ok(resultingResolution);
		// We don't expect untitled to match the *.test glob
		assert.strictEqual(typeof resultingResolution, 'number');

		// Untyped untitled - with untitled resource
		resultingResolution = await service.resolveEditor({ resource: URI.from({ scheme: Schemas.untitled, path: 'foo.test' }) }, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(resultingResolution.editor.typeId, UNTITLED_TEST_EDITOR_INPUT_ID);
			resultingResolution.editor.dispose();
		}

		// Untyped untitled - file resource with forceUntitled
		resultingResolution = await service.resolveEditor({ resource: URI.file('/fake.test'), forceUntitled: true }, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(resultingResolution.editor.typeId, UNTITLED_TEST_EDITOR_INPUT_ID);
			resultingResolution.editor.dispose();
		}

		registeredEditor.dispose();
	});

	test('Side by side Resolve', async () => {
		const [part, service] = await createEditorResolverService();
		const registeredEditorPrimary = service.registerEditor('*.test-primary',
			{
				id: 'TEST_EDITOR_PRIMARY',
				label: 'Test Editor Label Primary',
				detail: 'Test Editor Details Primary',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: constructDisposableFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID, disposables) }),
			}
		);

		const registeredEditorSecondary = service.registerEditor('*.test-secondary',
			{
				id: 'TEST_EDITOR_SECONDARY',
				label: 'Test Editor Label Secondary',
				detail: 'Test Editor Details Secondary',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: constructDisposableFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID, disposables) }),
			}
		);

		const resultingResolution = await service.resolveEditor({
			primary: { resource: URI.file('my://resource-basics.test-primary') },
			secondary: { resource: URI.file('my://resource-basics.test-secondary') }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(resultingResolution.editor.typeId, 'workbench.editorinputs.sidebysideEditorInput');
			resultingResolution.editor.dispose();
		} else {
			assert.fail();
		}
		registeredEditorPrimary.dispose();
		registeredEditorSecondary.dispose();
	});

	test('Diff editor Resolve', async () => {
		const [part, service, accessor] = await createEditorResolverService();
		const registeredEditor = service.registerEditor('*.test-diff',
			{
				id: 'TEST_EDITOR',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: constructDisposableFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original, options }, group) => ({
					editor: accessor.instantiationService.createInstance(
						DiffEditorInput,
						'name',
						'description',
						constructDisposableFileEditorInput(URI.parse(original.toString()), TEST_EDITOR_INPUT_ID, disposables),
						constructDisposableFileEditorInput(URI.parse(modified.toString()), TEST_EDITOR_INPUT_ID, disposables),
						undefined)
				})
			}
		);

		const resultingResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource-basics.test-diff') },
			modified: { resource: URI.file('my://resource-basics.test-diff') }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(resultingResolution.editor.typeId, 'workbench.editors.diffEditorInput');
			resultingResolution.editor.dispose();
		} else {
			assert.fail();
		}
		registeredEditor.dispose();
	});

	test('Diff editor Resolve - Falls back to editor associations', async () => {
		const CUSTOM_EDITOR_INPUT_ID = 'testCustomEditorInput';
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({
				[editorsAssociationsSettingId]: {
					'*.test-diff-association': 'TEST_EDITOR'
				}
			})
		}, disposables);
		const [part, service, accessor] = await createEditorResolverService(instantiationService);
		let customDiffCounter = 0;
		let defaultDiffCounter = 0;

		const defaultRegisteredEditor = service.registerEditor('*',
			{
				id: 'default',
				label: 'Default Editor',
				detail: 'Default',
				priority: RegisteredEditorPriority.builtin
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, TEST_EDITOR_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original }) => {
					defaultDiffCounter++;
					return { editor: constructDisposableDiffEditorInput(accessor, original, modified, TEST_EDITOR_INPUT_ID) };
				}
			}
		);

		const customRegisteredEditor = service.registerEditor('*.test-diff-association',
			{
				id: 'TEST_EDITOR',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.option
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, CUSTOM_EDITOR_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original }) => {
					customDiffCounter++;
					return { editor: constructDisposableDiffEditorInput(accessor, original, modified, CUSTOM_EDITOR_INPUT_ID) };
				}
			}
		);

		const resultingResolution = await service.resolveEditor({
			original: { resource: URI.file('resource-basics.test-diff-association') },
			modified: { resource: URI.file('resource-basics.test-diff-association') }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(customDiffCounter, 1);
			assert.strictEqual(defaultDiffCounter, 0);
			resultingResolution.editor.dispose();
		} else {
			assert.fail();
		}

		defaultRegisteredEditor.dispose();
		customRegisteredEditor.dispose();
	});

	test('Diff editor Resolve - Diff associations override editor associations', async () => {
		const EDITOR_ASSOCIATION_INPUT_ID = 'testEditorAssociationInput';
		const DIFF_ASSOCIATION_INPUT_ID = 'testDiffAssociationInput';
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({
				[editorsAssociationsSettingId]: {
					'*.test-diff-association': 'TEST_EDITOR'
				},
				[diffEditorsAssociationsSettingId]: {
					'*.test-diff-association': 'TEST_DIFF_EDITOR'
				}
			})
		}, disposables);
		const [part, service, accessor] = await createEditorResolverService(instantiationService);
		let editorAssociationDiffCounter = 0;
		let diffAssociationDiffCounter = 0;

		const editorAssociationRegisteredEditor = service.registerEditor('*.test-diff-association',
			{
				id: 'TEST_EDITOR',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.option
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, EDITOR_ASSOCIATION_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original }) => {
					editorAssociationDiffCounter++;
					return { editor: constructDisposableDiffEditorInput(accessor, original, modified, EDITOR_ASSOCIATION_INPUT_ID) };
				}
			}
		);

		const diffAssociationRegisteredEditor = service.registerEditor('*.test-diff-association',
			{
				id: 'TEST_DIFF_EDITOR',
				label: 'Test Diff Editor Label',
				detail: 'Test Diff Editor Details',
				priority: RegisteredEditorPriority.option
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, DIFF_ASSOCIATION_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original }) => {
					diffAssociationDiffCounter++;
					return { editor: constructDisposableDiffEditorInput(accessor, original, modified, DIFF_ASSOCIATION_INPUT_ID) };
				}
			}
		);

		const diffResolution = await service.resolveEditor({
			original: { resource: URI.file('resource-basics.test-diff-association') },
			modified: { resource: URI.file('resource-basics.test-diff-association') }
		}, part.activeGroup);
		assert.ok(diffResolution);
		assert.notStrictEqual(typeof diffResolution, 'number');
		if (diffResolution !== ResolvedStatus.ABORT && diffResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(editorAssociationDiffCounter, 0);
			assert.strictEqual(diffAssociationDiffCounter, 1);
			diffResolution.editor.dispose();
		} else {
			assert.fail();
		}

		const editorResolution = await service.resolveEditor({ resource: URI.file('resource-basics.test-diff-association') }, part.activeGroup);
		assert.ok(editorResolution);
		assert.notStrictEqual(typeof editorResolution, 'number');
		if (editorResolution !== ResolvedStatus.ABORT && editorResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(editorResolution.editor.typeId, EDITOR_ASSOCIATION_INPUT_ID);
			editorResolution.editor.dispose();
		} else {
			assert.fail();
		}

		editorAssociationRegisteredEditor.dispose();
		diffAssociationRegisteredEditor.dispose();
	});

	test('Diff editor Resolve - editorAssociations does not force a `never` diff editor', async () => {
		const DEFAULT_DIFF_INPUT_ID = 'testDefaultDiffInput';
		const NEVER_DIFF_INPUT_ID = 'testNeverDiffInput';
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({
				[editorsAssociationsSettingId]: {
					'*.test-never-diff': 'NEVER_DIFF_EDITOR'
				}
			})
		}, disposables);
		const [part, service, accessor] = await createEditorResolverService(instantiationService);
		let defaultDiffCounter = 0;
		let neverDiffCounter = 0;

		const defaultRegisteredEditor = service.registerEditor('*',
			{
				id: 'default',
				label: 'Default Editor',
				detail: 'Default',
				priority: RegisteredEditorPriority.builtin
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, TEST_EDITOR_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original }) => {
					defaultDiffCounter++;
					return { editor: constructDisposableDiffEditorInput(accessor, original, modified, DEFAULT_DIFF_INPUT_ID) };
				}
			}
		);

		// An editor that handles the normal editor but explicitly opts out of diffs via a `never` priority.
		const neverDiffRegisteredEditor = service.registerEditor('*.test-never-diff',
			{
				id: 'NEVER_DIFF_EDITOR',
				label: 'Never Diff Editor Label',
				detail: 'Never Diff Editor Details',
				priority: {
					editor: RegisteredEditorPriority.option,
					diff: RegisteredEditorPriority.explicit,
					merge: RegisteredEditorPriority.explicit
				}
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, NEVER_DIFF_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original }) => {
					neverDiffCounter++;
					return { editor: constructDisposableDiffEditorInput(accessor, original, modified, NEVER_DIFF_INPUT_ID) };
				}
			}
		);

		// The diff must fall back to the default diff editor, not the `never` editor.
		const diffResolution = await service.resolveEditor({
			original: { resource: URI.file('resource-basics.test-never-diff') },
			modified: { resource: URI.file('resource-basics.test-never-diff') }
		}, part.activeGroup);
		assert.ok(diffResolution);
		assert.notStrictEqual(typeof diffResolution, 'number');
		if (diffResolution !== ResolvedStatus.ABORT && diffResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(neverDiffCounter, 0);
			assert.strictEqual(defaultDiffCounter, 1);
			diffResolution.editor.dispose();
		} else {
			assert.fail();
		}

		// The normal editor association is still honored (`editor` priority is `option`, not `never`).
		const editorResolution = await service.resolveEditor({ resource: URI.file('resource-basics.test-never-diff') }, part.activeGroup);
		assert.ok(editorResolution);
		assert.notStrictEqual(typeof editorResolution, 'number');
		if (editorResolution !== ResolvedStatus.ABORT && editorResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(editorResolution.editor.typeId, NEVER_DIFF_INPUT_ID);
			editorResolution.editor.dispose();
		} else {
			assert.fail();
		}

		defaultRegisteredEditor.dispose();
		neverDiffRegisteredEditor.dispose();
	});

	test('Diff editor Resolve - diffEditorAssociations force a `never` diff editor', async () => {
		const DEFAULT_DIFF_INPUT_ID = 'testDefaultDiffInput';
		const NEVER_DIFF_INPUT_ID = 'testNeverDiffInput';
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({
				[diffEditorsAssociationsSettingId]: {
					'*.test-never-diff': 'NEVER_DIFF_EDITOR'
				}
			})
		}, disposables);
		const [part, service, accessor] = await createEditorResolverService(instantiationService);
		let defaultDiffCounter = 0;
		let neverDiffCounter = 0;

		const defaultRegisteredEditor = service.registerEditor('*',
			{
				id: 'default',
				label: 'Default Editor',
				detail: 'Default',
				priority: RegisteredEditorPriority.builtin
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, TEST_EDITOR_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original }) => {
					defaultDiffCounter++;
					return { editor: constructDisposableDiffEditorInput(accessor, original, modified, DEFAULT_DIFF_INPUT_ID) };
				}
			}
		);

		const neverDiffRegisteredEditor = service.registerEditor('*.test-never-diff',
			{
				id: 'NEVER_DIFF_EDITOR',
				label: 'Never Diff Editor Label',
				detail: 'Never Diff Editor Details',
				priority: {
					editor: RegisteredEditorPriority.option,
					diff: RegisteredEditorPriority.explicit,
					merge: RegisteredEditorPriority.explicit
				}
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, NEVER_DIFF_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original }) => {
					neverDiffCounter++;
					return { editor: constructDisposableDiffEditorInput(accessor, original, modified, NEVER_DIFF_INPUT_ID) };
				}
			}
		);

		// The specialized diff association forces the `never` editor even though it opted out of diffs.
		const diffResolution = await service.resolveEditor({
			original: { resource: URI.file('resource-basics.test-never-diff') },
			modified: { resource: URI.file('resource-basics.test-never-diff') }
		}, part.activeGroup);
		assert.ok(diffResolution);
		assert.notStrictEqual(typeof diffResolution, 'number');
		if (diffResolution !== ResolvedStatus.ABORT && diffResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(defaultDiffCounter, 0);
			assert.strictEqual(neverDiffCounter, 1);
			diffResolution.editor.dispose();
		} else {
			assert.fail();
		}

		defaultRegisteredEditor.dispose();
		neverDiffRegisteredEditor.dispose();
	});

	test('getBinaryDiffFallbackEditor returns a diff-capable `never` editor and ignores non-diff editors', async () => {
		const [, service] = await createEditorResolverService();

		// A custom editor that opts out of diffs (`never`) but *does* provide a diff editor factory.
		const neverWithDiff = service.registerEditor('*.bin',
			{
				id: 'BINARY_EDITOR',
				label: 'Binary Editor',
				detail: 'Binary Editor Details',
				priority: {
					editor: RegisteredEditorPriority.default,
					diff: RegisteredEditorPriority.explicit,
					merge: RegisteredEditorPriority.explicit
				}
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, 'binaryInput', disposables) }),
				createDiffEditorInput: ({ modified, original }) => ({ editor: constructDisposableFileEditorInput(modified.resource ?? original.resource!, 'binaryDiffInput', disposables) })
			}
		);

		// A custom editor that provides no diff factory must never be used as a binary diff fallback.
		const noDiff = service.registerEditor('*.noDiff',
			{
				id: 'NO_DIFF_EDITOR',
				label: 'No Diff Editor',
				detail: 'No Diff Editor Details',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource }) => ({ editor: constructDisposableFileEditorInput(resource, 'noDiffInput', disposables) })
			}
		);

		assert.strictEqual(service.getBinaryDiffFallbackEditor(URI.file('file.bin')), 'BINARY_EDITOR');
		assert.strictEqual(service.getBinaryDiffFallbackEditor(URI.file('file.noDiff')), undefined);
		assert.strictEqual(service.getBinaryDiffFallbackEditor(URI.file('file.unrelated')), undefined);

		neverWithDiff.dispose();
		noDiff.dispose();
	});

	test('Diff editor Resolve - Different Types', async () => {
		const [part, service, accessor] = await createEditorResolverService();
		let diffOneCounter = 0;
		let diffTwoCounter = 0;
		let defaultDiffCounter = 0;
		const registeredEditor = service.registerEditor('*.test-diff',
			{
				id: 'TEST_EDITOR',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: constructDisposableFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original, options }, group) => {
					diffOneCounter++;
					return {
						editor: accessor.instantiationService.createInstance(
							DiffEditorInput,
							'name',
							'description',
							constructDisposableFileEditorInput(URI.parse(original.toString()), TEST_EDITOR_INPUT_ID, disposables),
							constructDisposableFileEditorInput(URI.parse(modified.toString()), TEST_EDITOR_INPUT_ID, disposables),
							undefined)
					};
				}
			}
		);

		const secondRegisteredEditor = service.registerEditor('*.test-secondDiff',
			{
				id: 'TEST_EDITOR_2',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: new TestFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID) }),
				createDiffEditorInput: ({ modified, original, options }, group) => {
					diffTwoCounter++;
					return {
						editor: accessor.instantiationService.createInstance(
							DiffEditorInput,
							'name',
							'description',
							constructDisposableFileEditorInput(URI.parse(original.toString()), TEST_EDITOR_INPUT_ID, disposables),
							constructDisposableFileEditorInput(URI.parse(modified.toString()), TEST_EDITOR_INPUT_ID, disposables),
							undefined)
					};
				}
			}
		);

		const defaultRegisteredEditor = service.registerEditor('*',
			{
				id: 'default',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.option
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: new TestFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID) }),
				createDiffEditorInput: ({ modified, original, options }, group) => {
					defaultDiffCounter++;
					return {
						editor: accessor.instantiationService.createInstance(
							DiffEditorInput,
							'name',
							'description',
							constructDisposableFileEditorInput(URI.parse(original.toString()), TEST_EDITOR_INPUT_ID, disposables),
							constructDisposableFileEditorInput(URI.parse(modified.toString()), TEST_EDITOR_INPUT_ID, disposables),
							undefined)
					};
				}
			}
		);

		let resultingResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource-basics.test-diff') },
			modified: { resource: URI.file('my://resource-basics.test-diff') }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(diffOneCounter, 1);
			assert.strictEqual(diffTwoCounter, 0);
			assert.strictEqual(defaultDiffCounter, 0);
			assert.strictEqual(resultingResolution.editor.typeId, 'workbench.editors.diffEditorInput');
			resultingResolution.editor.dispose();
		} else {
			assert.fail();
		}

		resultingResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource-basics.test-secondDiff') },
			modified: { resource: URI.file('my://resource-basics.test-secondDiff') }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(diffOneCounter, 1);
			assert.strictEqual(diffTwoCounter, 1);
			assert.strictEqual(defaultDiffCounter, 0);
			assert.strictEqual(resultingResolution.editor.typeId, 'workbench.editors.diffEditorInput');
			resultingResolution.editor.dispose();
		} else {
			assert.fail();
		}

		resultingResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource-basics.test-secondDiff') },
			modified: { resource: URI.file('my://resource-basics.test-diff') }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(diffOneCounter, 1);
			assert.strictEqual(diffTwoCounter, 1);
			assert.strictEqual(defaultDiffCounter, 1);
			assert.strictEqual(resultingResolution.editor.typeId, 'workbench.editors.diffEditorInput');
			resultingResolution.editor.dispose();
		} else {
			assert.fail();
		}

		resultingResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource-basics.test-diff') },
			modified: { resource: URI.file('my://resource-basics.test-secondDiff') }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(diffOneCounter, 1);
			assert.strictEqual(diffTwoCounter, 1);
			assert.strictEqual(defaultDiffCounter, 2);
			assert.strictEqual(resultingResolution.editor.typeId, 'workbench.editors.diffEditorInput');
			resultingResolution.editor.dispose();
		} else {
			assert.fail();
		}

		resultingResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource-basics.test-secondDiff') },
			modified: { resource: URI.file('my://resource-basics.test-diff') },
			options: { override: 'TEST_EDITOR' }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(diffOneCounter, 2);
			assert.strictEqual(diffTwoCounter, 1);
			assert.strictEqual(defaultDiffCounter, 2);
			assert.strictEqual(resultingResolution.editor.typeId, 'workbench.editors.diffEditorInput');
			resultingResolution.editor.dispose();
		} else {
			assert.fail();
		}

		registeredEditor.dispose();
		secondRegisteredEditor.dispose();
		defaultRegisteredEditor.dispose();
	});

	test('Registry & Events', async () => {
		const [, service] = await createEditorResolverService();

		let eventCounter = 0;
		disposables.add(service.onDidChangeEditorRegistrations(() => {
			eventCounter++;
		}));

		const editors = service.getEditors();

		const registeredEditor = service.registerEditor('*.test',
			{
				id: 'TEST_EDITOR',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: new TestFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID) })
			}
		);

		assert.strictEqual(eventCounter, 1);
		assert.strictEqual(service.getEditors().length, editors.length + 1);
		assert.strictEqual(service.getEditors().some(editor => editor.id === 'TEST_EDITOR'), true);

		registeredEditor.dispose();

		assert.strictEqual(eventCounter, 2);
		assert.strictEqual(service.getEditors().length, editors.length);
		assert.strictEqual(service.getEditors().some(editor => editor.id === 'TEST_EDITOR'), false);
	});

	test('Multiple registrations to same glob and id #155859', async () => {
		const [part, service, accessor] = await createEditorResolverService();
		const testEditorInfo = {
			id: 'TEST_EDITOR',
			label: 'Test Editor Label',
			detail: 'Test Editor Details',
			priority: RegisteredEditorPriority.default
		};
		const registeredSingleEditor = service.registerEditor('*.test',
			testEditorInfo,
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: new TestFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID) })
			}
		);

		const registeredDiffEditor = service.registerEditor('*.test',
			testEditorInfo,
			{},
			{
				createDiffEditorInput: ({ modified, original, options }, group) => ({
					editor: accessor.instantiationService.createInstance(
						DiffEditorInput,
						'name',
						'description',
						constructDisposableFileEditorInput(URI.parse(original.toString()), TEST_EDITOR_INPUT_ID, disposables),
						constructDisposableFileEditorInput(URI.parse(modified.toString()), TEST_EDITOR_INPUT_ID, disposables),
						undefined)
				})
			}
		);

		// Resolve a diff
		let resultingResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource-basics.test') },
			modified: { resource: URI.file('my://resource-basics.test') }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(resultingResolution.editor.typeId, 'workbench.editors.diffEditorInput');
			resultingResolution.editor.dispose();
		} else {
			assert.fail();
		}

		// Remove diff registration
		registeredDiffEditor.dispose();

		// Resolve a diff again, expected failure
		resultingResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource-basics.test') },
			modified: { resource: URI.file('my://resource-basics.test') }
		}, part.activeGroup);
		assert.ok(resultingResolution);
		assert.strictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.NONE) {
			assert.fail();
		}

		registeredSingleEditor.dispose();
	});

	test('User-configured editor association resolves on first startup with empty cache #244597', async () => {
		const CUSTOM_EDITOR_INPUT_ID = 'testCustomEditorInput';

		// Set up a configuration with a user-configured editor association
		const instantiationService = workbenchInstantiationService({
			configurationService: () => new TestConfigurationService({
				[editorsAssociationsSettingId]: {
					'*.md': 'CUSTOM_MD_EDITOR'
				}
			})
		}, disposables);

		const part = await createEditorPart(instantiationService, disposables);
		instantiationService.stub(IEditorGroupsService, part);

		const editorResolverService = instantiationService.createInstance(EditorResolverService);
		disposables.add(editorResolverService);

		// Register both the default text editor and the custom markdown editor with 'option' priority
		// (matching how markdown preview is registered in package.json)
		const defaultEditor = editorResolverService.registerEditor('*',
			{
				id: 'default',
				label: 'Default Editor',
				detail: 'Default',
				priority: RegisteredEditorPriority.default
			},
			{},
			{
				createEditorInput: ({ resource }, group) => ({ editor: new TestFileEditorInput(URI.parse(resource.toString()), TEST_EDITOR_INPUT_ID) })
			}
		);

		const customEditor = editorResolverService.registerEditor('*.md',
			{
				id: 'CUSTOM_MD_EDITOR',
				label: 'Markdown Preview',
				detail: 'Markdown Preview Details',
				priority: RegisteredEditorPriority.option
			},
			{},
			{
				createEditorInput: ({ resource }, group) => ({ editor: new TestFileEditorInput(URI.parse(resource.toString()), CUSTOM_EDITOR_INPUT_ID) })
			}
		);

		// Resolve a .md file - should use the custom editor due to user association
		const resultingResolution = await editorResolverService.resolveEditor(
			{ resource: URI.file('test.md') },
			part.activeGroup
		);
		assert.ok(resultingResolution);
		assert.notStrictEqual(typeof resultingResolution, 'number');
		if (resultingResolution !== ResolvedStatus.ABORT && resultingResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(resultingResolution.editor.typeId, CUSTOM_EDITOR_INPUT_ID,
				'Should resolve to custom editor when user has configured editor association');
			resultingResolution.editor.dispose();
		} else {
			assert.fail('Expected editor to resolve successfully');
		}

		defaultEditor.dispose();
		customEditor.dispose();
	});

	test('Diff editor Resolve - priority.diff overrides priority.editor for diffs', async () => {
		const CUSTOM_EDITOR_INPUT_ID = 'testCustomEditorForDiffPriority';
		const [part, service, accessor] = await createEditorResolverService();
		const registeredEditor = service.registerEditor('*.test-diff-priority',
			{
				id: 'TEST_EDITOR',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: {
					editor: RegisteredEditorPriority.default,
					diff: RegisteredEditorPriority.option,
					merge: RegisteredEditorPriority.default,
				},
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: constructDisposableFileEditorInput(URI.parse(resource.toString()), CUSTOM_EDITOR_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original, options }, group) => ({
					editor: accessor.instantiationService.createInstance(
						DiffEditorInput,
						'name',
						'description',
						constructDisposableFileEditorInput(URI.parse(original.toString()), CUSTOM_EDITOR_INPUT_ID, disposables),
						constructDisposableFileEditorInput(URI.parse(modified.toString()), CUSTOM_EDITOR_INPUT_ID, disposables),
						undefined)
				})
			}
		);

		// Regular editor should use custom editor (priority.editor: default)
		const editorResolution = await service.resolveEditor({ resource: URI.file('my://resource.test-diff-priority') }, part.activeGroup);
		assert.ok(editorResolution);
		assert.notStrictEqual(typeof editorResolution, 'number');
		if (editorResolution !== ResolvedStatus.ABORT && editorResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(editorResolution.editor.typeId, CUSTOM_EDITOR_INPUT_ID);
			editorResolution.editor.dispose();
		} else {
			assert.fail('Expected editor to resolve successfully');
		}

		// Diff editor should NOT use custom editor (priority.diff: option)
		const diffResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource.test-diff-priority') },
			modified: { resource: URI.file('my://resource.test-diff-priority') }
		}, part.activeGroup);
		assert.ok(diffResolution);
		// With priority.diff: option, the custom editor should not be selected as default
		if (diffResolution !== ResolvedStatus.ABORT && diffResolution !== ResolvedStatus.NONE) {
			assert.notStrictEqual(diffResolution.editor.typeId, CUSTOM_EDITOR_INPUT_ID,
				'Custom editor with priority.diff:option should not be used for diffs');
			diffResolution.editor.dispose();
		}

		registeredEditor.dispose();
	});

	test('Diff editor Resolve - string priority expands to diff priority', async () => {
		const CUSTOM_EDITOR_INPUT_ID = 'testCustomEditorNoDiffPriority';
		const [part, service, accessor] = await createEditorResolverService();
		const registeredEditor = service.registerEditor('*.test-no-diff-priority',
			{
				id: 'TEST_EDITOR',
				label: 'Test Editor Label',
				detail: 'Test Editor Details',
				priority: RegisteredEditorPriority.default,
			},
			{},
			{
				createEditorInput: ({ resource, options }, group) => ({ editor: constructDisposableFileEditorInput(URI.parse(resource.toString()), CUSTOM_EDITOR_INPUT_ID, disposables) }),
				createDiffEditorInput: ({ modified, original, options }, group) => ({
					editor: accessor.instantiationService.createInstance(
						DiffEditorInput,
						'name',
						'description',
						constructDisposableFileEditorInput(URI.parse(original.toString()), CUSTOM_EDITOR_INPUT_ID, disposables),
						constructDisposableFileEditorInput(URI.parse(modified.toString()), CUSTOM_EDITOR_INPUT_ID, disposables),
						undefined)
				})
			}
		);

		// Diff editor should use custom editor since string priority expands to priority.diff: default
		const diffResolution = await service.resolveEditor({
			original: { resource: URI.file('my://resource.test-no-diff-priority') },
			modified: { resource: URI.file('my://resource.test-no-diff-priority') }
		}, part.activeGroup);
		assert.ok(diffResolution);
		assert.notStrictEqual(typeof diffResolution, 'number');
		if (diffResolution !== ResolvedStatus.ABORT && diffResolution !== ResolvedStatus.NONE) {
			assert.strictEqual(diffResolution.editor.typeId, 'workbench.editors.diffEditorInput');
			diffResolution.editor.dispose();
		} else {
			assert.fail('Expected diff editor to resolve successfully');
		}

		registeredEditor.dispose();
	});
});
