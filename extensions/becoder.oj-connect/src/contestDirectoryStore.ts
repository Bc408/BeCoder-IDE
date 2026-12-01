/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { TextDecoder } from 'util';
import type { ProblemRef } from './domain';
import { contestDirectoryName, contestIdentity, validContestId } from './contestNaming';
import { validDirectoryName } from './settings';

const maxRecordBytes = 1024 * 1024;
interface ContestEntry { site: string; contestId: string; directory: string; namingVersion: 1 }
interface ContestRecord { version: 1; entries: ContestEntry[] }
interface FileSnapshot { identity: fs.BigIntStats; bytes: Buffer }
interface DirectoryIdentity { value: string; identity: fs.BigIntStats; canonical: string }

function pathKey(value: string): string { return process.platform === 'win32' ? value.toLowerCase() : value; }
function ordinary(value: string, directory: boolean): fs.BigIntStats {
	const stat = fs.lstatSync(value, { bigint: true });
	if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n)) { throw new Error('The contest registry path is linked or is not an ordinary file/directory.'); }
	return stat;
}
function sameIdentity(a: fs.BigIntStats, b: fs.BigIntStats): boolean { return a.dev === b.dev && a.ino === b.ino; }
function missing(error: unknown): boolean { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean { return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)); }
function parseRecord(bytes: Buffer): ContestRecord {
	let value: unknown;
	try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new Error('The contest registry metadata is invalid.'); }
	if (!object(value) || !exactKeys(value, ['version', 'entries']) || value.version !== 1 || !Array.isArray(value.entries)) { throw new Error('The contest registry metadata schema is invalid.'); }
	const identities = new Set<string>(), directories = new Set<string>();
	for (const item of value.entries) {
		if (!object(item) || !exactKeys(item, ['site', 'contestId', 'directory', 'namingVersion']) || !validContestId(item.site, item.contestId) || !validDirectoryName(item.directory) || item.directory.toLowerCase() === '.oj-connect' || item.directory.normalize('NFC') !== item.directory || item.namingVersion !== 1) { throw new Error('The contest registry metadata entry is invalid.'); }
		const identity = item.site + ':' + item.contestId, directory = item.directory.toLowerCase();
		if (identities.has(identity) || directories.has(directory)) { throw new Error('The contest registry contains duplicate identities or a directory collision.'); }
		identities.add(identity); directories.add(directory);
	}
	return value as unknown as ContestRecord;
}

function readSnapshot(value: string, check: () => void): FileSnapshot | undefined {
	check();
	let identity: fs.BigIntStats;
	try { identity = ordinary(value, false); } catch (error) { if (missing(error)) { check(); return undefined; } throw error; }
	if (identity.size > BigInt(maxRecordBytes)) { throw new Error('The contest registry metadata exceeds its size limit.'); }
	const fd = fs.openSync(value, 'r');
	try {
		if (!sameIdentity(identity, fs.fstatSync(fd, { bigint: true }))) { throw new Error('The contest registry changed while opening.'); }
		// Never read an unbounded raced file; one byte beyond the limit distinguishes overflow.
		const buffer = Buffer.alloc(maxRecordBytes + 1);
		let length = 0, count: number;
		do { count = fs.readSync(fd, buffer, length, buffer.length - length, null); length += count; } while (count && length < buffer.length);
		if (length > maxRecordBytes) { throw new Error('The contest registry metadata exceeds its size limit.'); }
		check();
		if (!sameIdentity(identity, ordinary(value, false)) || !sameIdentity(identity, fs.fstatSync(fd, { bigint: true }))) { throw new Error('The contest registry changed while reading.'); }
		return { identity, bytes: buffer.subarray(0, length) };
	} finally { fs.closeSync(fd); }
}
function assertSnapshot(value: string, expected: FileSnapshot | undefined, check: () => void): void {
	const current = readSnapshot(value, check);
	if (expected ? !current || !sameIdentity(current.identity, expected.identity) || !current.bytes.equals(expected.bytes) : !!current) { throw new Error('The contest registry changed before publication.'); }
}

/** Writers hold the canonical workspace root lease; read-only callers never create project state. */
export function resolveContestDirectory(root: string, directory: string, problem: ProblemRef, title: string | undefined, signal: AbortSignal, readOnly = false): string | undefined {
	signal.throwIfAborted();
	const identity = contestIdentity(problem);
	if (!identity) { return undefined; }
	if (!validDirectoryName(directory)) { throw new Error('Invalid site directory setting.'); }
	root = path.resolve(root);
	const ancestors: DirectoryIdentity[] = [];
	const remember = (value: string) => {
		const canonical = fs.realpathSync(value), stat = ordinary(value, true);
		if (pathKey(canonical) !== pathKey(path.resolve(value))) { throw new Error('The contest registry directory is redirected.'); }
		ancestors.push({ value, identity: stat, canonical });
	};
	// Bind every existing ancestor, including the workspace, before the first write.
	const parts: string[] = [];
	for (let value = root; ; value = path.dirname(value)) { parts.unshift(value); if (path.dirname(value) === value) { break; } }
	for (const value of parts) { remember(value); }
	const check = () => {
		signal.throwIfAborted();
		for (const ancestor of ancestors) {
			if (!sameIdentity(ordinary(ancestor.value, true), ancestor.identity) || pathKey(fs.realpathSync(ancestor.value)) !== pathKey(ancestor.canonical)) { throw new Error('The contest registry directory changed.'); }
		}
	};
	const ensureDirectory = (value: string) => {
		check();
		if (readOnly) {
			try { ordinary(value, true); } catch (error) { if (missing(error)) { check(); return false; } throw error; }
		} else {
			try { fs.mkdirSync(value); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') { throw error; } }
		}
		check(); remember(value); check(); return true;
	};
	const site = path.join(root, directory), metadata = path.join(site, '.oj-connect'), registry = path.join(metadata, 'contests.json');
	const siteExists = ensureDirectory(site), metadataExists = siteExists && ensureDirectory(metadata);
	const original = metadataExists ? readSnapshot(registry, check) : undefined, record = original ? parseRecord(original.bytes) : { version: 1 as const, entries: [] };
	const id = identity.slice(identity.indexOf(':') + 1), entry = record.entries.find(entry => entry.site === problem.site && entry.contestId === id);
	const name = entry?.directory ?? contestDirectoryName(problem, title)!;
	if (record.entries.some(entry => entry.directory.toLowerCase() === name.toLowerCase() && entry.site + ':' + entry.contestId !== identity)) { throw new Error('Another contest already owns this directory: contest directory collision.'); }
	if (name.toLowerCase() === '.oj-connect') { throw new Error('Invalid reserved contest directory name.'); }
	if (siteExists) { ensureDirectory(path.join(site, name)); }
	if (readOnly) { if (metadataExists) { assertSnapshot(registry, original, check); } check(); return name; }
	if (entry) { assertSnapshot(registry, original, check); check(); return name; }
	record.entries.push({ site: problem.site, contestId: id, directory: name, namingVersion: 1 });
	const bytes = Buffer.from(JSON.stringify(record) + '\n', 'utf8');
	if (bytes.length > maxRecordBytes) { throw new Error('The contest registry metadata exceeds its size limit.'); }
	const temporary = path.join(metadata, '.contests-' + randomUUID() + '.tmp');
	let fd: number | undefined, owned: fs.BigIntStats | undefined, published = false;
	try {
		check(); fd = fs.openSync(temporary, 'wx'); owned = fs.fstatSync(fd, { bigint: true });
		check(); fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); check();
		const staged = readSnapshot(temporary, check);
		if (!staged || !sameIdentity(staged.identity, owned) || !staged.bytes.equals(bytes)) { throw new Error('The staged contest registry changed.'); }
		fs.closeSync(fd); fd = undefined;
		assertSnapshot(registry, original, check);
		// The destination read itself may race a replacement of our staging pathname.
		assertSnapshot(temporary, { identity: owned, bytes }, check); check();
		fs.renameSync(temporary, registry); published = true;
		assertSnapshot(registry, { identity: owned, bytes }, check); check();
		return name;
	} finally {
		if (fd !== undefined) { fs.closeSync(fd); }
		if (!published && owned) {
			// A replacement or changed ancestor transfers ownership: leave that pathname alone.
			try {
				const stable = ancestors.every(ancestor => sameIdentity(ordinary(ancestor.value, true), ancestor.identity) && pathKey(fs.realpathSync(ancestor.value)) === pathKey(ancestor.canonical));
				if (stable && sameIdentity(ordinary(temporary, false), owned)) { fs.unlinkSync(temporary); }
			} catch { /* Preserve foreign or unreachable objects. */ }
		}
	}
}
