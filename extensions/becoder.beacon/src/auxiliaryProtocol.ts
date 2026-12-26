/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import type { ModelPickerState } from './connection';

/** Keep model updates independent of streaming task and focus revisions. */
export interface AuxModels {
	type: 'auxiliaryModels';
	instance: string;
	revision: number;
	connection: ModelPickerState;
}

/** Deliberately a view projection: no credentials, source locations, history or tool envelopes. */
export interface DictionaryView {
	word: string;
	ukIpa?: string;
	usIpa?: string;
	contest?: string;
	collocations?: string[];
	senses?: { pos: string; text: string }[];
	forms?: string[];
	examples?: { en: string; zh: string }[];
	sources: { title: string; url: string }[];
	contestFirst: boolean;
}
export interface AuxTabView {
	generation: number;
	id: string;
	title: string;
	kind: 'diagnostic' | 'quote' | 'translation' | 'word';
	source: string;
	messages: { role: 'user' | 'assistant'; text: string }[];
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
}
export interface AuxView {
	type: 'auxiliaryView';
	instance: string;
	revision: number;
	activeId: string;
	tabs: AuxTabView[];
	blocked?: string;
}
