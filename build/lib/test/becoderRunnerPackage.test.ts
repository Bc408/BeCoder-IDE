/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { suite, test } from 'node:test';

const repositoryRoot = path.resolve(import.meta.dirname, '../../..');
const source = fs.readFileSync(path.join(repositoryRoot, 'build/azure-pipelines/win32/verify-becoder-package.ps1'), 'utf8');
const assertion = source.match(/^\$runnerCommands = [\s\S]*?(?=^\$runnerBundle = )/m)?.[0];
assert.ok(assertion, 'Runner package manifest validation is missing');
interface RunnerManifest {
	contributes: {
		commands: { command: string }[];
		submenus: { id: string; label: string; icon: string }[];
		menus: Record<string, { command?: string; submenu?: string; when?: string; group?: string }[]>;
	};
}
const manifest: RunnerManifest = JSON.parse(fs.readFileSync(path.join(repositoryRoot, 'extensions/danielpinto8zz6.c-cpp-compile-run/package.json'), 'utf8'));

function verify(candidate: RunnerManifest) {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		BECODER_RUNNER_ASSERTION: Buffer.from(assertion!, 'utf8').toString('base64'),
		BECODER_RUNNER_MANIFEST: Buffer.from(JSON.stringify(candidate), 'utf8').toString('base64')
	};
	delete env.PSModulePath;
	return spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', [
		'$ErrorActionPreference = \'Stop\'',
		'$runnerManifest = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:BECODER_RUNNER_MANIFEST)) | ConvertFrom-Json',
		'try { Invoke-Expression ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:BECODER_RUNNER_ASSERTION))) } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 17 }'
	].join('; ')], { encoding: 'utf8', env, windowsHide: true, timeout: 15_000 });
}

suite('Runner packaged menu verification', { skip: process.platform !== 'win32' }, () => {
	test('accepts the current split Run menu without requiring two title buttons', () => {
		const result = verify(manifest);
		assert.ifError(result.error);
		assert.strictEqual(result.status, 0, result.stdout + result.stderr);
	});

	const invalid: [string, (candidate: RunnerManifest) => void][] = [
		['missing command registration', candidate => candidate.contributes.commands.pop()],
		['missing title entry', candidate => candidate.contributes.menus['editor/title'] = []],
		['two direct title buttons', candidate => candidate.contributes.menus['editor/title'] = [{ command: 'becoder.runner.run' }, { command: 'becoder.runner.runWithInput' }]],
		['duplicate title entry', candidate => candidate.contributes.menus['editor/title'].push(candidate.contributes.menus['editor/title'][0])],
		['title referring to a different menu', candidate => candidate.contributes.menus['editor/title'][0].submenu = 'other.menu'],
		['unconditional title entry', candidate => delete candidate.contributes.menus['editor/title'][0].when],
		['missing submenu definition', candidate => candidate.contributes.submenus = []],
		['duplicate submenu definition', candidate => candidate.contributes.submenus.push(candidate.contributes.submenus[0])],
		['wrong submenu icon', candidate => candidate.contributes.submenus[0].icon = '$(file)'],
		['missing Run With Input entry', candidate => candidate.contributes.menus['becoder.runner.runMenu'].pop()],
		['reversed menu command order', candidate => candidate.contributes.menus['becoder.runner.runMenu'].reverse()],
		['extra menu command', candidate => candidate.contributes.menus['becoder.runner.runMenu'].push({ command: 'other.command' })],
		['nested submenu replacing a command', candidate => candidate.contributes.menus['becoder.runner.runMenu'][0] = { submenu: 'other.menu' }],
		['groups changing the rendered order', candidate => candidate.contributes.menus['becoder.runner.runMenu'][0].group = 'navigation@3']
	];
	for (const [name, mutate] of invalid) {
		test(`rejects ${name}`, () => {
			const candidate = structuredClone(manifest);
			mutate(candidate);
			const result = verify(candidate);
			assert.ifError(result.error);
			assert.strictEqual(result.status, 17, result.stdout + result.stderr);
			assert.match(result.stderr, /packaged (?:Runner|editor title)/);
		});
	}
});
