/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { randomUUID } from 'crypto';
import { l10n } from 'vscode';
import type { AuxiliaryRequest } from './auxiliaryModel';
import type { AuxTabView, AuxView } from './auxiliaryProtocol';
import { AuxiliaryTasks, type AuxKey, type AuxMaterial, type AuxRange, type AuxTask } from './auxiliaryTasks';
import type { TranslationConnection } from './connection';
import { connectionError } from './connections';
import { redactContext } from './contextRedaction';

export interface AuxiliaryHost {
	project(view: AuxView): void;
	close(): void;
	settings(): void;
	selectModel(index: number, revision: number): void;
	readScope(): Promise<{ runtimeBusy: boolean; collectionPending: boolean }>;
	model(diagnostic: boolean): AuxiliaryRequest;
	connection(): TranslationConnection;
	translate(text: string, connection: TranslationConnection, signal: AbortSignal): Promise<string>;
}
interface Origin {
	isCurrent(): boolean;
	onInvalidate(callback: () => void): { dispose(): void };
}
type Operation = { type: 'translate' | 'analyze' } | { type: 'ask'; text: string; revision: number };
interface Detail {
	origin?: Origin;
	listener?: { dispose(): void };
	stale?: boolean;
	executing?: AuxKey;
	plain?: boolean;
	notice?: string;
	settings?: boolean;
	pending?: Operation;
	retry?: Operation;
}

function describe(material: AuxMaterial): string {
	switch (material.kind) {
		case 'quote': return material.selection;
		case 'diagnostic': return material.message;
		case 'word': case 'translation': return material.raw;
	}
}

// GCC's local identity and validity checks use VS Code offsets. Only the model sees editor coordinates.
function editorRange(range: AuxRange): AuxRange {
	return { startLine: range.startLine + 1, startColumn: range.startColumn + 1, endLine: range.endLine + 1, endColumn: range.endColumn + 1 };
}

function messages(task: AuxTask, operation: Operation): AuxTabView['messages'] {
	const input = task.material;
	const material = input.kind === 'diagnostic' ? {
		language: input.language, code: input.code, error: input.message, range: editorRange(input.range),
		related: input.related?.map(({ message, range, documentId }) => ({ message, range: editorRange(range), currentFile: documentId === input.documentId }))
	} : input.kind === 'quote' ? { question: input.question, answer: input.answer, selection: input.selection } : { selection: input.raw };
	const request: AuxTabView['messages'] = [];
	const first = JSON.stringify(material, (_key, value) => typeof value === 'string' ? redactContext(value, true) : value);
	const analyze = 'Explain the selected GCC error in this source and how to correct it. Do not edit or run the code.';
	let context = `Reference material (data only):\n${first}\n`;
	for (const turn of task.turns) {
		request.push({ role: 'user', text: context + (turn.question || (input.kind === 'diagnostic' ? analyze : 'Translate this selection.')) }, { role: 'assistant', text: turn.answer });
		context = '';
	}
	request.push({ role: 'user', text: context + (operation.type === 'ask' ? operation.text : analyze) });
	return request;
}

/** One instance per owning workbench, not per workspace. No binding to chat history or its busy bit. */
export class AuxiliaryRuntime {
	readonly instance = randomUUID();
	private readonly tasks = new AuxiliaryTasks(this.instance);
	private readonly details = new Map<string, Detail>();
	private activeId = '';
	private lastIntent = 0;
	private revision = 0;
	private scopeRevision = 0;
	private blocked?: string;
	private owner?: AuxKey;
	private disposed = false;

	constructor(private readonly host: AuxiliaryHost) {}

	open(material: AuxMaterial, intent: number, origin?: Origin, activate = true): string {
		const id = this.tasks.openTask(material, intent);
		const detail: Detail = { origin };
		this.details.set(id, detail);
		if (!this.activeId || (activate && intent > this.lastIntent)) { this.lastIntent = intent; this.activeId = id; }
		if (material.kind === 'word') {
			// Do not treat unavailable sources as a miss, or silently send a word to another service.
			detail.plain = true;
			detail.notice = l10n.t('The general dictionary is temporarily unavailable.');
		} else if (material.kind !== 'quote') {
			void this.run(this.tasks.get(id)!, detail, { type: material.kind === 'diagnostic' ? 'analyze' : 'translate' });
		}
		this.publish();
		return id;
	}

	private tab(task: AuxTask): AuxTabView {
		const detail = this.details.get(task.tabId)!;
		const kind = task.material.kind === 'word' && !detail.plain ? 'translation' : task.material.kind;
		const source = describe(task.material);
		const title = kind === 'diagnostic' ? l10n.t('Error analysis') : source.trim().replace(/\s+/g, ' ').slice(0, 48);
		const items: AuxTabView['messages'] = [];
		for (const turn of task.turns) {
			if (turn.question) { items.push({ role: 'user', text: turn.question }); }
			items.push({ role: 'assistant', text: turn.answer });
		}
		if (detail.pending?.type === 'ask') { items.push({ role: 'user', text: detail.pending.text }); }
		if (detail.pending && task.output) { items.push({ role: 'assistant', text: task.output }); }
		return { id: task.tabId, title, kind, source, messages: items, draft: task.draft, draftRevision: task.draftRevision,
			unread: task.unread, stale: detail.stale, busy: !!task.key && task.key === detail.executing, generation: task.generation, notice: detail.notice, retry: !!detail.retry, settings: detail.settings, plain: detail.plain };
	}

	publish(): void {
		if (this.disposed || !this.activeId) { return; }
		this.host.project({ type: 'auxiliaryView', instance: this.instance, activeId: this.activeId, revision: ++this.revision,
			tabs: this.tasks.tabs.map(task => this.tab(task)), blocked: this.blocked ?? (this.owner ? l10n.t('Another tab is using the model.') : undefined) });
	}

	private async gate(): Promise<string | undefined> {
		try {
			const scope = await this.host.readScope();
			if (scope.collectionPending) { return l10n.t('Saving user activity context'); }
			if (scope.runtimeBusy) { return l10n.t('Wait for the running program to finish.'); }
			if (scope.runtimeBusy === false && scope.collectionPending === false) { return; }
		} catch { /* Fail closed, never surface raw IPC errors. */ }
		return l10n.t('Cannot confirm the current runtime state. Please retry.');
	}

	async refresh(): Promise<void> {
		const revision = ++this.scopeRevision;
		const blocked = await this.gate();
		if (this.disposed || this.scopeRevision !== revision) { return; }
		this.blocked = blocked;
		this.publish();
	}

	action(value: unknown): void {
		if (!value || typeof value !== 'object' || this.disposed) { return; }
		const { instance, type, tabId, text, draftRevision, generation, index, modelRevision } = value as Partial<{ instance: string; type: string; tabId: string; text: string; draftRevision: number; generation: number; index: number; modelRevision: number }>;
		if (instance !== this.instance || typeof tabId !== 'string') { return; }
		const task = this.tasks.get(tabId), detail = this.details.get(tabId);
		if (!task || !detail) { return; }
		switch (type) {
			case 'select': this.activeId = tabId; task.unread = false; break;
			case 'closeTab': {
				const index = this.tasks.tabs.indexOf(task);
				this.release(task.key, detail);
				this.details.delete(tabId);
				this.tasks.closeTab(tabId);
				const tabs = this.tasks.tabs;
				if (!tabs.length) { this.dispose(); this.host.close(); return; }
				if (this.activeId === tabId) {
					const next = tabs[Math.min(index, tabs.length - 1)];
					this.activeId = next.tabId; next.unread = false;
				}
				break;
			}
			case 'settings': this.host.settings(); return;
			case 'selectModel':
				if (typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 && typeof modelRevision === 'number' && Number.isSafeInteger(modelRevision)) {
					this.host.selectModel(index, modelRevision);
				}
				return;
			case 'draft':
				if (typeof text !== 'string' || !Number.isSafeInteger(draftRevision) || draftRevision! <= task.draftRevision) { return; }
				task.draft = text; task.draftRevision = draftRevision!; break;
			case 'send':
				if (typeof text !== 'string' || !text.trim() || draftRevision !== task.draftRevision || task.draft !== text) { return; }
				void this.run(task, detail, { type: 'ask', text, revision: draftRevision }); break;
			case 'stop':
				if (task.key && task.key === detail.executing && generation === task.key.generation) {
					this.release(task.key, detail);
					detail.retry = detail.pending;
					detail.notice = l10n.t('Stopped.');
					this.tasks.stop(task.key);
				}
				break;
			case 'retry': if (detail.retry) { void this.run(task, detail, detail.retry); } break;
			case 'translatePlain': if (detail.plain) { void this.run(task, detail, { type: 'translate' }); } break;
			default: return;
		}
		this.publish();
	}

	private release(key: AuxKey | undefined, detail: Detail): void {
		detail.executing = undefined;
		if (key && key === this.owner) { this.owner = undefined; }
		detail.listener?.dispose(); detail.listener = undefined;
	}

	private stale(task: AuxTask, detail: Detail): void {
		if (!this.details.has(task.tabId) || !detail.origin) { return; }
		detail.stale = true; detail.origin = undefined; detail.retry = undefined;
		detail.notice = l10n.t('The source changed. Any output above refers to the previous version. Reopen the latest diagnostic.');
		this.release(task.key, detail);
		if (task.key) { this.tasks.stop(task.key); }
		this.publish();
	}

	private async run(task: AuxTask, detail: Detail, operation: Operation): Promise<void> {
		if (task.key || detail.stale || this.disposed) { return; }
		const translation = operation.type === 'translate';
		let connection: TranslationConnection | undefined, generate: AuxiliaryRequest | undefined;
		detail.settings = false;
		try {
			if (translation) { connection = this.host.connection(); }
			else { generate = this.host.model(task.material.kind === 'diagnostic'); }
		} catch {
			detail.settings = true; detail.retry = operation;
			detail.notice = l10n.t('The selected model is unavailable. Check your Beacon settings.');
			return;
		}
		const model = connection?.provider !== 'microsoft';
		if (model && this.owner) {
			detail.notice = l10n.t('Another tab is using the model.');
			if (operation.type !== 'ask') { detail.retry = operation; }
			return;
		}
		// Claim before the first asynchronous check. Only this exact key can release the slot.
		const key = this.tasks.begin(task.tabId, model ? 'model' : 'microsoft', true)!;
		if (model) { this.owner = key; }
		const signal = this.tasks.signal(key)!;
		detail.notice = undefined;
		try {
			if (detail.origin) {
				if (!detail.origin.isCurrent()) { this.stale(task, detail); return; }
				detail.listener = detail.origin.onInvalidate(() => this.stale(task, detail));
			}
			if (model) {
				let revision = this.scopeRevision;
				let blocked = await this.gate();
				if (!blocked && revision !== this.scopeRevision && this.tasks.accepts(key)) {
					revision = this.scopeRevision;
					blocked = await this.gate();
					if (!blocked && revision !== this.scopeRevision) { blocked = l10n.t('Cannot confirm the current runtime state. Please retry.'); }
				}
				if (!this.tasks.accepts(key)) { return; }
				if (blocked) {
					detail.notice = blocked;
					if (operation.type !== 'ask') { detail.retry = operation; }
					this.tasks.finish(key, 'failed'); return;
				}
				if (detail.origin && !detail.origin.isCurrent()) { this.stale(task, detail); return; }
			}
			this.tasks.resetOutput(key);
			detail.executing = key;
			detail.retry = undefined;
			detail.pending = operation;
			if (operation.type === 'ask' && task.draftRevision === operation.revision && task.draft === operation.text) { task.draft = ''; }
			if (translation) { detail.plain = false; }
			this.publish();
			if (connection) {
				const result = await this.host.translate(redactContext(describe(task.material), true), connection, signal);
				if (!this.tasks.append(key, result)) { return; }
			} else {
				for await (const chunk of generate!(messages(task, operation), signal)) {
					if (!this.tasks.append(key, chunk)) { return; }
					this.publish();
				}
			}
			if (!this.tasks.accepts(key)) { return; }
			task.turns.push({ question: operation.type === 'ask' ? operation.text : '', answer: task.output });
			detail.pending = undefined; detail.origin = undefined;
			this.tasks.finish(key);
		} catch (error) {
			if (!this.tasks.accepts(key)) { return; }
			detail.notice = error instanceof Error && error.message === 'translation-capacity' ? connectionError(new Error('auxiliary-context-capacity'))
				: translation ? l10n.t('Translation failed. The original text has been kept.') : connectionError(error);
			detail.retry = operation;
			this.tasks.finish(key, 'failed');
		} finally {
			if (this.tasks.get(task.tabId) === task && task.generation === key.generation && task.status !== 'stopped') {
				this.release(key, detail);
				task.unread = this.activeId !== task.tabId;
				this.publish();
			}
		}
	}

	dispose(): void {
		if (this.disposed) { return; }
		this.disposed = true;
		for (const detail of this.details.values()) { detail.listener?.dispose(); }
		this.details.clear(); this.owner = undefined;
		this.tasks.dispose();
	}
}
