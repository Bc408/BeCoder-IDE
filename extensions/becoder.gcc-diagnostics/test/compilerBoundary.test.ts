/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as path from 'path';
import { suite, test } from 'node:test';

import { DiagnosticTarget, diagnosticArguments } from '../src/compilerRunner';
import { privateCompilerEnvironment, resolveToolchainRoot } from '../src/toolchain';
import { readCompilerSettings } from '../../becoder.shared/node/compilerConfiguration';

test('diagnostics consume captured personal flags and standards in exact order', () => {
	const configuration = { ...readCompilerSettings(() => undefined), cppStandard: 'c++23', cppFlags: ['-DDEBUG', '-UDEBUG', '-O0', '-O2'] };
	const target: DiagnosticTarget = { uri: 'file:///a.cpp', filePath: 'C:\\a.cpp', version: 1, language: 'cpp', text: '', configuration };
	const args = diagnosticArguments(target, 'C:\\private\\a.cpp', 'C:\\private');
	assert.deepStrictEqual(args.slice(1, 6), ['-DDEBUG', '-UDEBUG', '-O0', '-O2', '-std=c++23']);
});

suite('bundled GCC boundary', () => {
	test('uses shared C++ arguments and the diagnostic-only debugger isolation', () => {
		const target: DiagnosticTarget = {
			uri: 'file:///D:/contest/main.cpp',
			version: 1,
			filePath: 'D:\\contest\\main.cpp',
			language: 'cpp',
			text: ''
		};
		const arguments_ = diagnosticArguments(target, 'C:\\private\\main.cpp', 'C:\\private');
		assert.ok(arguments_.includes('-fsyntax-only'));
		const depIndex = arguments_.indexOf('-MMD');
		assert.deepStrictEqual(arguments_.slice(depIndex, depIndex + 5), [
			'-MMD', '-MF', path.join('C:\\private', 'dependencies.d'), '-MT', 'source'
		]);
		assert.ok(arguments_.includes('-O2'));
		assert.deepStrictEqual(arguments_.slice(arguments_.indexOf('-x'), arguments_.indexOf('-x') + 2), ['-x', 'c++']);
		assert.ok(arguments_.includes('-std=c++20'));
		assert.ok(arguments_.includes('-DDEBUG'));
		assert.ok(arguments_.includes('-DDEBUGER_H'));
		assert.deepStrictEqual(arguments_.slice(arguments_.indexOf('-I'), arguments_.indexOf('-I') + 2), [
			'-I', path.join('C:\\private', 'diagnostic-include')
		]);
		assert.ok(arguments_.includes('-fdiagnostics-format=sarif-stderr'));
		assert.deepStrictEqual(arguments_.slice(arguments_.indexOf('-include'), arguments_.indexOf('-include') + 2), [
			'-include', path.join('C:\\private', 'diagnostic-include', 'bits', 'debugger.h')
		]);
		assert.ok(arguments_.includes('-fdiagnostics-color=never'));
		assert.ok(arguments_.includes('-iquote'));
		assert.ok(arguments_.includes('D:\\contest'));
		assert.ok(arguments_.includes('-fmacro-prefix-map=C:\\private=D:\\contest'));
		assert.ok(arguments_.includes('-Wall'));
		assert.ok(!arguments_.includes('-Werror'));
		assert.strictEqual(arguments_.at(-1), 'C:\\private\\main.cpp');
	});

	test('forces the language instead of trusting a mixed-case mirror suffix', () => {
		const cppTarget: DiagnosticTarget = {
			uri: 'file:///D:/contest/main.Cpp',
			version: 1,
			filePath: 'D:\\contest\\main.Cpp',
			language: 'cpp',
			text: ''
		};
		const cTarget: DiagnosticTarget = { ...cppTarget, uri: 'file:///D:/contest/main.C', filePath: 'D:\\contest\\main.C', language: 'c' };
		const cppArguments = diagnosticArguments(cppTarget, 'C:\\private\\main.Cpp', 'C:\\private');
		const cArguments = diagnosticArguments(cTarget, 'C:\\private\\main.C', 'C:\\private');
		assert.deepStrictEqual(cppArguments.slice(cppArguments.indexOf('-x'), cppArguments.indexOf('-x') + 2), ['-x', 'c++']);
		assert.deepStrictEqual(cArguments.slice(cArguments.indexOf('-x'), cArguments.indexOf('-x') + 2), ['-x', 'c']);
	});

	test('selects C17 for C translation units', () => {
		const target: DiagnosticTarget = {
			uri: 'file:///D:/contest/main.c',
			version: 1,
			filePath: 'D:\\contest\\main.c',
			language: 'c',
			text: ''
		};
		const arguments_ = diagnosticArguments(target, 'C:\\private\\main.c', 'C:\\private');
		assert.ok(arguments_.includes('-std=c17'));
		assert.ok(!arguments_.includes('-DDEBUGER_H'));
		assert.ok(!arguments_.includes('-I'));
		assert.ok(!arguments_.includes('-include'));
	});

	test('prefers packaged and portable BeCoder toolchain roots', () => {
		const extensionPath = path.join('C:\\package', 'resources', 'app', 'extensions', 'becoder.gcc-diagnostics');
		const packaged = path.join('C:\\package', 'data', 'toolchains');
		assert.strictEqual(resolveToolchainRoot(extensionPath, 'C:\\user\\globalStorage\\becoder.gcc-diagnostics', undefined,
			candidate => path.normalize(candidate) === path.normalize(packaged)), path.normalize(packaged));
		assert.strictEqual(resolveToolchainRoot(extensionPath, 'C:\\user\\globalStorage\\becoder.gcc-diagnostics', 'D:\\BeCoderData',
			() => false), path.join('D:\\BeCoderData', 'toolchains'));
	});

	test('builds a private allowlisted compiler environment', () => {
		const compiler = 'C:\\BeCoder\\toolchains\\ucrt64\\bin\\g++.exe';
		const environment = privateCompilerEnvironment('C:\\BeCoder\\diagnostics', compiler);
		assert.strictEqual(environment['HOME'], 'C:\\BeCoder\\diagnostics\\user');
		assert.strictEqual(environment['TEMP'], 'C:\\BeCoder\\diagnostics\\tmp');
		assert.ok(environment['PATH'].startsWith(path.dirname(compiler) + path.delimiter));
		assert.strictEqual(environment['CLANGD_FLAGS'], undefined);
		assert.strictEqual(environment['CPLUS_INCLUDE_PATH'], undefined);
	});
});
