/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { LinkedText } from '../../../../base/common/linkedText.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { ILanguageStatus, ILanguageStatusService } from '../../../services/languageStatus/common/languageStatusService.js';
import { MainThreadLanguages } from '../../browser/mainThreadLanguages.js';
import { ILanguageStatusDto } from '../../common/extHost.protocol.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';

suite('MainThreadLanguages', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('extension status links survive the RPC boundary and replacement retires the old item', () => {
		const active = new Set<ILanguageStatus>();
		const bridge = store.add(new MainThreadLanguages(
			SingleProxyRPCProtocol({ $acceptLanguageIds() { } }),
			upcastPartial<ILanguageService>({ getRegisteredLanguageIds: () => ['cpp'], onDidChange: Event.None }),
			upcastPartial({}), upcastPartial({}),
			upcastPartial<ILanguageStatusService>({
				addStatus: item => {
					active.add(item);
					return toDisposable(() => active.delete(item));
				}
			}),
			upcastPartial({}), upcastPartial<IThemeService>({ onDidColorThemeChange: Event.None }),
		));
		bridge.$setLanguageStatus(1, upcastPartial<ILanguageStatusDto>({ detail: 'C++ [Configure](command:cpp.configure)' }));
		const detail = [...active][0].detail;
		assert.ok(detail instanceof LinkedText);
		assert.deepStrictEqual(detail.nodes, ['C++ ', { label: 'Configure', href: 'command:cpp.configure' }]);
		bridge.$setLanguageStatus(1, upcastPartial<ILanguageStatusDto>({ detail: 'Ready' }));
		assert.deepStrictEqual([...active].map(item => item.detail.toString()), ['Ready']);
		bridge.$removeLanguageStatus(1);
		assert.strictEqual(active.size, 0);
	});
});
