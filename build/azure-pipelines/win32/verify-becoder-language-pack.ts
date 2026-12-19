/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import fs from 'node:fs';
import path from 'node:path';

type Translations = Record<string, Record<string, string>>;

const forbiddenModulePatterns = [
	/^vs\/sessions\//,
	/^vs\/platform\/(?:agentHost|agentPlugins|defaultAccount|localTranscription|mcp|networkFilter|otel|sandbox|webContentExtractor)\//,
	/^vs\/workbench\/contrib\/(?:agentsVoice|chat|debug|editTelemetry|inlineChat|mcp|remoteCodingAgents|replNotebook|welcomeAgentSessions|welcomeOnboarding)\//,
	/^vs\/workbench\/services\/(?:agentHost|aiEmbeddingVector|aiRelatedInformation|aiSettingsSearch|chat|mcp)\//,
	/(?:^|\/)(?:mainThread|extHost)(?:Agent|Ai|Chat|CodeMapper|Debug|Embedding|LanguageModel|Mcp)/i,
	/^vs\/platform\/git\//,
	/^vs\/workbench\/contrib\/(?:git|scm)\//,
	/^vs\/workbench\/contrib\/terminalContrib\/(?:inlineHint|suggest)\//,
	/(?:^|\/)(?:mainThread|extHost)(?:GitExtensionService|QuickDiff|SCM)$/,
];

const removedMixedTranslations = new Map([
	['vs/workbench/contrib/accessibility/browser/accessibilityConfiguration', ['verbosity.scm']],
	['vs/workbench/api/browser/viewsExtensionPoint', ['views.scm']],
	['vs/workbench/contrib/files/browser/files.contribution', ['everything', 'formatOnSaveMode', 'modification', 'modificationIfAvailable']],
	['vs/workbench/contrib/search/browser/patternInputWidget', ['onlySearchInChangedFiles']],
	['vs/workbench/contrib/timeline/browser/timelinePane', ['timeline.noSCM']],
	['vs/workbench/contrib/tasks/common/jsonSchema_v2', ['JsonSchema.inAgents']],
	['vs/workbench/contrib/terminal/common/terminalContextKey', ['terminalSuggestWidgetVisible']],
	['vs/workbench/contrib/terminal/common/terminalColorRegistry', ['terminalInitialHintForeground']],
	['vs/workbench/contrib/terminalContrib/accessibility/browser/terminalAccessibilityHelp', ['suggest', 'suggestCommands', 'suggestCommandsMore', 'suggestConfigure', 'suggestLearnMore', 'suggestTrigger']],
	['vs/workbench/contrib/externalTerminal/electron-browser/externalTerminal.contribution', ['sourceControlRepositories.openInTerminalKind']],
	['vs/workbench/contrib/preferences/browser/settingsEditor2', ['moreThanOneResultWithAiAvailable', 'noAiResults', 'noResultsWithAiAvailable', 'oneResultWithAiAvailable', 'showAiResultsDisabled', 'showAiResultsEnabled']],
	['vs/workbench/contrib/preferences/browser/settingsLayout', ['scm']],
	['vs/workbench/contrib/welcomeOverlay/browser/welcomeOverlay', ['welcomeOverlay.git']],
	['vs/workbench/services/actions/common/menusExtensionPoint', [
		'menus.artifactContext',
		'menus.artifactGroupContext',
		'menus.changeTitle',
		'menus.debugCallstackContext',
		'menus.debugCreateConfiguation',
		'menus.debugToolBar',
		'menus.debugVariablesContext',
		'menus.debugWatchContext',
		'menus.historyItemContext',
		'menus.historyItemRefContext',
		'menus.input',
		'menus.resourceFolderContext',
		'menus.resourceGroupContext',
		'menus.resourceStateContext',
		'menus.scmHistoryTitle',
		'menus.scmSourceControl',
		'menus.scmSourceControlInline',
		'menus.scmSourceControlTitle',
		'menus.scmTitle',
		'searchPanel.aiResultsCommands',
	]],
]);

export function verifyMessage(owner: string, english: string, chinese: string | undefined): void {
	if (typeof chinese !== 'string' || !chinese.trim()) {
		throw new Error(`Missing Simplified Chinese translation: ${owner}`);
	}
	if (typeof english !== 'string' || !english.trim()) {
		throw new Error(`Missing English message: ${owner}`);
	}
	const placeholders = (value: string) => (value.match(/\{\d+\}|\$\{[a-zA-Z][\w.:-]*\}/g) ?? []).sort().join(',');
	if (placeholders(english) !== placeholders(chinese)) {
		throw new Error(`Mismatched placeholders for ${owner}: ${placeholders(english)} vs ${placeholders(chinese)}`);
	}
}

export function verifyCoreTranslations(contents: Translations): void {
	if (!contents || typeof contents !== 'object' || Array.isArray(contents)) {
		throw new Error('The Simplified Chinese language pack does not contain a valid contents object.');
	}
	for (const moduleName of Object.keys(contents)) {
		if (forbiddenModulePatterns.some(pattern => pattern.test(moduleName))) {
			throw new Error(`The Simplified Chinese language pack contains an unsupported product module: ${moduleName}`);
		}
	}

	const update = contents['vs/platform/update/common/update.config.contribution'];
	// allow-any-unicode-next-line
	if (!update?.updateMode?.includes('BeCoder 更新服务') || !update.showReleaseNotes?.includes('BeCoder 更新服务')
		|| !update.default?.includes('BeCoder') || !update.enableWindowsBackgroundUpdates?.includes('BeCoder')
		|| Object.values(update).some(value => /Microsoft|VS Code|Visual Studio Code/i.test(value))) {
		throw new Error('Updates and release notes must identify the BeCoder update service.');
	}

	const imageCarouselTranslations = contents['vs/workbench/contrib/imageCarousel/browser/imageCarousel.contribution'];
	if (!imageCarouselTranslations
		|| imageCarouselTranslations.openImagesInCarousel !== '\u5728\u56fe\u50cf\u9884\u89c8\u4e2d\u6253\u5f00'
		|| Object.hasOwn(imageCarouselTranslations, 'imageCarousel.chat.enabled')
		|| Object.hasOwn(imageCarouselTranslations, 'openImageInCarousel')) {
		throw new Error('The Simplified Chinese language pack does not preserve the ordinary Images Preview boundary.');
	}

	const authenticationTranslations = contents['vs/workbench/api/browser/mainThreadAuthentication'];
	if (!authenticationTranslations || typeof authenticationTranslations !== 'object') {
		throw new Error('The Simplified Chinese language pack is missing generic Authentication translations.');
	}

	for (const [moduleName, keys] of removedMixedTranslations) {
		const moduleTranslations = contents[moduleName];
		for (const key of keys) {
			if (moduleTranslations && Object.hasOwn(moduleTranslations, key)) {
				throw new Error(`The Simplified Chinese language pack contains a removed product translation: ${moduleName}.${key}`);
			}
		}
	}

	const listTranslations = contents['vs/platform/list/browser/listService'];
	if (!listTranslations || typeof listTranslations.multiSelectModifier !== 'string' || /\bscm\b|\u6e90\u4ee3\u7801\u7ba1\u7406/i.test(listTranslations.multiSelectModifier)) {
		throw new Error('The Simplified Chinese language pack still describes the removed SCM view in generic list settings.');
	}

	const searchTranslations = contents['vs/workbench/contrib/search/browser/search.contribution'];
	if (!searchTranslations
		|| typeof searchTranslations['search.defaultViewMode.list'] !== 'string'
		|| typeof searchTranslations['search.defaultViewMode.tree'] !== 'string'
		|| Object.hasOwn(searchTranslations, 'scm.defaultViewMode.list')
		|| Object.hasOwn(searchTranslations, 'scm.defaultViewMode.tree')) {
		throw new Error('The Simplified Chinese language pack does not preserve SCM-free Search view-mode translations.');
	}
	for (const removedAuthenticationKey of ['xaaResourceSecretPlaceholder', 'xaaResourceSecretPrompt', 'xaaResourceSecretTitle']) {
		if (Object.hasOwn(authenticationTranslations, removedAuthenticationKey)) {
			throw new Error(`The Simplified Chinese language pack contains an MCP-specific authentication translation: ${removedAuthenticationKey}`);
		}
	}

	const issueReporterTranslation = contents['vs/workbench/contrib/issue/browser/baseIssueReporterService']?.internalPreviewMessage;
	if (typeof issueReporterTranslation !== 'string' || /copilot|mcp/i.test(issueReporterTranslation)) {
		throw new Error('The Simplified Chinese issue reporter contains an invalid diagnostic-log message.');
	}
}

interface IManifest {
	publisher: string;
	name: string;
	l10n?: string;
}

type Messages = Record<string, string | { message: string }>;

function readJson<T>(file: string): T {
	return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

function message(value: Messages[string] | undefined): string | undefined {
	return typeof value === 'string' ? value : value?.message;
}

function manifestKeys(manifest: IManifest): Set<string> {
	const keys = new Set<string>();
	JSON.stringify(manifest, (_key, value) => {
		if (typeof value === 'string' && /^%[^%]+%$/.test(value)) {
			keys.add(value.slice(1, -1));
		}
		return value;
	});
	return keys;
}

async function verifyRuntimeMessages(folder: string, id: string, bundle: Messages, failures: string[]): Promise<number> {
	const ts = await import('typescript');
	const keys = new Set<string>();
	const files = fs.globSync('{src,client/src,server/src}/**/*.{ts,tsx,mts}', {
		cwd: folder, exclude: ['**/test/**', '**/tests/**', '**/node_modules/**', '**/*.d.ts']
	});
	for (const file of files) {
		const source = fs.readFileSync(path.join(folder, file), 'utf8');
		if (!source.includes('l10n')) {
			continue;
		}
		// Use TypeScript's cooked literal text, including Unicode escapes. Dynamic
		// labels such as Get Problem's callback are exercised by their owning tests.
		const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
		const visit = (node: import('typescript').Node): void => {
			if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 't') {
				const receiver = node.expression.expression;
				const argument = node.arguments[0];
				if (((ts.isIdentifier(receiver) && receiver.text === 'l10n') || (ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'l10n'))
					&& argument && ts.isStringLiteralLike(argument)) {
					keys.add(argument.text);
				}
			}
			ts.forEachChild(node, visit);
		};
		visit(ast);
	}
	for (const key of keys) {
		try {
			verifyMessage(`${id}:runtime:${key}`, key, message(bundle[key]));
		} catch (error) {
			failures.push(String(error));
		}
	}
	return keys.size;
}

async function verifyExtensions(root: string, extensions: string, pack: string, source: boolean): Promise<{ manifestCount: number; runtimeCount: number }> {
	const failures: string[] = [];
	let runtimeCount = 0;
	const manifest = readJson<IManifest & { contributes: { localizations: { languageId: string; translations: { id: string; path: string }[] }[] } }>(path.join(pack, 'package.json'));
	const declarations = manifest.contributes.localizations.find(locale => locale.languageId === 'zh-cn')?.translations ?? [];
	const entries = new Map(declarations.map(entry => [entry.id, entry.path]));
	if (entries.size !== declarations.length || entries.get('vscode') !== './translations/main.i18n.json') {
		throw new Error('Invalid or duplicate language-pack translation registrations.');
	}
	// Match doPackageLocalExtensionsStream; the staged application already contains the filtered payload.
	const excluded = new Set<string>();
	if (source) {
		const packaging = fs.readFileSync(path.resolve(extensions, '../build/lib/extensions.ts'), 'utf8');
		for (const name of ['excludedForOIDistribution', 'excludedExtensions']) {
			const list = new RegExp(`const ${name} = (?:new Set\\()?\\[([\\s\\S]*?)\\]\\)?;`).exec(packaging);
			if (!list) {
				throw new Error(`Missing production packaging list: ${name}`);
			}
			for (const match of list[1].matchAll(/'([^']+)'/g)) {
				excluded.add(match[1]);
			}
		}
		const product = readJson<{ builtInExtensions: { name: string }[] }>(path.resolve(extensions, '../product.json'));
		for (const entry of product.builtInExtensions) {
			excluded.add(entry.name);
		}
	}
	const payload = new Set<string>();
	let count = 0;
	for (const folder of fs.readdirSync(extensions, { withFileTypes: true })) {
		const dir = path.join(extensions, folder.name);
		if (!folder.isDirectory() || excluded.has(folder.name) || !fs.existsSync(path.join(dir, 'package.json'))) {
			continue;
		}
		const extension = readJson<IManifest>(path.join(dir, 'package.json'));
		const id = `${extension.publisher}.${extension.name}`;
		const keys = manifestKeys(extension);
		const translationPath = entries.get(id);
		let chinese: Messages;
		let runtime: Messages = {};
		if (id.startsWith('vscode.') && keys.size && !translationPath) {
			throw new Error(`Missing language-pack registration for ${id}`);
		}
		if (translationPath) {
			if (translationPath !== `./translations/extensions/${id}.i18n.json` || !id.startsWith('vscode.')) {
				throw new Error(`Unexpected translation registration: ${id}`);
			}
			payload.add(id);
			const { contents } = readJson<{ contents: { package: Messages; bundle?: Messages } }>(path.join(pack, translationPath));
			chinese = contents.package;
			runtime = contents.bundle ?? {};
			for (const key of Object.keys(chinese)) {
				if (!keys.has(key)) {
					throw new Error(`Unused manifest translation: ${id}:${key}`);
				}
			}
			for (const [key, value] of Object.entries(contents.bundle ?? {})) {
				verifyMessage(`${id}:bundle:${key}`, key, message(value));
			}
		} else if (keys.size || extension.l10n) {
			if (extension.l10n) {
				runtime = readJson<Messages>(path.join(dir, extension.l10n, 'bundle.l10n.zh-cn.json'));
			}
			chinese = readJson<Messages>(path.join(dir, 'package.nls.zh-cn.json'));
		} else {
			continue;
		}
		runtimeCount += await verifyRuntimeMessages(path.join(root, 'extensions', folder.name), id, runtime, failures);
		const english = readJson<Messages>(path.join(dir, 'package.nls.json'));
		for (const key of keys) {
			verifyMessage(`${id}:package:${key}`, message(english[key]) ?? '', message(chinese[key]));
			count++;
		}
	}
	for (const id of entries.keys()) {
		if (id !== 'vscode' && !payload.has(id)) {
			throw new Error(`No shipped extension owns translation: ${id}`);
		}
	}
	for (const file of fs.readdirSync(path.join(pack, 'translations/extensions'))) {
		if (!payload.has(file.replace(/\.i18n\.json$/, ''))) {
			throw new Error(`Undeclared extension translation: ${file}`);
		}
	}
	if (failures.length) {
		throw new Error(failures.join('\n'));
	}
	return { manifestCount: count, runtimeCount };
}

// Use the desktop build entry points, not every source file in the checkout: the
// latter includes tests and disabled features that must not return to the pack.
async function desktopSources(root: string): Promise<Map<string, string>> {
	const { default: entries } = await import('../../buildfile.ts');
	const { build } = await import('esbuild');
	const desktop = [entries.workerEditor, entries.workerExtensionHost, entries.workerNotebook, entries.workerLanguageDetection,
		entries.workerLocalFileSearch, entries.workerProfileAnalysis, entries.workerOutputLinks, entries.workerImageEncoder,
		entries.workerBackgroundTokenization, ...entries.workbenchDesktop, ...entries.code];
	const names = [...desktop.map(entry => entry.name), 'main', 'cli', 'bootstrap-fork'];
	const result = await build({
		absWorkingDir: root, entryPoints: names.map(name => `src/${name}.ts`), bundle: true,
		write: false, metafile: true, format: 'esm', platform: 'neutral', packages: 'external', outdir: 'out',
		external: ['*.css', '*.svg', '*.png', '*.ttf', '*.html', '*.wasm', '*.node', '*.scm'],
		tsconfigRaw: { compilerOptions: { experimentalDecorators: true, useDefineForClassFields: false } }
	});
	const sources = new Map<string, string>();
	for (const input of Object.keys(result.metafile.inputs)) {
		if (input.startsWith('src/') && /\.[cm]?[jt]sx?$/.test(input)) {
			sources.set(input.slice(4).replace(/\.[^.]+$/, ''), path.join(root, input));
		}
	}
	return sources;
}

function retained(moduleId: string, key: string): boolean {
	return !forbiddenModulePatterns.some(pattern => pattern.test(moduleId)) && !removedMixedTranslations.get(moduleId)?.includes(key);
}

export function verifyNlsTables(entries: [string, string[]][], messages: string[], contents: Translations, owners: ReadonlyMap<string, string>): number {
	let index = 0;
	let count = 0;
	for (const [moduleId, keys] of entries) {
		for (const key of keys) {
			const english = messages[index++];
			if (owners.has(moduleId) && retained(moduleId, key)) {
				verifyMessage(`${moduleId}:${key}`, english, contents[moduleId]?.[key]);
				count++;
			}
		}
	}
	if (!count || index !== messages.length) {
		throw new Error('The NLS key and message tables are empty or misaligned.');
	}
	return count;
}

async function verifySources(owners: ReadonlyMap<string, string>, contents: Translations): Promise<number> {
	const ts = await import('typescript');
	let count = 0;
	const unused = new Set(Object.entries(contents).flatMap(([moduleId, messages]) => Object.keys(messages).map(key => `${moduleId}:${key}`)));
	for (const [moduleId, file] of owners) {
		const source = fs.readFileSync(file, 'utf8');
		if (!source.includes('/nls.js')) {
			continue;
		}
		const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
		const functions = new Set<string>();
		const namespaces = new Set<string>();
		for (const statement of ast.statements) {
			if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || !statement.moduleSpecifier.text.endsWith('/nls.js')) {
				continue;
			}
			const bindings = statement.importClause?.namedBindings;
			if (bindings && ts.isNamespaceImport(bindings)) {
				namespaces.add(bindings.name.text);
			} else if (bindings) {
				for (const binding of bindings.elements) {
					if (['localize', 'localize2'].includes((binding.propertyName ?? binding.name).text)) {
						functions.add(binding.name.text);
					}
				}
			}
		}
		const visit = (node: import('typescript').Node): void => {
			if (ts.isCallExpression(node)) {
				const call = node.expression;
				if ((ts.isIdentifier(call) && functions.has(call.text)) || (ts.isPropertyAccessExpression(call)
					&& ts.isIdentifier(call.expression) && namespaces.has(call.expression.text) && ['localize', 'localize2'].includes(call.name.text))) {
					let key: import('typescript').Expression | undefined = node.arguments[0];
					const text = node.arguments[1];
					if (key && ts.isObjectLiteralExpression(key)) {
						const property = key.properties.find(property => ts.isPropertyAssignment(property) && property.name.getText(ast) === 'key');
						key = property && ts.isPropertyAssignment(property) ? property.initializer : undefined;
					}
					if (!key || !text || !ts.isStringLiteralLike(key) || !ts.isStringLiteralLike(text)) {
						throw new Error(`Cannot inspect NLS call in ${moduleId}: ${node.getText(ast)}`);
					}
					if (retained(moduleId, key.text)) {
						verifyMessage(`${moduleId}:${key.text}`, text.text, contents[moduleId]?.[key.text]);
						unused.delete(`${moduleId}:${key.text}`);
						count++;
					}
				}
			}
			ts.forEachChild(node, visit);
		};
		visit(ast);
	}
	if (unused.size || !count) {
		throw new Error(`No active NLS source for: ${unused.values().next().value ?? 'any translation'}`);
	}
	return count;
}

if (import.meta.main) {
	const translationPath = process.argv[2];
	if (!translationPath) {
		throw new Error('A language-pack main.i18n.json path is required.');
	}
	const contents = readJson<{ contents: Translations }>(translationPath).contents;
	verifyCoreTranslations(contents);
	const root = path.resolve(import.meta.dirname, '../../..');
	const pack = path.resolve(path.dirname(translationPath), '..');
	const extensions = path.dirname(pack);
	const source = extensions === path.join(root, 'extensions');
	const { manifestCount, runtimeCount } = await verifyExtensions(root, extensions, pack, source);
	const owners = await desktopSources(root);
	for (const moduleId of Object.keys(contents)) {
		if (!owners.has(moduleId)) {
			throw new Error(`No desktop entry point owns translation: ${moduleId}`);
		}
	}
	const output = path.resolve(extensions, '../out');
	const count = source ? await verifySources(owners, contents) : verifyNlsTables(
		readJson(path.join(output, 'nls.keys.json')), readJson(path.join(output, 'nls.messages.json')), contents, owners);
	console.log(`Simplified Chinese language-pack boundary verification passed: ${count} core messages, ${manifestCount} manifest keys, ${runtimeCount} runtime keys.`);
}
