/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/browser.css';
import { $, addDisposableListener, EventType, registerExternalFocusChecker, scheduleAtNextAnimationFrame } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { registerOverlayAnchor } from '../../../../base/browser/overlayLayoutElement.js';
import type { CodeWindow } from '../../../../base/browser/window.js';
import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { equalSets } from '../../../../base/common/collections.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IBrowserViewKeyDownEvent } from '../../../../platform/browserView/common/browserView.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { isBrowserHomeUrl } from '../common/browserHome.js';
import { BrowserDimOverlaySettingId, IBrowserViewModel } from '../common/browserView.js';
import { BrowserOverlayManager, BrowserOverlayType } from './overlayManager.js';
import { BrowserDialogs } from './browserDialogs.js';

/** Native browser content presentation without browser chrome or editor ownership. */
export class WebContentsViewHost extends Disposable {

	private _container: HTMLElement | undefined;
	private _model: IBrowserViewModel | undefined;
	private _editorVisible = false;
	/** The types of the overlays that overlap the page. */
	private _overlayTypes: ReadonlySet<BrowserOverlayType> = new Set();
	private _hiddenAsAnchor = false;

	private readonly _placeholderScreenshot = $('.browser-placeholder-screenshot');
	private readonly _overlayPauseElement = $('.browser-overlay-paused');
	private readonly _overlayManager: BrowserOverlayManager;
	private readonly _dialogs: BrowserDialogs;
	private readonly _modelStore = this._register(new DisposableStore());
	private readonly _hideFrame = this._register(new MutableDisposable());
	private readonly _screenshotHandle = this._register(new MutableDisposable());
	private _focusTimeout: ReturnType<typeof setTimeout> | undefined;
	private _screenshotSequence = 0;
	private _wheel?: { x: number; y: number; dx: number; dy: number };
	private _scrolling = false;

	get screenshotElement(): HTMLElement { return this._placeholderScreenshot; }
	get pauseElement(): HTMLElement { return this._overlayPauseElement; }

	/** Whether overlays overlap the page, which hides it behind its placeholder. */
	private get _obscured(): boolean {
		return this._overlayTypes.size > 0;
	}

	constructor(
		private readonly targetWindow: CodeWindow,
		private readonly ensureBrowserFocus: () => void,
		@ILogService private readonly logService: ILogService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._dialogs = this._register(instantiationService.createInstance(BrowserDialogs));

		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(BrowserDimOverlaySettingId)) {
				this._refresh();
			}
		}));

		this._overlayManager = this._register(new BrowserOverlayManager(targetWindow));
		const message = $('.browser-overlay-paused-message');
		const heading = $('.browser-overlay-paused-heading');
		const detail = $('.browser-overlay-paused-detail');
		heading.textContent = localize('browser.overlayPauseHeading.notification', "Paused due to Notification");
		detail.textContent = localize('browser.overlayPauseDetail.notification', "Dismiss the notification to continue using the browser.");
		message.appendChild(heading);
		message.appendChild(detail);
		this._overlayPauseElement.appendChild(message);

		this._register(this._overlayManager.onDidChangeOverlayState(() => this._refreshOverlayObscured()));
		this._refresh();
	}

	onContainerCreated(container: HTMLElement): void {
		this._container = container;
		this._register(addDisposableListener(this._overlayPauseElement, 'wheel', event => {
			if (!this._canScrollBehindPanel() || event.ctrlKey || event.metaKey || event.altKey) { return; }
			const rect = this._overlayPauseElement.getBoundingClientRect();
			if (!rect.width || !rect.height) { return; }
			event.preventDefault();
			event.stopPropagation();
			const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
			const horizontal = event.shiftKey && !event.deltaX;
			this._wheel = {
				x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height,
				dx: (this._wheel?.dx ?? 0) + unit * (horizontal ? event.deltaY : event.deltaX),
				dy: (this._wheel?.dy ?? 0) + unit * (horizontal ? 0 : event.deltaY)
			};
			void this._scrollBehindPanel();
		}, { passive: false }));
		// What moves the container by transforms, such as a card dragged in a window, hides the page meanwhile: it does not move with it
		this._register(registerOverlayAnchor(container, {
			setHidden: hidden => {
				this._hiddenAsAnchor = hidden;
				this._refresh(false, true);
			}
		}));
		this._register(addDisposableListener(container, EventType.FOCUS, () => this.tryFocus()));
		this._register(addDisposableListener(container, EventType.BLUR, () => this._cancelFocusTimeout()));
		this._register(registerExternalFocusChecker(() => ({
			hasFocus: this._shouldShowPage() && !!this._model?.focused,
			window: this._shouldShowPage() && this._model?.focused ? this.targetWindow : undefined,
		})));
		this._refreshOverlayObscured();
	}

	/**
	 * Shows or hides the page with its container. A hide waits a frame so the screenshot
	 * placeholder can take over, unless `immediate`, because the container itself is
	 * hidden and nothing would bridge that frame.
	 */
	setVisible(visible: boolean, immediate = false): void {
		if (this._editorVisible !== visible) {
			this._editorVisible = visible;
			this._refresh(false, immediate);
			this._dialogs.setVisible(visible);
		} else if (!visible && immediate) {
			// A hide requested earlier in this frame still waits for that frame, so hide now.
			this._refresh(false, true);
		}
	}

	layout(): void {
		this._refreshOverlayObscured();
	}

	tryFocus(): boolean {
		const model = this._model;
		if (!model || !this._shouldShowPage()) {
			return false;
		}
		this._container?.focus();
		if (this._focusTimeout || this._model !== model) {
			return true;
		}
		this._focusTimeout = setTimeout(() => {
			this._focusTimeout = undefined;
			const targetDocument = this.targetWindow.document;
			if (this._model !== model || !this._shouldShowPage() || !targetDocument.hasFocus() || targetDocument.activeElement !== this._container) {
				return;
			}
			if (this._model?.visible) {
				void this._model.focus();
			} else {
				this.ensureBrowserFocus();
			}
		}, 10);
		return true;
	}

	setModel(model: IBrowserViewModel | undefined): void {
		if (model === this._model) {
			return;
		}
		this._detachModel();
		if (!model) {
			return;
		}
		this._model = model;
		this._dialogs.setModel(model);
		this._setBackgroundImage(isBrowserHomeUrl(model.url) ? undefined : model.screenshot);
		this._modelStore.add(model.onDidChangeVisibility(() => void this._captureScreenshot()));
		this._modelStore.add(model.onDidKeyCommand(event => void this._handleKeyEvent(event)));
		this._modelStore.add(model.onDidNavigate(() => this._refresh(true)));
		this._modelStore.add(model.onDidChangeLoadingState(() => this._refresh(true)));
		this._modelStore.add(model.onWillDispose(() => this._detachModel(true)));
		this._refresh();
		if (model.visible && this._shouldShowPage()) {
			void this._captureScreenshot();
		}
	}

	private _detachModel(modelDisposing = false): void {
		this._screenshotSequence++;
		const model = this._model;
		if (model && !modelDisposing) {
			void model.setVisible(false).catch(error => this.logService.error('Failed to hide detached browser view', error));
		}
		this._model = undefined;
		this._dialogs.setModel(undefined);
		this._modelStore.clear();
		this._hideFrame.clear();
		this._screenshotHandle.clear();
		this._cancelFocusTimeout();
		this._setBackgroundImage(undefined);
		this._refresh();
	}

	override dispose(): void {
		this._detachModel();
		super.dispose();
	}

	private _canScrollBehindPanel(): boolean {
		return this._editorVisible && !this._hiddenAsAnchor && !!this._model && !this._model.visible && !this._model.error
			&& !isBrowserHomeUrl(this._model.url) && this._overlayTypes.size === 1 && this._overlayTypes.has(BrowserOverlayType.Beacon);
	}

	// Keep at most one capture in flight. Never paint over a different page or a newer overlay.
	private async _scrollBehindPanel(): Promise<void> {
		if (this._scrolling) { return; }
		this._scrolling = true;
		try {
			while (this._wheel && this._model && this._canScrollBehindPanel()) {
				const { x, y, dx, dy } = this._wheel;
				this._wheel = undefined;
				const sequence = this._screenshotSequence;
				const frame = await this._model.scrollBehindPanel(x, y, dx, dy).catch(() => {
					this.logService.trace('Browser scroll frame unavailable');
				});
				if (frame && sequence === this._screenshotSequence && this._canScrollBehindPanel()) { this._setBackgroundImage(frame); }
			}
		} finally {
			this._scrolling = false;
		}
	}

	private _shouldShowPage(): boolean {
		return this._editorVisible
			&& !this._obscured
			&& !this._hiddenAsAnchor
			&& !isBrowserHomeUrl(this._model?.url)
			&& !this._model?.error;
	}

	private _refresh(restartScreenshot = false, hideImmediately = false): void {
		const model = this._model;
		this._wheel = undefined;
		const placeholderActive = !isBrowserHomeUrl(model?.url) && !model?.error;
		const paused = placeholderActive && this._editorVisible && this._obscured;
		const notification = paused && this._overlayTypes.has(BrowserOverlayType.Notification);
		this._placeholderScreenshot.style.display = placeholderActive ? '' : 'none';
		this._overlayPauseElement.classList.toggle('occluded', paused);
		this._overlayPauseElement.classList.toggle('show-message', notification);
		this._overlayPauseElement.classList.toggle('visible', notification || (paused && this.configurationService.getValue<boolean>(BrowserDimOverlaySettingId) === true));
		const show = this._shouldShowPage();
		if (!show || restartScreenshot) {
			this._screenshotSequence++;
			this._screenshotHandle.clear();
			this._cancelFocusTimeout();
		}
		if (!placeholderActive || restartScreenshot) {
			this._setBackgroundImage(undefined);
		}
		if (!model) {
			return;
		}
		// A page may update its URL while scrolling. The previous capture is now stale,
		// and the hidden view has no periodic screenshot to replace it.
		if (restartScreenshot && !model.loading && this._canScrollBehindPanel()) {
			this._wheel = { x: 0, y: 0, dx: 0, dy: 0 };
			void this._scrollBehindPanel();
		}
		if (show) {
			const wasHiding = !!this._hideFrame.value;
			this._hideFrame.clear();
			if (!model.visible) {
				void model.setVisible(true);
				const doc = this.targetWindow.document;
				if (doc.hasFocus() && doc.activeElement === this._container) {
					this.tryFocus();
				}
			} else if (restartScreenshot || wasHiding) {
				void this._captureScreenshot();
			}
		} else if (model.visible) {
			if (hideImmediately || this._obscured || !placeholderActive) {
				this._hideFrame.clear();
				void model.setVisible(false);
			} else if (!this._hideFrame.value) {
				this._hideFrame.value = scheduleAtNextAnimationFrame(this.targetWindow, () => {
					this._hideFrame.clear();
					if (this._model === model && model.visible && !this._shouldShowPage()) {
						void model.setVisible(false);
					}
				});
			}
		}
	}

	private _refreshOverlayObscured(): void {
		if (!this._container) {
			return;
		}
		const types = new Set(this._overlayManager.getOverlappingOverlays(this._container).map(overlay => overlay.type));
		if (!equalSets(types, this._overlayTypes)) {
			this._overlayTypes = types;
			this._refresh();
		}
	}

	private async _captureScreenshot(): Promise<void> {
		this._screenshotHandle.clear();
		const model = this._model;
		const sequence = ++this._screenshotSequence;
		if (!model?.visible || !this._shouldShowPage()) {
			return;
		}
		const current = () => this._model === model && sequence === this._screenshotSequence && model.visible && this._shouldShowPage() && !this._store.isDisposed;
		try {
			const screenshot = await model.captureScreenshot({ quality: 80 });
			if (current()) {
				this._setBackgroundImage(screenshot);
			}
		} catch {
			// The first frame may not yet be available. Retry only while this view is current.
			if (current()) {
				this.logService.trace('Failed to capture browser view screenshot');
			}
		}
		if (current()) {
			const handle = setTimeout(() => void this._captureScreenshot(), 1000);
			this._screenshotHandle.value = toDisposable(() => clearTimeout(handle));
		}
	}

	private _setBackgroundImage(buffer: VSBuffer | undefined): void {
		this._placeholderScreenshot.style.backgroundImage = buffer
			? `url('data:image/jpeg;base64,${encodeBase64(buffer)}')`
			: '';
	}

	private async _handleKeyEvent(keyEvent: IBrowserViewKeyDownEvent): Promise<void> {
		if (!this._container || !this._shouldShowPage()) {
			return;
		}
		try {
			const event = new StandardKeyboardEvent(new KeyboardEvent('keydown', keyEvent));
			this.keybindingService.dispatchEvent(event, this._container);
		} catch (error) {
			this.logService.error('Failed to dispatch browser view key event', error);
		}
	}

	private _cancelFocusTimeout(): void {
		if (this._focusTimeout) {
			clearTimeout(this._focusTimeout);
			this._focusTimeout = undefined;
		}
	}
}
