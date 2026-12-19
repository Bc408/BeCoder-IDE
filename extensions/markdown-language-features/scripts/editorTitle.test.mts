/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import markdownPackage from '../package.json' with { type: 'json' };

describe('Markdown editor title actions', () => {
	it('keeps source and preview toggles in their navigation groups', () => {
		const actions = markdownPackage.contributes.menus['editor/title'];
		const commands = [
			'markdown.showPreviewToSide',
			'markdown.reopenAsPreview',
			'markdown.showSource',
			'markdown.reopenAsSource',
		];

		assert.deepEqual(commands.map(command => ({
			command,
			group: actions.find(action => action.command === command)?.group,
		})), [
			{ command: 'markdown.showPreviewToSide', group: 'navigation@1' },
			{ command: 'markdown.reopenAsPreview', group: 'navigation@3' },
			{ command: 'markdown.showSource', group: 'navigation@3' },
			{ command: 'markdown.reopenAsSource', group: 'navigation@3' },
		]);
	});
});

describe('E2 optional Markdown editor', () => {
	it('only applies the byte limit and EditContext requirement to the optional visual editor', () => {
		const editors = markdownPackage.contributes.customEditors;
		const visual = editors.find(editor => editor.viewType === 'vscode.markdown.editor');
		const preview = editors.find(editor => editor.viewType === 'vscode.markdown.preview.editor');
		assert.ok(visual && preview);
		assert.equal(visual.priority.textEditor, 'option');
		assert.equal(visual.when, 'isEditContextSupported');
		assert.equal(visual.maxFileSize, 65536);
		assert.equal(preview.when, undefined);
		assert.equal(preview.maxFileSize, undefined);
		assert.deepEqual(visual.selector, preview.selector);
		assert.equal(visual.selector.some(selector => selector.filenamePattern === '*.txt'), false);
		assert.equal('workbench.editorAssociations' in markdownPackage.contributes.configurationDefaults, false);
	});

	it('uses the approved RPC dependency only for this web editor version', () => {
		assert.equal(markdownPackage.dependencies['@vscode/markdown-editor'], '0.0.2-193');
		assert.equal(markdownPackage.dependencies['@vscode/web-editors'], '0.0.2-150');
		assert.equal(markdownPackage.dependencies['@vscode/hubrpc'], '0.0.2-54');
		assert.equal(markdownPackage.dependencies.zod, '4.4.3');
		assert.deepEqual(markdownPackage.overrides, { '@vscode/web-editors@0.0.2-150': { '@vscode/hubrpc': '0.0.2-54' } });
	});
});
