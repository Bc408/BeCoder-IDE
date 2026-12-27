/* Copyright (c) BeCoder contributors. Licensed under MIT. */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { dictionaryFiles } from '../dictionary-src/compile.mjs';

// 'D1.1-test' is the reserved non-shippable manifest marker, not the editorial revision in sources.json.
export async function withSampleDictionary(callback) {
	const input = path.join(import.meta.dirname, 'fixtures/dictionary');
	const records = await Promise.all(['general', 'contest', 'sources'].map(async name => JSON.parse(await readFile(path.join(input, `${name}.json`), 'utf8'))));
	const files = dictionaryFiles(...records, 'D1.1-test');
	const extension = await mkdtemp(path.join(await realpath(tmpdir()), 'beacon-sample-'));
	const root = path.join(extension, 'resources/dictionary');
	try {
		await mkdir(root, { recursive: true });
		for (const [name, json] of files) { await writeFile(path.join(root, name), json, { flag: 'wx' }); }
		return await callback(root);
	} finally {
		await rm(extension, { recursive: true, force: true });
	}
}
