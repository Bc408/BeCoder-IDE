/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { suite, test } from 'node:test';

const repositoryRoot = path.resolve(import.meta.dirname, '../../..');
const source = fs.readFileSync(path.join(repositoryRoot, 'build/azure-pipelines/win32/verify-becoder-package.ps1'), 'utf8');
function section(start: string, end: string): string {
	const from = source.indexOf(start);
	const to = source.indexOf(end, from);
	assert.ok(from >= 0 && to > from, `Missing package verification section: ${start}`);
	return source.slice(from, to);
}
const assertions = {
	gcc: section('$gccDiagnosticsPath = ', '$runnerPath = '),
	clangd: section('$clangdExtensionPath = ', 'foreach ($module in @('),
	settings: section('$setupManifest = ', '$setupProperties = ')
};
const gccBundle = 'becoder.gcc-diagnostics/out/extension.js';
const clangdBundle = 'llvm-vs-code-extensions.vscode-clangd/out/bundle.js';
const setupManifest = 'becoder.setup/package.json';
const diagnosticHeader = 'becoder.gcc-diagnostics/resources/diagnostic-include/bits/debugger.h';
const inputPaths = [
	gccBundle, 'becoder.gcc-diagnostics/package.json', diagnosticHeader,
	clangdBundle, 'llvm-vs-code-extensions.vscode-clangd/package.json', setupManifest
];

function verify(kind: keyof typeof assertions, mutate?: (files: Map<string, string>) => void) {
	// Use production bundles in a clean fixture, without stale standalone compilerRunner.js output.
	const files = new Map(inputPaths.map(file => [file, fs.readFileSync(path.join(repositoryRoot, 'extensions', file), 'utf8')]));
	mutate?.(files);
	const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-compiler-package-'));
	try {
		for (const [file, contents] of files) {
			const destination = path.join(fixtureRoot, 'extensions', file);
			fs.mkdirSync(path.dirname(destination), { recursive: true });
			fs.writeFileSync(destination, '\uFEFF' + contents);
		}
		const env: NodeJS.ProcessEnv = {
			...process.env,
			BECODER_COMPILER_FIXTURE: fixtureRoot,
			BECODER_COMPILER_ASSERTION: Buffer.from(assertions[kind], 'utf8').toString('base64')
		};
		delete env.PSModulePath;
		return spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', [
			'$ErrorActionPreference = \'Stop\'',
			'[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
			'$appPath = $env:BECODER_COMPILER_FIXTURE',
			'try { Invoke-Expression ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:BECODER_COMPILER_ASSERTION))) } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 17 }'
		].join('; ')], { encoding: 'utf8', env, windowsHide: true, timeout: 15_000 });
	} finally {
		fs.rmSync(fixtureRoot, { recursive: true, force: true });
	}
}

suite('Compiler package verification', { skip: process.platform !== 'win32' }, () => {
	for (const kind of ['gcc', 'clangd', 'settings'] as const) {
		test(`accepts current production ${kind} without legacy build output`, () => {
			const result = verify(kind);
			assert.ifError(result.error);
			assert.strictEqual(result.status, 0, result.stdout + result.stderr);
		});
	}

	const invalid: [keyof typeof assertions, string, (files: Map<string, string>) => void, RegExp][] = [
		['gcc', 'missing production entry', files => files.delete(gccBundle), /extension\.js/],
		['gcc', 'missing SARIF argument', files => files.set(gccBundle, files.get(gccBundle)!.replaceAll('-fdiagnostics-format=sarif-stderr', 'removed-sarif')), /boundary argument: -fdiagnostics-format=sarif-stderr/],
		['gcc', 'missing debugger isolation argument', files => files.set(gccBundle, files.get(gccBundle)!.replaceAll('-DDEBUGER_H', 'removed-isolation')), /namespace-isolation content: -DDEBUGER_H/],
		['gcc', 'missing debugger isolation header', files => files.delete(diagnosticHeader), /debugger isolation header/],
		['clangd', 'enabled background indexing', files => files.set(clangdBundle, files.get(clangdBundle)! + '\n"--background-index=true"'), /forbidden argument: --background-index/],
		['clangd', 'bare background index switch', files => files.set(clangdBundle, files.get(clangdBundle)! + '\n"--background-index"'), /forbidden argument: --background-index/],
		['clangd', 'malformed background index switch', files => files.set(clangdBundle, files.get(clangdBundle)! + '\n"--background-index=falsee"'), /forbidden argument: --background-index/],
		['clangd', 'enabled all-scopes completion', files => files.set(clangdBundle, files.get(clangdBundle)! + '\n"--all-scopes-completion=true"'), /forbidden argument: --all-scopes-completion/],
		['clangd', 'automatic header insertion', files => files.set(clangdBundle, files.get(clangdBundle)!.replaceAll('--header-insertion=never', '--header-insertion=iwyu')), /missing managed argument: --header-insertion=never/],
		['clangd', 'external driver query', files => files.set(clangdBundle, files.get(clangdBundle)! + '\n"--query-driver=external"'), /forbidden argument: --query-driver/]
	];
	for (const key of ['becoder.runner.cStandard', 'becoder.runner.cppStandard', 'becoder.runner.cFlags', 'becoder.runner.cppFlags']) {
		invalid.push(['settings', `${key} with workspace scope`, files => {
			const manifest = JSON.parse(files.get(setupManifest)!);
			manifest.contributes.configuration.properties[key].scope = 'resource';
			files.set(setupManifest, JSON.stringify(manifest));
		}, /personal compiler setting/]);
	}
	invalid.push(['settings', 'changed contest flag defaults', files => {
		const manifest = JSON.parse(files.get(setupManifest)!);
		manifest.contributes.configuration.properties['becoder.runner.cFlags'].default = ['-O2'];
		files.set(setupManifest, JSON.stringify(manifest));
	}, /contest profile/]);
	for (const [kind, name, mutate, error] of invalid) {
		test(`rejects ${name}`, () => {
			const result = verify(kind, mutate);
			assert.ifError(result.error);
			assert.strictEqual(result.status, 17, result.stdout + result.stderr);
			assert.match(result.stderr, error);
		});
	}
});
