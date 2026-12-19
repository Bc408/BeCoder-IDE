/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { DisposableStore, type IReference, toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { TestThemeService } from '../../../../platform/theme/test/common/testThemeService.js';
import { NavigationCommandRevealType } from '../../../browser/coreCommands.js';
import { GPULifecycle } from '../../../browser/gpu/gpuDisposable.js';
import { RectangleRenderer } from '../../../browser/gpu/rectangleRenderer.js';
import { ViewLinesGpu } from '../../../browser/viewParts/viewLinesGpu/viewLinesGpu.js';
import { CodeEditorWidget } from '../../../browser/widget/codeEditor/codeEditorWidget.js';
import { EditorOption } from '../../../common/config/editorOptions.js';
import { ViewController } from '../../../browser/view/viewController.js';
import { ViewUserInputEvents } from '../../../browser/view/viewUserInputEvents.js';
import { Position } from '../../../common/core/position.js';
import { MetadataConsts, StandardTokenType } from '../../../common/encodedTokenAttributes.js';
import { EncodedTokenizationResult, ITokenizationSupport, TokenizationRegistry } from '../../../common/languages.js';
import { ILanguageService } from '../../../common/languages/language.js';
import { ILanguageConfigurationService } from '../../../common/languages/languageConfigurationRegistry.js';
import { NullState } from '../../../common/languages/nullTokenize.js';
import { MonospaceLineBreaksComputerFactory } from '../../../common/viewModel/monospaceLineBreaksComputer.js';
import { ViewModel } from '../../../common/viewModel/viewModelImpl.js';
import { createTextModel, instantiateTextModel } from '../../../test/common/testTextModel.js';
import { TestLanguageConfigurationService } from '../../common/modes/testLanguageConfigurationService.js';
import { TestConfiguration } from '../config/testConfiguration.js';
import { createCodeEditorServices } from '../testCodeEditor.js';

suite('ViewController - Bracket content selection', () => {
	let disposables: DisposableStore;
	let instantiationService: TestInstantiationService;
	let languageConfigurationService: ILanguageConfigurationService;
	let languageService: ILanguageService;
	let viewModel: ViewModel | undefined;

	setup(() => {
		disposables = new DisposableStore();
		instantiationService = createCodeEditorServices(disposables);
		languageConfigurationService = instantiationService.get(ILanguageConfigurationService);
		languageService = instantiationService.get(ILanguageService);
		viewModel = undefined;
	});

	teardown(() => {
		viewModel?.dispose();
		viewModel = undefined;
		disposables.dispose();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	function createViewControllerWithText(text: string): ViewController {
		const languageId = 'testMode';
		disposables.add(languageService.registerLanguage({ id: languageId }));
		disposables.add(languageConfigurationService.register(languageId, {
			brackets: [
				['{', '}'],
				['[', ']'],
				['(', ')'],
			]
		}));

		const configuration = disposables.add(new TestConfiguration({}));
		const monospaceLineBreaksComputerFactory = MonospaceLineBreaksComputerFactory.create(configuration.options);

		viewModel = new ViewModel(
			1, // editorId
			configuration,
			disposables.add(instantiateTextModel(instantiationService, text, languageId)),
			monospaceLineBreaksComputerFactory,
			monospaceLineBreaksComputerFactory,
			null!,
			disposables.add(new TestLanguageConfigurationService()),
			new TestThemeService(),
			{ setVisibleLines() { } },
			{ batchChanges: (cb: any) => cb() }
		);

		return new ViewController(
			configuration,
			viewModel,
			new ViewUserInputEvents(viewModel.coordinatesConverter),
			{
				paste: () => { },
				type: () => { },
				compositionType: () => { },
				startComposition: () => { },
				endComposition: () => { },
				cut: () => { }
			}
		);
	}

	function testBracketSelection(text: string, position: Position, expectedText: string | undefined) {
		const controller = createViewControllerWithText(text);
		controller.dispatchMouse({
			position,
			mouseColumn: position.column,
			startedOnLineNumbers: false,
			revealType: NavigationCommandRevealType.Minimal,
			mouseDownCount: 2,
			inSelectionMode: false,
			altKey: false,
			ctrlKey: false,
			metaKey: false,
			shiftKey: false,
			leftButton: true,
			middleButton: false,
			onInjectedText: false
		});

		const selections = viewModel!.getSelections();
		const selectedText = viewModel!.model.getValueInRange(selections[0]);
		if (expectedText === undefined) {
			assert.notStrictEqual(selectedText, expectedText);
		} else {
			assert.strictEqual(selectedText, expectedText);
		}
	}

	test('Select content after opening curly brace', () => {
		testBracketSelection('var x = { hello };', new Position(1, 10), ' hello ');
	});

	test('Select content before closing curly brace', () => {
		testBracketSelection('var x = { hello };', new Position(1, 17), ' hello ');
	});

	test('Select content after opening parenthesis', () => {
		testBracketSelection('function foo(arg1, arg2) {}', new Position(1, 14), 'arg1, arg2');
	});

	test('Select content before closing parenthesis', () => {
		testBracketSelection('function foo(arg1, arg2) {}', new Position(1, 24), 'arg1, arg2');
	});

	test('Select content after opening square bracket', () => {
		testBracketSelection('const arr = [ 1, 2, 3 ];', new Position(1, 14), ' 1, 2, 3 ');
	});

	test('Select content before closing square bracket', () => {
		testBracketSelection('const arr = [ 1, 2, 3 ];', new Position(1, 23), ' 1, 2, 3 ');
	});

	test('Select innermost bracket content with nested brackets', () => {
		testBracketSelection('var x = { a: { b: 123 }};', new Position(1, 15), ' b: 123 ');
	});

	test('Empty brackets create empty selection', () => {
		testBracketSelection('var x = {};', new Position(1, 10), '');
	});
});

interface TokenSpan {
	startIndex: number;
	type: StandardTokenType;
}

suite('ViewController - String content selection', () => {
	let disposables: DisposableStore;
	let instantiationService: TestInstantiationService;
	let languageConfigurationService: ILanguageConfigurationService;
	let languageService: ILanguageService;
	let viewModel: ViewModel | undefined;

	setup(() => {
		disposables = new DisposableStore();
		instantiationService = createCodeEditorServices(disposables);
		languageConfigurationService = instantiationService.get(ILanguageConfigurationService);
		languageService = instantiationService.get(ILanguageService);
		viewModel = undefined;
	});

	teardown(() => {
		viewModel?.dispose();
		viewModel = undefined;
		disposables.dispose();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	function createViewControllerWithTokens(text: string, lineTokens: TokenSpan[]): ViewController {
		const languageId = 'stringTestMode';
		disposables.add(languageService.registerLanguage({ id: languageId }));
		disposables.add(languageConfigurationService.register(languageId, {
			brackets: [
				['{', '}'],
				['[', ']'],
				['(', ')'],
			]
		}));

		const encodedLanguageId = languageService.languageIdCodec.encodeLanguageId(languageId);
		const makeMetadata = (type: StandardTokenType) => (
			(encodedLanguageId << MetadataConsts.LANGUAGEID_OFFSET)
			| (type << MetadataConsts.TOKEN_TYPE_OFFSET)
		) >>> 0;

		const tokenizationSupport: ITokenizationSupport = {
			getInitialState: () => NullState,
			tokenize: undefined!,
			tokenizeEncoded: (_line, _hasEOL, state) => {
				const arr = new Uint32Array(lineTokens.length * 2);
				for (let i = 0; i < lineTokens.length; i++) {
					arr[i * 2] = lineTokens[i].startIndex;
					arr[i * 2 + 1] = makeMetadata(lineTokens[i].type);
				}
				return new EncodedTokenizationResult(arr, [], state);
			}
		};

		disposables.add(TokenizationRegistry.register(languageId, tokenizationSupport));

		const configuration = disposables.add(new TestConfiguration({}));
		const monospaceLineBreaksComputerFactory = MonospaceLineBreaksComputerFactory.create(configuration.options);
		const model = disposables.add(instantiateTextModel(instantiationService, text, languageId));

		model.tokenization.forceTokenization(1);

		viewModel = new ViewModel(
			1,
			configuration,
			model,
			monospaceLineBreaksComputerFactory,
			monospaceLineBreaksComputerFactory,
			null!,
			disposables.add(new TestLanguageConfigurationService()),
			new TestThemeService(),
			{ setVisibleLines() { } },
			{ batchChanges: (cb: any) => cb() }
		);

		return new ViewController(
			configuration,
			viewModel,
			new ViewUserInputEvents(viewModel.coordinatesConverter),
			{
				paste: () => { },
				type: () => { },
				compositionType: () => { },
				startComposition: () => { },
				endComposition: () => { },
				cut: () => { }
			}
		);
	}

	function doubleClickAt(controller: ViewController, position: Position): string {
		controller.dispatchMouse({
			position,
			mouseColumn: position.column,
			startedOnLineNumbers: false,
			revealType: NavigationCommandRevealType.Minimal,
			mouseDownCount: 2,
			inSelectionMode: false,
			altKey: false,
			ctrlKey: false,
			metaKey: false,
			shiftKey: false,
			leftButton: true,
			middleButton: false,
			onInjectedText: false
		});
		const selections = viewModel!.getSelections();
		return viewModel!.model.getValueInRange(selections[0]);
	}

	// -- Happy-path: whole string as a single token including quotes --

	test('Select string content clicking right after opening double quote', () => {
		//                0123456789...
		const text = 'var x = "hello";';
		// Token layout: [0..8) Other  [8..15) String("hello")  [15..16) Other
		const controller = createViewControllerWithTokens(text, [
			{ startIndex: 0, type: StandardTokenType.Other },
			{ startIndex: 8, type: StandardTokenType.String },
			{ startIndex: 15, type: StandardTokenType.Other },
		]);
		// Column right after opening quote: offset 9 → column 10
		assert.strictEqual(doubleClickAt(controller, new Position(1, 10)), 'hello');
	});

	test('Select string content clicking at closing double quote', () => {
		const text = 'var x = "hello";';
		const controller = createViewControllerWithTokens(text, [
			{ startIndex: 0, type: StandardTokenType.Other },
			{ startIndex: 8, type: StandardTokenType.String },
			{ startIndex: 15, type: StandardTokenType.Other },
		]);
		// Column at closing quote: offset 14 → column 15
		assert.strictEqual(doubleClickAt(controller, new Position(1, 15)), 'hello');
	});

	test('Select string content with single quotes', () => {
		const text = `var x = 'hello';`;
		const controller = createViewControllerWithTokens(text, [
			{ startIndex: 0, type: StandardTokenType.Other },
			{ startIndex: 8, type: StandardTokenType.String },
			{ startIndex: 15, type: StandardTokenType.Other },
		]);
		assert.strictEqual(doubleClickAt(controller, new Position(1, 10)), 'hello');
	});

	test('Select string content with backtick quotes', () => {
		const text = 'var x = `hello`;';
		const controller = createViewControllerWithTokens(text, [
			{ startIndex: 0, type: StandardTokenType.Other },
			{ startIndex: 8, type: StandardTokenType.String },
			{ startIndex: 15, type: StandardTokenType.Other },
		]);
		assert.strictEqual(doubleClickAt(controller, new Position(1, 10)), 'hello');
	});

	test('Select string content containing escape characters', () => {
		//                0123456789...
		const text = 'var x = "hello\\"world";';
		// Token layout: [0..8) Other  [8..22) String("hello\"world")  [22..23) Other
		const controller = createViewControllerWithTokens(text, [
			{ startIndex: 0, type: StandardTokenType.Other },
			{ startIndex: 8, type: StandardTokenType.String },
			{ startIndex: 9, type: StandardTokenType.String },
			{ startIndex: 14, type: StandardTokenType.String },
			{ startIndex: 16, type: StandardTokenType.String },
			{ startIndex: 21, type: StandardTokenType.String },
			{ startIndex: 22, type: StandardTokenType.Other },
		]);
		// Column right after opening quote: offset 9 → column 10
		assert.strictEqual(doubleClickAt(controller, new Position(1, 10)), 'hello\\"world');
	});

	// -- Click in middle of string should NOT select the whole string --

	test('Click in middle of string does not select whole string', () => {
		//                0123456789012345678901
		const text = 'var x = "hello world";';
		// Token layout: [0..8) Other  [8..21) String("hello world")  [21..22) Other
		const controller = createViewControllerWithTokens(text, [
			{ startIndex: 0, type: StandardTokenType.Other },
			{ startIndex: 8, type: StandardTokenType.String },
			{ startIndex: 21, type: StandardTokenType.Other },
		]);
		// Click on 'w' in "world" — word select should pick 'world', not 'hello world'
		assert.strictEqual(doubleClickAt(controller, new Position(1, 16)), 'world');
	});

	// -- Bail-out: quotes as separate tokens (theme issue #292784) --

	test('Separate quote tokens fall back to word select', () => {
		//                0         1         2
		//                0123456789012345678901234
		const text = 'var x = "hello world";';
		// Theme tokenizes quotes as separate Other tokens:
		// [0..8) Other  [8..9) Other(")  [9..20) String(hello world)  [20..21) Other(")  [21..22) Other
		const controller = createViewControllerWithTokens(text, [
			{ startIndex: 0, type: StandardTokenType.Other },
			{ startIndex: 8, type: StandardTokenType.Other },   // opening "
			{ startIndex: 9, type: StandardTokenType.String },  // hello world
			{ startIndex: 20, type: StandardTokenType.Other },  // closing "
			{ startIndex: 21, type: StandardTokenType.Other },
		]);
		// The String token "hello world" doesn't start with a quote char → should bail out.
		// Click right after opening quote (column 10) → word select picks just 'hello'.
		assert.strictEqual(doubleClickAt(controller, new Position(1, 10)), 'hello');
	});

	// -- Bail-out: RTL content in string (#293384) --

	test('RTL content in string falls back to word select', () => {
		const text = 'var x = "שלום עולם";';
		// Token layout: [0..8) Other  [8..19) String("שלום עולם")  [19..20) Other
		const controller = createViewControllerWithTokens(text, [
			{ startIndex: 0, type: StandardTokenType.Other },
			{ startIndex: 8, type: StandardTokenType.String },
			{ startIndex: 19, type: StandardTokenType.Other },
		]);
		// Should bail out due to RTL content → word select picks first word
		assert.strictEqual(doubleClickAt(controller, new Position(1, 10)), 'שלום');
	});

	// -- Bail-out: mismatched quotes (#293203 — string split at braces) --

	test('String token without matching closing quote falls back to word select', () => {
		//                0123456789012345
		const text = 'var x = "a {} b";';
		// Hypothetical tokenizer splits: [0..8) Other  [8..11) String("a )  [11..13) Other({})  [13..17) String( b")  [17..18) Other
		const controller = createViewControllerWithTokens(text, [
			{ startIndex: 0, type: StandardTokenType.Other },
			{ startIndex: 8, type: StandardTokenType.String },  // `"a ` — starts with " but doesn't end with "
			{ startIndex: 11, type: StandardTokenType.Other },  // `{}`
			{ startIndex: 13, type: StandardTokenType.String }, // ` b"` — ends with " but doesn't start with "
			{ startIndex: 16, type: StandardTokenType.Other },
		]);
		// First String token starts with " but ends with space → bail out → word select picks 'a'
		assert.strictEqual(doubleClickAt(controller, new Position(1, 10)), 'a');
	});
});

suite('ViewController - B3 open GPU fallback', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const sandbox = sinon.createSandbox();

	teardown(() => sandbox.restore());

	function createEditor() {
		const container = document.body.appendChild(document.createElement('div'));
		store.add(toDisposable(() => container.remove()));
		const services = createCodeEditorServices(store);
		const editor = store.add(services.createInstance(CodeEditorWidget, container, {
			dimension: { width: 600, height: 180 },
			minimap: { enabled: false },
			editContext: false,
		}, { contributions: [] }));
		const model = store.add(createTextModel(Array.from({ length: 60 }, (_, i) => `line${i}`).join('\n')));
		editor.setModel(model);
		editor.setSelection({ startLineNumber: 9, startColumn: 2, endLineNumber: 9, endColumn: 4 });
		editor.setScrollTop(100);
		editor.render(true);
		const lines = () => [...container.querySelectorAll('.view-lines > .view-line')].map(node => node.textContent);
		const canvas = () => container.querySelector('canvas.editorCanvas');
		const toggle = (enabled: boolean) => {
			editor.updateOptions({ experimentalGpuAcceleration: enabled ? 'on' : 'off' });
			editor.render();
		};
		return { editor, container, lines, canvas, toggle };
	}

	function stubCanvas(context: Partial<GPUCanvasContext> | null) {
		const original = HTMLCanvasElement.prototype.getContext;
		sandbox.stub(HTMLCanvasElement.prototype, 'getContext').callsFake(function (this: HTMLCanvasElement, type, ...args) {
			return type === 'webgpu' ? context as GPUCanvasContext | null : Reflect.apply(original, this, [type, ...args]);
		});
	}

	test('no WebGPU context keeps DOM, selection and the requested setting', () => {
		stubCanvas(null);
		const request = sandbox.stub(GPULifecycle, 'requestDevice');
		const view = createEditor();
		const lines = view.lines();
		assert.ok(lines.length > 1);
		const selection = view.editor.getSelection();
		view.toggle(true);
		assert.deepStrictEqual(view.lines(), lines);
		assert.deepStrictEqual(view.editor.getSelection(), selection);
		assert.strictEqual(view.editor.getOption(EditorOption.experimentalGpuAcceleration), 'on');
		assert.strictEqual(view.canvas(), null);
		assert.strictEqual(request.callCount, 0);
	});

	test('pending device keeps DOM; rejection does not retry until a new explicit toggle', async () => {
		stubCanvas({ unconfigure() { } });
		const device = new DeferredPromise<IReference<GPUDevice>>();
		const request = sandbox.stub(GPULifecycle, 'requestDevice').returns(device.p);
		const view = createEditor();
		const lines = view.lines();
		assert.strictEqual(request.callCount, 0);
		view.toggle(true);
		assert.deepStrictEqual(view.lines(), lines);
		assert.strictEqual(request.callCount, 1);
		await device.error(new Error('adapter unavailable'));
		await timeout(0);
		view.editor.render(true);
		assert.deepStrictEqual(view.lines(), lines);
		assert.strictEqual(request.callCount, 1);
		assert.strictEqual(view.canvas(), null);
		assert.strictEqual(view.editor.getOption(EditorOption.experimentalGpuAcceleration), 'on');
	});

	function fakeDevice() {
		const lost = new DeferredPromise<GPUDeviceLostInfo>();
		const dispose = sandbox.spy();
		const popErrorScope = sandbox.stub<[], Promise<GPUError | null>>().resolves(null);
		const object = { lost: lost.p, limits: { maxTextureDimension2D: 1024 }, pushErrorScope() { }, popErrorScope } as unknown as GPUDevice;
		return { ref: { object, dispose }, popErrorScope, lose: () => lost.complete({ reason: 'unknown', message: 'lost' } as GPUDeviceLostInfo) };
	}

	function stubGpu() {
		stubCanvas({ unconfigure() { } });
		const request = sandbox.stub(GPULifecycle, 'requestDevice');
		const rectangles = sandbox.stub(RectangleRenderer.prototype, 'initWebgpu');
		const initialize = sandbox.stub(ViewLinesGpu.prototype, 'initWebgpu');
		const draw = sandbox.stub(ViewLinesGpu.prototype, 'renderText');
		return { request, rectangles, initialize, draw };
	}

	test('semantic colors and per-editor gutter changes invalidate the GPU frame', async () => {
		const { SparseMultilineTokens } = await import('../../../common/tokens/sparseMultilineTokens.js');
		const { ViewGpuContext } = await import('../../../browser/gpu/viewGpuContext.js');
		const scopes = sandbox.spy(ViewGpuContext.prototype, 'runWithErrorScopes');
		const gpu = stubGpu();
		gpu.request.resolves(fakeDevice().ref);
		const view = createEditor();
		view.toggle(true);
		await timeout(0);
		view.editor.render(true);
		const context = scopes.firstCall.thisValue as InstanceType<typeof ViewGpuContext>;
		const initialLeft = context.contentLeft.get();
		const calls = gpu.draw.callCount;
		const model = view.editor.getModel()!;
		model.tokenization.setSemanticTokens([SparseMultilineTokens.create(1, new Uint32Array([
			0, 0, 4, MetadataConsts.SEMANTIC_USE_FOREGROUND | (3 << MetadataConsts.FOREGROUND_OFFSET)
		]))], true);
		view.editor.render();
		assert.ok(gpu.draw.callCount > calls);
		view.editor.updateOptions({ lineNumbers: 'off', glyphMargin: false });
		view.editor.render();
		assert.notStrictEqual(view.editor.getLayoutInfo().contentLeft, initialLeft);
		assert.strictEqual(context.contentLeft.get(), view.editor.getLayoutInfo().contentLeft);
	});

	test('minimap remeasures section titles when the font size changes', async () => {
		const { Minimap } = await import('../../../browser/viewParts/minimap/minimap.js');
		const { MinimapPosition, MinimapSectionHeaderStyle } = await import('../../../common/model.js');
		const labels = sandbox.spy(Minimap.prototype, 'getSectionHeaderText');
		const { editor } = createEditor();
		const minimap = { enabled: true, size: 'fit' as const, sectionHeaderFontSize: 9, maxColumn: 100 };
		editor.updateOptions({ minimap });
		editor.getModel()!.deltaDecorations([], [{
			range: { startLineNumber: 6, startColumn: 1, endLineNumber: 6, endColumn: 5 },
			options: { description: 'header', minimap: { color: undefined, position: MinimapPosition.Inline, sectionHeaderStyle: MinimapSectionHeaderStyle.Normal, sectionHeaderText: 'HEADER_1234567890_ABCDEF' } }
		}]);
		editor.render(true);
		const first = labels.returnValues.find(value => !!value);
		assert.ok(first);
		labels.resetHistory();
		editor.updateOptions({ minimap: { ...minimap, sectionHeaderFontSize: 22 } });
		editor.render(true);
		const second = labels.returnValues.find(value => !!value);
		assert.ok(second && second.length < first.length);
	});

	test('shared device loss restores both editors without changing scroll, input node, model or selections', async () => {
		const gpu = stubGpu();
		const device = fakeDevice();
		gpu.request.resolves(device.ref);
		const views = [createEditor(), createEditor()];
		const snapshots = views.map(view => ({ lines: view.lines(), input: view.container.querySelector('textarea'), model: view.editor.getModel(), selections: view.editor.getSelections(), scroll: view.editor.getScrollTop() }));
		for (const view of views) {
			view.toggle(true);
		}
		await timeout(0);
		assert.strictEqual(gpu.request.callCount, 1);
		for (const view of views) {
			view.editor.render();
			assert.ok(view.canvas());
			assert.deepStrictEqual(view.lines(), []);
		}
		await device.lose();
		for (const [i, view] of views.entries()) {
			view.editor.render();
			const before = snapshots[i];
			assert.strictEqual(view.canvas(), null);
			assert.deepStrictEqual(view.lines(), before.lines);
			assert.ok(before.input);
			assert.strictEqual(view.container.querySelector('textarea'), before.input);
			assert.strictEqual(view.editor.getModel(), before.model);
			assert.deepStrictEqual(view.editor.getSelections(), before.selections);
			assert.strictEqual(view.editor.getScrollTop(), before.scroll);
			assert.strictEqual(view.editor.getOption(EditorOption.experimentalGpuAcceleration), 'on');
		}
		assert.strictEqual(device.ref.dispose.callCount, 1);
		assert.strictEqual(gpu.request.callCount, 1);
	});

	test('a late request or loss cannot replace or disable a newer device', async () => {
		const gpu = stubGpu();
		const first = new DeferredPromise<IReference<GPUDevice>>();
		const stale = fakeDevice();
		const second = fakeDevice();
		const third = fakeDevice();
		gpu.request.onFirstCall().returns(first.p).onSecondCall().resolves(second.ref).onThirdCall().resolves(third.ref);
		const view = createEditor();
		const lines = view.lines();
		view.toggle(true);
		view.toggle(false);
		view.toggle(true);
		await timeout(0);
		view.editor.render();
		const canvas = view.canvas();
		assert.ok(canvas);
		await first.complete(stale.ref);
		await timeout(0);
		assert.strictEqual(view.canvas(), canvas);
		assert.strictEqual(stale.ref.dispose.callCount, 1);
		assert.strictEqual(gpu.initialize.callCount, 1);
		view.toggle(false);
		assert.deepStrictEqual(view.lines(), lines);
		assert.strictEqual(second.ref.dispose.callCount, 1);
		view.toggle(true);
		await timeout(0);
		view.editor.render();
		const replacement = view.canvas();
		assert.ok(replacement);
		await second.lose();
		view.editor.render();
		assert.strictEqual(view.canvas(), replacement);
		assert.strictEqual(third.ref.dispose.callCount, 0);
	});

	test('one drawing failure restores DOM in the same frame without destroying a peer device', async () => {
		const gpu = stubGpu();
		const device = fakeDevice();
		gpu.request.resolves(device.ref);
		const view = createEditor();
		const peer = createEditor();
		const lines = view.lines();
		view.toggle(true);
		peer.toggle(true);
		await timeout(0);
		view.editor.render();
		peer.editor.render();
		const canvas = peer.canvas();
		assert.ok(view.canvas() && canvas);
		gpu.draw.throws(new Error('submit failed'));
		view.editor.render(true);
		assert.strictEqual(view.canvas(), null);
		assert.deepStrictEqual(view.lines(), lines);
		assert.strictEqual(view.editor.getOption(EditorOption.experimentalGpuAcceleration), 'on');
		assert.strictEqual(peer.canvas(), canvas);
		assert.strictEqual(device.ref.dispose.callCount, 0);
		peer.toggle(false);
		assert.strictEqual(device.ref.dispose.callCount, 1);
	});

	test('initialization failures and pending requests keep long lines horizontally scrollable', async () => {
		const gpu = stubGpu();
		const device = fakeDevice();
		gpu.request.resolves(device.ref);
		gpu.initialize.throws(new Error('pipeline failed'));
		const view = createEditor();
		view.toggle(true);
		view.editor.getModel()!.setValue('x'.repeat(400));
		view.editor.render(true);
		assert.ok(view.editor.getWidthOfLine(1) > 600);
		assert.ok(view.editor.getScrollWidth() > 600);
		await timeout(0);
		view.editor.render();
		assert.strictEqual(view.canvas(), null);
		assert.strictEqual(view.editor.getOption(EditorOption.experimentalGpuAcceleration), 'on');
		assert.strictEqual(device.ref.dispose.callCount, 1);
		assert.deepStrictEqual(view.lines(), ['x'.repeat(400)]);
		const width = view.editor.getScrollWidth();
		view.editor.getModel()!.setValue('x'.repeat(800));
		view.editor.render(true);
		assert.ok(view.editor.getWidthOfLine(1) > width);
		assert.ok(view.editor.getScrollWidth() > width);
	});

	test('closing a pending editor releases its late device without initializing or drawing', async () => {
		const gpu = stubGpu();
		const request = new DeferredPromise<IReference<GPUDevice>>();
		gpu.request.returns(request.p);
		const view = createEditor();
		view.toggle(true);
		view.editor.setModel(null);
		const device = fakeDevice();
		await request.complete(device.ref);
		await timeout(0);
		assert.strictEqual(device.ref.dispose.callCount, 1);
		assert.strictEqual(gpu.rectangles.callCount, 0);
		assert.strictEqual(gpu.initialize.callCount, 0);
		assert.strictEqual(gpu.draw.callCount, 0);
		assert.strictEqual(view.canvas(), null);
	});

	test('async validation failure after submission affects only the drawing view', async () => {
		const gpu = stubGpu();
		const device = fakeDevice();
		gpu.request.resolves(device.ref);
		const view = createEditor();
		const peer = createEditor();
		const lines = view.lines();
		view.toggle(true);
		peer.toggle(true);
		await timeout(0);
		view.editor.render();
		peer.editor.render();
		const peerCanvas = peer.canvas();
		assert.ok(peerCanvas && view.canvas());
		device.popErrorScope.onCall(device.popErrorScope.callCount).resolves({ message: 'invalid command buffer' } as GPUError);
		view.editor.render(true);
		await timeout(0);
		view.editor.render();
		assert.strictEqual(view.canvas(), null);
		assert.deepStrictEqual(view.lines(), lines);
		assert.strictEqual(peer.canvas(), peerCanvas);
		assert.strictEqual(device.ref.dispose.callCount, 0);
	});
});
