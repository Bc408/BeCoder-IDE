/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * Hygiene works by creating cascading subsets of all our files and
 * passing them through a sequence of checks. Here are the current subsets,
 * named according to the checks performed on them. Each subset contains
 * the following one, as described in mathematical notation:
 *
 * all ⊃ eol ⊇ indentation ⊃ copyright ⊃ typescript
 */

export const all = Object.freeze<string[]>([
	'*',
	'build/**/*',
	'extensions/**/*',
	'scripts/**/*',
	'src/**/*',
	'test/**/*',
	'!out*/**',
	'!extensions/**/out*/**',
	'!test/**/out/**',
	'!**/node_modules/**',
	'!**/*.js.map',
]);

export const unicodeFilter = Object.freeze<string[]>([
	'**',

	'!**/ThirdPartyNotices.txt',
	'!**/LICENSE.{txt,rtf}',
	'!LICENSES.chromium.html',
	'!**/LICENSE',

	'!**/*.{dll,exe,png,bmp,jpg,scpt,cur,ttf,woff,eot,template,ico,icns,opus,wasm}',
	'!**/test/**',
	'!**/*.test.ts',
	'!**/*.{d.ts,json,md}',
	// pnpm preserves registry deprecation messages verbatim, including emoji.
	'!pnpm-lock.yaml',
	'!build/pnpm-lock.yaml',
	'!**/*.mp3',
	'!**/*.tiff',
	'!**/*.provisionprofile',

	'!build/win32/**',
	'!extensions/markdown-language-features/notebook-out/*.js',
	'!extensions/markdown-language-features/markdown-editor-out/*.js',
	'!extensions/markdown-math/notebook-out/**',
	'!extensions/mermaid-markdown-features/diagram-preview-out/**',
	'!extensions/ipynb/notebook-out/**',
	'!extensions/notebook-renderers/renderer-out/**',
	'!extensions/php-language-features/src/features/phpGlobalFunctions.ts',
	'!extensions/typescript-language-features/test-workspace/**',
	'!extensions/vscode-api-tests/testWorkspace/**',
	'!extensions/vscode-api-tests/testWorkspace2/**',
	'!extensions/**/dist/**',
	'!extensions/**/out/**',
	'!extensions/**/snippets/**',
	'!extensions/**/colorize-fixtures/**',
	// This file contains localized UI text and generated configuration comments.
	'!extensions/becoder.setup/src/extension.ts',
	'!extensions/becoder.setup/src/simpleSettings.ts',

	// These bundled upstream extensions have their own code style
	// CodeSnap retains its upstream JavaScript style and localized UI text.
	'!extensions/aadityanarayan.code-snap/{src,webview/src}/**/*.js',
	// CPH/Companion retain upstream formatting and multilingual parser selectors.
	'!extensions/becoder.cph/**',
	// Beacon validates its isolated React/Webview sources with its own lint and build.
	'!extensions/becoder.beacon/**',
	'!extensions/llvm-vs-code-extensions.vscode-clangd/**',
	'!extensions/copilot/**',

	'!src/vs/base/browser/dompurify/**',
	'!src/vs/workbench/services/keybinding/browser/keyboardLayouts/**',
	'!src/vs/workbench/contrib/terminal/common/scripts/psreadline/**',

]);

export const indentationFilter = Object.freeze<string[]>([
	'**',

	// except specific files
	'!**/ThirdPartyNotices.txt',
	'!**/LICENSE.{txt,rtf}',
	'!LICENSES.chromium.html',
	'!**/LICENSE',
	'!**/*.mp3',
	'!src/vs/base/browser/dompurify/*',
	'!src/vs/base/common/lit-html/**',
	'!src/vs/base/common/signals-core/**',
	'!src/vs/base/common/marked/marked.js',
	'!src/vs/base/common/semver/semver.js',
	'!src/vs/base/node/terminateProcess.sh',
	'!src/vs/base/node/cpuUsage.sh',
	'!extensions/becoder.setup/src/simpleSettings.ts',
	'!src/vs/editor/common/languages/highlights/*.scm',
	'!src/vs/editor/common/languages/injections/*.scm',
	'!test/unit/assert.js',
	'!resources/linux/snap/electron-launch',
	'!build/ext.js',
	'!build/darwin/patch-dmg.py',
	'!build/npm/gyp/patches/gyp_spectre_mitigation_support.patch',
	'!product.overrides.json',

	// except specific folders
	'!test/automation/out/**',
	'!test/monaco/out/**',
	'!test/smoke/out/**',
	'!extensions/typescript-language-features/test-workspace/**',
	'!extensions/typescript-language-features/resources/walkthroughs/**',
	'!extensions/typescript-language-features/package-manager/node-maintainer/**',
	'!extensions/markdown-math/notebook-out/**',
	'!extensions/ipynb/notebook-out/**',
	'!extensions/vscode-api-tests/testWorkspace/**',
	'!extensions/vscode-api-tests/testWorkspace2/**',
	'!build/monaco/**',
	'!build/win32/**',
	'!build/checker/**',
	'!src/vs/workbench/contrib/terminal/common/scripts/psreadline/**',

	// except multiple specific files
	'!**/package.json',
	'!**/package-lock.json',

	// except multiple specific folders
	'!**/codicon/**',
	'!**/fixtures/**',
	'!**/lib/**',
	'!extensions/**/dist/**',
	'!extensions/**/out/**',
	'!extensions/**/snippets/**',
	'!extensions/**/syntaxes/**',
	'!extensions/**/themes/**',
	'!extensions/**/colorize-fixtures/**',

	// These bundled upstream extensions have their own code style
	'!extensions/aadityanarayan.code-snap/{src,webview/src}/**/*.js',
	'!extensions/aadityanarayan.code-snap/webview/style.css',
	// CPH has dedicated type, parser, UI and executor checks; preserve GPL/MIT sources.
	'!extensions/becoder.cph/**',
	// Beacon validates its isolated React/Webview sources with its own lint and build.
	'!extensions/becoder.beacon/**',
	'!extensions/llvm-vs-code-extensions.vscode-clangd/**',
	'!extensions/copilot/**',

	// except specific file types
	'!src/vs/*/**/*.d.ts',
	'!src/typings/**/*.d.ts',
	'!extensions/**/*.d.ts',
	'!**/*.{svg,exe,png,bmp,jpg,scpt,bat,cmd,cur,ttf,woff,eot,md,ps1,psm1,template,yaml,yml,d.ts.recipe,ico,icns,plist,opus,admx,adml,wasm}',
	'!build/{lib,download,linux,darwin}/**/*.js',
	'!build/**/*.sh',
	'!build/azure-pipelines/**/*.js',
	'!build/azure-pipelines/**/*.config',
	'!build/npm/gyp/custom-headers/**',
	'!**/Dockerfile',
	'!**/Dockerfile.*',
	'!**/*.Dockerfile',
	'!**/*.dockerfile',
	'!**/*.tiff',

	// except for built files
	'!extensions/mermaid-markdown-features/diagram-preview-out/*.js',
	'!extensions/mermaid-markdown-features/markdown-preview-out/*.js',
	'!extensions/mermaid-markdown-features/notebook-out/*.js',
	'!extensions/markdown-language-features/media/*.js',
	'!extensions/markdown-language-features/markdown-editor-out/*.js',
	'!extensions/markdown-language-features/notebook-out/*.js',
	'!extensions/markdown-math/notebook-out/*.js',
	'!extensions/ipynb/notebook-out/**',
	'!extensions/notebook-renderers/renderer-out/*.js',
	'!extensions/simple-browser/media/*.js',
]);

export const copyrightFilter = Object.freeze<string[]>([
	'**',
	'!**/*.desktop',
	'!**/*.json',
	'!**/*.jsonc',
	'!**/*.jsonl',
	'!**/*.html',
	'!**/*.template',
	'!**/*.md',
	'!**/*.bat',
	'!**/*.cmd',
	'!**/*.ico',
	'!**/*.opus',
	'!**/*.mp3',
	'!**/*.icns',
	'!**/*.xml',
	'!**/*.sh',
	'!**/*.zsh',
	'!**/*.fish',
	'!**/*.txt',
	'!**/*.xpm',
	'!**/*.opts',
	'!**/*.disabled',
	'!**/*.code-workspace',
	'!**/*.js.map',
	'!**/*.wasm',
	'!**/*.tiff',
	'!**/*.provisionprofile',
	'!build/**/*.init',
	'!build/darwin/patch-dmg.py',
	'!build/linux/libcxx-fetcher.*',
	'!build/npm/gyp/custom-headers/**',
	'!resources/linux/snap/snapcraft.yaml',
	'!resources/win32/bin/code.js',
	'!resources/completions/**',
	'!extensions/configuration-editing/build/inline-allOf.ts',
	'!extensions/markdown-language-features/media/highlight.css',
	'!extensions/markdown-math/notebook-out/**',
	'!extensions/ipynb/notebook-out/**',
	'!extensions/simple-browser/media/codicon.css',
	'!extensions/typescript-language-features/node-maintainer/**',
	'!extensions/html-language-features/server/src/modes/typescript/*',
	'!extensions/*/server/bin/*',
	'!src/vs/workbench/contrib/terminal/common/scripts/psreadline/**',
	'!extensions/mermaid-markdown-features/diagram-preview-out/**',
	'!extensions/mermaid-markdown-features/markdown-preview-out/**',
	'!extensions/mermaid-markdown-features/notebook-out/**',

	// vendored third-party libraries
	'!src/vs/base/common/lit-html/**',
	'!src/vs/base/common/signals-core/**',

	// These bundled upstream extensions have their own code style
	// Preserve CodeSnap's MIT attribution instead of requiring a Microsoft header.
	'!extensions/aadityanarayan.code-snap/{src,webview/src}/**/*.js',
	'!extensions/aadityanarayan.code-snap/webview/style.css',
	// Component notices retain their provenance text, not a source-code header.
	'!extensions/becoder.gcc-diagnostics/NOTICE',
	'!extensions/becoder.shared/node/NOTICE',
	'!extensions/llvm-vs-code-extensions.vscode-clangd/**',
]);

export const tsFormattingFilter = Object.freeze<string[]>([
	'src/**/*.ts',
	'test/**/*.ts',
	'extensions/**/*.ts',
	'!src/vs/*/**/*.d.ts',
	'!src/typings/**/*.d.ts',
	'!extensions/**/*.d.ts',
	'!**/fixtures/**',
	'!**/typings/**',
	'!**/node_modules/**',
	'!extensions/**/colorize-fixtures/**',
	'!extensions/vscode-api-tests/testWorkspace/**',
	'!extensions/vscode-api-tests/testWorkspace2/**',
	'!extensions/**/*.test.ts',
	'!extensions/html-language-features/server/lib/jquery.d.ts',

	// These bundled upstream extensions have their own code style
	'!extensions/llvm-vs-code-extensions.vscode-clangd/**',
]);

export const eslintFilter = Object.freeze<string[]>([
	'**/*.{js,cjs,mjs}',
	'**/*.{ts,tsx,mts,cts}',
	'.eslint-plugin-local/**/*.ts',
	...readFileSync(join(import.meta.dirname, '..', '.eslint-ignore'))
		.toString()
		.split(/\r\n|\n/)
		.filter(line => line && !line.startsWith('#'))
		.map(line => line.startsWith('!') ? line.slice(1) : `!${line}`)
]);

export const stylelintFilter = Object.freeze<string[]>([
	'src/**/*.css'
]);
