/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as path from 'path';
import { type ProblemDocument, type ProblemRef, type LanguageOption, type LanguageCatalogue, type SiteId, validateProblem } from '../domain';
import { Panel, labels } from './webview';
import { defaultLanguage, type OjPreferences } from '../preferences';
import { compilerCatalogue, resolveCompiler, symbolicCompiler } from '../compilerCatalogue';
import { selectStatement } from '../statementLanguages';
import type { StatementRead, StatementLanguage, StatementContent, StatementTranslationPhase } from 'becoder-oj-connect';
import { readPresentation, type ImportPresentation, type SourceLayout } from '../presentation';

export interface ProblemActions {
	preparePresentation?(sourceUri: string, presentation: ImportPresentation): Promise<SourceLayout>;
	preferredLanguage(site: SiteId, family: 'c' | 'cpp'): string | undefined;
	selectLanguage(site: SiteId, family: 'c' | 'cpp', languageId: string): void | Promise<void>;
	resolveSource(document: ProblemDocument, assertCurrent: () => void): Promise<vscode.TextDocument>;
	submit(resolveSource: () => Promise<vscode.TextDocument | undefined>, document: ProblemDocument): Promise<void>;
	importCph(document: ProblemDocument, assertCurrent: () => void): Promise<SourceLayout | void>;
	openLink(url: string): Promise<void>;
	loadLanguages?(problem: ProblemRef, signal: AbortSignal): Promise<LanguageCatalogue>;
	mergeStatement?(document: StatementContent): Promise<StatementContent>;
	translateStatement?(source: StatementRead, target: StatementLanguage, signal: AbortSignal, progress: (completed: number, total: number, phase?: StatementTranslationPhase) => void): Promise<StatementContent>;
	retryTranslation?(ref: ProblemRef, target: StatementLanguage, signal: AbortSignal): Promise<void>;
}
interface ProblemPanelEntry {
	panel: Panel;
	family: 'c' | 'cpp';
	revision: object;
	languageRead?: AbortController;
	translation?: AbortController;
	localeSelection?: object;
}
function sameLanguages(current: readonly LanguageOption[] | undefined, next: readonly LanguageOption[]): boolean {
	return current?.length === next.length && current.every((item, index) => item.id === next[index].id && item.family === next[index].family && item.label === next[index].label);
}

export class ProblemPanel implements vscode.Disposable {
	private readonly panels = new Map<string, ProblemPanelEntry>();
	private disposed = false;
	constructor(private readonly context: vscode.ExtensionContext, private readonly actions: ProblemActions, private readonly preferences?: OjPreferences) { }
	async captureProblemSelection(captureId: string, includeStatement = false) {
		if (this.disposed || !captureId || typeof captureId !== 'string') { return undefined; }
		const active = [...this.panels.values()].filter(({ panel }) => panel.isActiveProblem);
		if (active.length !== 1) { return undefined; }
		const [entry] = active, { panel, revision } = entry;
		const key = panel.state.problem!.ref.url;
		const selected = await panel.captureProblemSelection(captureId, includeStatement);
		if (!selected) { return undefined; }
		const isCurrent = () => !this.disposed && this.panels.get(key) === entry && entry.revision === revision && selected.isCurrent();
		return isCurrent() ? { ...selected, isCurrent } : undefined;
	}
	captureRequest(problem?: ProblemRef): (target?: ProblemRef) => boolean {
		const panels = new Map(this.panels);
		return (target = problem) => {
			if (!target) { return !this.disposed; }
			const entry = panels.get(target.url);
			return !this.disposed && (!entry || this.panels.get(target.url) === entry);
		};
	}
	async open(input: ProblemDocument, sourceUri: string, source: vscode.TextDocument, isCurrent: () => boolean = () => true, suppliedPresentation?: ImportPresentation): Promise<void> {
		if (!isCurrent()) { return; }
		// Browser imports use Node file URLs; editor bindings use VS Code's URI encoding.
		sourceUri = vscode.Uri.parse(sourceUri).toString();
		const presentation = readPresentation(suppliedPresentation);
		let document = validateProblem(input);
		const panelCurrent = this.captureRequest(document.ref);
		const previous = this.panels.get(document.ref.url);
		if (previous) { previous.revision = {}; }
		const current = () => isCurrent() && panelCurrent();
		if (this.actions.mergeStatement) { try { document = validateProblem({ ...document, ...await this.actions.mergeStatement(document) }); } catch { /* Fresh official content remains usable after cache failure. */ } }
		if (!current()) { return; }
		const key = document.ref.url;
		const family = source.languageId === 'c' ? 'c' : 'cpp';
		const usingCompilerCatalogue = !document.languages?.length && compilerCatalogue(document.ref.site).length > 0;
		const languages = (usingCompilerCatalogue ? compilerCatalogue(document.ref.site) : document.languages ?? []).filter(option => option.family === family);
		if (source.uri.toString() !== sourceUri) { throw new Error(vscode.l10n.t('The original source is unavailable. Reopen the problem from the source editor.')); }
		const languageId = this.catalogueSelection(document.ref, family, languages, usingCompilerCatalogue);
		const layout = await this.actions.preparePresentation?.(sourceUri, presentation);
		if (!current()) { return; }
		const existing = this.panels.get(key);
		if (existing) {
			existing.revision = {};
			existing.family = family;
			const oldLocale = existing.panel.state.locale;
			const invalidated = existing.panel.state.problem?.bodies.some(body => body.locale === oldLocale && body.origin === 'translation') && !document.bodies.some(body => body.locale === oldLocale);
			existing.localeSelection = undefined;
			existing.translation?.abort(); existing.translation = undefined;
			this.cancelLanguageRead(existing);
			existing.panel.update({ problem: document, sourceName: path.basename(source.uri.fsPath), locale: this.statementLocale(document, existing.panel.state.locale), translation: undefined, languages, languageId, languagesLoading: false, usingCompilerCatalogue });
			this.loadLanguages(key, existing);
			if (invalidated) { void vscode.window.showInformationMessage(vscode.l10n.t('The original statement changed. Select the missing language to translate again.')); }
			existing.panel.reveal(layout?.readingColumn); return;
		}
		const locale = this.statementLocale(document);
		const panel = new Panel(this.context, { kind: 'problem', labels: labels(), problem: document, languages, languageId, usingCompilerCatalogue, sourceName: path.basename(vscode.Uri.parse(sourceUri).fsPath), locale }, async value => {
			const document = panel.state.problem!;
			const entry = this.panels.get(key), revision = entry?.revision;
			const isCurrent = () => !this.disposed && !!entry && this.panels.get(key) === entry && entry.panel === panel && entry.revision === revision;
			switch (value.action) {
				case 'selectLocale':
				case 'retranslate': {
					const target = value.action === 'selectLocale' ? value.locale : panel.state.locale;
					if (target !== 'zh-CN' && target !== 'en') { break; }
					const currentBody = document.bodies.find(body => body.locale === target);
					if (value.action === 'retranslate' && currentBody?.origin !== 'translation') { break; }
					if (value.action === 'selectLocale' && currentBody) {
						const entry = this.panels.get(key), selection = {};
						if (!entry) { break; }
						entry.localeSelection = selection; entry.translation?.abort();
						if (document.ref.site === 'atcoder') { await this.preferences?.selectStatementLocale(target); }
						if (this.panels.get(key) === entry && entry.localeSelection === selection && panel.state.problem!.bodies.some(body => body.locale === target)) { panel.update({ locale: target }); }
					} else {
						const entry = this.panels.get(key);
						if (entry?.translation) { throw new Error('statement-translation-busy'); }
						const body = document.bodies.find(body => body.origin !== 'translation' && (body.locale === 'en' || body.locale === 'zh-CN'));
						const sourceStatement = body && selectStatement(document, body.locale as StatementLanguage);
						if (!entry || !sourceStatement || !this.actions.translateStatement) { throw new Error('translation-model-unavailable'); }
						entry.localeSelection = undefined;
						const request = new AbortController(); entry.translation = request;
						const current = () => this.panels.get(key) === entry && entry.translation === request && !request.signal.aborted;
						panel.update({ translation: { target, completed: 0, total: 0, phase: 'waiting' } });
						try {
							const translated = await this.actions.translateStatement(sourceStatement, target, request.signal, (completed, total, phase) => { if (current()) { panel.update({ translation: { target, completed, total, phase } }); } });
							if (current()) {
								panel.update({ problem: validateProblem({ ...panel.state.problem!, ...translated }), locale: target });
								if (document.ref.site === 'atcoder') {
									try { await this.preferences?.selectStatementLocale(target); }
									catch { if (current()) { void vscode.window.showWarningMessage(vscode.l10n.t('The translation was saved, but the preferred statement language could not be saved. The current language is retained.')); } }
								}
							}
						} catch (error) { if (!request.signal.aborted) { throw error; } }
						finally { if (entry.translation === request) { entry.translation = undefined; panel.update({ translation: undefined }); } }
					}
					break;
				}
				case 'retryTranslation': {
					const entry = this.panels.get(key), translation = panel.state.translation;
					if (entry?.translation && !entry.translation.signal.aborted && translation?.phase === 'retry' && this.actions.retryTranslation) {
						const request = entry.translation, waiting = { ...translation, phase: 'waiting' as const };
						panel.update({ translation: waiting });
						try { await this.actions.retryTranslation(document.ref, translation.target, request.signal); }
						catch (error) {
							if (this.panels.get(key) === entry && entry.translation === request && !request.signal.aborted && panel.state.translation === waiting) { panel.update({ translation }); }
							throw error;
						}
					}
					break;
				}
				case 'cancelTranslation': this.panels.get(key)?.translation?.abort(); panel.update({ translation: undefined }); break;
				case 'selectLanguage': await this.updateLanguage(document.ref, panel.state.languages ?? [], value.languageId); break;
				case 'submit': {
					await this.actions.submit(async () => {
						let source: vscode.TextDocument;
						try {
							source = await this.actions.resolveSource(document, () => { if (!isCurrent()) { throw new DOMException('Submission cancelled.', 'AbortError'); } });
						} catch (error) {
							if (!isCurrent() && error instanceof DOMException && error.name === 'AbortError') { return undefined; }
							throw error;
						}
						if (!isCurrent()) { return undefined; }
						this.setSource(key, source);
						return source;
					}, document);
					break;
				}
				case 'importCph': {
					const layout = await this.actions.importCph(document, () => { if (!isCurrent()) { throw new DOMException('Import cancelled.', 'AbortError'); } });
					if (layout && isCurrent()) { panel.reveal(layout.readingColumn); }
					break;
				}
				case 'openLink': await this.actions.openLink(value.url); break;
			}
		}, () => {
			const entry = this.panels.get(key);
			if (entry?.panel === panel) { entry.translation?.abort(); this.cancelLanguageRead(entry); this.panels.delete(key); }
		}, layout?.readingColumn);
		const entry: ProblemPanelEntry = { panel, family, revision: {} };
		this.panels.set(key, entry);
		this.loadLanguages(key, entry);
	}
	private setSource(key: string, source: vscode.TextDocument): void {
		const entry = this.panels.get(key);
		if (!entry) { return; }
		const family = source.languageId === 'c' ? 'c' : 'cpp';
		const sourceName = path.basename(source.uri.fsPath);
		if (entry.family === family && entry.panel.state.sourceName === sourceName) { return; }
		entry.family = family;
		const document = entry.panel.state.problem!;
		const catalogue = entry.panel.state.usingCompilerCatalogue;
		const languages = (catalogue ? compilerCatalogue(document.ref.site) : document.languages ?? []).filter(option => option.family === entry.family);
		const languageId = this.catalogueSelection(document.ref, entry.family, languages, !!catalogue);
		entry.panel.update({ sourceName, languages, languageId });
	}
	private statementLocale(document: ProblemDocument, current?: string): string | undefined {
		const available = document.bodies.map(body => body.locale);
		if (document.ref.site === 'atcoder') { return this.preferences?.statementLocale(available) ?? available.find(value => value === 'en') ?? available[0]; }
		return current && available.includes(current) ? current : available.find(locale => locale.toLowerCase().startsWith(vscode.env.language.toLowerCase().split('-')[0])) ?? available[0];
	}
	private cancelLanguageRead(entry: ProblemPanelEntry): void {
		const request = entry.languageRead; entry.languageRead = undefined; request?.abort();
	}
	private loadLanguages(key: string, entry: ProblemPanelEntry, force = false): void {
		const problem = entry.panel.state.problem!;
		if (!this.actions.loadLanguages || (!force && problem.languages?.length) || (problem.ref.site !== 'atcoder' && problem.ref.site !== 'codeforces' && problem.ref.site !== 'lanqiao')) { return; }
		const request = new AbortController(); entry.languageRead = request;
		entry.panel.update({ languagesLoading: true });
		const current = () => this.panels.get(key) === entry && entry.languageRead === request && !request.signal.aborted;
		void (async () => {
			let catalogue: LanguageCatalogue;
			try { catalogue = await this.actions.loadLanguages!(problem.ref, request.signal); }
			catch { catalogue = { languages: [], languageError: 'unavailable' }; }
			if (!current()) { return; }
			entry.languageRead = undefined;
			const family = entry.family;
			const usingCompilerCatalogue = !!catalogue.languageError && catalogue.languages.length === 0;
			const languages = (usingCompilerCatalogue ? compilerCatalogue(problem.ref.site) : catalogue.languages).filter(option => option.family === family);
			const languageId = this.catalogueSelection(problem.ref, family, languages, usingCompilerCatalogue);
			entry.panel.update({ problem: { ...entry.panel.state.problem!, languages: catalogue.languages, languageError: catalogue.languageError }, languages, languageId, languagesLoading: false, usingCompilerCatalogue });
		})();
	}
	private catalogueSelection(problem: ProblemRef, family: 'c' | 'cpp', options: readonly LanguageOption[], usingCompilerCatalogue: boolean): string | undefined {
		const saved = this.actions.preferredLanguage(problem.site, family);
		const resolved = usingCompilerCatalogue ? options.find(option => option.id === saved)?.id : resolveCompiler(problem.site, family, saved, options);
		if (!usingCompilerCatalogue && saved && symbolicCompiler(problem.site, family, saved) && resolved) {
			void Promise.resolve(this.actions.selectLanguage(problem.site, family, resolved)).catch(error => { console.warn('[OJ Connect] Could not store the verified compiler choice', error); });
		}
		return resolved ?? (saved === undefined && !this.preferences?.hasLanguagePreference(problem.site, family) ? defaultLanguage(options, family, problem.site)?.id : undefined);
	}
	refreshLanguages(site: SiteId): void {
		for (const [key, entry] of this.panels) {
			if (entry.panel.state.problem?.ref.site !== site) { continue; }
			this.cancelLanguageRead(entry);
			this.loadLanguages(key, entry, true);
		}
	}
	updateLanguages(problem: ProblemRef, languages: readonly LanguageOption[]): void {
		for (const entry of this.panels.values()) {
			const { panel, family } = entry;
			if (panel.state.problem?.ref.url !== problem.url) { continue; }
			this.cancelLanguageRead(entry);
			const options = languages.filter(option => option.family === family);
			const languageId = this.catalogueSelection(problem, family, options, false);
			const state = panel.state;
			if (!state.languagesLoading && !state.usingCompilerCatalogue && !state.problem?.languageError && state.languageId === languageId
				&& sameLanguages(state.problem?.languages, languages) && sameLanguages(state.languages, options)) { continue; }
			panel.update({ problem: { ...panel.state.problem, languages, languageError: undefined }, languages: options, languageId, languagesLoading: false, usingCompilerCatalogue: false });
		}
	}
	async updateLanguage(problem: ProblemRef, languages: readonly LanguageOption[], languageId: string): Promise<void> {
		const selected = languages.find(option => option.id === languageId);
		if (!selected) { return; }
		const panels = [...this.panels].map(([key, entry]) => ({ key, entry, document: entry.panel.state.problem, languages: entry.panel.state.languages }));
		await this.actions.selectLanguage(problem.site, selected.family, languageId);
		for (const current of panels) {
			const { panel, family } = current.entry;
			if (this.panels.get(current.key) !== current.entry || panel.state.problem !== current.document || panel.state.languages !== current.languages) { continue; }
			if (panel.state.problem?.ref.site !== problem.site || family !== selected.family) { continue; }
			const options = panel.state.problem.ref.url === problem.url ? languages : panel.state.languages ?? [];
			if (panel.state.languageId === languageId && sameLanguages(panel.state.languages, options)) { continue; }
			if (options.some(option => option.id === languageId)) { panel.update({ languages: options, languageId }); }
		}
	}
	refreshPreferences(statementLanguageChanged = false): void {
		for (const { panel, family } of this.panels.values()) {
			const problem = panel.state.problem!;
			const saved = this.actions.preferredLanguage(problem.ref.site, family);
			const languageId = panel.state.languages?.find(option => option.id === saved)?.id ?? (saved === undefined && !this.preferences?.hasLanguagePreference(problem.ref.site, family) ? defaultLanguage(panel.state.languages ?? [], family, problem.ref.site)?.id : undefined);
			const locale = statementLanguageChanged && problem.ref.site === 'atcoder' ? this.preferences?.statementLocale(problem.bodies.map(body => body.locale)) : panel.state.locale;
			if (languageId !== panel.state.languageId || locale !== panel.state.locale) { panel.update({ languageId, locale }); }
		}
	}
	dispose(): void { this.disposed = true; for (const value of this.panels.values()) { value.panel.dispose(); } this.panels.clear(); }
}
