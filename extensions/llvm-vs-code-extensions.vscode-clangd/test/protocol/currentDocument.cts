/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');
const { createRequire } = require('module');
const { startClangd } = require('./client.cts');

const repository = path.resolve(__dirname, '../../../..');
const evidence = path.join(repository, '.superpowers/sdd/2026-12-04-c-cpp-editing-navigation');
const args = process.argv.slice(2);
const activeProgramControl = args.includes('--active-program-control');
const currentLifetime = args.includes('--current-lifetime');
const canonicalDocument = args.includes('--canonical-document');
function executable(name) {
	const index = args.indexOf(name);
	assert.ok(index >= 0 && args[index + 1], `Missing ${name}`);
	const filename = path.resolve(repository, args[index + 1]);
	assert.ok(fs.statSync(filename).isFile(), `Not an executable file: ${filename}`);
	return filename;
}
function managedCommands() {
	const { buildSync } = require('esbuild');
	const code = buildSync({
		entryPoints: [path.join(__dirname, '../../src/becoder-toolchain.ts')],
		bundle: true, platform: 'node', format: 'cjs', external: ['vscode'], write: false
	}).outputFiles[0].text;
	const result = { exports: {} };
	const localRequire = createRequire(__filename);
	new Function('module', 'exports', 'require', code)(result, result.exports,
		name => name === 'vscode' ? {} : localRequire(name));
	return result.exports;
}
function environment(root, clangd, compiler) {
	const result = {};
	for (const name of ['SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'OS', 'PATHEXT', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS']) {
		if (process.env[name]) { result[name] = process.env[name]; }
	}
	for (const [name, relative] of Object.entries({ TEMP: 'tmp', TMP: 'tmp', USERPROFILE: 'user', LOCALAPPDATA: 'user/local', APPDATA: 'user/roaming', XDG_CONFIG_HOME: 'user/config' })) {
		result[name] = path.join(root, relative);
		fs.mkdirSync(result[name], { recursive: true });
	}
	assert.ok(process.env.SystemRoot, 'Bundled Windows toolchain requires SystemRoot');
	return Object.assign(result, {
		HOME: result.USERPROFILE,
		HOMEDRIVE: path.parse(result.USERPROFILE).root.slice(0, 2),
		HOMEPATH: result.USERPROFILE.slice(2),
		PATH: [path.dirname(clangd), path.dirname(compiler), path.join(process.env.SystemRoot, 'System32')].join(path.delimiter)
	});
}
function point(text, needle, offset = 0) {
	const index = text.indexOf(needle);
	assert.ok(index >= 0, `Fixture token missing: ${needle}`);
	const lines = text.slice(0, index + offset).split('\n');
	return { line: lines.length - 1, character: lines.at(-1).length };
}
function range(source, needle, token, offset = 0) {
	const start = point(source.text, needle, offset);
	return { start, end: { line: start.line, character: start.character + token.length } };
}
function locations(result) {
	return (Array.isArray(result) ? result : result ? [result] : []).map(item => ({
		uri: item.uri ?? item.targetUri,
		range: item.range ?? item.targetSelectionRange
	}));
}
function sorted(items) {
	const key = item => JSON.stringify([item.uri, item.range?.start.line, item.range?.start.character, item.range?.end.line, item.range?.end.character]);
	return [...items].sort((a, b) => key(a).localeCompare(key(b)));
}
function flattenedSymbols(symbols) {
	return (symbols ?? []).flatMap(symbol => [symbol, ...flattenedSymbols(symbol.children)]);
}
function completionItems(result) {
	return Array.isArray(result) ? result : result?.items ?? [];
}
function editEntries(edit) {
	return [
		...Object.entries(edit?.changes ?? {}).flatMap(([uri, edits]) => edits.map(item => ({ uri, ...item }))),
		...(edit?.documentChanges ?? []).flatMap(change => change.textDocument
			? change.edits.map(item => ({ uri: change.textDocument.uri, ...item }))
			: [{ resourceOperation: change }])
	];
}
// A test oracle only: no edit is applied. Production must validate every final edit independently.
function completeEditScope(edit, uri) {
	const entries = editEntries(edit);
	if (entries.some(item => item.resourceOperation)) { return 'resourceOperation'; }
	if (entries.some(item => item.uri !== uri)) { return 'outOfScope'; }
	return 'currentDocument';
}
function plainHover(result) {
	return JSON.stringify(result?.contents ?? '');
}
function applyToText(text, edits) {
	const offset = position => text.split('\n').slice(0, position.line).reduce((length, line) => length + line.length + 1, 0) + position.character;
	for (const edit of [...edits].sort((a, b) => offset(b.range.start) - offset(a.range.start))) {
		text = text.slice(0, offset(edit.range.start)) + edit.newText + text.slice(offset(edit.range.end));
	}
	return text;
}

async function main() {
	const clangd = executable('--clangd');
	const compiler = executable('--compiler');
	const gcc = executable('--gcc');
	const commands = managedCommands();
	fs.mkdirSync(evidence, { recursive: true });
	const reportName = canonicalDocument ? 'canonical-lifetime' : currentLifetime ? 'current-lifetime' : activeProgramControl ? 'current-active-control' : 'current-document';
	const runDirectory = fs.mkdtempSync(path.join(evidence, `${reportName}-`));
	const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-current-document-'));
	const serverRoot = path.join(fixtureRoot, 'workspace');
	fs.mkdirSync(serverRoot);
	const report = {
		command: process.argv, runDirectory, fixtureRoot, clangd, compiler, gcc,
		arguments: [...commands.managedClangdArguments(), '--background-index=false', '--all-scopes-completion=false'],
		mode: currentLifetime ? 'current-program-lifetime' : activeProgramControl ? 'active-program-control' : 'shared-restricted-index',
		fixtures: {}, cases: [], probes: [], finalWorkspaceEdits: [],
		unverified: ['production identity/version/configuration guards', 'real Notebook cell mapping', 'native editing/undo', 'final source checks and staged build']
	};
	const sources = new Map();
	function fixture(relative, text, language = 'cpp', sourceUri) {
		const file = path.join(serverRoot, relative);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, text);
		const protocolFile = canonicalDocument && !relative.startsWith('include/') ? path.join(fixtureRoot, 'managed', relative) : file;
		if (protocolFile !== file) {
			fs.mkdirSync(path.dirname(protocolFile), { recursive: true });
			fs.writeFileSync(path.join(path.dirname(protocolFile), '.clang-format'), 'BasedOnStyle: Google\n');
		}
		const source = { file, protocolFile, uri: pathToFileURL(protocolFile).href, text, language, sourceUri, version: 1 };
		sources.set(source.uri, source);
		report.fixtures[relative] = { ...source };
		return source;
	}
	const header = fixture('include/shared.h', '#pragma once\n/// Shared header type.\nstruct SharedNode { int sharedMember; };\ninline int sharedInline(int n) { return n; }\ntemplate<class T> T sharedTemplate(T n) { return n; }\n');
	const cHeader = fixture('include/shared-c.h', '#pragma once\ntypedef struct SharedCNode { int sharedMember; } SharedCNode;\nstatic inline int sharedCInline(int n) { return n; }\n', 'c');
	function program(name, type, value, isC = false) {
		const cast = expression => isC ? `(int)(${expression})` : `static_cast<int>(${expression})`;
		return [
			isC ? '#include "shared-c.h"' : '#include "shared.h"',
			isC ? '#include <stddef.h>' : '#include <vector>',
			`/// Global belongs to ${name}.`, `${type} global = ${value};`,
			`struct Node { ${type} member${name}; };`,
			`/// Primary solve belongs to ${name}.`,
			`${type} solve(int n) { return n + global; }`,
			...(isC ? [] : [`/// Overload belongs to ${name}.`, `${type} solve(double n, int extra) { return ${cast('n')} + extra; }`]),
			`int only${name}(void) { return ${value}; }`,
			'#ifdef GATE_OPTION', 'int configuredLong = 1;', '#else', 'int configuredShort = 2;', '#endif',
			'int main(void) {',
			`  struct Node node = {0};`,
			isC ? '  size_t data = 0;' : '  std::vector<int> data;',
			isC ? '  SharedCNode included = {0};' : '  SharedNode included{};',
			`  int answer = ${cast('solve(1)')};`,
			...(isC ? [] : [`  int overloadAnswer = ${cast('solve(1.0, 2)')};`]),
			'  int global = 3;', '  global += 1;',
			`  return answer + global + only${name}() + ${cast(`node.member${name}`)} + included.sharedMember + ${isC ? 'sharedCInline(1) + (int)data' : 'sharedInline(sharedTemplate(1)) + static_cast<int>(data.size()) + overloadAnswer'};`,
			'}', ''
		].join('\n');
	}
	const a = fixture('independent/a.cpp', program('A', 'int', 11));
	const b = fixture('independent/b.cpp', program('B', 'long', 22));
	const cellA = fixture('cells/cell-a.cpp', program('CellA', 'double', 33), 'cpp', 'vscode-notebook-cell:/probe/a.bcnb#cell-a');
	const cellB = fixture('cells/cell-b.cpp', program('CellB', 'short', 44), 'cpp', 'vscode-notebook-cell:/probe/b.bcnb#cell-b');
	const c = fixture('independent/c.c', program('C', 'int', 55, true), 'c');
	const cellC = fixture('cells/cell-c.c', program('CellC', 'long', 66, true), 'c', 'vscode-notebook-cell:/probe/c.bcnb#cell-c');
	const programs = [a, b, cellA, cellB, c, cellC];
	const identities = new Map([[a, ['A', 'int']], [b, ['B', 'long']], [cellA, ['CellA', 'double']], [cellB, ['CellB', 'short']], [c, ['C', 'int']], [cellC, ['CellC', 'long']]]);
	let client;
	let serverGeneration = 0;
	let phase = 'shared-restricted-index';
	let executingSource;
	const configurations = new Map();
	function compileCommand(source, flags = []) {
		const command = commands.managedClangdCompileCommand(source.protocolFile, source.language, compiler,
			[...commands.managedClangdFallbackFlags(compiler), `-I${path.dirname(header.file)}`, `-iquote${path.dirname(source.file)}`, ...flags]);
		command.workingDirectory = path.dirname(source.file);
		return command;
	}
	async function start() {
		serverGeneration++;
		client = await startClangd({
			executable: clangd, arguments: report.arguments, root: serverRoot,
			fallbackFlags: commands.managedClangdFallbackFlags(compiler),
			environment: environment(fixtureRoot, clangd, compiler),
			logPath: path.join(runDirectory, `server-${serverGeneration}.stderr.log`),
			transcriptPath: path.join(runDirectory, `server-${serverGeneration}.transcript.json`),
			onServerRequest(message) {
				if (message.method !== 'workspace/applyEdit') { return undefined; }
				report.finalWorkspaceEdits.push({ phase, serverGeneration, sourceUri: executingSource?.uri, params: message.params,
					decision: executingSource ? completeEditScope(message.params.edit, executingSource.uri) : 'unbound', applied: false });
				return { applied: false, failureReason: 'Protocol probe records final edits without modifying files.' };
			}
		});
		report.capabilities = client.initializeResult.capabilities;
		configure();
	}
	function configure() {
		const database = {};
		for (const source of sources.values()) { database[source.protocolFile] = compileCommand(source, configurations.get(source.uri)); }
		client.notify('workspace/didChangeConfiguration', { settings: { compilationDatabaseChanges: database } });
	}
	async function analyzed(source, method, payload) {
		const after = client.notifications.length;
		client.notify(method, payload);
		const symbols = await client.request('textDocument/documentSymbol', { textDocument: { uri: source.uri } });
		await client.waitForNotification(message => message.method === 'textDocument/clangd.fileStatus' && message.params.uri === source.uri && message.params.state === 'idle', after);
		return symbols;
	}
	async function open(source) {
		return analyzed(source, 'textDocument/didOpen', { textDocument: { uri: source.uri, languageId: source.language, version: source.version, text: source.text } });
	}
	async function change(source, text) {
		source.text = text;
		source.version++;
		return analyzed(source, 'textDocument/didChange', { textDocument: { uri: source.uri, version: source.version }, contentChanges: [{ text }] });
	}
	function target(source, needle, offset = 0) {
		return { textDocument: { uri: source.uri }, position: point(source.text, needle, offset) };
	}
	async function probe(label, method, params) {
		const record = { label, phase, serverGeneration, method, params };
		report.probes.push(record);
		try { record.result = await client.request(method, params); }
		catch (error) { record.error = { message: error.message, protocolError: error.protocolError }; }
		return record;
	}
	function result(record) {
		assert.ok(!record.error, `${record.label}: ${record.error?.message}`);
		return record.result;
	}
	function check(name, actual, expected, callback) {
		const record = { name, phase, actual, expected };
		report.cases.push(record);
		try { callback(); record.status = 'passed'; }
		catch (error) { record.status = 'failed'; record.failure = error.message; }
		console.log(`${record.status}: ${name}${record.failure ? ` — ${record.failure.split('\n')[0]}` : ''}`);
	}
	function assertLocations(actual, expected) {
		assert.deepStrictEqual(sorted(locations(actual)), sorted(expected));
	}
	function own(source, needle, token, offset = 0) {
		return { uri: source.uri, range: range(source, needle, token, offset) };
	}
	function assertReferenceSet(raw, expected) { assertLocations(result(raw), expected); }
	async function inspect(source) {
		const [name, type] = identities.get(source);
		const primary = target(source, 'solve(1)');
		const global = target(source, `${type} global =`, type.length + 1);
		const local = target(source, 'global +=');
		const raw = {};
		for (const method of ['hover', 'definition', 'declaration', 'typeDefinition', 'references', 'rename']) {
			raw[method] = await probe(`${name}: ${method}`, `textDocument/${method}`, {
				...primary,
				...(method === 'references' ? { context: { includeDeclaration: true } } : {}),
				...(method === 'rename' ? { newName: `renamed${name}` } : {})
			});
		}
		raw.global = await probe(`${name}: global hover`, 'textDocument/hover', global);
		raw.identity = await probe(`${name}: symbol identity`, 'textDocument/symbolInfo', primary);
		raw.mainIdentity = await probe(`${name}: main identity`, 'textDocument/symbolInfo', target(source, 'main(void)'));
		raw.globalIdentity = await probe(`${name}: global identity`, 'textDocument/symbolInfo', global);
		raw.signature = await probe(`${name}: signature`, 'textDocument/signatureHelp', target(source, 'solve(1)', 'solve('.length));
		raw.symbols = await probe(`${name}: document symbols`, 'textDocument/documentSymbol', { textDocument: { uri: source.uri } });
		raw.completion = await probe(`${name}: independent candidate completion`, 'textDocument/completion', target(source, `only${name}()`, 'only'.length));
		raw.members = await probe(`${name}: member completion`, 'textDocument/completion', target(source, `node.member${name}`, 'node.'.length));
		raw.localRefs = await probe(`${name}: shadowed local references`, 'textDocument/references', { ...local, context: { includeDeclaration: true } });
		raw.localRename = await probe(`${name}: shadowed local rename`, 'textDocument/rename', { ...local, newName: 'renamedLocal' });
		raw.globalRefs = await probe(`${name}: global references`, 'textDocument/references', { ...global, context: { includeDeclaration: true } });
		raw.actions = await probe(`${name}: code actions`, 'textDocument/codeAction', { textDocument: { uri: source.uri }, range: range(source, 'n + global', 'n + global'), context: { diagnostics: [] } });
		raw.nodeType = await probe(`${name}: node type definition`, 'textDocument/typeDefinition', target(source, 'node = {0}'));
		raw.mainDeclaration = await probe(`${name}: main declaration`, 'textDocument/declaration', target(source, 'main(void)'));
		const declaration = own(source, 'solve(int n)', 'solve');
		const call = own(source, 'solve(1)', 'solve');
		check(`${name}.hoverAndSignatureBelongToCurrentProgram`, { hover: raw.hover, signature: raw.signature, global: raw.global }, { type, documentation: `Primary solve belongs to ${name}` }, () => {
			assert.ok(plainHover(result(raw.hover)).includes(`Primary solve belongs to ${name}`));
			assert.ok(plainHover(result(raw.hover)).includes(`${type} solve(int n)`));
			assert.ok(plainHover(result(raw.global)).includes(`${type} global`));
			const signature = result(raw.signature);
			assert.ok(signature?.signatures?.some(item => item.label === `solve(int n) -> ${type}`));
			assert.strictEqual(signature.activeParameter, 0);
			if (source.language === 'cpp') { assert.ok(signature.signatures.some(item => item.label.includes('double n'))); }
		});
		check(`${name}.documentSymbolsKeepOwnTokenRanges`, raw.symbols, declaration, () => {
			const symbols = flattenedSymbols(result(raw.symbols));
			const symbol = symbols.find(item => item.name.startsWith('solve') && item.selectionRange.start.line === declaration.range.start.line);
			assert.ok(symbol);
			assert.deepStrictEqual(symbol.selectionRange, declaration.range);
			assert.ok(symbols.some(item => item.name === `member${name}`));
			assert.ok(!symbols.some(item => /^member/.test(item.name) && item.name !== `member${name}`));
		});
		check(`${name}.completionDoesNotDiscoverOtherPrograms`, raw.completion, `only${name}`, () => {
			const labels = completionItems(result(raw.completion)).map(item => item.label.trim());
			assert.ok(labels.some(label => label.startsWith(`only${name}`)));
			for (const [otherName] of identities.values()) {
				if (otherName !== name) { assert.ok(!labels.some(label => label.startsWith(`only${otherName}(`)), `Foreign completion: only${otherName}`); }
			}
		});
		check(`${name}.memberCompletionUsesOwnType`, raw.members, `member${name}`, () => {
			const labels = completionItems(result(raw.members)).map(item => item.label.trim());
			assert.ok(labels.some(label => label.startsWith(`member${name}`)));
			assert.ok(!labels.some(label => /^member/.test(label) && label !== `member${name}`));
		});
		for (const method of ['definition', 'declaration']) {
			check(`${name}.${method}TargetsOwnSolve`, raw[method], [declaration], () => assertLocations(result(raw[method]), [declaration]));
		}
		check(`${name}.referencesRawSemanticsStayInCurrentProgram`, raw.references, [declaration, call], () => assertReferenceSet(raw.references, [declaration, call]));
		check(`${name}.currentDocumentReferenceTokensAreAccurate`, raw.references, [declaration, call], () => assertLocations(locations(result(raw.references)).filter(item => item.uri === source.uri), [declaration, call]));
		check(`${name}.typeDefinitionUsesOwnSameNamedType`, raw.nodeType, [own(source, 'struct Node {', 'Node', 7)], () => assertLocations(result(raw.nodeType), [own(source, 'struct Node {', 'Node', 7)]));
		check(`${name}.mainDeclarationUsesOwnProgram`, raw.mainDeclaration, [own(source, 'main(void)', 'main')], () => assertLocations(result(raw.mainDeclaration), [own(source, 'main(void)', 'main')]));
		const localExpected = [own(source, 'int global = 3;', 'global', 4), own(source, 'global +=', 'global'), own(source, 'answer + global', 'global', 'answer + '.length)];
		check(`${name}.shadowedLocalReferencesHaveExactTokens`, raw.localRefs, localExpected, () => assertReferenceSet(raw.localRefs, localExpected));
		check(`${name}.globalReferencesExcludeLocalShadow`, raw.globalRefs, [own(source, `${type} global =`, 'global', type.length + 1), own(source, 'n + global', 'global', 4)], () => {
			assertReferenceSet(raw.globalRefs, [own(source, `${type} global =`, 'global', type.length + 1), own(source, 'n + global', 'global', 4)]);
		});
		for (const [label, editProbe, expected] of [['solve', raw.rename, [declaration, call]], ['local', raw.localRename, localExpected]]) {
			check(`${name}.${label}RenameRawSemantics`, editProbe, expected, () => {
				const entries = editEntries(result(editProbe));
				assert.deepStrictEqual(sorted(entries.map(item => ({ uri: item.uri, range: item.range }))), sorted(expected));
			});
			check(`${name}.${label}RenameCompleteRangeDecision`, editProbe, 'Whole edit accepted only if every change belongs to current document', () => {
				const edit = result(editProbe);
				const decision = completeEditScope(edit, source.uri);
				report.probes.push({ label: `${name}: ${label} complete edit decision`, result: decision, applied: false });
				assert.ok(['currentDocument', 'outOfScope'].includes(decision));
			});
		}
		check(`${name}.completionNeverAddsInclude`, raw.completion, 'no additionalTextEdits', () => {
			for (const item of completionItems(result(raw.completion))) { assert.deepStrictEqual(item.additionalTextEdits ?? [], []); }
		});
		const candidate = completionItems(raw.completion.result)[0];
		if (candidate && report.capabilities.completionProvider?.resolveProvider) {
			const resolved = await probe(`${name}: completion resolve`, 'completionItem/resolve', candidate);
			check(`${name}.resolvedCompletionNeverAddsInclude`, resolved, [], () => assert.deepStrictEqual(result(resolved).additionalTextEdits ?? [], []));
		}
		for (const action of raw.actions.result ?? []) {
			if (action.edit) { report.probes.push({ label: `${name}: action scope`, title: action.title, result: completeEditScope(action.edit, source.uri), edit: action.edit, applied: false }); }
		}
		const swap = (raw.actions.result ?? []).find(action => action.command === 'clangd.applyTweak' && action.arguments?.[0]?.tweakID === 'SwapBinaryOperands');
		check(`${name}.realCodeActionIsAvailable`, raw.actions, 'SwapBinaryOperands', () => { result(raw.actions); assert.ok(swap); });
		if (swap) {
			const before = report.finalWorkspaceEdits.length;
			executingSource = source;
			await probe(`${name}: execute operand swap`, 'workspace/executeCommand', { command: swap.command, arguments: swap.arguments });
			executingSource = undefined;
			const final = report.finalWorkspaceEdits.slice(before);
			check(`${name}.commandFinalEditHasExactOwnMeaning`, final, 'swap n + global within this source only; no disk edit', () => {
				assert.strictEqual(final.length, 1);
				assert.strictEqual(final[0].decision, 'currentDocument');
				assert.strictEqual(final[0].applied, false);
				const edits = editEntries(final[0].params.edit);
				assert.ok(edits.every(edit => edit.uri === source.uri));
				assert.strictEqual(applyToText(source.text, edits), source.text.replace('n + global', 'global + n'));
			});
		}
	}
	async function activeControl() {
		phase = 'reuse-one-open-document';
		await start();
		await open(a);
		client.notify('textDocument/didClose', { textDocument: { uri: a.uri } });
		await open(b);
		await inspect(b);
		await client.stop(); client = undefined;
		report.activeReadiness = [];
		phase = 'fresh-current-program-lifetime';
		for (const source of programs) {
			const started = performance.now();
			await start();
			// Only this program is opened. The included header is still parsed normally.
			await open(source);
			report.activeReadiness.push({ sourceUri: source.uri, serverGeneration, readyMilliseconds: Math.round(performance.now() - started) });
			await inspect(source);
			const expectedHeader = source.language === 'c' ? cHeader : header;
			const token = source.language === 'c' ? 'sharedCInline' : 'sharedInline';
			const raw = await probe('active program included header definition', 'textDocument/definition', target(source, `${token}(`));
			check(`${identities.get(source)[0]}.activeProgramKeepsIncludedHeaderNavigation`, raw, expectedHeader.uri, () => {
				const actual = locations(result(raw));
				assert.ok(actual.length > 0);
				assert.ok(actual.every(item => item.uri === expectedHeader.uri));
			});
			await client.stop(); client = undefined;
		}
		report.controlSummary = {
			reuseFailures: report.cases.filter(item => item.phase === 'reuse-one-open-document' && item.status === 'failed').map(item => item.name),
			freshLifetimeFailures: report.cases.filter(item => item.phase === 'fresh-current-program-lifetime' && item.status === 'failed').map(item => item.name)
		};
	}
	async function includedHeaders() {
		const probes = [
			[a, 'SharedNode included', 0, header, 'SharedNode', 'definition'],
			[a, 'sharedInline(sharedTemplate', 0, header, 'sharedInline', 'definition'],
			[a, 'sharedTemplate(1)', 0, header, 'sharedTemplate', 'definition'],
			[c, 'SharedCNode included', 0, cHeader, 'SharedCNode', 'definition'],
			[c, 'sharedCInline(1)', 0, cHeader, 'sharedCInline', 'definition'],
			[a, 'node = {0}', 0, a, 'Node', 'typeDefinition']
		];
		for (const [source, needle, offset, expectedSource, token, method] of probes) {
			const raw = await probe(`include/${needle}/${method}`, `textDocument/${method}`, target(source, needle, offset));
			check(`includedHeaders.${needle}.${method}`, raw, { uri: expectedSource.uri, token }, () => {
				const actual = locations(result(raw));
				assert.ok(actual.length > 0);
				for (const item of actual) {
					assert.strictEqual(item.uri, expectedSource.uri);
					const line = expectedSource.text.split('\n')[item.range.start.line];
					assert.strictEqual(line.slice(item.range.start.character, item.range.end.character), token);
				}
			});
		}
		const standard = await probe('standard vector definition', 'textDocument/definition', target(a, 'vector<int>'));
		check('includedHeaders.standardLibraryDefinitionIsReal', standard, 'existing bundled vector header', () => {
			const actual = locations(result(standard));
			assert.ok(actual.length > 0);
			for (const item of actual) { assert.ok(fs.statSync(fileURLToPath(item.uri)).isFile()); assert.ok(!sources.has(item.uri)); }
		});
		const paths = await probe('manual include completion', 'textDocument/completion', target(a, 'shared.h', 3));
		check('includedHeaders.manualPathCompletion', paths, 'shared.h', () => assert.ok(completionItems(result(paths)).some(item => item.label.includes('shared.h'))));
		const members = await probe('standard vector member completion', 'textDocument/completion', target(a, 'data.size()', 'data.'.length));
		check('includedHeaders.standardLibraryMembers', members, 'size', () => assert.ok(completionItems(result(members)).some(item => item.label.trim().startsWith('size'))));
		const headerRename = await probe('shared header rename from source', 'textDocument/rename', { ...target(a, 'sharedInline(sharedTemplate'), newName: 'changedSharedInline' });
		check('includedHeaders.crossDocumentEditRejectedWhole', headerRename, 'outOfScope', () => assert.strictEqual(completeEditScope(result(headerRename), a.uri), 'outOfScope'));
		const headerSymbols = await probe('opened header document symbols', 'textDocument/documentSymbol', { textDocument: { uri: header.uri } });
		check('includedHeaders.openedHeaderIsOwnDocument', headerSymbols, ['SharedNode', 'sharedInline', 'sharedTemplate'], () => {
			const names = flattenedSymbols(result(headerSymbols)).map(item => item.name);
			for (const name of ['SharedNode', 'sharedInline', 'sharedTemplate']) { assert.ok(names.some(item => item.startsWith(name))); }
			assert.ok(!names.some(item => item.startsWith('onlyA')));
		});
	}
	async function freshLifetime() {
		phase = 'continuous-current-program-lifetime';
		for (const source of [a, b, a, cellA, header, cellC, a]) {
			if (client) { await client.stop(); client = undefined; }
			await start();
			const symbols = await open(source);
			if (source === header) {
				check('lifetime.headerBecomesCurrentDocument', symbols, 'sharedInline without solve', () => {
					const names = flattenedSymbols(symbols).map(item => item.name);
					assert.ok(names.some(name => name.startsWith('sharedInline')));
					assert.ok(!names.some(name => name.startsWith('solve')));
				});
			} else {
				await inspect(source);
				if (canonicalDocument && source === a) {
					const standard = await probe('canonical standard header', 'textDocument/definition', target(a, 'vector<int>'));
					check('canonical.standardHeaderIsReadable', standard, 'real vector header', () => {
						assert.ok(locations(result(standard)).length);
						for (const item of locations(result(standard))) { assert.ok(fs.statSync(fileURLToPath(item.uri)).isFile()); }
					});
					const local = await probe('canonical local header', 'textDocument/definition', target(a, 'sharedInline(sharedTemplate'));
					check('canonical.localHeaderIsReadable', local, header.uri, () => assert.ok(locations(result(local)).some(item => item.uri === header.uri)));
					const formatted = await probe('canonical formatting', 'textDocument/formatting', { textDocument: { uri: a.uri }, options: { tabSize: 2, insertSpaces: true } });
					check('canonical.formattingUsesSameDocument', formatted, 'Google formatting edits', () => assert.ok(Array.isArray(result(formatted))));
				}
			}
		}
		const original = a.text;
		await change(a, original.replace('int global = 11;', 'long long global = 99;'));
		const dirty = await probe('lifetime dirty hover', 'textDocument/hover', target(a, 'long long global', 10));
		check('lifetime.dirtyTextSurvivesSwitches', dirty, 'long long global', () => assert.ok(plainHover(result(dirty)).includes('long long global')));
		await change(a, original);
		const controller = new AbortController();
		const cancelled = client.request('textDocument/completion', target(a, 'node.memberA', 5), 20000, controller.signal)
			.then(value => ({ result: value }), error => ({ error: error.protocolError ?? error.message }));
		controller.abort();
		report.probes.push({ label: 'cancel in-flight completion before lifetime replacement', ...(await cancelled) });
		await client.stop(); client = undefined;
		configurations.set(a.uri, ['-DGATE_OPTION']);
		await start();
		const configured = await open(a);
		check('lifetime.configurationRebuildUsesLatestMacro', configured, 'configuredLong only', () => {
			const names = flattenedSymbols(configured).map(item => item.name);
			assert.ok(names.includes('configuredLong')); assert.ok(!names.includes('configuredShort'));
		});
		await inspect(a);
		await client.stop(); client = undefined;
		configurations.delete(a.uri);
		await start(); await open(b); await inspect(b);
		// These assertions prove protocol lifetime semantics. Production latest-selection,
		// cancellation and late-result guards are separately exercised by Node/native tests.
	}
	async function lifecycle() {
		const original = a.text;
		await change(a, a.text.replace('int global = 11;', 'long long global = 99;'));
		const dirty = await probe('dirty content hover', 'textDocument/hover', target(a, 'long long global', 10));
		check('lifecycle.unsavedContentWins', dirty, 'long long global', () => assert.ok(plainHover(result(dirty)).includes('long long global')));
		await change(a, original);
		configurations.set(a.uri, ['-DGATE_OPTION']); configure();
		const configured = await change(a, a.text);
		check('lifecycle.configurationMacroWins', configured, 'configuredLong', () => {
			const names = flattenedSymbols(configured).map(item => item.name);
			assert.ok(names.includes('configuredLong')); assert.ok(!names.includes('configuredShort'));
		});
		configurations.delete(a.uri); configure();
		await change(a, a.text);
		client.notify('textDocument/didClose', { textDocument: { uri: cellC.uri } });
		const reopened = await open(cellC);
		check('lifecycle.closeReopenKeepsOwnSymbols', reopened, 'onlyCellC', () => assert.ok(flattenedSymbols(reopened).some(item => item.name.startsWith('onlyCellC'))));
		client.notify('textDocument/didClose', { textDocument: { uri: cellB.uri } });
		const oldUri = cellB.uri;
		const renamedFile = path.join(path.dirname(cellB.file), 'renamed-cell-b.cpp');
		fs.renameSync(cellB.file, renamedFile);
		sources.delete(oldUri); cellB.file = renamedFile; cellB.uri = pathToFileURL(renamedFile).href; sources.set(cellB.uri, cellB);
		configure(); await open(cellB);
		const moved = await probe('renamed file definition', 'textDocument/definition', target(cellB, 'solve(1)'));
		check('lifecycle.renamedDocumentUsesNewUri', moved, own(cellB, 'solve(int n)', 'solve'), () => assertLocations(result(moved), [own(cellB, 'solve(int n)', 'solve')]));
		client.notify('textDocument/didClose', { textDocument: { uri: b.uri } });
		fs.unlinkSync(b.file); sources.delete(b.uri); configure();
		const afterDelete = await probe('references after peer delete', 'textDocument/references', { ...target(a, 'solve(1)'), context: { includeDeclaration: true } });
		check('lifecycle.deletedPeerCannotLeakIntoReferences', afterDelete, [own(a, 'solve(int n)', 'solve'), own(a, 'solve(1)', 'solve')], () => assertReferenceSet(afterDelete, [own(a, 'solve(int n)', 'solve'), own(a, 'solve(1)', 'solve')]));
		client.notify('textDocument/didClose', { textDocument: { uri: cellA.uri } });
		cellA.language = 'c'; cellA.text = program('ChangedC', 'int', 77, true); cellA.version++;
		configure();
		const changedLanguage = await open(cellA);
		check('lifecycle.languageChangeDropsOldCppSymbols', changedLanguage, 'onlyChangedC', () => {
			const names = flattenedSymbols(changedLanguage).map(item => item.name);
			assert.ok(names.some(item => item.startsWith('onlyChangedC'))); assert.ok(!names.some(item => item.startsWith('onlyCellA')));
		});
		await client.stop(); client = undefined;
		await start();
		for (const source of [...sources.values()].reverse()) { await open(source); }
		const afterRestart = await probe('references after restart reverse order', 'textDocument/references', { ...target(a, 'solve(1)'), context: { includeDeclaration: true } });
		check('lifecycle.restartAndReverseOpenOrderPreserveOwnership', afterRestart, [own(a, 'solve(int n)', 'solve'), own(a, 'solve(1)', 'solve')], () => assertReferenceSet(afterRestart, [own(a, 'solve(int n)', 'solve'), own(a, 'solve(1)', 'solve')]));
	}
	try {
		if (currentLifetime) {
			await freshLifetime();
		} else if (activeProgramControl) {
			await activeControl();
		} else {
			await start();
			for (const source of sources.values()) { await open(source); }
			for (const source of programs) { await inspect(source); }
			await includedHeaders();
			await lifecycle();
		}
	} catch (error) {
		report.executionFailure = { message: error.message, stack: error.stack };
		console.error(error.stack);
	} finally {
		if (client) { await client.stop(); }
		report.passed = report.cases.filter(item => item.status === 'passed').length;
		report.failed = report.cases.filter(item => item.status === 'failed').length;
		report.status = report.executionFailure ? 'execution-failed' : report.failed ? 'semantic-gate-failed' : 'passed';
		if (activeProgramControl && !report.executionFailure) {
			report.status = report.controlSummary.freshLifetimeFailures.length ? 'active-lifetime-control-failed' : 'active-lifetime-control-passed';
		}
		const output = JSON.stringify(report, null, 2);
		fs.writeFileSync(path.join(runDirectory, 'report.json'), output);
		fs.writeFileSync(path.join(evidence, `${reportName}-report.json`), output);
		// fixtureRoot is the exact mkdtemp result owned by this invocation; evidence is retained.
		assert.strictEqual(path.dirname(fixtureRoot), os.tmpdir());
		assert.ok(path.basename(fixtureRoot).startsWith('becoder-current-document-'));
		fs.rmSync(fixtureRoot, { recursive: true, force: true });
		console.log(`${report.status}: ${report.passed} passed, ${report.failed} failed; ${runDirectory}`);
	}
	if (!['passed', 'active-lifetime-control-passed'].includes(report.status)) { process.exitCode = 1; }
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });
