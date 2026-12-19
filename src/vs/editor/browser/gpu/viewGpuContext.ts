/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener, getActiveWindow } from '../../../base/browser/dom.js';
import { createFastDomNode, type FastDomNode } from '../../../base/browser/fastDomNode.js';
import { Color } from '../../../base/common/color.js';
import { BugIndicatingError } from '../../../base/common/errors.js';
import { Disposable, type IReference, toDisposable } from '../../../base/common/lifecycle.js';
import type { ViewportData } from '../../common/viewLayout/viewLinesViewportData.js';
import type { ViewLineOptions } from '../viewParts/viewLines/viewLineOptions.js';
import { observableValue, runOnChange, type IObservable } from '../../../base/common/observable.js';
import * as strings from '../../../base/common/strings.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { TextureAtlas } from './atlas/textureAtlas.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { GPULifecycle } from './gpuDisposable.js';
import { ensureNonNullable, observeDevicePixelDimensions } from './gpuUtils.js';
import { RectangleRenderer } from './rectangleRenderer.js';
import type { ViewContext } from '../../common/viewModel/viewContext.js';
import { DecorationCssRuleExtractor } from './css/decorationCssRuleExtractor.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { EditorOption, type IEditorOptions } from '../../common/config/editorOptions.js';
import { DecorationStyleCache } from './css/decorationStyleCache.js';
import { InlineDecorationType } from '../../common/viewModel/inlineDecorations.js';

/** One device and atlas per live group of editor views in this window. */
class SharedGpuDevice extends Disposable {
	private static _current: SharedGpuDevice | undefined;

	static acquire(): IReference<SharedGpuDevice> {
		const shared = this._current ??= new SharedGpuDevice();
		shared._references++;
		const release = toDisposable(() => {
			if (--shared._references === 0) {
				shared.dispose();
			}
		});
		return { object: shared, dispose: () => release.dispose() };
	}

	static get atlas(): TextureAtlas | undefined { return this._current?._atlas; }

	private _references = 0;
	private _atlas: TextureAtlas | undefined;
	private readonly _onDidLoseDevice = this._register(new Emitter<void>());
	readonly onDidLoseDevice = this._onDidLoseDevice.event;
	readonly device = this._request();

	private async _request(): Promise<GPUDevice | undefined> {
		let ref: IReference<GPUDevice>;
		try {
			ref = await GPULifecycle.requestDevice();
		} catch (error) {
			this._invalidate();
			throw error;
		}
		if (this._store.isDisposed) {
			ref.dispose();
			return undefined;
		}
		this._register(ref);
		const lost = () => this._invalidate();
		ref.object.lost.then(lost, lost);
		return ref.object;
	}

	private _invalidate(): void {
		if (SharedGpuDevice._current === this) {
			SharedGpuDevice._current = undefined;
			this._onDidLoseDevice.fire();
		}
	}

	getAtlas(device: GPUDevice, instantiationService: IInstantiationService): TextureAtlas {
		return this._atlas ??= this._register(instantiationService.createInstance(TextureAtlas, device.limits.maxTextureDimension2D, undefined, ViewGpuContext.decorationStyleCache));
	}

	override dispose(): void {
		if (SharedGpuDevice._current === this) {
			SharedGpuDevice._current = undefined;
		}
		super.dispose();
	}
}

export class ViewGpuContext extends Disposable {
	/**
	 * The hard cap for line columns rendered by the GPU renderer.
	 */
	readonly maxGpuCols = 2000;

	readonly canvas: FastDomNode<HTMLCanvasElement>;
	readonly ctx: GPUCanvasContext;

	private readonly _shared: SharedGpuDevice;
	private _device!: GPUDevice;
	private readonly _onDidFail = this._register(new Emitter<void>());
	readonly onDidFail = this._onDidFail.event;
	private _failed = false;

	readonly rectangleRenderer: RectangleRenderer;

	private static readonly _decorationCssRuleExtractor = new DecorationCssRuleExtractor();
	static get decorationCssRuleExtractor(): DecorationCssRuleExtractor {
		return ViewGpuContext._decorationCssRuleExtractor;
	}

	private static readonly _decorationStyleCache = new DecorationStyleCache();
	static get decorationStyleCache(): DecorationStyleCache {
		return ViewGpuContext._decorationStyleCache;
	}

	private _atlas: TextureAtlas | undefined;

	/**
	 * The shared texture atlas to use across all views.
	 *
	 * @throws if called before the GPU device is resolved
	 */
	static get atlas(): TextureAtlas {
		const atlas = SharedGpuDevice.atlas;
		if (!atlas) {
			throw new BugIndicatingError('Cannot call ViewGpuContext.textureAtlas before device is resolved');
		}
		return atlas;
	}
	/**
	 * The shared texture atlas to use across all views. This is a convenience alias for
	 * {@link ViewGpuContext.atlas}.
	 *
	 * @throws if called before the GPU device is resolved
	 */
	get atlas(): TextureAtlas {
		if (!this._atlas) {
			throw new BugIndicatingError('GPU texture atlas not initialized');
		}
		return this._atlas;
	}

	readonly canvasDevicePixelDimensions: IObservable<{ width: number; height: number }>;
	readonly devicePixelRatio: IObservable<number>;
	readonly contentLeft: IObservable<number>;

	constructor(
		context: ViewContext,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IConfigurationService configurationService: IConfigurationService,
		@IThemeService private readonly _themeService: IThemeService,
	) {
		super();

		try {
			this.canvas = createFastDomNode(document.createElement('canvas'));
			this.canvas.setClassName('editorCanvas');

			// Adjust the canvas size to avoid drawing under the scroll bar
			this._register(Event.runAndSubscribe(configurationService.onDidChangeConfiguration, e => {
				if (!e || e.affectsConfiguration('editor.scrollbar.verticalScrollbarSize')) {
					const verticalScrollbarSize = configurationService.getValue<IEditorOptions>('editor')?.scrollbar?.verticalScrollbarSize ?? 14;
					this.canvas.domNode.style.boxSizing = 'border-box';
					this.canvas.domNode.style.paddingRight = `${verticalScrollbarSize}px`;
				}
			}));

			this.ctx = ensureNonNullable(this.canvas.domNode.getContext('webgpu'));

			this._register(toDisposable(() => this.ctx.unconfigure()));

			const dprObs = observableValue(this, getActiveWindow().devicePixelRatio);
			this._register(addDisposableListener(getActiveWindow(), 'resize', () => {
				dprObs.set(getActiveWindow().devicePixelRatio, undefined);
			}));
			this.devicePixelRatio = dprObs;
			this._register(runOnChange(this.devicePixelRatio, () => this._atlas?.clear()));

			// Clear decoration CSS caches when theme changes as CSS variables may have different values
			this._register(this._themeService.onDidColorThemeChange(() => {
				ViewGpuContext.decorationCssRuleExtractor.clear();
				this._atlas?.clear();
			}));

			const canvasDevicePixelDimensions = observableValue(this, { width: this.canvas.domNode.width, height: this.canvas.domNode.height });
			this._register(observeDevicePixelDimensions(
				this.canvas.domNode,
				getActiveWindow(),
				(width, height) => {
					this.canvas.domNode.width = width;
					this.canvas.domNode.height = height;
					canvasDevicePixelDimensions.set({ width, height }, undefined);
				}
			));
			this.canvasDevicePixelDimensions = canvasDevicePixelDimensions;

			const contentLeft = observableValue(this, context.configuration.options.get(EditorOption.layoutInfo).contentLeft);
			this._register(context.configuration.onDidChange(() => {
				contentLeft.set(context.configuration.options.get(EditorOption.layoutInfo).contentLeft, undefined);
			}));
			this.contentLeft = contentLeft;

			this.rectangleRenderer = this._register(this._instantiationService.createInstance(RectangleRenderer, context, this.contentLeft, this.devicePixelRatio, this.canvas.domNode, this.ctx));
			this._shared = this._register(SharedGpuDevice.acquire()).object;
			this._register(this._shared.onDidLoseDevice(() => this.fail()));
		} catch (error) {
			this.dispose();
			throw error;
		}
	}

	get device(): Promise<GPUDevice | undefined> {
		return this._shared.device;
	}

	initialize(device: GPUDevice, initializeLines: () => void): void {
		this._device = device;
		this._atlas = this._shared.getAtlas(device, this._instantiationService);
		this.runWithErrorScopes(() => {
			this.rectangleRenderer.initWebgpu(device);
			initializeLines();
		});
	}

	// Most WebGPU validation failures are reported asynchronously. Pop the scopes
	// synchronously so errors from another editor on this device cannot leak in.
	runWithErrorScopes(draw: () => void): void {
		let depth = 0;
		try {
			for (const filter of ['internal', 'out-of-memory', 'validation'] as const) {
				this._device.pushErrorScope(filter);
				depth++;
			}
			draw();
		} finally {
			while (depth-- > 0) {
				this._device.popErrorScope().then(error => {
					if (error) {
						this.fail();
					}
				}, () => this.fail());
			}
		}
	}

	fail(): void {
		if (!this._store.isDisposed && !this._failed) {
			this._failed = true;
			this._onDidFail.fire();
		}
	}

	/**
	 * This method determines which lines can be and are allowed to be rendered using the GPU
	 * renderer. Eventually this should trend all lines, except maybe exceptional cases like
	 * decorations that use class names.
	 */
	public canRender(options: ViewLineOptions, viewportData: ViewportData, lineNumber: number): boolean {
		const data = viewportData.getViewLineRenderingData(lineNumber);

		// Check if the line has simple attributes that aren't supported
		if (
			data.containsRTL ||
			data.maxColumn > this.maxGpuCols ||
			requiresDomFullwidthCharacterRendering(options, data.content)
		) {
			return false;
		}

		// Check if all inline decorations are supported
		if (data.inlineDecorations.length > 0) {
			let supported = true;
			for (const decoration of data.inlineDecorations) {
				if (decoration.type !== InlineDecorationType.Regular) {
					supported = false;
					break;
				}
				const styleRules = ViewGpuContext._decorationCssRuleExtractor.getStyleRules(this.canvas.domNode, decoration.inlineClassName);
				supported &&= styleRules.every(rule => {
					// Pseudo classes aren't supported currently
					if (rule.selectorText.includes(':')) {
						return false;
					}
					for (const r of rule.style) {
						if (!supportsCssRule(r, rule.style)) {
							return false;
						}
					}
					return true;
				});
				if (!supported) {
					break;
				}
			}
			return supported;
		}

		return true;
	}

	/**
	 * Like {@link canRender} but returns detailed information about why the line cannot be rendered.
	 */
	public canRenderDetailed(options: ViewLineOptions, viewportData: ViewportData, lineNumber: number): string[] {
		const data = viewportData.getViewLineRenderingData(lineNumber);
		const reasons: string[] = [];
		if (data.containsRTL) {
			reasons.push('containsRTL');
		}
		if (data.maxColumn > this.maxGpuCols) {
			reasons.push('maxColumn > maxGpuCols');
		}
		if (requiresDomFullwidthCharacterRendering(options, data.content)) {
			reasons.push('useTwoCellFullwidthCharacters');
		}
		if (data.inlineDecorations.length > 0) {
			let supported = true;
			const problemTypes: InlineDecorationType[] = [];
			const problemSelectors: string[] = [];
			const problemRules: string[] = [];
			for (const decoration of data.inlineDecorations) {
				if (decoration.type !== InlineDecorationType.Regular) {
					problemTypes.push(decoration.type);
					supported = false;
					continue;
				}
				const styleRules = ViewGpuContext._decorationCssRuleExtractor.getStyleRules(this.canvas.domNode, decoration.inlineClassName);
				supported &&= styleRules.every(rule => {
					// Pseudo classes aren't supported currently
					if (rule.selectorText.includes(':')) {
						problemSelectors.push(rule.selectorText);
						return false;
					}
					for (const r of rule.style) {
						if (!supportsCssRule(r, rule.style)) {
							// eslint-disable-next-line local/code-no-any-casts, @typescript-eslint/no-explicit-any
							problemRules.push(`${r}: ${rule.style[r as any]}`);
							return false;
						}
					}
					return true;
				});
				if (!supported) {
					continue;
				}
			}
			if (problemTypes.length > 0) {
				reasons.push(`inlineDecorations with unsupported types (${problemTypes.map(e => `\`${e}\``).join(', ')})`);
			}
			if (problemRules.length > 0) {
				reasons.push(`inlineDecorations with unsupported CSS rules (${problemRules.map(e => `\`${e}\``).join(', ')})`);
			}
			if (problemSelectors.length > 0) {
				reasons.push(`inlineDecorations with unsupported CSS selectors (${problemSelectors.map(e => `\`${e}\``).join(', ')})`);
			}
		}
		return reasons;
	}
}

function requiresDomFullwidthCharacterRendering(options: ViewLineOptions, content: string): boolean {
	if (!options.useTwoCellFullwidthCharacters) {
		return false;
	}
	const limit = options.stopRenderingLineAfter === -1 ? content.length : Math.min(options.stopRenderingLineAfter, content.length);
	for (let offset = 0; offset < limit; offset++) {
		if (strings.isFullWidthCharacter(content.charCodeAt(offset))) {
			return true;
		}
	}
	return false;
}

/**
 * A list of supported decoration CSS rules that can be used in the GPU renderer.
 */
const gpuSupportedDecorationCssRules = [
	'color',
	'font-weight',
	'opacity',
	'text-decoration',
	'text-decoration-color',
	'text-decoration-line',
	'text-decoration-style',
	'text-decoration-thickness',
];

function supportsCssRule(rule: string, style: CSSStyleDeclaration) {
	if (!gpuSupportedDecorationCssRules.includes(rule)) {
		return false;
	}
	// Check for values that aren't supported
	switch (rule) {
		case 'text-decoration':
		case 'text-decoration-line': {
			const value = style.getPropertyValue(rule);
			// Only line-through is supported currently
			return value === 'line-through';
		}
		case 'text-decoration-color': {
			const value = style.getPropertyValue(rule);
			// Support var(--something, initial/inherit) which falls back to currentcolor
			if (/^var\(--[^,]+,\s*(?:initial|inherit)\)$/.test(value)) {
				return true;
			}
			// Support parsed color values
			return Color.Format.CSS.parse(value) !== null;
		}
		case 'text-decoration-style': {
			const value = style.getPropertyValue(rule);
			// Only 'initial' (solid) is supported
			return value === 'initial';
		}
		case 'text-decoration-thickness': {
			const value = style.getPropertyValue(rule);
			// Only pixel values and 'initial' are supported
			return value === 'initial' || /^\d+(\.\d+)?px$/.test(value);
		}
		default: return true;
	}
}
