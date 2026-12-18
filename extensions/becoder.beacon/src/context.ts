/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';
import { fileURLToPath } from 'url';
import type { BeaconMode, IBeaconContext, IBeaconConversation, IBeaconHistoryItem, IBeaconStoredConversation, IBeaconPage, IBeaconResume } from '../../../src/vs/platform/beacon/common/beaconContextTypes';
import type { FileInput, FileOutput, FilePermission, FileRoot, FileTool } from './fileTools';
import type { Conversation, HistoryData } from './history';

export type BeaconTransport = <T>(operation: string, input?: unknown) => Promise<T>;
export interface BeaconHistoryBinding { root?: string; readonly revision?: number; data: HistoryData; save(data: HistoryData, expectedScope?: IBeaconContext): Promise<HistoryData> }

export type BeaconPage = IBeaconPage | (Omit<IBeaconPage, 'kind'> & {
	kind: 'pdf' | 'oj-problem' | 'oj-record';
	pageCount?: number;
	sourceUri?: string;
	problemKey?: string;
	sourceSha256?: string;
});
export interface PdfPageApi {
	listPages(): BeaconPage[];
	readPage(id: string, version: string, pageNumber: number): Promise<BeaconPage & { contents: string; totalCharacters: number }>;
}

/** Extend the existing scoped transport using only an already active PDF owner. */
export function withPdfPages(native: (operation: string, input?: unknown) => Promise<unknown>, pdf: () => PdfPageApi | undefined): (operation: string, input?: unknown) => Promise<unknown> {
	const check = async (page: BeaconPage) => {
		if (!page.uri?.startsWith('file:')) { throw new Error('beacon-protected-page'); }
		await native('checkPageAccess', { source: fileURLToPath(page.uri) });
	};
	return async (operation, input) => {
		if (operation !== 'pages' && operation !== 'page') { return native(operation, input); }
		const owner = pdf();
		const pages = owner?.listPages() ?? [];
		if (operation === 'pages') {
			const originals = await native(operation, input) as IBeaconPage[];
			const added = await Promise.all(pages.map(async page => {
				try { await check(page); return page; }
				catch { return { ...page, reason: 'beacon-protected-page' }; }
			}));
			return [...originals.filter(page => !added.some(pdf => pdf.uri === page.uri)), ...added];
		}
		const value = input as { id?: string; version?: string; pageNumber?: number };
		if (!value?.id?.startsWith('pdf:')) { return native(operation, input); }
		const page = pages.find(page => page.id === value.id);
		if (!owner || !page) { throw new Error('beacon-page-closed'); }
		if (page.version !== value.version) { throw new Error('beacon-page-changed'); }
		await check(page);
		const result = await owner.readPage(page.id, page.version, value.pageNumber!);
		const current = owner.listPages().find(item => item.id === page.id);
		if (!current) { throw new Error('beacon-page-closed'); }
		if (current.version !== page.version || current.uri !== page.uri || pdf() !== owner) { throw new Error('beacon-page-changed'); }
		await check(current);
		return result;
	};
}

export class BeaconContextClient {
	state: IBeaconContext = { slot: 'initial', usable: false, workspaceState: 'none', mode: 'blackout', epoch: 0, busy: false, runtimeBusy: false, collectionPending: false, recent: [] };
	constructor(private readonly transport: (operation: string, input?: unknown) => Promise<unknown>) { }
	private call<T>(operation: string, input?: unknown): Promise<T> { return this.transport(operation, input) as Promise<T>; }
	get consumingWorkspace(): boolean { return this.state.usable && this.state.mode !== 'blackout'; }
	get roots(): FileRoot[] { return this.consumingWorkspace && this.state.root ? [{ name: path.basename(this.state.root) || this.state.root, path: this.state.root }] : []; }
	get permission(): FilePermission { return this.state.mode === 'spot' ? 'workspace' : this.state.mode === 'flood' ? 'computer' : 'none'; }

	private validate(value: unknown): IBeaconContext {
		const state = value as IBeaconContext;
		if (!state || typeof state.slot !== 'string' || !state.slot || typeof state.usable !== 'boolean' || typeof state.busy !== 'boolean' || typeof state.runtimeBusy !== 'boolean' || typeof state.collectionPending !== 'boolean' || !Number.isSafeInteger(state.epoch) || state.epoch < 0
			|| !Array.isArray(state.recent) || state.recent.some(root => typeof root !== 'string') || (state.root !== undefined && typeof state.root !== 'string')
			|| !['none', 'ready', 'blackout', 'unavailable'].includes(state.workspaceState)
			|| (!state.root ? state.usable || state.mode !== 'blackout' || state.workspaceState !== 'none'
				: !path.isAbsolute(state.root) || (state.usable ? (state.mode === 'blackout' ? state.workspaceState !== 'blackout' : !['spot', 'flood'].includes(state.mode) || state.workspaceState !== 'ready') : state.mode !== 'blackout' || state.workspaceState !== 'unavailable'))) { throw new Error('beacon-invalid-context'); }
		return structuredClone(state);
	}

	// A slow selection capture must never roll back a newer chat binding.
	async readScope(): Promise<IBeaconContext> { return this.validate(await this.call('context')); }
	private accept(value: unknown): IBeaconContext {
		this.state = this.validate(value);
		return this.state;
	}

	async refresh(): Promise<IBeaconContext> { return this.accept(await this.call('context')); }
	async productVersion(signal: AbortSignal): Promise<string> {
		signal.throwIfAborted();
		const version = await this.call<unknown>('productVersion');
		signal.throwIfAborted();
		if (typeof version !== 'string' || !version.trim()) { throw new Error('product-info-version-unavailable'); }
		return version;
	}
	async refreshForRequest(): Promise<void> {
		await this.refresh();
		if (this.state.runtimeBusy) { throw new Error('beacon-runtime-busy'); }
		if (this.state.collectionPending) { throw new Error('beacon-collection-pending'); }
	}
	async select(root: string): Promise<IBeaconContext> { return this.accept(await this.call('select', { root })); }
	async clearWorkspace(): Promise<IBeaconContext> { return this.accept(await this.call('clearWorkspace')); }
	async removeRecentWorkspace(root: string): Promise<IBeaconContext> { return this.accept(await this.call('removeRecentWorkspace', { root })); }
	async setMode(mode: BeaconMode, retainConversation = false): Promise<IBeaconContext> { return this.accept(await this.call('mode', { mode, retainConversation })); }
	async discardEmptyDraft(scope: IBeaconContext): Promise<void> {
		await this.refresh();
		if (this.matches(scope)) {
			try { await this.call('discardEmptyDraft', { scope }); }
			finally { await this.refresh(); }
		}
	}
	async consumeDraft(id: string, revision: number): Promise<void> { await this.call('consumeDraft', { id, revision }); }
	async setBusy(busy: boolean): Promise<void> { await this.call('busy', { busy }); }
	async release(scope?: IBeaconContext): Promise<void> { await this.call('release', scope ? { scope } : undefined); await this.refresh(); }
	async resume(): Promise<IBeaconResume | undefined> { return this.consumingWorkspace ? this.call('resume') : undefined; }
	async setView(value: IBeaconResume): Promise<void> { if (this.consumingWorkspace) { await this.call('view', { view: value }); } }
	captureScope(): IBeaconContext { return structuredClone(this.state); }

	matchesWorkspace(scope: IBeaconContext): boolean {
		return (['slot', 'root', 'usable', 'mode', 'epoch'] as const).every(key => scope[key] === this.state[key]);
	}

	private matches(scope: IBeaconContext): boolean {
		return this.matchesWorkspace(scope) && scope.activeId === this.state.activeId;
	}

	async scopedCall<T>(scope: IBeaconContext, operation: string, input: object, signal: AbortSignal): Promise<T> {
		signal.throwIfAborted(); await this.refresh();
		if (!this.matches(scope)) { throw new Error('beacon-context-changed'); }
		const result = await this.call<T>(operation, { ...input, scope });
		signal.throwIfAborted(); await this.refresh();
		if (!this.matches(scope)) { throw new Error('beacon-context-changed'); }
		return result;
	}

	async guardRead(scope: IBeaconContext, read: FileTool, input: FileInput, signal: AbortSignal): Promise<FileOutput> {
		try {
			signal.throwIfAborted(); await this.refresh();
			if (!this.matches(scope)) { throw new Error('beacon-context-changed'); }
			const result = await read(input, signal);
			signal.throwIfAborted(); await this.refresh();
			if (!this.matches(scope)) { throw new Error('beacon-context-changed'); }
			return result;
		} catch (error) {
			signal.throwIfAborted();
			return error instanceof Error && error.message === 'beacon-context-changed'
				? { ok: false, path: input.path, code: 'context-changed', failureCode: 'beacon-context-changed', error: 'The Beacon workspace or permission changed during access. Read again under the current context.' }
				: { ok: false, path: input.path, code: 'unavailable', failureCode: 'read_failed', error: 'The file read or its access context could not be verified.' };
		}
	}

	async metadata(): Promise<HistoryData> {
		const { readHistory } = await import('./history');
		if (!this.consumingWorkspace) { return readHistory(undefined); }
		const items = await this.call<IBeaconHistoryItem[]>('history');
		if (!Array.isArray(items)) { throw new Error('beacon-unreadable-history'); }
		const conversations = items.map(item => ({ id: item.id, title: item.title, updatedAt: item.updatedAt, messages: [], error: '', workspace: item.workspace }));
		return readHistory({ version: 1, activeId: '', conversations });
	}

	async bindHistory(open?: { id: string; create?: boolean }, draft?: { scope: IBeaconContext; acquired: boolean }): Promise<BeaconHistoryBinding> {
		const { readHistory, readSerializedConversation } = await import('./history');
		const previous = await this.refresh();
		if (draft && (!this.matchesWorkspace(draft.scope) || !this.consumingWorkspace)) { throw new Error('beacon-conversation-owner'); }
		if (!this.consumingWorkspace) { return { data: readHistory(undefined), save: async data => data }; }
		// Read metadata before changing the active conversation: corrupt lists cannot silently close it.
		let data = await this.metadata();
		let active: Conversation | undefined;
		let revision = 0;
		if (open) {
			// Metadata may have yielded to a different owner. Never reacquire a lost lease.
			await this.refresh();
			if (!this.matches(previous)) { throw new Error('beacon-conversation-owner'); }
			if (draft) {
				if (this.state.activeId !== open.id && (this.state.activeId || draft.acquired)) { throw new Error('beacon-conversation-owner'); }
				if (this.state.activeId === open.id) { open = { id: open.id }; }
			}
			const stored = await this.call<IBeaconStoredConversation>('open', open);
			if (draft) { draft.acquired = true; }
			try {
				active = readHistory({ version: 1, activeId: stored.data.id, conversations: [stored.data] }).conversations[0];
				revision = stored.revision;
				await this.refresh();
				if (!this.matchesWorkspace(previous) || active.id !== open.id || this.state.activeId !== open.id) { throw new Error('beacon-conversation-owner'); }
				// Validate the fresh list separately. The full conversation from open
				// was already checked above and may be a draft absent from the list.
				data = await this.metadata();
				data.activeId = active.id;
				const index = data.conversations.findIndex(item => item.id === data.activeId);
				if (index < 0) { data.conversations.push(active); } else { data.conversations[index] = active; }
				await this.refresh();
				if (!this.matchesWorkspace(previous) || this.state.activeId !== open.id) { throw new Error('beacon-conversation-owner'); }
			} catch (error) {
				// Opening an existing chat already transferred the native lease. Restore
				// only that lease, leaving the previous binding and its revision intact.
				if (!draft && !open.create && previous.activeId !== open.id) {
					await this.refresh();
					if (this.matchesWorkspace(previous) && this.state.activeId === open.id) {
						if (previous.activeId) { await this.call('open', { id: previous.activeId }); }
						else { await this.call('release', { scope: this.captureScope() }); }
						await this.refresh();
					}
				}
				throw error;
			}
		}
		const { root, slot } = previous;
		const id = active?.id;
		let baseline = active ? JSON.stringify(active) : '';
		return { root, data, get revision() { return revision; }, save: async (value, expectedScope) => {
			if (!id) { if (value.activeId || value.conversations.some(item => item.messages.length)) { throw new Error('beacon-conversation-owner'); } return value; }
			const changed = value.conversations.find(item => item.id === id);
			if (!changed || value.activeId !== id) { throw new Error('beacon-conversation-owner'); }
			const serialized = JSON.stringify(changed);
			if (serialized === baseline) { return value; }
			await this.refresh();
			if (!this.consumingWorkspace || this.state.root !== root || this.state.slot !== slot || this.state.activeId !== id) { throw new Error('beacon-conversation-owner'); }
			// The native store checks only the envelope. Never replace a readable
			// revision with a checkpoint the extension would reject on reopen.
			const candidate = readSerializedConversation(id, serialized);
			const saved = await this.call<IBeaconStoredConversation>('save', { data: candidate as IBeaconConversation, revision, ...(expectedScope ? { scope: expectedScope } : {}) });
			const persisted = JSON.stringify(saved.data);
			const next = persisted === serialized ? candidate : readSerializedConversation(id, persisted);
			revision = saved.revision; baseline = persisted;
			return { ...value, conversations: value.conversations.map(item => item.id === id ? next : item) };
		} };
	}

	async rename(id: string, title: string): Promise<void> { await this.call('rename', { id, title }); }
	async remove(id: string): Promise<void> { await this.call('delete', { id }); await this.refresh(); }
}
