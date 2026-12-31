/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { suite, test } from 'node:test';
import { load } from 'js-yaml';
import { dirs, separateRoots, workspaceMembers } from '../../npm/dirs.ts';
import { collectImporterPackages, getLockedVersion, parsePackageKey, readPnpmLockfile } from '../pnpmLock.ts';

interface IExtensionManifest {
	readonly name?: string;
	readonly publisher?: string;
	readonly categories?: readonly string[];
	readonly dependencies?: Record<string, string>;
	readonly devDependencies?: Record<string, string>;
	readonly contributes?: {
		readonly grammars?: readonly {
			readonly path?: string;
			readonly scopeName?: string;
		}[];
		readonly themes?: readonly {
			readonly id?: string;
			readonly path?: string;
		}[];
		readonly configurationDefaults?: Record<string, Record<string, unknown>>;
		readonly configuration?: {
			readonly properties?: Record<string, unknown>;
		};
		readonly colors?: readonly { readonly id?: string }[];
		readonly commands?: readonly { readonly command?: string }[];
		readonly keybindings?: readonly unknown[];
		readonly menus?: Record<string, unknown>;
		readonly views?: Record<string, unknown>;
	};
}

const repositoryRoot = path.resolve(import.meta.dirname, '..', '..', '..');
const extensionsRoot = path.join(repositoryRoot, 'extensions');

const desktopLock = readPnpmLockfile(path.join(repositoryRoot, 'pnpm-lock.yaml'));

function lockedPackages(importer: string): Set<string> {
	return new Set(Array.from(collectImporterPackages(desktopLock, importer), key => parsePackageKey(key).name));
}

test('the desktop workspace includes OJ Connect and keeps build tooling on the Node ABI', () => {
	const oj = 'extensions/becoder.oj-connect';
	assert.ok(workspaceMembers.includes(oj));
	assert.ok(desktopLock.importers[oj]);
	assert.deepStrictEqual(separateRoots, ['build']);
	assert.ok(!desktopLock.importers['build']);
	assert.ok(readPnpmLockfile(path.join(repositoryRoot, 'build', 'pnpm-lock.yaml')).importers['.']);
	const desktop = readJson<{ packageManager: string; nativeBuild: { runtime: string; target: string } }>(path.join(repositoryRoot, 'package.json'));
	const build = readJson<{ packageManager: string; nativeBuild: { runtime: string } }>(path.join(repositoryRoot, 'build', 'package.json'));
	assert.match(desktop.packageManager, /^pnpm@\d+\.\d+\.\d+$/);
	assert.strictEqual(build.packageManager, desktop.packageManager);
	assert.strictEqual(build.nativeBuild.runtime, 'node');
	assert.strictEqual(desktop.nativeBuild.runtime, 'electron');
	assert.match(desktop.nativeBuild.target, /^\d+\.\d+\.\d+$/);
	assert.strictEqual(getLockedVersion('', 'electron'), desktop.nativeBuild.target);
});

test('OJ Connect is an independently built, localized built-in with a native browser bridge', () => {
	const extensionRoot = path.join(extensionsRoot, 'becoder.oj-connect');
	const manifest = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'package.json'), 'utf8'));
	assert.strictEqual(`${manifest.publisher}.${manifest.name}`, 'becoder.oj-connect');
	assert.strictEqual(manifest.main, './out/extension.js');
	const rootPackage = JSON.parse(fs.readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8'));
	assert.ok(rootPackage.scripts['compile-oi-extensions'].includes('pnpm --dir extensions/becoder.oj-connect run vscode:prepublish'));
	const classification = fs.readFileSync(path.join(repositoryRoot, 'build/lib/extensions.ts'), 'utf8');
	assert.match(classification, /prebuiltOIDistributionExtensions[\s\S]*?'becoder\.oj-connect'/);
	const english = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'package.nls.json'), 'utf8'));
	const chinese = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'package.nls.zh-cn.json'), 'utf8'));
	assert.deepStrictEqual(Object.keys(english).sort(), Object.keys(chinese).sort());
	assert.ok(fs.existsSync(path.join(extensionRoot, 'LICENSE')));
	const inventory = JSON.parse(fs.readFileSync(path.join(repositoryRoot, 'resources/oi-defaults/BUNDLED-COMPONENTS.json'), 'utf8'));
	assert.strictEqual(inventory.components.find((component: { id: string }) => component.id === 'becoder.oj-connect')?.version, manifest.version);
	const verifier = fs.readFileSync(path.join(repositoryRoot, 'build/azure-pipelines/win32/verify-becoder-package.ps1'), 'utf8');
	assert.ok(verifier.includes('extensions\\becoder.oj-connect\\out\\extension.js'));
	for (const asset of ['out\\markdown.js', 'dist\\site-scripts.js', 'dist\\webview.js', 'dist\\webview.css', 'dist\\katex.min.css', 'dist\\fonts\\KaTeX_Main-Regular.woff2']) {
		assert.ok(verifier.includes('extensions\\becoder.oj-connect\\' + asset));
	}
});

test('the package verifier follows the approved inventory and OJ runtime assets', () => {
	const inventory = readJson<{ components: { id: string; contentSha256?: string; packagedContentSha256?: string; spdxIdentifier: string }[] }>(path.join(repositoryRoot, 'resources/oi-defaults/BUNDLED-COMPONENTS.json'));
	const verifier = fs.readFileSync(path.join(repositoryRoot, 'build/azure-pipelines/win32/verify-becoder-package.ps1'), 'utf8');
	const ids = /\$expectedComponentIds = @\(([\s\S]*?)\r?\n\)/.exec(verifier)?.[1].match(/'([^']+)'/g)?.map(value => value.slice(1, -1));
	assert.deepStrictEqual(ids, inventory.components.map(component => component.id));
	const languagePack = inventory.components.find(component => component.id === 'ms-ceintl.vscode-language-pack-zh-hans')!;
	assert.ok(verifier.includes(languagePack.contentSha256!));
	assert.ok(verifier.includes(languagePack.packagedContentSha256!));
	const oj = inventory.components.find(component => component.id === 'becoder.oj-connect')!;
	assert.ok(oj.spdxIdentifier.includes('CC-BY-4.0'));
	assert.ok(oj.spdxIdentifier.includes('CC0-1.0'));
	for (const asset of ['dist\\syntax-worker.js', 'dist\\onig.wasm']) {
		assert.ok(verifier.includes('extensions\\becoder.oj-connect\\' + asset), 'Missing required OJ runtime asset: ' + asset);
	}
});

function readJson<T>(filePath: string): T {
	return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

function assertSameLocalizationKeys(extensionFolder: string): void {
	const english = readJson<Record<string, string>>(path.join(extensionsRoot, extensionFolder, 'package.nls.json'));
	const chinese = readJson<Record<string, string>>(path.join(extensionsRoot, extensionFolder, 'package.nls.zh-cn.json'));
	assert.deepStrictEqual(Object.keys(chinese).sort(), Object.keys(english).sort(), `${extensionFolder} localization keys differ`);
}

function computeDirectoryFilesSha256(directoryPath: string, transform?: (relativePath: string, contents: Buffer) => Buffer): string {
	const files: string[] = [];
	const collectFiles = (directory: string): void => {
		for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
			const entryPath = path.join(directory, entry.name);
			if (entry.isDirectory()) {
				collectFiles(entryPath);
			} else if (entry.isFile()) {
				files.push(path.relative(directoryPath, entryPath).split(path.sep).join('/'));
			}
		}
	};
	collectFiles(directoryPath);
	files.sort();

	const manifest = files.map(relativePath => {
		const contents = fs.readFileSync(path.join(directoryPath, relativePath));
		const fileHash = createHash('sha256').update(transform?.(relativePath, contents) ?? contents).digest('hex');
		return `${relativePath}\t${fileHash}\n`;
	}).join('');
	return createHash('sha256').update(manifest, 'utf8').digest('hex');
}

suite('OI extension boundary', () => {
	test('Runner exposes one native split-menu entry with Run before Run With Input', () => {
		const manifest = readJson<{ contributes: { commands: { command: string }[]; submenus?: { id: string; label: string; icon: string }[]; menus: Record<string, { command?: string; submenu?: string; group?: string }[]>; keybindings: { command: string; key: string }[] } }>(path.join(extensionsRoot, 'danielpinto8zz6.c-cpp-compile-run/package.json'));
		const title = manifest.contributes.menus['editor/title'];
		assert.strictEqual(title.length, 1, 'The source title bar has one Run control');
		assert.strictEqual(title[0].submenu, 'becoder.runner.runMenu');
		assert.deepStrictEqual(manifest.contributes.menus['becoder.runner.runMenu'].map(item => item.command), ['becoder.runner.run', 'becoder.runner.runWithInput']);
		assert.strictEqual(manifest.contributes.submenus?.find(item => item.id === title[0].submenu)?.icon, '$(play)');
		assert.deepStrictEqual(manifest.contributes.keybindings.map(item => [item.command, item.key]), [['becoder.runner.run', 'f5'], ['becoder.runner.runWithInput', 'shift+f5']]);
	});

	test('removes the duplicate browser history picker while retaining native and address-bar recents', () => {
		const feature = fs.readFileSync(path.join(repositoryRoot, 'src/vs/workbench/contrib/browserView/electron-browser/features/browserHistoryFeature.ts'), 'utf8');
		assert.doesNotMatch(feature, /showManagementPicker|showHistoryPicker|ShowBrowserHistoryAction|IWorkspacesService|IQuickInputService|buildPickerItems|dayLabel|dayKey/);
		for (const consumer of ['urlSuggestionProviders', '_buildRecents', '_buildHistory', 'model.deleteHistory([entry.id])', 'BrowserMaxHistoryEntriesSettingId']) {
			assert.ok(feature.includes(consumer), `Address-bar history consumer removed: ${consumer}`);
		}
		const commands = fs.readFileSync(path.join(repositoryRoot, 'src/vs/platform/browserView/common/browserView.ts'), 'utf8');
		assert.doesNotMatch(commands, /ShowHistory|\.showHistory/);
		const navigation = fs.readFileSync(path.join(repositoryRoot, 'src/vs/workbench/contrib/browserView/electron-browser/features/browserNavigationFeatures.ts'), 'utf8');
		assert.doesNotMatch(navigation, /ShowHistory|\.showHistory|History is the first action/);
		const quickAccess = fs.readFileSync(path.join(repositoryRoot, 'src/vs/workbench/contrib/search/browser/anythingQuickAccess.ts'), 'utf8');
		assert.ok(quickAccess.includes('this.historyService.getHistory()'));
	});

	test('built-in toolbar commands keep branding in palette categories rather than hover titles', () => {
		for (const [folder, category] of [['danielpinto8zz6.c-cpp-compile-run', 'BeCoder'], ['becoder.setup', 'BeCoder IDE']]) {
			const manifest = readJson<{ contributes: { commands: { title: string; category?: string }[] } }>(path.join(extensionsRoot, folder, 'package.json'));
			for (const locale of ['package.nls.json', 'package.nls.zh-cn.json']) {
				const labels = readJson<Record<string, string>>(path.join(extensionsRoot, folder, locale));
				for (const command of manifest.contributes.commands) {
					const label = labels[command.title.slice(1, -1)];
					assert.ok(label && !/BeCoder(?: IDE)?[：:]/.test(label), `${folder} ${locale}: ${label}`);
					assert.strictEqual(command.category, category, 'The command palette retains its category');
				}
			}
		}
	});

	test('reuses the workbench icon for the native browser homepage', () => {
		const iconPath = path.join(repositoryRoot, 'src', 'vs', 'workbench', 'browser', 'media', 'becoder-icon.png');
		assert.ok(fs.existsSync(iconPath), 'BeCoder homepage icon is missing');
		const styles = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'browserView', 'electron-browser', 'media', 'browser.css'), 'utf8');
		assert.match(styles, /url\(['"]\.\.\/\.\.\/\.\.\/\.\.\/browser\/media\/becoder-icon\.png['"]\)/);
		for (const buildFile of ['build/gulpfile.vscode.ts', 'build/next/index.ts']) {
			assert.doesNotMatch(fs.readFileSync(path.join(repositoryRoot, buildFile), 'utf8'), /welcomeGettingStarted\/common\/media\/becoder-icon\.png/);
		}
	});

	test('uses the native homepage without obsolete Welcome restoration or walkthrough injection', () => {
		const welcomeRoot = path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'welcomeGettingStarted', 'browser');
		const contribution = fs.readFileSync(path.join(welcomeRoot, 'gettingStarted.contribution.ts'), 'utf8');
		const startup = fs.readFileSync(path.join(welcomeRoot, 'startupPage.ts'), 'utf8');
		const help = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'browser', 'actions', 'helpActions.ts'), 'utf8');
		const notebookLayout = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'notebook', 'browser', 'controller', 'layoutActions.ts'), 'utf8');
		const notebookStartup = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'notebook', 'browser', 'contrib', 'gettingStarted', 'notebookGettingStarted.ts'), 'utf8');

		assert.match(contribution, /workbench\.action\.openWelcomePage/);
		assert.doesNotMatch(`${contribution}\n${startup}`, /IWalkthroughsService|openWalkthrough|walkthroughsExtensionPoint|selectedCategory|selectedStep|restorableWalkthroughs|showAllWalkthroughs|walkthroughs\.openOnInstall|experimentalOnboarding|StartupPageEditorResolverContribution|workbench\.welcome\.enabled/);
		assert.doesNotMatch(`${help}\n${notebookLayout}\n${notebookStartup}`, /IWalkthroughsService|workbench\.action\.openWalkthrough/);
		assert.ok(!fs.existsSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'remote')));
		assert.ok(!fs.existsSync(path.join(welcomeRoot, 'gettingStartedAccessibleView.ts')));
		assert.ok(!fs.existsSync(path.join(welcomeRoot, 'gettingStarted.ts')));
		assert.ok(!fs.existsSync(path.join(welcomeRoot, 'gettingStartedInput.ts')));
		assert.ok(!fs.existsSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'becoder', 'browser', 'beCoderNewTab.contribution.ts')));
		assert.match(startup, /BrowserHomeCommandId/);
		assert.ok(!fs.existsSync(path.join(welcomeRoot, 'gettingStartedList.ts')));
		assert.ok(!fs.existsSync(path.join(welcomeRoot, 'media', 'gettingStarted.css')));
	});

	test('keeps the native user snippets configuration flow', () => {
		const workbenchMain = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'workbench.common.main.ts'), 'utf8');
		const configureSnippets = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'snippets', 'browser', 'commands', 'configureSnippets.ts'), 'utf8');

		assert.match(workbenchMain, /contrib\/snippets\/browser\/snippets\.contribution\.js/);
		assert.match(configureSnippets, /id: 'workbench\.action\.openSnippets'/);
		assert.match(configureSnippets, /snippetService\.getSnippetFiles\(\)/);
		assert.match(configureSnippets, /currentProfile\.snippetsHome/);
		assert.match(configureSnippets, /workspaceService\.getWorkspace\(\)\.folders/);
		assert.doesNotMatch(configureSnippets, /becoder\.configureCppSnippets/);
	});

	test('does not build or package AI, local transcription, sessions, or debug workbench entrypoints', () => {
		for (const removedSourcePath of [
			'src/vs/workbench/contrib/accessibilitySignals/browser/accessibilitySignalDebuggerContribution.ts',
			'src/vs/workbench/contrib/editSessions',
			'src/vs/workbench/contrib/extensions/electron-browser/debugExtensionHostAction.ts',
			'src/vs/workbench/contrib/notebook/browser/contrib/debug',
			'src/vs/workbench/api/browser/mainThreadAiEmbeddingVector.ts',
			'src/vs/workbench/api/browser/mainThreadAiRelatedInformation.ts',
			'src/vs/workbench/api/browser/mainThreadAiSettingsSearch.ts',
			'src/vs/workbench/api/browser/mainThreadDebugService.ts',
			'src/vs/workbench/api/browser/mainThreadEmbeddings.ts',
			'src/vs/workbench/api/common/extHostAiRelatedInformation.ts',
			'src/vs/workbench/api/common/extHostAiSettingsSearch.ts',
			'src/vs/workbench/api/common/extHostDebugService.ts',
			'src/vs/workbench/api/common/extHostEmbedding.ts',
			'src/vs/workbench/api/common/extHostEmbeddingVector.ts',
			'src/vs/workbench/api/node/extHostDebugService.ts'
		]) {
			assert.ok(!fs.existsSync(path.join(repositoryRoot, removedSourcePath)), `Removed source remains: ${removedSourcePath}`);
		}

		const product = readJson<Record<string, unknown>>(path.join(repositoryRoot, 'product.json'));
		for (const property of ['agentsTelemetryAppName', 'agentSdks', 'defaultChatAgent', 'sessionsWindowAllowedExtensions', 'voiceWsUrl']) {
			assert.ok(!(Object.hasOwn(product, property)), `Unsupported product property remains: ${property}`);
		}
		const packageManifest = readJson<{
			dependencies?: Record<string, string>;
			devDependencies?: Record<string, string>;
		}>(path.join(repositoryRoot, 'package.json'));
		for (const dependency of ['@huggingface/transformers', 'onnxruntime-node']) {
			assert.ok(!(Object.hasOwn((packageManifest.dependencies ?? {}), dependency)), `AI runtime remains a product dependency: ${dependency}`);
		}
		assert.ok(Object.hasOwn((packageManifest.devDependencies ?? {}), '@playwright/test'), 'Playwright should remain available only as development test infrastructure');

		const buildfile = fs.readFileSync(path.join(repositoryRoot, 'build', 'buildfile.ts'), 'utf8');
		for (const entrypoint of [
			'vs/sessions/',
			'vs/platform/agentHost/',
			'vs/platform/localTranscription/',
			'vs/workbench/contrib/debug/node/telemetryApp'
		]) {
			assert.ok(!buildfile.includes(entrypoint), `Unsupported build entrypoint remains: ${entrypoint}`);
		}

		const gulpfile = fs.readFileSync(path.join(repositoryRoot, 'build', 'gulpfile.vscode.ts'), 'utf8');
		for (const packagedResource of [
			'out-build/vs/sessions/',
			'out-build/vs/workbench/contrib/debug/browser/media/',
			'onnxruntime-node',
			'readAgentSdkResults',
			'json.agentSdks'
		]) {
			assert.ok(!gulpfile.includes(packagedResource), `Unsupported packaged resource remains: ${packagedResource}`);
		}
		assert.ok(!fs.existsSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'welcomeOnboarding')));
		for (const buildBoundaryPath of [
			path.join(repositoryRoot, 'src', 'tsconfig.json'),
			path.join(repositoryRoot, 'build', 'next', 'index.ts'),
			path.join(repositoryRoot, 'build', 'lib', 'i18n.resources.json')
		]) {
			assert.ok(!fs.readFileSync(buildBoundaryPath, 'utf8').includes('welcomeOnboarding'), `Unsupported onboarding build entry remains: ${buildBoundaryPath}`);
		}
		assert.ok(!fs.existsSync(path.join(repositoryRoot, 'build', 'gulpfile.vscode.web.ts')));
		const eslintConfig = fs.readFileSync(path.join(repositoryRoot, 'eslint.config.js'), 'utf8');
		const extensionGulpfile = fs.readFileSync(path.join(repositoryRoot, 'build', 'gulpfile.extensions.ts'), 'utf8');
		assert.match(extensionGulpfile, /extensions\/simple-browser\/tsconfig\.json/);
		assert.doesNotMatch(`${eslintConfig}\n${extensionGulpfile}`, /mermaid-markdown-features\/preview-src\/chat/);
		const packageVerifier = fs.readFileSync(path.join(repositoryRoot, 'build', 'azure-pipelines', 'win32', 'verify-becoder-package.ps1'), 'utf8');
		assert.match(packageVerifier, /resources\\app\\out\\vs\\workbench\\contrib\\welcomeOnboarding'/);
		assert.doesNotMatch(packageVerifier, /welcomeOnboarding\\browser\\media/);
		for (const excludedIcon of [
			'agent*.svg',
			'chat*.svg',
			'copilot*.svg',
			'mcp*.svg',
			'new-session.svg',
			'send-to-remote-agent.svg',
			'session-in-progress*.svg',
			'share-window.svg',
			'terminal-secure.svg'
		]) {
			assert.ok(gulpfile.includes(`!**/@vscode/codicons/src/icons/${excludedIcon}`), `AI codicon source is not excluded from packaging: ${excludedIcon}`);
		}

		const entrypointPaths = [
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'workbench.common.main.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'workbench.desktop.main.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'workbench.web.main.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'api', 'browser', 'extensionHost.contribution.ts')
		];
		const entrypoints = entrypointPaths.map(filePath => fs.readFileSync(filePath, 'utf8')).join('\n');
		for (const unsupportedRegistration of [
			'/sessions/',
			'/agentHost/',
			'/mcp/',
			'/chat/',
			'/inlineChat/',
			'/agentsVoice/',
			'/aiEmbeddingVector/',
			'/aiRelatedInformation/',
			'/aiSettingsSearch/',
			'/editTelemetry/',
			'/localTranscription/',
			'/remoteCodingAgents/',
			'/debug/'
		]) {
			assert.ok(!entrypoints.includes(unsupportedRegistration), `Unsupported runtime registration remains: ${unsupportedRegistration}`);
		}

		for (const removedPath of [
			path.join(repositoryRoot, 'build', 'agent-sdk'),
			path.join(repositoryRoot, 'build', 'npm', 'stubs', 'sharp'),
			path.join(repositoryRoot, 'src', 'vs', 'platform', 'agentHost'),
			path.join(repositoryRoot, 'src', 'vs', 'platform', 'agentPlugins'),
			path.join(repositoryRoot, 'src', 'vs', 'platform', 'localTranscription'),
			path.join(repositoryRoot, 'src', 'vs', 'platform', 'mcp'),
			path.join(repositoryRoot, 'src', 'vs', 'platform', 'networkFilter'),
			path.join(repositoryRoot, 'src', 'vs', 'platform', 'webContentExtractor'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'chat'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'editTelemetry'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'inlineChat'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'notebook', 'browser', 'contrib', 'chat'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'notebook', 'browser', 'view', 'cellParts', 'chat'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'mcp'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'remoteCodingAgents'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'search', 'browser', 'AISearch'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'terminalContrib', 'chat'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'terminalContrib', 'chatAgentTools'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'welcomeAgentSessions'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'agentEditorComments'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'agentHost'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'aiEmbeddingVector'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'aiRelatedInformation'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'aiSettingsSearch'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'chat'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'mcp')
		]) {
			const files = fs.existsSync(removedPath) ? fs.readdirSync(removedPath, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()) : [];
			assert.deepStrictEqual(files, [], `Removed product resource still contains files: ${removedPath}`);
		}

		const accessibilitySources = [
			path.join(repositoryRoot, 'src', 'vs', 'platform', 'accessibilitySignal', 'browser', 'accessibilitySignalService.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'accessibility', 'browser', 'accessibilityConfiguration.ts')
		].map(filePath => fs.readFileSync(filePath, 'utf8')).join('\n');
		for (const unsupportedSetting of [
			'accessibility.signals.chatUserActionRequired',
			'accessibility.signals.chatResponsePending',
			'audioCues.chatResponsePending',
			'accessibility.debugWatchVariableAnnouncements',
			'accessibility.replEditor.readLastExecutionOutput'
		]) {
			assert.ok(!accessibilitySources.includes(unsupportedSetting), `Unsupported accessibility setting remains: ${unsupportedSetting}`);
		}
		for (const removedAudio of [
			'chatEditModifiedFile.mp3',
			'chatUserActionRequired.mp3',
			'requestSent.mp3',
			'responseReceived1.mp3',
			'responseReceived2.mp3',
			'responseReceived3.mp3',
			'responseReceived4.mp3'
		]) {
			assert.ok(!fs.existsSync(path.join(repositoryRoot, 'src', 'vs', 'platform', 'accessibilitySignal', 'browser', 'media', removedAudio)), `Unsupported Chat audio remains: ${removedAudio}`);
		}

		const stableApi = fs.readFileSync(path.join(repositoryRoot, 'src', 'vscode-dts', 'vscode.d.ts'), 'utf8');
		for (const removedNamespace of ['namespace chat', 'namespace debug', 'namespace lm']) {
			assert.ok(!stableApi.includes(removedNamespace), `Unsupported extension API remains: ${removedNamespace}`);
		}
		const unsupportedProposals = fs.readdirSync(path.join(repositoryRoot, 'src', 'vscode-dts'))
			.filter(file => /^vscode\.proposed\.(?:agent|ai|browser|chat|interactive\.|languageModel|mappedEditsProvider|mcp)/i.test(file));
		assert.deepStrictEqual(unsupportedProposals, []);
		for (const removedSource of [
			path.join(repositoryRoot, 'src', 'typings', 'copilot-api.d.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'platform', 'endpoint', 'common', 'licenseAgreement.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'api', 'browser', 'mainThreadAgentEditorComments.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'api', 'common', 'extHostAgentEditorComments.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'markers', 'browser', 'markersChatContext.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'search', 'browser', 'searchChatContext.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'surveys', 'browser', 'survey.contribution.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'terminal', 'browser', 'chatTerminalCommandMirror.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'assignment', 'common', 'assignmentFilters.ts'),
			path.join(repositoryRoot, 'test', 'automation', 'src', 'agentsWindow.ts'),
			path.join(repositoryRoot, 'test', 'automation', 'src', 'chat.ts'),
			path.join(repositoryRoot, 'test', 'smoke', 'src', 'areas', 'chat', 'chatDisabled.test.ts')
		]) {
			assert.ok(!fs.existsSync(removedSource), `Unsupported AI source remains: ${removedSource}`);
		}

		const mixedCoreBoundaries: readonly [string, readonly RegExp[]][] = [
			['src/vs/editor/common/standaloneStrings.ts', [/quickChatCommand/, /startInlineChatCommand/, /chatEditorModification/, /chatEditing\.navigation/]],
			['src/vs/editor/common/textModelEditSource.ts', [/function isAiEdit/, /chatApplyEdits/, /inlineChatApplyEdit/, /EditSuggestionId/]],
			['src/vs/platform/accessibility/browser/accessibleView.ts', [/TerminalChat\s*=/, /PanelChat\s*=/, /AgentChat\s*=/, /QuickChat\s*=/, /SessionsChat\s*=/]],
			['src/vs/workbench/api/common/extHost.api.impl.ts', [/ExtHostChatAgents/, /ExtHostLanguageModels/, /ExtHostLanguageModelTools/, /ExtHostMpcService/, /ExtHostDebugService/]],
			['src/vs/workbench/api/common/extHostCommands.ts', [/MappedEdits/, /CodeMapper/]],
			['src/vs/workbench/api/common/extHost.protocol.ts', [/MainThreadChat/, /ExtHostChat/, /MainThreadLanguageModels/, /ExtHostLanguageModels/, /MainThreadMcp/, /ExtHostMcp/]],
			['src/vs/workbench/api/common/extHostTypes.ts', [/ChatResponse/, /LanguageModelChat/, /DebugConsoleMode/, /DebugVisualization/]],
			['src/vs/workbench/api/browser/viewsExtensionPoint.ts', [/contrib\/debug\/common\/debug/, /'debug'\s*:\s*\{/, /RequiresChatSessionsProposedAPI/]],
			['src/vs/workbench/contrib/notebook/browser/notebookBrowser.ts', [/chatHeight\??:/, /ChatInput/]],
			['src/vs/workbench/contrib/notebook/browser/viewModel/codeCellViewModel.ts', [/IInlineChatSessionService/, /chatHeight/]],
			['src/vs/workbench/contrib/notebook/browser/viewModel/markupCellViewModel.ts', [/IInlineChatSessionService/, /chatHeight/]],
			['src/vs/workbench/contrib/notebook/browser/diff/inlineDiff/notebookCellDiffDecorator.ts', [/chat-edit/, /chat-editing/]],
			['src/vs/workbench/contrib/notebook/browser/diff/inlineDiff/notebookOriginalCellModelFactory.ts', [/chat-edit/, /chat-editing/]],
			['src/vs/workbench/contrib/surveys/browser/surveyEditorInput.ts', [/code\.copilot/, /panel\.agent/, /agent\.codeEdit/]],
			['src/vs/workbench/contrib/surveys/browser/surveyQuestions.ts', [/CopilotPMFSurvey/, /survey\.copilotPmf/]],
		];
		for (const [relativePath, removedPatterns] of mixedCoreBoundaries) {
			const source = fs.readFileSync(path.join(repositoryRoot, relativePath), 'utf8');
			for (const removedPattern of removedPatterns) {
				assert.doesNotMatch(source, removedPattern, `Unsupported product coupling remains in ${relativePath}: ${removedPattern}`);
			}
		}

		const apiProposals = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'platform', 'extensions', 'common', 'extensionsApiProposals.ts'), 'utf8');
		assert.doesNotMatch(apiProposals, /(?:mappedEditsProvider|vscode\.proposed\.interactive\.d\.ts)/);

		const jsonClientTsconfig = readJson<{ compilerOptions?: { skipLibCheck?: boolean } }>(
			path.join(extensionsRoot, 'json-language-features', 'client', 'tsconfig.json'));
		assert.strictEqual(jsonClientTsconfig.compilerOptions?.skipLibCheck, true);
		for (const jsonClientMain of [
			path.join(extensionsRoot, 'json-language-features', 'client', 'src', 'node', 'jsonClientMain.ts'),
			path.join(extensionsRoot, 'json-language-features', 'client', 'src', 'browser', 'jsonClientMain.ts')
		]) {
			const source = fs.readFileSync(jsonClientMain, 'utf8');
			assert.match(source, /class BeCoderJSONLanguageClient extends LanguageClient/);
			assert.match(source, /registrationType\?\.method === 'textDocument\/inlineValue'/);
		}
	});

	test('drops removed upgrade install targets and the unused sessions window icon route', () => {
		for (const dir of dirs) {
			assert.doesNotMatch(dir, /^extensions\/(?:copilot|debug-auto-launch|debug-server-ready|vscode-test-resolver)(?:\/|$)/);
		}
		const codeWindow = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'platform', 'windows', 'electron-main', 'windowImpl.ts'), 'utf8');
		const nativeHost = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'platform', 'native', 'electron-main', 'nativeHostMainService.ts'), 'utf8');
		const windowActions = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'electron-browser', 'actions', 'windowActions.ts'), 'utf8');
		assert.doesNotMatch(codeWindow, /_iconPath|const iconPath = undefined/);
		assert.doesNotMatch(nativeHost, /iconPath: window\.iconPath/);
		assert.doesNotMatch(windowActions, /window\.iconPath/);
		assert.match(windowActions, /iconClasses: getIconClasses\(modelService, languageService, resource, fileKind\)/);
		assert.match(codeWindow, /new electron\.BrowserWindow\(options\)/);
	});

	test('keeps Jupyter notebook APIs compatible without restoring Debug or Remote capabilities', () => {
		const apiFactory = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'api', 'common', 'extHost.api.impl.ts'), 'utf8');
		assert.match(apiFactory, /const debug = \{/);
		assert.match(apiFactory, /onDidTerminateDebugSession: Event\.None/);
		assert.match(apiFactory, /async startDebugging\(\) \{\s*return false;/);
		assert.match(apiFactory, /registerDebugAdapterDescriptorFactory\(\) \{\s*return Disposable\.None;/);
		assert.match(apiFactory, /\bdebug,\s*\r?\n\s*env,/);
		assert.match(apiFactory, /registerPortAttributesProvider: \(\) => \{\s*checkProposedApiEnabled\(extension, 'portsAttributes'\);\s*return Disposable\.None;/);
		assert.doesNotMatch(apiFactory, /extHostTunnelService|registerPortsAttributesProvider/);
		assert.match(apiFactory, /const lm = \{/);
		assert.match(apiFactory, /async selectChatModels\(\) \{\s*return \[\];/);
		assert.match(apiFactory, /onDidChangeChatModels: Event\.None/);
		assert.match(apiFactory, /registerTool\(\) \{\s*return Disposable\.None;/);
		assert.match(apiFactory, /async invokeTool\(\) \{\s*throw new Error\('Language model tools are not available in BeCoder\.'\);/);
		assert.match(apiFactory, /tools: \[\]/);
		assert.match(apiFactory, /\blm,\s*\r?\n\s*notebooks,/);
		assert.doesNotMatch(apiFactory, /ExtHostLanguageModels|ExtHostLanguageModelTools|registerLanguageModelTool/);

		const ipynbManifest = readJson<{
			contributes?: {
				commands?: { command?: string }[];
				menus?: Record<string, { command?: string }[]>;
				notebooks?: { type?: string; selector?: { filenamePattern?: string }[] }[];
			};
		}>(path.join(extensionsRoot, 'ipynb', 'package.json'));
		assert.ok(ipynbManifest.contributes?.notebooks?.some(notebook =>
			notebook.type === 'jupyter-notebook' && notebook.selector?.some(selector => selector.filenamePattern === '*.ipynb')));
		assert.ok(!ipynbManifest.contributes?.commands?.some(command => command.command === 'notebook.cellOutput.addToChat'));
		assert.ok(!Object.values(ipynbManifest.contributes?.menus ?? {}).flat().some(menu => menu.command === 'notebook.cellOutput.addToChat'));

		const rendererManifest = readJson<{
			contributes?: { notebookRenderer?: { id?: string }[] };
		}>(path.join(extensionsRoot, 'notebook-renderers', 'package.json'));
		assert.ok(rendererManifest.contributes?.notebookRenderer?.some(renderer => renderer.id === 'vscode.builtin-renderer'));

		const notebookContribution = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'notebook', 'browser', 'notebook.contribution.ts'), 'utf8');
		assert.doesNotMatch(notebookContribution, /notebookService\.getContributedNotebookTypes\(\);|notebookService\.getEditorTypes\(\);/);
		assert.doesNotMatch(notebookContribution, /controller\/chat|contrib\/debug|NotebookVariables/);

		const runtimeScanner = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'extensions', 'electron-browser', 'cachedExtensionScanner.ts'), 'utf8');
		const runtimeExcludedExtensions = /const excludedOIDistributionExtensions = new Set\(\[([\s\S]*?)\n\]\);/.exec(runtimeScanner)?.[1] ?? '';
		assert.doesNotMatch(runtimeExcludedExtensions, /'ipynb'|'notebook-renderers'/);

		const product = readJson<{
			extensionEnabledApiProposals?: Record<string, string[]>;
		}>(path.join(repositoryRoot, 'product.json'));
		assert.deepStrictEqual(product.extensionEnabledApiProposals?.['ms-toolsai.jupyter'], [
			'notebookDeprecated',
			'notebookMessaging',
			'notebookMime',
			'contribNotebookStaticPreloads',
			'portsAttributes',
			'quickPickSortByLabel',
			'notebookKernelSource',
			'interactiveWindow',
			'quickPickItemTooltip',
			'notebookExecution',
			'notebookCellExecution',
			'notebookVariableProvider',
			'notebookReplDocument'
		]);
		assert.deepStrictEqual(product.extensionEnabledApiProposals?.['ms-toolsai.jupyter-renderers'], [
			'contribNotebookStaticPreloads'
		]);
		assert.deepStrictEqual(product.extensionEnabledApiProposals?.['ms-python.python'], [
			'contribEditorContentMenu',
			'quickPickSortByLabel',
			'testObserver',
			'quickPickItemTooltip',
			'terminalDataWriteEvent',
			'terminalExecuteCommandEvent',
			'notebookReplDocument',
			'notebookVariableProvider'
		]);
		assert.ok(!product.extensionEnabledApiProposals?.['ms-python.python']?.includes('codeActionAI'));
	});

	test('keeps generic authentication without AI or MCP account policy', () => {
		const commonWorkbench = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'workbench.common.main.ts'), 'utf8');
		assert.match(commonWorkbench, /contrib\/authentication\/browser\/authentication\.contribution\.js/);

		const stableApi = fs.readFileSync(path.join(repositoryRoot, 'src', 'vscode-dts', 'vscode.d.ts'), 'utf8');
		assert.match(stableApi, /namespace authentication[\s\S]*registerAuthenticationProvider/);

		const authenticationPaths = [
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'api', 'browser', 'mainThreadAuthentication.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'api', 'common', 'extHostAuthentication.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'authentication', 'common', 'authentication.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'authentication', 'browser', 'authenticationService.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'authentication', 'browser', 'authentication.contribution.ts')
		];
		const authenticationSources = authenticationPaths.map(filePath => fs.readFileSync(filePath, 'utf8')).join('\n');
		assert.doesNotMatch(authenticationSources, /(?:chat|agent|copilot|language.?model|mcp|defaultAccount|entitlement|quota|sku|tracking.?id)/i);
		assert.match(authenticationSources, /registerAuthenticationProvider/);

		for (const removedPath of [
			path.join(repositoryRoot, 'src', 'vs', 'base', 'common', 'defaultAccount.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'platform', 'defaultAccount'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'policies', 'browser', 'accountPolicyGate.contribution.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'platform', 'policy', 'common', 'copilotManagedSettings.ts')
		]) {
			const remainingFiles = !fs.existsSync(removedPath)
				? []
				: fs.statSync(removedPath).isDirectory()
					? fs.readdirSync(removedPath, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
					: [removedPath];
			assert.deepStrictEqual(remainingFiles, [], `AI account implementation remains: ${removedPath}`);
		}
	});

	test('keeps ordinary Browser View access without extraction or automation channels', () => {
		const desktopWorkbench = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'workbench.desktop.main.ts'), 'utf8');
		assert.match(desktopWorkbench, /contrib\/browserView\/electron-browser\/browserView\.contribution\.js/);
		const appSource = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'code', 'electron-main', 'app.ts'), 'utf8');
		assert.match(appSource, /BrowserViewMainService/);
		assert.match(appSource, /ipcBrowserViewChannelName/);

		for (const ordinaryBrowserFeature of [
			'browserNavigationFeatures.ts',
			'browserHistoryFeature.ts',
			'browserFavoritesFeature.ts',
			'browserPermissionsFeature.ts',
			'browserEditorFindFeature.ts',
			'browserEditorZoomFeature.ts',
			'browserDevToolsFeature.ts'
		]) {
			assert.ok(fs.existsSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'browserView', 'electron-browser', 'features', ordinaryBrowserFeature)));
		}

		for (const removedAutomationPath of [
			path.join(repositoryRoot, 'src', 'vscode-dts', 'vscode.proposed.browser.d.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'api', 'browser', 'mainThreadBrowsers.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'api', 'common', 'extHostBrowsers.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'platform', 'browserView', 'common', 'playwrightService.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'platform', 'browserView', 'node', 'playwrightService.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'platform', 'browserView', 'node', 'playwrightChannel.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'platform', 'browserView', 'common', 'browserViewGroup.ts')
		]) {
			assert.ok(!fs.existsSync(removedAutomationPath), `Browser automation entry remains: ${removedAutomationPath}`);
		}

		const browserSources = [
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'api', 'common', 'extHost.protocol.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'api', 'browser', 'extensionHost.contribution.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'code', 'electron-main', 'app.ts')
		].map(filePath => fs.readFileSync(filePath, 'utf8')).join('\n');
		assert.doesNotMatch(browserSources, /MainThreadBrowsers|ExtHostBrowsers|IBrowserViewCDPService|browserViewGroup|startCDPSession/);
	});

	test('keeps generic assignment and Notebook diagnostics without AI actions', () => {
		const commonWorkbench = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'workbench.common.main.ts'), 'utf8');
		assert.match(commonWorkbench, /services\/assignment\/common\/assignmentService\.js/);

		const assignmentService = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'assignment', 'common', 'assignmentService.ts'), 'utf8');
		assert.match(assignmentService, /class WorkbenchAssignmentService/);
		assert.doesNotMatch(assignmentService, /CopilotAssignmentFilterProvider|defaultAccount|chatEntitlement/);

		const sourceTsconfig = fs.readFileSync(path.join(repositoryRoot, 'src', 'tsconfig.json'), 'utf8');
		assert.ok(!fs.existsSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'assignment', 'common', 'assignmentFilters.ts')));
		assert.doesNotMatch(sourceTsconfig, /vs\/workbench\/services\/assignment\/common\/assignmentFilters\.ts/);
		assert.doesNotMatch(sourceTsconfig, /vs\/workbench\/services\/assignment\/\*\*/);
		assert.doesNotMatch(sourceTsconfig, /contrib\/notebook\/browser\/contrib\/cellDiagnostics\/\*\*/);

		const notebookContribution = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'notebook', 'browser', 'notebook.contribution.ts'), 'utf8');
		assert.match(notebookContribution, /contrib\/cellDiagnostics\/cellDiagnostics\.js/);
		assert.match(notebookContribution, /\[NotebookSetting\.cellFailureDiagnostics\][\s\S]*default: true/);

		const diagnosticsRoot = path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'notebook', 'browser', 'contrib', 'cellDiagnostics');
		const diagnosticsSource = [
			'cellDiagnosticEditorContrib.ts',
			'cellDiagnosticsActions.ts',
			'diagnosticCellStatusBarContrib.ts'
		].map(file => fs.readFileSync(path.join(diagnosticsRoot, file), 'utf8')).join('\n');
		assert.match(diagnosticsSource, /markerService\.changeOne/);
		assert.match(diagnosticsSource, /CodeActionController\.get/);
		assert.doesNotMatch(diagnosticsSource, /IChatAgentService|InlineChatController|IChatWidgetService|notebook\.cell\.chat\./);

		const standaloneStrings = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'editor', 'common', 'standaloneStrings.ts'), 'utf8');
		const editorAccessibilityHelp = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'accessibility', 'browser', 'editorAccessibilityHelp.ts'), 'utf8');
		assert.doesNotMatch(standaloneStrings, /debug\.startDebugging|debugConsole\.(?:setBreakpoint|addToWatch|executeSelection)/);
		assert.doesNotMatch(editorAccessibilityHelp, /AccessibilityHelpNLS\.(?:startDebugging|setBreakpoint|addToWatch|debugExecuteSelection)/);
	});

	test('keeps ordinary Images Preview without Chat integration', () => {
		const commonWorkbench = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'workbench.common.main.ts'), 'utf8');
		assert.match(commonWorkbench, /contrib\/imageCarousel\/browser\/imageCarousel\.contribution\.js/);

		const sourceTsconfig = fs.readFileSync(path.join(repositoryRoot, 'src', 'tsconfig.json'), 'utf8');
		assert.doesNotMatch(sourceTsconfig, /vs\/workbench\/contrib\/imageCarousel\/\*\*/);
		assert.doesNotMatch(sourceTsconfig, /componentFixtures\/imageCarousel\.fixture\.ts/);

		const contributionSource = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'imageCarousel', 'browser', 'imageCarousel.contribution.ts'), 'utf8');
		assert.match(contributionSource, /workbench\.action\.openImagesInCarousel/);
		assert.match(contributionSource, /imageCarousel\.explorerContextMenu\.enabled/);
		assert.doesNotMatch(contributionSource, /workbench\.action\.chat|imageCarousel\.chat\.enabled/);
	});

	test('keeps ordinary terminal shell identification without Agent CLI branding', () => {
		const shellTypes = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'platform', 'terminal', 'common', 'terminal.ts'), 'utf8');
		const windowsShellHelper = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'platform', 'terminal', 'node', 'windowsShellHelper.ts'), 'utf8');
		for (const retainedShell of ['PowerShell', 'Python', 'Julia', 'Node', 'NuShell', 'Xonsh']) {
			assert.match(shellTypes, new RegExp(`\\b${retainedShell}\\s*=`), `Missing ordinary shell type: ${retainedShell}`);
		}
		for (const retainedExecutable of ['cmd.exe', 'powershell.exe', 'pwsh.exe', 'bash.exe', 'git-cmd.exe', 'python', 'wsl.exe']) {
			assert.ok(windowsShellHelper.includes(retainedExecutable), `Missing ordinary Windows shell identification: ${retainedExecutable}`);
		}
		assert.doesNotMatch(shellTypes, /\b(?:Claude|Codex|CommandCode|Copilot|Gemini)\s*=/);
		assert.doesNotMatch(windowsShellHelper, /(?:claude|codex|commandcode|copilot|gemini)\.exe/);
	});

	test('removes Remote products while retaining ordinary local and network infrastructure', () => {
		const product = readJson<Record<string, unknown>>(path.join(repositoryRoot, 'product.json'));
		for (const property of [
			'serverLicenseUrl',
			'serverGreeting',
			'serverLicense',
			'serverLicensePrompt',
			'serverApplicationName',
			'serverDataFolderName',
			'tunnelApplicationName',
			'win32TunnelServiceMutex',
			'win32TunnelMutex'
		]) {
			assert.ok(!(Object.hasOwn(product, property)), `Remote product property remains: ${property}`);
		}

		for (const removedPath of [
			path.join(repositoryRoot, 'cli'),
			path.join(repositoryRoot, 'remote'),
			path.join(repositoryRoot, 'resources', 'server'),
			path.join(repositoryRoot, 'src', 'vs', 'sessions'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'agentsVoice'),
			path.join(repositoryRoot, 'src', 'vs', 'server'),
			path.join(repositoryRoot, 'src', 'vs', 'platform', 'remote'),
			path.join(repositoryRoot, 'src', 'vs', 'platform', 'remoteTunnel'),
			path.join(repositoryRoot, 'src', 'vs', 'platform', 'tunnel'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'remote'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'remoteTunnel'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'remote'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'tunnel'),
			path.join(repositoryRoot, 'build', 'gulpfile.reh.ts'),
			path.join(repositoryRoot, 'build', 'gulpfile.cli.ts'),
			path.join(repositoryRoot, 'build', 'gulpfile.vscode.web.ts'),
			path.join(repositoryRoot, 'build', 'azure-pipelines', 'cli'),
			path.join(repositoryRoot, 'build', 'azure-pipelines', 'web'),
			path.join(repositoryRoot, 'scripts', 'code-server.js'),
			path.join(repositoryRoot, 'scripts', 'code-agent-host.sh'),
			path.join(repositoryRoot, 'scripts', 'code-sessions-web.sh'),
			path.join(repositoryRoot, 'scripts', 'code-web.js'),
			path.join(repositoryRoot, 'scripts', 'code-web.sh'),
			path.join(repositoryRoot, 'scripts', 'code-web.bat'),
			path.join(repositoryRoot, 'build', 'vite', 'mobile-multi-diff.ts'),
			path.join(repositoryRoot, 'build', 'vite', 'mobile-multi-diff-worker.ts'),
			path.join(repositoryRoot, 'build', 'vite', 'mobile-multi-diff.html'),
			path.join(repositoryRoot, 'scripts', 'test-remote-integration.sh'),
			path.join(repositoryRoot, 'scripts', 'test-web-integration.sh')
		]) {
			if (!fs.existsSync(removedPath)) {
				continue;
			}
			assert.ok(fs.statSync(removedPath).isDirectory(), `Remote product file remains: ${removedPath}`);
			const files = fs.readdirSync(removedPath, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
			assert.deepStrictEqual(files, [], `Remote product directory still contains files: ${removedPath}`);
		}

		const entrypoints = [
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'workbench.common.main.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'workbench.desktop.main.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'workbench.web.main.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'electron-browser', 'desktop.main.ts'),
			path.join(repositoryRoot, 'src', 'vs', 'code', 'electron-utility', 'sharedProcess', 'sharedProcessMain.ts')
		].map(filePath => fs.readFileSync(filePath, 'utf8')).join('\n');
		assert.doesNotMatch(entrypoints, /(?:platform|services|contrib)\/(?:remote|remoteTunnel|tunnel)\//);

		const pipelineSources = [
			path.join(repositoryRoot, 'build', 'azure-pipelines', 'product-build.yml'),
			path.join(repositoryRoot, 'build', 'azure-pipelines', 'product-build-template.yml'),
			path.join(repositoryRoot, 'build', 'azure-pipelines', 'product-build-variables.yml'),
			path.join(repositoryRoot, 'build', 'azure-pipelines', 'darwin', 'product-build-darwin-ci.yml'),
			path.join(repositoryRoot, 'build', 'azure-pipelines', 'linux', 'product-build-linux-ci.yml')
		].map(filePath => fs.readFileSync(filePath, 'utf8')).join('\n');
		assert.doesNotMatch(pipelineSources, /VSCODE_(?:BUILD_(?:ALPINE|WEB)|BUILD_STAGE_(?:ALPINE|WEB)|RUN_REMOTE_TESTS)|VSCODE_TEST_SUITE:\s*Remote/);

		const publisher = fs.readFileSync(path.join(repositoryRoot, 'build', 'azure-pipelines', 'common', 'publish.ts'), 'utf8');
		assert.match(publisher, /product !== 'client'/);
		assert.doesNotMatch(publisher, /server-(?:win32|linux|darwin|alpine)|cli-(?:win32|linux|darwin|alpine)|web-standalone/);

		const preinstall = fs.readFileSync(path.join(repositoryRoot, 'build', 'npm', 'preinstall.ts'), 'utf8');
		assert.doesNotMatch(preinstall, /\bremote\b/i);
		assert.match(preinstall, /await installNodeGypHeaders\(process\.env\.npm_config_node_gyp!, config\.disturl, electronVersion\)/);
		const headerInstaller = fs.readFileSync(path.join(repositoryRoot, 'build', 'npm', 'nodeGypHeaders.ts'), 'utf8');
		assert.match(headerInstaller, /'install', '--ensure', '--dist-url', distUrl, target/);

		const launchConfiguration = fs.readFileSync(path.join(repositoryRoot, '.vscode', 'launch.json'), 'utf8');
		for (const removedLaunchName of [
			'Attach to Agent Host Process',
			'Launch VS Code Agents Internal',
			'VS Code Server (Web)',
			'VS Code Server (Web, Chrome)',
			'VS Code Server (Web, Edge)',
			'VS Code Web (Chrome)',
			'VS Code Web (Edge)',
			'VS Code Agent Host',
			'VS Code Agents',
			'Renderer and Agent Host processes'
		]) {
			assert.doesNotMatch(launchConfiguration, new RegExp(`"name"\\s*:\\s*"${removedLaunchName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
		}
		assert.doesNotMatch(launchConfiguration, /"program"\s*:\s*"[^"]*(?:code-(?:server|web|sessions-web|agent-host)|server-main|server-cli)[^"]*"/);
		assert.doesNotMatch(launchConfiguration, /"args"\s*:\s*\[[^\]]*"--agents"/s);

		const workspaceTasks = fs.readFileSync(path.join(repositoryRoot, '.vscode', 'tasks.json'), 'utf8');
		for (const removedTaskLabel of [
			'Web Ext - Build',
			'Kill Web Ext - Build',
			'Run Dev Agents',
			'Run and Compile Agents - OSS',
			'Run code server',
			'Run code web',
			'Run VS Code (Web)',
			'Launch MCP Server'
		]) {
			assert.doesNotMatch(workspaceTasks, new RegExp(`"label"\\s*:\\s*"${removedTaskLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
		}
		assert.doesNotMatch(workspaceTasks, /"(?:command|script)"\s*:\s*"(?:compile-cli|watch-cli|compile-web|watch-web|[^"]*code-(?:server|web|sessions-web|agent-host)[^"]*)"/);

		const workspaceSettings = fs.readFileSync(path.join(repositoryRoot, '.vscode', 'settings.json'), 'utf8');
		assert.doesNotMatch(workspaceSettings, /"[^"]*(?:remote|tunnel|agentHost|agentSessions)[^"]*"\s*:/i);

		const packageManifest = readJson<{ readonly scripts?: Record<string, string> }>(path.join(repositoryRoot, 'package.json'));
		for (const removedScript of ['compile-cli', 'watch-cli', 'compile-web', 'watch-web']) {
			assert.equal(packageManifest.scripts?.[removedScript], undefined, `Removed product script remains: ${removedScript}`);
		}
		for (const [scriptName, scriptCommand] of Object.entries(packageManifest.scripts ?? {})) {
			assert.doesNotMatch(scriptCommand, /(?:scripts\/code-(?:server|web|sessions-web|agent-host)|build\/gulpfile\.(?:cli|reh|vscode\.web))/, `Removed product command remains in script ${scriptName}`);
		}

		const network = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'base', 'common', 'network.ts'), 'utf8');
		assert.match(network, /export const http = 'http'/);
		assert.match(network, /export const https = 'https'/);
		assert.match(network, /export const file = 'file'/);
		assert.match(network, /export const vscodeBrowser = 'vscode-browser'/);
		assert.doesNotMatch(network, /vscodeRemote\s*=|vscode-remote/);

		const commonMain = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'workbench.common.main.ts'), 'utf8');
		const desktopMain = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'workbench.desktop.main.ts'), 'utf8');
		const extensionContribution = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'extensions', 'browser', 'extensions.contribution.ts'), 'utf8');
		const processExplorer = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'processExplorer', 'browser', 'processExplorerControl.ts'), 'utf8');
		const browserFileDialog = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'dialogs', 'browser', 'fileDialogService.ts'), 'utf8');
		const gettingStartedContent = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'welcomeGettingStarted', 'common', 'gettingStartedContent.ts'), 'utf8');
		assert.match(commonMain, /services\/authentication\/browser\/authenticationService\.js/);
		assert.match(commonMain, /contrib\/tasks\/browser\/task\.contribution\.js/);
		assert.match(desktopMain, /contrib\/browserView\/electron-browser\/browserView\.contribution\.js/);
		assert.match(desktopMain, /contrib\/terminal\/electron-browser\/terminal\.contribution\.js/);
		assert.match(extensionContribution, /id: SELECT_INSTALL_VSIX_EXTENSION_COMMAND_ID/);
		assert.match(extensionContribution, /id: INSTALL_EXTENSION_FROM_VSIX_COMMAND_ID/);
		assert.match(extensionContribution, /when: CONTEXT_HAS_LOCAL_SERVER/);
		assert.match(processExplorer, /id: 'killProcess'/);
		assert.match(processExplorer, /id: 'copyAll'/);
		assert.doesNotMatch(processExplorer, /debug\.startFromConfig|id: 'debug'|isDebuggable|attachTo/);
		assert.match(browserFileDialog, /triggerDownload/);
		assert.match(browserFileDialog, /triggerUpload/);
		assert.doesNotMatch(browserFileDialog, /Open Remote|workbench\.action\.remote\.showMenu/);
		assert.doesNotMatch(gettingStartedContent, /topLevelRemoteOpen|topLevelOpenTunnel|workbench\.action\.remote\.show(?:Menu|WebStartEntryActions)/);
	});

	test('ships native media previews with their encoder and one PDF provider', () => {
		const encoder = 'vs/workbench/contrib/mediaPreview/browser/imageEncoderWorkerMain';
		assert.ok(fs.existsSync(path.join(repositoryRoot, 'src', `${encoder}.ts`)));
		for (const file of ['build/buildfile.ts', 'build/next/index.ts']) {
			assert.ok(fs.readFileSync(path.join(repositoryRoot, file), 'utf8').includes(encoder), file);
		}
		for (const file of ['build/gulpfile.vscode.ts', 'build/lib/mangle/index.ts']) {
			assert.ok(fs.readFileSync(path.join(repositoryRoot, file), 'utf8').includes('buildfile.workerImageEncoder'), file);
		}
		const pdfProviders: string[] = [];
		for (const folder of fs.readdirSync(extensionsRoot)) {
			const manifestPath = path.join(extensionsRoot, folder, 'package.json');
			if (!fs.existsSync(manifestPath)) {
				continue;
			}
			const manifest = readJson<{ publisher: string; name: string; contributes?: { customEditors?: { viewType: string; selector?: { filenamePattern: string }[] }[] } }>(manifestPath);
			for (const editor of manifest.contributes?.customEditors ?? []) {
				assert.ok(!['imagePreview.previewEditor', 'vscode.videoPreview', 'vscode.audioPreview'].includes(editor.viewType));
				if (editor.viewType === 'pdf.view' || editor.selector?.some(selector => selector.filenamePattern.toLowerCase() === '*.pdf')) {
					pdfProviders.push(`${manifest.publisher}.${manifest.name}`);
				}
			}
		}
		assert.deepStrictEqual(pdfProviders, ['becoder.pdf']);
	});

	test('owns the Stage 4.6 dependency, terminal, SCM, and workspace boundary', () => {
		const packageManifest = readJson<{
			dependencies?: Record<string, string>;
			devDependencies?: Record<string, string>;
		}>(path.join(repositoryRoot, 'package.json'));
		const workspace = load(fs.readFileSync(path.join(repositoryRoot, 'pnpm-workspace.yaml'), 'utf8')) as {
			overrides?: Record<string, string>;
			allowBuilds: Record<string, boolean>;
		};
		const packages = lockedPackages('.');
		for (const name of ['cpu-features', 'ssh2']) {
			assert.ok(!Object.hasOwn(packageManifest.dependencies ?? {}, name));
			assert.ok(!Object.hasOwn(packageManifest.devDependencies ?? {}, name));
			assert.ok(!Object.hasOwn(workspace.overrides ?? {}, name));
			assert.ok(!Object.entries(workspace.allowBuilds).some(([key, allowed]) => allowed && (key === name || key.startsWith(`${name}@`))));
			assert.ok(!packages.has(name), `The desktop dependency graph must not include ${name}`);
		}
		assert.ok(!Object.hasOwn(packageManifest.devDependencies ?? {}, '@types/ssh2'));
		assert.ok(!fs.existsSync(path.join(repositoryRoot, 'build', 'npm', 'stubs', 'cpu-features')));

		for (const removedPath of [
			'src/vs/workbench/contrib/terminalContrib/inlineHint',
			'src/vs/workbench/contrib/terminalContrib/suggest',
			'src/vs/workbench/contrib/scm',
			'src/vs/workbench/contrib/git',
			'src/vs/platform/git',
			'src/vs/workbench/api/browser/mainThreadSCM.ts',
			'src/vs/workbench/api/common/extHostSCM.ts',
		]) {
			assert.ok(!fs.existsSync(path.join(repositoryRoot, removedPath)), `Removed Stage 4.6 source remains: ${removedPath}`);
		}

		const commonWorkbench = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'workbench.common.main.ts'), 'utf8');
		const desktopWorkbench = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'workbench.desktop.main.ts'), 'utf8');
		assert.doesNotMatch(commonWorkbench, /contrib\/(?:git|scm)\//);
		assert.doesNotMatch(commonWorkbench, /terminalContrib\/(?:inlineHint|suggest)\//);
		for (const retainedContribution of [
			'contrib/multiDiffEditor/browser/multiDiffEditor.contribution.js',
			'contrib/timeline/browser/timeline.service.contribution.js',
			'contrib/timeline/browser/timeline.contribution.js',
			'contrib/mediaPreview/browser/mediaPreview.contribution.js',
			'services/lifecycle/common/unattendedRestart.js',
			'contrib/localHistory/browser/localHistory.contribution.js',
			'contrib/tasks/browser/task.contribution.js',
			'contrib/markdown/browser/markdown.contribution.js',
		]) {
			assert.ok(commonWorkbench.includes(retainedContribution), `Ordinary Workbench contribution was lost: ${retainedContribution}`);
		}
		const timelineContribution = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'timeline', 'browser', 'timeline.contribution.ts'), 'utf8');
		assert.match(timelineContribution, /readonly hideByDefault = true;/);
		assert.match(timelineContribution, /readonly canToggleVisibility = true;/);
		assert.match(desktopWorkbench, /contrib\/tasks\/electron-browser\/taskService\.js/);
		assert.match(desktopWorkbench, /contrib\/browserView\/electron-browser\/browserView\.contribution\.js/);

		const publicApi = fs.readFileSync(path.join(repositoryRoot, 'src', 'vscode-dts', 'vscode.d.ts'), 'utf8');
		assert.doesNotMatch(publicApi, /namespace scm|SourceControl|withScmProgress|ProgressLocation\.SourceControl/);
		assert.doesNotMatch(publicApi, /TerminalCompletionProvider|registerTerminalCompletionProvider/);
		const progressTypes = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'platform', 'progress', 'common', 'progress.ts'), 'utf8');
		const progressService = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'progress', 'browser', 'progressService.ts'), 'utf8');
		const welcomeViews = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'welcomeViews', 'common', 'viewsWelcomeExtensionPoint.ts'), 'utf8');
		const extensionCategories = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'platform', 'extensions', 'common', 'extensions.ts'), 'utf8');
		const viewGroups = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'common', 'views.ts'), 'utf8');
		const viewsSchema = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'api', 'browser', 'viewsExtensionPoint.ts'), 'utf8');
		assert.doesNotMatch(progressTypes, /\bScm\s*=/);
		assert.doesNotMatch(progressService, /ProgressLocation\.Scm|workbench\.scm/);
		assert.doesNotMatch(welcomeViews, /workbench\.(?:scm|debug\.welcome)|Clone Repository/);
		assert.doesNotMatch(extensionCategories, /'SCM Providers'/);
		assert.doesNotMatch(viewGroups, /\bSCM\s*=/);
		assert.doesNotMatch(viewsSchema, /explorer and scm/);

		const searchView = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'search', 'browser', 'searchView.ts'), 'utf8');
		assert.doesNotMatch(searchView, /ISCMService|onlySearchInChangedFiles|changedFileUris/);
		assert.match(searchView, /onlySearchInOpenEditors/);
		const timelinePane = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'timeline', 'browser', 'timelinePane.ts'), 'utf8');
		assert.doesNotMatch(timelinePane, /scm\.providerCount|timeline\.noSCM/);
		assert.match(timelinePane, /workbench\.localHistory\.enabled/);

		const workspaceConfiguration = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'configuration', 'browser', 'configuration.ts'), 'utf8');
		const workspaceRecommendations = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'extensionRecommendations', 'common', 'workspaceExtensionsConfig.ts'), 'utf8');
		const taskService = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'tasks', 'browser', 'abstractTaskService.ts'), 'utf8');
		assert.match(workspaceConfiguration, /FOLDER_SETTINGS_NAME/);
		assert.match(workspaceConfiguration, /TASKS_CONFIGURATION_KEY/);
		assert.match(workspaceRecommendations, /\.vscode\/extensions\.json/);
		assert.match(taskService, /\.vscode\/tasks\.json/);
		const settingsEditor = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'preferences', 'browser', 'settingsEditor2.ts'), 'utf8');
		const preferenceTerms = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'preferences', 'common', 'preferences.ts'), 'utf8');
		const listService = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'platform', 'list', 'browser', 'listService.ts'), 'utf8');
		assert.doesNotMatch(settingsEditor, /FEATURE_SETTING_TAG}scm|@feature:scm/);
		assert.doesNotMatch(preferenceTerms, /['"]scm['"]/);
		assert.doesNotMatch(listService, /scm view/);
		for (const integrationScriptPath of ['scripts/test-integration.sh', 'scripts/test-integration.bat']) {
			const integrationScript = fs.readFileSync(path.join(repositoryRoot, ...integrationScriptPath.split('/')), 'utf8');
			assert.doesNotMatch(integrationScript, /terminal-suggest|git-base|--suite git\b|\bcopilot\b|chat\.notifyWindow|agent-host-e2e|agentHost|AGENT_HOST_E2E|Agent Host E2E/);
		}

		const extensionBuildSource = fs.readFileSync(path.join(repositoryRoot, 'build', 'lib', 'extensions.ts'), 'utf8');
		for (const removedExtension of ['git', 'git-base', 'github', 'terminal-suggest']) {
			assert.match(extensionBuildSource, new RegExp(`'${removedExtension}'`), `Stage 4.6 package denylist is missing ${removedExtension}`);
		}
		assert.match(extensionBuildSource, /'github-authentication'/);
	});

	test('D1 统一安装、扫描和加载策略: uses only Open VSX and protects the complete BeCoder core set', () => {
		const productPath = path.join(repositoryRoot, 'product.json');
		const productText = fs.readFileSync(productPath, 'utf8');
		const product = JSON.parse(productText) as {
			extensionsGallery?: Record<string, string>;
			extensionBlacklist?: readonly string[];
			extensionControlManifestExemptions?: readonly string[];
			protectedExtensions?: readonly string[];
			builtInExtensions?: readonly { name?: string }[];
			linkProtectionTrustedDomains?: readonly string[];
		};
		assert.deepStrictEqual(product.extensionsGallery, {
			serviceUrl: 'https://open-vsx.org/vscode/gallery',
			itemUrl: 'https://open-vsx.org/vscode/item',
			latestUrlTemplate: 'https://open-vsx.org/vscode/gallery/{publisher}/{name}/latest',
			controlUrl: 'https://raw.githubusercontent.com/EclipseFdn/publish-extensions/refs/heads/master/extension-control/extensions.json'
		});
		assert.deepStrictEqual(product.extensionBlacklist, [
			'ms-vscode.cpptools',
			'ms-vscode.cpptools-extension-pack',
			'divyanshuagrawal.competitive-programming-helper'
		]);
		assert.strictEqual(product.extensionControlManifestExemptions, undefined);
		assert.deepStrictEqual(product.protectedExtensions, [
			'becoder.becoder-setup',
			'becoder.runner',
			'becoder.gcc-diagnostics',
			'becoder.cph',
			'becoder.beacon',
			'becoder.oj-connect',
			'becoder.notebook',
			'becoder.one-monokai',
			'llvm-vs-code-extensions.vscode-clangd',
			'adpyke.codesnap',
			'becoder.pdf',
			'vscode.cpp',
			'ms-ceintl.vscode-language-pack-zh-hans'
		]);
		assert.deepStrictEqual(product.linkProtectionTrustedDomains, ['https://open-vsx.org']);
		assert.deepStrictEqual(product.builtInExtensions, []);
		for (const endpoint of ['marketplace.visualstudio.com', 'marketplace.vsallin.net', 'vscode-unpkg.net', 'az764295.vo.msecnd.net']) {
			assert.ok(!productText.includes(endpoint), `Microsoft Marketplace endpoint remains in product.json: ${endpoint}`);
		}

		const extensionBuildSource = fs.readFileSync(path.join(repositoryRoot, 'build', 'lib', 'extensions.ts'), 'utf8');
		const excludedExtensions = /export const excludedForOIDistribution = new Set\(\[([\s\S]*?)\n\]\);/.exec(extensionBuildSource)?.[1] ?? '';
		assert.doesNotMatch(excludedExtensions, /'mermaid-markdown-features'/);
		assert.doesNotMatch(excludedExtensions, /'ipynb'|'notebook-renderers'/);
		const packageBuildSource = fs.readFileSync(path.join(repositoryRoot, 'build', 'gulpfile.vscode.ts'), 'utf8');
		assert.match(packageBuildSource, /const beCoderOnboarding = gulp\.src\(\[[\s\S]*'resources\/oi-defaults\/\*\*',[\s\S]*'!resources\/oi-defaults\/onboarding\/\*\*',[\s\S]*'!resources\/oi-defaults\/portable-data\/\*\*'[\s\S]*\], \{ base: '\.' \}\);/);
		assert.match(packageBuildSource, /const beCoderOnboardingWorkspace = gulp\.src\('resources\/oi-defaults\/onboarding\/\*\*', \{ base: 'resources\/oi-defaults\/onboarding', dot: true \}\)[\s\S]*path\.join\('coding'/);
		assert.ok(fs.existsSync(path.join(repositoryRoot, 'resources', 'oi-defaults', 'onboarding', 'helloCoder.cpp')));
		assert.ok(fs.existsSync(path.join(repositoryRoot, 'resources', 'oi-defaults', 'portable-data', '.becoder-open-hello-coder')));
		assert.match(packageBuildSource, /const beCoderRecipeDotfiles = gulp\.src\('resources\/oi-defaults\/toolchains\/ucrt64-sources\/recipes\/\*\*\/\.gitignore', \{ base: '\.', dot: true \}\);/);

		const gallerySource = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'platform', 'extensionManagement', 'common', 'extensionGalleryService.ts'), 'utf8');
		assert.match(gallerySource, /countMatchingProtectedExtensions[\s\S]*createFilteredExtensionPager/);
		assert.match(gallerySource, /private async getVersions[\s\S]*isProtectedExtensionId\(extensionIdentifier\.id/);
		assert.match(gallerySource, /private async getAsset[\s\S]*Gallery resources are unavailable for protected BeCoder extension/);

		const extensionManagementSource = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'platform', 'extensionManagement', 'node', 'extensionManagementService.ts'), 'utf8');
		assert.match(extensionManagementSource, /installExtensionsFromProfile[\s\S]*allowedExtensionsService\.isAllowed\(extension\)[\s\S]*addExtensionsToProfile/);
		assert.match(extensionManagementSource, /verifySignature = isBoolean\(value\) \? value : false/);

		const extensionsContribution = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'extensions', 'browser', 'extensions.contribution.ts'), 'utf8');
		assert.match(extensionsContribution, /\[VerifyExtensionSignatureConfigKey\]: \{[\s\S]*?default: false,[\s\S]*?scope: ConfigurationScope\.APPLICATION/);

		const packageManifest = readJson<{ dependencies?: Record<string, string> }>(path.join(repositoryRoot, 'package.json'));
		assert.ok(!Object.hasOwn(packageManifest.dependencies ?? {}, '@vscode/vsce-sign'), 'The proprietary Microsoft signature verifier must not be distributed with BeCoder');
	});

	test('bundles Mermaid Markdown and Notebook rendering without Chat output integration', () => {
		const extensionPath = path.join(extensionsRoot, 'mermaid-markdown-features');
		const manifest = readJson<{
			publisher?: string;
			name?: string;
			main?: string;
			browser?: string;
			enabledApiProposals?: readonly string[];
			contributes?: {
				commands?: readonly { command?: string }[];
				menus?: Record<string, readonly { when?: string }[]>;
				'markdown.previewScripts'?: readonly { path?: string }[];
				'markdown.codeBlockEditorProviders'?: readonly { id?: string; selector?: { language?: string } }[];
				notebookRenderer?: readonly { entrypoint?: { path?: string } }[];
				'markdown.markdownItPlugins'?: boolean;
				chatOutputRenderers?: unknown;
			};
		}>(path.join(extensionPath, 'package.json'));
		assert.strictEqual(`${manifest.publisher}.${manifest.name}`, 'vscode.mermaid-markdown-features');
		assert.strictEqual(manifest.main, './out/extension');
		assert.strictEqual(manifest.browser, './dist/browser/extension');
		assert.deepStrictEqual(manifest.enabledApiProposals, undefined);
		assert.strictEqual(manifest.contributes?.chatOutputRenderers, undefined);
		assert.deepStrictEqual(manifest.contributes?.['markdown.previewScripts']?.map(item => item.path), ['./webview-out/markdown-preview.js']);
		assert.deepStrictEqual(manifest.contributes?.notebookRenderer?.map(item => item.entrypoint?.path), ['./webview-out/notebook.js']);
		assert.deepStrictEqual(manifest.contributes?.['markdown.codeBlockEditorProviders']?.map(item => [item.id, item.selector?.language]), [['mermaid', 'mermaid']]);
		assert.strictEqual(manifest.contributes?.['markdown.markdownItPlugins'], true);
		assert.ok(manifest.contributes?.commands?.some(command => command.command === '_mermaid-markdown.openInEditor'));
		for (const menu of Object.values(manifest.contributes?.menus ?? {})) {
			for (const item of menu) {
				assert.doesNotMatch(item.when ?? '', /chatOutputItem/);
			}
		}

		const extensionSource = fs.readFileSync(path.join(extensionPath, 'src', 'extension.ts'), 'utf8');
		const editorSource = fs.readFileSync(path.join(extensionPath, 'src', 'editorManager.ts'), 'utf8');
		const webviewBuild = fs.readFileSync(path.join(extensionPath, 'esbuild.webview.mts'), 'utf8');
		const gitIgnore = fs.readFileSync(path.join(extensionPath, '.gitignore'), 'utf8');
		const renderingSource = fs.readFileSync(path.join(extensionPath, 'preview-src', 'shared', 'index.ts'), 'utf8');
		const combinedSource = `${extensionSource}\n${editorSource}\n${webviewBuild}`;
		assert.doesNotMatch(combinedSource, /registerChatOutputRenderer|text\/vnd\.mermaid|ChatOutputDataItem|LanguageModelTextPart|LanguageModelToolResult|chat-webview-out|preview-src[\\/]chat/);
		assert.match(extensionSource, /extendMarkdownItWithMermaid/);
		assert.match(editorSource, /webview-out/);
		assert.match(editorSource, /diagram-editor\.js/);
		assert.match(webviewBuild, /webview-out/);
		assert.match(webviewBuild, /splitting: true/);
		for (const entry of ['diagram-editor', 'markdown-preview', 'markdown-editor', 'notebook']) {
			assert.ok(webviewBuild.includes(`'${entry}':`), `Missing Mermaid entry: ${entry}`);
		}
		assert.doesNotMatch(webviewBuild, /['"]chat['"]\s*:/);
		assert.match(gitIgnore, /^webview-out$/m);
		assert.doesNotMatch(gitIgnore, /^chat-webview-out$/m);
		assert.match(renderingSource, /createMermaidErrorElement/);
		assert.match(renderingSource, /function isAbortError\(error: unknown\)/);
		assert.match(renderingSource, /if \(signal\.aborted \|\| isAbortError\(error\)\) \{\s*return;\s*\}[\s\S]*markVsCodeContextAsError\(mermaidContainer\);[\s\S]*writeOut\(mermaidContainer, createMermaidErrorElement\(error\)\.outerHTML, true\);/);
		assert.match(renderingSource, /renderMermaidBlocksInElement/);
		assert.ok(!fs.existsSync(path.join(extensionPath, 'src', 'chatOutputRenderer.ts')));
		assert.ok(!fs.existsSync(path.join(extensionPath, 'preview-src', 'chat')));
		for (const retainedPath of [
			'preview-src/diagram-preview/index.ts',
			'preview-src/diagram-preview/mermaidWebview.ts',
			'preview-src/markdown/index.ts',
			'preview-src/notebook/index.ts',
			'ThirdPartyNotices.txt'
		]) {
			assert.ok(fs.existsSync(path.join(extensionPath, retainedPath)), `Missing retained Mermaid component: ${retainedPath}`);
		}
	});

	test('pins bundled component licenses and toolchain provenance', () => {
		const inventory = readJson<{
			components?: readonly {
				id?: string;
				version?: string;
				source?: string;
				modificationStatus?: string;
				spdxIdentifier?: string;
				copyrightNotice?: string;
				archive?: string;
				sha256?: string;
				contentSha256?: string;
				packagedContentSha256?: string;
				licensePath?: string;
				upstreamCommit?: string;
				archiveLicenseEntry?: string;
				packageInventory?: string;
				correspondingSource?: string;
				thirdPartyNoticesPath?: string;
			}[];
		}>(path.join(repositoryRoot, 'resources', 'oi-defaults', 'BUNDLED-COMPONENTS.json'));
		const components = inventory.components ?? [];
		assert.deepStrictEqual(components.map(component => component.id), [
			'becoder.oj-connect',
			'becoder.cph',
			'becoder.beacon',
			'becoder.notebook',
			'code-oss',
			'electron',
			'becoder.runner',
			'vscode.vscode-theme-seti',
			'becoder.becoder-setup',
			'becoder.gcc-diagnostics',
			'llvm-vs-code-extensions.vscode-clangd',
			'adpyke.codesnap',
			'becoder.pdf',
			'becoder.one-monokai',
			'vscode.cpp',
			'vscode.mermaid-markdown-features',
			'ms-ceintl.vscode-language-pack-zh-hans',
			'clangd-windows',
			'becoder-ucrt64',
			'acorn'
		]);
		for (const component of components) {
			assert.ok(component.id && component.version && component.source);
			assert.ok(component.modificationStatus && component.spdxIdentifier && component.copyrightNotice, `Incomplete redistribution metadata for ${component.id}`);
			if (component.licensePath) {
				const licensePath = path.join(repositoryRoot, component.licensePath);
				const licenseStat = fs.statSync(licensePath);
				assert.ok(licenseStat.isDirectory() ? fs.readdirSync(licensePath).length > 0 : licenseStat.size > 0, `Missing license for ${component.id}`);
			}
		}
		const clangd = components.find(component => component.id === 'clangd-windows');
		const setup = components.find(component => component.id === 'becoder.becoder-setup');
		assert.strictEqual(setup?.spdxIdentifier, 'MIT AND GPL-3.0-or-later');
		assert.strictEqual(setup?.thirdPartyNoticesPath, 'extensions/becoder.setup/NOTICE');
		const setupManifest = readJson<{ license: string }>(path.join(extensionsRoot, 'becoder.setup', 'package.json'));
		assert.strictEqual(setupManifest.license, setup.spdxIdentifier);
		assert.match(fs.readFileSync(path.join(repositoryRoot, setup.thirdPartyNoticesPath), 'utf8'), /derives from BeCoder OJ Connect/);
		for (const file of ['sourcePaths', 'sourceLocator', 'sourceStore', 'sourcePreparation', 'sourceTemplate']) {
			assert.match(fs.readFileSync(path.join(extensionsRoot, 'becoder.setup', 'src', `${file}.ts`), 'utf8'), /GPL-3\.0-or-later/);
		}
		assert.ok(fs.existsSync(path.join(repositoryRoot, 'src', 'typings', 'becoder-source.d.ts')));
		assert.strictEqual(clangd?.sha256, 'ce54f16e0b4fd76d450eeda9664420b195360b73febcfe40e661108fa57f2ce1');
		assert.strictEqual(clangd?.archiveLicenseEntry, 'clangd_22.1.6/LICENSE.TXT');
		const kernel = components.find(component => component.id === 'code-oss');
		assert.strictEqual(kernel?.version, '1.150.0');
		assert.strictEqual(kernel?.upstreamCommit, 'c1c08d4bc39acf595a956a93846b9cd257d466af');
		assert.strictEqual(readJson<{ extensionApiVersion: string }>(path.join(repositoryRoot, 'product.json')).extensionApiVersion, kernel.version);
		const electron = components.find(component => component.id === 'electron');
		assert.strictEqual(electron?.version, '43.10.1');
		assert.strictEqual(electron?.source, 'https://github.com/electron/electron/tree/v43.10.1');
		assert.strictEqual(electron?.archive, 'electron-v43.10.1-win32-x64.zip');
		assert.strictEqual(electron?.sha256, 'ff9986831bf094c492caa2cfc34c0a8a769841f0973866f23f24388b8041c15a');
		const checksumLines = fs.readFileSync(path.join(repositoryRoot, 'build', 'checksums', 'electron.txt'), 'utf8').split(/\r?\n/);
		assert.ok(checksumLines.includes(`${electron.sha256} *${electron.archive}`));
		const cpp = components.find(component => component.id === 'vscode.cpp');
		assert.strictEqual(cpp?.source, readJson<{ version: string }>(path.join(extensionsRoot, 'cpp', 'syntaxes', 'cpp.tmLanguage.json')).version);
		assert.strictEqual(electron?.spdxIdentifier, 'MIT');
		assert.strictEqual(electron?.licensePath, 'licenses/MIT-Electron.txt');
		assert.match(fs.readFileSync(path.join(repositoryRoot, electron.licensePath), 'utf8'), /Copyright \(c\) Electron contributors/);
		const ucrt64 = components.find(component => component.id === 'becoder-ucrt64');
		assert.strictEqual(ucrt64?.sha256, 'afd3f697042da43e997186adb9e2033e5c0b1dfe5a4036c55af3f8822d5f1b01');
		assert.strictEqual(ucrt64?.packageInventory, 'resources/oi-defaults/toolchains/ucrt64-packages.json');
		assert.ok(ucrt64?.correspondingSource);
		const languagePack = components.find(component => component.id === 'ms-ceintl.vscode-language-pack-zh-hans');
		const pdf = components.find(component => component.id === 'becoder.pdf');
		assert.strictEqual(pdf?.version, '1.0.0');
		assert.strictEqual(pdf.source, 'https://github.com/microsoft/vscode/tree/1.150.0/extensions/pdf-preview');
		assert.strictEqual(pdf.spdxIdentifier, 'MIT AND Apache-2.0');
		assert.strictEqual(pdf.licensePath, 'extensions/becoder.pdf/LICENSE');
		assert.strictEqual(pdf.thirdPartyNoticesPath, 'extensions/becoder.pdf/ThirdPartyNotices.txt');
		const pdfNotices = fs.readFileSync(path.join(repositoryRoot, pdf.thirdPartyNoticesPath), 'utf8').replaceAll('\r', '');
		assert.ok(pdfNotices.includes(pdf.source));
		assert.ok(pdfNotices.includes('pdfjs-dist 6.4.299'));
		assert.ok(pdfNotices.includes(fs.readFileSync(path.join(repositoryRoot, 'licenses/MIT-VSCode.txt'), 'utf8').trim().replaceAll('\r', '')));
		const mermaid = components.find(component => component.id === 'vscode.mermaid-markdown-features');
		assert.strictEqual(mermaid?.version, '10.0.0');
		assert.strictEqual(mermaid?.source, 'https://github.com/microsoft/vscode/tree/1.150.0/extensions/mermaid-markdown-features');
		assert.strictEqual(mermaid?.licensePath, 'licenses/MIT-VSCode.txt');
		assert.strictEqual(mermaid?.thirdPartyNoticesPath, 'extensions/mermaid-markdown-features/ThirdPartyNotices.txt');
		assert.ok(fs.statSync(path.join(repositoryRoot, mermaid.thirdPartyNoticesPath)).size > 0);
		assert.strictEqual(languagePack?.version, '1.148.2026121217');
		assert.strictEqual(languagePack?.sha256, '51d66d6f3d3d5c2424272cd3f6f423448f64a11b35c40461871a980ed77d753e');
		assert.strictEqual(computeDirectoryFilesSha256(path.join(extensionsRoot, 'MS-CEINTL.vscode-language-pack-zh-hans')), languagePack?.contentSha256);
		assert.strictEqual(computeDirectoryFilesSha256(
			path.join(extensionsRoot, 'MS-CEINTL.vscode-language-pack-zh-hans'),
			(relativePath, contents) => relativePath.endsWith('.json') ? Buffer.from(JSON.stringify(JSON.parse(contents.toString('utf8')))) : contents,
		), languagePack?.packagedContentSha256);
		const gitAttributes = fs.readFileSync(path.join(repositoryRoot, '.gitattributes'), 'utf8');
		assert.match(gitAttributes, /^extensions\/MS-CEINTL\.vscode-language-pack-zh-hans\/\*\* -text whitespace=-trailing-space$/m);
		const languagePackManifest = readJson<{
			version?: string;
			engines?: { vscode?: string };
			contributes?: { localizations?: readonly { translations?: readonly { id?: string; path?: string }[] }[] };
		}>(path.join(repositoryRoot, 'extensions', 'MS-CEINTL.vscode-language-pack-zh-hans', 'package.json'));
		assert.strictEqual(languagePackManifest.version, languagePack?.version);
		assert.strictEqual(languagePackManifest.engines?.vscode, '^1.148.0');
		const languagePackTranslations = languagePackManifest.contributes?.localizations?.flatMap(localization => localization.translations ?? []) ?? [];
		for (const removedTranslationId of [
			'ms-vscode.js-debug',
			'vscode.debug-auto-launch',
			'vscode.debug-server-ready',
			'vscode.git',
			'vscode.git-base',
			'vscode.github',
			'vscode.mermaid-chat-features',
			'vscode.prompt',
			'vscode.terminal-suggest'
		]) {
			assert.ok(!languagePackTranslations.some(translation => translation.id === removedTranslationId), `Unsupported language-pack contribution remains: ${removedTranslationId}`);
			assert.ok(!fs.existsSync(path.join(extensionsRoot, 'MS-CEINTL.vscode-language-pack-zh-hans', 'translations', 'extensions', `${removedTranslationId}.i18n.json`)), `Unsupported language-pack translation remains: ${removedTranslationId}`);
		}
		assert.ok(languagePackTranslations.some(translation => translation.id === 'vscode.mermaid-markdown-features'));
		assert.ok(fs.existsSync(path.join(extensionsRoot, 'MS-CEINTL.vscode-language-pack-zh-hans', 'translations', 'extensions', 'vscode.mermaid-markdown-features.i18n.json')));
		const mainTranslation = readJson<{ contents?: Record<string, Record<string, string>> }>(
			path.join(extensionsRoot, 'MS-CEINTL.vscode-language-pack-zh-hans', 'translations', 'main.i18n.json'));
		const translatedModules = Object.keys(mainTranslation.contents ?? {});
		for (const forbiddenModulePattern of [
			/^vs\/sessions\//,
			/^vs\/platform\/(?:agentHost|agentPlugins|defaultAccount|localTranscription|mcp|networkFilter|otel|sandbox|webContentExtractor)\//,
			/^vs\/workbench\/contrib\/(?:agentsVoice|chat|debug|editTelemetry|inlineChat|mcp|remoteCodingAgents|replNotebook|welcomeAgentSessions|welcomeOnboarding)\//,
			/^vs\/workbench\/services\/(?:agentHost|aiEmbeddingVector|aiRelatedInformation|aiSettingsSearch|chat|mcp)\//,
			/(?:^|\/)(?:mainThread|extHost)(?:Agent|Ai|Chat|CodeMapper|Debug|Embedding|LanguageModel|Mcp)/i,
			/^vs\/platform\/git\//,
			/^vs\/workbench\/contrib\/(?:git|scm)\//,
			/^vs\/workbench\/contrib\/terminalContrib\/(?:inlineHint|suggest)\//,
			/(?:^|\/)(?:mainThread|extHost)(?:GitExtensionService|QuickDiff|SCM)$/
		]) {
			assert.ok(!translatedModules.some(moduleName => forbiddenModulePattern.test(moduleName)), `Unsupported language-pack module remains: ${forbiddenModulePattern}`);
		}
		const imageCarouselTranslations = mainTranslation.contents?.['vs/workbench/contrib/imageCarousel/browser/imageCarousel.contribution'] ?? {};
		assert.strictEqual(imageCarouselTranslations.openImagesInCarousel, '\u5728\u56fe\u50cf\u9884\u89c8\u4e2d\u6253\u5f00');
		const updateTranslations = mainTranslation.contents?.['vs/platform/update/common/update.config.contribution'] ?? {};
		assert.strictEqual(updateTranslations.updateMode, '配置 BeCoder 是否接收应用程序自动更新。更新将从 BeCoder 更新服务获取。');
		assert.strictEqual(updateTranslations.default, '启用自动更新检查。BeCoder 将定期自动检查更新。');
		assert.strictEqual(updateTranslations.enableWindowsBackgroundUpdates, '启用在后台下载和安装新的 BeCoder 版本。');
		assert.strictEqual(updateTranslations.showReleaseNotes, '在更新后显示发行说明。发行说明将从 BeCoder 更新服务获取。');
		assert.ok(!(Object.hasOwn(imageCarouselTranslations, 'imageCarousel.chat.enabled')));
		assert.ok(!(Object.hasOwn(imageCarouselTranslations, 'openImageInCarousel')));
		const packageVerifier = fs.readFileSync(path.join(repositoryRoot, 'build', 'azure-pipelines', 'win32', 'verify-becoder-package.ps1'), 'utf8');
		const languagePackVerifier = fs.readFileSync(path.join(repositoryRoot, 'build', 'azure-pipelines', 'win32', 'verify-becoder-language-pack.ts'), 'utf8');
		assert.match(packageVerifier, /verify-becoder-language-pack\.ts/);
		assert.doesNotMatch(packageVerifier, /main\.i18n\.json'\) -Raw[^\n]*ConvertFrom-Json/);
		assert.match(languagePackVerifier, /Object\.hasOwn\(imageCarouselTranslations, 'imageCarousel\.chat\.enabled'\)/);
		const authenticationTranslations = mainTranslation.contents?.['vs/workbench/api/browser/mainThreadAuthentication'] ?? {};
		for (const removedAuthenticationKey of ['xaaResourceSecretPlaceholder', 'xaaResourceSecretPrompt', 'xaaResourceSecretTitle']) {
			assert.ok(!(Object.hasOwn(authenticationTranslations, removedAuthenticationKey)), `MCP-specific authentication translation remains: ${removedAuthenticationKey}`);
		}
		for (const [moduleName, removedKeys] of [
			['vs/workbench/contrib/accessibility/browser/accessibilityConfiguration', ['verbosity.scm']],
			['vs/workbench/api/browser/viewsExtensionPoint', ['views.scm']],
			['vs/workbench/contrib/files/browser/files.contribution', ['everything', 'formatOnSaveMode', 'modification', 'modificationIfAvailable']],
			['vs/workbench/contrib/search/browser/patternInputWidget', ['onlySearchInChangedFiles']],
			['vs/workbench/contrib/timeline/browser/timelinePane', ['timeline.noSCM']],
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
		] as const) {
			const moduleTranslations = mainTranslation.contents?.[moduleName] ?? {};
			for (const removedKey of removedKeys) {
				assert.ok(!(Object.hasOwn(moduleTranslations, removedKey)), `Removed Stage 4.6 translation remains: ${moduleName}.${removedKey}`);
			}
		}
		assert.doesNotMatch(mainTranslation.contents?.['vs/platform/list/browser/listService']?.multiSelectModifier ?? '', /\bscm\b|\u6e90\u4ee3\u7801\u7ba1\u7406/i);
		const searchTranslations = mainTranslation.contents?.['vs/workbench/contrib/search/browser/search.contribution'] ?? {};
		assert.strictEqual(typeof searchTranslations['search.defaultViewMode.list'], 'string');
		assert.strictEqual(typeof searchTranslations['search.defaultViewMode.tree'], 'string');
		assert.ok(!(Object.hasOwn(searchTranslations, 'scm.defaultViewMode.list')));
		assert.ok(!(Object.hasOwn(searchTranslations, 'scm.defaultViewMode.tree')));
		assert.strictEqual(
			mainTranslation.contents?.['vs/workbench/contrib/issue/browser/baseIssueReporterService']?.internalPreviewMessage,
			'\u5982\u679c\u8bca\u65ad\u65e5\u5fd7\u5305\u542b\u79c1\u4eba\u4fe1\u606f\uff1a'
		);

		const packages = readJson<{
			archiveSha256?: string;
			licenseFilesRoot?: string;
			recipeFilesRoot?: string;
			evidence?: { retainedLicenseFileCount?: number; retainedRecipeFileCount?: number };
			packages?: readonly { name?: string; version?: string; license?: string; recipe?: string }[];
			auxiliaryPackageSources?: readonly { name?: string; version?: string; license?: string; recipe?: string }[];
			licenseMappings?: Record<string, readonly string[]>;
			recipes?: Record<string, { commit?: string; pkgbuildSha256?: string; filesSha256?: string }>;
			unownedArchiveEntries?: readonly string[];
		}>(path.join(repositoryRoot, 'resources', 'oi-defaults', 'toolchains', 'ucrt64-packages.json'));
		assert.strictEqual(packages.archiveSha256, ucrt64?.sha256);
		assert.strictEqual(packages.licenseFilesRoot, 'resources/oi-defaults/toolchains/ucrt64-licenses');
		const retainedLicenseFiles = fs.readdirSync(path.join(repositoryRoot, packages.licenseFilesRoot), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
		assert.strictEqual(retainedLicenseFiles.length, packages.evidence?.retainedLicenseFileCount);
		assert.strictEqual(retainedLicenseFiles.length, 41);
		assert.strictEqual(packages.recipeFilesRoot, 'resources/oi-defaults/toolchains/ucrt64-sources/recipes');
		const retainedRecipeFiles = fs.readdirSync(path.join(repositoryRoot, packages.recipeFilesRoot), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
		assert.strictEqual(retainedRecipeFiles.length, packages.evidence?.retainedRecipeFileCount);
		assert.strictEqual(retainedRecipeFiles.length, 64);
		assert.strictEqual(packages.packages?.length, 17);
		assert.strictEqual(packages.auxiliaryPackageSources?.length, 0);
		assert.strictEqual(new Set(packages.packages?.map(pkg => pkg.name)).size, 17);
		const recipeRoot = path.join(repositoryRoot, packages.recipeFilesRoot);
		const recipeDirectoryNames = fs.readdirSync(recipeRoot, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
		assert.deepStrictEqual(recipeDirectoryNames, Object.keys(packages.recipes ?? {}).sort());
		for (const [recipeName, recipe] of Object.entries(packages.recipes ?? {})) {
			assert.match(recipe.filesSha256 ?? '', /^[0-9a-f]{64}$/);
			assert.strictEqual(computeDirectoryFilesSha256(path.join(recipeRoot, recipeName)), recipe.filesSha256, `Retained recipe files changed for ${recipeName}`);
		}
		for (const pkg of [...(packages.packages ?? []), ...(packages.auxiliaryPackageSources ?? [])]) {
			assert.ok(pkg.name && pkg.version && pkg.license && pkg.recipe);
			const recipe = packages.recipes?.[pkg.recipe];
			assert.match(recipe?.commit ?? '', /^[0-9a-f]{40}$/);
			assert.match(recipe?.pkgbuildSha256 ?? '', /^[0-9a-f]{64}$/);
			const pkgbuildPath = path.join(recipeRoot, pkg.recipe, 'PKGBUILD');
			assert.strictEqual(createHash('sha256').update(fs.readFileSync(pkgbuildPath)).digest('hex'), recipe?.pkgbuildSha256);
			const licensePaths = packages.licenseMappings?.[pkg.name];
			assert.ok(licensePaths?.length, `Missing license mapping for ${pkg.name}`);
			for (const relativeLicensePath of licensePaths) {
				assert.ok(fs.statSync(path.join(repositoryRoot, packages.licenseFilesRoot, relativeLicensePath)).size > 0, `Missing mapped license for ${pkg.name}: ${relativeLicensePath}`);
			}
		}
		assert.deepStrictEqual(packages.unownedArchiveEntries, [
			'ucrt64/include/c++/16.2.0/x86_64-w64-mingw32/bits/debugger.h',
			'ucrt64/include/c++/16.2.0/x86_64-w64-mingw32/bits/stdc++.h.gch',
			'ucrt64/x86_64-w64-mingw32/bin/libiconv-2.dll',
			'ucrt64/x86_64-w64-mingw32/bin/libintl-8.dll',
			'ucrt64/x86_64-w64-mingw32/bin/libwinpthread-1.dll',
			'ucrt64/x86_64-w64-mingw32/bin/libzstd.dll',
			'ucrt64/x86_64-w64-mingw32/bin/zlib1.dll'
		]);

		const notices = fs.readFileSync(path.join(repositoryRoot, 'ThirdPartyNotices.txt'), 'utf8');
		assert.match(notices, /BeCoder Runner 0\.3\.0/);
		assert.match(notices, /CodeSnap 1\.3\.4[\s\S]*Copyright \(c\) 2019 Adrien Pyke/);
		for (const file of ['ThirdPartyNotices.txt', 'extensions/becoder.oj-connect/ThirdPartyNotices.txt']) {
			const text = fs.readFileSync(path.join(repositoryRoot, file), 'utf8');
			assert.match(text, /BeCoder PDF 1\.0\.0 \(Code - OSS PDF Preview 1\.150\.0 and Mozilla PDF\.js 6\.4\.299\)[\s\S]*extensions\/becoder\.pdf\/ThirdPartyNotices\.txt/);
		}
		assert.match(notices, /Mermaid Markdown Features 10\.0\.0[\s\S]*extensions\/mermaid-markdown-features\/ThirdPartyNotices\.txt/);
		assert.match(notices, /clangd 22\.1\.6 Windows binary bundle/);
		assert.match(notices, /BeCoder UCRT64 GCC 16\.2\.0 bundle/);
	});

	test('keeps Chinese translation modules tied to retained source owners', () => {
		const translations = readJson<{ contents: Record<string, unknown> }>(path.join(extensionsRoot, 'MS-CEINTL.vscode-language-pack-zh-hans', 'translations', 'main.i18n.json'));
		const missing = Object.keys(translations.contents).filter(moduleName => moduleName.startsWith('vs/') && !['.ts', '.tsx', '.js', '.mjs', '.mts'].some(extension => fs.existsSync(path.join(repositoryRoot, 'src', moduleName + extension))));
		assert.deepStrictEqual(missing, [], 'Removed upstream modules must not remain in the product language pack');
	});

	test('bundles protected Simplified Chinese and keeps BeCoder UI bilingual', () => {
		const mainSource = fs.readFileSync(path.join(repositoryRoot, 'src', 'main.ts'), 'utf8');
		assert.match(mainSource, /resolveUserLocale\(args\['locale'\], argvConfig\.locale, 'zh-cn'\)/);

		const nlsSource = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'base', 'node', 'nls.ts'), 'utf8');
		assert.match(nlsSource, /MS-CEINTL\.vscode-language-pack-zh-hans/);
		assert.match(nlsSource, /languagePacks\['zh-cn'\] = builtInPack/);

		const setupManifest = readJson<{
			contributes?: { configuration?: { properties?: Record<string, { default?: unknown; enum?: unknown; scope?: unknown; order?: unknown }> } };
		}>(path.join(extensionsRoot, 'becoder.setup', 'package.json'));
		const displayLanguage = setupManifest.contributes?.configuration?.properties?.['becoder.displayLanguage'];
		assert.deepStrictEqual(displayLanguage?.enum, ['zh-cn', 'en']);
		assert.strictEqual(displayLanguage?.default, 'zh-cn');
		assert.strictEqual(displayLanguage?.scope, 'application');
		assert.strictEqual(displayLanguage?.order, 0);

		for (const extensionFolder of ['becoder.setup', 'danielpinto8zz6.c-cpp-compile-run', 'becoder.gcc-diagnostics']) {
			assertSameLocalizationKeys(extensionFolder);
		}

		const setupSettingsSource = fs.readFileSync(path.join(extensionsRoot, 'becoder.setup', 'src', 'simpleSettings.ts'), 'utf8');
		assert.match(setupSettingsSource, /executeCommand\('workbench\.action\.openSettings'\)/);
		assert.doesNotMatch(setupSettingsSource, /@ext:becoder\.becoder-setup/);
		const displayLanguageSource = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'becoder', 'electron-browser', 'beCoderDisplayLanguage.contribution.ts'), 'utf8');
		assert.match(displayLanguageSource, /ConfigurationTarget\.USER_LOCAL/);
		assert.match(displayLanguageSource, /BeCoderSimplifiedChineseLanguagePackId/);
		assert.match(displayLanguageSource, /await this\.extensionService\.whenInstalledExtensionsRegistered\(\)/);
		assert.ok(displayLanguageSource.indexOf('whenInstalledExtensionsRegistered()') < displayLanguageSource.indexOf('await this.updateSetting(toBeCoderDisplayLanguage(Language.value()))'));
		assert.match(displayLanguageSource, /BeCoderSetupExtensionId/);
		assert.match(displayLanguageSource, /this\.logService\.error/);
		assert.match(displayLanguageSource, /setLocale\(languagePack, false, \(\) => this\.controller\.isLatestRequest\(language\)\)/);

		const localeServiceSource = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'localization', 'electron-browser', 'localeService.ts'), 'utf8');
		assert.match(localeServiceSource, /cancelButton: localize\('later', "Later"\)/);
		assert.ok(localeServiceSource.indexOf('writeLocaleValue(locale)') < localeServiceSource.indexOf('showRestartDialog(languagePackItem.label)'));

		const gallerySource = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'platform', 'extensionManagement', 'common', 'extensionGalleryService.ts'), 'utf8');
		assert.match(gallerySource, /isProtectedExtensionId\(extensionIdentifier\.id, this\.productService\.protectedExtensions\)/);
		const updateConfigurationSource = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'platform', 'update', 'common', 'update.config.contribution.ts'), 'utf8');
		assert.match(updateConfigurationSource, /configurationRegistry\.registerConfigurations\(product\.updateUrl \? \[\{/);
		assert.match(updateConfigurationSource, /new BeCoder versions in the background/);
		assert.match(updateConfigurationSource, /BeCoder update service/);
		assert.doesNotMatch(updateConfigurationSource, /new VS Code versions|Microsoft online service|Code will check for updates/);
	});

	test('ships the protected PDF editor with localized native title actions and the existing file association', () => {
		const extensionPath = path.join(extensionsRoot, 'becoder.pdf');
		const manifest = readJson<{
			name: string;
			publisher: string;
			version: string;
			license: string;
			l10n: string;
			devDependencies: Record<string, string>;
			main: string;
			engines: { vscode: string };
			activationEvents: readonly string[];
			contributes: {
				configurationDefaults: Record<string, unknown>;
				customEditors: readonly unknown[];
				configuration: { properties: Record<string, { default: unknown; enum: unknown[] }> };
				commands: { command: string; title: string; icon?: string }[];
				menus: Record<string, { command: string; when: string; group: string }[]>;
				keybindings: { command: string; key: string; when: string }[];
			};
		}>(path.join(extensionPath, 'package.json'));
		assert.strictEqual(`${manifest.publisher}.${manifest.name}`, 'becoder.pdf');
		assert.strictEqual(manifest.version, '1.0.0');
		assert.strictEqual(manifest.license, 'MIT AND Apache-2.0');
		assert.strictEqual(manifest.l10n, './l10n');
		assert.strictEqual(manifest.devDependencies['pdfjs-dist'], '6.4.299');
		assert.strictEqual(manifest.main, './out/extension.js');
		assert.strictEqual(manifest.engines.vscode, '^1.130.0');
		assert.deepStrictEqual(manifest.activationEvents, ['onCustomEditor:pdf.view']);
		const { configurationDefaults, configuration, customEditors, commands, menus, keybindings } = manifest.contributes;
		assert.deepStrictEqual(configurationDefaults, { 'workbench.editorAssociations': { '*.pdf': 'pdf.view' } });
		assert.deepStrictEqual(customEditors, [{
			viewType: 'pdf.view',
			displayName: '%becoder.editorName%',
			priority: 'default',
			selector: [{ filenamePattern: '*.pdf' }]
		}]);
		assert.strictEqual(configuration.properties['pdf.defaultZoomValue'].default, 'auto');
		assert.strictEqual(configuration.properties['pdf.sidebarViewOnLoad'].default, 0);
		assert.deepStrictEqual(configuration.properties['pdf.sidebarViewOnLoad'].enum, [0, 1, 2]);
		assertSameLocalizationKeys('becoder.pdf');
		const labels = readJson<Record<string, string>>(path.join(extensionPath, 'package.nls.zh-cn.json'));
		const active = 'activeCustomEditorId == \'pdf.view\'';
		for (const name of ['sidebar', 'zoomOut', 'zoomIn', 'goToSection', 'saveAs', 'rotate']) {
			const id = `pdfPreview.${name}`;
			const command = commands.find(entry => entry.command === id);
			assert.ok(command?.icon && labels[command.title.slice(1, -1)], `Missing localized command or icon: ${id}`);
			assert.ok(menus.commandPalette.some(entry => entry.command === id && entry.when.includes(active)), id);
			const action = menus['editor/title'].find(entry => entry.command === id);
			if (name === 'goToSection' || name === 'saveAs') {
				assert.strictEqual(action, undefined, `Unexpected PDF title button: ${id}`);
			} else {
				assert.ok(action?.group.startsWith('navigation@') && action.when.includes(active), id);
			}
		}
		assert.ok(keybindings.some(binding => binding.command === 'pdfPreview.goToSection' && binding.key === 'ctrl+shift+o' && binding.when.includes(active)));
		assert.ok(keybindings.some(binding => binding.command === 'pdfPreview.find' && binding.key === 'ctrl+f' && binding.when.includes(active)));
	});

	test('Beacon selection menu matrix is scoped to the owning reader', () => {
		const folder = 'becoder.beacon';
		const manifest = readJson<{
			activationEvents: string[];
			contributes: { commands: { command: string; title: string }[]; menus: Record<string, { command: string; when?: string }[]> };
		}>(path.join(extensionsRoot, folder, 'package.json'));
		const { commands, menus } = manifest.contributes;
		const pdf = 'webviewId == pdf.view && beCoderPdfSelection';
		const answer = 'webviewId == becoder.beacon.chat && beCoderAnswerSelection';
		const problem = 'webviewId == becoder.ojConnect.problem && beCoderProblemSelection';
		const auxiliary = 'webviewId == becoder.beacon.auxiliary && beCoderAuxiliarySelection';
		const reading = '(webviewId == markdown.preview || webviewId == vscode.markdown.preview.editor || webviewId == notebook.output) && beCoderReadingSelection';
		const expected = [
			['becoder.beacon.quotePdfSelection', pdf], ['becoder.beacon.translatePdfSelection', pdf],
			['becoder.beacon.askAnswerSelection', answer], ['becoder.beacon.quoteSelection', answer], ['becoder.beacon.translateAnswerSelection', answer],
			['becoder.beacon.quoteProblemSelection', problem], ['becoder.beacon.translateProblemSelection', problem],
			['becoder.beacon.askAuxiliarySelection', auxiliary + ' && beCoderAuxiliaryQuote'],
			['becoder.beacon.quoteAuxiliarySelection', auxiliary], ['becoder.beacon.translateAuxiliarySelection', auxiliary],
			['becoder.beacon.quoteReadingSelection', reading], ['becoder.beacon.translateReadingSelection', reading]
		];
		const checkMenus = (items: typeof menus) => {
			assert.deepStrictEqual(items['webview/context'].map(({ command, when }) => [command, when]), expected);
			assert.deepStrictEqual(items['editor/context'].map(({ command, when }) => [command, when]), [['becoder.beacon.askSelection', 'editorHasSelection'], ['becoder.beacon.translateEditorSelection', 'editorHasSelection']]);
			for (const [id] of expected) {
				assert.ok(items.commandPalette.some(item => item.command === id && item.when === 'false'), id);
			}
		};
		checkMenus(menus);
		const misplaced = structuredClone(menus);
		misplaced['webview/context'][0].when = problem;
		assert.throws(() => checkMenus(misplaced), assert.AssertionError);
		assertSameLocalizationKeys(folder);
		for (const locale of ['package.nls.json', 'package.nls.zh-cn.json']) {
			const labels = readJson<Record<string, string>>(path.join(extensionsRoot, folder, locale));
			for (const [id] of expected) {
				const title = commands.find(item => item.command === id)?.title;
				assert.ok(title && /^%[^%]+%$/.test(title) && labels[title.slice(1, -1)]?.trim(), id);
			}
		}
		for (const id of ['_becoder.beacon.analyzeDiagnostic', '_becoder.beacon.browserSelection']) {
			assert.ok(manifest.activationEvents.includes('onCommand:' + id));
		}
		assert.ok(!commands.some(item => item.command.startsWith('_becoder.')));
	});

	test('Beacon auxiliary assets and notices use the production bundle, never test fixtures or audio', () => {
		const source = (file: string) => fs.readFileSync(path.join(extensionsRoot, 'becoder.beacon', file), 'utf8');
		const build = source('build.mjs');
		const verify = fs.readFileSync(path.join(repositoryRoot, 'build/azure-pipelines/win32/verify-becoder-package.ps1'), 'utf8');
		const checkAssets = (script: string) => {
			for (const name of ['extension.cjs', 'beacon.js', 'beacon.css', 'ThirdPartyNotices.txt']) {
				assert.ok(script.includes(`becoder.beacon\\dist\\${name}'`), name);
			}
		};
		checkAssets(verify);
		assert.throws(() => checkAssets(verify.replaceAll('ThirdPartyNotices.txt', 'missing')), assert.AssertionError);
		for (const name of ['extension.cjs', 'beacon.js', 'syntax-worker.js', 'ThirdPartyNotices.txt']) {
			assert.ok(build.includes(`'dist/${name}'`), name);
		}
		assert.ok(build.includes('Object.keys(ui.metafile.inputs)'));
		assert.ok(source('webview/main.tsx').includes('import(\'./Auxiliary\')'));
		assert.ok(source('webview/Auxiliary.tsx').includes('import \'./auxiliary.css\''));
		assert.doesNotMatch(source('webview/DictionaryCard.tsx'), /<audio\b|new Audio\(|speechSynthesis/);
		const ignored = source('.vscodeignore').split(/\r?\n/);
		assert.ok(ignored.includes('test/**') && ignored.includes('dist-test/**') && !ignored.includes('dist/**'));
	});

	test('Beacon Dictionary builds authorized data, not editorial inputs', () => {
		const source = (file: string) => fs.readFileSync(path.join(extensionsRoot, 'becoder.beacon', file), 'utf8');
		const ignored = source('.vscodeignore').split(/\r?\n/);
		for (const pattern of ['dictionary-src/**', 'test/**', 'dist-test/**']) { assert.ok(ignored.includes(pattern), pattern); }
		assert.ok(!ignored.includes('resources/dictionary/**'));
		assert.match(source('build.mjs'), /compileDictionary\([\s\S]*notices\.push\(dictionaryNotice\)/);
		const compiler = source('dictionary-src/compile.mjs');
		assert.match(source('build.mjs'), /development: !process\.env\.RELEASE_VERSION/);
		assert.match(compiler, /review\.decision === 'approved'/);
		assert.match(source('build.mjs'), /releaseVersion: process\.env\.RELEASE_VERSION/);
		assert.match(compiler, /internal && \(development !== true \|\| releaseVersion\)/);
		assert.match(compiler, /internal \|\| review\.distribution === 'approved'/);
		assert.match(compiler, /BeCoder Dictionary: [\s\S]*Dictionary manifest SHA-256: .*manifest\.json[\s\S]*Dictionary source notices: \$\{JSON\.stringify\(/);
		const auxiliary = fs.readFileSync(path.join(repositoryRoot, 'src/vs/workbench/contrib/becoder/electron-browser/beaconAuxiliaryWindow.ts'), 'utf8');
		for (const host of [source('src/extension.ts'), auxiliary]) {
			assert.match(host, /const dist = .*joinPath\([^\n]+, 'dist'\);/);
			assert.deepStrictEqual(host.match(/localResourceRoots: [^\]]*\]/g), ['localResourceRoots: [dist]']);
		}
		const inventory = readJson<{ components: { id: string; thirdPartyNoticesPath: string; modificationStatus: string }[] }>(path.join(repositoryRoot, 'resources/oi-defaults/BUNDLED-COMPONENTS.json'));
		const beacon = inventory.components.find(component => component.id === 'becoder.beacon')!;
		assert.strictEqual(beacon.thirdPartyNoticesPath, 'extensions/becoder.beacon/dist/ThirdPartyNotices.txt');
		assert.match(beacon.modificationStatus, /BeCoder Dictionary/);
	});

	test('Beacon Dictionary package verifier rejects undeclared, damaged or editorial payloads', { skip: process.platform !== 'win32' }, t => {
		const verifier = path.join(repositoryRoot, 'build/azure-pipelines/win32/verify-becoder-package.ps1');
		assert.ok(/^Assert-BeaconDictionary -PackagePath \$PackagePath$/m.test(fs.readFileSync(verifier, 'utf8')), 'Package verification must check the packaged Beacon dictionary.');
		const parent = fs.realpathSync.native(os.tmpdir());
		const root = fs.mkdtempSync(path.join(parent, 'beacon-package-'));
		const identity = fs.lstatSync(root, { bigint: true });
		t.after(() => {
			assert.strictEqual(fs.realpathSync.native(root), root);
			assert.strictEqual(fs.lstatSync(root, { bigint: true }).ino, identity.ino);
			fs.rmSync(root, { recursive: true, force: true });
		});
		const sha = (data: string) => createHash('sha256').update(data).digest('hex');
		const card = { word: 'demo', sources: [{ id: 'local', title: 'Fixture' }], senses: [{ id: 'demo.g1', pos: 'n.', text: '测试', sourceIds: ['local'] }] };
		const files: Record<string, string> = Object.fromEntries(Array.from('abcdefghijklmnopqrstuvwxyz', letter => [`entries-${letter}.json`, '{}']));
		files['entries-d.json'] = JSON.stringify({ demo: card });
		files['index.json'] = JSON.stringify({ demo: [{ id: 'demo', relations: ['exact'] }] });
		const source = { id: 'local', title: 'Fixture', version: '1', attribution: 'Test', license: 'Test only', licenseText: 'Mock license\n仅供测试', changes: 'None' };
		const manifest = (data: Record<string, string>, headwordCount = 1, contestCount = 0, sources: unknown = [source]) => JSON.stringify({
			formatVersion: 1, dataVersion: 'fixture', distribution: 'approved', noticesSha256: sha(JSON.stringify(sources)), headwordCount, contestCount,
			files: Object.fromEntries(Object.entries(data).map(([file, text]) => [file, { size: Buffer.byteLength(text), sha256: sha(text) }]))
		});
		const notice = (json: string, sources: unknown = [source]) => `BeCoder Dictionary: ${JSON.parse(json).dataVersion}\r\nDictionary manifest SHA-256: ${sha(json)}\r\nDictionary source notices: ${JSON.stringify(sources)}`;
		const fixture = (name: string, data?: Record<string, string>, json = data && manifest(data), notices = json ? notice(json) : 'Other notices') => {
			const beacon = path.join(root, name, 'resources/app/extensions/becoder.beacon');
			fs.mkdirSync(path.join(beacon, 'dist'), { recursive: true });
			fs.writeFileSync(path.join(beacon, 'dist/ThirdPartyNotices.txt'), notices);
			if (data) {
				const dir = path.join(beacon, 'resources/dictionary');
				fs.mkdirSync(dir, { recursive: true });
				for (const [file, text] of Object.entries(data)) { fs.writeFileSync(path.join(dir, file), text); }
				fs.writeFileSync(path.join(dir, 'manifest.json'), json!);
			}
			return beacon;
		};
		const json = manifest(files);
		fixture('bad-empty');
		const general = fixture('ok-general', files);
		for (const name of ['package.json', 'package.nls.json', 'package.nls.zh-cn.json', 'tsconfig.json', 'l10n/bundle.l10n.zh-cn.json', 'dist/grammars/0adf123456789abc.json']) {
			fs.mkdirSync(path.dirname(path.join(general, name)), { recursive: true });
			fs.writeFileSync(path.join(general, name), '{}');
		}
		fixture('bad-missing-scope', files, json.replace('"distribution":"approved",', ''));
		fixture('bad-unknown-scope', files, json.replace('approved', 'unverified'));
		const shared = [{ ...source, licenseText: undefined, licenseFiles: ['mock.txt'] }];
		const sharedManifest = { ...JSON.parse(manifest(files, 1, 0, shared)), licensesSha256: sha(JSON.stringify({ 'mock.txt': source.licenseText })) };
		const sharedJson = JSON.stringify({ ...sharedManifest, distributionApprovedOn: '2026-01-01' });
		const sharedNotice = notice(sharedJson, shared);
		const block = `\nDictionary license: ${sha(source.licenseText)} mock.txt\n${source.licenseText}\nEnd dictionary license: mock.txt`;
		fixture('ok-shared', files, sharedJson, sharedNotice + block);
		const unapproved = JSON.stringify(sharedManifest);
		fixture('bad-flipped-scope', files, unapproved, notice(unapproved, shared) + block);
		const internal = JSON.stringify({ ...sharedManifest, distribution: 'development-only' });
		fixture(process.env.RELEASE_VERSION ? 'bad-development' : 'ok-development', files, internal, notice(internal, shared) + block);
		const pending = [{ ...shared[0], id: 'W.demo.ipa', license: 'CC BY-SA 4.0（逐页例外待复核）', version: 'oldid=1 · 2026-01-01',
			url: 'https://en.wiktionary.org/w/index.php?title=demo&oldid=1#English', history: 'https://en.wiktionary.org/w/index.php?title=demo&action=history' }];
		const { id, title, url } = pending[0];
		const pendingCard = { ...card, sources: [{ id, title, url }], senses: [{ ...card.senses[0], sourceIds: [id] }] };
		const pendingFiles = { ...files, 'entries-d.json': JSON.stringify({ demo: pendingCard }) };
		const pendingJson = JSON.stringify({ ...JSON.parse(manifest(pendingFiles, 1, 0, pending)), distribution: 'development-only', licensesSha256: sharedManifest.licensesSha256 });
		fixture('bad-pending', pendingFiles, pendingJson, notice(pendingJson, pending) + block);
		fixture('bad-missing-license-texts', files, sharedJson, sharedNotice);
		fixture('bad-damaged-license', files, sharedJson, sharedNotice + block.replace('Mock', 'Modified'));
		fixture('bad-duplicate-license', files, sharedJson, sharedNotice + block + block);
		const second = { id: 'contest', title: 'Contest', url: 'https://example.org/contest' };
		const contest = ['demo.c1', 'demo.c2'].map(id => ({ id, text: '测试', sourceIds: [second.id] }));
		const reviewed = { ...files, 'entries-d.json': JSON.stringify({ demo: { ...card, sources: [...card.sources, second], contest } }) };
		const reviewedJson = manifest(reviewed, 1, 1, [source, { ...source, ...second }]);
		const reviewedNotice = notice(reviewedJson, [source, { ...source, ...second }]).replaceAll('\r\n', '\n');
		fixture('ok-reviewed', reviewed, reviewedJson, `Other notices\n${reviewedNotice}\nMock license`);
		fixture('bad-absent-licenses', files, json, notice(json).split('\r\n').slice(0, 2).join('\r\n'));
		fixture('bad-ipa', { ...files, 'entries-d.json': JSON.stringify({ demo: { ...card, ukIpa: 'test', ipaSourceIds: ['absent'] } }) });
		fixture('bad-example', { ...files, 'entries-d.json': JSON.stringify({ demo: { ...card, examples: [{ en: 'demo', zh: '示例', sourceIds: ['absent'] }] } }) });
		fixture('bad-form-missing-index', { ...files, 'entries-d.json': JSON.stringify({ demo: { ...card, forms: [{ word: 'demos', relations: ['plural'], sourceIds: ['local'] }] } }) });
		fixture('bad-extra-mapping', { ...files, 'index.json': JSON.stringify({ ...JSON.parse(files['index.json']), demos: [{ id: 'demo', relations: ['plural'] }] }) });
		fixture('bad-forms-note', { ...files, 'entries-d.json': JSON.stringify({ demo: { ...card, formsNote: { text: '限制', sourceIds: ['absent'] } } }) });
		for (const [name, field] of Object.entries({ note: { note: '辨析', noteSourceIds: ['absent'] }, formula: { formula: { tex: 'x', text: 'x', sourceIds: ['absent'] } }, collocations: { collocations: ['demo'], collocationSourceIds: ['absent'] } })) {
			const data = { ...files, 'entries-d.json': JSON.stringify({ demo: { ...card, contest: [{ id: 'demo.c1', text: '示例', sourceIds: ['local'], ...field }] } }) };
			fixture(`bad-${name}`, data, manifest(data, 1, 1));
		}
		fixture('bad-orphan-notices', undefined, undefined, notice(json).split('\r\n')[2]);
		fixture('bad-separated', files, json, notice(json).replace('Dictionary source', '\nDictionary source'));
		fixture('bad-noncompact', files, json, notice(json).replace('[{', '[ {'));
		// Recompute both digests to exercise source validation independently of integrity checks.
		function invalidSources(name: string, sources: unknown, data = files, contestCount = 0) {
			const updated = manifest(data, 1, contestCount, sources);
			fixture(name, data, updated, notice(updated, sources));
		}
		fixture('bad-source-digest', files, json, notice(json, [{ ...source, changes: 'Altered' }]));
		invalidSources('bad-not-array', source);
		invalidSources('bad-empty-array', []);
		invalidSources('bad-duplicate-source', [source, source]);
		invalidSources('bad-extra-source', [source, { ...source, ...second }]);
		invalidSources('bad-uncovered', [source], reviewed, 1);
		invalidSources('bad-url', [source, { ...source, ...second, url: 'https://example.org/other' }], reviewed, 1);
		invalidSources('bad-title', [{ ...source, title: 'Other' }]);
		invalidSources('bad-review-metadata', [{ ...source, reviewer: 'test' }]);
		invalidSources('bad-removed-license', [{ ...source, licenseText: undefined }]);
		invalidSources('bad-pending', [{ ...source, license: '待复核' }]);
		fixture('bad-sample', files, json.replace('fixture', 'D1.1-test'));
		for (const field of Object.keys(source)) {
			invalidSources(`bad-blank-${field}`, [{ ...source, [field]: '  ' }]);
		}
		fixture('bad-unapproved', files, json, 'Other notices');
		fixture('bad-no-data', undefined, json);
		fixture('bad-version', files, json, notice(json).replace('fixture', 'old'));
		fixture('bad-hash', files, json, notice(json).replace(sha(json), '0'.repeat(64)));
		fixture('bad-partial', files, json, 'BeCoder Dictionary: fixture');
		fixture('bad-headwords', files, manifest(files, 2));
		fixture('bad-contest', files, manifest(files, 1, 1));
		fixture('bad-duplicate', files, json, notice(json) + '\n' + notice(json));
		fixture('bad-size', files, json.replace('"size":2,', '"size":3,'));
		fixture('bad-digest', files, json.replace(sha('{}'), '0'.repeat(64)));
		fixture('bad-bytes', { ...files, 'entries-a.json': '[]' }, json);
		fixture('bad-index', { ...files, 'index.json': JSON.stringify({ demo: [{ id: 'absent', relations: ['exact'] }] }) });
		fixture('bad-source', { ...files, 'entries-d.json': JSON.stringify({ demo: { ...card, sources: [] } }) });
		fs.unlinkSync(path.join(fixture('bad-missing', files), 'resources/dictionary/entries-z.json'));
		for (const dir of ['test', 'dist-test', 'dictionary-src', 'review']) { fs.mkdirSync(path.join(fixture(`bad-${dir}`, files), dir)); }
		fs.writeFileSync(path.join(fixture('bad-extra', files), 'resources/dictionary/review.json'), '{}');
		fs.writeFileSync(path.join(fixture('bad-misplaced', files), 'dist/entries-a.json'), '{}');
		fs.writeFileSync(path.join(fixture('bad-undeclared', files), 'dist/dictionary.json'), '{}');
		const linked = fixture('bad-link');
		fs.mkdirSync(path.join(linked, 'resources'));
		fs.symlinkSync(path.join(linked, 'dist'), path.join(linked, 'resources/dictionary'), 'junction');

		// Load just the production check. Never point the full package verifier at a fixture or a real stage.
		const script = String.raw`
$ErrorActionPreference = 'Stop'
$tokens = $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:BC_VERIFIER, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
$fn = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Assert-BeaconDictionary' }, $true)
. ([scriptblock]::Create($fn.Extent.Text))
foreach ($case in Get-ChildItem -LiteralPath $env:BC_CASES -Directory) {
	try { Assert-BeaconDictionary -PackagePath $case.FullName }
	catch {
		if ($case.Name -notlike 'bad-*' -or $_.Exception.Message -notlike 'Invalid Beacon dictionary*') { throw }
		continue
	}
	if ($case.Name -like 'bad-*') { throw ('Unexpectedly accepted ' + $case.Name) }
	Write-Output $case.Name
}`;
		const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
			env: { ...process.env, BC_VERIFIER: verifier, BC_CASES: root }, encoding: 'utf8', timeout: 30_000, windowsHide: true
		});
		assert.ifError(result.error);
		assert.strictEqual(result.status, 0, result.stdout + result.stderr.slice(-2000));
		assert.deepStrictEqual(result.stdout.trim().split(/\r?\n/).sort(), [...(process.env.RELEASE_VERSION ? [] : ['ok-development']), 'ok-general', 'ok-reviewed', 'ok-shared']);
	});

	test('isolates the PDF webview, preserves read-only navigation and exposes only loaded text to Beacon', () => {
		const source = (file: string) => fs.readFileSync(path.join(extensionsRoot, 'becoder.pdf', file), 'utf8');
		const host = source('src/extension.ts');
		assert.match(host, /implements vscode\.CustomReadonlyEditorProvider/);
		assert.match(host, /registerCustomEditorProvider\('pdf\.view'/);
		assert.match(host, /joinPath\(extensionRoot, 'preview-out'\)/);
		assert.match(host, /localResourceRoots: \[root\]/);
		assert.match(host, /default-src 'none'; script-src 'nonce-.*?; worker-src blob:; connect-src \$\{webview\.cspSource\};/);
		assert.match(host, /workspace\.fs\.readFile\(this\.resource\)/);
		assert.match(host, /resource\.scheme !== 'file'/);
		assert.match(host, /url\.origin !== 'https:\/\/pdf\.invalid'/);
		assert.match(host, /url\.pathname\.startsWith\('\/sibling\/'\)/);
		assert.ok(host.includes('\\.pdf$/i.test(name)') && host.includes('lstat(uri.fsPath)'));
		assert.doesNotMatch(host, /globalState|showInformationMessage|openExternal|writeFile|createWriteStream|viewer\.html|hover\.(js|css)/);
		for (const method of ['captureSelection', 'listPages', 'readPage']) {
			assert.ok(host.includes(`manager.${method}(`), `Missing PDF API: ${method}`);
		}
		assert.match(host, /bridge\.invalidate\(\)/);
		assert.match(host, /bridge\.dispose\(\)/);
		const preview = source('preview-src/index.ts');
		assert.match(preview, /annotationMode: AnnotationMode\.ENABLE,/);
		assert.match(preview, /annotationEditorMode: AnnotationEditorType\.DISABLE/);
		assert.match(preview, /enableXfa: false/);
		assert.match(preview, /useWorkerFetch: false/);
		assert.match(preview, /fetch\(`\$\{assets\}pdf\.worker\.min\.mjs`\)/);
		assert.match(preview, /installPdfSelectionCapture\(document, window,/);
		assert.match(preview, /installPdfPageReading\(window,/);
		assert.match(preview, /new Sidebar\(/);
		assert.match(preview, /event\.preventDefault\(\)/);
		assert.match(preview, /addLinkAttributes[\s\S]*?https:\/\/pdf\.invalid\/sibling\//);
		assert.match(preview, /new PDFFindController\(/);
		assert.doesNotMatch([preview, source('preview-src/sidebar.ts'), source('build.mjs')].join('\n'), /sandboxBundleSrc|PDFScriptingManager|enableScripting:\s*true|openExternal|installHovers|becoder\.shared\/browser\/hover/);
		assert.doesNotMatch(source('preview-src/selection.mjs'), /\bfetch\(|\bgetDocument\(|\breadFile\(/);
	});

	test('builds the PDF reader independently and retains the complete licensed offline asset sets without QuickJS', () => {
		const folder = 'extensions/becoder.pdf';
		assert.ok(workspaceMembers.includes(folder));
		assert.strictEqual(getLockedVersion(folder, 'pdfjs-dist'), '6.4.299');
		const root = readJson<{ scripts: Record<string, string> }>(path.join(repositoryRoot, 'package.json'));
		assert.ok(root.scripts['compile-oi-extensions'].includes(`pnpm --dir ${folder} run vscode:prepublish`));
		const packaging = fs.readFileSync(path.join(repositoryRoot, 'build/lib/extensions.ts'), 'utf8');
		assert.match(packaging, /prebuiltOIDistributionExtensions = new Set\(\[[^\]]*'becoder\.pdf'/);
		const build = fs.readFileSync(path.join(repositoryRoot, folder, 'build.mjs'), 'utf8');
		for (const input of ['src/extension.ts', 'preview-src/index.ts', 'build/pdf.worker.min.mjs', 'web/images', 'LICENSE', 'cmaps', 'standard_fonts', 'iccs', 'wasm']) {
			assert.ok(build.includes(`'${input}'`), `Missing PDF build input: ${input}`);
		}
		assert.match(build, /!file\.includes\('quickjs-eval'\)/);
		const notices = fs.readFileSync(path.join(repositoryRoot, folder, 'ThirdPartyNotices.txt'), 'utf8');
		const verifier = fs.readFileSync(path.join(repositoryRoot, 'build/azure-pipelines/win32/verify-becoder-package.ps1'), 'utf8');
		for (const file of [
			'LICENSE', 'cmaps/LICENSE', 'iccs/LICENSE', 'standard_fonts/LICENSE_FOXIT', 'standard_fonts/LICENSE_LIBERATION',
			'wasm/LICENSE_JBIG2', 'wasm/LICENSE_PDFJS_JBIG2', 'wasm/LICENSE_OPENJPEG', 'wasm/LICENSE_PDFJS_OPENJPEG', 'wasm/LICENSE_QCMS', 'wasm/LICENSE_PDFJS_QCMS'
		]) {
			const asset = `preview-out/pdfjs/${file}`;
			assert.ok(notices.includes(asset), `Missing PDF license notice: ${asset}`);
			assert.ok(verifier.includes(`${folder}/${asset}`.replaceAll('/', '\\')), `Unverified PDF license: ${asset}`);
		}
	});

	test('keeps a single C++ TextMate grammar owner', () => {
		const contributors: Array<{ extension: string; grammarPath: string | undefined }> = [];

		for (const entry of fs.readdirSync(extensionsRoot, { withFileTypes: true })) {
			if (!entry.isDirectory()) {
				continue;
			}
			const manifestPath = path.join(extensionsRoot, entry.name, 'package.json');
			if (!fs.existsSync(manifestPath)) {
				continue;
			}
			const manifest = readJson<IExtensionManifest>(manifestPath);
			for (const grammar of manifest.contributes?.grammars ?? []) {
				if (grammar.scopeName === 'source.cpp') {
					contributors.push({ extension: entry.name, grammarPath: grammar.path });
				}
			}
		}

		assert.deepStrictEqual(contributors, [
			{ extension: 'cpp', grammarPath: './syntaxes/cpp.tmLanguage.json' }
		]);
	});

	test('pins the selected Better C++ Syntax grammar snapshot', () => {
		const expectedVersion = 'https://github.com/jeff-hykin/better-cpp-syntax/commit/2fe8b635aa580a5fed0b3c4457da0d65a764168f';
		for (const file of ['cpp.tmLanguage.json', 'cpp.embedded.macro.tmLanguage.json']) {
			const grammar = readJson<{ version?: string }>(path.join(extensionsRoot, 'cpp', 'syntaxes', file));
			assert.strictEqual(grammar.version, expectedVersion);
		}

		const manifest = readJson<{ registrations?: Array<{ component?: { git?: { name?: string; commitHash?: string } }; license?: string }> }>(
			path.join(extensionsRoot, 'cpp', 'cgmanifest.json'));
		const registration = manifest.registrations?.find(entry => entry.component?.git?.name === 'jeff-hykin/better-cpp-syntax');
		assert.strictEqual(registration?.component?.git?.commitHash, '2fe8b635aa580a5fed0b3c4457da0d65a764168f');
		assert.strictEqual(registration?.license, 'MIT');
	});

	test('owns One Monokai with bounded C/C++ semantic refinement', () => {
		const extensionPath = path.join(extensionsRoot, 'becoder.one-monokai');
		const manifest = readJson<IExtensionManifest>(path.join(extensionPath, 'package.json'));
		assert.strictEqual(`${manifest.publisher}.${manifest.name}`, 'becoder.one-monokai');
		assert.deepStrictEqual(manifest.contributes?.themes, [{
			id: 'BeCoder One Monokai',
			label: 'BeCoder One Monokai',
			uiTheme: 'vs-dark',
			path: './themes/OneMonokai-color-theme.json'
		}]);
		assert.strictEqual(
			manifest.contributes?.configurationDefaults?.['[c][cpp][cuda-cpp]']?.['editor.semanticHighlighting.enabled'],
			true);

		const theme = readJson<{
			semanticHighlighting?: boolean;
			semanticTokenColors?: Record<string, unknown>;
		}>(
			path.join(extensionPath, 'themes', 'OneMonokai-color-theme.json'));
		assert.strictEqual(theme.semanticHighlighting, true);
		assert.strictEqual(theme.semanticTokenColors?.['function:cpp'], '#98c379');
		assert.strictEqual(theme.semanticTokenColors?.['operator.userDefined:cpp'], '#98c379');
		assert.strictEqual(theme.semanticTokenColors?.['type:cpp'], '#61afef');
		for (const deducedType of ['type', 'class', 'interface', 'struct', 'enum', 'typeParameter', 'concept']) {
			assert.strictEqual(theme.semanticTokenColors?.[`${deducedType}.deduced:cpp`], '#56b6c2');
		}
		assert.deepStrictEqual(theme.semanticTokenColors?.['parameter:cpp'], {
			foreground: '#d19a66',
			fontStyle: 'italic'
		});
		assert.strictEqual(theme.semanticTokenColors?.['variable:cpp'], '#abb2bf');
		assert.strictEqual(theme.semanticTokenColors?.['variable.defaultLibrary:cpp'], '#61afef');
		for (const forbiddenType of ['keyword', 'operator', 'number', 'string', 'comment']) {
			assert.ok(!Object.keys(theme.semanticTokenColors ?? {}).some(selector => selector.startsWith(`${forbiddenType}:`)));
		}
		assert.ok(fs.statSync(path.join(extensionPath, 'LICENSE')).size > 0);

		const themeServiceSource = fs.readFileSync(
			path.join(repositoryRoot, 'src', 'vs', 'workbench', 'services', 'themes', 'common', 'workbenchThemeService.ts'), 'utf8');
		assert.match(themeServiceSource, /COLOR_THEME_DARK = 'BeCoder One Monokai'/);
		const product = readJson<{ onboardingThemes?: Array<{ id?: string; themeId?: string }> }>(
			path.join(repositoryRoot, 'product.json'));
		assert.ok(product.onboardingThemes?.some(theme =>
			theme.id === 'becoder-one-monokai' && theme.themeId === 'BeCoder One Monokai'));
	});

	test('keeps clangd inside the current-program capability boundary', () => {
		const extensionPath = path.join(extensionsRoot, 'llvm-vs-code-extensions.vscode-clangd');
		const manifest = readJson<IExtensionManifest>(path.join(extensionPath, 'package.json'));
		const properties = manifest.contributes?.configuration?.properties ?? {};
		assert.deepStrictEqual(properties, {});
		assert.deepStrictEqual(manifest.contributes?.commands ?? [], []);
		assert.deepStrictEqual(manifest.contributes?.colors ?? [], []);
		assert.deepStrictEqual(manifest.contributes?.keybindings ?? [], []);
		assert.deepStrictEqual(manifest.contributes?.menus ?? {}, {});
		assert.deepStrictEqual(manifest.contributes?.views ?? {}, {});
		assert.ok(!manifest.categories?.includes('Linters'));
		assert.ok(!(Object.hasOwn((manifest.dependencies ?? {}), '@clangd/install')));
		assert.ok(!(Object.hasOwn((manifest.devDependencies ?? {}), 'clang-format')));
		assert.deepStrictEqual(
			manifest.contributes?.configurationDefaults?.['[c][cpp][cuda-cpp][objective-c][objective-cpp]'],
			{
				'editor.defaultFormatter': 'llvm-vs-code-extensions.vscode-clangd',
				'editor.formatOnSave': false,
				'editor.formatOnType': false
			});

		for (const file of [
			'ast.ts',
			'config-file-watcher.ts',
			'config.ts',
			'file-status.ts',
			'inlay-hints.ts',
			'memory-usage.ts',
			'open-config.ts',
			'semantic-tokens-cache.ts',
			'switch-source-header.ts',
			'type-hierarchy.ts'
		]) {
			assert.ok(!fs.existsSync(path.join(extensionPath, 'src', file)));
		}
		const contextSource = fs.readFileSync(path.join(extensionPath, 'src', 'clangd-context.ts'), 'utf8');
		assert.match(contextSource, /approvedTextDocumentFeatureMethods/);
		assert.match(contextSource, /approvedStaticFeatureNames/);
		assert.match(contextSource, /compilationDatabaseChanges/);
		assert.match(contextSource, /configureManagedDocumentBeforeOpen/);
		assert.match(contextSource, /handleDiagnostics: \(uri, _diagnostics, next\) => next\(uri, \[\]\)/);
		assert.match(contextSource, /provideDocumentSemanticTokens/);
		assert.doesNotMatch(contextSource, /provideDocumentRangeSemanticTokens/);
		assert.match(contextSource, /reclassifyCallableVariables/);
		const callableTokensSource = fs.readFileSync(
			path.join(extensionPath, 'src', 'callable-semantic-tokens.ts'), 'utf8');
		assert.match(callableTokensSource, /hasLambdaInitializer/);
		assert.match(callableTokensSource, /hasFunctionType/);
		assert.doesNotMatch(callableTokensSource, /writeFile|mkdir|workspaceState|globalState|onDidChangeSemanticTokens/);
		assert.match(contextSource, /provideDocumentSemanticTokensEdits/);
		assert.match(contextSource, /SemanticTokensRequest\.type/);
		assert.doesNotMatch(contextSource, /new vscode\.SemanticTokensEdits|asSemanticTokensEdits|semanticTokensCache/);
		const inactiveRegionsSource = fs.readFileSync(path.join(extensionPath, 'src', 'inactive-regions.ts'), 'utf8');
		assert.match(inactiveRegionsSource, /'textDocument\/inactiveRegions'/);
		assert.match(inactiveRegionsSource, /opacity: '0\.55'/);
		const formattingSource = fs.readFileSync(path.join(extensionPath, 'src', 'formatting.ts'), 'utf8');
		assert.match(formattingSource, /managedFormattingConfiguration/);
		assert.match(formattingSource, /BasedOnStyle: Google/);
		assert.match(contextSource, /mkdtempSync/);
		assert.match(contextSource, /bindProtocolUri/);
		assert.match(contextSource, /program\.serverGeneration/);
		const providerSection = contextSource.match(/approvedTextDocumentFeatureMethods = new Set\(\[([\s\S]*?)\]\)/)![1];
		assert.deepStrictEqual([...providerSection.matchAll(/'([^']+)'/g)].map(match => match[1]).sort(), [
			'didOpen', 'didChange', 'didClose', 'didSave', 'completion', 'signatureHelp', 'hover', 'definition',
			'declaration', 'typeDefinition', 'documentSymbol', 'documentHighlight', 'foldingRange', 'selectionRange',
			'codeAction', 'references', 'rename', 'inlayHint', 'semanticTokens', 'formatting', 'rangeFormatting', 'onTypeFormatting'
		].map(method => `textDocument/${method}`).sort());
		assert.doesNotMatch(providerSection, /workspace|implementation|callHierarchy|typeHierarchy|codeLens|linkedEditing/);
		assert.doesNotMatch(formattingSource, /writeFile|mkdir/);
		const toolchainSource = fs.readFileSync(path.join(extensionPath, 'src', 'becoder-toolchain.ts'), 'utf8');
		assert.match(toolchainSource, /compilerArguments\(settings/);
		assert.match(toolchainSource, /--header-insertion=never/);
		assert.match(toolchainSource, /--background-index=false/);
		assert.match(toolchainSource, /--all-scopes-completion=false/);
		const compilerConfiguration = fs.readFileSync(path.join(extensionsRoot, 'becoder.shared/node/compilerConfiguration.ts'), 'utf8');
		assert.match(compilerConfiguration, /'c17'/);
		assert.match(compilerConfiguration, /'c\+\+20'/);
		for (const apiFile of [
			path.join(extensionPath, 'src', 'api.ts'),
			path.join(extensionPath, 'api', 'vscode-clangd.d.ts'),
			path.join(extensionPath, 'api', 'package.json')
		]) {
			assert.ok(!fs.existsSync(apiFile));
		}
		const readme = fs.readFileSync(path.join(extensionPath, 'README.md'), 'utf8');
		assert.match(readme, /可见 C\/C\+\+ 诊断由独立的 GCC 诊断扩展负责/);
		const bundled = readJson<{ components: { id: string; license: string; spdxIdentifier: string }[] }>(path.join(repositoryRoot, 'resources/oi-defaults/BUNDLED-COMPONENTS.json'));
		const clangdComponent = bundled.components.find(component => component.id === 'llvm-vs-code-extensions.vscode-clangd')!;
		assert.strictEqual(clangdComponent.spdxIdentifier, clangdComponent.license);
		assert.match(fs.readFileSync(path.join(extensionsRoot, 'becoder.gcc-diagnostics/NOTICE'), 'utf8'), /becoder.shared\/node\/compilerConfiguration/);
		assert.doesNotMatch(readme, /download it|compile_commands\.json file|Format on Type/);
		const packages = lockedPackages('extensions/llvm-vs-code-extensions.vscode-clangd');
		assert.ok(!packages.has('@clangd/install'));
		assert.ok(!packages.has('clang-format'));
		const vscodeIgnore = fs.readFileSync(path.join(extensionPath, '.vscodeignore'), 'utf8');
		assert.doesNotMatch(vscodeIgnore, /!\*\.png|!doc-assets/);

		const setupSource = fs.readFileSync(path.join(extensionsRoot, 'becoder.setup', 'src', 'extension.ts'), 'utf8');
		assert.doesNotMatch(setupSource, /createDefaultClangdConfig|createDefaultClangFormatConfig|migrateWorkspaceClangdConfig/);
		assert.doesNotMatch(setupSource, /function configureClangd/);
		assert.doesNotMatch(setupSource, /removeLegacyClangdSettings|becoder\.clangdSettings\.v1/);
		assert.doesNotMatch(setupSource, /editor\.unicodeHighlight/);
		const setupManifest = readJson<{
			contributes?: { configurationDefaults?: Record<string, unknown> };
		}>(path.join(extensionsRoot, 'becoder.setup', 'package.json'));
		const setupDefaults = setupManifest.contributes?.configurationDefaults ?? {};
		assert.deepStrictEqual({
			nonBasicASCII: setupDefaults['editor.unicodeHighlight.nonBasicASCII'],
			ambiguousCharacters: setupDefaults['editor.unicodeHighlight.ambiguousCharacters'],
			invisibleCharacters: setupDefaults['editor.unicodeHighlight.invisibleCharacters']
		}, {
			nonBasicASCII: false,
			ambiguousCharacters: false,
			invisibleCharacters: true
		});
		assert.ok(!Object.hasOwn(setupDefaults, 'files.exclude'));
		const mainSource = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'code', 'electron-main', 'app.ts'), 'utf8');
		assert.doesNotMatch(mainSource, /createBeCoderClangdConfig|createBeCoderClangFormatConfig/);
		assert.doesNotMatch(mainSource, /'clangd\.(?:path|arguments|fallbackFlags|enable)'/);
		assert.ok(!fs.existsSync(path.join(repositoryRoot, 'resources', 'oi-defaults', 'first-run.html')));
		assert.ok(!fs.existsSync(path.join(repositoryRoot, 'resources', 'oi-defaults', 'first-run-preload.js')));
	});

	test('does not register application scoped window defaults', () => {
		const manifest = readJson<{ contributes: { configurationDefaults: Record<string, unknown> } }>(path.join(extensionsRoot, 'becoder.setup', 'package.json'));
		const defaults = manifest.contributes.configurationDefaults;
		for (const key of ['window.systemColorTheme', 'window.titleBarStyle']) {
			assert.strictEqual(Object.hasOwn(defaults, key), false, key);
		}
		assert.strictEqual(defaults['files.autoSave'], 'onFocusChange');
	});

	test('owns Stage 4.2 diagnostics in a private bundled GCC extension', () => {
		const extensionPath = path.join(extensionsRoot, 'becoder.gcc-diagnostics');
		const manifest = readJson<{
			name?: string;
			publisher?: string;
			main?: string;
			extensionDependencies?: readonly string[];
		}>(path.join(extensionPath, 'package.json'));
		assert.strictEqual(`${manifest.publisher}.${manifest.name}`, 'becoder.gcc-diagnostics');
		assert.strictEqual(manifest.main, './out/extension.js');
		assert.deepStrictEqual(manifest.extensionDependencies, ['becoder.becoder-setup']);

		const runnerSource = fs.readFileSync(path.join(extensionPath, 'src', 'compilerRunner.ts'), 'utf8');
		for (const argument of [
			'\'-fsyntax-only\'',
			'\'-x\'',
			'\'-DDEBUGER_H\'',
			'\'-I\'',
			'\'-fdiagnostics-format=sarif-stderr\'',
			'\'-fdiagnostics-color=never\'',
			'\'-iquote\''
		]) {
			assert.ok(runnerSource.includes(argument), `Missing GCC diagnostics argument ${argument}`);
		}
		assert.doesNotMatch(runnerSource, /['"]-(?:Wall|Werror|pedantic)['"]/);
		assert.match(runnerSource, /compilerArguments\(target\.configuration/);
		assert.ok(fs.existsSync(path.join(extensionPath, 'resources', 'diagnostic-include', 'bits', 'debugger.h')));
		assert.match(runnerSource, /spawn\(compilerPath/);
		assert.match(runnerSource, /shell: false/);

		const extensionSource = fs.readFileSync(path.join(extensionPath, 'src', 'extension.ts'), 'utf8');
		assert.match(extensionSource, /createDiagnosticCollection\(diagnosticSource\)/);
		assert.match(extensionSource, /DiagnosticSeverity\.Error/);
		assert.doesNotMatch(extensionSource, /createTerminal|showErrorMessage|showWarningMessage|showInformationMessage/);
	});

	test('owns Stage 4.3 Runner as a shell-free BC pseudoterminal', () => {
		const extensionPath = path.join(extensionsRoot, 'danielpinto8zz6.c-cpp-compile-run');
		const manifest = readJson<{
			name?: string;
			publisher?: string;
			extensionDependencies?: readonly string[];
			capabilities?: { untrustedWorkspaces?: { supported?: boolean } };
			contributes?: {
				commands?: readonly { command?: string }[];
				menus?: Record<string, readonly { command?: string }[]>;
				keybindings?: readonly { key?: string; command?: string }[];
				configurationDefaults?: Record<string, unknown>;
			};
		}>(path.join(extensionPath, 'package.json'));
		assert.strictEqual(`${manifest.publisher}.${manifest.name}`, 'becoder.runner');
		assert.deepStrictEqual(manifest.extensionDependencies, ['becoder.becoder-setup']);
		assert.strictEqual(manifest.capabilities?.untrustedWorkspaces?.supported, false);
		assert.deepStrictEqual(manifest.contributes?.commands?.map(command => command.command), [
			'becoder.runner.openPanel',
			'becoder.runner.run',
			'becoder.runner.runWithInput'
		]);
		assert.deepStrictEqual(manifest.contributes?.menus?.['becoder.runner.runMenu']?.map(item => item.command), [
			'becoder.runner.run',
			'becoder.runner.runWithInput'
		]);
		assert.strictEqual(manifest.contributes?.configurationDefaults?.['terminal.integrated.defaultProfile.windows'], 'BeCoder Runner');
		assert.strictEqual(manifest.contributes?.configurationDefaults?.['terminal.integrated.enablePersistentSessions'], false);
		assert.ok(!manifest.contributes?.keybindings?.some(keybinding => keybinding.key === 'ctrl+`'));
		const terminalContribution = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'terminal', 'browser', 'terminal.contribution.ts'), 'utf8');
		assert.match(terminalContribution, /id: TerminalCommandId\.Toggle,[\s\S]*primary: KeyMod\.CtrlCmd \| KeyCode\.Backquote/);

		const menuItemSource = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'platform', 'actions', 'browser', 'menuEntryActionViewItem.ts'), 'utf8');
		assert.match(menuItemSource, /container\.dataset\.commandId = this\._menuItemAction\.id/);
		const partCss = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'browser', 'media', 'part.css'), 'utf8');
		assert.match(partCss, /\.monaco-workbench\.windows \{\s*--becoder-windows-window-controls-width:/);
		const knownStyleVariables = readJson<{ sizes?: readonly string[] }>(path.join(repositoryRoot, 'build', 'lib', 'stylelint', 'vscode-known-variables.json'));
		assert.ok(knownStyleVariables.sizes?.includes('--becoder-windows-window-controls-width'));
		const terminalSource = fs.readFileSync(path.join(extensionPath, 'src', 'bcTerminal.ts'), 'utf8');
		assert.match(terminalSource, /implements vscode\.Pseudoterminal/);
		assert.match(terminalSource, /osc633CommandFinished/);
		assert.match(terminalSource, /renderBcCommand/);
		const managerSource = fs.readFileSync(path.join(extensionPath, 'src', 'compile-run-manager.ts'), 'utf8');
		assert.match(managerSource, /createTerminal\(\{[\s\S]*pty: pseudoterminal/);
		assert.match(managerSource, /panelReadyMs = await pseudoterminal\.waitForOpen\(panelStartedAt\)/);
		assert.match(managerSource, /request\.exitCode = 1;[\s\S]*await this\.executor\.cancel\(\)/);
		assert.match(managerSource, /pendingPseudoterminals = new Set<BcTerminal>\(\)/);
		assert.match(managerSource, /terminals = new Map<BcTerminal, vscode\.Terminal>\(\)/);
		assert.doesNotMatch(managerSource, /previousTerminal[\s\S]*previousTerminal\.dispose\(\)/);
		assert.doesNotMatch(managerSource, /sendText|createTerminal\([^\{]/);
		const processSource = fs.readFileSync(path.join(extensionPath, 'src', 'runnerProcess.ts'), 'utf8');
		assert.match(processSource, /shell: false/);
		const compilationSource = fs.readFileSync(path.join(extensionPath, 'src', 'compilation.ts'), 'utf8');
		assert.match(processSource, /from '\.\/compilation'/);
		assert.match(compilationSource, /compilerArguments\(settings, source\.language, 'compile'\)/);
		const sharedCompilerSource = fs.readFileSync(path.join(extensionsRoot, 'becoder.shared/node/compilerConfiguration.ts'), 'utf8');
		assert.match(sharedCompilerSource, /validateCompilerFlag\(flag, key\)/);
		for (const argument of ['-finput-charset=UTF-8', '-fexec-charset=UTF-8', '-fdiagnostics-color=always']) {
			assert.ok(compilationSource.includes(argument), `Missing Runner compiler argument ${argument}`);
		}
		assert.doesNotMatch(processSource, /powershell(?:\.exe)?|cmd(?:\.exe)?/i);
		assert.match(processSource, /'runtime-error'/);
		assert.match(processSource, /new Osc633Filter\(\)/);
		assert.match(processSource, /finalizePublishedExecutable/);
		assert.match(processSource, /publishedExecutableIdentity/);
		assert.ok(processSource.indexOf('readExecutableIdentity(stagingPath)') < processSource.indexOf('dependencies.rename(stagingPath, destination)'));
		assert.ok(processSource.indexOf('dependencies.rename(stagingPath, destination)') < processSource.indexOf('readExecutableIdentity(destination)'));
		assert.match(processSource, /samePublishedFileIdentity\(stagingIdentity, destinationIdentity\)/);
		assert.match(processSource, /sameExecutableIdentity\(currentIdentity, result\.publishedExecutableIdentity\)[\s\S]*fs\.rmSync\(executablePath/);
		assert.match(processSource, /inputSnapshot = path\.join\(requestRoot, 'input\.snapshot'\)/);
		assert.match(managerSource, /'dist', 'runner-input\.exe'/);
		assert.match(processSource, /fs\.rmSync\(executablePath/);
		assert.doesNotMatch(processSource, /finally \{[\s\S]*removePath\(\s*request\.source\.executablePath/);
		assert.match(managerSource, /performWhileOpen/);
		assert.match(managerSource, /finalizePublishedExecutable/);
		assert.match(fs.readFileSync(path.join(extensionPath, 'src', 'terminalVisuals.ts'), 'utf8'), /===== \$\{message\} =====/);
		for (const obsoleteFile of [
			'resources/becoder-runner.ps1',
			'resources/runner-init.ps1',
			'resources/run.cmd'
		]) {
			assert.ok(!fs.existsSync(path.join(extensionPath, obsoleteFile)));
		}

		const explorerSource = fs.readFileSync(path.join(
			repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'files', 'browser', 'views', 'explorerViewer.ts'), 'utf8');
		assert.ok(explorerSource.indexOf('comparePinnedInput(statA, statB)') < explorerSource.indexOf('const reverse ='));
		assert.match(explorerSource, /stat\.name === 'input' && !stat\.isDirectory && !stat\.isSymbolicLink && !stat\.isUnknown/);
	});

	test('owns the Stage 4.7 Explorer, startup, toolchain, and branding boundary', () => {
		const setupPath = path.join(extensionsRoot, 'becoder.setup');
		const setupManifest = readJson<{
			contributes?: {
				configurationDefaults?: Record<string, unknown>;
				configuration?: { properties?: Record<string, { default?: unknown; scope?: string }> };
				commands?: readonly { command?: string }[];
				menus?: Record<string, readonly { command?: string; when?: string }[]>;
			};
		}>(path.join(setupPath, 'package.json'));
		const defaults = setupManifest.contributes?.configurationDefaults ?? {};
		assert.ok(!Object.hasOwn(defaults, 'files.exclude'));
		for (const key of ['becoder.runner.cppFlags', 'becoder.runner.cFlags']) {
			const setting = setupManifest.contributes?.configuration?.properties?.[key];
			assert.deepStrictEqual(setting?.default, ['-O2', '-Wall', '-DDEBUG']);
			assert.strictEqual(setting?.scope, 'application');
		}
		assert.ok(!Object.hasOwn(setupManifest.contributes?.configuration?.properties ?? {}, 'becoder.setup.completed'));
		assert.ok(!Object.hasOwn(setupManifest.contributes?.configuration?.properties ?? {}, 'becoder.setup.pending'));
		assert.ok(!setupManifest.contributes?.commands?.some(command => command.command === 'becoder.rerunFirstRunSetup'));
		assert.deepStrictEqual(
			setupManifest.contributes?.menus?.['view/title']?.map(item => ({ command: item.command, when: item.when })),
			[
				{ command: 'becoder.showAllFiles', when: 'view == workbench.explorer.fileView && becoder.filesHiddenByBeCoder' },
				{ command: 'becoder.hideSetupFiles', when: 'view == workbench.explorer.fileView && !becoder.filesHiddenByBeCoder' }
			]
		);

		const visibilitySource = fs.readFileSync(path.join(setupPath, 'src', 'fileVisibility.ts'), 'utf8');
		for (const pattern of ['**/.*', '**/*.exe', '**/*.bin', '**/*.bin.dSYM', '**/*.dSYM']) {
			assert.ok(visibilitySource.includes(`'${pattern}'`), `Missing managed Explorer pattern: ${pattern}`);
		}
		assert.match(visibilitySource, /updatedExcludes\[pattern\] !== true/);
		assert.match(visibilitySource, /state\?\.version === 1/);

		const setupSource = fs.readFileSync(path.join(setupPath, 'src', 'extension.ts'), 'utf8');
		assert.match(setupSource, /vscode\.ConfigurationTarget\.Global/);
		assert.doesNotMatch(setupSource, /vscode\.ConfigurationTarget\.(?:Workspace|WorkspaceFolder)/);
		assert.doesNotMatch(setupSource, /becoder\.setup\.(?:completed|pending)|rerunFirstRunSetup|first-run/);
		for (const command of ['becoder.exportUserData', 'becoder.importUserData']) {
			assert.ok(!setupManifest.contributes?.commands?.some(candidate => candidate.command === command));
		}
		assert.ok(!setupManifest.contributes?.commands?.some(command => ['becoder.setupEnvironment', 'becoder.redetectToolchain', 'becoder.repairToolchain'].includes(command.command ?? '')));

		for (const removedResource of ['first-run.html', 'first-run-preload.js']) {
			assert.ok(!fs.existsSync(path.join(repositoryRoot, 'resources', 'oi-defaults', removedResource)));
		}
		for (const obsoleteResource of ['windows.js', 'windows.json', 'mac.js', 'mac.json', 'linux.js', 'linux.json']) {
			assert.ok(!fs.existsSync(path.join(setupPath, 'resources', obsoleteResource)));
		}

		const mainSource = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'code', 'electron-main', 'app.ts'), 'utf8');
		assert.doesNotMatch(mainSource, /ipcMain\.(?:on|handle|removeHandler|removeListener)/);
		assert.doesNotMatch(mainSource, /becoder:onboarding|becoder\.setup\.(?:completed|pending)|showBeCoderFirstRun|onboardingWorkspaceFolder/);
		assert.doesNotMatch(mainSource, /prepareBeCoderWindowsToolchain|installBeCoderPortableAssets|extractBeCoderAsset|becoder-(?:repair-requested|preparation-error|toolchain-ready)/);
		const toolchainSource = fs.readFileSync(path.join(setupPath, 'src', 'toolchain.ts'), 'utf8');
		for (const requiredToolchainFile of ['bin/g++.exe', 'bin/gcc.exe', 'x86_64-w64-mingw32/bits/stdc++.h', 'bits/debugger.h', 'clangd_22.1.6/bin/clangd.exe']) {
			assert.ok(toolchainSource.includes(requiredToolchainFile), `Windows toolchain readiness omits ${requiredToolchainFile}`);
		}
		assert.match(toolchainSource, /Get BeCoder Setup/);
		assert.doesNotMatch(toolchainSource, /Repair Toolchain|Retry|extract|download/i);

		const buildToolchainSource = fs.readFileSync(path.join(repositoryRoot, 'build', 'lib', 'becoderToolchain.ts'), 'utf8');
		assert.match(buildToolchainSource, /stageBeCoderWindowsToolchain/);
		assert.match(buildToolchainSource, /stageSlimCompiler/);
		assert.match(buildToolchainSource, /collectToolchainFiles/);
		assert.match(buildToolchainSource, /schemaVersion: 2/);
		assert.match(buildToolchainSource, /const compilerBinFiles = \[/);
		for (const forbiddenCompilerPayload of ['python.exe', 'objdump.exe', 'lto1.exe', 'lto-wrapper.exe']) {
			assert.ok(!buildToolchainSource.match(new RegExp(`compilerBinFiles = \\[\\s\\S]*?'${forbiddenCompilerPayload.replaceAll('.', '\\\.')}'`)));
		}
		assert.match(buildToolchainSource, /becoder-toolchain-manifest\.json/);
		const setupScript = fs.readFileSync(path.join(repositoryRoot, 'build', 'win32', 'becoder.iss'), 'utf8');
		assert.match(setupScript, /PrivilegesRequired=admin/);
		assert.match(setupScript, /Uninstallable\s*=\s*not IsPortableMode\(\)/);
		assert.match(setupScript, /CreateUninstallRegKey\s*=\s*not IsPortableMode\(\)/);
		assert.match(setupScript, /^UninstallDisplayIcon=\{app\}\\\{#ExeBasename\}\.exe$/m);
		assert.match(setupScript, /function IsPortableMode\(\): Boolean/);
		assert.match(setupScript, /CreateCustomPage\(wpLicense/);
		assert.match(setupScript, /^LicenseFile=\{#SourceDir\}\\resources\\app\\LICENSE$/m);
		assert.match(setupScript, /^Source: "\{#SourceDir\}\\resources\\app\\ThirdPartyNotices\.txt"; Flags: dontcopy$/m);
		assert.match(setupScript, /ExtractTemporaryFile\('ThirdPartyNotices\.txt'\)/);
		assert.match(setupScript, /NoticesMemo\.ReadOnly := True/);
		assert.match(setupScript, /NoticesButton\.Anchors := \[akRight, akBottom\]/);
		assert.match(setupScript, /english\.NativeInstallMode=Native application \(recommended\)/);
		assert.match(setupScript, /english\.PortableInstallMode=Portable application/);
		assert.match(setupScript, /simplifiedChinese\.NativeInstallMode=原生应用版（推荐）/);
		assert.match(setupScript, /simplifiedChinese\.PortableInstallMode=Portable 版/);
		assert.match(setupScript, /^AppId=\{#NameLong\}$/m);
		const setupScriptLines = setupScript.split(/\r?\n/);
		for (const requiredLine of [
			'AppVerName={#NameLong}',
			'AppCopyright=Copyright (C) 2026 Bc408. All rights reserved.',
			'VersionInfoDescription=A lightweight C++ competitive programming editor.',
			'VersionInfoVersion={#Version}.0',
			'VersionInfoCopyright=Copyright (C) 2026 Bc408. All rights reserved.',
			'VersionInfoProductVersion={#Version}',
		]) {
			assert.ok(setupScriptLines.includes(requiredLine), requiredLine);
		}
		assert.match(setupScript, /^\[Tasks\]$/m);
		assert.match(setupScript, /^Name: "desktopicon"; Description: "\{cm:CreateDesktopShortcut\}"$/m);
		assert.match(setupScript, /SetWindowLongW\(WizardForm\.TasksList\.Handle, -20,\s*GetWindowLongW\(WizardForm\.TasksList\.Handle, -20\) or \$02000000\)/);
		assert.match(setupScript, /^english\.CreateDesktopShortcut=Create a desktop shortcut \(not recommended when installing BeCoder on removable storage\)$/m);
		assert.match(setupScript, /^simplifiedChinese\.CreateDesktopShortcut=创建桌面快捷方式（当你正在给可移动存储介质安装 BeCoder 时，不建议勾选）$/m);
		assert.match(setupScript, /^\[Icons\]$/m);
		assert.match(setupScript, /^Name: "\{userdesktop\}\\\{#NameLong\}"; Filename: "\{app\}\\\{#ExeBasename\}\.exe"; WorkingDir: "\{app\}"; Tasks: desktopicon$/m);
		assert.doesNotMatch(setupScript, /^Name: "\{userprograms\}/m);
		assert.match(setupScript, /^Name: "\{commonprograms\}\\\{#NameLong\}"; Filename: "\{app\}\\\{#ExeBasename\}\.exe"; WorkingDir: "\{app\}"; Check: not IsPortableMode\(\)$/m);
		assert.doesNotMatch(setupScript, /ShortcutHelper|RunStartMenuShortcut|remove-legacy|ShellExec/);
		assert.doesNotMatch(setupScript, /^\[Registry\]$/m);
		assert.match(setupScript, /^\[UninstallDelete\]$/m);
		assert.match(setupScript, /^Type: filesandordirs; Name: "\{app\}\\data"$/m);
		assert.match(setupScript, /^Type: files; Name: "\{app\}\\\.becoder-installation\.json"$/m);
		assert.doesNotMatch(setupScript, /\{(?:auto|common)desktop\}|\{group\}|\{userstartmenu\}|\{commonstartmenu\}|DefaultGroupName/i);
		assert.doesNotMatch(setupScript, /InitializeUninstall|UninstallWarning|SilentUninstall|uninstallexe|ScheduleMovedInstallationRemoval/);
		assert.doesNotMatch(setupScript, /\bReg(?:Write|Delete)\w*\s*\(/i);
		for (const previousSetting of ['AppDir', 'Group', 'Language', 'Privileges', 'SetupType', 'Tasks', 'UserInfo']) {
			assert.match(setupScript, new RegExp(`UsePrevious${previousSetting}=no`));
		}
		assert.match(setupScript, /\.becoder-installation\.json/);
		assert.match(setupScript, /schemaVersion\\?":2/);
		assert.match(setupScript, /installationId/);
		assert.match(setupScript, /CoCreateGuid/);
		assert.match(setupScript, /TryReadInstallationId/);
		assert.match(setupScript, /MaximumInstallPathLength = 70/);
		assert.match(setupScript, /GetFileAttributesW/);
		assert.match(setupScript, /FileAttributeReparsePoint/);
		assert.match(setupScript, /GetLongPathNameW/);
		assert.match(setupScript, /TryResolveSupportedInstallPath/);
		assert.strictEqual(setupScript.match(/TryResolveSupportedInstallPath\(WizardDirValue, Target\)/g)?.length, 2);
		const nextButtonClick = setupScript.match(/function NextButtonClick\(CurPageID: Integer\): Boolean;[\s\S]*?\r?\nend;\r?\n\r?\nfunction PrepareToInstall/)?.[0];
		assert.ok(nextButtonClick);
		for (const message of ['UnsafeDirectory', 'UnsupportedPath', 'ForeignDirectory']) {
			assert.match(nextButtonClick, new RegExp(`SuppressibleMsgBox\\(ExpandConstant\\('\\{cm:${message}\\}'\\), mbError, MB_OK, IDOK\\)`));
		}
		assert.doesNotMatch(nextButtonClick, /\bMsgBox\(/);
		assert.match(setupScript, /\(not WizardSilent\) and \(MsgBox\(ExpandConstant\('\{cm:ReplaceWarning\}'\), mbConfirmation, MB_YESNO or MB_DEFBUTTON2\) <> IDYES\)/);
		assert.match(setupScript, /Ord\(Value\[Index\]\) > 127/);
		assert.match(setupScript, /DelTree\(Target, True, True, True\)/);
		assert.match(setupScript, /BECODERALLOWDATALOSS=1/);
		assert.match(setupScript, /WizardSilent and not HasDataLossConsent\(\)/);
		assert.match(setupScript, /SaveStringToFile[\s\S]*RaiseException/);
		assert.match(setupScript, /ReplaceDeleteFailed/);
		for (const forbiddenSetupCapability of ['ChangesAssociations=yes', 'ChangesEnvironment=yes', 'addtopath', 'addcontextmenu', 'Software\\Classes', 'App Paths', 'URL Protocol', 'scheduled task']) {
			assert.ok(!setupScript.toLowerCase().includes(forbiddenSetupCapability.toLowerCase()), `Setup contains forbidden integration: ${forbiddenSetupCapability}`);
		}
		const productConfiguration = readJson<Record<string, unknown>>(path.join(repositoryRoot, 'product.json'));
		assert.ok(!Object.hasOwn(productConfiguration, 'win32MutexName'));
		const installationIdentitySource = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'code', 'node', 'beCoderInstallation.ts'), 'utf8');
		assert.match(installationIdentitySource, /schemaVersion !== 2/);
		assert.match(installationIdentitySource, /resolveBeCoderAppUserModelId/);
		assert.match(installationIdentitySource, /resolveBeCoderOnboarding/);
		assert.match(installationIdentitySource, /onboardingFileSha256 = '0d47c180bbb64866f3a805b958306c268597c64f21d10458dc919740714cf1d9'/);
		assert.match(installationIdentitySource, /folderStat\.isSymbolicLink\(\)[\s\S]*fileStat\.isSymbolicLink\(\)[\s\S]*markerStat\.isSymbolicLink\(\)/);
		assert.doesNotMatch(installationIdentitySource, /resolveBeCoderImportRecovery|\.becoder-import-transaction\.json|userDataImportHelper/);
		const startupSource = fs.readFileSync(path.join(repositoryRoot, 'src', 'main.ts'), 'utf8');
		const packagedDataBinding = startupSource.indexOf('configureBeCoderPackagedDataRoot({');
		assert.ok(packagedDataBinding >= 0);
		assert.ok(packagedDataBinding < startupSource.indexOf('configurePortable(product)'));
		assert.ok(packagedDataBinding < startupSource.indexOf('parseCLIArgs()'));
		assert.ok(packagedDataBinding < startupSource.indexOf('getUserDataPath(args'));
		assert.match(installationIdentitySource, /mkdirSync\(dataRoot, \{ recursive: true \}\)[\s\S]*environment\['VSCODE_PORTABLE'\] = dataRoot[\s\S]*delete options\.environment\['VSCODE_APPDATA'\]/);
		const applicationSource = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'code', 'electron-main', 'app.ts'), 'utf8');
		assert.match(applicationSource, /app\.setAppUserModelId\(resolveBeCoderAppUserModelId\(win32AppUserModelId, process\.execPath\)\)/);
		assert.match(applicationSource, /delete args\['becoder-trust-workspace'\]/);
		assert.match(applicationSource, /resolveBeCoderOnboarding\(process\.execPath\)[\s\S]*folderUri: URI\.file\(onboarding\.folderPath\)[\s\S]*fileUri: URI\.file\(onboarding\.filePath\)[\s\S]*consumeBeCoderOnboarding/);
		assert.ok(!Object.hasOwn(setupManifest.contributes?.configuration?.properties ?? {}, 'becoder.executableCleanupDelaySeconds'));

		for (const removedUserDataTransferFile of [
			'src/storageDatabase.ts',
			'src/userDataArchive.ts',
			'src/userDataImportHelper.ts',
			'src/userDataPayload.ts',
			'src/userDataPortability.ts',
			'test/storageDatabase.test.ts',
			'test/userDataArchive.test.ts',
			'test/userDataPayload.test.ts'
		]) {
			assert.ok(!fs.existsSync(path.join(setupPath, removedUserDataTransferFile)), `Removed BeCoder user-data transfer file still exists: ${removedUserDataTransferFile}`);
		}

		const electronMainSource = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'code', 'electron-main', 'main.ts'), 'utf8');
		assert.doesNotMatch(electronMainSource, /configureBeCoderPortableMode/);
		assert.doesNotMatch(electronMainSource, /recoverInterruptedBeCoderImport|resolveBeCoderImportRecovery|\.becoder-import-transaction\.json|userDataImportHelper/);
		const profilesEditorModelSource = fs.readFileSync(path.join(repositoryRoot, 'src', 'vs', 'workbench', 'contrib', 'userDataProfile', 'browser', 'userDataProfilesEditorModel.ts'), 'utf8');
		assert.match(profilesEditorModelSource, /private saveNewProfilePromise: Promise<IUserDataProfile \| undefined> \| undefined/);
		assert.match(profilesEditorModelSource, /if \(this\.saveNewProfilePromise\) \{\s*return this\.saveNewProfilePromise;\s*\}/);
		assert.match(profilesEditorModelSource, /const savePromise = Promise\.resolve\(\)\.then\(\(\) => this\.doSaveNewProfile\(transient, token\)\);\s*this\.saveNewProfilePromise = savePromise/);
		const packageVerifierSource = fs.readFileSync(path.join(repositoryRoot, 'build', 'azure-pipelines', 'win32', 'verify-becoder-package.ps1'), 'utf8');
		assert.match(packageVerifierSource, /removed BeCoder user-data transfer module/);
		assert.match(packageVerifierSource, /removed BeCoder user-data transfer command/);
		assert.match(packageVerifierSource, /removed BeCoder user-data import recovery boundary/);
		assert.match(packageVerifierSource, /licenseUrl -ne 'https:\/\/github\.com\/Bc408\/BeCoder-IDE\/blob\/main\/LICENSE'/);
		assert.match(packageVerifierSource, /\$null -ne \$product\.PSObject\.Properties\['reportIssueUrl'\]/);
		const setupVerifierSource = fs.readFileSync(path.join(repositoryRoot, 'build', 'azure-pipelines', 'win32', 'verify-becoder-setup.ps1'), 'utf8');
		assert.match(setupVerifierSource, /New-Item -ItemType Junction/);
		assert.match(setupVerifierSource, /unicode-junction\.log/);
		assert.match(setupVerifierSource, /long-junction\.log/);
		assert.match(setupVerifierSource, /junction target must survive/);
		assert.match(setupVerifierSource, /\$verificationBaseRoot = 'C:\\BeCoderSetupVerification'/);
		assert.match(setupVerifierSource, /\[Guid\]::NewGuid\(\)\.ToString\('N'\)\.Substring\(0, 6\)/);
		assert.match(setupVerifierSource, /Unsafe Setup verification directory/);
		assert.doesNotMatch(setupVerifierSource, /Remove-Item -LiteralPath \$verificationBaseRoot -Recurse/);
		assert.match(setupVerifierSource, /Unable to remove the completed Setup verification run/);
		assert.match(setupVerifierSource, /reg\.exe query \$hive \/f \$term \/k \/s/);
		const electronBuildSource = fs.readFileSync(path.join(repositoryRoot, 'build', 'lib', 'electron.ts'), 'utf8');
		assert.match(electronBuildSource, /process\.env\['BECODER_ELECTRON_ARCHIVE'\]/);
		assert.match(electronBuildSource, /path\.basename\(archivePath\) !== localElectronArchiveName/);
		assert.match(electronBuildSource, /!stat\.isFile\(\) \|\| stat\.isSymbolicLink\(\)/);
		assert.match(electronBuildSource, /actualHash !== expectedHash/);
		assert.match(electronBuildSource, /fileName === 'SHASUMS256\.txt'[\s\S]*fileResponse\(electronChecksumFile\)/);
		assert.match(electronBuildSource, /: electronFeed[\s\S]*downloadFeedPackage/);

		const checkerBoundary = readJson<{ extends?: string; exclude?: readonly string[] }>(path.join(repositoryRoot, 'build', 'checker', 'tsconfig.becoder.json'));
		assert.strictEqual(checkerBoundary.extends, '../../src/tsconfig.base.json');
		assert.deepStrictEqual(checkerBoundary.exclude, [
			'../../src/**/test/**',
			'../../src/**/fixtures/**',
			'../../src/vs/workbench/contrib/debug/**',
			'../../src/vs/workbench/contrib/replNotebook/**',
			'../../src/vs/workbench/contrib/notebook/browser/contrib/editorHint/emptyCellEditorHint.ts',
			'../../src/vs/workbench/contrib/notebook/browser/contrib/notebookVariables/**',
			'../../src/vs/workbench/contrib/scm/browser/scmHistoryChatContext.ts',
			'../../src/vs/workbench/services/policies/browser/accountPolicyGate.contribution.ts',
			'../../src/vs/workbench/services/policies/browser/accountPolicyGateContribution.ts',
			'../../src/vs/workbench/api/browser/mainThreadAgent*.ts',
			'../../src/vs/workbench/api/browser/mainThreadMcp*.ts',
			'../../src/vs/workbench/api/common/extHostAgent*.ts',
			'../../src/vs/workbench/api/common/extHostMcp*.ts',
			'../../src/vs/workbench/api/node/extHostMcp*.ts',
			'../../src/vs/base/parts/sandbox/electron-browser/preload.ts',
			'../../src/vs/base/parts/sandbox/electron-browser/preload-aux.ts',
			'../../src/vs/platform/browserView/electron-browser/preload-browserView.ts'
		]);
		for (const checkerConfig of ['tsconfig.browser.json', 'tsconfig.worker.json', 'tsconfig.node.json']) {
			assert.strictEqual(
				readJson<{ extends?: string }>(path.join(repositoryRoot, 'build', 'checker', checkerConfig)).extends,
				'./tsconfig.becoder.json'
			);
		}

		const product = readJson<{ licenseUrl?: string; reportIssueUrl?: string }>(path.join(repositoryRoot, 'product.json'));
		assert.strictEqual(product.licenseUrl, 'https://github.com/Bc408/BeCoder-IDE/blob/main/LICENSE');
		assert.strictEqual(product.reportIssueUrl, undefined);
		const packageManifest = readJson<{ repository?: { url?: string }; bugs?: { url?: string } }>(path.join(repositoryRoot, 'package.json'));
		assert.strictEqual(packageManifest.repository?.url, 'https://github.com/Bc408/BeCoder-IDE.git');
		assert.strictEqual(packageManifest.bugs?.url, 'https://github.com/Bc408/BeCoder-IDE/issues');
	});

	test('enumerates only real Windows shortcut files in Setup snapshots', { skip: process.platform !== 'win32' }, () => {
		const verifierSource = fs.readFileSync(path.join(repositoryRoot, 'build', 'azure-pipelines', 'win32', 'verify-becoder-setup.ps1'), 'utf8');
		const shortcutFunction = verifierSource.match(/^function Get-ShortcutSnapshot \{[\s\S]*?^\}/m)?.[0];
		assert.ok(shortcutFunction, 'Setup verifier shortcut snapshot function is missing');
		assert.match(shortcutFunction, /GetFolderPath\('Desktop'\)/);
		assert.match(shortcutFunction, /GetFolderPath\('StartMenu'\)/);
		assert.match(shortcutFunction, /-Filter '\*\.lnk' -File -Recurse/);
		assert.match(shortcutFunction, /Get-FileHash -LiteralPath \$_\.FullName -Algorithm SHA256/);
		assert.doesNotMatch(shortcutFunction, /-Filter '\*BeCoder\*'/);
		assert.match(verifierSource, /if \(Compare-Object \$shortcutsBefore \$shortcutsAfter\)/);

		// PowerShell expands Windows 8.3 paths while os.tmpdir() may retain them.
		const testRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-shortcut-snapshot-')));
		const desktopRoot = path.join(testRoot, 'Desktop');
		const startMenuRoot = path.join(testRoot, 'Start Menu');
		fs.mkdirSync(path.join(desktopRoot, 'BeCoder B'), { recursive: true });
		fs.mkdirSync(path.join(startMenuRoot, 'Programs', 'BeCoder'), { recursive: true });
		const ordinaryFile = path.join(desktopRoot, 'BeCoder B.txt');
		const desktopShortcut = path.join(desktopRoot, 'BeCoder.lnk');
		const startMenuShortcut = path.join(startMenuRoot, 'Programs', 'BeCoder', 'BeCoder.lnk');
		fs.writeFileSync(ordinaryFile, 'not a shortcut');
		fs.writeFileSync(desktopShortcut, 'shortcut fixture');
		fs.writeFileSync(startMenuShortcut, 'shortcut fixture');
		const snapshotEntry = (filePath: string): string => `${filePath}|${createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toUpperCase()}`;

		const getSnapshot = (): string[] => {
			const functionBase64 = Buffer.from(shortcutFunction, 'utf8').toString('base64');
			const pathsBase64 = Buffer.from(JSON.stringify([desktopRoot, startMenuRoot]), 'utf8').toString('base64');
			const command = [
				'$ErrorActionPreference = \'Stop\'',
				'$functionSource = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:BECODER_SHORTCUT_FUNCTION))',
				'Invoke-Expression $functionSource',
				'$paths = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:BECODER_SHORTCUT_PATHS)) | ConvertFrom-Json',
				'$snapshot = @(Get-ShortcutSnapshot -Paths $paths)',
				'ConvertTo-Json -InputObject $snapshot -Compress'
			].join('; ');
			const environment: NodeJS.ProcessEnv = {
				...process.env,
				BECODER_SHORTCUT_FUNCTION: functionBase64,
				BECODER_SHORTCUT_PATHS: pathsBase64
			};
			for (const name of Object.keys(environment)) {
				if (name.toLowerCase() === 'psmodulepath') {
					delete environment[name];
				}
			}
			const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
				encoding: 'utf8',
				env: environment
			});
			assert.ifError(result.error);
			assert.strictEqual(result.status, 0, result.stderr || result.stdout);
			return JSON.parse(result.stdout.trim()) as string[];
		};

		try {
			const before = getSnapshot();
			assert.deepStrictEqual(before, [snapshotEntry(desktopShortcut), snapshotEntry(startMenuShortcut)].sort());
			assert.ok(!before.includes(path.join(desktopRoot, 'BeCoder B')));
			assert.ok(!before.includes(ordinaryFile));

			const addedShortcut = path.join(startMenuRoot, 'BeCoder B.lnk');
			fs.writeFileSync(addedShortcut, 'new shortcut fixture');
			const after = getSnapshot();
			assert.deepStrictEqual(after, [snapshotEntry(addedShortcut), snapshotEntry(desktopShortcut), snapshotEntry(startMenuShortcut)].sort());
			assert.notDeepStrictEqual(after, before);

			fs.writeFileSync(desktopShortcut, 'changed shortcut fixture');
			const changed = getSnapshot();
			assert.deepStrictEqual(changed, [snapshotEntry(addedShortcut), snapshotEntry(desktopShortcut), snapshotEntry(startMenuShortcut)].sort());
			assert.notDeepStrictEqual(changed, after);
		} finally {
			fs.rmSync(testRoot, { recursive: true, force: true });
		}
	});

	test('rejects changed Setup registry snapshots without exposing registry values', { skip: process.platform !== 'win32' }, t => {
		const source = fs.readFileSync(path.join(repositoryRoot, 'build/azure-pipelines/win32/verify-becoder-setup.ps1'), 'utf8');
		const classifier = source.match(/^function Get-RegistryIntegrationChanges \{[\s\S]*?^\}/m)?.[0];
		assert.ok(classifier, 'Setup registry ownership classification is missing');
		const assertionFunction = source.match(/^function Assert-RegistryIntegrationUnchanged \{[\s\S]*?^\}/m)?.[0];
		assert.ok(assertionFunction, 'Setup registry assertion with safe diagnostics is missing');
		const assertion = classifier + '\n' + assertionFunction;
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'becoder-registry-diff-'));
		t.after(() => fs.rmSync(root, { recursive: true, force: true }));
		const diagnosticPath = path.join(root, 'portable-integration-diff.json');
		const identity = 'HKEY_CURRENT_USER\\Environment|Fixture|String';
		const before = `${identity}|"private-before-value"`;
		const after = `${identity}|"private-after-value"`;
		const invoke = (rows: readonly string[]) => {
			const env: NodeJS.ProcessEnv = {
				...process.env,
				BECODER_REGISTRY_ASSERTION: Buffer.from(assertion, 'utf8').toString('base64'),
				BECODER_REGISTRY_FIXTURE: Buffer.from(JSON.stringify({ before: [before], after: rows, diagnosticPath }), 'utf8').toString('base64')
			};
			delete env.PSModulePath;
			return spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', [
				'$ErrorActionPreference = \'Stop\'',
				'Invoke-Expression ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:BECODER_REGISTRY_ASSERTION)))',
				'$fixture = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:BECODER_REGISTRY_FIXTURE)) | ConvertFrom-Json',
				'try { Assert-RegistryIntegrationUnchanged -Before $fixture.before -After $fixture.after -DiagnosticPath $fixture.diagnosticPath } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 17 }'
			].join('; ')], { encoding: 'utf8', env, windowsHide: true });
		};
		const unchanged = invoke([before]);
		assert.ifError(unchanged.error);
		assert.strictEqual(unchanged.status, 0, unchanged.stderr);
		assert.ok(!fs.existsSync(diagnosticPath));
		const changed = invoke([after]);
		assert.ifError(changed.error);
		assert.strictEqual(changed.status, 17, changed.stdout + changed.stderr);
		const diagnostics = JSON.parse(fs.readFileSync(diagnosticPath, 'utf8').replace(/^\uFEFF/, '')) as { Side: string; Identity: string }[];
		assert.deepStrictEqual(diagnostics.map(value => value.Side).sort(), ['<=', '=>']);
		assert.ok(diagnostics.every(value => value.Identity === identity));
		for (const value of ['private-before-value', 'private-after-value']) {
			assert.ok(!(changed.stdout + changed.stderr + JSON.stringify(diagnostics)).includes(value));
		}
	});

	test('keeps cloud Release publication explicitly dispatched and stable-only', () => {
		const releaseWorkflow = fs.readFileSync(path.join(repositoryRoot, '.github', 'workflows', 'release.yml'), 'utf8');
		const buildWorkflow = fs.readFileSync(path.join(repositoryRoot, '.github', 'workflows', 'build-windows.yml'), 'utf8');
		assert.match(releaseWorkflow, /^\s{2}workflow_dispatch:\s*$/m);
		assert.match(releaseWorkflow, /^\s{6}version:\s*$/m);
		assert.match(releaseWorkflow, /^\s{6}commit:\s*$/m);
		assert.doesNotMatch(releaseWorkflow, /^\s{2}(?:push|pull_request|schedule):\s*$/m);
		assert.doesNotMatch(releaseWorkflow, /Release-v|Beta-v|alpha|beta|nightly|--prerelease|--draft/);
		assert.match(releaseWorkflow, /\^\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+\$/);
		assert.match(releaseWorkflow, /RELEASE_TAG: v\$\{\{ inputs\.version \}\}/);
		assert.match(releaseWorkflow, /main_sha=.*git ls-remote origin refs\/heads\/main/);
		assert.match(releaseWorkflow, /gh release create "\$RELEASE_TAG" "\$setup"[\s\S]*--target "\$RELEASE_COMMIT"/);
		assert.match(releaseWorkflow, /--title "\$RELEASE_TAG"/);
		assert.match(releaseWorkflow, /--notes-file "\.github\/releases\/\$RELEASE_VERSION\.md"/);
		assert.doesNotMatch(releaseWorkflow, /--generate-notes/);
		assert.ok(releaseWorkflow.indexOf('name: Verify published Release') > releaseWorkflow.indexOf('gh release create'));
		assert.match(releaseWorkflow, /gh release download/);
		assert.match(releaseWorkflow, /sha256sum/);
		assert.doesNotMatch(releaseWorkflow, /--title "BeCoder \$RELEASE_TAG"/);
		assert.ok(releaseWorkflow.indexOf('needs: build') < releaseWorkflow.indexOf('gh release create'));
		assert.match(releaseWorkflow, /^permissions:\s*\n\s{2}contents: read\s*$/m);
		assert.match(releaseWorkflow, /^\s{4}permissions:\s*\n\s{6}contents: write\s*$/m);
		assert.match(buildWorkflow, /^\s{2}workflow_dispatch:\s*$/m);
		assert.match(buildWorkflow, /^permissions:\s*\n\s{2}contents: read\s*$/m);
		assert.doesNotMatch(buildWorkflow, /^\s{2}(?:push|pull_request|schedule):|contents: write|actions\/upload-artifact|gh release create|git push/m);
		assert.ok(buildWorkflow.includes('$product.commit -cne $env:GITHUB_SHA'));
		assert.ok(releaseWorkflow.includes('$product.commit -cne $env:RELEASE_COMMIT'));
		for (const workflow of [releaseWorkflow, buildWorkflow]) {
			assert.match(workflow, /\. build\/azure-pipelines\/win32\/exec\.ps1/);
			assert.match(workflow, /lfs: true/);
			assert.match(workflow, /node-version-file: \.nvmrc/);
			assert.match(workflow, /package-manager-cache: false/);
			assert.match(workflow, /pnpm\/action-setup@[a-f0-9]{40}[^\n]*\n\s*with:\s*\n\s*cache: false/);
			for (const command of [
				'pnpm run preinstall', 'pnpm ci', 'node build/npm/check-allow-scripts.ts', 'git diff --exit-code -- pnpm-lock.yaml build/pnpm-lock.yaml',
				'pnpm run electron', 'node scripts/test-becoder-native.cts', 'pnpm run typecheck-client',
				'pnpm run compile-oi-extensions', 'pnpm --dir extensions/becoder.beacon run test', 'pnpm --dir extensions/becoder.oj-connect run test',
				'pnpm -C build run typecheck', 'pnpm run test-build-scripts', 'pnpm run valid-layers-check', 'pnpm run gulp vscode-win32-x64-min',
				'pnpm run gulp vscode-win32-x64-becoder-setup'
			]) {
				assert.ok(workflow.includes(`exec { ${command} }`), `Missing required build step: ${command}`);
			}
			const runnerTest = workflow.indexOf('exec { pnpm --dir extensions/danielpinto8zz6.c-cpp-compile-run run test }');
			assert.ok(runnerTest > workflow.indexOf('verify-becoder-package.ps1') && runnerTest < workflow.indexOf('exec { pnpm run gulp vscode-win32-x64-becoder-setup }'), 'Runner tests need the verified staged compiler and helper before Setup.');
			assert.match(workflow, /verify-becoder-package\.ps1 -PackagePath \$packageRoot -IncludeCompiler \$true/);
			assert.match(workflow, /verify-becoder-setup\.ps1 -SetupPath \$setup -StagedPackagePath \$packageRoot/);
			assert.doesNotMatch(workflow, /\b(?:npm (?:ci|rebuild|run)|npx)\b|\$nodePtyPrebuild/);
		}
	});
});
