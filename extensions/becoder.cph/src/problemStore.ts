/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import { ImportedProblem, parseImportedProblem, sourceProblemIdentity, hasKnownProblemIdentity, sampleProblem, CphSampleProblem } from './problem';
import { acquireWorkspaceLease } from './workspaceLease';
import type { SourceImportLease } from 'becoder-source';

export interface StoredProblem extends ImportedProblem {
	readonly localLimitDefaults?: readonly ('time' | 'memory')[];
	readonly customCheckerPath?: string;
	readonly srcPath: string;
	readonly tests: readonly { readonly id: number; readonly input: string; readonly output: string }[];
}

export interface ImportResult {
	readonly kind: 'created' | 'replaced' | 'kept';
	readonly problem: StoredProblem;
}

export interface ProblemSnapshot {
	readonly problem: StoredProblem;
	readonly revision: string;
	readonly metadataPath: string;
}

export type AssociationPhase = 'beforeCreate' | 'existing';
export type ExactRecord = { readonly kind: 'missing' } | { readonly kind: 'invalid' | 'unreadable' }
	| ({ readonly kind: 'valid' } & ProblemSnapshot);

export class ProblemStoreError extends Error {
	constructor(readonly code: 'busy' | 'unsafe-path' | 'invalid-data' | 'changed' | 'invalid-record' | 'unreadable-record' | 'association-conflict' | 'association-unverified', detail: string) {
		super(detail);
	}
}

function hash(value: string): string {
	return createHash('sha256').update(value).digest('hex');
}

/** CPH's existing .prob naming convention; only locally selected paths are accepted. */
export function metadataName(source: string): string {
	return `.${path.basename(source)}_${createHash('md5').update(source).digest('hex')}.prob`;
}

export function safeSourceName(name: string): string {
	let stem = name.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').slice(0, 80).replace(/[. ]+$/g, '');
	if (!stem || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem) || stem.startsWith('.')) {
		stem = `problem_${stem}`;
	}
	return stem;
}

function ordinary(candidate: string, directory = false): fs.Stats {
	const stat = fs.lstatSync(candidate);
	if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile()) || (!directory && stat.nlink !== 1)) {
		throw new ProblemStoreError('unsafe-path', candidate);
	}
	return stat;
}

function ordinaryIfPresent(candidate: string, directory = false): fs.Stats | undefined {
	try { return ordinary(candidate, directory); } catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return undefined; }
		throw error;
	}
}

function assertIdentity(candidate: string, expected: fs.Stats | undefined, directory = false): void {
	const current = ordinaryIfPresent(candidate, directory);
	if (current?.dev !== expected?.dev || current?.ino !== expected?.ino) {
		throw new ProblemStoreError('changed', candidate);
	}
}

function readMetadata(candidate: string): string {
	if (ordinary(candidate).size > 8 * 1024 * 1024) {
		throw new ProblemStoreError('invalid-data', candidate);
	}
	return fs.readFileSync(candidate, 'utf8');
}

/** Selected root is a user choice, not a page-provided saveLocation. */
export class ProblemStore {
	readonly root: string;
	private readonly dataDirectory: string;
	private readonly rootIdentity: fs.Stats;

	constructor(selectedRoot: string, private readonly parent?: ProblemStore) {
		this.root = fs.realpathSync(selectedRoot);
		this.rootIdentity = ordinary(this.root, true);
		this.dataDirectory = path.join(this.root, '.cph');
	}

	private checkRoot(): void {
		this.parent?.checkRoot();
		const current = ordinary(this.root, true);
		if (current.dev !== this.rootIdentity.dev || current.ino !== this.rootIdentity.ino || fs.realpathSync(this.root) !== this.root) {
			throw new ProblemStoreError('changed', this.root);
		}
	}

	assertCurrent(): void { this.checkRoot(); }

	private childPath(directory: string): string {
		if (!directory || directory === '.' || directory === '..' || directory.length > 255 || directory.trim() !== directory || /[<>:"/\\|?*\x00-\x1f]/.test(directory) || /[. ]$/.test(directory) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(directory)) {
			throw new ProblemStoreError('unsafe-path', 'Invalid import destination.');
		}
		this.checkRoot();
		return path.join(this.root, directory);
	}

	/** Read metadata scope without creating any directories ahead of source preparation. */
	readChild(directory: string): ProblemStore | undefined {
		const target = this.childPath(directory);
		try { ordinary(target, true); } catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return undefined; }
			throw error;
		}
		this.checkRoot();
		if (fs.realpathSync(target) !== target) { throw new ProblemStoreError('unsafe-path', 'Invalid import destination.'); }
		return new ProblemStore(target, this);
	}

	/** Only a validated direct child of the explicitly selected workspace. */
	child(directory: string): ProblemStore {
		const target = this.childPath(directory);
		try { fs.mkdirSync(target); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') { throw error; } }
		return this.readChild(directory)!;
	}

	private checkDataDirectory(): void {
		this.checkRoot();
		ordinary(this.dataDirectory, true);
		if (fs.realpathSync(this.dataDirectory) !== this.dataDirectory) {
			throw new ProblemStoreError('unsafe-path', this.dataDirectory);
		}
	}

	private decode(raw: string): StoredProblem {
		const value = JSON.parse(raw);
		if (!value || typeof value.srcPath !== 'string' || path.dirname(value.srcPath) !== this.root || !/\.(c|cpp|cc|cxx)$/i.test(value.srcPath)
			|| (value.customCheckerPath !== undefined && typeof value.customCheckerPath !== 'string')
			|| (value.local === true && value.url !== value.srcPath)) {
			throw new ProblemStoreError('invalid-data', 'Unsupported CPH metadata.');
		}
		// Legacy CPH omits Companion transport fields. Do not import its settings.
		const parsedUrl = value.local === true ? 'https://local.becoder.invalid/problem' : value.url;
		const clean = parseImportedProblem(JSON.stringify({
			...value, url: parsedUrl,
			input: value.input ?? { type: 'stdin' }, output: value.output ?? { type: 'stdout' },
			testType: value.testType ?? 'single', batch: value.batch ?? { id: 'legacy', size: 1 }
		}), parsedUrl);
		if (!Array.isArray(value.tests) || value.tests.some((item: { id: unknown }) => !Number.isSafeInteger(item.id))) {
			throw new ProblemStoreError('invalid-data', 'Invalid sample identifiers.');
		}
		if (new Set(value.tests.map((item: { id: number }) => item.id)).size !== value.tests.length) {
			throw new ProblemStoreError('invalid-data', 'Duplicate sample identifiers.');
		}
		// Persisted user edits retain exact bytes; import normalization is not an edit.
		if (value.localLimitDefaults !== undefined && (!Array.isArray(value.localLimitDefaults) || value.localLimitDefaults.some((item: unknown) => item !== 'time' && item !== 'memory'))) { throw new ProblemStoreError('invalid-data', 'Invalid local limit defaults.'); }
		return { ...clean, url: value.local === true ? value.url : clean.url, local: value.local === true, srcPath: value.srcPath,
			...(value.localLimitDefaults !== undefined ? { localLimitDefaults: value.localLimitDefaults } : {}),
			...(value.customCheckerPath !== undefined ? { customCheckerPath: value.customCheckerPath } : {}),
			tests: value.tests.map((item: { id: number; input: string; output: string }) => ({ id: item.id, input: item.input, output: item.output })) };
	}

	private existingSource(source: string): string {
		const identity = fs.lstatSync(source, { bigint: true });
		if (identity.isSymbolicLink() || !identity.isFile() || identity.nlink !== 1n) { throw new ProblemStoreError('unsafe-path', source); }
		const actual = fs.realpathSync.native(source);
		if (process.platform === 'win32' ? path.dirname(actual).toLowerCase() !== this.root.toLowerCase() || actual.toLowerCase() !== source.toLowerCase() : path.dirname(actual) !== this.root || actual !== source) { throw new ProblemStoreError('unsafe-path', source); }
		const canonical = path.join(this.root, path.basename(actual));
		const current = fs.lstatSync(canonical, { bigint: true });
		if (current.isSymbolicLink() || !current.isFile() || current.nlink !== 1n) { throw new ProblemStoreError('unsafe-path', canonical); }
		if (current.dev !== identity.dev || current.ino !== identity.ino) { throw new ProblemStoreError('changed', source); }
		this.checkRoot();
		return canonical;
	}

	/** Only the nominated path may be absent, and only before exclusive creation. */
	private readExact(source: string, phase: AssociationPhase): ExactRecord {
		this.checkRoot();
		if (path.dirname(source) !== this.root || !/\.(c|cpp|cc|cxx)$/i.test(source)) { throw new ProblemStoreError('unsafe-path', source); }
		const sourceIdentity = phase === 'beforeCreate' ? ordinaryIfPresent(source) : ordinary(source);
		if (sourceIdentity) { source = this.existingSource(source); }
		const directory = ordinaryIfPresent(this.dataDirectory, true);
		const metadataPath = path.join(this.dataDirectory, metadataName(source));
		let metadata: fs.Stats | undefined;
		try {
			if (!directory) { return { kind: 'missing' }; }
			this.checkDataDirectory();
			metadata = ordinaryIfPresent(metadataPath);
			if (!metadata) { return { kind: 'missing' }; }
			if (metadata.size > 8 * 1024 * 1024) { return { kind: 'invalid' }; }
			let raw: string;
			try {
				raw = fs.readFileSync(metadataPath, 'utf8');
			} catch (error) {
				// Only a read failure on the verified ordinary record is a recoverable data error.
				if (!['EACCES', 'EPERM', 'EBUSY', 'EIO'].includes((error as NodeJS.ErrnoException).code ?? '')) { throw error; }
				return { kind: 'unreadable' };
			}
			let problem: StoredProblem;
			try { problem = this.decode(raw); } catch (error) {
				if (error instanceof ProblemStoreError && error.code !== 'invalid-data') { throw error; }
				return { kind: 'invalid' };
			}
			if (problem.srcPath !== source) { return { kind: 'invalid' }; }
			return { kind: 'valid', problem, revision: hash(raw), metadataPath };
		} finally {
			this.checkRoot();
			assertIdentity(source, sourceIdentity);
			assertIdentity(this.dataDirectory, directory, true);
			if (directory) { assertIdentity(metadataPath, metadata); }
		}
	}

	async inspectExact(source: string, phase: AssociationPhase): Promise<ExactRecord> {
		return this.readExact(source, phase);
	}

	load(source: string): ProblemSnapshot | undefined {
		return this.readSnapshot(source, 'existing');
	}

	private readSnapshot(source: string, phase: AssociationPhase): ProblemSnapshot | undefined {
		const record = this.readExact(source, phase);
		switch (record.kind) {
			case 'missing': return undefined;
			case 'invalid': throw new ProblemStoreError('invalid-record', 'The local CPH sample data is invalid.');
			case 'unreadable': throw new ProblemStoreError('unreadable-record', 'The local CPH sample data could not be read.');
			case 'valid': return { problem: record.problem, revision: record.revision, metadataPath: record.metadataPath };
		}
	}

	checkImport(source: string, phase: AssociationPhase, url: string): ProblemSnapshot | undefined {
		const exact = this.readSnapshot(source, phase);
		if (exact && !exact.problem.local && sourceProblemIdentity(exact.problem.url) !== sourceProblemIdentity(url)) {
			if (!hasKnownProblemIdentity(exact.problem.url) || !hasKnownProblemIdentity(url)) {
				throw new ProblemStoreError('association-unverified', 'The existing CPH problem link could not be verified. Its samples were kept.');
			}
			throw new ProblemStoreError('association-conflict', 'The selected source is already associated with a different problem.');
		}
		return exact;
	}

	async createLocal(source: string): Promise<ProblemSnapshot> {
		this.checkRoot();
		if (path.dirname(source) !== this.root) { throw new ProblemStoreError('unsafe-path', source); }
		source = this.existingSource(source);
		const sourceIdentity = ordinary(source);
		const current = this.load(source);
		if (current) { return current; }
		if (!ordinaryIfPresent(this.dataDirectory, true)) { fs.mkdirSync(this.dataDirectory); }
		this.checkDataDirectory();
		const directoryIdentity = ordinary(this.dataDirectory, true);
		const release = await acquireWorkspaceLease(this.root);
		try {
			this.checkDataDirectory();
			assertIdentity(this.dataDirectory, directoryIdentity, true);
			assertIdentity(source, sourceIdentity);
			const existing = this.load(source);
			if (existing) { return existing; }
			const problem: StoredProblem = {
				name: `Local: ${path.basename(source, path.extname(source))}`,
				group: 'local', url: source, timeLimit: 3000, memoryLimit: 1024,
				interactive: false, input: { type: 'stdin' }, output: { type: 'stdout' },
				testType: 'single', batch: { id: 'local', size: 1 }, local: true,
				srcPath: source, tests: [{ id: 0, input: '', output: '' }]
			};
			const metadataPath = path.join(this.dataDirectory, metadataName(source));
			const serialized = JSON.stringify(problem);
			fs.writeFileSync(metadataPath, serialized, { flag: 'wx' });
			return { problem, revision: hash(serialized), metadataPath };
		} finally {
			await release();
		}
	}

	/** UI may change sample text and IDs, never source paths, limits or commands. */
	async saveSamples(snapshot: ProblemSnapshot, tests: unknown, customCheckerPath = snapshot.problem.customCheckerPath): Promise<ProblemSnapshot> {
		this.checkDataDirectory();
		if (!Array.isArray(tests) || tests.length > 100 || tests.some(item => !item || !Number.isSafeInteger(item.id)
			|| typeof item.input !== 'string' || typeof item.output !== 'string')) {
			throw new ProblemStoreError('invalid-data', 'Invalid sample edits.');
		}
		if (new Set(tests.map(item => item.id)).size !== tests.length) { throw new ProblemStoreError('invalid-data', 'Duplicate sample IDs.'); }
		if (customCheckerPath !== undefined && (typeof customCheckerPath !== 'string' || customCheckerPath.length > 32767 || customCheckerPath.includes('\0'))) { throw new ProblemStoreError('invalid-data', 'Invalid checker path.'); }
		const replacement: StoredProblem = { ...snapshot.problem, customCheckerPath, tests: tests.map(item => ({ id: item.id, input: item.input, output: item.output })) };
		const serialized = JSON.stringify(replacement);
		if (Buffer.byteLength(serialized) > 8 * 1024 * 1024) { throw new ProblemStoreError('invalid-data', 'Samples too large.'); }
		const expectedPath = path.join(this.dataDirectory, metadataName(snapshot.problem.srcPath));
		if (snapshot.metadataPath !== expectedPath) { throw new ProblemStoreError('unsafe-path', snapshot.metadataPath); }
		const release = await acquireWorkspaceLease(this.root);
		const temporary = path.join(this.dataDirectory, `.becoder-${randomUUID()}.tmp`);
		let temporaryIdentity: fs.Stats | undefined;
		try {
			const current = this.load(snapshot.problem.srcPath);
			if (!current || current.revision !== snapshot.revision) { throw new ProblemStoreError('changed', expectedPath); }
			fs.writeFileSync(temporary, serialized, { flag: 'wx' });
			temporaryIdentity = ordinary(temporary);
			this.checkDataDirectory();
			if (hash(readMetadata(expectedPath)) !== snapshot.revision) { throw new ProblemStoreError('changed', expectedPath); }
			fs.renameSync(temporary, expectedPath);
			temporaryIdentity = undefined;
			return { problem: replacement, revision: hash(serialized), metadataPath: expectedPath };
		} finally {
			try {
				this.checkDataDirectory();
				if (temporaryIdentity) {
					this.removeTemporary(temporary, temporaryIdentity);
				}
			} finally {
				await release();
			}
		}
	}

	async importSamplesForSource(source: string, input: CphSampleProblem, confirmReplacement: (existing: StoredProblem) => Promise<boolean>, signal?: AbortSignal, lease?: SourceImportLease, assertCurrent?: () => void): Promise<ImportResult> {
		assertCurrent?.();
		this.checkRoot();
		if (path.dirname(source) !== this.root || !/\.(c|cpp|cc|cxx)$/i.test(source)) { throw new ProblemStoreError('unsafe-path', source); }
		source = this.existingSource(source);
		const parsed = sampleProblem(input);
		return this.importProblem(parsed.problem, confirmReplacement, signal, { source, defaults: parsed.defaults }, lease, assertCurrent);
	}

	async importProblem(
		input: ImportedProblem,
		confirmReplacement: (existing: StoredProblem) => Promise<boolean>,
		signal: AbortSignal | undefined,
		target: { readonly source: string; readonly defaults?: readonly ('time' | 'memory')[] },
		lease?: SourceImportLease,
		assertCurrent?: () => void
	): Promise<ImportResult> {
		assertCurrent?.();
		// Revalidate even if invoked from a future internal command rather than browser.
		const problem = parseImportedProblem(JSON.stringify(input), input.url);
		this.checkRoot();
		if (lease) {
			lease.assertCurrent();
			const root = fs.realpathSync(lease.root);
			if ((process.platform === 'win32' ? root.toLowerCase() !== this.root.toLowerCase() : root !== this.root) || signal?.aborted) { throw new ProblemStoreError('changed', 'The selected workspace changed.'); }
		}
		if (!target || path.dirname(target.source) !== this.root || !/\.(?:c|cpp|cc|cxx)$/i.test(target.source)) { throw new ProblemStoreError('unsafe-path', 'Invalid import destination.'); }
		target = { ...target, source: this.existingSource(target.source) };
		const sourceIdentity = fs.lstatSync(target.source, { bigint: true });
		try {
			fs.mkdirSync(this.dataDirectory);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
				throw error;
			}
		}
		this.checkDataDirectory();
		const directoryIdentity = ordinary(this.dataDirectory, true);
		const token = randomUUID();
		const release = lease ? undefined : await acquireWorkspaceLease(this.root);
		const check = () => {
			signal?.throwIfAborted();
			assertCurrent?.();
			lease?.assertCurrent();
			this.checkDataDirectory();
			const source = fs.lstatSync(this.existingSource(target.source), { bigint: true });
			if (source.dev !== sourceIdentity.dev || source.ino !== sourceIdentity.ino) { throw new ProblemStoreError('changed', target.source); }
			const current = ordinary(this.dataDirectory, true);
			if (current.dev !== directoryIdentity.dev || current.ino !== directoryIdentity.ino) {
				throw new ProblemStoreError('changed', this.dataDirectory);
			}
		};
		try {
			check();
			const existing = this.checkImport(target.source, 'existing', problem.url);
			if (existing) {
				const identity = ordinary(existing.metadataPath);
				const checkExisting = () => {
					check();
					assertIdentity(existing.metadataPath, identity);
					if (hash(readMetadata(existing.metadataPath)) !== existing.revision) { throw new ProblemStoreError('changed', existing.metadataPath); }
				};
				const accepted = await confirmReplacement(structuredClone(existing.problem));
				checkExisting();
				if (!accepted) {
					return { kind: 'kept', problem: existing.problem };
				}
				const replacement = { ...this.withSource(problem, existing.problem.srcPath), customCheckerPath: existing.problem.customCheckerPath, ...(target?.defaults ? { localLimitDefaults: target.defaults } : {}) };
				const temporary = path.join(this.dataDirectory, `.becoder-${token}.tmp`);
				fs.writeFileSync(temporary, JSON.stringify(replacement), { flag: 'wx' });
				const temporaryIdentity = ordinary(temporary);
				let published = false;
				try {
					// External applications do not honor our lease; recheck before publication.
					checkExisting();
					fs.renameSync(temporary, existing.metadataPath);
					published = true;
				} finally {
					if (!published) {
						this.checkDataDirectory();
						this.removeTemporary(temporary, temporaryIdentity);
					}
				}
				return { kind: 'replaced', problem: replacement };
			}
			const source = target.source;
			const stored = { ...this.withSource(problem, source), ...(target.defaults ? { localLimitDefaults: target.defaults } : {}) };
			check();
			const metadata = path.join(this.dataDirectory, metadataName(source));
			const temporary = path.join(this.dataDirectory, `.becoder-${token}.tmp`);
			fs.writeFileSync(temporary, JSON.stringify(stored), { flag: 'wx' });
			const identity = ordinary(temporary);
			try {
				check();
				// Never replace a record that appeared after observing a missing association.
				fs.copyFileSync(temporary, metadata, fs.constants.COPYFILE_EXCL);
			} finally {
				this.removeTemporary(temporary, identity);
			}
			return { kind: 'created', problem: stored };
		} finally {
			await release?.();
		}
	}

	/** Cleanup failures are observable; a replaced temporary file is never deleted. */
	private removeTemporary(filename: string, identity: fs.Stats): void {
		this.checkDataDirectory();
		const current = ordinary(filename);
		if (current.dev !== identity.dev || current.ino !== identity.ino) { throw new ProblemStoreError('changed', filename); }
		fs.unlinkSync(filename);
	}

	private withSource(problem: ImportedProblem, source: string): StoredProblem {
		return { ...problem, srcPath: source, tests: problem.tests.map((sample, id) => ({ ...sample, id })) };
	}
}
