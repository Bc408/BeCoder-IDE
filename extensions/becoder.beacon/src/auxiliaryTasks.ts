/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { randomUUID } from 'crypto';
import type { DictionaryView, QuoteBlock } from './auxiliaryProtocol';

export type AuxKey = Readonly<{ instance: string; tabId: string; taskId: string; generation: number }>;
export type AuxKind = 'model' | 'microsoft' | 'dictionary';
export type AuxRange = Readonly<{ startLine: number; startColumn: number; endLine: number; endColumn: number }>;
export type AuxRelated = Readonly<{ message: string; range: AuxRange; documentId?: string }>;
export type AuxMaterial = Readonly<
	| { kind: 'quote'; selection: string; blocks?: readonly QuoteBlock[]; context?: string; question?: string; answer?: string }
	| { kind: 'translation'; raw: string; source?: string; page?: number }
	| { kind: 'word'; raw: string; word: string }
	| { kind: 'diagnostic'; documentId: string; version: number; language: string; code: string; message: string; range: AuxRange; related?: readonly AuxRelated[] }
>;

export type WordContext = Readonly<{ raw: string; card: DictionaryView; relations: readonly string[] }>;

export interface AuxTask {
	readonly tabId: string;
	readonly taskId: string;
	readonly intent: number;
	readonly material: AuxMaterial;
	readonly generation: number;
	readonly key: AuxKey | undefined;
	readonly kind: AuxKind | undefined;
	readonly status: 'idle' | 'running' | 'completed' | 'failed' | 'stopped';
	readonly output: string;
	draft: string;
	draftRevision: number;
	anchor: number;
	unread: boolean;
	turns: { question: string; answer: string; createdAt?: number; wordContext?: WordContext }[];
}

function requireMaterial(valid: boolean): void {
	if (!valid) { throw new TypeError('invalid-auxiliary-material'); }
}

function text(value: string): string {
	requireMaterial(typeof value === 'string' && value.trim().length > 0);
	return value;
}

function snapshotRange({ startLine, startColumn, endLine, endColumn }: AuxRange): AuxRange {
	requireMaterial([startLine, startColumn, endLine, endColumn].every(n => Number.isSafeInteger(n) && n >= 0));
	requireMaterial(startLine < endLine || (startLine === endLine && startColumn <= endColumn));
	return Object.freeze({ startLine, startColumn, endLine, endColumn });
}

// Copy only the captured fields, never the source object, its extra properties or live ranges.
function snapshot(material: AuxMaterial): AuxMaterial {
	const { kind } = material;
	switch (kind) {
		case 'quote': {
			const { selection, context, question, answer } = material;
			let last = 0;
			const blocks = material.blocks?.map(({ kind, start, end }) => {
				requireMaterial((kind === 'heading' || kind === 'code') && Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= last && end > start && end <= selection.length);
				last = end;
				return Object.freeze({ kind, start, end });
			});
			requireMaterial((question === undefined) === (answer === undefined));
			return Object.freeze({ kind, selection: text(selection), ...(blocks?.length && { blocks: Object.freeze(blocks) }), ...(context !== undefined && { context: text(context) }),
				...(question !== undefined && answer !== undefined && { question: text(question), answer: text(answer) }) });
		}
		case 'translation': {
			const { raw, source, page } = material;
			requireMaterial(page === undefined || (Number.isSafeInteger(page) && page > 0));
			return Object.freeze({ kind, raw: text(raw), ...(source !== undefined && { source: text(source) }), ...(page !== undefined && { page }) });
		}
		case 'word':
			return Object.freeze({ kind, raw: text(material.raw), word: text(material.word) });
		case 'diagnostic': {
			const { documentId, version, language, code, message, range, related } = material;
			requireMaterial(Number.isSafeInteger(version) && version >= 0 && typeof code === 'string');
			requireMaterial(related === undefined || Array.isArray(related));
			const notes = related && Object.freeze(related.map(note => Object.freeze({
				message: text(note.message), range: snapshotRange(note.range),
				...(note.documentId !== undefined && { documentId: text(note.documentId) })
			})));
			return Object.freeze({
				kind, documentId: text(documentId), version, language: text(language), code,
				message: text(message), range: snapshotRange(range), ...(notes && { related: notes })
			});
		}
		default:
			throw new TypeError('invalid-auxiliary-material');
	}
}

interface Entry {
	task: { -readonly [K in keyof AuxTask]: AuxTask[K] };
	controller?: AbortController;
}

/** In-memory, host-only state for one auxiliary window instance. */
export class AuxiliaryTasks {
	private readonly entries = new Map<string, Entry>();
	private disposed = false;

	constructor(readonly instance: string) {}

	get tabs(): readonly AuxTask[] {
		return Array.from(this.entries.values(), entry => entry.task);
	}

	get(tabId: string): AuxTask | undefined {
		return this.entries.get(tabId)?.task;
	}

	openTask(material: AuxMaterial, intent: number): string {
		if (this.disposed) { throw new Error('auxiliary-tasks-disposed'); }
		const tabId = randomUUID();
		this.entries.set(tabId, { task: {
			tabId, taskId: randomUUID(), intent, material: snapshot(material), generation: 0,
			key: undefined, kind: undefined, status: 'idle', output: '',
			draft: '', draftRevision: 0, anchor: 0, unread: false, turns: []
		} });
		return tabId;
	}

	begin(tabId: string, kind: AuxKind, preserveOutput = false): AuxKey | undefined {
		const entry = this.entries.get(tabId);
		if (!entry || entry.controller) { return undefined; }
		const { task } = entry;
		entry.controller = new AbortController();
		task.key = Object.freeze({ instance: this.instance, tabId, taskId: task.taskId, generation: ++task.generation });
		task.kind = kind;
		task.status = 'running';
		if (!preserveOutput) { task.output = ''; }
		return task.key;
	}

	private current(key: AuxKey): Entry | undefined {
		const entry = this.entries.get(key.tabId);
		const active = entry?.task.key;
		return active && active.instance === key.instance && active.taskId === key.taskId && active.generation === key.generation
			? entry : undefined;
	}

	signal(key: AuxKey): AbortSignal | undefined {
		return this.current(key)?.controller?.signal;
	}

	accepts(key: AuxKey): boolean {
		return this.current(key) !== undefined;
	}

	resetOutput(key: AuxKey): void {
		const entry = this.current(key);
		if (entry) { entry.task.output = ''; }
	}

	append(key: AuxKey, delta: string): boolean {
		const entry = this.current(key);
		if (!entry) { return false; }
		entry.task.output += delta;
		return true;
	}

	stop(key: AuxKey): void {
		const entry = this.current(key);
		if (entry) { this.retire(entry, 'stopped'); }
	}

	finish(key: AuxKey, status: 'completed' | 'failed' = 'completed'): void {
		const entry = this.current(key);
		if (entry) { this.retire(entry, status); }
	}

	private retire(entry: Entry, status: 'completed' | 'failed' | 'stopped'): void {
		// Abort listeners can synchronously retry. Never write to the task after aborting.
		const { task, controller } = entry;
		entry.controller = undefined;
		task.key = undefined;
		task.kind = undefined;
		task.status = status;
		if (status === 'stopped') { controller?.abort(); }
	}

	closeTab(tabId: string): void {
		const entry = this.entries.get(tabId);
		this.entries.delete(tabId);
		if (entry?.controller) { this.retire(entry, 'stopped'); }
	}

	dispose(): void {
		if (this.disposed) { return; }
		this.disposed = true;
		const entries = [...this.entries.values()];
		// Revoke every key before the first abort listener can touch a sibling tab.
		this.entries.clear();
		for (const entry of entries) {
			if (entry.controller) { this.retire(entry, 'stopped'); }
		}
	}
}
