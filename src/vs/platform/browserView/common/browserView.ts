/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// eslint-disable-next-line local/code-import-patterns -- Internal type-only DTOs shared with the bundled OJ extension.
import type { AtCoderSubmissionPhase, SubmissionOutcome, ProblemRef, ProblemDocument, ProblemReadOptions, LoginSummary, LanguageOption, LanguageCatalogue, ILuoguSourcePayload, INowcoderSourcePayload, ICodeforcesSourcePayload, ILanqiaoSourcePayload, ILanqiaoProgress, RecordRef, RecordSnapshot } from 'becoder-oj-connect';
import { Event } from '../../../base/common/event.js';
import { VSBuffer } from '../../../base/common/buffer.js';
import { localize } from '../../../nls.js';
import { IPermissionCategoryState, ISerializedBrowserPermissionsSnapshot, IBrowserDeviceCandidate, BrowserDeviceType, PermissionCategory } from './browserPermissions.js';
import type { IAtCoderTaskForm, IAtCoderSourcePayload } from './atcoderWorkflow.js';

const commandPrefix = 'workbench.action.browser';
export type BrowserNetworkState = 'ready' | 'submitting' | 'reconnecting';
export type BrowserNetworkResult = Exclude<BrowserNetworkState, 'ready'> | 'completed' | 'proxy' | 'dns' | 'connections';
export enum BrowserViewCommandId {
	// Tab management
	Open = `${commandPrefix}.open`,
	OpenFile = `${commandPrefix}.openFile`,
	NewTab = `${commandPrefix}.newTab`,
	DuplicateTab = `${commandPrefix}.duplicateTab`,
	QuickOpen = `${commandPrefix}.quickOpen`,
	OpenOrList = `${commandPrefix}.openOrList`,
	CloseAll = `${commandPrefix}.closeAll`,
	CloseAllInGroup = `${commandPrefix}.closeAllInGroup`,

	// Navigation
	GoBack = `${commandPrefix}.goBack`,
	GoForward = `${commandPrefix}.goForward`,
	Reload = `${commandPrefix}.reload`,
	HardReload = `${commandPrefix}.hardReload`,

	// Editor actions
	FocusUrlInput = `${commandPrefix}.focusUrlInput`,
	Reconnect = `${commandPrefix}.reconnect`,
	OpenExternal = `${commandPrefix}.openExternal`,
	OpenSettings = `${commandPrefix}.openSettings`,
	ImportProblem = `${commandPrefix}.importProblem`,
	GetProblem = `${commandPrefix}.getProblem`,

	// Favorites
	ToggleFavorite = `${commandPrefix}.toggleFavorite`,

	// Permissions
	ManagePermissions = `${commandPrefix}.managePermissions`,

	// Dev Tools
	ToggleDevTools = `${commandPrefix}.toggleDevTools`,

	// Storage
	ClearGlobalStorage = `${commandPrefix}.clearGlobalStorage`,
	ClearWorkspaceStorage = `${commandPrefix}.clearWorkspaceStorage`,
	ClearEphemeralStorage = `${commandPrefix}.clearEphemeralStorage`,

	// Find in page
	ShowFind = `${commandPrefix}.showFind`,
	HideFind = `${commandPrefix}.hideFind`,
	FindNext = `${commandPrefix}.findNext`,
	FindPrevious = `${commandPrefix}.findPrevious`,
}

export interface IBrowserViewRect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

/**
 * The full set of configuration a window contributes for the browser views it
 * owns. Sent as a single unit by the owning window.
 */
export interface IBrowserViewWindowConfiguration {
	/** Resolved appearance of the owning window's integrated browser. */
	readonly appearance?: IBrowserViewAppearance;
	/** Map of command ID to accelerator label for context menus. */
	readonly keybindings: { [commandId: string]: string };
	/** Maximum number of entries to retain per browser session history. */
	readonly maxHistoryEntries?: number;
	/**
	 * The window's contribution to the `file://` allowlist used by integrated
	 * browser sessions. Main unions every window's contribution into a
	 * process-wide allowlist; entries are dropped when the window is destroyed.
	 * Usually `getTrustedUris()` plus, when the workspace itself is trusted, its
	 * workspace folder paths.
	 */
	readonly trustedFileRoots: readonly string[];
	/**
	 * Whether Workspace Trust is disabled entirely
	 * (`security.workspace.trust.enabled: false`) for this window. When
	 * `true`, every `file://` request is allowed regardless of
	 * {@link trustedFileRoots} since there is no meaningful notion of an
	 * untrusted folder to enforce.
	 */
	readonly trustAllFiles: boolean;
}

export interface IBrowserViewAppearance {
	readonly colorScheme: 'light' | 'dark';
	readonly backgroundColor: string;
}

export interface IBrowserViewBounds {
	windowId: number;
	x: number;
	y: number;
	width: number;
	height: number;
	zoomFactor: number;
	cornerRadius: number;
	emulation?: {
		scale: number;
	};
}

export interface IBrowserViewCaptureScreenshotOptions {
	/**
	 * JPEG quality from 0-100. Only applies when `format` is `'jpeg'`.
	 */
	quality?: number;
	/**
	 * Encoding for the captured image. Defaults to `'jpeg'`.
	 * `'png'` is lossless (no compression artifacts) at the cost of a larger buffer.
	 */
	format?: 'jpeg' | 'png';
	screenRect?: IBrowserViewRect;
	pageRect?: IBrowserViewRect;
	/**
	 * When true, capture the full scrollable document, not just the visible viewport.
	 * Ignored when `screenRect` or `pageRect` is set.
	 */
	fullPage?: boolean;
	/**
	 * When true, wait for the next compositor frame to be presented before capturing.
	 * Use this when the caller has just torn down an in-page overlay (e.g. the area
	 * picker's dashed selection rectangle) that would otherwise still be present in
	 * the GPU surface that `capturePage` reads.
	 *
	 * Adds ~1 frame of latency (bounded by a short timeout fallback), so leave off
	 * for captures that don't follow a DOM teardown.
	 */
	awaitNextPaint?: boolean;
}

/**
 * Identifies who owns a browser view's lifecycle.
 * The owner is set at creation time and never changes.
 */
export interface IBrowserViewOwner {
	/** The main code window ID that owns this view's lifecycle. */
	readonly mainWindowId: number;
}

/**
 * Summary information about a browser view, including its current state and
 * ownership. Returned by the main service when listing or creating views.
 */
export interface IBrowserViewInfo {
	readonly id: string;
	readonly owner: IBrowserViewOwner;
	readonly state: IBrowserViewState;
}

/**
 * Editor opening hints passed from the main process to the workbench.
 */
export interface IBrowserViewOpenOptions {
	readonly preserveFocus?: boolean;
	readonly background?: boolean;
	readonly pinned?: boolean;
	/** The parent view ID. Used by the workbench to place the new tab in the same editor group. */
	readonly parentViewId?: string;
	/** When set, open in an auxiliary (new) window with these bounds. */
	readonly auxiliaryWindow?: { x?: number; y?: number; width?: number; height?: number };
}

export interface IBrowserViewCreatedEvent {
	readonly info: IBrowserViewInfo;

	// May be omitted to create the view without opening an editor.
	readonly openOptions?: IBrowserViewOpenOptions;
}

export interface IBrowserViewCreateOptions {
	/** Only duplicate the original tab if the location, window and session still match. */
	readonly duplicateFrom?: string;
	readonly owner: IBrowserViewOwner;
	readonly sessionOptions: IBrowserSessionOptions;
	readonly initialState?: Partial<IBrowserViewState>;
}

/** `applicationSharedStorage` keys this session writes to. Empty for ephemeral sessions. */
export interface IBrowserViewStorageKeys {
	readonly history?: string;
	readonly favicons?: string;
	readonly permissions?: string;
}

export interface IBrowserViewState {
	url: string;
	title: string;
	canGoBack: boolean;
	canGoForward: boolean;
	loading: boolean;
	focused: boolean;
	visible: boolean;
	isDevToolsOpen: boolean;
	lastScreenshot: VSBuffer | undefined;
	lastFavicon: string | undefined;
	lastError: IBrowserViewLoadError | undefined;
	certificateError: IBrowserViewCertificateError | undefined;
	storageScope: BrowserViewStorageScope;
	storageKeys: IBrowserViewStorageKeys;
	permissions: ISerializedBrowserPermissionsSnapshot;
	pendingDialog?: IBrowserViewDialog;
	browserZoomIndex: number;
	device: IBrowserDeviceProfile | undefined;
}

/**
 * Only the current top-level origin or a pending main-frame navigation may request website sign-in.
 * This is stricter than Chrome, which only blocks cross-origin images.
 */
export function getBrowserViewAuthenticationOrigin(url: string, mainFrameOrigin: string, navigationOrigin: string | undefined): string | undefined {
	const target = URL.parse(url);
	if (!target || (target.protocol !== 'https:' && target.protocol !== 'http:')) {
		return undefined;
	}
	const origin = target.origin;
	return origin && origin !== 'null' && (origin === mainFrameOrigin || origin === navigationOrigin) ? origin : undefined;
}

export interface IBrowserViewDialog {
	readonly requestId: string;
	readonly type: 'login' | 'alert' | 'confirm' | 'prompt';
	readonly origin: string;
	readonly message?: string;
	readonly defaultPrompt?: string;
}

export interface IBrowserViewDialogResponse {
	readonly accept: boolean;
	readonly username?: string;
	readonly password?: string;
	readonly promptText?: string;
}

export interface IBrowserViewNavigationEvent {
	url: string;
	title: string;
	canGoBack: boolean;
	canGoForward: boolean;
	certificateError: IBrowserViewCertificateError | undefined;
}

export interface IBrowserViewLoadingEvent {
	loading: boolean;
	error?: IBrowserViewLoadError;
}

export interface IBrowserViewLoadError {
	url: string;
	errorCode: number;
	errorDescription: string;
	certificateError?: IBrowserViewCertificateError;
}

export interface IBrowserViewCertificateError {
	host: string;
	fingerprint: string;
	error: string;
	url: string;
	hasTrustedException: boolean;
	issuerName: string;
	subjectName: string;
	validStart: number;
	validExpiry: number;
}

export interface IBrowserViewFocusEvent {
	focused: boolean;
}

export interface IBrowserViewVisibilityEvent {
	visible: boolean;
}

export interface IBrowserViewDevToolsStateEvent {
	isDevToolsOpen: boolean;
}

export interface IBrowserViewKeyDownEvent {
	key: string;
	keyCode: number;
	code: string;
	ctrlKey: boolean;
	shiftKey: boolean;
	altKey: boolean;
	metaKey: boolean;
	repeat: boolean;
}

export interface IBrowserViewTitleChangeEvent {
	title: string;
}

export interface IBrowserViewFaviconChangeEvent {
	favicon: string | undefined;
}

export interface IBrowserViewPermissionRequestEvent {
	origin: string;
	category: PermissionCategory;
	device?: IBrowserViewDeviceRequest;
}

export interface IBrowserViewDeviceRequest {
	requestId: string;
	deviceType: BrowserDeviceType;
	devices: IBrowserDeviceCandidate[];
}

export interface IBrowserViewFindInPageOptions {
	recompute?: boolean;
	forward?: boolean;
	matchCase?: boolean;
}

export interface IBrowserViewFindInPageResult {
	activeMatchOrdinal: number;
	matches: number;
	selectionArea?: IBrowserViewRect;
	finalUpdate: boolean;
}

export enum BrowserViewStorageScope {
	Global = 'global',
	Workspace = 'workspace',
	Ephemeral = 'ephemeral'
}

export interface IBrowserSessionOptions {
	/** Storage / data-isolation scope for the session. */
	scope: BrowserViewStorageScope;
}

export const ipcBrowserViewChannelName = 'browserView';

/**
 * Discrete zoom levels matching Edge/Chrome.
 * Note: When those browsers say "33%" and "67%" zoom, they really mean 33.33...% and 66.66...%
 */
export const browserZoomFactors = [0.25, 1 / 3, 0.5, 2 / 3, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5] as const;
export const browserZoomDefaultIndex = browserZoomFactors.indexOf(1);
export function browserZoomLabel(zoomFactor: number): string {
	return localize('browserZoomPercent', "{0}%", Math.round(zoomFactor * 100));
}
export function browserZoomAccessibilityLabel(zoomFactor: number): string {
	return localize('browserZoomAccessibilityLabel', "Page Zoom: {0}%", Math.round(zoomFactor * 100));
}

/**
 * The active device emulation profile. `undefined` fields mean "use the host default" for that property.
 */
export interface IBrowserDeviceProfile {
	readonly width?: number;
	readonly height?: number;
	readonly mobile?: boolean;
	readonly userAgent?: string;
	readonly deviceScaleFactor?: number;
}

/**
 * This should match the isolated world ID defined in `preload-browserView.ts`.
 */
export const browserViewIsolatedWorldId = 999;

export interface IBrowserQuoteBlock {
	readonly kind: 'heading' | 'code';
	readonly start: number;
	readonly end: number;
}

export interface IBrowserSelectionOwner {
	readonly windowId: number;
	readonly viewId: string;
}

export interface IBrowserSelectionMenu extends IBrowserSelectionOwner {
	readonly id: string;
	readonly x: number;
	readonly y: number;
}

export type BrowserSelectionMenuAction = 'quote' | 'translate' | 'copy';

export interface IBrowserSelectionRequest extends IBrowserSelectionOwner {
	readonly id: string;
	readonly action: 'quote' | 'translate';
}

export interface IBrowserViewService {
	/** A visible, non-task browser editor subscribes for its own lifetime. Never broadcast selection ids. */
	onDynamicDidRequestBrowserSelectionMenu(owner: IBrowserSelectionOwner): Event<IBrowserSelectionMenu>;
	resolveBrowserSelectionMenu(owner: IBrowserSelectionOwner, id: string, action?: BrowserSelectionMenuAction): Promise<void>;
	onDynamicDidRequestBrowserSelection(owner: IBrowserSelectionOwner): Event<IBrowserSelectionRequest>;
	onDynamicDidInvalidateBrowserSelection(windowId: number): Event<{ windowId: number; id: string }>;
	takeBrowserSelection(windowId: number, id: string): Promise<{ text: string; blocks?: readonly IBrowserQuoteBlock[]; viewId: string; revision: number } | undefined>;
	releaseBrowserSelection(windowId: number, id: string): Promise<void>;

	/**
	 * Fires when a new browser view is created from an internal source (e.g. CDP or window.open).
	 */
	onDidCreateBrowserView: Event<IBrowserViewCreatedEvent>;
	readonly onDidChangeAtCoderSubmission: Event<{ windowId: number; viewId: string; phase: AtCoderSubmissionPhase | 'verification-request' }>;
	readonly onDidRequireLuoguCaptcha: Event<{ windowId: number; requestId: string; image: string }>;
	readonly onDidCancelLuoguCaptcha: Event<{ windowId: number; requestId: string }>;
	openNowcoderSession(windowId: number, scope: BrowserViewStorageScope): Promise<string>;
	prepareNowcoderTask(id: string, windowId: number, problem: ProblemRef): Promise<{ languages: readonly LanguageOption[]; hasDraft: boolean; ownerKey: string }>;
	submitNowcoderTask(id: string, windowId: number, problem: ProblemRef, payload: INowcoderSourcePayload, ownerKey: string, requestId: string): Promise<SubmissionOutcome>;
	cancelNowcoderTask(id: string, windowId: number, requestId: string): Promise<void>;
	readNowcoderRecord(id: string, windowId: number, record: RecordRef): Promise<RecordSnapshot>;
	releaseNowcoderRecord(id: string, windowId: number, record: RecordRef): Promise<void>;
	reconcileNowcoderAttempt(id: string, windowId: number, attemptId: string): Promise<SubmissionOutcome>;
	openCodeforcesSession(windowId: number, scope: BrowserViewStorageScope): Promise<string>;
	prepareCodeforcesTask(id: string, windowId: number, problem: ProblemRef): Promise<{ languages: readonly LanguageOption[]; hasDraft: boolean; ownerKey: string }>;
	submitCodeforcesTask(id: string, windowId: number, problem: ProblemRef, payload: ICodeforcesSourcePayload, ownerKey: string, requestId: string): Promise<SubmissionOutcome>;
	cancelCodeforcesTask(id: string, windowId: number, requestId: string): Promise<void>;
	readCodeforcesRecord(id: string, windowId: number, record: RecordRef): Promise<RecordSnapshot>;
	releaseCodeforcesRecord(id: string, windowId: number, record: RecordRef): Promise<void>;
	reconcileCodeforcesAttempt(id: string, windowId: number, attemptId: string): Promise<SubmissionOutcome>;
	openLuoguSession(windowId: number, scope: BrowserViewStorageScope): Promise<string>;
	readAtCoderLogin(windowId: number, scope: BrowserViewStorageScope): Promise<LoginSummary>;
	getLuoguCaptcha(windowId: number, requestId: string): Promise<string>;
	answerLuoguCaptcha(windowId: number, requestId: string, answer: string | undefined): Promise<void>;
	readonly onDidChangeOjSession: Event<{ windowId: number; summaryOnly?: boolean; site: 'luogu' | 'atcoder' | 'nowcoder' | 'codeforces' | 'lanqiao' }>;
	readonly onDidInvalidateBrowserOjProblem: Event<{ windowId: number; requestId: string }>;
	openLanqiaoSession(windowId: number, scope: BrowserViewStorageScope): Promise<string>;
	cancelLanqiaoOperations(windowId: number): Promise<void>;
	prepareLanqiaoTask(id: string, windowId: number, problem: ProblemRef): Promise<{ ownerKey: string; hasDraft: boolean; languages: readonly LanguageOption[] }>;
	submitLanqiaoTask(id: string, windowId: number, problem: ProblemRef, payload: ILanqiaoSourcePayload, ownerKey: string, requestId: string): Promise<SubmissionOutcome>;
	readLanqiaoProgress(id: string, windowId: number, requestId: string): Promise<ILanqiaoProgress | undefined>;
	cancelLanqiaoTask(id: string, windowId: number, requestId: string): Promise<void>;
	releaseLanqiaoPreparation(id: string, windowId: number, ownerKey: string): Promise<void>;
	readLanqiaoRecord(id: string, windowId: number, record: RecordRef): Promise<RecordSnapshot>;
	releaseLanqiaoRecord(id: string, windowId: number, record: RecordRef): Promise<void>;
	reconcileLanqiaoAttempt(id: string, windowId: number, attemptId: string): Promise<SubmissionOutcome>;
	watchOjSession(id: string, windowId: number): Promise<void>;
	updateLuoguSession(id: string, windowId: number, operation: 'invalidateLuoguSession' | 'releaseLuoguRecord', record?: RecordRef): Promise<void>;

	/**
	 * Dynamic events that return an Event for a specific browser view ID.
	 */
	onDynamicDidNavigate(id: string): Event<IBrowserViewNavigationEvent>;
	onDynamicDidChangeLoadingState(id: string): Event<IBrowserViewLoadingEvent>;
	onDynamicDidChangeFocus(id: string): Event<IBrowserViewFocusEvent>;
	onDynamicDidChangeVisibility(id: string): Event<IBrowserViewVisibilityEvent>;
	onDynamicDidChangeDevToolsState(id: string): Event<IBrowserViewDevToolsStateEvent>;
	onDynamicDidKeyCommand(id: string): Event<IBrowserViewKeyDownEvent>;
	onDynamicDidChangeTitle(id: string): Event<IBrowserViewTitleChangeEvent>;
	onDynamicDidChangeFavicon(id: string): Event<IBrowserViewFaviconChangeEvent>;
	onDynamicDidFindInPage(id: string): Event<IBrowserViewFindInPageResult>;
	onDynamicDidClose(id: string): Event<void>;
	onDynamicDidChangeDeviceEmulation(id: string): Event<IBrowserDeviceProfile | undefined>;
	onDynamicDidRequestPermission(id: string): Event<IBrowserViewPermissionRequestEvent>;
	/** Subscribe while the host is visible. Receives the live request, then changes. Hiding expires its answer ID. */
	onDynamicDidChangeDialog(id: string): Event<IBrowserViewDialog | undefined>;
	respondToDialog(id: string, requestId: string, response: IBrowserViewDialogResponse): Promise<void>;
	onDynamicDidChangePermissions(id: string): Event<ISerializedBrowserPermissionsSnapshot>;

	/**
	 * Get all known browser views with their ownership and state information.
	 */
	getBrowserViews(windowId?: number): Promise<IBrowserViewInfo[]>;

	/**
	 * Get or create a browser view instance. Does not fire `onDidCreateBrowserView`.
	 *
	 * @param id The browser view identifier
	 * @param options Creation options. If a view with the given ID already exists, these options are ignored.
	 */
	getOrCreateBrowserView(id: string, options: IBrowserViewCreateOptions): Promise<IBrowserViewState>;

	/**
	 * Destroy a browser view instance
	 * @param id The browser view identifier
	 */
	destroyBrowserView(id: string): Promise<void>;

	/**
	 * Get the state of an existing browser view by ID, or throw if it doesn't exist
	 * @param id The browser view identifier
	 * @return The state of the browser view for the given ID
	 * @throws If no browser view exists for the given ID
	 */
	getState(id: string): Promise<IBrowserViewState>;

	/**
	 * Update the bounds of a browser view
	 * @param id The browser view identifier
	 * @param bounds The new bounds for the view
	 */
	layout(id: string, bounds: IBrowserViewBounds): Promise<void>;

	/**
	 * Set the visibility of a browser view
	 * @param id The browser view identifier
	 * @param visible Whether the view should be visible
	 */
	setVisible(id: string, visible: boolean): Promise<void>;
	scrollBehindPanel(id: string, url: string, x: number, y: number, dx: number, dy: number): Promise<VSBuffer | undefined>;

	/**
	 * Navigate the browser view to a URL
	 * @param id The browser view identifier
	 * @param url The URL to navigate to
	 */
	loadURL(id: string, url: string): Promise<void>;

	/**
	 * Get the current URL of a browser view
	 * @param id The browser view identifier
	 */
	getURL(id: string): Promise<string>;

	/**
	 * Go back in navigation history
	 * @param id The browser view identifier
	 */
	goBack(id: string): Promise<void>;

	/**
	 * Go forward in navigation history
	 * @param id The browser view identifier
	 */
	goForward(id: string): Promise<void>;

	/**
	 * Reload the current page
	 * @param id The browser view identifier
	 * @param hard Whether to do a hard reload (bypassing cache)
	 */
	reload(id: string, hard?: boolean): Promise<void>;
	getBrowserNetworkState(id: string, windowId: number): Promise<BrowserNetworkState>;
	reconnectBrowserNetwork(id: string, windowId: number): Promise<BrowserNetworkResult>;
	beginOjSubmission(windowId: number, scope: BrowserViewStorageScope): Promise<string>;
	endOjSubmission(windowId: number, token: string): Promise<void>;

	/**
	 * Toggle developer tools for the browser view.
	 * @param id The browser view identifier
	 */
	toggleDevTools(id: string): Promise<void>;

	/**
	 * Check if the view can go back
	 * @param id The browser view identifier
	 */
	canGoBack(id: string): Promise<boolean>;

	/**
	 * Check if the view can go forward
	 * @param id The browser view identifier
	 */
	canGoForward(id: string): Promise<boolean>;

	/**
	 * Capture a screenshot of the browser view
	 * @param id The browser view identifier
	 * @param options Screenshot options (quality and rect)
	 * @returns Screenshot as a buffer
	 */
	captureScreenshot(id: string, options?: IBrowserViewCaptureScreenshotOptions): Promise<VSBuffer>;

	/**
	 * Focus the browser view
	 * @param id The browser view identifier
	 * @param force Whether to force focus even if the view's window is not focused.
	 */
	focus(id: string, force?: boolean): Promise<void>;

	/**
	 * Find text in the browser view's page
	 * @param id The browser view identifier
	 * @param text The text to search for
	 * @param options Find options (forward direction, find next)
	 */
	findInPage(id: string, text: string, options?: IBrowserViewFindInPageOptions): Promise<void>;

	/**
	 * Stop the find in page session
	 * @param id The browser view identifier
	 * @param keepSelection Whether to keep the current selection
	 */
	stopFindInPage(id: string, keepSelection?: boolean): Promise<void>;

	/**
	 * Get the currently selected text in the browser view.
	 * Returns immediately with empty string if the page is still loading.
	 * @param id The browser view identifier
	 * @returns The selected text, or empty string if no selection or page is loading
	 */
	getSelectedText(id: string): Promise<string>;

	/** Execute only the bundled problem parser, in the owning window's view. */
	parseProblem(id: string, windowId: number): Promise<{ url: string; json: string }>;
	getProblemParserPatterns(): Promise<readonly string[]>;
	resolveBrowserProblem(url: string): Promise<ProblemRef | undefined>;
	/** Rendered content of an already loaded view; does not navigate or fetch. */
	readCurrentPage(id: string, windowId: number, expectedURL: string): Promise<string>;

	/** Luogu and Nowcoder shortcut reads use their previously acquired persistent Session ID. */
	readOjProblem(id: string, windowId: number, problem: ProblemRef, requestId: string): Promise<ProblemDocument>;
	/** Get Problem reads with the owning webpage's exact Session, including temporary sessions. */
	readBrowserOjProblem(id: string, windowId: number, problem: ProblemRef, requestId: string, options?: ProblemReadOptions): Promise<ProblemDocument>;
	/** Retire a browser Get's original Session/page guards after extension publication ends. */
	releaseBrowserOjProblem(windowId: number, requestId: string): Promise<void>;
	readOjStatement(windowId: number, scope: BrowserViewStorageScope, problem: ProblemRef, requestId: string, options?: ProblemReadOptions): Promise<ProblemDocument>;
	cancelOjStatementRead(windowId: number, requestId: string): Promise<void>;
	/** Only for a newly created hidden OJ reader: retain its DOM and stop remaining subresources. */
	readOjLanguages(windowId: number, scope: BrowserViewStorageScope, problem: ProblemRef, requestId: string): Promise<LanguageCatalogue>;
	cancelOjLanguageRead(windowId: number, requestId: string): Promise<void>;
	cancelOjOperations(windowId: number): Promise<void>;
	cancelOjPreparations(windowId: number): Promise<void>;
	readOjLogin(id: string, windowId: number, site: 'luogu' | 'atcoder' | 'nowcoder' | 'codeforces' | 'lanqiao', requestId?: string, manual?: boolean): Promise<LoginSummary & { readonly needsVerification?: true }>;
	readCodeforcesLoginPage(viewId: string, windowId: number, sessionId: string): Promise<LoginSummary & { readonly needsVerification?: true }>;
	cancelOjLoginRead(windowId: number, requestId: string): Promise<void>;
	prepareLuoguTask(id: string, windowId: number, problem: ProblemRef): Promise<{ languages: readonly LanguageOption[]; hasDraft: boolean; ownerKey: string }>;
	submitLuoguTask(id: string, windowId: number, problem: ProblemRef, payload: ILuoguSourcePayload, ownerKey: string, requestId: string): Promise<SubmissionOutcome>;
	cancelLuoguTask(id: string, windowId: number, requestId: string): Promise<void>;
	readLuoguRecord(id: string, windowId: number, record: RecordRef): Promise<RecordSnapshot>;
	reconcileLuoguAttempt(attemptId: string, windowId: number): Promise<SubmissionOutcome>;

	/** User-triggered inspection/filling of the current task form. Never sends a submission. */
	prepareAtCoderTask(id: string, windowId: number, expectedURL: string, payload?: IAtCoderSourcePayload): Promise<IAtCoderTaskForm>;
	/** Explicit user action: prepare/send once, then resolve a verified new record. */
	sendAndConfirmAtCoderTask(id: string, windowId: number, expectedURL: string, payload: IAtCoderSourcePayload): Promise<SubmissionOutcome>;
	readAtCoderRecord(scope: BrowserViewStorageScope, windowId: number, record: RecordRef): Promise<RecordSnapshot>;
	releaseAtCoderRecord(scope: BrowserViewStorageScope, windowId: number, record: RecordRef): Promise<void>;
	reconcileAtCoderAttempt(attemptId: string, windowId: number): Promise<SubmissionOutcome>;
	answerAtCoderVerification(id: string, windowId: number, shown: boolean): Promise<void>;
	cancelAtCoderTask(id: string, windowId: number): Promise<void>;

	/**
	 * Clear all storage data for the global browser session
	 */
	clearGlobalStorage(): Promise<void>;

	/**
	 * Clear all storage data for a specific workspace browser session
	 * @param workspaceId The workspace identifier
	 */
	clearWorkspaceStorage(workspaceId: string): Promise<void>;

	/**
	 * Clear storage data for a specific browser view
	 * @param id The browser view identifier
	 */
	clearStorage(id: string): Promise<void>;

	/** Set the browser zoom index (independent from VS Code zoom). */
	setBrowserZoomIndex(id: string, zoomIndex: number): Promise<void>;

	/** Set or clear the active device profile for a browser view. */
	setDeviceEmulation(id: string, device: IBrowserDeviceProfile | undefined): Promise<void>;

	/**
	 * Trust a certificate for a given host in the browser view's session.
	 * The page will be automatically reloaded after trusting.
	 * @param id The browser view identifier
	 * @param host The hostname that presented the certificate
	 * @param fingerprint The SHA-256 fingerprint of the certificate to trust
	 */
	trustCertificate(id: string, host: string, fingerprint: string): Promise<void>;

	/**
	 * Revoke trust for a previously trusted certificate.
	 * The browser view will be automatically closed after revoking.
	 * @param id The browser view identifier
	 * @param host The hostname to revoke the certificate for
	 * @param fingerprint The SHA-256 fingerprint of the certificate to revoke
	 */
	untrustCertificate(id: string, host: string, fingerprint: string): Promise<void>;

	/**
	 * Delete entries from this view's session history.
	 * @param id The browser view identifier
	 * @param entryIds The IDs of the history entries to delete. If omitted, deletes all history.
	 */
	deleteBrowserHistory(id: string, entryIds?: readonly number[]): Promise<void>;

	/**
	 * Record permission decisions for an origin in this view's session. This is
	 * the single write API for permissions: it is used both by the management UI
	 * and to answer an outstanding {@link onDynamicDidRequestPermission} prompt.
	 * Recording a decision for a category auto-resolves any pending request for
	 * that (origin, category). The only values ever stored are `'allow'` and
	 * `'deny'`; passing a `null` decision clears the saved choice, falling back
	 * to the category default. Changes are persisted immediately.
	 *
	 * @param id The browser view identifier
	 * @param origin The origin (URL or origin string) to record decisions for
	 * @param grants The per-category decisions to record
	 */
	setPermissions(id: string, origin: string, grants: readonly IPermissionCategoryState[]): Promise<void>;

	/**
	 * Answer an in-progress hardware-device chooser raised via
	 * {@link onDynamicDidRequestPermission} (its `device` payload). Pass the
	 * chosen `deviceId`, or `null` to cancel the chooser.
	 *
	 * @param id The browser view identifier
	 * @param requestId The device request to answer
	 * @param deviceId The selected device id, or `null` to cancel
	 */
	selectDevice(id: string, requestId: string, deviceId: string | null): Promise<void>;

	/**
	 * Get captured console logs for a browser view.
	 * Console messages are automatically captured from the moment the view is created.
	 * @param id The browser view identifier
	 * @returns The captured console logs as a single string
	 */
	getConsoleLogs(id: string): Promise<string>;

	/**
	 * Replace the calling window's configuration for the browser views it owns.
	 *
	 * @param windowId The calling window's `vscodeWindowId`.
	 * @param config The configuration to apply.
	 */
	updateWindowConfiguration(windowId: number, config: IBrowserViewWindowConfiguration): Promise<void>;
}
