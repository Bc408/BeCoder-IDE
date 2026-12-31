/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import type { OnlineEntry, OnlineResult } from './onlineDictionary';
import type { ModelPickerState } from './connection';

/** Keep model updates independent of streaming task and focus revisions. */
export interface AuxModels {
	type: 'auxiliaryModels';
	instance: string;
	revision: number;
	connection: ModelPickerState;
}

/** Deliberately a view projection: no credentials, source locations, history or tool envelopes. */
export interface WordCard {
	word: string;
	ukIpa?: string;
	usIpa?: string;
	ipaSourceIds?: string[];
	senses: { id: string; pos: string; text: string; sourceIds: string[] }[];
	contest?: {
		id: string; text: string; sourceIds: string[];
		collocations?: string[]; collocationSourceIds?: string[];
		note?: string; noteSourceIds?: string[];
		formula?: { tex: string; text: string; sourceIds: string[] };
	}[];
	forms?: { word: string; relations: string[]; note?: string; sourceIds: string[] }[];
	formsNote?: { text: string; sourceIds: string[] };
	examples?: { en: string; zh: string; sourceIds: string[] }[];
	sources: { id: string; title: string; url?: string }[];
}
export type DictionaryView = WordCard & { contestWord?: string };
export type GeneralResult = OnlineResult | { kind: 'changed' | 'storage' };
export interface DictionaryProgress {
	status: GeneralResult['kind'] | 'loading';
	stopped?: boolean;
	localLoading?: boolean;
	query: string;
	entry?: OnlineEntry;
	localError: boolean;
}
/** A numeric part is the index of a completed turn, never a projected message index. */
export interface AuxSelection {
	type: 'captureSelection';
	instance: string;
	tabId: string;
	revision: number;
	captureId: string;
	part: 'source' | 'card' | number;
	text: string;
}
export interface QuoteBlock {
	readonly kind: 'heading' | 'code';
	readonly start: number;
	readonly end: number;
}

export interface AuxTabView {
	generation: number;
	id: string;
	title: string;
	kind: 'diagnostic' | 'quote' | 'translation' | 'word';
	source: string;
	blocks?: readonly QuoteBlock[];
	messages: { role: 'user' | 'assistant'; text: string; headword?: string; turnIndex?: number; createdAt?: number }[];
	draft: string;
	draftRevision: number;
	unread: boolean;
	busy: boolean;
	stale?: boolean;
	notice?: string;
	retry?: boolean;
	settings?: boolean;
	plain?: boolean;
	dictionary?: DictionaryView;
	general?: DictionaryProgress;
	wordChoice?: { listRevision: number; selectionRevision: number; index: number; options: { word: string; relations: string[] }[] };
}
export interface AuxView {
	type: 'auxiliaryView';
	instance: string;
	revision: number;
	activeId: string;
	tabs: AuxTabView[];
	blocked?: string;
}
