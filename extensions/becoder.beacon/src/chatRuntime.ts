/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { randomUUID } from 'crypto';
import * as path from 'path';
import * as vscode from 'vscode';
import { ChatHistory, type Conversation, type HistoryItem } from './history';
import { connectionError, type Connections } from './connections';
import { createFileTools } from './workspaceFiles';
import type { BeaconContextClient, BeaconHistoryBinding } from './context';
import type { ProblemRef, ProblemDocument, StatementLanguage, StatementRead } from 'becoder-oj-connect';
import { ContextTools, redactContext } from './contextTools';
import { createBeCoderInfoReader } from './productInfo';
import { isFilePermission, type FilePermission } from './fileTools';
import { AttachmentError, attachmentBudget, captureClipboardImages, checkAttachmentSource, readAttachments, validAttachments, type Attachment, type AttachmentSource } from './attachments';
import { ModelCapabilityError } from './models';

const streamSnapshotIntervalMs = 33;
const sameWorkspacePath = (left: string, right: string) => process.platform === 'win32' ? path.normalize(left).toLowerCase() === path.normalize(right).toLowerCase() : path.normalize(left) === path.normalize(right);

export interface SelectionCapture {
	uri: vscode.Uri;
	contents: string;
	name: string;
	isCurrent(): boolean;
}

interface ChatHost {
	readonly context: vscode.ExtensionContext;
	readonly native: BeaconContextClient;
	readonly connections: Connections;
	readonly webview: vscode.Webview | undefined;
	active(): boolean;
	closing(): boolean;
	publishSettings(): void;
	changeSettings(message: unknown, webview: vscode.Webview | undefined): Promise<void>;
}

export type ChatRuntime = ReturnType<typeof createChatRuntime>;

export function createChatRuntime(host: ChatHost, binding: BeaconHistoryBinding) {
	const { context, native, connections } = host;
	let restored = false;
	let restoredViewKey: string;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let alive = true;
	const describeError = connectionError;
	let history = new ChatHistory(binding.data, binding.save, schedule, describeError, () => native.roots);
	let session = history.session;
	let temporary = !native.consumingWorkspace;
	// The displayed conversation keeps its owner until a send crosses storage classes.
	let modeDraft: { text: string; attachments: Attachment[] } | undefined;
	let modeHistory: HistoryItem[] | undefined;
	// Only the lease from a completed handoff or a failed discard may be retried.
	let retiredLease: ReturnType<typeof native.captureScope> | undefined;
	async function releaseRetiredLease(): Promise<void> {
		const scope = retiredLease;
		if (!scope) { return; }
		if (native.matchesWorkspace(scope) && native.state.activeId === scope.activeId) { await native.release(scope); }
		if (retiredLease === scope) { retiredLease = undefined; }
	}
	let screen: 'home' | 'conversation' = 'home';
	let generation = 0;
	let inputRevision = 0;
	let acceptedInputView: { previous: string; current: string; editRevision?: number } | undefined;
	let draftTail = Promise.resolve();
	// Before the first persistent draft opens there is no ChatHistory entry to retry.
	const newDraft = () => ({ id: randomUUID(), scope: native.captureScope(), acquired: false });
	let unsavedInput: { key: string; attempt: ReturnType<typeof newDraft>; text: string; attachments: Attachment[] } | undefined;
	const pendingWork = new Set<Promise<void>>();
	const track = (work: Promise<void>): Promise<void> => {
		const tracked = work.catch(error => { if (alive) { attachmentNotice(error); } }).finally(() => pendingWork.delete(tracked)); pendingWork.add(tracked); return tracked;
	};
	const interruptedDrafts = new Map<string, { conversation: Conversation; revision?: number }>();
	const homes = new Map<string, { id?: string; hasDraft: boolean }>();
	const temporaryDrafts = new Map<string, { text: string; attachments: Attachment[] }>();
	let attachmentJob: AbortController | undefined;
	let workspaceJob: 'navigation' | 'permission' | undefined;
	let workspaceSettled = Promise.resolve();
	const busy = () => session.busy || !!attachmentJob || !!workspaceJob;
	let nativeBusy: boolean | undefined = false;
	let busyTail = Promise.resolve();
	const syncBusy = () => {
		// Draft debounce does not disable the composer; navigation explicitly flushes it.
		const value = session.busy || !!attachmentJob;
		if (value !== nativeBusy) { nativeBusy = value; busyTail = busyTail.then(() => native.setBusy(value)).catch(() => { nativeBusy = undefined; }); }
	};
	const viewKey = () => `${native.state.slot}:${native.state.root ?? ''}:${screen}:${generation}`;
	const draft = () => unsavedInput?.key === viewKey() ? unsavedInput : modeDraft ?? (temporary ? temporaryDrafts.get(native.state.root ?? '') ?? { text: '', attachments: [] } : history.draft);
	const attachments = () => draft().attachments;
	const home = () => homes.get(native.state.root ?? '');
	const recordView = async () => {
		if (!native.consumingWorkspace || modeDraft) { return; }
		if (screen === 'home') {
			const input = draft();
			homes.set(native.state.root!, { id: history.activeId || undefined, hasDraft: !!(input.text || input.attachments.length) });
		}
		await native.setView({ screen, id: screen === 'conversation' ? history.activeId || undefined : undefined, homeId: home()?.id });
	};
	async function bindDraft(input = draft(), attempt = unsavedInput?.attempt ?? newDraft()): Promise<void> {
		const key = viewKey();
		try {
			await replaceHistory(await native.bindHistory({ id: attempt.id, create: true }, attempt));
		} catch (error) {
			// An open can acquire the lease before reading the rest of the history fails.
			// Keep the exact owner and accepted input, never an unverified selection.
			if (!history.activeId && key === viewKey() && (attempt.acquired || input.text || input.attachments.length)) {
				unsavedInput = { key, attempt, text: input.text, attachments: input.attachments };
			}
			throw error;
		}
	}
	function storeDraft(text: string, items: Attachment[]): void {
		if (modeDraft) { modeDraft = { text, attachments: items }; }
		else if (temporary) { temporaryDrafts.set(native.state.root ?? '', { text, attachments: items }); }
		else { history.setDraft(text, items); }
		if (unsavedInput?.key === viewKey()) { unsavedInput = undefined; }
	}
	async function writeDraft(text: string, items: Attachment[]): Promise<void> {
		storeDraft(text, items);
		await recordView();
	}
	async function setDraft(text: string, items: Attachment[], attempt = unsavedInput?.attempt): Promise<void> {
		if (!modeDraft && !temporary && !history.activeId && (text.length || items.length || attempt?.acquired)) { await bindDraft({ text, attachments: items }, attempt); }
		await writeDraft(text, items);
	}
	function forgetLostEmptyDraft(): void {
		// A selection that never passed the final checks has no payload to save.
		if (!unsavedInput || unsavedInput.text || unsavedInput.attachments.length) { return; }
		const { attempt } = unsavedInput;
		if (!native.matchesWorkspace(attempt.scope) || native.state.activeId !== attempt.id) { unsavedInput = undefined; }
	}
	async function retryInput(): Promise<void> {
		if (!unsavedInput) { return; }
		await native.refresh();
		forgetLostEmptyDraft();
		if (!unsavedInput) { return; }
		const { key, attempt, text, attachments } = unsavedInput;
		if (key !== viewKey() || !native.matchesWorkspace(attempt.scope) || modeDraft || temporary || history.activeId) { throw new Error('beacon-conversation-owner'); }
		await setDraft(text, attachments, attempt);
	}
	const isInputView = (expected: string) => expected === viewKey() || (expected === acceptedInputView?.previous && viewKey() === acceptedInputView.current);
	const updateDraft = (text: string, expected: string) => {
		if (workspaceJob === 'navigation' || text.length > 32000 || !isInputView(expected)) { return; }
		inputRevision++;
		draftTail = draftTail.then(async () => {
			if (!isInputView(expected)) { return; }
			if (!modeDraft && !temporary && history.activeId && !unsavedInput) {
				history.setDraft(text);
				// The open detail and its home id did not change. setDraft scheduled a
				// snapshot. Navigation, send and shutdown still confirm the view.
				if (screen === 'conversation') { return; }
				await recordView();
			} else { await setDraft(text, attachments()); }
			publish();
		}).catch(attachmentNotice);
	};
	let permission = native.permission;
	const readWebEnabled = () => vscode.workspace.getConfiguration('beacon').get<boolean>('webEnabled', true) !== false;
	let webEnabled = readWebEnabled();
	let requestNotice: { id: number; text: string } | undefined;
	function canSend(): boolean {
		if (connections.testing || unsavedInput) { return false; }
		if (modeDraft) { return !binding.root || binding.root === native.state.root; }
		if (temporary) { return !native.consumingWorkspace; }
		const id = history.activeId;
		return !id || (native.consumingWorkspace && binding.root === native.state.root && native.state.activeId === id);
	}
	const request = async (beforeId = Infinity, responseHistory = history) => {
		if (connections.testing) { throw new Error('settings-pending'); }
		const scope = native.captureScope();
		const requestHistory = history;
		const verify = async () => {
			await native.refreshForRequest();
			permission = native.permission;
			if (!native.matchesWorkspace(scope) || native.state.activeId !== scope.activeId || history !== requestHistory) { throw new Error('beacon-context-changed'); }
			if (!canSend()) { throw new Error('beacon-conversation-owner'); }
		};
		await verify();
		const roots = native.roots;
		const internalRoots = await vscode.commands.executeCommand<readonly string[]>('_becoder.beacon.context', 'internalResourceRoots');
		const protectedRoots = [context.globalStorageUri.fsPath, ...(Array.isArray(internalRoots) ? internalRoots.filter(root => typeof root === 'string') : [])];
		const fileTools = createFileTools(permission, roots, { protectedRoots });
		const files = fileTools.execute;
		const oj = async () => {
			const extension = vscode.extensions.getExtension<{ resolveBeaconProblemId(oj: import('becoder-beacon').IBeaconProblemIdentity['oj'], problemId: string): ProblemRef; readBeaconProblem(ref: ProblemRef, signal: AbortSignal, options?: { family?: 'c' | 'cpp' }): Promise<ProblemDocument>; readCachedBeaconProblem?(ref: ProblemRef, language: StatementLanguage): Promise<StatementRead | undefined> }>('becoder.oj-connect');
			if (!extension) { throw new Error('beacon-page-provider-unavailable'); } return extension.activate();
		};

		const next = connections.request((input, signal) => native.guardRead(scope, files, input, signal), permission, roots, webEnabled, new ContextTools(native, scope, protectedRoots, {
			readBeCoderInfo: createBeCoderInfoReader(path.join(context.extensionUri.fsPath, 'resources', 'product-info'), signal => native.productVersion(signal)),
			authorizeLocal: (file, signal) => fileTools.authorize(file, signal),
			resolveProblemId: async (ojName, problemId) => (await oj()).resolveBeaconProblemId(ojName, problemId),
			readCachedProblem: async (ref, language, signal) => { signal.throwIfAborted(); const value = await (await oj()).readCachedBeaconProblem?.(ref, language); signal.throwIfAborted(); return value; },
			readProblem: async (ref, signal, options) => (await oj()).readBeaconProblem(ref, signal, options)
		}));
		const generate = next.generate;
		next.generate = (messages, signal, files, progress, generation) => generate(messages, signal, files, progress, generation ? {
			...generation,
			commitCompaction: (candidate, expected, abort) => responseHistory.commitCompaction(candidate, { ...expected, scope, persist: scope.mode !== 'blackout' }, abort)
		} : undefined);
		if (!next.capabilities.vision && session.hasImagesBefore(beforeId)) { throw new ModelCapabilityError('vision'); }
		return { ...next, verify };
	};
	const publish = () => {
		if (!alive || !restored) { return; }
		if (timer) { clearTimeout(timer); timer = undefined; }
		syncBusy();
		const view = host.webview;
		if (view) {
			const snapshot = history.viewSnapshot;
			const input = draft();
			const key = viewKey();
			void view.postMessage({
				type: 'snapshot', ...snapshot, saveFailed: snapshot.saveFailed || !!unsavedInput,
				modeTransitionPending: !!modeDraft, acceptedInputView: acceptedInputView?.current === key ? acceptedInputView : undefined,
				screen, history: native.consumingWorkspace ? modeDraft && temporary ? modeHistory ?? [] : snapshot.history : [],
				context: native.state, canSend: canSend(), temporary: !native.consumingWorkspace, viewKey: key,
				draftText: input.text, homeHasDraft: home()?.hasDraft ?? false,
				busy: busy(), navigationBusy: !!workspaceJob, replacingDraft: workspaceJob === 'navigation',
				responseBusy: snapshot.busy, stopping: snapshot.stopping || attachmentJob?.signal.aborted,
				attachments: input.attachments.map(item => ({ ...item, contents: '' })),
				configured: connections.configured, connection: connections.snapshot, permission, webEnabled, requestNotice
			});
		}
		host.publishSettings();
	};
	function schedule(): void {
		// Capture native busy before a workspace command can overtake this scheduled UI update.
		if (!alive || !restored) { return; }
		syncBusy();
		if (!timer && alive) { timer = setTimeout(() => { timer = undefined; publish(); }, streamSnapshotIntervalMs); }
	}
	function receive(message: unknown): void {
		if (!alive) { return; }
		if (!message || typeof message !== 'object') { return; }
		const value = message as { type?: string; root?: string; text?: string; viewKey?: string; editRevision?: number; id?: number | string; conversationId?: string; activeId?: string; permission?: unknown; enabled?: unknown; images?: unknown; code?: unknown };
		try { switch (value.type) {
			case 'ready': publish(); break;
			case 'draft': if (typeof value.text === 'string' && typeof value.viewKey === 'string') { updateDraft(value.text, value.viewKey); } break;
			case 'send': if (typeof value.text === 'string') { void track(send(value.text, value.editRevision, value.viewKey)); } break;
			case 'addFiles': void pickFiles(); break;
			case 'pasteImages': void addClipboardImages(value.images, value.activeId, value.viewKey); break;
			case 'attachmentInputError': if (value.code === 'image' || value.code === 'budget' || value.code === 'busy') { attachmentNotice(new AttachmentError(value.code)); } break;
			case 'unsupportedDrop': attachmentNotice(new AttachmentError('source')); break;
			case 'removeAttachment': if (!busy() && typeof value.id === 'string') {
				if (temporary || modeDraft) { void setDraft(draft().text, attachments().filter(item => item.id !== value.id)); publish(); }
				else { draftTail = draftTail.then(async () => { await setDraft(draft().text, attachments().filter(item => item.id !== value.id)); publish(); }).catch(attachmentNotice); }
			} break;
			case 'previewAttachment': {
				if (typeof value.id !== 'string') { break; }
				const item = attachments().find(item => item.id === value.id && item.kind === 'image') ?? session.findAttachment(value.id, 'image');
				if (item) { void host.webview?.postMessage({ type: 'attachmentPreview', id: item.id, url: `data:${item.mediaType};base64,${item.contents}` }); }
				break;
			}
			case 'openAttachment': if (typeof value.id === 'string') { void openAttachment(value.id); } break;
			case 'edit': case 'regenerate': case 'continue': if (typeof value.id === 'number') { void track(respond(value.type, value.id, value.text, value.editRevision, value.viewKey)); } break;
			case 'chooseWorkspace': if (screen === 'home') { void chooseWorkspace(); } break;
			case 'selectWorkspace': if (screen === 'home' && typeof value.root === 'string') { void workspaceAction(() => selectWorkspace(value.root!)); } break;
			case 'clearWorkspace': if (screen === 'home') { void workspaceAction(clearWorkspace); } break;
			case 'removeRecentWorkspace': if (screen === 'home' && typeof value.root === 'string') { void workspaceAction(() => removeRecentWorkspace(value.root!)); } break;
			case 'setPermission':
				if (isFilePermission(value.permission)) {
					void setPermission(value.permission);
				}
				break;
			case 'setWebEnabled': if (typeof value.enabled === 'boolean') { void setWebEnabled(value.enabled); } break;
			case 'stop': attachmentJob?.abort(); session.stop(); publish(); break;
			case 'back':
				void workspaceAction(returnHome);
				break;
			case 'newChat': void workspaceAction(() => screen === 'home' ? clearHome() : returnHome()); break;
			case 'openHistory': if (screen === 'home' && native.consumingWorkspace && typeof value.conversationId === 'string') { void workspaceAction(() => openHistory(value.conversationId!)); } break;
			case 'renameHistory': if (screen === 'home' && native.consumingWorkspace && typeof value.conversationId === 'string') { void manageHistory(value.conversationId, false); } break;
			case 'deleteHistory': if (screen === 'home' && native.consumingWorkspace && typeof value.conversationId === 'string') { void manageHistory(value.conversationId, true); } break;
			case 'saveHistory': draftTail = draftTail.then(flushHistory).catch(attachmentNotice); break;
			case 'selectModel': void host.changeSettings(message, host.webview); break;
			case 'copy': {
				const text = typeof value.id === 'number' ? session.messageText(value.id) : undefined;
				if (text !== undefined) { void vscode.env.clipboard.writeText(text); }
				break;
			}
		} } catch (error) { attachmentNotice(error); }
	}
	async function setPermission(value: FilePermission): Promise<void> {
		await workspaceAction(async () => {
			if (value === native.permission) { return; }
			// Freeze the source before IPC; edits arriving during the switch belong
			// to the same live composer, never to a stale captured input version.
			modeDraft = structuredClone(draft());
			try { await native.setMode(value === 'none' ? 'blackout' : value === 'workspace' ? 'spot' : 'flood', true); }
			finally {
				await draftTail; permission = native.permission;
				if (temporary === !native.consumingWorkspace) {
					const current = structuredClone(draft()); modeDraft = undefined;
					await setDraft(current.text, current.attachments); await flushHistory();
				}
			}
			modeHistory = modeDraft && temporary && native.consumingWorkspace ? (await native.metadata()).conversations.map(({ id, title, updatedAt, workspace }) => ({ id, title, updatedAt, workspace })) : undefined;
		}, 'permission');
	}
	async function flushHistory(): Promise<void> {
		await retryInput();
		const owner = history;
		await owner.flush(); syncBusy(); await busyTail;
		owner.throwIfSaveFailed();
	}
	async function replaceHistory(next: BeaconHistoryBinding): Promise<void> {
		await history.dispose();
		const interrupted = binding.root && history.saveFailed ? history.currentConversation : undefined;
		if (interrupted) {
			interruptedDrafts.set(`${binding.root}:${interrupted.id}`, { conversation: interrupted, revision: binding.revision });
			attachmentNotice(new Error('beacon-unsaved-history'));
		}
		binding = next;
		const key = next.root && next.data.activeId ? `${next.root}:${next.data.activeId}` : undefined;
		const recovered = key ? interruptedDrafts.get(key) : undefined;
		const canRecover = recovered && recovered.revision === next.revision;
		const data = canRecover ? { ...next.data, conversations: next.data.conversations.map(item => item.id === recovered.conversation.id ? recovered.conversation : item) } : next.data;
		history = new ChatHistory(data, next.save, schedule, describeError, () => native.roots);
		session = history.session; temporary = !native.consumingWorkspace;
		permission = native.permission;
		if (canRecover) {
			const pending = history.draft; history.setDraft(pending.text, pending.attachments); await history.flush();
			if (!history.saveFailed) { interruptedDrafts.delete(key!); }
		}
	}
	async function workspaceAction(action: () => Promise<void>, kind: 'navigation' | 'permission' = 'navigation'): Promise<void> {
		if (!alive || busy()) { publish(); return; }
		let settled!: () => void;
		workspaceSettled = new Promise<void>(resolve => { settled = resolve; });
		workspaceJob = kind; publish();
		try {
			await draftTail; await flushHistory();
			await native.refresh();
			if (native.state.busy) { throw new Error('beacon-busy'); }
			await releaseRetiredLease();
			await recordView(); await action();
		}
		catch (error) { attachmentNotice(error); }
		finally { workspaceJob = undefined; settled(); publish(); }
	}
	async function selectWorkspace(root: string): Promise<void> {
		if (screen !== 'home') { throw new Error('beacon-workspace-home-only'); }
		if (modeDraft) { await returnHome(); await flushHistory(); }
		await native.select(root);
		await native.release();
		await replaceHistory(await native.bindHistory());
		await restoreWorkspace(false);
	}
	async function clearWorkspace(): Promise<void> {
		if (modeDraft) { await returnHome(); await flushHistory(); }
		await native.clearWorkspace();
		await replaceHistory(await native.bindHistory());
		screen = 'home';
		generation++;
	}
	async function removeRecentWorkspace(root: string): Promise<void> {
		const currentRoot = native.state.root;
		const clearingCurrent = !!currentRoot && sameWorkspacePath(currentRoot, root);
		await native.removeRecentWorkspace(root);
		if (clearingCurrent) { await replaceHistory(await native.bindHistory()); }
		screen = 'home';
		if (clearingCurrent) { generation++; }
	}
	async function chooseWorkspace(): Promise<void> {
		await workspaceAction(async () => {
			const selected = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false, title: vscode.l10n.t('Select Beacon workspace'), openLabel: vscode.l10n.t('Select workspace') });
			if (selected?.[0]?.scheme === 'file') { await selectWorkspace(selected[0].fsPath); }
		});
	}
	async function openHistory(id: string): Promise<void> {
		if (modeDraft) { await returnHome(); await flushHistory(); }
		await native.refresh();
		if (!native.consumingWorkspace) { throw new Error('beacon-mode-unavailable'); }
		await recordView();
		await replaceHistory(await native.bindHistory({ id }));
		screen = 'conversation';
		generation++; await recordView();
	}
	async function returnHome(): Promise<void> {
		const carried = modeDraft;
		await native.release();
		await replaceHistory(await native.bindHistory());
		screen = 'home';
		const id = home()?.id;
		if (native.consumingWorkspace && id) {
			try { await replaceHistory(await native.bindHistory({ id })); }
			catch (error) { if (!(error instanceof Error) || !['conversation-open', 'beacon-missing-conversation'].includes(error.message)) { throw error; } homes.delete(native.state.root!); }
		}
		if (carried) {
			await draftTail;
			const current = structuredClone(draft()); modeDraft = undefined;
			// The home now owns the input. A failed bind is retried by unsavedInput,
			// and a failed view write leaves the bound draft intact.
			await setDraft(current.text, current.attachments);
		}
		generation++; await recordView();
	}
	async function clearHome(): Promise<void> {
		if (modeDraft) { await returnHome(); }
		const current = history.currentConversation;
		await setDraft('', []); await flushHistory();
		if (native.consumingWorkspace && current?.draftOnly) { await native.remove(current.id); }
		if (temporary) { temporaryDrafts.delete(native.state.root ?? ''); }
		homes.delete(native.state.root ?? '');
		await native.release(); await replaceHistory(await native.bindHistory());
		screen = 'home'; generation++; await recordView();
	}
	async function restoreWorkspace(details: boolean): Promise<void> {
		screen = 'home';
		if (native.consumingWorkspace) {
			const scope = native.captureScope();
			const saved = await native.resume();
			if (!restored && saved) {
				if (!host.active()) { throw new Error('beacon-closed'); }
				await native.refresh();
				if (!host.active() || !native.matchesWorkspace(scope) || native.state.activeId !== scope.activeId) { throw new Error('beacon-context-changed'); }
			}
			const root = native.state.root!;
			const homeId = home()?.id ?? saved?.homeId;
			if (homeId) {
				try {
					await replaceHistory(await native.bindHistory({ id: homeId }));
					homes.set(root, { id: homeId, hasDraft: !!(draft().text || attachments().length) });
				} catch (error) {
					if (!(error instanceof Error) || !['conversation-open', 'beacon-missing-conversation'].includes(error.message)) { throw error; }
					homes.delete(root);
				}
			}
			if (details && saved?.screen === 'conversation' && saved.id) {
				await native.release(); await replaceHistory(await native.bindHistory());
				try { await replaceHistory(await native.bindHistory({ id: saved.id })); screen = 'conversation'; }
				catch (error) {
					if (!(error instanceof Error) || !['conversation-open', 'beacon-missing-conversation'].includes(error.message)) { throw error; }
					// An occupied automatic resume returns to an explicitly blank home.
					homes.delete(root);
				}
			}
		}
		generation++;
		if (restored) { await recordView(); }
	}
	async function respond(kind: string, id: number, text?: string, editRevision?: number, expectedViewKey?: string): Promise<void> {
		if (modeDraft) { requestNotice = { id: Date.now(), text: vscode.l10n.t('Send a new question to inherit this context, or switch back to the original mode to change earlier messages.') }; publish(); return; }
		if (expectedViewKey !== undefined && expectedViewKey !== viewKey()) { publish(); return; }
		if (busy() || native.state.runtimeBusy || native.state.collectionPending || !canSend() || !connections.configured) { publish(); return; }
		const sentViewKey = viewKey(), editingSession = session;
		const controller = new AbortController(); attachmentJob = controller; publish();
		let completion: Promise<void> | undefined;
		try {
			const next = await request(kind === 'edit' ? id + 1 : kind === 'regenerate' ? id : Infinity);
			await next.verify();
			controller.signal.throwIfAborted();
			if (sentViewKey !== viewKey() || editingSession !== session) { return; }
			completion = kind === 'edit' && typeof text === 'string' ? session.edit(id, text, next.generate, next.source, next.files) : kind === 'regenerate' ? session.regenerate(id, next.generate, next.source, next.files) : session.resume(id, next.generate, next.source, next.files);
			// edit() admits and replaces the user message synchronously, before its response awaits.
			if (kind === 'edit' && typeof text === 'string' && session.busy && session.messageText(id, 'user') === text.trim()) {
				void host.webview?.postMessage({ type: 'editAccepted', id, viewKey: sentViewKey, editRevision });
			}
		} catch (error) { if (!controller.signal.aborted) { attachmentNotice(error); } }
		finally { attachmentJob = undefined; publish(); }
		await completion; publish();
	}
	let refreshing: Promise<void> | undefined;
	let refreshPending = false;
	function refreshContext(): Promise<void> {
		if (!alive) { return Promise.resolve(); }
		refreshPending = true;
		return refreshing ??= (async () => {
			try {
				do {
					refreshPending = false;
					await native.refresh();
					if (!alive) { return; }
					forgetLostEmptyDraft();
					permission = native.permission;
					if ((!modeDraft || !native.state.usable) && !temporary && !native.consumingWorkspace && !busy()) { await returnHome(); }
					else if (!modeDraft && temporary && native.consumingWorkspace && !busy()) { await replaceHistory(await native.bindHistory()); await restoreWorkspace(false); }
					if (!modeDraft && !busy() && !history.persisting && !history.saveFailed && native.consumingWorkspace && binding.root === native.state.root) {
						const owner = history, scope = native.captureScope();
						const metadata = await native.metadata();
						if (alive && history === owner && !modeDraft && !busy() && native.consumingWorkspace
							&& (['slot', 'root', 'usable', 'mode', 'epoch', 'activeId'] as const).every(key => scope[key] === native.state[key])) { owner.refresh(metadata); }
					}
				} while (refreshPending && alive);
			} catch (error) { attachmentNotice(error); }
			finally { refreshing = undefined; publish(); }
		})();
	}
	function attachmentNotice(error: unknown): void {
		const contextErrors: Record<string, string> = {
			'beacon-page-closed': vscode.l10n.t('The requested page is no longer open.'),
			'beacon-runtime-busy': vscode.l10n.t('Wait for the current run to finish before sending to Beacon.'),
			'beacon-collection-pending': vscode.l10n.t('Saving user activity context'),
			'beacon-busy': vscode.l10n.t('Finish the current response, run or save before switching the Beacon workspace.'),
			'conversation-open': vscode.l10n.t('This chat is already open in another window.'),
			'beacon-workspace-unavailable': vscode.l10n.t('The selected Beacon workspace is unavailable. Restore it or choose a folder again.'),
			'beacon-workspace-changed': vscode.l10n.t('The workspace directory was replaced. Choose it again before saving.'),
			'beacon-invalid-assets': vscode.l10n.t('The .beaconWork location is not an ordinary usable directory. Existing files have not been replaced.'),
			'beacon-unsaved-history': vscode.l10n.t('Save the current chat successfully before changing its context.'),
			'beacon-history-conflict': vscode.l10n.t('The saved chat changed. Your local messages are retained; reopen it after resolving the change.'),
			'beacon-context-changed': vscode.l10n.t('The Beacon workspace, mode or conversation changed. Check the current chat and try again.'),
			'beacon-conversation-owner': vscode.l10n.t('Open or start a chat in the current Beacon workspace before asking.'),
			'beacon-mode-unavailable': vscode.l10n.t('With a usable workspace, any mode is available; without one, only Blackout is available'),
			'beacon-write-busy': vscode.l10n.t('Another window is saving this workspace data. Try again shortly.')
		};
		const contextText = error instanceof Error ? contextErrors[error.message] : undefined;
		const text = error instanceof AttachmentError ? error.code === 'busy' ? vscode.l10n.t('Pause the response before adding attachments.') : error.code === 'permission' || error.code === 'source' ? vscode.l10n.t('Could not identify local files in this drop. Use Add files or paste an image.') : error.code === 'image' ? vscode.l10n.t('The image is invalid or unsupported. Use PNG, JPEG, WebP or GIF, up to 4 MiB each.') : error.code === 'budget' ? vscode.l10n.t('Attachments exceed the limit: 8 MiB in total, up to 64 files.') : vscode.l10n.t('Could not read attachment {0}. Check its location, permissions and whether it is a private file.', error.file) : describeError(error);
		requestNotice = { id: Date.now(), text: contextText ?? text }; publish();
	}
	async function addClipboardImages(images: unknown, activeId: string | undefined, expectedViewKey?: string): Promise<void> {
		// First input creates a hidden draft without changing the originating view.
		const target = viewKey();
		if ((expectedViewKey !== undefined ? expectedViewKey !== target : activeId !== history.activeId)) { publish(); return; }
		if (busy()) { attachmentNotice(new AttachmentError('busy')); return; }
		try {
			const captured = captureClipboardImages(images);
			const append = () => {
				const next = [...attachments(), ...captured];
				if (next.length > 64 || next.reduce((size, item) => size + Buffer.byteLength(item.contents, 'utf8'), 0) > attachmentBudget) { throw new AttachmentError('budget'); }
				return setDraft(draft().text, next);
			};
			if (temporary || modeDraft) { const saved = append(); publish(); await saved; }
			else { draftTail = draftTail.then(async () => { if (alive && target === viewKey()) { await append(); publish(); } }).catch(attachmentNotice); await draftTail; }
		} catch (error) { attachmentNotice(error); }
	}
	async function addResources(uris: readonly vscode.Uri[], source: AttachmentSource): Promise<void> {
		if (busy()) { return; }
		const controller = new AbortController();
		attachmentJob = controller;
		publish();
		try {
			checkAttachmentSource(permission, source);
			if (!uris.length || uris.some(uri => uri.scheme !== 'file')) { throw new AttachmentError('read'); }
			const suppliedFiles = uris.map(uri => uri.fsPath);
			const captured = await readAttachments(suppliedFiles.map(path => ({ path, source })), permission, createFileTools('computer', [], { suppliedFiles }).execute, controller.signal);
			controller.signal.throwIfAborted();
			// Merge at the draft commit boundary so earlier additions/removals and
			// edits made during capture cannot be overwritten by a stale snapshot.
			const committed = draftTail.then(async () => {
				controller.signal.throwIfAborted();
				// Replacing a file must not collapse separate selections from one document.
				const next = [...attachments()];
				for (const item of captured) {
					const index = next.findIndex(existing => existing.path === item.path);
					if (index < 0) { next.push(item); }
					else { next[index] = item; }
				}
				if (next.length > 64 || next.reduce((size, item) => size + Buffer.byteLength(item.contents, 'utf8'), 0) > attachmentBudget) { throw new AttachmentError('budget'); }
				await setDraft(draft().text, next);
			});
			draftTail = committed.catch(() => {});
			await committed;
		} catch (error) { if (!controller.signal.aborted) { attachmentNotice(error); } }
		finally { attachmentJob = undefined; publish(); }
	}
	async function openAttachment(id: string): Promise<void> {
		const activeId = history.activeId;
		const root = native.state.root;
		const item = attachments().find(item => item.id === id) ?? session.findAttachment(id);
		if (!item || item.kind === 'image') { return; }
		try {
			if (item.source === 'internal' && item.path.startsWith('selection:')) {
				const document = await vscode.workspace.openTextDocument({ content: item.contents, language: 'plaintext' });
				if (alive && history.activeId === activeId && native.state.root === root) { await vscode.window.showTextDocument(document, { preview: true, preserveFocus: true }); }
				return;
			}
			const result = await createFileTools('computer', [], { suppliedFiles: [item.path] }).execute({ operation: 'read', path: item.path }, new AbortController().signal);
			if (!result.ok) { throw new AttachmentError('read', item.name); }
			if (!alive || history.activeId !== activeId) { return; }
			await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(result.path), { preview: true, preserveFocus: true });
		} catch (error) { if (alive) { attachmentNotice(error); } }
	}
	async function pickFiles(): Promise<void> {
		if (busy()) { return; }
		const controller = new AbortController();
		attachmentJob = controller; publish();
		let uris: vscode.Uri[] | undefined;
		try { uris = await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, canSelectMany: true, openLabel: vscode.l10n.t('Add files'), title: vscode.l10n.t('Add files to Beacon') }); }
		catch (error) { if (!controller.signal.aborted) { attachmentNotice(error); } }
		finally { attachmentJob = undefined; publish(); }
		// Permission may have changed while the native dialog was open.
		if (alive && !controller.signal.aborted && uris?.length) { await track(addResources(uris, 'picker')); }
	}
	async function send(text: string, editRevision?: number, expectedViewKey?: string): Promise<void> {
		if (expectedViewKey !== undefined && expectedViewKey !== viewKey()) { publish(); return; }
		if (busy() || native.state.runtimeBusy || native.state.collectionPending || !canSend() || !connections.configured || text.length > 32000 || (!text.trim() && !attachments().length)) { publish(); return; }
		const sentViewKey = viewKey();
		const sentInputRevision = inputRevision;
		const controller = new AbortController();
		attachmentJob = controller; publish();
		let completion: Promise<void> | undefined;
		let creating: ReturnType<typeof newDraft> | undefined;
		let fork: { binding: BeaconHistoryBinding; history: ChatHistory } | undefined;
		let consumedSource: { id: string; binding: BeaconHistoryBinding } | undefined;
		let transition: 'temporary' | 'persistent' | undefined;
		let sourceHistory: ChatHistory | undefined;
		try {
			const preparing = draftTail.then(async () => {
				controller.signal.throwIfAborted();
				if (unsavedInput || sentViewKey !== viewKey()) { return; }
				if (!modeDraft && native.consumingWorkspace && !history.activeId) {
					await bindDraft({ text, attachments: attachments() });
				}
			});
			draftTail = preparing.catch(() => {});
			await preparing;
			const refs = attachments();
			if (unsavedInput || sentViewKey !== viewKey() || (!text.trim() && !refs.length)) { return; }
			if (!validAttachments(refs)) { throw new AttachmentError('read'); }
			const activeId = history.activeId;
			let next = await request();
			if (refs.some(item => item.kind === 'image') && !next.capabilities.vision) { throw new ModelCapabilityError('vision'); }
			const captured = structuredClone(refs);
			controller.signal.throwIfAborted();
			await draftTail;
			await next.verify();
			controller.signal.throwIfAborted();
			if (modeDraft) {
				// Until admission only an empty native draft may exist. Keep the source
				// session live and avoid publishing a view or saving inherited messages.
				let target: BeaconHistoryBinding;
				if (native.consumingWorkspace) {
					await releaseRetiredLease();
					creating = newDraft();
					target = await native.bindHistory({ id: creating.id, create: true }, creating);
				} else {
					target = { data: { version: 1, activeId: randomUUID(), conversations: [] }, save: async data => data };
				}
				const id = target.data.activeId;
				const inherited = session.snapshot.messages;
				const conversation: Conversation = { id, title: history.activeTitle, updatedAt: Date.now(), messages: inherited, error: '', workspace: native.roots, draftOnly: inherited.length === 0 };
				target.data = { ...target.data, conversations: [...target.data.conversations.filter(item => item.id !== id), conversation] };
				fork = { binding: target, history: new ChatHistory(target.data, target.save, schedule, describeError, () => native.roots) };
				if (inherited.length) { transition = temporary ? 'persistent' : 'temporary'; }
				next = await request(Infinity, fork.history);
			}
			await draftTail;
			// Autosave may run during either IPC call. Keep the complete input until
			// admission, then consume only the submitted revision and attachments.
			await recordView();
			await next.verify();
			controller.signal.throwIfAborted();
			const current = draft();
			const remainingText = current.text === text && inputRevision === sentInputRevision ? '' : current.text;
			const sentAttachments = new Set(captured.map(item => item.id));
			const remainingAttachments = current.attachments.filter(item => !sentAttachments.has(item.id));
			if (fork) {
				sourceHistory = history;
				if (!temporary && activeId) {
					consumedSource = { id: activeId, binding };
					retiredLease = { ...native.captureScope(), activeId };
				}
				binding = fork.binding; history = fork.history; session = history.session;
				temporary = !native.consumingWorkspace; modeDraft = undefined;
			}
			storeDraft(remainingText, remainingAttachments);
			screen = 'conversation';
			generation++; acceptedInputView = { previous: sentViewKey, current: viewKey(), editRevision };
			completion = session.send(text, next.generate, next.source, next.files, captured, transition);

			fork = undefined; creating = undefined;
			void host.webview?.postMessage({ type: 'sendAccepted', text, editRevision, activeId, conversationId: history.activeId, viewKey: sentViewKey, conversationViewKey: viewKey() });
			if (home()?.id === activeId || consumedSource?.id === home()?.id) { homes.delete(native.state.root!); }
			if (sourceHistory) {
				if (!temporary) { temporaryDrafts.delete(native.state.root ?? ''); }
				await sourceHistory.dispose();
			}
			if (consumedSource) {
				try { await native.consumeDraft(consumedSource.id, consumedSource.binding.revision!); }
				catch { requestNotice = { id: Date.now(), text: vscode.l10n.t('The new conversation accepted your question, but the original draft could not be cleared. It is still saved in the original conversation.') }; }
			}
			await recordView();
		} catch (error) {
			// A staged history never accepted input. Disposing its session directly
			// avoids ChatHistory.dispose(), which flushes even an untouched history.
			fork?.history.session.dispose();
			if (!controller.signal.aborted) { attachmentNotice(error); }
			if (creating?.acquired) {
				const scope = { ...creating.scope, activeId: creating.id };
				try { await native.discardEmptyDraft(scope); }
				catch {
					retiredLease = scope;
					requestNotice = { id: Date.now(), text: vscode.l10n.t('The question was not sent. Beacon could not finish cleaning up the new draft. Your original chat is still available.') };
				}
			}
		}
		finally { attachmentJob = undefined; publish(); }
		await completion;
		if (consumedSource && temporary) { await releaseRetiredLease(); }
		publish();
	}
	async function setWebEnabled(value: boolean): Promise<void> {
		try { await vscode.workspace.getConfiguration('beacon').update('webEnabled', value, vscode.ConfigurationTarget.Global); }
		catch { requestNotice = { id: Date.now(), text: vscode.l10n.t('Could not save web access. Please try again.') }; publish(); }
	}
	async function manageHistory(id: string, remove: boolean): Promise<void> {
		if (screen !== 'home' || !native.consumingWorkspace || busy()) { return; }
		const item = history.items.find(item => item.id === id);
		if (!item) { return; }
		if (remove) {
			await workspaceAction(async () => {
				const active = history.activeId;
				await native.remove(id);
				await replaceHistory(await native.bindHistory(active && active !== id ? { id: active } : undefined));
			});
		} else {
			const target = viewKey(), owner = history;
			const current = () => alive && target === viewKey() && owner === history && native.consumingWorkspace;
			const title = await vscode.window.showInputBox({ title: vscode.l10n.t('Rename chat'), value: item.title, ignoreFocusOut: true, validateInput: value => value.trim() && value.trim().length <= 80 ? undefined : vscode.l10n.t('Enter a title between 1 and 80 characters.') });
			if (title !== undefined && current()) { await workspaceAction(async () => {
				if (!current()) { return; }
				const active = history.activeId;
				await native.rename(id, title);
				await replaceHistory(await native.bindHistory(active ? { id: active } : undefined));
			}); }
		}
	}
	async function addSelection(selected: SelectionCapture, target: string): Promise<void> {
		if (busy()) { void vscode.window.showInformationMessage(vscode.l10n.t('Wait for the current response before adding a selection.')); return; }
		const scope = native.captureScope();
		let expectedId = scope.activeId;
		const uri = selected.uri;
		const currentSelection = () => alive && !busy() && viewKey() === target && native.matchesWorkspace(scope) && native.state.activeId === expectedId && selected.isCurrent();
		const allowed = async () => {
			if (!currentSelection()) { return false; }
			if (uri.scheme === 'file') {
				try { await vscode.commands.executeCommand('_becoder.beacon.context', 'checkPageAccess', { source: uri.fsPath }); }
				catch { void vscode.window.showInformationMessage(vscode.l10n.t('This page is excluded from Beacon access.')); return false; }
			}
			const current = await native.readScope();
			// Typing the first character can bind this same empty draft while access is checked.
			// Only follow the binding our own history acquired, never another view or workspace.
			if (!expectedId && current.activeId && current.activeId === history.activeId && viewKey() === target && native.matchesWorkspace(scope)) {
				expectedId = current.activeId;
			}
			return native.matchesWorkspace(current) && current.activeId === expectedId;
		};
		if (!await allowed() || !currentSelection()) { return; }
		const contents = redactContext(selected.contents); const previous = attachments();
		if (Buffer.byteLength(contents) + previous.reduce((total, item) => total + Buffer.byteLength(item.contents), 0) > attachmentBudget || previous.length >= 64) { void vscode.window.showInformationMessage(vscode.l10n.t('This selection exceeds the conversation attachment budget.')); return; }
		const item: Attachment = { id: randomUUID(), name: selected.name, path: 'selection:' + uri.toString(), source: 'internal', kind: 'text', contents, truncated: false };
		if (!validAttachments([item])) { attachmentNotice(new AttachmentError('read', selected.name)); return; }
		let added = false;
		draftTail = draftTail.then(async () => {
			if (!currentSelection()) { return; }
			if (!temporary && !modeDraft && !history.activeId) {
				if (unsavedInput) { await retryInput(); }
				else { await bindDraft(); }
				expectedId = history.activeId;
			}
			if (!await allowed() || !currentSelection()) { return; }
			const current = attachments();
			if (current.length >= 64 || Buffer.byteLength(contents) + current.reduce((total, item) => total + Buffer.byteLength(item.contents), 0) > attachmentBudget) { throw new AttachmentError('budget'); }
			await writeDraft(draft().text, [...current, item]);
			added = true;
		}).catch(attachmentNotice);
		await draftTail;
		if (added && await allowed() && currentSelection()) {
			await vscode.commands.executeCommand('becoder.beacon.chat.focus');
			publish();
		}
	}
	async function restore(): Promise<void> {
		const owner = native.captureScope();
		await restoreWorkspace(true);
		if (!host.active()) { throw new Error('beacon-closed'); }
		await native.refresh();
		const current = () => alive && host.active() && native.matchesWorkspace(owner) && (!native.consumingWorkspace || (native.state.activeId ?? '') === history.activeId);
		if (!current()) { throw new Error('beacon-context-changed'); }
		permission = native.permission;
		await recordView();
		await native.refresh();
		if (!current()) { throw new Error('beacon-context-changed'); }
		restoredViewKey = viewKey();
		restored = true;
	}

	function webAccessChanged(): void {
		const next = readWebEnabled();
		if (next !== webEnabled && busy()) { requestNotice = { id: Date.now(), text: vscode.l10n.t('Web access changes will take effect in the next response.') }; }
		webEnabled = next; publish();
	}

	async function settle(): Promise<void> {
		await Promise.allSettled([...pendingWork]);
		await workspaceSettled;
		await draftTail;
	}

	async function flush(): Promise<void> {
		attachmentJob?.abort(); session.stop();
		// The reversible shutdown phase still accepts edits, including during save and view IPC.
		for (;;) {
			const edits = draftTail, workspace = workspaceSettled;
			await settle();
			if (edits !== draftTail || workspace !== workspaceSettled) { continue; }
			if (unsavedInput) {
				// Rebinding and typing must not open two writers on the same revision.
				const retry = draftTail.then(retryInput);
				draftTail = retry.catch(attachmentNotice);
				await retry;
				continue;
			}
			const owner = history;
			await flushHistory();
			await recordView();
			if (edits === draftTail && owner === history && workspace === workspaceSettled && !pendingWork.size) { return; }
		}
	}

	let closing: Promise<void> | undefined;
	function dispose(): Promise<void> {
		return closing ??= close();
	}
	async function close(): Promise<void> {
		alive = false;
		attachmentJob?.abort(); session.stop();
		if (timer) { clearTimeout(timer); }
		await settle();
		// A view save must not obscure a failed conversation save, nor prevent release.
		let failure: { error: unknown } | undefined;
		// The host may already have closed the command channel after the
		// reversible flush. Only final view/busy/lease IPC can be cancelled safely.
		const finish = async (operation: () => Promise<void>) => {
			try { await operation(); }
			catch (error) {
				if (!(host.closing() && error instanceof Error && error.name === 'Canceled' && error.message === 'Canceled')) { failure ??= { error }; }
			}
		};
		if (restored) {
			try { await retryInput(); await finish(recordView); } catch (error) { failure = { error }; }
			try { await history.dispose(); history.throwIfSaveFailed(); } catch (error) { failure = { error }; }
		} else {
			session.dispose();
		}
		await busyTail;
		await finish(() => native.setBusy(false));
		await finish(() => native.release());
		if (failure) { throw failure.error; }
	}

	return {
		restore, flush, dispose, publish, receive, refreshContext, webAccessChanged, busy, viewKey, addSelection,
		get initialViewKey() { return restoredViewKey; },
		hasAnswer(key: string, id: number, revision: number) { return alive && key === viewKey() && session.hasAnswer(id, revision); },
		quote(key: string, id: number, revision: number) { return alive && key === viewKey() ? session.quote(id, revision) : undefined; },
		drop: (uris: readonly vscode.Uri[], external: boolean) => track(addResources(uris, external ? 'external' : 'internal')),
		notice(text: string) { requestNotice = { id: Date.now(), text }; }
	};
}
