/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { createRequire } = require('module');
const { startClangd } = require('./client.cts');

const repository = path.resolve(__dirname, '../../../..');
const evidence = path.join(repository, '.superpowers/sdd/2026-12-04-c-cpp-editing-navigation');
const args = process.argv.slice(2);
const partitionControl = args.includes('--partition-control');
function argument(name) {
	const index = args.indexOf(name);
	assert.ok(index >= 0 && args[index + 1], `Missing ${name}`);
	const filename = path.resolve(repository, args[index + 1]);
	assert.ok(fs.statSync(filename).isFile(), `Missing executable: ${filename}`);
	return filename;
}
function loadManagedCommands() {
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
function managedEnvironment(root, clangd, compiler) {
	const environment = {};
	for (const name of ['SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'OS', 'PATHEXT', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS']) {
		if (process.env[name]) { environment[name] = process.env[name]; }
	}
	for (const [name, relative] of Object.entries({ TEMP: 'tmp', TMP: 'tmp', USERPROFILE: 'user', LOCALAPPDATA: 'user/local', APPDATA: 'user/roaming', XDG_CONFIG_HOME: 'user/config' })) {
		environment[name] = path.join(root, relative);
		fs.mkdirSync(environment[name], { recursive: true });
	}
	const systemRoot = process.env.SystemRoot;
	assert.ok(systemRoot, 'Windows SystemRoot is required by the bundled toolchain');
	Object.assign(environment, {
		HOME: environment.USERPROFILE,
		HOMEDRIVE: path.parse(environment.USERPROFILE).root.slice(0, 2),
		HOMEPATH: environment.USERPROFILE.slice(2),
		PATH: [path.dirname(clangd), path.dirname(compiler), path.join(systemRoot, 'System32')].join(path.delimiter)
	});
	return environment;
}
function locationUris(locations) {
	return [...new Set((locations ?? []).map(item => item.uri ?? item.targetUri))].sort();
}
function editUris(edit) {
	return [...new Set([
		...Object.keys(edit?.changes ?? {}),
		...(edit?.documentChanges ?? []).map(change => change.textDocument?.uri).filter(Boolean)
	])].sort();
}
function assertTokenRange(source, range, token) {
	const lines = source.text.split('\n');
	assert.strictEqual(range.start.line, range.end.line);
	assert.strictEqual(lines[range.start.line].slice(range.start.character, range.end.character), token);
}
function position(text, token, occurrence = 0) {
	let index = -1;
	for (let i = 0; i <= occurrence; i++) { index = text.indexOf(token, index + 1); }
	assert.ok(index >= 0, `Fixture token not found: ${token}`);
	const before = text.slice(0, index);
	const lines = before.split('\n');
	return { line: lines.length - 1, character: lines.at(-1).length };
}

async function main() {
	const clangd = argument('--clangd');
	const compiler = argument('--compiler');
	argument('--gcc');
	const commands = loadManagedCommands();
	fs.mkdirSync(evidence, { recursive: true });
	const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-language-gate-'));
	const report = {
		command: process.argv, fixtureRoot, clangd, compiler,
		arguments: commands.managedClangdArguments(), fixtures: {}, cases: [],
		gates: { independentPrograms: 'not-run', sharedHeader: 'not-run', independentCells: 'not-run', lifecycle: 'not-run', nativeCellEdits: 'not-run' }
	};
	const serverRoot = path.join(fixtureRoot, 'workspace');
	fs.mkdirSync(serverRoot);
	const sources = new Map();
	function fixture(relative, text, sourceUri) {
		const file = path.join(serverRoot, relative);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, text);
		const item = { file, uri: pathToFileURL(file).href, text, sourceUri };
		sources.set(item.uri, item);
		report.fixtures[relative] = item;
		return item;
	}
	const program = 'int global = 1;\nint solve(int n) { return n + global; }\nint main() { return solve(global); }\n';
	const a = fixture('independent/a.cpp', program);
	const b = fixture('independent/b.cpp', program.replace('= 1', '= 2'));
	const header = fixture('shared/shared.h', '#pragma once\nint sharedSolve(int n);\n');
	const impl = fixture('shared/impl.cpp', '#include "shared.h"\nint sharedSolve(int n) { return n + 1; }\n');
	const use = fixture('shared/use.cpp', '#include "shared.h"\nint main() { return sharedSolve(2); }\n');
	const cellA = fixture('cells/notebook-a/cell-a.cpp', program, 'vscode-notebook-cell:/probe/a.bcnb#cell-a');
	const cellB = fixture('cells/notebook-b/cell-b.cpp', program, 'vscode-notebook-cell:/probe/b.bcnb#cell-b');
	let client;
	async function capture(label, method, params) {
		try {
			const result = await client.request(method, params);
			return { label, method, params, result };
		} catch (error) {
			return { label, method, params, error: { message: error.message, protocolError: error.protocolError } };
		}
	}
	async function semanticResults(source) {
		const point = position(source.text, 'solve', 1);
		const target = { textDocument: { uri: source.uri }, position: point };
		const definition = await capture('definition', 'textDocument/definition', target);
		const references = await capture('references', 'textDocument/references', { ...target, context: { includeDeclaration: true } });
		const rename = await capture('rename', 'textDocument/rename', { ...target, newName: 'renamedSolve' });
		const prepare = await capture('prepareCallHierarchy', 'textDocument/prepareCallHierarchy', target);
		const incoming = [];
		for (const item of prepare.result ?? []) {
			incoming.push(await capture('incomingCalls', 'callHierarchy/incomingCalls', { item }));
		}
		return { definition, references, rename, prepare, incoming };
	}
	async function check(name, gate, callback) {
		const record = { name, status: 'running' };
		report.cases.push(record);
		try {
			await callback(record);
			record.status = 'passed';
			report.gates[gate] = 'passed';
		} catch (error) {
			record.status = 'failed';
			record.failure = error.message;
			report.gates[gate] = 'failed';
		}
		console.log(`${record.status}: ${name}${record.failure ? `\n${record.failure}` : ''}`);
	}
	try {
		client = await startClangd({
			executable: clangd, arguments: report.arguments, root: serverRoot,
			fallbackFlags: commands.managedClangdFallbackFlags(compiler),
			environment: managedEnvironment(fixtureRoot, clangd, compiler),
			logPath: path.join(evidence, 'clangd-isolation.stderr.log'),
			transcriptPath: path.join(evidence, 'clangd-isolation.transcript.json')
		});
		report.capabilities = client.initializeResult.capabilities;
		const database = {};
		for (const source of sources.values()) {
			database[source.file] = commands.managedClangdCompileCommand(source.file, 'cpp', compiler);
		}
		report.compilationDatabaseChanges = database;
		client.notify('workspace/didChangeConfiguration', { settings: { compilationDatabaseChanges: database } });
		// Await actual AST/index notifications, not a fixed delay. Idle follows dynamic index updates.
		for (const source of sources.values()) {
			const after = client.notifications.length;
			client.notify('textDocument/didOpen', { textDocument: { uri: source.uri, languageId: 'cpp', version: 1, text: source.text } });
			await client.request('textDocument/documentSymbol', { textDocument: { uri: source.uri } });
			await client.waitForNotification(message => message.method === 'textDocument/clangd.fileStatus' && message.params.uri === source.uri && message.params.state === 'idle', after);
		}
		report.symbolIdentities = [];
		for (const source of [a, b, cellA, cellB]) {
			for (const token of ['solve', 'main', 'global']) {
				report.symbolIdentities.push(await capture(`${source.uri}: ${token}`, 'textDocument/symbolInfo', {
					textDocument: { uri: source.uri }, position: position(source.text, token)
				}));
			}
		}
		await check('independentProgramsDoNotShareSemanticResults', 'independentPrograms', async record => {
			record.actual = await semanticResults(a);
			record.workspaceSymbols = await client.request('workspace/symbol', { query: 'solve' });
			const checks = [];
			for (const [uri, edits] of Object.entries(record.actual.rename.result?.changes ?? {})) {
				for (const edit of edits) { assertTokenRange(sources.get(uri), edit.range, 'solve'); }
			}
			for (const [label, actual] of [['definitions', locationUris(record.actual.definition.result)], ['references', locationUris(record.actual.references.result)], ['rename', editUris(record.actual.rename.result)]]) {
				try { assert.deepStrictEqual(actual, [a.uri]); } catch (error) { checks.push(`${label}: ${error.message}`); }
			}
			const incomingUris = [...new Set(record.actual.incoming.flatMap(call => (call.result ?? []).map(item => item.from.uri)))].sort();
			try { assert.deepStrictEqual(incomingUris, [a.uri]); } catch (error) { checks.push(`incoming calls: ${error.message}`); }
			const symbols = locationUris((record.workspaceSymbols ?? []).map(symbol => symbol.location));
			try { assert.ok(symbols.includes(a.uri) && symbols.includes(b.uri), 'Workspace search must discover both independent programs'); } catch (error) { checks.push(error.message); }
			assert.deepStrictEqual(checks, []);
		});
		await check('sharedHeaderRetainsRealCrossFileReferences', 'sharedHeader', async record => {
			const target = { textDocument: { uri: use.uri }, position: position(use.text, 'sharedSolve') };
			record.references = await capture('shared references including declarations', 'textDocument/references', { ...target, context: { includeDeclaration: true } });
			record.uses = await capture('shared references excluding declarations', 'textDocument/references', { ...target, context: { includeDeclaration: false } });
			record.definition = await capture('shared definition', 'textDocument/definition', target);
			record.rename = await capture('shared rename', 'textDocument/rename', { ...target, newName: 'sharedRenamed' });
			assert.deepStrictEqual(locationUris(record.references.result), [header.uri, impl.uri, use.uri].sort());
			assert.deepStrictEqual(locationUris(record.uses.result), [use.uri]);
			assert.ok(locationUris(record.definition.result).includes(impl.uri));
			assert.deepStrictEqual(editUris(record.rename.result), [header.uri, impl.uri, use.uri].sort());
			for (const item of record.references.result) { assertTokenRange(sources.get(item.uri), item.range, 'sharedSolve'); }
			for (const [uri, edits] of Object.entries(record.rename.result.changes)) {
				for (const edit of edits) { assertTokenRange(sources.get(uri), edit.range, 'sharedSolve'); }
			}
		});
		await check('independentCellsDoNotShareEdits', 'independentCells', async record => {
			record.actual = await semanticResults(cellA);
			record.identityMap = { [cellA.uri]: cellA.sourceUri, [cellB.uri]: cellB.sourceUri };
			const checks = [];
			for (const [label, uris] of [['definition', locationUris(record.actual.definition.result)], ['references', locationUris(record.actual.references.result)], ['rename', editUris(record.actual.rename.result)]]) {
				try { assert.deepStrictEqual(uris, [cellA.uri]); } catch (error) { checks.push(`${label}: ${error.message}`); }
			}
			const incomingUris = [...new Set(record.actual.incoming.flatMap(call => (call.result ?? []).map(item => item.from.uri)))].sort();
			try { assert.deepStrictEqual(incomingUris, [cellA.uri]); } catch (error) { checks.push(`incoming calls: ${error.message}`); }
			assert.deepStrictEqual(checks, []);
		});
		if (partitionControl) {
			await client.stop();
			client = undefined;
			report.partitionControl = [];
			// Test-only counterfactual: independent compile units never enter one index.
			// Shared declarations are queried separately, not inferred from a common basename/USR.
			const discovered = [];
			for (const [label, members] of [
				['program-a', [a]], ['program-b', [b]], ['cell-a', [cellA]], ['cell-b', [cellB]],
				['shared-declaration-control', [header, impl, use]]
			]) {
				const control = { label, status: 'running', members: members.map(item => item.uri) };
				report.partitionControl.push(control);
				const started = performance.now();
				client = await startClangd({
					executable: clangd, arguments: report.arguments, root: serverRoot,
					fallbackFlags: commands.managedClangdFallbackFlags(compiler),
					environment: managedEnvironment(path.join(fixtureRoot, label), clangd, compiler),
					logPath: path.join(evidence, `clangd-${label}.stderr.log`),
					transcriptPath: path.join(evidence, `clangd-${label}.transcript.json`)
				});
				try {
					const changes = {};
					for (const source of members) { changes[source.file] = database[source.file]; }
					client.notify('workspace/didChangeConfiguration', { settings: { compilationDatabaseChanges: changes } });
					for (const source of members) {
						const after = client.notifications.length;
						client.notify('textDocument/didOpen', { textDocument: { uri: source.uri, languageId: 'cpp', version: 1, text: source.text } });
						await client.request('textDocument/documentSymbol', { textDocument: { uri: source.uri } });
						await client.waitForNotification(message => message.method === 'textDocument/clangd.fileStatus' && message.params.uri === source.uri && message.params.state === 'idle', after);
					}
					if (members.length === 1) {
						const source = members[0];
						control.actual = await semanticResults(source);
						assert.deepStrictEqual(locationUris(control.actual.definition.result), [source.uri]);
						assert.deepStrictEqual(locationUris(control.actual.references.result), [source.uri]);
						assert.deepStrictEqual(editUris(control.actual.rename.result), [source.uri]);
						for (const incoming of control.actual.incoming) {
							assert.deepStrictEqual([...new Set(incoming.result.map(item => item.from.uri))], [source.uri]);
						}
						control.workspaceSymbols = await client.request('workspace/symbol', { query: 'solve' });
						assert.deepStrictEqual(locationUris(control.workspaceSymbols.map(symbol => symbol.location)), [source.uri]);
						discovered.push(...control.workspaceSymbols);
					} else {
						const target = { textDocument: { uri: use.uri }, position: position(use.text, 'sharedSolve') };
						control.references = await capture('partition shared references', 'textDocument/references', { ...target, context: { includeDeclaration: true } });
						control.definition = await capture('partition shared definition', 'textDocument/definition', target);
						control.rename = await capture('partition shared rename', 'textDocument/rename', { ...target, newName: 'sharedRenamed' });
						assert.deepStrictEqual(locationUris(control.references.result), [header.uri, impl.uri, use.uri].sort());
						assert.ok(locationUris(control.definition.result).includes(impl.uri));
						assert.deepStrictEqual(editUris(control.rename.result), [header.uri, impl.uri, use.uri].sort());
					}
					control.status = 'passed';
				} catch (error) {
					control.status = 'failed';
					control.failure = error.message;
				} finally {
					control.elapsedMs = Math.round(performance.now() - started);
					await client.stop();
					client = undefined;
				}
				console.log(`partition control ${control.status}: ${label}`);
			}
			report.partitionDiscovery = discovered;
			assert.deepStrictEqual(locationUris(discovered.map(symbol => symbol.location)), [a.uri, b.uri, cellA.uri, cellB.uri].sort());
		}
		report.blocked = report.cases.some(item => item.status === 'failed');
		report.unverified = ['rename/delete/config/restart lifecycle', 'native Notebook auto-include/edit/undo'];
	} finally {
		if (client) { await client.stop(); }
		// Remove only the root returned by this invocation's mkdtemp, never a user directory.
		assert.ok(path.dirname(fixtureRoot) === os.tmpdir() && path.basename(fixtureRoot).startsWith('becoder-language-gate-'));
		fs.rmSync(fixtureRoot, { recursive: true, force: true });
		fs.writeFileSync(path.join(evidence, partitionControl ? 'isolation-partition-control-report.json' : 'isolation-report.json'), JSON.stringify(report, null, 2));
	}
	console.log(`Evidence: ${path.join(evidence, partitionControl ? 'isolation-partition-control-report.json' : 'isolation-report.json')}`);
	if (report.blocked) { process.exitCode = 1; }
}

main().catch(error => {
	console.error(error);
	process.exitCode = 1;
});
