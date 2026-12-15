/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { runTests } = require('@vscode/test-electron');
const root = path.resolve(__dirname, '../../..');
const stageArgument = process.argv.indexOf('--stage');
assert.ok(stageArgument >= 0, 'An explicit local stage is required; no download fallback.');
const stage = path.resolve(root, process.argv[stageArgument + 1]);
let executable = path.join(stage, 'BeCoder.exe');
const extensionTestsPath = path.resolve(__dirname, process.argv.includes('--extension-suite') ? '../out/test/index.js' : '../out/test/native.js');
for (const file of [executable, extensionTestsPath]) { assert.ok(fs.statSync(file).isFile(), file); }
const evidence = path.join(root, '.superpowers/sdd/2026-12-15-clangd-lifecycle');
fs.mkdirSync(evidence, { recursive: true });
const owned = fs.mkdtempSync(path.join(evidence, 'native-'));
const fixture = path.join(owned, 'workspace');
fs.mkdirSync(fixture);
// Packaged BeCoder intentionally overrides VSCODE_PORTABLE and --user-data-dir.
// Copy the application (excluding all existing data), then share only its read-only
// toolchains. The original stage and its profile are never a test host again.
const application = path.join(owned, 'application');
fs.cpSync(stage, application, { recursive: true, filter: source => source !== path.join(stage, 'data') });
const portable = path.join(application, 'data');
fs.mkdirSync(portable);
fs.symlinkSync(path.join(stage, 'data/toolchains'), path.join(portable, 'toolchains'), 'junction');
executable = path.join(application, 'BeCoder.exe');
fs.writeFileSync(path.join(fixture, 'a.cpp'), '/// A documentation\nstruct Node { int memberA; };\nint global = 1;\nint solve(int n) { return n + global; }\nint main() { return solve(1); }\n');
fs.writeFileSync(path.join(fixture, 'b.cpp'), 'struct Node { long memberB; };\nlong global = 2;\nlong solve(int n) { return n + global; }\nint main() { return solve(2); }\n');
fs.writeFileSync(path.join(fixture, 'visible.h'), 'struct Shared { int headerMember; };\ninline int headerValue() { return 7; }\n');
fs.writeFileSync(path.join(fixture, 'features.cpp'), '#include <vector>\n#include "visible.h"\n/// Overloaded contest helper\nint solve(int value, int count) { return value + count; }\ndouble solve(double value) { return value; }\nstruct Local { int visibleMember; };\nint main() { Local local{}; Shared shared{}; std::vector<int> values; return solve(local.visibleMember, 2) + headerValue() + values.size() + shared.headerMember; }\n');
for (const language of ['c', 'cpp']) {
	fs.writeFileSync(path.join(fixture, `config.${language}`), '#ifdef DEBUG\nint debugOn;\n#else\nint debugOff;\n#endif\n#ifdef __OPTIMIZE__\nint optimized;\n#else\nint unoptimized;\n#endif\n#if __cplusplus >= 202002L || __STDC_VERSION__ >= 201710L\nint newerStandard;\n#else\nint olderStandard;\n#endif\nint main() { return 0; }\n');
}
fs.writeFileSync(path.join(fixture, 'programs.bcnb'), JSON.stringify({ format: 'becoder-notebook', version: 2, metadata: {}, cells: [
	{ kind: 1, languageId: 'markdown', value: '# Independent programs' },
	...['a.cpp', 'b.cpp'].map((file, index) => ({ kind: 2, languageId: 'cpp', value: fs.readFileSync(path.join(fixture, file), 'utf8'), metadata: { becoder: { id: `program-${index}` } } })),
	{ kind: 2, languageId: 'becoder-input', value: '1', metadata: { becoder: { id: 'input', role: 'input', name: 'input' } } }
] }));
const extensionDevelopmentPath = ['llvm-vs-code-extensions.vscode-clangd', 'becoder.notebook', 'becoder.gcc-diagnostics', 'becoder.setup'].map(name => path.join(root, 'extensions', name));
console.log(JSON.stringify({ stage, executable, extensionTestsPath, extensionDevelopmentPath, owned }));
runTests({
	vscodeExecutablePath: executable, extensionDevelopmentPath, extensionTestsPath,
	launchArgs: [fixture, '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--user-data-dir', path.join(owned, 'profile'), '--extensions-dir', path.join(owned, 'extensions')],
	extensionTestsEnv: { BECODER_NATIVE_FIXTURE: fixture, BECODER_NATIVE_STORAGE: portable, BECODER_NATIVE_INSPECT: process.argv.includes('--inspect-undo') ? '1' : '', BECODER_BACKGROUND_SYMBOLS_PROBE: process.argv.includes('--background-symbols-probe') ? '1' : '' }
}).catch(error => { console.error(error); process.exitCode = 1; });
