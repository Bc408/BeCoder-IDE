/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { CompilerRunner } = require('../out-test/src/compilerRunner.js');
const { byteRangeToUtf16 } = require('../out-test/src/diagnosticModel.js');
const { LatestRequestCoordinator } = require('../out-test/src/latestCoordinator.js');
const { DiagnosticStore } = require('../out-test/src/diagnosticStore.js');

(async () => {
	const packageRoot = path.resolve(process.argv[2]);
	assert.ok(fs.statSync(path.join(packageRoot, 'data/toolchains/ucrt64/bin/g++.exe')).isFile());
	const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-sarif-'));
	const source = path.join(temporary, '中文 space');
	fs.mkdirSync(source);
	const filePath = path.join(source, 'main.cpp');
	const saved = 'int main() { return 0; }\n';
	fs.writeFileSync(filePath, saved);
	const runner = new CompilerRunner({
		extensionPath: path.join(packageRoot, 'resources/app/extensions/becoder.gcc-diagnostics'),
		globalStorageUri: { fsPath: path.join(temporary, 'storage') }
	});
	let version = 0;
	const originalRun = runner.runCompilerProcess.bind(runner);
	let launches = 0;
	let baselineOnly = false;
	let dependencies;
	let forcedInclude;
	let requestDirectory;
	runner.runCompilerProcess = async (...args) => {
		launches++;
		requestDirectory = path.dirname(args[1].at(-1));
		if (forcedInclude) { args[1][args[1].indexOf('-include') + 1] = forcedInclude; }
		if (baselineOnly) {
			const index = args[1].indexOf('-MMD');
			assert.ok(index > 0);
			args[1].splice(index, 6);
		}
		const result = await originalRun(...args);
		if (process.argv.includes('--inspect') && !args[4].aborted) {
			const report = JSON.parse(result.stderr.slice(result.stderr.search(/^\{"\$schema":/m)));
			console.log(JSON.stringify({ arguments: args[1], columnKind: report.runs[0].columnKind, results: report.runs[0].results }));
		}
		return result;
	};
	async function run(text, configuration, language = 'cpp') {
		const target = { uri: pathToFileURL(filePath).toString(), version: ++version, filePath, language, text, configuration };
		const before = launches;
		const wallStart = Date.now();
		const result = await runner.run(target, new AbortController().signal, 0);
		assert.strictEqual(launches - before, 1);
		assert.strictEqual(fs.existsSync(requestDirectory), false);
		if (process.argv.includes('--timings')) {
			console.log(JSON.stringify({ language, version, wallMs: Date.now() - wallStart, ...result.value?.metrics }));
		}
		assert.strictEqual(result.kind, 'success', JSON.stringify(result));
		dependencies = result.value.dependencies;
		return result.value.errors;
	}
	try {
		const indirect = '中文 space #dollar$.hpp';
		fs.writeFileSync(path.join(source, indirect), '#define FROM_HEADER 1\n');
		fs.writeFileSync(path.join(source, 'parent.h'), '#include "' + indirect + '"\n');
		for (const language of ['c', 'cpp']) {
			for (const sample of ['#include "parent.h"\nint x = FROM_HEADER;\n', '#include "parent.h"\nint x = not_defined;\n', '#include "missing.h"\n']) {
				baselineOnly = true;
				const baseline = await run(sample, undefined, language);
				baselineOnly = false;
				const candidate = await run(sample, undefined, language);
				assert.deepStrictEqual(candidate, baseline);
				if (sample.includes('missing.h')) {
					assert.strictEqual(dependencies, undefined);
				} else {
					assert.deepStrictEqual(dependencies, [path.join(source, 'parent.h'), path.join(source, indirect)]);
				}
			}
		}
		console.log('Passed C/C++ SARIF equivalence, private depfiles, missing and nested escaped dependencies, one launch per check.');
		const text = 'int main() { /*你😀*/ return x; }\n';
		const errors = await run(text);
		assert.strictEqual(errors.length, 1);
		assert.strictEqual(errors[0].range.start.filePath, filePath);
		const range = byteRangeToUtf16(text, errors[0].range);
		assert.deepStrictEqual(range, { startLine: 0, startCharacter: text.indexOf('x'), endLine: 0, endCharacter: text.indexOf('x') + 1 });
		assert.strictEqual(fs.readFileSync(filePath, 'utf8'), saved);
		assert.deepStrictEqual(fs.readdirSync(source).sort(), ['main.cpp', 'parent.h', indirect].sort());
		// Construct a private PCH in a separate fixture setup process. Use the
		// same forced-include slot as the C++ debugger shim so the PCH is first.
		const pch = path.join(source, 'fixture.hpp');
		const inherited = path.join(source, 'from_pch.def');
		fs.writeFileSync(inherited, '#define PIN 17\n');
		fs.writeFileSync(pch, '#include "from_pch.def"\n');
		const compiler = path.join(packageRoot, 'data/toolchains/ucrt64/bin/g++.exe');
		const pchSetup = await originalRun(compiler, [
			'-std=c++20', '-DDEBUGER_H', '-x', 'c++-header', pch, '-o', pch + '.gch'
		], source, { ...process.env, TEMP: temporary, TMP: temporary }, new AbortController().signal);
		assert.strictEqual(pchSetup.exitCode, 0, pchSetup.stderr);
		// Only a real PCH hit can see 17 now. Reprocessing the header sees 3.
		fs.writeFileSync(inherited, '#define PIN 3\n');
		const pchConfiguration = { cStandard: 'c17', cppStandard: 'c++20', cFlags: [], cppFlags: [] };
		const pchSource = '#if PIN != 17\n#error PCH_not_loaded\n#endif\nint main(){ return absent_pch_name; }\n';
		forcedInclude = pch;
		baselineOnly = true;
		const pchBaseline = await run(pchSource, pchConfiguration);
		baselineOnly = false;
		assert.strictEqual(pchBaseline.length, 1, JSON.stringify(pchBaseline));
		assert.match(pchBaseline[0].message, /absent_pch_name/);
		assert.deepStrictEqual(await run(pchSource, pchConfiguration), pchBaseline);
		assert.strictEqual(dependencies, undefined, 'GCC omits files inherited through a PCH from -MMD output');
		forcedInclude = undefined;
		console.log('Passed real PCH hit: baseline SARIF unchanged, incomplete dependencies not reused.');
		for (const prefix of ['\t', ' /*e\u0301*/ ', ' /*你😀*/\t', ' /*👩\u200d💻*/ ']) {
			const sample = `int main() {${prefix}return x; }\n`;
			const [diagnostic] = await run(sample);
			const position = byteRangeToUtf16(sample, diagnostic.range);
			assert.strictEqual(position.startCharacter, sample.indexOf('x'), JSON.stringify({ sample, position, diagnostic }));
			assert.strictEqual(position.endCharacter, sample.indexOf('x') + 1);
		}
		const store = new DiagnosticStore();
		store.replace(filePath, new Map([[filePath, errors]]));
		const corrected = await run(saved);
		assert.deepStrictEqual(corrected, []);
		store.replace(filePath, new Map());
		assert.deepStrictEqual(store.merged(filePath), []);
		const startsBefore = launches;
		const start = Date.now();
		const target = { uri: pathToFileURL(filePath).toString(), version: ++version, inputKey: 'focus', filePath, language: 'cpp', text: saved };
		const published = Promise.withResolvers();
		const coordinator = new LatestRequestCoordinator(
			(input, signal, wait) => {
				const running = runner.run(input, signal, wait);
				coordinator.schedule(target, 0, 'focus');
				coordinator.schedule(target, 0, 'save');
				return running;
			},
			(_input, result, trigger) => {
				const before = Date.now();
				store.replace(filePath, new Map([[filePath, result.errors]]));
				published.resolve({ trigger, ...result.metrics, publishMs: Date.now() - before, wallMs: Date.now() - start });
				return true;
			}, (_input, reason) => published.reject(new Error(reason))
		);
		try {
			coordinator.schedule(target, 800, 'edit');
			coordinator.schedule(target, 0, 'focus');
			coordinator.schedule(target, 0, 'save');
			const metrics = await published.promise;
			const startsAfterSave = launches;
			coordinator.schedule(target, 0, 'focus');
			await new Promise(resolve => setTimeout(resolve, 10));
			assert.strictEqual(launches, startsAfterSave);
			assert.strictEqual(launches - startsBefore, 1);
			assert.strictEqual(coordinator.cancellationCount, 0);
			console.log(JSON.stringify({ launches: launches - startsBefore, ...metrics }));
		} finally {
			coordinator.dispose();
		}
		const canceled = new AbortController();
		const previousStart = runner.runCompilerProcess;
		runner.runCompilerProcess = async (...args) => {
			const running = previousStart(...args);
			canceled.abort();
			return running;
		};
		try {
			const result = await runner.run(target, canceled.signal, 0);
			assert.strictEqual(result.kind, 'failure');
			assert.match(result.reason, /canceled/);
			assert.strictEqual(fs.existsSync(requestDirectory), false);
		} finally {
			runner.runCompilerProcess = previousStart;
		}
		const debugErrors = await run('#include<bits/stdc++.h>\nint main() { int x=1; debug(x); return 0; }\n');
		assert.deepStrictEqual(debugErrors, []);
		const undeclaredDebug = await run('#include<bits/stdc++.h>\nint main() { debug(x); return 0; }\n');
		assert.ok(undeclaredDebug.some(error => error.message.includes('x')));
		const mismatch = await run('int main() { int x="text"; return x; }\n');
		assert.ok(mismatch.some(error => error.message.includes('invalid conversion')));
		for (const language of ['c', 'cpp']) {
			for (const enabled of [false, true]) {
				const flags = enabled ? ['-UDEBUG', '-DDEBUG', '-O0', '-O2'] : ['-DDEBUG', '-UDEBUG', '-O2', '-O0'];
				const configuration = { cStandard: enabled ? 'c17' : 'c11', cppStandard: enabled ? 'c++20' : 'c++17', cFlags: flags, cppFlags: flags };
				const text = `#if defined(DEBUG) != ${Number(enabled)} || defined(__OPTIMIZE__) != ${Number(enabled)}\n#error incorrect ordered flags\n#endif\n#if ${language === 'c' ? '__STDC_VERSION__' : '__cplusplus'} != ${language === 'c' ? (enabled ? '201710L' : '201112L') : (enabled ? '202002L' : '201703L')}\n#error incorrect standard\n#endif\nint main() { return 0; }\n`;
				assert.deepStrictEqual(await run(text, configuration, language), [], `${language}: ordered flags and standard`);
			}
			assert.deepStrictEqual(await run('#if defined(DEBUG) || defined(__OPTIMIZE__)\n#error flags were restored unexpectedly\n#endif\nint main() { return 0; }\n', { cStandard: 'c17', cppStandard: 'c++20', cFlags: [], cppFlags: [] }, language), []);
		}
		console.log('Passed real C/C++ shared settings: ordered macros/optimization, standards and empty flags.');
		console.log('Passed real CompilerRunner: unsaved text, Chinese path, UTF16 x range, clean replacement, debug and type errors.');
	} finally {
		runner.dispose();
		// The unique directory is created by this probe; no user paths are removed.
		fs.rmSync(temporary, { recursive: true, force: true });
	}
})().catch(error => { console.error(error); process.exitCode = 1; });
