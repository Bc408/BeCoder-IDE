/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ProblemRef, StatementContent, StatementLanguage, StatementRead, StatementTranslationPhase, StatementTranslationTicket, StatementVersion } from 'becoder-oj-connect';

interface TranslationPublicationDiagnostic { ticketId: string; stage: 'acquired' | 'published' | 'failed'; elapsedMs: number }

export class StatementCacheClient {
	constructor(private readonly execute: (operation: string, input: object) => Promise<unknown>, private readonly generate: (ticket: StatementTranslationTicket, signal: AbortSignal, progress: (completed: number, total: number, phase?: StatementTranslationPhase) => void) => Promise<StatementVersion>, private readonly diagnostic?: (value: TranslationPublicationDiagnostic) => void) { }
	read(ref: ProblemRef, language: StatementLanguage): Promise<StatementRead | undefined> { return this.execute('read', { ref, language }) as Promise<StatementRead | undefined>; }
	publishAcquired(document: StatementContent): Promise<StatementContent> { return this.execute('publishAcquired', { document }) as Promise<StatementContent>; }
	async merge(input: StatementContent): Promise<StatementContent> {
		return await this.execute('merge', { document: input }) as StatementContent;
	}
	async translate(source: StatementRead, target: StatementLanguage, signal: AbortSignal, progress: (completed: number, total: number, phase?: StatementTranslationPhase) => void): Promise<StatementContent> {
		signal.throwIfAborted();
		const started = performance.now();
		const ticket = await this.execute('acquireTranslation', { source, target }) as StatementTranslationTicket;
		const diagnostic = (stage: TranslationPublicationDiagnostic['stage']) => { try { this.diagnostic?.({ ticketId: ticket.id, stage, elapsedMs: Math.round(performance.now() - started) }); } catch { /* Diagnostics cannot fail a translation. */ } };
		diagnostic('acquired');
		const release = () => this.execute('releaseTranslation', { ticketId: ticket.id });
		const abort = () => { void release().catch(() => { }); };
		signal.addEventListener('abort', abort, { once: true });
		try {
			let completed = 0, total = 0;
			signal.throwIfAborted(); const version = await this.generate(ticket, signal, (done, count, phase) => { completed = done; total = count; progress(done, count, phase); }); signal.throwIfAborted();
			progress(completed, total, 'saving');
			try { const result = await this.execute('publishTranslation', { ticketId: ticket.id, version }) as StatementContent; diagnostic('published'); return result; }
			catch (error) {
				if (error instanceof Error && ['statement-source-changed', 'statement-translation-owner', 'statement-cache-publication-uncertain'].includes(error.message)) { throw error; }
				throw new Error('statement-cache-save-failed', { cause: error });
			}
		} catch (error) { diagnostic('failed'); throw error; }
		finally { signal.removeEventListener('abort', abort); await release().catch(() => { }); }
	}
}
