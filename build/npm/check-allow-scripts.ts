/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import fs from 'fs';
import { load } from 'js-yaml';
import path from 'path';
import { separateRoots } from './dirs.ts';

const root = path.resolve(import.meta.dirname, '../..');

// pnpm rejects unreviewed install scripts during installation. Keep enforcement
// enabled for both install roots and require each approval to name a version.
for (const dir of ['', ...separateRoots]) {
	const file = path.join(root, dir, 'pnpm-workspace.yaml');
	const settings = load(fs.readFileSync(file, 'utf8')) as { strictDepBuilds?: boolean; allowBuilds?: Record<string, boolean> };
	const approvals = settings?.allowBuilds;
	if (settings?.strictDepBuilds !== true || !approvals || typeof approvals !== 'object' || Array.isArray(approvals) || !Object.keys(approvals).length) {
		throw new Error(`${file} must set strictDepBuilds: true and review dependency scripts with allowBuilds.`);
	}
	for (const [dependency, allowed] of Object.entries(approvals)) {
		if (typeof allowed !== 'boolean' || (allowed && !/^(?:@[\w.-]+\/)?[\w.-]+@\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(dependency))) {
			throw new Error(`Invalid allowBuilds entry ${dependency} in ${file}. Approve only an exact package version.`);
		}
	}
	console.log(`${path.relative(root, file)}: ${Object.keys(approvals).length} explicit install script decisions.`);
}
