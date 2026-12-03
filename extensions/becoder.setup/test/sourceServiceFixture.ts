/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';
import type { SourcePreparationApi } from 'becoder-source';

/** Real shared preparation/filesystem code with a controlled extension UI boundary. */
export function createSourceServiceFixture(options: { insert?: () => Promise<boolean>; layout?: () => Promise<void>; template?: string; api?: unknown } = {}): SourcePreparationApi {
	const documents: any[] = [], editors: any[] = [];
	const uri = (file: string) => ({ fsPath: file, toString: () => pathToFileURL(file).href });
	const vscode = {
		env: { language: 'en' },
		Position: class { constructor(readonly line: number, readonly character: number) { } },
		SnippetString: class { constructor(readonly value: string) { } },
		Uri: { parse: (value: string) => uri(fileURLToPath(value)) }, ViewColumn: { Beside: -2 },
		workspace: {
			textDocuments: documents,
			getConfiguration: () => ({ inspect: (key: string) => ({ globalValue: key === 'becoder.templateEnabled' ? options.template !== undefined : { body: options.template } }) }),
			openTextDocument: async (resource: any) => {
				let document = documents.find(item => item.uri.fsPath === resource.fsPath);
				if (!document) {
					document = { uri: resource, version: 1, isClosed: false, isDirty: false, text: fs.readFileSync(resource.fsPath, 'utf8'), getText() { return this.text; } };
					documents.push(document);
				}
				return document;
			}
		},
		window: {
			visibleTextEditors: editors, showTextDocument: async (document: any) => {
				await options.layout?.();
				const editor = { document, insertSnippet: async () => { const result = options.insert ? await options.insert() : true; if (result) { document.text = options.template; document.version++; document.isDirty = true; } return result; } };
				editors.push(editor); return editor;
			}
		},
		commands: { executeCommand: async () => ({ sourceColumn: 1, readingColumn: 2 }) }
	};
	const cache = new Map<string, any>();
	function load(name: string): any {
		const file = path.resolve(__dirname, '../src', name + '.js');
		if (cache.has(file)) { return cache.get(file); }
		const exports = {}; cache.set(file, exports); const nativeRequire = createRequire(file);
		new vm.Script(`(function(require,exports){${fs.readFileSync(file, 'utf8')}\n})`).runInThisContext()((id: string) => {
			if (id === 'vscode') { return options.api ?? vscode; }
			if (id === './sourceTemplate' || id === './localize') { return load(id.slice(2)); }
			return nativeRequire(id);
		}, exports);
		return exports;
	}
	return new (load('sourcePreparation').SourcePreparation)();
}
