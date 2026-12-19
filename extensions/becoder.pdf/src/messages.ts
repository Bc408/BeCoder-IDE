/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export type ExtensionMessage =
	| { readonly type: 'load'; readonly data: Uint8Array; readonly version: number; readonly zoom: string; readonly sidebar: number; readonly fragment: string }
	| { readonly type: 'message'; readonly text: string; readonly load?: number }
	| { readonly type: 'password'; readonly password: string; readonly load: number }
	| { readonly type: 'zoom'; readonly value: number | string }
	| { readonly type: 'goToPage'; readonly page: string }
	| { readonly type: 'goToSection'; readonly index: number }
	| { readonly type: 'pdfRequestOutline' }
	| { readonly type: 'pdfRevealBookmark'; readonly version: number; readonly index: number }
	| { readonly type: 'find' | 'sidebar' | 'rotate' }
	| { readonly type: 'next'; readonly previous: boolean };
