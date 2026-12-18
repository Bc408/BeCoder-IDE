/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { StatementLanguage } from 'becoder-oj-connect';
import terms from './problemMetadataTerms.json';

// Site metadata is shared by all bodies. Translate only whole labels at display time,
// keeping unknown names, contest IDs and the original cached statement intact.
function glossary(pairs: Record<string, string>) {
	const english = new Map<string, string>(), chinese = new Map<string, string>();
	for (const [zh, en] of Object.entries(pairs)) {
		english.set(zh.toLowerCase(), en);
		chinese.set(en.toLowerCase(), zh);
	}
	return (label: string, locale: StatementLanguage) => {
		const key = label.trim().replace(/\s+/g, ' ').toLowerCase();
		return (locale === 'en' ? english : chinese).get(key) ?? label;
	};
}

const difficulty = glossary(terms.difficulty);
const tag = glossary(terms.tags);

export function difficultyLabel(label: string, locale: StatementLanguage): string {
	const unknown = /^(?:\u672a\u77e5\u96be\u5ea6|Unknown Difficulty) (\(\d+\))$/i.exec(label);
	if (unknown) { return `${locale === 'en' ? 'Unknown Difficulty' : '\u672a\u77e5\u96be\u5ea6'} ${unknown[1]}`; }
	const level = /^(.+?)( LV\.\d+)$/.exec(label);
	return level ? difficulty(level[1], locale) + level[2] : difficulty(label, locale);
}

export function tagLabel(label: string, locale: StatementLanguage): string {
	const unknown = /^(?:Unknown Tag: id |\u672a\u77e5\u6807\u7b7e\uff1aID )(\d+)$/.exec(label);
	if (unknown) { return `${locale === 'en' ? 'Unknown Tag: id ' : '\u672a\u77e5\u6807\u7b7e\uff1aID '}${unknown[1]}`; }
	return tag(label, locale);
}
