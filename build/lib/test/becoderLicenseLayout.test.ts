/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFileSync } from 'child_process';
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { test } from 'node:test';

test('Setup reflows license prose while retaining every term, heading, list and example', { skip: process.platform !== 'win32', timeout: 90_000 }, () => {
	const repository = path.resolve(import.meta.dirname, '../../..');
	const require = createRequire(import.meta.url);
	const iscc = path.join(path.dirname(path.dirname(require.resolve('innosetup'))), 'bin', 'ISCC.exe');
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-lv-'));
	try {
		const source = path.join(root, 'source');
		const app = path.join(source, 'resources', 'app');
		const output = path.join(root, 'output');
		fs.mkdirSync(app, { recursive: true });
		fs.mkdirSync(path.join(source, 'data'));
		fs.mkdirSync(output);
		fs.writeFileSync(path.join(source, 'data', 'fixture.txt'), 'fixture');
		fs.writeFileSync(path.join(source, 'BeCoder.exe'), 'fixture only; never execute');
		for (const input of ['LICENSE', 'ThirdPartyNotices.txt']) {
			fs.copyFileSync(path.join(repository, input), path.join(app, input));
		}
		const original = fs.readFileSync(path.join(app, 'LICENSE'), 'utf8');
		const report = path.join(root, 'display.txt');
		const script = fs.readFileSync(path.join(repository, 'build', 'win32', 'becoder.iss'), 'utf8');
		assert.ok(script.includes('procedure InitializeWizard();'));
		// Run the real wizard initializer; only the fixture privileges and observation hook differ.
		const fixtureScript = script.replace('PrivilegesRequired=admin', 'PrivilegesRequired=lowest')
			.replace('procedure InitializeWizard();', 'procedure InitializeBeCoderWizard();') + `
procedure InitializeWizard();
begin
  InitializeBeCoderWizard();
  if WizardForm.LicenseAcceptedRadio.Checked then
    RaiseException('The license must require explicit acceptance.');
  if not SaveStringToFile('${report.replaceAll('\'', '\'\'')}', UTF8Encode(WizardForm.LicenseMemo.Text), False) then
    RaiseException('Unable to observe the license display.');
end;
`;
		const fixture = path.join(root, 'fixture.iss');
		fs.writeFileSync(fixture, fixtureScript);
		execFileSync(iscc, ['/Qp', fixture, '/dNameLong=BeCoder License Layout Test', '/dVersion=0.0.0', '/dExeBasename=BeCoder',
			`/dSourceDir=${source}`, `/dRepoDir=${repository}`, `/dOutputDir=${output}`], { timeout: 60_000, windowsHide: true });
		for (const language of ['english', 'simplifiedChinese']) {
			execFileSync(path.join(output, 'BeCoderSetup-x64-0.0.0.exe'), ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/LANG=${language}`,
				'/BECODERPORTABLE=1', '/TASKS=', `/DIR=${path.join(root, language)}`], { timeout: 30_000, windowsHide: true });
			const page = fs.readFileSync(report, 'utf8').replace(/\r\n/g, '\n');
			const start = page.indexOf('GNU GENERAL PUBLIC LICENSE');
			assert.ok(start > 0);
			const terms = page.slice(0, start).trim();
			assert.match(terms, language === 'english' ? /at least 14 years old/ : /已满 14 周岁/);
			assert.match(terms, language === 'english' ? /all applicable BeCoder and third-party terms/ : /BeCoder 及相关第三方的所有适用条款/);
			assert.ok(terms.includes('UApiPro') && terms.includes('https://uapis.cn/docs/getting-started/privacy-policy'));
			assert.ok(terms.includes('\n\n') && !terms.includes('%n'));
			const displayed = page.slice(start);
			assert.ok(displayed.includes('The GNU General Public License is a free, copyleft license for software and other kinds of works.'), 'Ordinary prose still contains fixed line breaks.');
			assert.strictEqual(displayed.replace(/\s+/g, ' ').trim(), original.replace(/\s+/g, ' ').trim());
			assert.match(displayed, /GNU GENERAL PUBLIC LICENSE\n[^\n]*Version 3, 29 June 2007\n\n/);
			assert.match(displayed, /\n[^\n]*Preamble\n\n/);
			assert.match(displayed, /\n\(1\) assert copyright on the software, and \(2\) offer you this License/);
			assert.ok(displayed.includes('    <one line to give the program\'s name and a brief idea of what it does.>\n    Copyright (C) <year>  <name of author>'));
			assert.strictEqual(fs.readFileSync(path.join(app, 'LICENSE'), 'utf8'), original);
			assert.strictEqual(fs.readFileSync(path.join(root, language, 'resources', 'app', 'LICENSE'), 'utf8'), original);
		}
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});
