/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import { suite, test } from 'node:test';
import { verifyCoreTranslations, verifyMessage, verifyNlsTables } from '../../azure-pipelines/win32/verify-becoder-language-pack.ts';

interface ISettingProperty {
	type?: string;
	default?: unknown;
	scope?: string;
	title?: string;
	description?: string;
	markdownDescription?: string;
	enum?: (string | number)[];
	enumItemLabels?: string[];
	enumDescriptions?: string[];
	markdownEnumDescriptions?: string[];
	properties?: Record<string, { type: string | string[]; items?: { type: string } }>;
	required?: string[];
	additionalProperties?: boolean;
}

interface IConfiguration {
	title?: string;
	properties: Record<string, ISettingProperty>;
}

interface IManifest {
	name: string;
	publisher: string;
	displayName?: string;
	contributes?: { configuration?: IConfiguration | IConfiguration[] };
}

type Messages = Record<string, string | { message: string }>;

const repositoryRoot = path.resolve(import.meta.dirname, '../../..');
const extensionsRoot = path.join(repositoryRoot, 'extensions');
const languagePackRoot = path.join(extensionsRoot, 'MS-CEINTL.vscode-language-pack-zh-hans');
const packaging = fs.readFileSync(path.join(repositoryRoot, 'build/lib/extensions.ts'), 'utf8');

function readJson<T>(file: string): T {
	return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

function packagingSet(name: string): Set<string> {
	const declaration = new RegExp(`(?:export )?const ${name} = (?:new Set\\()?\\[([\\s\\S]*?)\\]\\)?;`).exec(packaging);
	assert.ok(declaration, `Missing production packaging list: ${name}`);
	return new Set([...declaration[1].matchAll(/'([^']+)'/g)].map(match => match[1]));
}

const excluded = new Set([...packagingSet('excludedForOIDistribution'), ...packagingSet('excludedExtensions')]);
const product = readJson<{ builtInExtensions: { name: string }[] }>(path.join(repositoryRoot, 'product.json'));
const extensionConfigurations = fs.readdirSync(extensionsRoot, { withFileTypes: true })
	.filter(entry => entry.isDirectory() && !excluded.has(entry.name) && !product.builtInExtensions.some(extension => extension.name === entry.name))
	.filter(entry => fs.existsSync(path.join(extensionsRoot, entry.name, 'package.json')))
	.map(entry => ({ folder: entry.name, manifest: readJson<IManifest>(path.join(extensionsRoot, entry.name, 'package.json')) }))
	.filter(extension => extension.manifest.contributes?.configuration);

function configurations(manifest: IManifest): IConfiguration[] {
	const value = manifest.contributes?.configuration;
	return value ? Array.isArray(value) ? value : [value] : [];
}

const pack = readJson<{ contributes: { localizations: { translations: { id: string; path: string }[] }[] } }>(path.join(languagePackRoot, 'package.json'));
const translations = new Map(pack.contributes.localizations[0].translations.map(translation => [translation.id, path.resolve(languagePackRoot, translation.path)]));

function messages(folder: string, manifest: IManifest, locale: 'en' | 'zh-cn'): { primary: Messages; fallback: Messages } {
	const fallback = readJson<Messages>(path.join(extensionsRoot, folder, 'package.nls.json'));
	if (locale === 'en') { return { primary: fallback, fallback }; }
	const translation = translations.get(`${manifest.publisher}.${manifest.name}`);
	if (translation) { return { primary: readJson<{ contents: { package: Messages } }>(translation).contents.package, fallback }; }
	return { primary: readJson<Messages>(path.join(extensionsRoot, folder, 'package.nls.zh-cn.json')), fallback };
}

// Exercise the production token replacement, including its language-pack-first
// fallback to English. The scanner chooses these bundles; no global merge is added.
const require = createRequire(path.join(extensionsRoot, 'becoder.beacon/package.json'));
const { build } = require('esbuild') as { build(options: Record<string, unknown>): Promise<{ outputFiles: { text: string }[] }> };
const bundled = await build({ entryPoints: [path.join(repositoryRoot, 'src/vs/platform/extensionManagement/common/extensionNls.ts')], bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent' });
const { localizeManifest } = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64')) as { localizeManifest(logger: { warn(message: string): void; error(message: string): void }, manifest: IManifest, primary: Messages, fallback: Messages): IManifest };

function localized(folder: string, manifest: IManifest, locale: 'en' | 'zh-cn'): IManifest {
	const bundle = messages(folder, manifest, locale);
	return localizeManifest({ warn: message => assert.fail(message), error: message => assert.fail(message) }, structuredClone(manifest), bundle.primary, bundle.fallback);
}

suite('Bundled settings localization', () => {
	test('shared preferences belong to IDE features and remain personal', () => {
		const properties = (folder: string) => configurations(extensionConfigurations.find(extension => extension.folder === folder)!.manifest)[0].properties;
		const setup = properties('becoder.setup');
		const runner = properties('danielpinto8zz6.c-cpp-compile-run');
		assert.deepStrictEqual(Object.keys(runner), ['becoder.runner.omitSuccessStatus']);
		assert.strictEqual(runner['becoder.runner.omitSuccessStatus'].default, false);
		assert.strictEqual(runner['becoder.runner.omitSuccessStatus'].type, 'boolean');
		assert.strictEqual(runner['becoder.runner.omitSuccessStatus'].scope, 'application');
		for (const key of ['becoder.runner.cStandard', 'becoder.runner.cppStandard', 'becoder.runner.cFlags', 'becoder.runner.cppFlags', 'becoder.templateEnabled', 'becoder.template']) {
			assert.strictEqual(setup[key]?.scope, 'application', key);
			assert.strictEqual(properties('becoder.cph')[key], undefined);
		}
		assert.strictEqual(properties('becoder.cph')['becoder.cph.general.timeOut'].scope, 'application');
		for (const language of ['c', 'cpp']) {
			assert.strictEqual(properties('becoder.cph')[`becoder.cph.language.${language}.Args`], undefined);
		}
		assert.strictEqual(properties('becoder.oj-connect')['becoder.ojConnect.directories'].scope, 'application');
		assert.strictEqual(setup['becoder.templateEnabled'].default, false);
		assert.deepStrictEqual(setup['becoder.template'].required, ['body']);
		assert.strictEqual(setup['becoder.template'].additionalProperties, false);
		assert.deepStrictEqual(setup['becoder.template'].properties, { body: { type: ['string', 'array'], items: { type: 'string' } } });
		assert.deepStrictEqual(setup['becoder.template'].default, { body: ['#include<bits/stdc++.h>', 'using namespace std;', 'using i64=int64_t;', 'int main() {', '\tcin.tie(0)->sync_with_stdio(0);', '\t$0', '\treturn 0;', '}'] });
		for (const key of ['becoder.runner.cFlags', 'becoder.runner.cppFlags']) { assert.deepStrictEqual(setup[key].default, ['-O2', '-Wall', '-DDEBUG']); }
		for (const key of ['defaultLanguage', 'defaultLanguageTemplateFileLocation', 'doTemplateFileVariableReplacement']) {
			for (const extension of extensionConfigurations) {
				for (const node of configurations(extension.manifest)) { assert.strictEqual(node.properties[`becoder.cph.general.${key}`], undefined); }
			}
		}
		for (const key of ['useShortAtCoderName', 'useShortCodeForcesName', 'useShortLuoguName', 'wordRegex', 'includeProblemIndex']) {
			assert.strictEqual(properties('becoder.cph')[`becoder.cph.general.${key}`], undefined);
		}
		const defaults = readJson<{ contributes: { configurationDefaults: Record<string, unknown> } }>(path.join(extensionsRoot, 'becoder.setup/package.json')).contributes.configurationDefaults;
		assert.strictEqual(defaults['becoder.runner.cFlags'], undefined);
		assert.strictEqual(defaults['becoder.runner.cppFlags'], undefined);
	});
	test('covers the actual Windows extension payload without restoring excluded features', () => {
		assert.deepStrictEqual(extensionConfigurations.map(({ folder }) => folder), [
			'aadityanarayan.code-snap', 'becoder.beacon', 'becoder.cph', 'becoder.notebook', 'becoder.oj-connect', 'becoder.setup', 'danielpinto8zz6.c-cpp-compile-run', 'ipynb', 'json-language-features', 'markdown-language-features', 'markdown-math', 'mathematic.vscode-pdf', 'mermaid-markdown-features'
		]);
		const keys = extensionConfigurations.flatMap(({ manifest }) => configurations(manifest).flatMap(configuration => Object.keys(configuration.properties)));
		assert.strictEqual(new Set(keys).size, keys.length, 'Each setting belongs to a single extension');
		for (const key of ['highlightActiveBlock', 'initialMode', 'quickSuggestions', 'renderWhitespace', 'zoom']) {
			assert.ok(keys.includes(`markdown.editor.${key}`), `Missing markdown.editor.${key}`);
		}
	});

	for (const locale of ['en', 'zh-cn'] as const) {
		test(`all registered ${locale} settings have explicit resolved titles`, () => {
			const missing: string[] = [];
			for (const { folder, manifest } of extensionConfigurations) {
				for (const configuration of configurations(localized(folder, manifest, locale))) {
					for (const [key, property] of Object.entries(configuration.properties)) {
						if (!property.title || /%[\w.-]+%/.test(property.title) || (locale === 'zh-cn' ? !/[\u3400-\u9fff]/.test(property.title) : /[\u3400-\u9fff]/.test(property.title))) { missing.push(key); }
					}
				}
			}
			assert.deepStrictEqual(missing, [], `Missing ${locale} setting labels`);
		});

		test(`${locale} descriptions and enum labels resolve with their owning title bundle`, () => {
			for (const { folder, manifest } of extensionConfigurations) {
				for (const configuration of configurations(localized(folder, manifest, locale))) {
					if (configuration.title) {
						assert.doesNotMatch(configuration.title, /%[\w.-]+%/, `${folder} category`);
					}
					for (const [key, property] of Object.entries(configuration.properties)) {
						for (const text of [property.description, property.markdownDescription, ...(property.enumItemLabels ?? []), ...(property.enumDescriptions ?? []), ...(property.markdownEnumDescriptions ?? [])]) {
							if (text) { assert.doesNotMatch(text, /%[\w.-]+%/, `${key} ${locale}`); }
						}
						if (property.enum && !key.startsWith('becoder.runner.')) {
							assert.strictEqual(property.enumItemLabels?.length, property.enum.length, `${key} needs visible enum labels`);
							for (const label of property.enumItemLabels ?? []) {
								if (locale === 'zh-cn') {
									assert.ok(/[\u3400-\u9fff]/.test(label) || /^(?:C|C\+\+|VS Code|English|\d+%)$/.test(label), `${key} has an untranslated enum label: ${label}`);
								} else {
									assert.doesNotMatch(label, /[\u3400-\u9fff]/, `${key} has a Chinese label in English`);
								}
							}
						}
					}
				}
			}
		});
	}

	test('language-pack titles are present instead of silently falling back to English', () => {
		for (const { folder, manifest } of extensionConfigurations) {
			if (!translations.has(`${manifest.publisher}.${manifest.name}`)) { continue; }
			const bundle = messages(folder, manifest, 'zh-cn');
			for (const configuration of configurations(manifest)) {
				for (const [key, property] of Object.entries(configuration.properties)) {
					assert.match(property.title ?? '', /^%[\w.-]+%$/, key);
					assert.ok(bundle.primary[property.title!.slice(1, -1)], `${key} is absent from the installed language pack`);
				}
			}
		}
	});

	test('missing language-pack keys still fall back to English and changing locale starts from original tokens', () => {
		const extension = extensionConfigurations.find(extension => extension.folder === 'ipynb')!;
		const english = localized(extension.folder, extension.manifest, 'en');
		const chinese = localized(extension.folder, extension.manifest, 'zh-cn');
		assert.notDeepStrictEqual(configurations(chinese), configurations(english));
		assert.deepStrictEqual(localized(extension.folder, extension.manifest, 'en'), english);
		const fallback = messages(extension.folder, extension.manifest, 'en').fallback;
		assert.deepStrictEqual(localizeManifest({ warn: message => assert.fail(message), error: message => assert.fail(message) }, structuredClone(extension.manifest), {}, fallback), english);
	});
});

suite('E3: Simplified Chinese language pack', () => {
	const moduleId = 'vs/platform/update/common/update.config.contribution';
	const contents = readJson<{ contents: Record<string, Record<string, string>> }>(translations.get('vscode')!).contents;

	test('a missing translation cannot silently use the English fallback', () => {
		assert.throws(() => verifyMessage('vscode.markdown-language-features:markdown.editor.zoomIn', 'Zoom In', undefined), /markdown\.editor\.zoomIn/);
	});

	test('equivalent placeholders can be reordered, including repeated indices', () => {
		assert.doesNotThrow(() => verifyMessage('test:reordered', '{0} {1} {0}', '{1} {0} {0}'));
	});

	test('missing, duplicated and renumbered placeholders fail', () => {
		for (const actual of ['{1} {0}', '{0} {1} {1}', '{2} {0} {0}']) {
			assert.throws(() => verifyMessage('test:mismatch', '{0} {1} {0}', actual), /placeholders.*test:mismatch/i);
		}
	});

	test('named variables preserve case and multiplicity in JSON schema patterns', () => {
		const key = 'json.schemas.fileMatch.desc';
		const pattern = '${workspaceFolder} and ${workspaceFolder}/*.json';
		assert.throws(() => verifyMessage(key, pattern, '${workspaceFolder}/*.json'), /placeholders/);
		assert.throws(() => verifyMessage(key, pattern, '${workspacefolder} and ${workspaceFolder}/*.json'), /placeholders/);
		const json = readJson<{ contents: { package: Record<string, string> } }>(translations.get('vscode.json-language-features')!).contents.package;
		assert.ok(json[key].includes('${workspaceFolder}/*.json'));
		verifyMessage(key, pattern, json[key]);
		verifyMessage('json.schemas.fileMatch.item.desc', '${workspaceFolder}', json['json.schemas.fileMatch.item.desc']);
	});

	test('packaged NLS tables keep their global order across unused modules and fail on missing entries', () => {
		const entries: [string, string[]][] = [['unused', ['other']], ['owner', ['first', 'second']]];
		const owners = new Map([['owner', 'owner.ts']]);
		const messages = ['Other', 'Name {0}', 'Total {1}'];
		const translations = { owner: { first: '{0}', second: '{1}' } };
		assert.strictEqual(verifyNlsTables(entries, messages, translations, owners), 2);
		assert.throws(() => verifyNlsTables(entries, messages.slice(0, 2), translations, owners), /owner:second/);
		assert.throws(() => verifyNlsTables(entries, [...messages, 'extra'], translations, owners), /misaligned/);
		assert.throws(() => verifyNlsTables(entries, messages, { owner: { first: '{0}' } }, owners), /owner:second/);
	});

	test('the update and release notes service must stay on BeCoder', () => {
		for (const key of ['updateMode', 'showReleaseNotes']) {
			const changed = { ...contents, [moduleId]: { ...contents[moduleId], [key]: 'Microsoft Update' } };
			assert.throws(() => verifyCoreTranslations(changed), /BeCoder update service/);
		}
	});

	test('restoring removed modules or individual keys fails', () => {
		const moduleId = 'vs/workbench/contrib/timeline/browser/timelinePane';
		assert.throws(() => verifyCoreTranslations({ ...contents, 'vs/workbench/contrib/chat/browser/chat': {} }), /unsupported product module/);
		assert.throws(() => verifyCoreTranslations({ ...contents, [moduleId]: { ...contents[moduleId], 'timeline.noSCM': 'SCM' } }), /removed product translation/);
	});

	test('actual editor, local history and Markdown resources ship in Chinese', () => {
		const core = [
			['vs/workbench/services/editor/browser/editorResolverService', 'editorResolver.largeFileFallback'],
			['vs/workbench/contrib/localHistory/browser/localHistoryCommands', 'unsafeRestoreTarget', 'restoreStagingChanged', 'restoreTargetChanged', 'restoreTargetReadonly'],
			['vs/workbench/contrib/timeline/browser/timelinePane', 'timeline.showWorkspaceTimeline', 'timeline.compareSelected', 'timelineInputAriaLabel'],
			['vs/workbench/contrib/mediaPreview/browser/mediaPreviewActions', 'imagePreview.reopenAsPreview'],
			['vs/workbench/browser/workbench.contribution', 'modernUIFrostedGlass', 'modernUIFrostedGlassOpacity']
		];
		for (const [id, ...keys] of core) {
			for (const key of keys) {
				assert.match(contents[id]?.[key] ?? '', /[\u3400-\u9fff]/, `${id}:${key}`);
			}
		}
		const markdown = readJson<{ contents: { package: Record<string, string> } }>(translations.get('vscode.markdown-language-features')!).contents.package;
		for (const key of ['markdown.editor.zoomIn', 'markdown.editor.zoomOut', 'markdown.editor.resetZoom', 'configuration.markdown.editor.zoom']) {
			assert.match(markdown[key] ?? '', /[\u3400-\u9fff]/, key);
		}
	});
});

suite('Bundled display language cache', () => {
	test('offline Chinese works with fresh and stale profiles, English preferences and corrupted caches', async t => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-display-language-'));
		t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
		const nlsMetadataPath = path.join(root, 'out');
		const userDataPath = path.join(root, 'profile');
		fs.mkdirSync(nlsMetadataPath);
		fs.mkdirSync(userDataPath);
		const extensionRoot = path.join(root, 'extensions', path.basename(languagePackRoot));
		fs.cpSync(languagePackRoot, extensionRoot, { recursive: true });
		const moduleId = 'vs/workbench/contrib/localHistory/browser/localHistoryCommands';
		fs.writeFileSync(path.join(nlsMetadataPath, 'nls.keys.json'), JSON.stringify([[moduleId, ['restoreTargetReadonly']]]));
		fs.writeFileSync(path.join(nlsMetadataPath, 'nls.messages.json'), JSON.stringify(['The file is read-only.']));
		const source = await build({ entryPoints: [path.join(repositoryRoot, 'src/vs/base/node/nls.ts')], bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent' });
		const { resolveNLSConfiguration } = await import('data:text/javascript;base64,' + Buffer.from(source.outputFiles[0].text).toString('base64')) as {
			resolveNLSConfiguration(context: { userLocale: string; osLocale: string; userDataPath: string; nlsMetadataPath: string; nlsMetadataHash: string }): Promise<{
				resolvedLanguage: string;
				languagePack?: { messagesFile: string; translationsConfigFile: string; corruptMarkerFile: string };
			}>;
		};
		const load = (userLocale: string, nlsMetadataHash = 'current') => resolveNLSConfiguration({ userLocale, osLocale: 'en', userDataPath, nlsMetadataPath, nlsMetadataHash });
		const first = await load('zh-cn');
		assert.strictEqual(first.resolvedLanguage, 'zh-cn');
		assert.ok(first.languagePack);
		const expected = readJson<string[]>(first.languagePack.messagesFile);
		assert.match(expected[0], /[\u3400-\u9fff]/);
		fs.writeFileSync(path.join(userDataPath, 'languagepacks.json'), JSON.stringify({ 'zh-cn': { hash: 'stale', translations: { vscode: 'missing' } } }));
		const english = await load('en');
		assert.strictEqual(english.resolvedLanguage, 'en');
		assert.strictEqual(english.languagePack, undefined);
		fs.writeFileSync(first.languagePack.messagesFile, '[]');
		fs.writeFileSync(first.languagePack.corruptMarkerFile, 'corrupt');
		const rebuilt = await load('zh-cn');
		assert.ok(rebuilt.languagePack);
		assert.deepStrictEqual(readJson(rebuilt.languagePack.messagesFile), expected);
		const mappings = readJson<Record<string, string>>(rebuilt.languagePack.translationsConfigFile);
		assert.strictEqual(mappings['vscode.markdown-language-features'], path.join(extensionRoot, 'translations/extensions/vscode.markdown-language-features.i18n.json'));
		const updated = await load('zh-cn', 'updated');
		assert.ok(updated.languagePack);
		assert.notStrictEqual(updated.languagePack.messagesFile, rebuilt.languagePack.messagesFile);
		assert.deepStrictEqual(readJson(updated.languagePack.messagesFile), expected);
	});
	test('Get Problem labels are localized separately from stored statement language', async () => {
		const folder = path.join(extensionsRoot, 'becoder.oj-connect');
		const load = async (file: string) => {
			const source = await build({ entryPoints: [path.join(folder, file)], bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent' });
			return import('data:text/javascript;base64,' + Buffer.from(source.outputFiles[0].text).toString('base64'));
		};
		const { OjPreferences } = await load('src/preferences.ts');
		const { localizeLabels } = await load('src/views/labels.ts');
		const zh = readJson<Record<string, string>>(path.join(folder, 'l10n/bundle.l10n.zh-cn.json'));
		const preferences = new Map<string, string>();
		const problem = new OjPreferences({ get: (key: string) => preferences.get(key), update: async (key: string, value: string) => preferences.set(key, value) });
		const locales = ['en', 'zh-CN'];
		const labels = localizeLabels((key: string) => {
			verifyMessage(`Get Problem:${key}`, key, zh[key]);
			return zh[key];
		});
		assert.match(labels.statementLanguage, /[\u3400-\u9fff]/);
		assert.strictEqual(problem.statementLocale(locales), 'en');
		await problem.selectStatementLocale('zh-CN');
		assert.strictEqual(localizeLabels((key: string) => key).statementLanguage, 'Statement language');
		assert.strictEqual(problem.statementLocale(locales), 'zh-CN');
		assert.strictEqual(problem.statementLocale(['en']), 'en');
		assert.strictEqual(problem.statementLocale(locales), 'zh-CN');
	});
});
