/*---------------------------------------------------------------------------------------------
 *  Derived from Competitive Programming Helper, src/companion.ts.
 *  Copyright (c) Competitive Programming Helper contributors and BeCoder contributors.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import type { ImportedProblem } from './problem';

export function problemDisplayName(problem: Pick<ImportedProblem, 'name'>): string {
	const sections = problem.name.split(' - ');
	return sections.length > 1 ? sections.slice(1).join() : problem.name;
}

export function problemFileStem(problem: Pick<ImportedProblem, 'name'>): string {
	const name = problemDisplayName(problem);
	const words = name.match(/[\p{L}]+|[0-9]+/gu);
	return words === null ? name.replace(/\W+/g, '_') : words.join('_');
}
