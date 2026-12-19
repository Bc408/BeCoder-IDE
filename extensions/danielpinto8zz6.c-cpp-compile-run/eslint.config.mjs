/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { plugin as typescriptEslint, parser as tsParser } from 'typescript-eslint';

export default [{
	files: ['**/*.ts'],
}, {
	plugins: {
		'@typescript-eslint': typescriptEslint,
	},

	languageOptions: {
		parser: tsParser,
		ecmaVersion: 2022,
		sourceType: 'module',
	},

	rules: {
		'@typescript-eslint/naming-convention': ['warn', {
			selector: 'import',
			format: ['camelCase', 'PascalCase'],
		}],

		curly: 'warn',
		eqeqeq: 'warn',
		'no-throw-literal': 'warn',
		semi: 'warn',
	},
}];
