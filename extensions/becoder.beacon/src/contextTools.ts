/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import * as fs from 'fs/promises';
import { fileURLToPath } from 'url';
import path from 'path';
import type { IBeaconContext, IBeaconPageRead } from '../../../src/vs/platform/beacon/common/beaconContextTypes';
import type { IBeaconRecordByKind, BeaconRecordKind, IBeaconCurrentCodeFile } from 'becoder-beacon';
import type { ProblemRef, ProblemDocument, StatementRead, StatementLanguage } from 'becoder-oj-connect';
import type { BeaconContextClient, BeaconPage } from './context';
import { isProtectedFilePath } from './fileTools';
import { contextToolNames, contextInputValid, type BeaconContextToolName, type BeaconToolInputs } from './contextToolContract';
import type { BeCoderInfoReader } from './productInfo';
import { availableVerdict, codeHash, projectRecord, recordDirectory } from './recordProjection';
import { checkRunRecordSize } from '../../../src/vs/platform/beacon/common/beaconRunRecord';
import { redactContext, redactValues } from './contextRedaction';
export { redactContext, redactValues } from './contextRedaction';

export interface ContextSource { kind: 'page' | 'runtime'; id: string; origin?: string; version?: string; pageNumber?: number; revision?: number; producer?: 'runner' | 'cph' | 'notebook'; capturedAt: number; contentSha256: string; sourceSha256?: string; partial?: boolean; representation: string }
export interface ContextOutput { ok?: boolean; contents?: string; error?: string | { code: string; message: string }; source?: ContextSource; [key: string]: unknown }
export interface ContextAccess {
	execute(name: BeaconContextToolName, input: Record<string, unknown>, signal: AbortSignal): Promise<ContextOutput>;
	describe(signal: AbortSignal): Promise<string>;
	readonly names?: readonly BeaconContextToolName[];
	compactionView?(): ContextAccess | undefined;
	fixedRecordIds?(): Readonly<Partial<Record<'readProblemRecord' | 'readRunRecord' | 'readVerdictRecord', readonly string[]>>>;
}
export interface ContextToolOptions {
	readBeCoderInfo?: BeCoderInfoReader;
	authorizeLocal?: (path: string, signal: AbortSignal) => Promise<string>;
	resolveProblemId?: (oj: BeaconToolInputs['fetchProblem']['oj'], problemId: string) => Promise<ProblemRef>;
	readProblem?: (ref: ProblemRef, signal: AbortSignal, options?: { family?: 'c' | 'cpp' }) => Promise<ProblemDocument>;
	readCachedProblem?: (ref: ProblemRef, language: StatementLanguage, signal: AbortSignal) => Promise<StatementRead | undefined>;
}

const recordKinds: Partial<Record<BeaconContextToolName, BeaconRecordKind>> = { readProblemRecord: 'problem', readRunRecord: 'run', readVerdictRecord: 'verdict' };

/** Exact owner codes only; arbitrary exception prose is never a classifier. */
function sourceFailure(error: unknown): ContextOutput {
	const code = error instanceof Error ? error.message : '';
	const messages: Record<string, string> = {
		'beacon-context-changed': 'The workspace, mode or conversation changed during this request. This read is no longer valid.',
		'beacon-conversation-owner': 'This request does not belong to the current conversation.',
		'beacon-notebook-content-owner': 'This document has no available supported loaded Notebook content representation.',
		'beacon-code-unavailable': 'No readable displayed code is available for this call.',
		'beacon-page-closed': 'This page is closed. Its contents were not read.',
		'beacon-page-changed': 'The page changed during reading. Read its current version if needed.',
		'beacon-page-provider-unavailable': 'The open page has no available content provider.',
		'beacon-page-not-ready': 'The open page is not ready to be read.',
		'beacon-protected-page': 'This page is outside the permitted reading scope.',
		'beacon-workspace-unavailable': 'No usable Beacon workspace is available for this source.',
		'beacon-record-not-found': 'The requested record is not available.',
		'beacon-record-evicted': 'The requested record has been evicted from the recent queue.',
		'beacon-material-missing': 'The requested material is not available.',
		'beacon-page-timeout': 'The page read timed out.',
		'beacon-page-too-large': 'The page exceeds the reading capacity.',
		'beacon-context-budget': 'The reading budget for this answer has been reached.',
		'beacon-invalid-context-input': 'The requested context parameters are invalid.',
		'beacon-verdict-source-mismatch': 'The recorded submission source did not match; this verdict is unavailable.',
		'notebook-content-unavailable': 'The loaded Notebook content is unavailable.',
		'notebook-execution-part-unavailable': 'Notebook execution results must be read from retained run records.',
		'beacon-persisted-evidence-required': 'This source is available only through its retained activity records.',
		'oj-connect-invalid-problem': 'The OJ or canonical problem ID is invalid.',
		'oj-connect-invalid-host-response': 'OJ Connect returned an unreadable statement response.',
		'atcoder-login-required': 'Reading this AtCoder problem requires the user to sign in on the website.',
		'nowcoder-login-required': 'Reading this Nowcoder problem requires the user to sign in on the website.',
		'lanqiao-login-required': 'Reading this Lanqiao problem requires the user to sign in on the website.',
		'codeforces-login-required': 'Reading this Codeforces problem requires the user to sign in on the website.',
		'codeforces-request-timeout': 'The Codeforces problem request timed out.',
		'oj-statement-target': 'The canonical problem target is invalid.',
		'oj-statement-timeout': 'The official problem statement request timed out.',
		'oj-statement-parse-timeout': 'The official problem statement parser timed out.',
		'oj-statement-request-failed': 'The official problem statement request failed.',
		'oj-statement-response-body-read': 'The official problem response body could not be read.',
		'oj-statement-response-type': 'The official problem response has an unsupported content type.',
		'oj-statement-response-unavailable': 'The official problem response is unavailable.',
		'oj-statement-redirect-unavailable': 'The official problem request was redirected to an unavailable target.',
		'oj-connect-response-too-large': 'The official problem response exceeds the reading capacity.'
	};
	if (code === 'beacon-run-record-too-large') { return failure('too_large', 'This run record exceeds 32 KB and cannot be read. Other records remain available.'); }
	return Object.hasOwn(messages, code) ? failure(code, messages[code]) : failure('read_failed', 'The requested source could not be read. Do not infer its contents.');
}
const failure = (code: string, message: string): ContextOutput => ({ error: { code, message } });

export class ContextTools implements ContextAccess {
	private readonly fixed = new Map<string, IBeaconRecordByKind[BeaconRecordKind]>();
	private readonly pending = new Map<string, Promise<IBeaconRecordByKind[BeaconRecordKind]>>();
	private compacting = false;
	private initialProtectedRoots: Promise<string[] | undefined>;
	private observedProtectedRoots = new Set<string>();
	constructor(private readonly client: BeaconContextClient, private readonly scope: IBeaconContext, private readonly protectedRoots: string[] = [], private readonly options: ContextToolOptions = {}) {
		this.initialProtectedRoots = Promise.all(protectedRoots.map(root => this.metadataPath(root))).catch(() => undefined);
	}
	get names(): readonly BeaconContextToolName[] {
		if (this.compacting) { return contextToolNames.filter(name => Object.hasOwn(this.fixedRecordIds(), name)); }
		return contextToolNames.filter(name => name === 'readBeCoderInfo' ? !!this.options.readBeCoderInfo : !recordKinds[name] || this.scope.usable && this.scope.mode !== 'blackout');
	}
	compactionView(): ContextAccess {
		const view = new ContextTools(this.client, this.scope, this.protectedRoots, this.options); view.compacting = true;
		view.initialProtectedRoots = this.initialProtectedRoots;
		view.observedProtectedRoots = this.observedProtectedRoots;
		for (const [key, value] of this.fixed) { view.fixed.set(key, structuredClone(value)); }
		return view;
	}
	fixedRecordIds(): Readonly<Partial<Record<'readProblemRecord' | 'readRunRecord' | 'readVerdictRecord', readonly string[]>>> {
		if (!this.compacting || !this.scope.usable || this.scope.mode === 'blackout') { return {}; }
		return Object.fromEntries(Object.entries(recordKinds).flatMap(([name, kind]) => {
			const ids = [...this.fixed.keys()].filter(key => key.startsWith(kind + ':')).map(key => key.slice(kind.length + 1));
			return ids.length ? [[name, ids]] : [];
		}));
	}
	private call<T>(operation: string, input: object, signal: AbortSignal): Promise<T> { return this.client.scopedCall(this.scope, operation, input, signal); }
	/** Resolve metadata identity without opening a file or requiring its dirty leaf to exist. */
	private async metadataPath(file: string): Promise<string> {
		let ancestor = file; const suffix: string[] = [];
		while (true) {
			try { await fs.lstat(ancestor); }
			catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || path.dirname(ancestor) === ancestor) { throw error; }
				suffix.unshift(path.basename(ancestor)); ancestor = path.dirname(ancestor); continue;
			}
			const canonical = await fs.realpath(ancestor);
			if (suffix.length && !(await fs.stat(canonical)).isDirectory()) { throw new Error('beacon-protected-page'); }
			return path.join(canonical, ...suffix);
		}
	}
	private async allowedMetadata(page: BeaconPage, signal: AbortSignal): Promise<boolean> {
		signal.throwIfAborted();
		if (['oj-problem', 'oj-record', 'unsupported'].includes(page.kind)) { return false; }
		if (page.uri?.startsWith('file:')) {
			try {
				const file = fileURLToPath(page.uri);
				const normalized = file.replace(/\\/g, '/').toLowerCase();
				if (normalized.split('/').includes('.beaconwork') || isProtectedFilePath(file) || this.protectedRoots.some(root => { const base = root.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase(); return normalized === base || normalized.startsWith(base + '/'); })) { return false; }
				const initial = await this.initialProtectedRoots;
				signal.throwIfAborted();
				if (!initial) { return false; }
				const roots = [...initial, ...await Promise.all(this.protectedRoots.map(root => this.metadataPath(root)))];
				for (const root of roots) { this.observedProtectedRoots.add(root); }
				const target = await this.metadataPath(file);
				signal.throwIfAborted();
				if ([...this.observedProtectedRoots].some(root => { const relative = path.relative(root, target); return !relative || relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative); })) { return false; }
				await this.call('checkPageAccess', { source: file }, signal);
			} catch (error) {
				signal.throwIfAborted();
				if (error instanceof Error && error.message === 'beacon-context-changed') { throw error; }
				return false;
			}
		}
		return true;
	}
	private async allowedPage(page: BeaconPage, signal: AbortSignal): Promise<boolean> { return page.kind !== 'notebook' && !(page.kind === 'text' && ['c', 'cpp'].includes(page.languageId ?? '')) && this.allowedMetadata(page, signal); }
	async describe(signal: AbortSignal): Promise<string> {
		const pages: BeaconPage[] = [];
		for (const page of await this.call<BeaconPage[]>('pages', {}, signal)) { if (await this.allowedMetadata(page, signal)) { pages.push(page); } }
		await this.call('context', {}, signal);
		return JSON.stringify(redactValues({ beaconMode: this.scope.mode, beaconWorkspace: this.scope.root ? { path: this.scope.root, activityCollectionEligible: this.scope.usable } : null, pages }));
	}
	async execute(name: BeaconContextToolName, input: Record<string, unknown>, signal: AbortSignal): Promise<ContextOutput> {
		signal.throwIfAborted();
		if (!contextToolNames.includes(name) || !contextInputValid(name, input)) { return failure('invalid_arguments', 'Use only the parameters declared for this tool.'); }
		if (!this.names.includes(name)) { return failure('unavailable', 'This source is unavailable in the current Beacon mode.'); }
		if (name === 'readBeCoderInfo') {
			try { return { ...await this.options.readBeCoderInfo!(input.topic as BeaconToolInputs['readBeCoderInfo']['topic'] ?? 'overview', signal) }; }
			catch { signal.throwIfAborted(); return failure('read_failed', 'The bundled BeCoder product information could not be read.'); }
		}
		try {
			const kind = recordKinds[name];
			if (kind) {
				if (!this.scope.usable || this.scope.mode === 'blackout') { return failure('unavailable', 'Persistent records are unavailable in this mode.'); }
				let selected: IBeaconRecordByKind[BeaconRecordKind] | undefined;
				if (input.id === undefined) {
					if (this.compacting) { return failure('unavailable', 'Compaction can read only records already fixed by ID.'); }
					const pathKey = (value: string) => path.win32.resolve(this.scope.root!, value).toLowerCase();
					if (input.filePath !== undefined && (/[\0<>"|?*]/.test(String(input.filePath)) || /^[a-z]+:\/\//i.test(String(input.filePath)))) { return failure('invalid_arguments', 'Use a recorded local file path.'); }
					const records = (await this.call<IBeaconRecordByKind[BeaconRecordKind][]>('listRecords', { kind }, signal))
						.filter(record => kind !== 'verdict' || availableVerdict(record as IBeaconRecordByKind['verdict']))
						.filter(record => input.filePath === undefined || (() => { const file = kind === 'run' ? (record as IBeaconRecordByKind['run']).program.filePath : (record as IBeaconRecordByKind['problem' | 'verdict']).filePath; return file !== null && pathKey(file) === pathKey(String(input.filePath)); })());
					if (!input.latest) { return { records: records.slice().reverse().map(record => redactValues(recordDirectory(kind, record))) }; }
					selected = records.at(-1);
					if (!selected) { return failure('not_found', 'No matching recent record is available.'); }
					input = { id: selected.id };
				}
				const key = `${kind}:${input.id}`;
				if (!this.fixed.has(key)) {
					if (this.compacting) { return failure('unavailable', 'Compaction can read only records already fixed in this answer.'); }
					let pending = this.pending.get(key);
					if (!pending) {
						pending = (selected ? Promise.resolve(selected) : this.call<IBeaconRecordByKind[BeaconRecordKind]>('readRecord', { kind, id: input.id }, signal)).then(record => { if (record?.id !== input.id) { throw new Error('beacon-record-not-found'); } if (kind === 'run') { checkRunRecordSize(record as IBeaconRecordByKind['run']); } if (kind === 'verdict' && !availableVerdict(record as IBeaconRecordByKind['verdict'])) { throw new Error('beacon-verdict-source-mismatch'); } this.fixed.set(key, structuredClone(record)); return record; }); this.pending.set(key, pending);
					}
					try { await pending; } finally { this.pending.delete(key); }
				}
				await this.call('context', {}, signal);
				return { record: redactValues(projectRecord(kind, this.fixed.get(key)!)) };
			}
			if (name === 'readCurrentCode') {
				if (this.compacting) { return failure('unavailable', 'Compaction cannot read live code.'); }
				const files = await this.call<IBeaconCurrentCodeFile[]>('visibleCurrentCode', {}, signal);
				return { files: redactValues(files.map(file => {
					const base = { fileName: file.fileName, filePath: file.filePath, isDirty: file.isDirty };
					if (file.kind !== 'notebook') { return { ...base, kind: 'code', code: file.code, codeHash: codeHash(file.code) }; }
					return { ...base, kind: 'notebook', cells: file.cells.map(cell => {
						const { cellNumber, kind, language, source, id, name, attachments } = cell;
						return { cellNumber, kind, language, source, ...(id === undefined ? {} : { id }), ...(kind === 'input' && name !== undefined ? { name } : {}), ...(attachments === undefined ? {} : { attachments }), ...(kind === 'code' && ['c', 'cpp'].includes(language) ? { codeHash: codeHash(source) } : {}) };
					}) };
				})) };
			}
			if (name === 'fetchProblem') {
				if (this.compacting || !this.options.resolveProblemId || !this.options.readProblem) { return failure('unavailable', 'Problem fetching is unavailable.'); }
				const request = input as unknown as BeaconToolInputs['fetchProblem'];
				const ref = await this.options.resolveProblemId(request.oj, request.problemId);
				const cached = await this.options.readCachedProblem?.(ref, request.language, signal);
				let document: ProblemDocument;
				if (cached) {
					if (cached.ref.site !== ref.site || cached.ref.nativeId !== ref.nativeId || cached.version.language !== request.language) { throw new Error('oj-connect-invalid-host-response'); }
					const { version, ...facts } = cached;
					document = { ...facts, title: version.title, bodies: [{ locale: version.language, title: version.title, origin: version.origin, sections: version.sections }] };
				} else { document = await this.options.readProblem(ref, signal); }
				signal.throwIfAborted(); await this.call('context', {}, signal);
				const body = document.bodies.find(body => body.locale === request.language);
				if (!body) { return { ...failure('statement_language_unavailable', 'The requested statement language is not provided. No translation was started.'), availableLanguages: document.bodies.filter(body => body.locale === 'zh-CN' || body.locale === 'en').map(body => body.locale) }; }
				return redactValues({ problem: { oj: request.oj, problemId: request.problemId }, language: request.language, origin: body.origin ?? 'site', document: { title: body.title ?? document.title, bodies: [body], samples: document.samples, limits: document.limits, interactive: document.interactive, ...(document.difficulty ? { difficulty: document.difficulty } : {}), ...(document.tags ? { tags: document.tags } : {}) } }) as ContextOutput;
			}
			if (name === 'readPage') {
				if (this.compacting) { return failure('unavailable', 'Compaction cannot read a new page.'); }
				const page = (await this.call<BeaconPage[]>('pages', {}, signal)).find(page => page.id === input.id);
				if (!page) { return failure('not_found', 'This page is no longer open.'); }
				if (!await this.allowedPage(page, signal)) { return failure('unavailable', 'Use the dedicated code, problem or record tool for this source.'); }
				if (page.reason) { throw new Error(page.reason); }
				if (page.kind === 'pdf' ? !input.pageNumber || !page.pageCount || Number(input.pageNumber) > page.pageCount : input.pageNumber !== undefined) { return failure('invalid_arguments', 'Use a valid physical PDF page number only for PDF pages.'); }
				const captured = await this.call<IBeaconPageRead>('page', { ...input, version: page.version }, signal);
				const current = (await this.call<BeaconPage[]>('pages', {}, signal)).find(value => value.id === page.id);
				if (!current) { return sourceFailure(new Error('beacon-page-closed')); }
				if (current.version !== page.version || current.uri !== page.uri || !await this.allowedPage(current, signal)) { return sourceFailure(new Error('beacon-page-changed')); }
				const source: ContextSource = { kind: 'page', id: page.id, origin: page.uri, version: page.version, ...(input.pageNumber ? { pageNumber: Number(input.pageNumber) } : {}), capturedAt: Date.now(), contentSha256: createHash('sha256').update(captured.contents).digest('hex'), representation: page.kind === 'pdf' ? 'PDF.js text extraction, no OCR' : 'authorized loaded page text' };
				return this.text(captured.contents, input, { ...page, ...(input.pageNumber ? { pageNumber: input.pageNumber } : {}), source });
			}
			return failure('invalid_arguments', 'Unknown context tool.');
		} catch (error) {
			signal.throwIfAborted();
			return sourceFailure(error);
		}
	}
	private text(raw: string, input: Record<string, unknown>, metadata: Record<string, unknown>): ContextOutput {
		const contents = redactContext(raw), characters = Array.from(contents), offset = Number(input.offset ?? 0), end = Math.min(characters.length, offset + Number(input.limit ?? 32768));
		return { ok: true, ...redactValues(metadata) as Record<string, unknown>, contents: characters.slice(offset, end).join(''), offsetUnit: 'character', redacted: raw !== contents, offset, totalCharacters: characters.length, truncated: offset > 0 || end < characters.length, ...(end < characters.length ? { nextOffset: end } : {}) };
	}
}
