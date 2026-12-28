/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as path from 'path';
import type { OjAdapter } from '../adapters/adapter';
import { type RecordRef, type RecordSnapshot, type SubmissionEvaluation, type SubmissionOutcome, validateRecordRef, validateRecordForRef } from '../domain';
import type { IBeaconCollectionScope } from 'becoder-beacon';
import { RecordController } from '../recordController';
import { Panel, labels } from './webview';
import { isCodeforcesAccessError, lanqiaoRecovery, notifyError, siteNames, userError } from '../messages';
import type { PanelState } from './model';
import { readPresentation, type ImportPresentation, type RecordPresentation, type SourceLayout } from '../presentation';

type PendingOutcome = Extract<SubmissionOutcome, { kind: 'unconfirmed' }>;
interface RecordView { panel?: Panel; attemptId?: string; stop(): void; track(): Promise<void>; update(value: Partial<PanelState>): void; present(layout?: SourceLayout): void; presentationVersion: number; closed: boolean; retry?: () => Promise<void> }
export interface RecordCapture { accept(snapshot: RecordSnapshot): void; finish(): Promise<void> }

function resultState(snapshot?: RecordSnapshot) {
	const stopped = snapshot?.ref.problem.site === 'luogu' && snapshot.phase === 'unknown';
	const message = stopped ? snapshot.rawStatus === 'N/A' ? vscode.l10n.t('This result is hidden. Check its official page for updates.') : vscode.l10n.t('This result has an unrecognized status. Check its official page for updates.') : undefined;
	return { snapshot, tracking: !snapshot || !RecordController.isTerminal(snapshot), message };
}

export class RecordPanel implements vscode.Disposable {
	private readonly panels = new Map<string, RecordView>();
	private readonly openings = new Map<string, object>();
	private readonly views = new Set<RecordView>();
	private disposed = false;
	constructor(private readonly context: vscode.ExtensionContext, private readonly adapters: readonly OjAdapter[], private readonly openLink: (url: string) => Promise<void>, private readonly release: (record: RecordRef) => Promise<void>, private readonly queryPending?: (outcome: PendingOutcome, sourceUri: string, adopt: (record: RecordRef, initial?: RecordSnapshot) => void, isOpen: () => boolean, scope?: IBeaconCollectionScope, onPresentation?: (layout: SourceLayout) => void, onUnavailable?: (message: string) => void) => () => Promise<void>, private readonly capture?: (ref: RecordRef, sourceUri: string, scope: IBeaconCollectionScope | undefined, attemptId?: string) => RecordCapture, private readonly preparePresentation?: (sourceUri: string, presentation?: ImportPresentation) => Promise<SourceLayout | undefined>) { }
	async open(input: RecordRef, sourceUri = '', scope?: IBeaconCollectionScope, attemptId?: string, presentation?: RecordPresentation, initial?: RecordSnapshot): Promise<void> {
		const ref = validateRecordRef(input), existing = this.panels.get(ref.url);
		const snapshot = initial === undefined ? undefined : validateRecordForRef(ref, initial);
		const passive = presentation?.recordLayout;
		// A receipt can seed a tab, but never reveal it or supersede a pending explicit navigation.
		if (existing && snapshot && !this.disposed && !existing.closed) { existing.attemptId = attemptId ?? existing.attemptId; this.seed(existing, ref, snapshot); }
		if (passive && (existing || this.openings.has(ref.url))) { return; }
		const opening = {}; this.openings.set(ref.url, opening);
		try {
			const version = existing ? ++existing.presentationVersion : undefined;
			const layout = !passive && sourceUri && this.preparePresentation ? await this.preparePresentation(sourceUri, readPresentation(presentation)).catch(() => undefined) : undefined;
			const recordLayoutId = passive ? await passive.catch(() => '') : undefined;
			if (this.disposed || this.openings.get(ref.url) !== opening || this.panels.get(ref.url) !== existing || existing?.closed || existing && existing.presentationVersion !== version) { return; }
			if (existing) { existing.present(layout); return; }
			if (!this.adapters.some(item => item.site === ref.problem.site)) { throw new Error(vscode.l10n.t('This site is not available yet.')); }
			const initialState = resultState(snapshot);
			const view = this.create({ kind: 'record', labels: labels(), record: ref, ...initialState, sourceName: this.sourceName(sourceUri, ref.problem.nativeId) }, sourceUri, scope, layout, recordLayoutId);
			view.attemptId = attemptId;
			this.panels.set(ref.url, view);
			if (initialState.tracking) { void view.track(); }
		} finally { if (this.openings.get(ref.url) === opening) { this.openings.delete(ref.url); } }
	}
	private seed(view: RecordView, ref: RecordRef, snapshot?: RecordSnapshot): void {
		const result = resultState(snapshot);
		if (!result.tracking) { view.stop(); }
		view.update({ record: ref, ...result });
		if (result.tracking) { void view.track(); }
	}
	beginEvaluation(value: SubmissionEvaluation, sourceUri: string, scope?: IBeaconCollectionScope, presentation?: RecordPresentation) {
		const view = this.create({ kind: 'record', labels: labels(), submission: value, sourceName: this.sourceName(sourceUri, value.problem.nativeId), tracking: true }, sourceUri, scope, undefined, presentation?.recordLayout ?? '');
		view.attemptId = value.attemptId;
		let settled = false;
		const adopt = (input: RecordRef, initial?: RecordSnapshot) => {
			const ref = validateRecordRef(input);
			const snapshot = initial === undefined ? undefined : validateRecordForRef(ref, initial);
			if (ref.problem.url !== value.problem.url || ref.problem.site !== value.problem.site || ref.problem.nativeId !== value.problem.nativeId) { throw new Error('oj-connect-record-mismatch'); }
			if (view.closed) { void this.release(ref).catch(() => undefined); return; }
			view.retry = undefined;
			this.panels.set(ref.url, view);
			this.seed(view, ref, snapshot);
		};
		return {
			update: (next: SubmissionEvaluation) => {
				if (!settled && !view.closed && next.problem.url === value.problem.url && next.problem.site === value.problem.site && next.problem.nativeId === value.problem.nativeId) {
					if (next.attemptId) { view.attemptId = next.attemptId; }
					view.update({ submission: next });
				}
			},
			finish: (outcome?: SubmissionOutcome) => {
				if (settled) { return false; } settled = true;
				if (outcome?.kind === 'not-sent') {
					view.closed = true; view.stop(); this.views.delete(view); view.panel?.dispose();
					return false;
				}
				// This preview owns result presentation, including closure during later async cleanup.
				if (outcome?.kind === 'record') { view.attemptId = outcome.observed?.attemptId ?? view.attemptId; adopt(outcome.record, outcome.observed?.snapshot); return false; }
				if (view.closed) { return false; }
				if (outcome?.kind === 'unconfirmed') {
					view.attemptId = outcome.attemptId;
					view.retry = this.queryPending?.(outcome, sourceUri, adopt, () => !view.closed, scope, layout => {
						if (!view.closed) { view.presentationVersion++; view.present(layout); }
					}, message => { view.retry = undefined; view.update({ tracking: false, message }); });
					const site = outcome.problem.site;
					const message = site === 'lanqiao' || site === 'nowcoder' || site === 'luogu'
						? userError(site + '-receipt-unconfirmed')
						: vscode.l10n.t('The submission receipt is still unconfirmed. Use the notification to continue querying; no code will be resent.');
					view.update({ tracking: false, message });
				} else {
					view.update({ tracking: false, message: outcome ? userError(outcome.reason) : vscode.l10n.t('No confirmed submission result is available.') });
				}
				return false;
			}
		};
	}
	private sourceName(sourceUri: string, fallback: string): string { return sourceUri ? path.basename(vscode.Uri.parse(sourceUri).fsPath) : fallback; }
	private create(state: PanelState, sourceUri: string, scope?: IBeaconCollectionScope, layout?: SourceLayout, recordLayout?: string | Promise<string>): RecordView {
		let active: AbortController | undefined, generation = 0;
		const stop = () => { generation++; active?.abort(); active = undefined; };
		const update = (value: Partial<PanelState>) => { if (!view.closed) { Object.assign(state, value); view.panel?.update(value); } };
		const track = async () => {
			const ref = state.record;
			if (!ref || view.closed) { return; }
			const adapter = this.adapters.find(item => item.site === ref.problem.site)!;
			stop(); const controller = new AbortController(); active = controller;
			const current = generation;
			if (!state.tracking || state.message) { update({ tracking: true, message: undefined }); }
			let evidence: RecordCapture | undefined;
			try { evidence = this.capture?.(ref, sourceUri, scope, view.attemptId); }
			catch { console.warn('[OJ Connect] record observation unavailable'); }
			try {
				await new RecordController((record, signal) => adapter.readRecord(record, signal), { intervalMs: ref.problem.site === 'luogu' ? 0 : undefined }).track(ref, snapshot => {
					if (active !== controller || controller.signal.aborted) { return; }
					try { evidence?.accept(snapshot); }
					catch { console.warn('[OJ Connect] record observation failed'); }
					update(resultState(snapshot));
				}, controller.signal);
			}
			catch (error) {
				if (active === controller && !controller.signal.aborted) {
					const options = { queryLabel: siteNames()[ref.problem.site] + ' #' + ref.id, current: () => !view.closed && !active && generation === current };
					if (ref.problem.site === 'lanqiao') {
						const reason = lanqiaoRecovery(error, true);
						update({ tracking: false, message: userError(reason) });
						void notifyError(reason, { ...options, submissionPage: ref });
					} else {
						update({ tracking: false, message: vscode.l10n.t('Could not update this record: {0} Use the notification to continue querying; no code will be resent.', userError(error)) });
						const openBrowser = ref.problem.site === 'codeforces' && isCodeforcesAccessError(error) ? () => this.openLink(ref.url) : undefined;
						void notifyError(error, { ...options, level: 'warning', query, openBrowser });
					}
				}
			}
			finally {
				if (active === controller) { active = undefined; }
				try { void evidence?.finish().catch(() => { console.warn('[OJ Connect] record observation cleanup failed'); }); }
				catch { console.warn('[OJ Connect] record observation cleanup failed'); }
			}
		};
		const view: RecordView = { stop, track, update, present: value => { if (!view.closed) { if (view.panel) { view.panel.reveal(value?.readingColumn); } else { mount(value); } } }, presentationVersion: 0, closed: this.disposed };
		const query = async () => {
			if (view.closed) { return; }
			const version = ++view.presentationVersion;
			const layout = this.preparePresentation ? await this.preparePresentation(sourceUri).catch(() => undefined) : undefined;
			if (view.closed || view.presentationVersion !== version) { return; }
			if (layout) { view.present(layout); }
			if (view.retry) { await view.retry(); } else { await track(); }
		};
		const mount = (layout?: SourceLayout, recordLayoutId?: string) => {
			if (view.closed || this.disposed) { return; }
			const panel = new Panel(this.context, state, async value => {
				if (value.action === 'continueQuery') {
					await query();
				}
				else if (value.action === 'openLink') { await this.openLink(value.url); }
				else if (value.action === 'viewSource' && state.snapshot?.source !== undefined) {
					const snapshot = state.snapshot;
					const document = await vscode.workspace.openTextDocument({ content: snapshot.source, language: /C\+\+/.test(snapshot.language ?? '') ? 'cpp' : 'c' });
					await vscode.window.showTextDocument(document, { preview: false });
				}
			}, () => {
				view.closed = true; stop(); this.views.delete(view);
				if (state.record) { if (this.panels.get(state.record.url) === view) { this.panels.delete(state.record.url); } void this.release(state.record).catch(() => undefined); }
			}, layout?.readingColumn, recordLayoutId);
			view.panel = panel;
		};
		this.views.add(view);
		if (typeof recordLayout === 'object') {
			const version = view.presentationVersion;
			const present = (id: string) => { if (!view.closed && view.presentationVersion === version) { mount(undefined, id); } };
			void recordLayout.then(present, () => present(''));
		} else { mount(layout, recordLayout); }
		return view;
	}
	dispose(): void { this.disposed = true; for (const view of this.views) { view.closed = true; view.stop(); view.panel?.dispose(); } this.views.clear(); this.panels.clear(); this.openings.clear(); }
}
