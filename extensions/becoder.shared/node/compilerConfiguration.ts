/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *---------------------------------------------------------------------------------------------
 *  Modifications Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export type CompilerLanguage = 'c' | 'cpp';
export type CompilerConsumer = 'compile' | 'diagnostics' | 'clangd';
export type CompilerSettingKey = 'becoder.runner.cStandard' | 'becoder.runner.cppStandard' | 'becoder.runner.cFlags' | 'becoder.runner.cppFlags';
export interface CompilerSettings {
	readonly cStandard: string;
	readonly cppStandard: string;
	readonly cFlags: readonly string[];
	readonly cppFlags: readonly string[];
}
export type InspectCompilerSetting = (key: CompilerSettingKey) => { readonly globalValue?: unknown; readonly defaultValue?: unknown } | undefined;
export class CompilerConfigurationError extends Error {
	constructor(readonly key: CompilerSettingKey, readonly reason: string) { super(`${key}: ${reason}`); }
}
export function readCompilerSettings(inspect: InspectCompilerSetting): CompilerSettings {
	const value = (key: CompilerSettingKey, fallback: unknown): unknown => {
		const setting = inspect(key);
		return setting?.globalValue !== undefined ? setting.globalValue : setting?.defaultValue !== undefined ? setting.defaultValue : fallback;
	};
	const standard = (key: CompilerSettingKey, fallback: string): string => {
		const result = value(key, fallback);
		if (typeof result !== 'string') { throw new CompilerConfigurationError(key, 'Expected a language standard.'); }
		return result;
	};
	const flags = (key: CompilerSettingKey): readonly string[] => {
		const result = value(key, ['-O2', '-Wall', '-DDEBUG']);
		if (!Array.isArray(result) || result.some(flag => typeof flag !== 'string')) { throw new CompilerConfigurationError(key, 'Expected an array of compiler flags.'); }
		return Object.freeze([...result]);
	};
	return Object.freeze({ cStandard: standard('becoder.runner.cStandard', 'c17'), cppStandard: standard('becoder.runner.cppStandard', 'c++20'), cFlags: flags('becoder.runner.cFlags'), cppFlags: flags('becoder.runner.cppFlags') });
}
export function compilerArguments(settings: CompilerSettings, language: CompilerLanguage, consumer: CompilerConsumer): readonly string[] {
	const standard = language === 'c' ? settings.cStandard : settings.cppStandard;
	if (!(language === 'c' ? ['c11', 'c17', 'c23'] : ['c++11', 'c++14', 'c++17', 'c++20', 'c++23']).includes(standard)) {
		throw new CompilerConfigurationError(language === 'c' ? 'becoder.runner.cStandard' : 'becoder.runner.cppStandard', `Unsupported BeCoder ${language === 'c' ? 'C' : 'C++'} standard: ${standard}`);
	}
	const key = language === 'c' ? 'becoder.runner.cFlags' : 'becoder.runner.cppFlags';
	const flags = (language === 'c' ? settings.cFlags : settings.cppFlags).map(flag => validateCompilerFlag(flag, key));
	return [...flags.filter(flag => consumer === 'compile' || !/^-g|^-pipe$/.test(flag)), `-std=${standard}`];
}

function validateCompilerFlag(candidate: string, key: CompilerSettingKey): string {
	const warning = /^-W(?:no-)?[A-Za-z0-9][A-Za-z0-9+_.=-]*$/.test(candidate) && !/^-W[alp](?:,|=|$)/.test(candidate);
	const allowed = /^-O(?:0|1|2|3|g|s|fast)$/.test(candidate)
		|| warning
		|| /^-D[A-Za-z_][A-Za-z0-9_]*(?:=[A-Za-z0-9_+.-]+)?$/.test(candidate)
		|| /^-U[A-Za-z_][A-Za-z0-9_]*$/.test(candidate)
		|| /^-g(?:0|1|2|3)?$/.test(candidate)
		|| ['-pipe', '-pedantic', '-pedantic-errors', '-pthread'].includes(candidate);
	if (!allowed) {
		throw new CompilerConfigurationError(key, `Unsupported compiler flag in BeCoder Runner: ${candidate}`);
	}
	return candidate;
}
