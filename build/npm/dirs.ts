/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { existsSync } from 'fs';

// The root workspace shares a lockfile and builds native modules for Electron.
export const workspaceMembers = [
	'',
	'.vscode/extensions/vscode-extras',
	'.vscode/extensions/vscode-pr-pinger',
	'.vscode/extensions/vscode-selfhost-import-aid',
	'.vscode/extensions/vscode-selfhost-test-provider',
	'extensions',
	'extensions/aadityanarayan.code-snap',
	'extensions/becoder.beacon',
	'extensions/becoder.cph',
	'extensions/becoder.gcc-diagnostics',
	'extensions/becoder.notebook',
	'extensions/becoder.oj-connect',
	'extensions/becoder.setup',
	'extensions/danielpinto8zz6.c-cpp-compile-run',
	'extensions/ipynb',
	'extensions/json-language-features',
	'extensions/json-language-features/server',
	'extensions/llvm-vs-code-extensions.vscode-clangd',
	'extensions/markdown-language-features',
	'extensions/markdown-language-features/test-workspace/checkbox-count-extension',
	'extensions/markdown-math',
	'extensions/mathematic.vscode-pdf',
	'extensions/mermaid-markdown-features',
	'extensions/notebook-renderers',
	'test/automation',
	'test/componentFixtures/playwright',
	'test/monaco',
	'test/sanity',
	'test/smoke',
];

// Extension dependencies are laid out separately from desktop dependencies in the product.
export const layoutRoots = ['extensions'];

// Build tooling runs under the host Node.js ABI and has its own frozen lockfile.
export const separateRoots = ['build'];
export const separateRootMembers: Readonly<Record<string, readonly string[]>> = {
	'build': ['build/rspack', 'build/vite'],
};

export const distroRoots = existsSync(import.meta.dirname + '/../../.build/distro/npm/package.json') ? ['.build/distro/npm'] : [];

export const dirs = [
	...workspaceMembers,
	...separateRoots.flatMap(folder => [folder, ...separateRootMembers[folder] ?? []]),
	...distroRoots,
];
