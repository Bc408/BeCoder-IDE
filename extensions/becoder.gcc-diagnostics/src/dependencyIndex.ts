/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';

const maximumDependencies = 1024;

function key(file: string): string {
	return process.platform === 'win32' ? path.normalize(file).toLowerCase() : path.normalize(file);
}

// We pass -MT source, so the first path must be our private mirror. Never
// interpret incomplete compiler output as a translation unit without headers.
export function parseDependencies(makefile: string, mirror: string): string[] | undefined {
	const rule = makefile.replace(/\\\r?\n/g, ' ').trim();
	if (!rule.startsWith('source: ') || /[\r\n\0\uFFFD]/.test(rule)) { return undefined; }
	const paths: string[] = [];
	let token = '';
	for (let i = 'source:'.length; i <= rule.length; i++) {
		const c = rule[i];
		if (c === undefined || c === ' ' || c === '\t') {
			if (!token) { continue; }
			if (!path.isAbsolute(token) || paths.length > maximumDependencies) { return undefined; }
			paths.push(path.normalize(token));
			token = '';
		} else if ((c === '\\' && /[ \t#]/.test(rule[i + 1])) || (c === '$' && rule[i + 1] === '$')) {
			token += rule[++i];
		} else {
			token += c;
		}
	}
	if (!paths.length || key(paths[0]) !== key(mirror)) { return undefined; }
	return paths.slice(1);
}

function possibleHeader(file: string): boolean {
	return /\.(?:h|hh|hpp|hxx|inc|inl|ipp|tpp|tcc|def|gch|pch)$/i.test(file) || !path.extname(file);
}

// These are watch hints only. Include resolution and dependency ownership still
// come from GCC. Do not expand macros, traverse the filesystem or watch a drive.
export function localIncludes(text: string, directory: string): string[] {
	const includes = new Set<string>();
	for (const match of text.matchAll(/^\s*#\s*include\s*"([^"\r\n]+)"/gm)) {
		const name = match[1];
		if (path.isAbsolute(name)) { continue; }
		const file = path.resolve(directory, name);
		const relative = path.relative(directory, file);
		if (!relative || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) { continue; }
		includes.add(file);
		if (includes.size >= 128) { break; }
	}
	return [...includes];
}

interface DependencyState {
	input?: string;
	generation: number;
	known: ReadonlySet<string>;
	candidates: ReadonlySet<string>;
	complete: boolean;
	changed: Set<string>;
	overflow: boolean;
}

export class DependencyIndex {
	private readonly owners = new Map<string, DependencyState>();

	private state(source: string): DependencyState {
		let state = this.owners.get(source);
		if (!state) {
			state = { generation: 0, known: new Set(), candidates: new Set(), complete: false, changed: new Set(), overflow: false };
			this.owners.set(source, state);
		}
		return state;
	}

	generation(source: string): number {
		return this.owners.get(source)?.generation ?? 0;
	}

	track(source: string, input: string, candidates: readonly string[] = []): void {
		const state = this.state(source);
		if (state.input !== input) {
			state.input = input;
			state.candidates = new Set(candidates.map(key));
			state.complete = false;
		}
	}

	invalidate(source: string): void {
		const state = this.state(source);
		state.generation++;
		state.complete = false;
	}

	begin(source: string): void {
		const state = this.state(source);
		state.changed.clear();
		state.overflow = false;
	}

	// The first compiler run can discover includes with arbitrary extensions.
	// Remember events until we know which of those files were actually inputs.
	changed(file: string): void {
		for (const state of this.owners.values()) {
			if (state.complete) { continue; }
			if (state.changed.size >= maximumDependencies) { state.overflow = true; }
			else { state.changed.add(key(file)); }
		}
	}

	replace(source: string, dependencies: readonly string[] | undefined): boolean {
		const state = this.state(source);
		const stale = state.overflow || dependencies?.some(file => state.changed.has(key(file))) === true;
		if (dependencies !== undefined) { state.known = new Set(dependencies.map(key)); }
		state.complete = dependencies !== undefined && !stale;
		state.changed.clear();
		state.overflow = false;
		return !stale;
	}

	affected(file: string, created = false): string[] {
		const name = key(file);
		const header = possibleHeader(file);
		const shadow = created || /\.(?:gch|pch)$/i.test(file);
		const affected: string[] = [];
		for (const [source, state] of this.owners) {
			if (state.known.has(name) || state.candidates.has(name) || (header && (!state.complete || shadow))) {
				affected.push(source);
			}
		}
		return affected;
	}

	remove(source: string): void {
		this.owners.delete(source);
	}
}
