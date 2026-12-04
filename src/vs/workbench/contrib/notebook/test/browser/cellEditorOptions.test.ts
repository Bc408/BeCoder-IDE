/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { CellEditorOptions } from '../../browser/view/cellParts/cellEditorOptions.js';
import { NotebookOptions } from '../../browser/notebookOptions.js';
import { IEditorOptions } from '../../../../../editor/common/config/editorOptions.js';
import { ConfigurationTarget, IConfigurationChangeEvent, IConfigurationService, IConfigurationValue } from '../../../../../platform/configuration/common/configuration.js';
import { resolveNotebookLineNumbers } from '../../browser/notebookLineNumbers.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { NOTEBOOK_EDITOR_ID } from '../../common/notebookCommon.js';

suite('Notebook cell line numbers', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	function options(viewType: string, configuration = new TestConfigurationService(), style: IEditorOptions['lineNumbers'] = 'on') {
		const base = { value: { lineNumbers: style }, onDidChange: Event.None, dispose() { } };
		const notebookOptions = { getDisplayOptions: () => ({}), getLayoutConfiguration: () => ({ disableRulers: false }) };
		return store.add(new CellEditorOptions(base, notebookOptions as NotebookOptions, configuration, () => ({ uri: URI.parse('untitled:/programs.bcnb'), viewType })));
	}
	test('BeCoder defaults on while other notebook types retain their default', () => {
		assert.strictEqual(options('becoder-notebook').getDefaultValue().lineNumbers, 'on');
		assert.strictEqual(options('jupyter-notebook').getDefaultValue().lineNumbers, 'off');
	});
	test('changed personal settings update rendered options while an explicit cell choice wins', async () => {
		const configuration = new TestConfigurationService();
		const editor = options('becoder-notebook', configuration);
		let changes = 0;
		store.add(editor.onDidChange(() => changes++));
		await configuration.setUserConfiguration('notebook.lineNumbers', 'off');
		const event: IConfigurationChangeEvent = { source: ConfigurationTarget.USER, affectedKeys: new Set(['notebook.lineNumbers']), change: { keys: ['notebook.lineNumbers'], overrides: [] }, affectsConfiguration: key => key === 'notebook.lineNumbers' };
		configuration.onDidChangeConfigurationEmitter.fire(event);
		assert.strictEqual(editor.getDefaultValue().lineNumbers, 'off');
		editor.setLineNumbers('on');
		configuration.onDidChangeConfigurationEmitter.fire(event);
		assert.strictEqual(editor.getDefaultValue().lineNumbers, 'on');
		assert.ok(changes >= 2);
	});
	test('explicit policy, memory, application and folder values win for saved and backup resources', () => {
		for (const key of ['policyValue', 'memoryValue', 'applicationValue', 'userValue', 'workspaceValue', 'workspaceFolderValue'] as const) {
			const configuration = new TestConfigurationService();
			configuration.inspect = <T>() => ({ value: 'off' as T, [key]: 'off' }) as IConfigurationValue<T>;
			for (const resource of ['untitled:/new', 'file:///programs.bcnb', 'file:///programs.bcnb-backup']) {
				assert.strictEqual(resolveNotebookLineNumbers(configuration, URI.parse(resource), 'becoder-notebook'), 'off');
			}
		}
	});
	test('the native notebook toggle starts from the effective type default', async () => {
		const configuration = new TestConfigurationService();
		const writes: unknown[][] = [];
		configuration.updateValue = async (key: string, value: unknown) => { writes.push([key, value]); await configuration.setUserConfiguration(key, value); };
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IConfigurationService, configuration);
		instantiation.stub(IEditorService, { activeEditorPane: { getId: () => NOTEBOOK_EDITOR_ID, getControl: () => ({ textModel: { uri: URI.parse('untitled:/programs.bcnb'), viewType: 'becoder-notebook' } }) } } as unknown as IEditorService);
		const command = CommandsRegistry.getCommand('notebook.toggleLineNumbers')!;
		await instantiation.invokeFunction(accessor => command.handler(accessor));
		await instantiation.invokeFunction(accessor => command.handler(accessor));
		assert.deepStrictEqual(writes, [['notebook.lineNumbers', 'off'], ['notebook.lineNumbers', 'on']]);
	});
	test('explicit notebook and cell choices override the type default and preserve relative style', async () => {
		const configuration = new TestConfigurationService();
		await configuration.setUserConfiguration('notebook.lineNumbers', 'off');
		const editor = options('becoder-notebook', configuration, 'relative');
		assert.strictEqual(editor.getDefaultValue().lineNumbers, 'off');
		editor.setLineNumbers('on');
		assert.strictEqual(editor.getDefaultValue().lineNumbers, 'relative');
		editor.setLineNumbers('off');
		assert.strictEqual(editor.getDefaultValue().lineNumbers, 'off');
		assert.strictEqual(options('becoder-notebook', undefined, 'relative').getDefaultValue().lineNumbers, 'relative');
	});
});
