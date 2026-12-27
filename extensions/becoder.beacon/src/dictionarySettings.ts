/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { lookupOnline, type OnlineResult } from './onlineDictionary';

const secret = 'beacon.dictionary.uapipro.apiKey';
const keyConsole = 'https://uapis.cn/console/api-keys';

type LookupResult = OnlineResult | { kind: 'changed' | 'storage' };
export type DictionaryFeedback = LookupResult['kind'] | 'saved' | 'removed' | 'busy' | 'badKey' | 'link' | 'ok';
export interface DictionaryState {
	credential: 'guest' | 'saved' | 'storage' | 'loading';
	writing: boolean;
	testing: boolean;
}

// One instance per extension host window. Only the key lives beyond this session.
export class DictionarySettings implements vscode.Disposable {
	private credential: DictionaryState['credential'] = 'loading';
	private writing = false;
	private closed = false;
	private revision = 0;
	private identity = new AbortController();
	private test?: AbortController;
	private readonly changes: vscode.Disposable;

	constructor(private readonly secrets: vscode.SecretStorage, private readonly publish: (state: DictionaryState) => void, private readonly online = lookupOnline) {
		this.changes = secrets.onDidChange(event => {
			if (event.key !== secret || this.closed) { return; }
			this.invalidate();
			if (!this.writing) { void this.refresh(); }
		});
	}

	private emit(): void {
		if (!this.closed) { this.publish({ credential: this.credential, writing: this.writing, testing: !!this.test }); }
	}

	private invalidate(): void {
		this.identity.abort();
		this.identity = new AbortController();
		this.test = undefined;
	}

	async refresh(): Promise<void> {
		if (this.closed || this.writing) { this.emit(); return; }
		const revision = ++this.revision;
		this.credential = 'loading';
		this.emit();
		let status: DictionaryState['credential'];
		try { status = (await this.readKey()) === undefined ? 'guest' : 'saved'; }
		catch { status = 'storage'; }
		if (this.revision === revision) { this.credential = status; this.emit(); }
	}

	private async readKey(): Promise<string | undefined> {
		const key = await this.secrets.get(secret);
		if (key !== undefined && !key.trim()) { throw new Error('Invalid dictionary credential'); }
		return key;
	}

	lookup(word: string, signal: AbortSignal): Promise<LookupResult> {
		return this.request(word, signal, false);
	}

	private async request(word: string, signal: AbortSignal, testOnly: boolean, draft?: string): Promise<LookupResult> {
		if (this.closed || this.writing || signal.aborted) { return { kind: 'changed' }; }
		const current = AbortSignal.any([this.identity.signal, signal]);
		let key: string | undefined;
		try { key = draft ?? await this.readKey(); }
		catch { return { kind: current.aborted ? 'changed' : 'storage' }; }
		if (current.aborted) { return { kind: 'changed' }; }
		try {
			const result = await this.online(word, key, current, testOnly);
			return current.aborted ? { kind: 'changed' } : result;
		} catch { return { kind: current.aborted ? 'changed' : 'unavailable' }; }
	}

	private async write(key?: string): Promise<DictionaryFeedback> {
		this.writing = true;
		this.revision++;
		this.invalidate();
		this.emit();
		try {
			if (key) { await this.secrets.store(secret, key); }
			else { await this.secrets.delete(secret); }
			return key ? 'saved' : 'removed';
		} catch { return 'storage'; }
		finally { this.writing = false; await this.refresh(); }
	}

	// Commands never return the stored key, test entry, request URL or exception details.
	async command(action: unknown, value?: unknown): Promise<DictionaryFeedback> {
		if (this.closed) { return 'changed'; }
		if (action === 'console') {
			try { return await vscode.env.openExternal(vscode.Uri.parse(keyConsole)) ? 'ok' : 'link'; }
			catch { return 'link'; }
		}
		if (this.writing) { return 'busy'; }
		if (action === 'remove') { return this.write(); }
		if (action !== 'save' && action !== 'test') { return 'invalid'; }
		if (value !== undefined && (typeof value !== 'string' || value.length > 4096 || /[\r\n]/.test(value) || !/^[!-~]+$/.test(value.trim()))) { return 'badKey'; }
		const draft = typeof value === 'string' ? value.trim() : undefined;
		if (action === 'save') { return draft ? this.write(draft) : 'badKey'; }
		if (this.test) { return 'busy'; }
		const test = this.test = new AbortController();
		this.emit();
		try {
			const result = await this.request('constraint', test.signal, true, draft);
			return this.test === test ? result.kind : 'changed';
		} finally { if (this.test === test) { this.test = undefined; this.emit(); } }
	}

	cancelTest(): void {
		this.test?.abort();
		this.test = undefined;
		this.emit();
	}

	dispose(): void {
		this.closed = true;
		this.changes.dispose();
		this.invalidate();
	}
}
