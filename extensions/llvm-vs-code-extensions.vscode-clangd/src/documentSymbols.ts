/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
interface SymbolNode { name: string; detail?: string; kind: number; children?: SymbolNode[] }

/** Adapt protocol display labels only; the server owns identity, hierarchy and ranges. */
export function labelDocumentSymbols<T extends SymbolNode>(symbols: readonly T[]): T[] {
	return symbols.map(symbol => {
		const parameters = symbol.detail?.indexOf('(') ?? -1;
		const name = [6, 9, 12].includes(symbol.kind) && parameters >= 0 && !symbol.name.includes('(')
			? symbol.name + symbol.detail!.slice(parameters) : symbol.name;
		return { ...symbol, name, ...(symbol.children ? { children: labelDocumentSymbols(symbol.children) } : {}) };
	});
}
