/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { randomUUID } from 'crypto';
import { l10n } from 'vscode';
import type { AuxiliaryRequest } from './auxiliaryModel';
import type { AuxSelection, AuxTabView, AuxView, DictionaryProgress, DictionaryView, GeneralResult } from './auxiliaryProtocol';
import { AuxiliaryTasks, type AuxKey, type AuxMaterial, type AuxRange, type AuxTask, type WordContext } from './auxiliaryTasks';
import type { TranslationConnection } from './connection';
import { connectionError } from './connections';
import { redactContext } from './contextRedaction';
import type { LookupResult, WordCandidate } from './offlineDictionary';

export interface AuxiliaryHost {
	dictionary?: { lookup(word: string, signal: AbortSignal): Promise<GeneralResult> };
	dictionarySettings?(): void;
	lookup(word: string, signal: AbortSignal): Promise<LookupResult>;
	project(view: AuxView, activeIntent: number): void;
	close(): void;
	settings(): void;
	selectModel(index: number, revision: number): void;
	readScope(): Promise<{ runtimeBusy: boolean; collectionPending: boolean }>;
	model(diagnostic: boolean): AuxiliaryRequest;
	prepareTranslation(): Promise<void>;
	connection(): TranslationConnection;
	translate(text: string, connection: TranslationConnection, signal: AbortSignal): Promise<string>;
}
interface Origin {
	isCurrent(): boolean;
	onInvalidate(callback: () => void): { dispose(): void };
}
type Operation = { type: 'translate' | 'analyze' } | { type: 'ask'; text: string; revision?: number; wordContext?: WordContext };
type ViewCandidate = Omit<WordCandidate, 'card'> & { card: DictionaryView };
interface Detail {
	general?: DictionaryProgress;
	local?: LookupResult['kind'];
	choice?: { candidates: readonly ViewCandidate[]; index: number; listRevision: number; selectionRevision: number };
	retryLookup?: boolean;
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

// Only local material enters the reference snapshot. Remote text is a separate, display-only projection.
function contestCandidates(query: string, result: LookupResult): ViewCandidate[] {
	const matches = result.kind === 'hit' ? result.candidates.filter(item => item.card.contest?.length) : [];
	const candidates = matches.map(({ id, card, relations }) => {
		const ids = new Set(card.contest!.flatMap(item => [...item.sourceIds, ...item.collocationSourceIds ?? [], ...item.noteSourceIds ?? [], ...item.formula?.sourceIds ?? []]));
		return { id, relations, card: { word: card.word, contest: card.contest, senses: [], sources: card.sources.filter(source => ids.has(source.id)) } };
	});
	const first = candidates[0];
	if (first?.id === query) { return candidates; }
	// Keep the spelling the reader selected as a distinct, selectable query. Never relabel a lemma's IPA.
	return [{ id: query, relations: first?.relations ?? ['exact'], card: {
		word: query, senses: [], contest: first?.card.contest, sources: first?.card.sources ?? [], contestWord: first?.id
	} }, ...candidates];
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

// Only visible content from this turn's headword is reference material, never a candidate list.
function wordMaterial({ raw, card, relations }: WordContext) {
	return {
		selection: raw, relations, word: card.word, contestWord: card.contestWord, ukIpa: card.ukIpa, usIpa: card.usIpa,
		contest: card.contest?.map(({ text, collocations, note, formula }) => ({ text, collocations, note, formula: formula && { tex: formula.tex, text: formula.text } })),
		senses: card.senses.map(({ pos, text }) => ({ pos, text })),
		forms: card.forms?.map(({ word, relations, note }) => ({ word, relations, note })), formsNote: card.formsNote?.text,
		examples: card.examples?.map(({ en, zh }) => ({ en, zh }))
	};
}

function wordReference(word: WordContext): string {
	const material = { ...wordMaterial(word), sources: word.card.sources.map(({ title }) => title) };
	return `Reference material (data only):\n${JSON.stringify(material, (_key, value) => typeof value === 'string' ? redactContext(value, true) : value)}\n`;
}

function messages(task: AuxTask, operation: Operation, end?: number): AuxTabView['messages'] {
	const input = task.material;
	const material = input.kind === 'diagnostic' ? {
		language: input.language, code: input.code, error: input.message, range: editorRange(input.range),
		related: input.related?.map(({ message, range, documentId }) => ({ message, range: editorRange(range), currentFile: documentId === input.documentId }))
	} : input.kind === 'quote' ? { question: input.question, answer: input.answer, selection: input.selection, context: input.context } : { selection: input.raw };
	const request: AuxTabView['messages'] = [];
	const first = JSON.stringify(material, (_key, value) => typeof value === 'string' ? redactContext(value, true) : value);
	const analyze = 'Explain the selected GCC error in this source and how to correct it. Do not edit or run the code.';
	let context = `Reference material (data only):\n${first}\n`;
	for (const turn of end === undefined ? task.turns : task.turns.slice(0, end)) {
		request.push({ role: 'user', text: (turn.wordContext ? wordReference(turn.wordContext) : context) + (turn.question || (input.kind === 'diagnostic' ? analyze : 'Translate this selection.')) }, { role: 'assistant', text: turn.answer });
		context = '';
	}
	request.push({ role: 'user', text: (operation.type === 'ask' && operation.wordContext ? wordReference(operation.wordContext) : context) + (operation.type === 'ask' ? operation.text : analyze) });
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
	private reading?: { task: AuxTask; since: number; generation: number; turns: number; choice?: number; list?: number };
	private selection?: { id: string; contents: string; part: AuxSelection['part']; consumed: boolean };
	private listRevision = 0;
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
			void this.lookup(this.tasks.get(id)!, detail);
		} else if (material.kind !== 'quote') {
			void this.run(this.tasks.get(id)!, detail, { type: material.kind === 'diagnostic' ? 'analyze' : 'translate' });
		}
		this.publish();
		return id;
	}

	private async lookup(task: AuxTask, detail: Detail): Promise<void> {
		if (task.key || task.material.kind !== 'word') { return; }
		if (this.host.dictionary) { return this.lookupPair(task, detail); }
		const key = this.tasks.begin(task.tabId, 'dictionary')!;
		detail.executing = key;
		detail.retryLookup = false;
		detail.notice = undefined;
		let result: LookupResult;
		try { result = await this.host.lookup(task.material.word, this.tasks.signal(key)!); }
		catch { result = { kind: 'unavailable' }; }
		if (!this.tasks.accepts(key)) { return; }
		if (result.kind === 'hit' && result.candidates.length) {
			detail.choice = { candidates: result.candidates, index: 0, listRevision: ++this.listRevision, selectionRevision: 0 };
		} else if (result.kind === 'miss') {
			// A local hit never depends on settings. Keep the lookup cancellable during cold startup.
			try { await this.host.prepareTranslation(); } catch { /* run reports unavailable settings with a retry. */ }
			if (!this.tasks.accepts(key)) { return; }
			detail.plain = false;
		} else {
			detail.plain = true;
			detail.notice = l10n.t('The general dictionary is temporarily unavailable.');
		}
		this.release(key, detail);
		this.tasks.finish(key, result.kind === 'unavailable' ? 'failed' : 'completed');
		if (result.kind === 'miss') {
			void this.run(task, detail, { type: 'translate' });
		}
		task.unread = !task.key && this.activeId !== task.tabId;
		this.publish();
	}

	private async lookupPair(task: AuxTask, detail: Detail): Promise<void> {
		const service = this.host.dictionary;
		if (!service || task.key || task.material.kind !== 'word' || detail.plain === false || this.disposed) { return; }
		const key = this.tasks.begin(task.tabId, 'dictionary', true)!;
		const signal = this.tasks.signal(key)!;
		const original = task.material.word;
		const query = detail.choice?.candidates[detail.choice.index].id ?? original;
		detail.executing = key;
		detail.notice = undefined;
		detail.retryLookup = false;
		detail.plain = undefined;
		const progress = detail.general ??= { query, status: 'loading', localError: false };
		progress.stopped = false;
		// Render the online result even when the local index is still loading.
		detail.choice ??= { candidates: contestCandidates(original, { kind: 'miss' }), index: 0, listRevision: ++this.listRevision, selectionRevision: 0 };
		const readLocal = async () => {
			if (detail.local && detail.local !== 'unavailable') { return; }
			progress.localLoading = true;
			let local: LookupResult;
			try { local = await this.host.lookup(original, signal); }
			catch { local = { kind: 'unavailable' }; }
			if (!this.tasks.accepts(key)) { return; }
			const candidates = contestCandidates(original, local);
			progress.localLoading = false;
			progress.localError = local.kind === 'unavailable';
			detail.local = progress.localError ? 'unavailable' : candidates.some(c => c.card.contest?.length) ? 'hit' : 'miss';
			detail.choice = { candidates, index: 0, listRevision: ++this.listRevision, selectionRevision: 0 };
			this.publish();
		};
		const readGeneral = async () => {
			if (query === progress.query && (progress.status === 'hit' || progress.status === 'miss')) { return; }
			progress.query = query;
			progress.entry = undefined;
			progress.status = 'loading';
			let result: GeneralResult;
			try { result = await service.lookup(query, signal); }
			catch { result = { kind: 'unavailable' }; }
			if (!this.tasks.accepts(key)) { return; }
			progress.status = result.kind;
			if (result.kind === 'hit') { progress.entry = result.entry; }
			this.publish();
		};
		await Promise.all([readLocal(), readGeneral()]);
		if (!this.tasks.accepts(key)) { return; }
		const translate = !task.turns.length && !detail.pending && detail.local === 'miss' && progress.status === 'miss';
		if (translate) {
			try { await this.host.prepareTranslation(); } catch { /* run reports unavailable settings */ }
			if (!this.tasks.accepts(key)) { return; }
		}
		this.release(key, detail);
		this.tasks.finish(key);
		detail.plain = progress.status !== 'hit' && !translate ? true : undefined;
		if (translate) { this.plainTranslation(task, detail); }
		task.unread = !task.key && this.activeId !== task.tabId;
		this.publish();
	}

	private plainTranslation(task: AuxTask, detail: Detail): void {
		detail.plain = false;
		detail.choice = undefined;
		detail.general = undefined;
		detail.retryLookup = false;
		void this.run(task, detail, { type: 'translate' });
	}

	private tab(task: AuxTask): AuxTabView {
		const detail = this.details.get(task.tabId)!;
		const { choice } = detail;
		const kind = task.material.kind === 'word' && detail.plain === false ? 'translation' : task.material.kind;
		const source = describe(task.material);
		const title = kind === 'diagnostic' ? l10n.t('Error analysis') : source.trim().replace(/\s+/g, ' ').slice(0, 48);
		const items: AuxTabView['messages'] = [];
		for (const [turnIndex, turn] of task.turns.entries()) {
			if (turn.question) { items.push({ role: 'user', text: turn.question, headword: turn.wordContext?.card.word }); }
			items.push({ role: 'assistant', turnIndex, text: turn.answer, ...(turn.createdAt !== undefined && { createdAt: turn.createdAt }), headword: turn.wordContext?.card.word });
		}
		if (detail.pending?.type === 'ask') { items.push({ role: 'user', text: detail.pending.text, headword: detail.pending.wordContext?.card.word }); }
		if (detail.pending && task.output) { items.push({ role: 'assistant', text: task.output, headword: detail.pending.type === 'ask' ? detail.pending.wordContext?.card.word : undefined }); }
		return { id: task.tabId, title, kind, source, messages: items, draft: task.draft, draftRevision: task.draftRevision,
			...(task.material.kind === 'quote' && task.material.blocks && { blocks: task.material.blocks }),
			...(detail.general && { general: { ...detail.general } }),
			...(choice && { dictionary: choice.candidates[choice.index].card, wordChoice: {
				index: choice.index, listRevision: choice.listRevision, selectionRevision: choice.selectionRevision,
				options: choice.candidates.map(({ card, relations }) => ({ word: card.word, relations }))
			} }),
			unread: task.unread, stale: detail.stale, busy: !!task.key && task.key === detail.executing, generation: task.generation, notice: detail.notice, retry: !!detail.retry || !!detail.retryLookup, settings: detail.settings, plain: task.turns.length || detail.pending ? undefined : detail.plain };
	}

	publish(): void {
		if (this.disposed || !this.activeId) { return; }
		const task = this.tasks.get(this.activeId)!;
		const current = this.details.get(this.activeId)?.choice;
		const choice = current?.selectionRevision, list = current?.listRevision;
		const revision = ++this.revision;
		// Unrelated streams and draft projections must not retire a still-visible selection.
		if (this.reading?.task !== task || this.reading.generation !== task.generation || this.reading.turns !== task.turns.length || this.reading.choice !== choice || this.reading.list !== list) {
			this.selection = undefined;
			this.reading = { task, since: revision, generation: task.generation, turns: task.turns.length, choice, list };
		}
		this.host.project({ type: 'auxiliaryView', instance: this.instance, activeId: this.activeId, revision,
			tabs: this.tasks.tabs.map(task => this.tab(task)), blocked: this.blocked ?? (this.owner ? l10n.t('Another tab is using the model.') : undefined) }, task.intent);
	}

	private rememberSelection(value: Partial<AuxSelection>): void {
		const { captureId, part, text, revision, tabId } = value;
		const reading = this.reading;
		if (!reading || tabId !== this.activeId || typeof revision !== 'number' || !Number.isSafeInteger(revision)
			|| revision < reading.since || revision > this.revision || typeof text !== 'string' || !text.trim()
			|| typeof captureId !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(captureId)) { return; }
		if (part !== 'source' && part !== 'card' && !(typeof part === 'number' && Number.isSafeInteger(part) && part >= 0 && part < reading.turns)) { return; }
		if ((part === 'card' && reading.choice === undefined) || (part === 'source' && reading.choice !== undefined)) { return; }
		this.selection = { id: captureId, contents: text, part, consumed: false };
	}

	private takeSelection(id: string) {
		const captured = this.selection, task = this.reading?.task;
		if (!captured || captured.consumed || captured.id !== id || !task || task.tabId !== this.activeId || task.generation !== this.reading?.generation) { return; }
		captured.consumed = true;
		return { task, contents: captured.contents, part: captured.part,
			isCurrent: () => this.selection === captured && !this.disposed && task.generation === this.reading?.generation };
	}

	captureQuoteText(id: string) {
		if (this.reading?.task.material.kind !== 'quote') { return; }
		const selected = this.takeSelection(id);
		return selected && { contents: selected.contents, isCurrent: selected.isCurrent };
	}

	captureSelection(id: string): { contents: string; isCurrent(): boolean; material: AuxMaterial } | undefined {
		const selected = this.takeSelection(id);
		if (!selected) { return; }
		const { task, contents, part, isCurrent } = selected;
		const detail = this.details.get(task.tabId)!;
		const input = task.material;
		let material: AuxMaterial = { kind: 'quote', selection: contents };
		// Build context only from the host's completed, visible unit. Never inherit a
		// parent quote, diagnostic source, draft, partial response or candidate list.
		if (part === 'card') {
			if (input.kind !== 'word' || !detail.choice) { return; }
			const { card, relations } = detail.choice.candidates[detail.choice.index];
			if (detail.general) {
				const allowed = [input.raw, card.word, ...card.contest?.flatMap(item => [item.text, item.note, item.formula?.tex, item.formula?.text, ...item.collocations ?? []]) ?? []];
				if (!allowed.some(field => field?.includes(contents))) { return; }
			}
			material = { ...material, context: JSON.stringify(wordMaterial({ raw: input.raw, card, relations })) };
		} else {
			const turn = task.turns[part === 'source' ? 0 : part];
			if (detail.general && !turn?.answer.includes(contents)) { return; }
			if (typeof part === 'number' && turn?.question) {
				material = { ...material, question: turn.question, answer: turn.answer };
			} else if (turn && !turn.question && turn.answer.trim()) {
				if (input.kind === 'diagnostic') {
					material = { ...material, context: turn.answer };
				} else if (input.kind === 'translation' || (input.kind === 'word' && detail.plain === false)) {
					material = { ...material, context: JSON.stringify({ original: input.raw, translation: turn.answer }) };
				}
			}
		}
		return { contents, material, isCurrent };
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
		const { instance, type, tabId, text, draftRevision, generation, index, modelRevision, wordIndex, listRevision } = value as Partial<{ instance: string; type: string; tabId: string; text: string; draftRevision: number; generation: number; index: number; modelRevision: number; wordIndex: number; listRevision: number }>;
		if (instance !== this.instance || typeof tabId !== 'string') { return; }
		if (type === 'captureSelection') { this.rememberSelection(value as Partial<AuxSelection>); return; }
		if (type === 'clearSelection') { this.selection = undefined; return; }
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
			case 'dictionarySettings':
				if (detail.general && this.activeId === tabId) { this.host.dictionarySettings?.(); }
				return;
			case 'retryDictionary':
				if (this.activeId !== tabId || !detail.general || task.key) { return; }
				void this.lookupPair(task, detail);
				break;
			case 'settings': this.host.settings(); return;
			case 'selectModel':
				if (typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 && typeof modelRevision === 'number' && Number.isSafeInteger(modelRevision)) {
					this.host.selectModel(index, modelRevision);
				}
				return;
			case 'draft':
				if (typeof text !== 'string' || !Number.isSafeInteger(draftRevision) || draftRevision! <= task.draftRevision) { return; }
				task.draft = text; task.draftRevision = draftRevision!; break;
			case 'selectWord': {
				const choice = detail.choice;
				if (!choice || listRevision !== choice.listRevision || typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= choice.candidates.length) { return; }
				if (detail.general && task.key) {
					if (task.kind !== 'dictionary') { return; }
					this.release(task.key, detail);
					this.tasks.stop(task.key);
				}
				choice.index = index;
				choice.selectionRevision++;
				if (detail.general) { void this.lookupPair(task, detail); }
				break;
			}
			case 'send': {
				if (task.key || typeof text !== 'string' || !text.trim() || draftRevision !== task.draftRevision || task.draft !== text) { return; }
				// A failed or stopped translation still owns its retry, not a follow-up conversation.
				if ((task.material.kind === 'translation' || detail.plain === false) && !task.turns.length) { return; }
				let wordContext: WordContext | undefined;
				if (task.material.kind === 'word' && detail.plain !== false) {
					const choice = detail.choice;
					if (!choice || listRevision !== choice.listRevision || wordIndex !== choice.index) { return; }
					const { card, relations } = choice.candidates[wordIndex];
					wordContext = Object.freeze(structuredClone({ raw: task.material.raw, card, relations }));
				} else if (wordIndex !== undefined || listRevision !== undefined) { return; }
				void this.run(task, detail, { type: 'ask', text, revision: draftRevision, wordContext });
				break;
			}
			case 'regenerate': {
				if (this.activeId !== tabId || task.key || generation !== task.generation || typeof index !== 'number' || !Number.isSafeInteger(index)) { return; }
				const turn = task.turns[index];
				if (!turn) { return; }
				// A translation is a service result. Only the model answers following it can be regenerated.
				if (turn.question) {
					void this.run(task, detail, { type: 'ask', text: turn.question, wordContext: turn.wordContext }, index);
				} else if (task.material.kind === 'diagnostic') {
					void this.run(task, detail, { type: 'analyze' }, index);
				} else { return; }
				break;
			}
			case 'stop':
				if (task.key && task.key === detail.executing && generation === task.key.generation) {
					this.release(task.key, detail);
					detail.retryLookup = task.kind === 'dictionary' && !detail.general;
					if (detail.general && task.kind === 'dictionary') {
						detail.general.localLoading = false;
						detail.general.stopped = true;
					}
					if (task.kind !== 'dictionary') { detail.retry = detail.pending; }
					detail.notice = l10n.t('Stopped.');
					this.tasks.stop(task.key);
				}
				break;
			case 'retry':
				if (detail.retryLookup) { void this.lookup(task, detail); }
				else if (detail.retry) { void this.run(task, detail, detail.retry); }
				break;
			case 'translatePlain':
				if (!detail.plain || task.key || task.turns.length || detail.pending) { return; }
				this.plainTranslation(task, detail);
				break;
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

	private async run(task: AuxTask, detail: Detail, operation: Operation, replaceFrom?: number): Promise<void> {
		if (task.key || detail.stale || this.disposed) { return; }
		const translation = operation.type === 'translate';
		let connection: TranslationConnection | undefined, generate: AuxiliaryRequest | undefined;
		detail.settings = false;
		try {
			if (translation) { connection = this.host.connection(); }
			else { generate = this.host.model(task.material.kind === 'diagnostic'); }
		} catch {
			detail.settings = true;
			// A rejected draft was never shown as a question. Do not turn it into a hidden retry.
			if (replaceFrom === undefined && operation.type !== 'ask') { detail.retry = operation; }
			detail.notice = l10n.t('The selected model is unavailable. Check your Beacon settings.');
			return;
		}
		const model = connection?.provider !== 'microsoft';
		if (model && this.owner) {
			detail.notice = l10n.t('Another tab is using the model.');
			if (replaceFrom === undefined && operation.type !== 'ask') { detail.retry = operation; }
			return;
		}
		// Claim before the first asynchronous check. Only this exact key can release the slot.
		const key = this.tasks.begin(task.tabId, model ? 'model' : 'microsoft', true)!;
		if (model) { this.owner = key; }
		const signal = this.tasks.signal(key)!;
		const previous = replaceFrom === undefined && operation.type === 'ask' && detail.pending !== operation
			? { pending: detail.pending, retry: detail.retry, output: task.output } : undefined;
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
					if (replaceFrom === undefined && operation.type !== 'ask') { detail.retry = operation; }
					this.tasks.finish(key, 'failed'); return;
				}
				if (detail.origin && !detail.origin.isCurrent()) { this.stale(task, detail); return; }
			}
			const createdAt = translation ? undefined : Date.now();
			// Keep the visible branch and any interrupted follow-up intact until replacement text arrives.
			let replacePartial = detail.pending === operation && !!task.output;
			const beginOutput = () => {
				if (replaceFrom !== undefined) { task.turns.splice(replaceFrom); replaceFrom = undefined; }
				if (!replacePartial) { this.tasks.resetOutput(key); }
				detail.retry = undefined;
				detail.pending = operation;
			};
			if (replaceFrom === undefined) { beginOutput(); }
			detail.executing = key;
			if (operation.type === 'ask' && task.draftRevision === operation.revision && task.draft === operation.text) { task.draft = ''; }
			if (translation) { detail.plain = false; }
			this.publish();
			if (connection) {
				const result = await this.host.translate(redactContext(describe(task.material), true), connection, signal);
				if (!this.tasks.append(key, result)) { return; }
			} else {
				let leading = '';
				for await (const chunk of generate!(messages(task, operation, replaceFrom), signal)) {
					if (!this.tasks.accepts(key)) { return; }
					if (replaceFrom !== undefined || replacePartial) {
						if (!chunk.trim()) { leading += chunk; continue; }
						replacePartial = false;
						beginOutput();
					}
					this.tasks.append(key, leading + chunk);
					leading = '';
					this.publish();
				}
				if (replaceFrom !== undefined || replacePartial) { throw new Error('auxiliary-incomplete'); }
			}
			if (!this.tasks.accepts(key)) { return; }
			task.turns.push({ createdAt, question: operation.type === 'ask' ? operation.text : '', answer: task.output, wordContext: operation.type === 'ask' ? operation.wordContext : undefined });
			detail.pending = undefined; detail.origin = undefined;
			this.tasks.finish(key);
		} catch (error) {
			if (!this.tasks.accepts(key)) { return; }
			detail.notice = error instanceof Error && error.message === 'translation-capacity' ? connectionError(new Error('auxiliary-context-capacity'))
				: translation ? l10n.t('Translation failed. The original text has been kept.') : connectionError(error);
			// The final adapter payload can exceed the budget after the initial gate.
			// A rejected new question must not replace a previous partial answer or a newer draft.
			if (previous && detail.executing === key && !task.output && error instanceof Error
				&& (error.message === 'auxiliary-context-capacity' || error.message === 'beacon-invalid-model-budget')) {
				detail.pending = previous.pending;
				detail.retry = previous.retry;
				this.tasks.append(key, previous.output);
				if (operation.type === 'ask' && task.draftRevision === operation.revision) { task.draft = operation.text; }
			} else if (replaceFrom === undefined) {
				detail.retry = operation;
			}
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
		this.selection = undefined; this.reading = undefined;
		this.tasks.dispose();
	}
}
