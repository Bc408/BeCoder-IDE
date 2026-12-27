/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { chromium } from '../../../node_modules/@playwright/test/index.mjs';
import { createServer } from 'node:http';
import { readFile, mkdir, cp, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { loginContent } = require('../out/views/loginContent.js');
const { mergeLoginRow } = require('../out/views/loginModel.js');
const accountConfirmedAt = new Date(2026, 0, 2, 15, 4, 5).getTime();
const { defaultLanguage } = require('../out/preferences.js');
const { compilerCatalogue } = require('../out/compilerCatalogue.js');
const { renderMarkdownTree, renderHtmlTree } = require('../out/markdown.js');
// Exercise the current Webview link bridge with trusted Chromium clicks, without invoking an OS opener.
const preSource = (await readFile('../../src/vs/workbench/contrib/webview/browser/pre/index.html', 'utf8')).replace(/\r\n/g, '\n');
const clickStart = preSource.indexOf('const handleInnerClick = (event) => {');
const clickEnd = preSource.indexOf('\n\t\t};', clickStart);
assert.ok(clickStart >= 0 && clickEnd > clickStart, 'locate the actual Webview click handler');
const linkBridge = `const hostMessaging={postMessage:(type,data)=>window.__defaultLinkOpens.push({type,...data})};${preSource.slice(clickStart, clickEnd + '\n\t\t};'.length)}window.addEventListener('click',handleInnerClick);`;
const output = path.resolve(process.env.BECODER_OJ_CONNECT_RENDER_AUDIT ?? '../../tmp/oj-connect-audit/shared-workflow/render');
await mkdir(output, { recursive: true });
// Match the shipped extension's CommonJS package boundary, outside the root ESM package.
await writeFile(path.join(output, 'package.json'), JSON.stringify({ type: 'commonjs' }));
// Exercise the host bundler's lazy module boundary as well as the renderer itself.
const serviceProbe = path.join(output, 'markdown-service.cjs');
await build({ entryPoints: ['src/markdownService.ts'], bundle: true, platform: 'node', format: 'cjs', target: 'node24', external: ['./markdown'], outfile: serviceProbe });
await cp('out/markdown.js', path.join(output, 'markdown.js'));
assert.ok(JSON.stringify(await require(serviceProbe).default.renderTree('$a+b$')).includes('katex'));
const translations = JSON.parse(await readFile('l10n/bundle.l10n.zh-cn.json', 'utf8'));
const localizedLabels = (locale) => {
	const Module = require('module'), original = Module._load, modulePath = require.resolve('../out/views/webview.js');
	delete require.cache[modulePath];
	Module._load = function (id, ...args) { return id === 'vscode' ? { l10n: { t: value => locale === 'zh-cn' ? translations[value] ?? value : value } } : original.call(this, id, ...args); };
	try { return require(modulePath).labels(); } finally { Module._load = original; delete require.cache[modulePath]; }
};
const labels = localizedLabels('zh-cn'), englishLabels = localizedLabels('en');
let state, bootstrapState, deferReady = false;
Object.assign(labels, { status_AC: '答案正确', status_WA: '答案错误', status_CE: '编译错误', status_WJ: '等待评测', status_WR: '等待重新评测' });
labels.status_QLE = '超过询问次数限制';
labels.passedTests = '通过测试点';
labels.status_Judging = '正在评测';
labels.status_Compiling = '正在编译';
const server = createServer(async (req, res) => {
	try {
		if (req.url === '/accounts' || req.url.startsWith('/accounts?')) {
			const query = new URL(req.url, 'http://127.0.0.1').searchParams, english = query.get('locale') === 'en';
			const checkState = query.get('check'), retained = query.get('account') === 'retained';
			const text = value => english ? value : translations[value] ?? value;
			const names = { luogu: '洛谷', atcoder: 'AtCoder', nowcoder: '牛客', codeforces: 'Codeforces', lanqiao: '蓝桥' };
			const rows = Object.keys(names).map(site => {
				if (retained) {
					const account = { site, state: 'signed-in', checkState: 'complete', lastConfirmedAt: accountConfirmedAt, label: query.has('long') ? 'fixture-user-with-a-long-account-name-0123456789' : 'fixture-user' };
					return checkState === 'failed' ? mergeLoginRow(account, { site, state: 'unknown', checkState }) : { ...account, checkState };
				}
				return { site, checkState: checkState ?? 'complete', state: checkState ? 'unknown' : site === 'luogu' ? 'signed-in' : site === 'lanqiao' ? 'unavailable' : site === 'codeforces' ? 'unknown' : 'signed-out' };
			});
			const icons = Object.fromEntries(Object.keys(names).map(site => [site, '/' + site + (site === 'luogu' || site === 'codeforces' ? '.svg' : '.png')]));
			res.setHeader('Content-Type', 'text/html; charset=utf-8');
			const theme = `:root { --vscode-font-size:13px; --vscode-font-family:Segoe UI,sans-serif; --vscode-sideBar-background:#fff; --vscode-foreground:#222; --vscode-textLink-foreground:#005fb8; --vscode-descriptionForeground:#555; }
				body { background:var(--vscode-sideBar-background); }
				@media (prefers-color-scheme: dark) { :root { --vscode-sideBar-background:#1e1e1e; --vscode-foreground:#ddd; --vscode-textLink-foreground:#4daafc; --vscode-descriptionForeground:#aaa; } }`;
			const html = loginContent(rows, names, { 'signed-in': text('Signed in'), 'signed-out': text('Signed out'), unknown: text('Not checked'), unavailable: text('Not connected yet') }, icons, '\'self\'', 'fixture',
				{ enabled: false, label: text('ACM Mode') }, { enabled: true, label: text('Create Subfolders for Contests') }, { enabled: false, label: text('Show Statement on the Left') },
				{ idle: '', checking: text('Checking…'), complete: '', failed: text('Temporarily unable to confirm') },
				{ lastConfirmed: text('Last confirmed:'), detail: text('Showing the last confirmed account. Could not verify it this time.') });
			res.end(html.replace('<style nonce="fixture">', '<style nonce="fixture">' + theme).replace('<script nonce="fixture">', '<script nonce="fixture">window.__messages=[];window.acquireVsCodeApi=()=>({postMessage:m=>window.__messages.push(m)});'));
		} else if (/^\/((luogu|codeforces)\.svg|(atcoder|nowcoder|lanqiao)\.png)$/.test(req.url)) {
			res.setHeader('Content-Type', req.url.endsWith('.svg') ? 'image/svg+xml' : 'image/png');
			res.end(await readFile(path.resolve('resources', req.url.slice(1))));
		} else if (req.url === '/') {
			res.setHeader('Content-Type', 'text/html; charset=utf-8');
			res.end(`<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-fixture' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src https:; connect-src 'self'; worker-src blob:;"><link rel="stylesheet" href="/katex.min.css"><link rel="stylesheet" href="/webview.css"></head><body><main id="app"></main><script nonce="fixture">window.__OJ_STATE__=${JSON.stringify(bootstrapState ?? state).replace(/</g, '\\u003c')};window.__hostState__=${JSON.stringify(state).replace(/</g, '\\u003c')};window.__messages=[];window.__defaultLinkOpens=[];${linkBridge}window.acquireVsCodeApi=()=>({postMessage:m=>{window.__messages.push(m);if(m.action==='ready'){window.__readyRequested=true;if(!${deferReady})window.dispatchEvent(new MessageEvent('message',{data:{type:'state',state:window.__hostState__}}));return;}if(m.uuid && m.data.action==='renderContent'){window.__renderContent(m.data.content,m.data.format).then(data=>window.dispatchEvent(new MessageEvent('message',{data:{uuid:m.uuid,data}})));return;}if(m.uuid){if(m.data.action==='selectLanguage'){if(window.__holdCompiler){window.__heldCompiler=m;return;}window.__OJ_STATE__.languageId=m.data.languageId;}setTimeout(()=>{window.dispatchEvent(new MessageEvent('message',{data:{type:'state',state:window.__OJ_STATE__}}));window.dispatchEvent(new MessageEvent('message',{data:{uuid:m.uuid}}));},0);}}});</script><script nonce="fixture" src="/webview.js"></script></body></html>`);
		} else {
			const filename = req.url.slice(1);
			if (!/^(webview\.(js|css)|syntax-worker\.js|onig\.wasm|grammars\/[a-f0-9]+\.json|katex\.min\.css|fonts\/[a-zA-Z0-9_.-]+)$/.test(filename)) { res.writeHead(404).end(); return; }
			res.setHeader('Content-Type', filename.endsWith('.js') ? 'text/javascript' : filename.endsWith('.css') ? 'text/css' : 'font/woff2');
			res.end(await readFile(path.resolve('dist', filename)));
		}
	} catch { res.writeHead(500).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ headless: true });
try {
	const page = await browser.newPage();
	await page.route('https://**/*', route => route.abort());
	await page.exposeFunction('__renderContent', (content, format) => format === 'markdown' ? renderMarkdownTree(content, state.problem.ref.site === 'lanqiao') : renderHtmlTree(content, state.problem.ref.url));
	await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { if (window.__failCopy) { throw new Error('clipboard unavailable'); } window.__copied = text; } } }); });
	await page.addInitScript(() => {
		const scrollIntoView = Element.prototype.scrollIntoView;
		Element.prototype.scrollIntoView = function (...args) { window.__scrolledTarget = this.id; return scrollIntoView.apply(this, args); };
	});
	const errors = []; page.on('pageerror', error => errors.push(error.message));
	const expectInternalLink = async (link, target, options) => {
		await page.evaluate(() => { window.__messages = []; window.__defaultLinkOpens = []; });
		if (options === 'keyboard') { await link.focus(); await page.keyboard.press('Enter'); }
		else { await link.click(options); }
		assert.deepEqual(await page.evaluate(() => window.__defaultLinkOpens), [], 'OJ links never reach the default external opener bridge');
		assert.deepEqual(await page.evaluate(() => window.__messages.filter(value => value.data?.action !== 'renderContent').map(value => value.data)), [{ action: 'openLink', url: target }], 'one user action dispatches one internal navigation');
		assert.equal(page.url(), url, 'navigation stays delegated to the host');
	};
	// These exercise the shipped React components, including live updates and recreation.
	const acmProblems = [
		{ site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' },
		{ site: 'atcoder', nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' },
		{ site: 'codeforces', nativeId: '4/A', url: 'https://codeforces.com/contest/4/problem/A' },
		{ site: 'nowcoder', nativeId: 'problem/18204', url: 'https://ac.nowcoder.com/acm/problem/18204' },
		{ site: 'lanqiao', nativeId: '254', url: 'https://www.lanqiao.cn/problems/254/' }
	];
	const menuFor = (selector, target = selector) => page.evaluate(([selector, target]) => {
		const selection = window.getSelection(); selection.removeAllRanges();
		const range = document.createRange(); range.selectNodeContents(document.querySelector(selector)); selection.addRange(range);
		const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
		document.querySelector(target).dispatchEvent(event);
		if (event.defaultPrevented) { throw new Error('native context menu blocked'); }
		return JSON.parse(document.body.dataset.vscodeContext ?? '{}');
	}, [selector, target]);
	const redeem = (captureId, includeStatement = false) => page.evaluate(([captureId, includeStatement]) => {
		const request = crypto.randomUUID();
		window.dispatchEvent(new MessageEvent('message', { origin: window.origin, data: { type: 'captureProblemSelection', captureId, request, includeStatement } }));
		return window.__messages.find(message => message.type === 'problemSelection' && message.request === request);
	}, [captureId, includeStatement]);
	const updateAcmState = async () => { await page.evaluate(value => { window.__OJ_STATE__ = value; window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state: value } })); }, state); };
	for (const hostLabels of [labels, englishLabels]) {
		for (const problem of acmProblems) {
			state = { kind: 'problem', labels: hostLabels, sourceName: 'solution.cpp', locale: 'en', languages: [], problem: { ref: problem, title: 'Language fixture', bodies: ['en', 'zh-CN'].map(locale => ({ locale, origin: locale === 'zh-CN' ? 'translation' : undefined, sections: [{ format: 'markdown', content: 'Statement code:\n\n```cpp\nint main() {}\n```' }] })), limits: [{ label: 'Time Limit', value: '1 s' }], samples: [{ input: ' 1 2\n', output: '3\n' }], interactive: false } };
			if (problem.site === 'luogu' || problem.site === 'lanqiao') {
				state.problem.limits = [{ label: 'Time Limit', value: '1.00s' }, { label: 'Memory Limit', value: '256MB' }];
				state.problem.difficulty = { label: problem.site === 'luogu' ? '入门' : '中 LV.8', color: '#faac2b' };
				state.problem.tags = [{ label: '动态规划 DP' }, { label: 'Simulation' }, { label: '基础' }, { label: 'C++' }, { label: 'Unknown Tag: id 999' }];
			}
			state.selectionVersion = 1;
			await page.setViewportSize({ width: 900, height: 820 }); await page.goto(url);
			await page.locator('.sample-grid pre button').first().waitFor();
			await page.locator('article pre button').waitFor();
			const first = await menuFor('article p');
			assert.equal(first.beCoderProblemSelection, true, problem.site);
			assert.deepEqual(Object.keys(first).sort(), ['beCoderCaptureId', 'beCoderProblemSelection']);
			assert.deepEqual(await page.evaluate(() => window.__messages.at(-1)), { type: 'problemSelectionFrozen', captureId: first.beCoderCaptureId, version: 1 });
			const sample = await menuFor('.sample-grid pre code');
			assert.ok(sample.beCoderCaptureId && sample.beCoderCaptureId !== first.beCoderCaptureId);
			await page.evaluate(() => window.getSelection().removeAllRanges());
			assert.ok(!(await redeem(first.beCoderCaptureId))?.contents);
			const selected = await redeem(sample.beCoderCaptureId);
			assert.equal(selected.captureId, sample.beCoderCaptureId); assert.equal(selected.contents.trim(), '1 2');
			assert.equal(selected.statement, undefined);
			const quote = await redeem((await menuFor('article p')).beCoderCaptureId, true);
			assert.match(quote.statement, /Statement code:/); assert.match(quote.statement, /1 2/);
			assert.doesNotMatch(quote.statement, /Language fixture|Copy|Submit|https?:/);
			assert.ok(!(await redeem(sample.beCoderCaptureId))?.contents);
			for (const target of ['header', '.statement-language', 'article pre button', '.sample-grid pre button']) {
				assert.deepEqual(await menuFor('article p', target), { beCoderProblemSelection: false });
			}
			assert.deepEqual(await menuFor('.problemContent', 'article p'), { beCoderProblemSelection: false }, 'range encompasses copy controls');
			await page.evaluate(() => document.querySelector('article p').append(document.createElement('input')));
			assert.deepEqual(await menuFor('article p', 'article input'), { beCoderProblemSelection: false });
			await page.evaluate(() => document.querySelector('article input').remove());
			await page.evaluate(() => { document.body.dataset.vscodeContext = JSON.stringify({ section: 'statement' }); });
			const stale = await menuFor('article p');
			assert.equal(await page.locator('.problemContent h2').textContent(), 'Samples', 'English statement copy ignores the host locale');
			assert.deepEqual(await page.locator('.statement-language option').allTextContents(), ['zh-CN(译文)', 'en'], 'language-option status uses its own language independently of the host and displayed statement');
			assert.deepEqual(await page.locator('.sample-grid h3').allTextContents(), ['Input#1', 'Output#1']);
			assert.equal(await page.locator('.problem-limit > div').first().textContent(), 'Time Limit');
			assert.equal(await page.locator('.problem-action-cph').getAttribute('title'), 'Send to CPH');
			await page.evaluate(() => { window.__samplePre = document.querySelector('.sample-grid pre'); });
			for (const [locale, expected] of [['zh-CN', { samples: '输入输出样例', input: '输入#1', output: '输出#1', copy: '复制', failed: '复制失败，请选择文本后手动复制。', limit: '时间限制', importCph: '传送至 CPH', retry: 'Retry failed parts' }], ['en', { samples: 'Samples', input: 'Input#1', output: 'Output#1', copy: 'Copy', failed: 'Copy failed. Select the text and copy it manually.', limit: 'Time Limit', importCph: 'Send to CPH', retry: '重试失败片段' }]]) {
				state.locale = locale; state.selectionVersion++; await updateAcmState();
				await page.waitForFunction(text => document.querySelector('.problemContent h2')?.textContent === text, expected.samples);
				assert.deepEqual(await page.evaluate(() => JSON.parse(document.body.dataset.vscodeContext ?? '{}')), { section: 'statement' });
				assert.ok(!(await redeem(stale.beCoderCaptureId))?.contents, 'locale changes retire frozen captures');
				assert.deepEqual(await page.locator('.sample-grid h3').allTextContents(), [expected.input, expected.output]);
				assert.deepEqual(await page.locator('.statement-language option').allTextContents(), ['zh-CN(译文)', 'en']);
				assert.equal(await page.locator('.problem-limit > div').first().textContent(), expected.limit);
				if (state.problem.difficulty) {
					const english = locale === 'en';
					assert.deepEqual(await page.locator('.problem-limits > div > div:first-child').allTextContents(), english ? ['Time Limit', 'Memory Limit', 'Problem Difficulty', 'Problem Tags'] : ['时间限制', '内存限制', '题目难度', '题目标签']);
					assert.deepEqual(await page.locator('.problem-limit > div:last-child').allTextContents(), ['1.00s', '256MB']);
					assert.equal(await page.locator('.problem-difficulty .tag').textContent(), english ? (problem.site === 'luogu' ? 'Beginner' : 'Medium LV.8') : state.problem.difficulty.label);
					assert.deepEqual(await page.locator('.problem-tag-list .tag').allTextContents(), english ? ['Dynamic Programming (DP)', 'Simulation', 'Basics', 'C++', 'Unknown Tag: id 999'] : ['动态规划 DP', '模拟', '基础', 'C++', '未知标签：ID 999']);
				}
				assert.equal(await page.locator('.problem-action-cph').getAttribute('title'), expected.importCph);
				assert.ok(await page.evaluate(() => window.__samplePre === document.querySelector('.sample-grid pre')), 'language updates preserve mounted sample content');
				assert.equal(await page.locator('.sample-grid pre button').first().getAttribute('title'), expected.copy, 'mounted copy controls update immediately');
				await page.locator('article pre button').waitFor();
				assert.equal(await page.locator('article pre button').getAttribute('title'), expected.copy, 'rendered statement copy controls use the displayed language');
				await page.evaluate(() => { window.__failCopy = true; });
				await page.locator('.sample-grid pre').first().hover(); await page.locator('.sample-grid pre button').first().click();
				assert.equal(await page.getByRole('alert').textContent(), expected.failed);
				await page.evaluate(() => { window.__failCopy = false; });
				state.translation = { target: locale === 'en' ? 'zh-CN' : 'en', completed: 0, total: 1, phase: 'retry' }; await updateAcmState();
				await page.getByRole('button', { name: expected.retry, exact: true }).waitFor();
				assert.equal(await page.locator('.problemContent h2').textContent(), expected.samples, 'failed or pending translation retains the visible body language');
				state.translation = undefined;
			}
			state.locale = 'zh-CN'; state.problem.bodies = state.problem.bodies.filter(body => body.locale === 'en'); await updateAcmState();
			await page.waitForFunction(() => document.querySelector('.problemContent h2')?.textContent === 'Samples');
			assert.equal(await page.locator('.sample-grid pre button').first().getAttribute('title'), 'Copy', 'missing selected body falls back to the actual displayed body');
			assert.deepEqual(await page.locator('.statement-language option').allTextContents(), ['zh-CN(未翻译)', 'en']);
		}
	}
	state = { ...state, locale: 'en', selectionVersion: 2, problem: { ...state.problem, bodies: [{ locale: 'en', sections: [{ format: 'markdown', content: 'Read width $8$ and $a_i^2$; 8 8.\n\nNext paragraph.' }] }] } };
	await page.goto(url); await page.locator('article .katex').first().waitFor();
	const formula = await menuFor('article p', 'article .katex-html');
	assert.equal((await redeem(formula.beCoderCaptureId)).contents, 'Read width \\(8\\) and \\(a_i^2\\); 8 8.');
	const partial = await menuFor('article .katex-html .mord');
	assert.equal((await redeem(partial.beCoderCaptureId)).contents, '\\(8\\)');
	for (const localLabels of [labels, englishLabels]) {
		for (const sourceLocale of ['en', 'zh-CN']) {
			const target = sourceLocale === 'en' ? 'zh-CN' : 'en', sourceLabels = sourceLocale === 'en' ? englishLabels : labels, targetLabels = target === 'en' ? englishLabels : labels;
			state = { kind: 'problem', labels: localLabels, sourceName: 'P1001.cpp', locale: sourceLocale, languages: [{ id: '27', family: 'cpp', label: 'C++17' }], languageId: '27', problem: { ref: acmProblems[0], title: 'Original title', bodies: [{ locale: sourceLocale, sections: [{ format: 'markdown', content: 'Original statement $a+b$.' }] }], samples: [{ input: ' 1  2\r\n', output: '3\n' }], limits: [], interactive: false } };
			await page.goto(url); await page.locator('.katex').waitFor();
			await page.addStyleTag({ content: 'body { --vscode-button-background:#4b83ff;--vscode-button-hoverBackground:#3971eb;--vscode-button-foreground:#fff;--vscode-input-background:#1e2127;--vscode-input-foreground:#ddd;--vscode-focusBorder:#8db3ff; }' });
			const picker = page.locator('.statement-language');
			assert.equal(await page.getByRole('button', { name: sourceLabels.retranslate, exact: true }).count(), 0, 'official language has no retranslation button');
			assert.deepStrictEqual(await picker.locator('option').allTextContents(), sourceLocale === 'en' ? ['zh-CN(未翻译)', 'en'] : ['zh-CN', 'en(not translated yet)']);
			assert.equal(await page.locator('.statement-origin').count(), 0, 'translation status stays inside the language picker');
			await page.evaluate(() => { window.__messages = []; });
			await picker.focus(); await picker.press(sourceLocale === 'en' ? 'ArrowUp' : 'ArrowDown'); await picker.press('Enter');
			assert.deepStrictEqual(await page.evaluate(() => window.__messages.filter(value => value.data?.action === 'selectLocale').map(value => value.data)), [{ action: 'selectLocale', locale: target }]);
			state.translation = { target, completed: 1, total: 2 }; await updateAcmState();
			const spinner = page.locator('.statement-translation-progress .spinner');
			await spinner.waitFor();
			assert.equal(await page.locator('.statement-translation-copy strong').textContent(), target === 'en' ? 'Translating to English…' : '正在翻译为中文…');
			assert.equal(await page.locator('.statement-translation-progress').getAttribute('lang'), target);
			assert.equal(await page.locator('.problem-action-cph').getAttribute('title'), sourceLabels.importCph, 'only progress adopts the pending language');
			assert.equal(await spinner.count(), 1, 'translation activity has a visible compact indicator');
			// Measure the untransformed border box: a rotating ellipse can have a square bounding rect.
			const diameter = await spinner.evaluate(element => element.offsetHeight);
			for (const width of [481, 480, 360]) {
				await page.setViewportSize({ width, height: 820 });
				assert.deepEqual(await spinner.evaluate(element => [element.offsetWidth, element.offsetHeight]), [diameter, diameter], `translation indicator stays round at ${width}px`);
			}
			for (const [phase, label] of [['waiting', 'translationWaiting'], ['receiving', 'translationReceiving'], ['validating', 'translationValidating'], ['saving', 'translationSaving']]) {
				state.translation.phase = phase; await updateAcmState();
				await page.getByRole('status').filter({ hasText: targetLabels[label] }).waitFor();
			}
			state.translation.phase = 'retry'; await updateAcmState();
			await page.getByRole('button', { name: targetLabels.retryTranslation, exact: true }).waitFor();
			assert.equal(await spinner.count(), 0, 'waiting for a user decision is not generation activity');
			assert.equal(state.locale, sourceLocale, 'failed partial output does not replace the original');
			await page.getByRole('button', { name: targetLabels.retryTranslation, exact: true }).click();
			assert.deepEqual(await page.evaluate(() => window.__messages.at(-1).data), { action: 'retryTranslation' });
			for (const theme of ['light', 'dark']) {
				await page.evaluate(theme => { document.body.className = 'vscode-' + theme; document.documentElement.style.setProperty('--vscode-foreground', theme === 'light' ? '#24292e' : '#d4d5d8'); document.documentElement.style.setProperty('--vscode-editor-foreground', theme === 'light' ? '#24292e' : '#d4d5d8'); document.documentElement.style.setProperty('--vscode-editor-background', theme === 'light' ? '#fff' : '#282c34'); }, theme);
				await page.setViewportSize({ width: 360, height: 820 });
				assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Translation progress fits a narrow view');
				const progressTitle = await page.locator('.statement-translation-copy > strong').boundingBox();
				assert.ok(progressTitle && progressTitle.height <= 19, 'Translation target stays on one line at narrow widths');
				await page.screenshot({ path: path.join(output, `translation-retry-${localLabels === labels ? 'zh' : 'en'}-${target}-${theme}-360.png`), fullPage: true });
			}
			await page.getByRole('button', { name: targetLabels.cancelTranslation, exact: true }).waitFor();
			assert.ok((await page.locator('.luogu-markdown').first().textContent()).includes('Original statement'));
			await page.getByRole('button', { name: targetLabels.cancelTranslation, exact: true }).click();
			assert.deepStrictEqual(await page.evaluate(() => window.__messages.at(-1).data), { action: 'cancelTranslation' });
			state.translation = undefined; state.locale = target;
			state.problem.bodies.push({ locale: target, origin: 'translation', title: 'Translated title', sections: [{ format: 'markdown', content: 'Translated statement $a+b$.' }] });
			await updateAcmState(); await page.getByRole('heading', { name: 'P1001 Translated title', exact: true }).waitFor();
			assert.deepStrictEqual(await picker.locator('option').allTextContents(), target === 'zh-CN' ? ['zh-CN(译文)', 'en'] : ['zh-CN', 'en(translated)']);
			assert.equal(await picker.locator('option:checked').textContent(), target === 'zh-CN' ? 'zh-CN(译文)' : 'en(translated)', 'the selected language includes its translation status');
			assert.equal(await page.locator('.statement-origin').count(), 0, 'no separate translation marker remains below the picker');
			const retranslate = page.getByRole('button', { name: targetLabels.retranslate, exact: true });
			await retranslate.waitFor(); await retranslate.click();
			assert.deepStrictEqual(await page.evaluate(() => window.__messages.at(-1).data), { action: 'retranslate' });
			const positions = await page.evaluate(() => {
				const language = document.querySelector('.statement-language').getBoundingClientRect(), refresh = document.querySelector('.problem-action-retranslate').getBoundingClientRect(), cph = document.querySelector('.problem-action-cph').getBoundingClientRect();
				return { languageRight: language.right, refreshLeft: refresh.left, refreshRight: refresh.right, cphLeft: cph.left, icon: document.querySelector('.problem-action-retranslate svg').getBoundingClientRect().width, cphIcon: document.querySelector('.problem-action-cph svg').getBoundingClientRect().width };
			});
			assert.ok(positions.refreshLeft >= positions.languageRight && positions.cphLeft >= positions.refreshRight, 'retranslation stays between the picker and import');
			assert.ok(Math.abs(positions.icon / positions.cphIcon - 1.1) < 0.02, 'retranslation artwork uses the approved 110% size');
			state.translation = { target, completed: 0, total: 1, phase: 'waiting' }; await updateAcmState();
			await page.waitForFunction(() => document.querySelector('.problem-action-retranslate')?.disabled);
			assert.ok((await page.locator('.luogu-markdown').first().textContent()).includes('Translated statement'), 'old translation remains visible while its replacement runs');
			state.translation = undefined; state.locale = sourceLocale; await updateAcmState();
			await retranslate.waitFor({ state: 'detached' });
			state.locale = target; await updateAcmState(); await retranslate.waitFor();
			for (const theme of ['light', 'dark']) {
				await page.evaluate(theme => { document.body.className = 'vscode-' + theme; document.documentElement.style.setProperty('--vscode-foreground', theme === 'light' ? '#24292e' : '#d4d5d8'); document.documentElement.style.setProperty('--vscode-editor-foreground', theme === 'light' ? '#24292e' : '#d4d5d8'); document.documentElement.style.setProperty('--vscode-editor-background', theme === 'light' ? '#fff' : '#282c34'); }, theme);
				for (const width of [360, 900]) {
					await page.setViewportSize({ width, height: 820 });
					assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Translated statement fits width ' + width);
					await page.screenshot({ path: path.join(output, `translation-${localLabels === labels ? 'zh' : 'en'}-${target}-${theme}-${width}.png`), fullPage: true });
				}
			}
		}
	}
	for (const localLabels of [labels, englishLabels]) {
		for (const problem of acmProblems) {
			state = { kind: 'problem', labels: localLabels, sourceName: 'a.cpp', acmMode: true, problem: { ref: problem, title: 'ACM fixture', bodies: [{ locale: 'en', sections: [{ format: 'markdown', content: 'Preserved statement.' }] }], difficulty: { label: 'Hard', color: '#ff0000' }, tags: [{ label: 'Hidden algorithm' }], limits: [{ label: 'Time Limit', value: '2.00s' }], samples: [{ input: '1 2', output: '3' }], interactive: false } };
			await page.goto(url); await page.locator('h1').waitFor();
			assert.strictEqual(await page.locator('.statement-language').count(), 1, 'Two statement languages are always visible');
			assert.deepStrictEqual(await page.locator('.statement-language option').allTextContents(), ['zh-CN(未翻译)', 'en'], 'a missing language shows its untranslated status in its own language');
			assert.equal(await page.locator('.problem-difficulty, .problem-tags').count(), 0, 'ACM mode removes difficulty and tags for every site');
			assert.equal(await page.locator('.problem-limit').count(), 1);
			await page.getByText('Preserved statement.', { exact: true }).waitFor();
			assert.equal(await page.locator('.sample-grid').count(), 1);
			state.acmMode = false; await updateAcmState(); await page.locator('.problem-tags').waitFor();
			assert.equal(await page.locator('.problem-difficulty').count(), 1, 'turning ACM off restores the unchanged metadata');
			state.acmMode = true; await updateAcmState(); await page.locator('.problem-tags').waitFor({ state: 'detached' });
			const record = { problem, id: '55', url: problem.url + '#record' };
			state = { kind: 'record', labels: localLabels, sourceName: 'a.cpp', acmMode: true, record, tracking: false, snapshot: { ref: record, phase: 'finished', rawStatus: 'CE', sourceVerification: 'matched', problemDifficulty: { label: 'Hard', color: '#ff0000' }, language: 'C++20', submittedAt: '2026-11-21T09:00:00Z', codeLength: '128 B', time: '31 ms', memory: '20480 B', score: '42', source: 'int main() {}', compileSucceeded: false, compileMessage: 'PRIVATE COMPILER DIAGNOSTIC', groups: [{ name: 'Subtask #0', rows: [['1', 'WA', '31 ms', '20480 B', 'PRIVATE CHECKER DETAIL']] }], testCaseSummary: { passed: 1, total: 2 } } };
			await page.goto(url); await page.locator('.record-verdict').waitFor();
			assert.deepEqual(await menuFor('.record-verdict'), {}, 'record pages never enable problem selection');
			assert.equal(await page.locator('.record-verdict').textContent(), 'Compile Error');
			assert.equal(await page.locator('.testCaseData, .testcase, hr, pre').count(), 0, 'ACM leaves no testcase/compiler content or separators');
			assert.equal(await page.getByText(localLabels.score, { exact: true }).count(), 0);
			assert.equal(await page.getByText(localLabels.compiler, { exact: true }).count(), 0);
			assert.doesNotMatch(await page.locator('#app').textContent(), /PRIVATE|Subtask|42/);
			assert.equal(await page.locator('.problemNameWithDifficulty > span').evaluate(element => element.style.color), '', 'record IDs do not reveal difficulty by color');
			assert.ok((await page.locator('.record-info').textContent()).includes('31ms / 20.00KiB'));
			assert.ok((await page.locator('.record-info').textContent()).includes('C++20'));
			assert.ok((await page.locator('.record-info').textContent()).includes('128B'));
			assert.equal(await page.getByRole('link', { name: localLabels.viewSource }).count(), 1);
			state.snapshot.sourceVerification = 'mismatch'; await updateAcmState(); await page.locator('.notice').waitFor();
			assert.match(await page.locator('.notice').textContent(), /mismatch|源码不匹配/i, 'source mismatch remains explicit in every locale, site and ACM mode');
			state.snapshot.sourceVerification = 'matched'; await updateAcmState(); await page.locator('.notice').waitFor({ state: 'detached' });
			state.acmMode = false; await updateAcmState(); await page.locator('.testCaseData').waitFor();
			assert.equal(await page.getByText(localLabels.score, { exact: true }).count(), 1);
			assert.ok((await page.locator('pre').textContent()).includes('PRIVATE COMPILER DIAGNOSTIC'));
			state.acmMode = true; await updateAcmState(); await page.locator('.testCaseData').waitFor({ state: 'detached' });
			for (const [phase, rawStatus, expected] of [
				['queued', 'WJ', 'Waiting'], ['judging', '1/21', 'Judging'], ['judging', 'Running on test 18', 'Judging'],
				['finished', 'Wrong answer on pretest 2', 'Wrong Answer'], ['finished', 'Idleness limit exceeded on test 4', 'Idleness Limit Exceeded'],
				['finished', 'Partial (42 points)', 'Partial'], ['finished', 'AC', 'Accepted'], ['unknown', 'NEW SITE STATUS', 'NEW SITE STATUS']
			]) {
				Object.assign(state.snapshot, { phase, rawStatus }); state.tracking = phase === 'queued' || phase === 'judging';
				await updateAcmState();
				try { await page.waitForFunction(value => document.querySelector('.record-verdict')?.textContent === value, expected, { timeout: 5000 }); }
				catch (error) { throw new Error(`${problem.site} ${rawStatus}: expected ${expected}, received ${await page.locator('.record-verdict').textContent()}`, { cause: error }); }
				assert.equal(await page.getByRole('button', { name: localLabels.continueQuery, exact: true }).count(), 0, 'every phase omits the page query action');
				const detailText = await page.locator('.record-verdict').evaluate(element => [element.textContent, element.getAttribute('title'), ...Array.from(element.querySelectorAll('[aria-label]'), child => child.getAttribute('aria-label'))].join(' '));
				assert.doesNotMatch(detailText, /test\s*\d|pretest|1\s*\/\s*21|42|points/i, 'no testcase or score details in visible, hover or accessible verdict');
				assert.equal(await page.locator('.record-verdict .spinner').count(), state.tracking ? 1 : 0);
			}
			state.tracking = false; state.message = 'Continue querying; no code will be resent.';
			await updateAcmState(); await page.locator('.notice').waitFor();
			assert.equal(await page.getByRole('button', { name: localLabels.continueQuery }).count(), 0);
			assert.equal(await page.locator('.spinner').count(), 0);
			state.message = undefined; state.snapshot.phase = 'finished'; state.snapshot.rawStatus = 'AC';
			await updateAcmState(); await page.waitForFunction(() => document.querySelector('.record-verdict')?.textContent === 'Accepted');
			await page.setViewportSize({ width: 520, height: 650 });
			await page.addStyleTag({ content: 'body { background:#252931;--vscode-editor-background:#252931;--vscode-editor-foreground:#bbb;--vscode-foreground:#bbb;--vscode-font-size:14px;--vscode-font-family:Segoe UI,sans-serif;--vscode-textLink-foreground:#4daafc; }' });
			await page.screenshot({ path: path.join(output, 'acm-record-' + problem.site + (localLabels === labels ? '-zh' : '-en') + '.png'), fullPage: true });
			if (problem.site === 'lanqiao') {
				const report = state.snapshot.groups;
				state.record = undefined; state.snapshot = undefined; state.tracking = true;
				state.submission = { problem, phase: 'sending', language: 'C++17', codeLength: '128 B', groups: report };
				await updateAcmState(); await page.waitForFunction(value => document.querySelector('.record-verdict')?.textContent === value, localLabels.submitting);
				assert.equal(await page.locator('.testcase, .testCaseData, hr').count(), 0, 'an early Lanqiao report remains hidden before its official ID');
				assert.equal(await page.locator('.record-verdict .spinner').count(), 1);
				state.record = record; state.submission.phase = 'confirming';
				await updateAcmState(); await page.locator('h1 a').waitFor();
				assert.equal(await page.locator('.testCaseData').count(), 0, 'receipt adoption preserves ACM mode');
			}
		}
	}
	// A recreated Webview can start with an old HTML snapshot, before the host's ready reply.
	state = { kind: 'problem', labels, sourceName: 'a.cpp', acmMode: true, problem: { ref: acmProblems[0], title: 'Recreated', bodies: [], limits: [], samples: [], difficulty: { label: 'Private difficulty' }, tags: [{ label: 'Private tag' }], interactive: false } };
	bootstrapState = { ...state, acmMode: false }; deferReady = true;
	await page.goto(url); await page.waitForFunction(() => window.__readyRequested === true);
	assert.equal(await page.locator('.problem-difficulty, .problem-tags').count(), 0, 'stale initial HTML cannot flash metadata before current mode arrives');
	await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state: window.__hostState__ } })));
	await page.locator('h1').waitFor(); assert.equal(await page.locator('.problem-difficulty, .problem-tags').count(), 0);
	bootstrapState = undefined; deferReady = false;
	for (const problem of [
		{ site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' },
		{ site: 'atcoder', nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' },
		{ site: 'codeforces', nativeId: '4/A', url: 'https://codeforces.com/contest/4/problem/A' },
		{ site: 'nowcoder', nativeId: 'problem/18204', url: 'https://ac.nowcoder.com/acm/problem/18204' }
	]) {
		state = { kind: 'problem', sourceName: 'a.cpp', labels, problem: { ref: problem, title: 'Navigation', bodies: [{ locale: 'en', sections: [{ format: 'html', content: '<a href="https://example.org/reference"><span>Nested reference</span></a>' }, { format: 'markdown', content: '<iframe src="https://example.org/embedded"></iframe>' }] }], limits: [], samples: [], interactive: false } };
		await page.goto(url); await page.getByRole('link', { name: 'Nested reference' }).waitFor();
		const title = page.locator('h1 a');
		for (const options of [undefined, { modifiers: ['Control'] }, { modifiers: ['Meta'] }, 'keyboard']) { await expectInternalLink(title, problem.url, options); }
		await expectInternalLink(page.getByRole('link', { name: 'Nested reference' }).locator('span'), 'https://example.org/reference');
		await expectInternalLink(page.locator('a[href="https://example.org/embedded"]'), 'https://example.org/embedded');
		await page.evaluate(() => {
			window.__messages = []; window.__defaultLinkOpens = [];
			const invalid = document.createElement('a'); invalid.href = 'command:workbench.action.openSettings'; invalid.textContent = 'Invalid navigation'; document.getElementById('app').append(invalid);
		});
		await page.getByRole('link', { name: 'Invalid navigation', exact: true }).click();
		assert.deepEqual(await page.evaluate(() => [window.__messages, window.__defaultLinkOpens]), [[], []], 'invalid links are blocked without creating a pending host request');
		await page.evaluate(() => { window.__messages = []; window.__defaultLinkOpens = []; });
		await title.click({ button: 'middle' });
		assert.deepEqual(await page.evaluate(() => [window.__messages, window.__defaultLinkOpens]), [[], []], 'middle click keeps the existing no-navigation behavior');
		await title.click({ button: 'right' });
		assert.deepEqual(await page.evaluate(() => [window.__messages, window.__defaultLinkOpens]), [[], []], 'opening a context menu does not navigate');
		const record = { problem, id: '55', url: problem.site === 'luogu' ? 'https://www.luogu.com.cn/record/55' : problem.site === 'atcoder' ? 'https://atcoder.jp/contests/abc086/submissions/55' : problem.site === 'codeforces' ? 'https://codeforces.com/contest/4/submission/55' : 'https://ac.nowcoder.com/acm/contest/view-submission?submissionId=55' };
		state = { kind: 'record', sourceName: 'a.cpp', labels, record, tracking: false, snapshot: { ref: record, phase: 'finished', rawStatus: 'CE', sourceVerification: 'matched', source: 'int main(){}', compileSucceeded: false, compileMessage: 'diagnostic\n'.repeat(80) } };
		await page.goto(url); await page.locator('.record-info').waitFor();
		await expectInternalLink(page.locator('h1 a'), record.url);
		await expectInternalLink(page.locator('.problemNameWithDifficulty'), problem.url);
		await page.setViewportSize({ width: 700, height: 240 });
		await page.locator('.record-info').evaluate(element => { element.style.marginTop = '400px'; });
		const source = page.getByRole('link', { name: labels.viewSource });
		await source.scrollIntoViewIfNeeded();
		const position = await page.evaluate(() => scrollY);
		assert.ok(position > 0, 'source link fixture starts below the top');
		await page.evaluate(() => { window.__messages = []; window.__defaultLinkOpens = []; });
		await source.click();
		assert.equal(await page.evaluate(() => scrollY), position, 'viewing source does not add a scroll-to-top action');
		assert.deepEqual(await page.evaluate(() => window.__messages.map(value => value.data)), [{ action: 'viewSource' }]);
		assert.deepEqual(await page.evaluate(() => window.__defaultLinkOpens), []);
		await page.setViewportSize({ width: 700, height: 700 });
	}
	const cfProblem = { site: 'codeforces', nativeId: '4/A', url: 'https://codeforces.com/contest/4/problem/A' };
	const cfRecord = { problem: cfProblem, id: '55', url: 'https://codeforces.com/contest/4/submission/55' };
	for (const text of [labels, englishLabels]) {
		assert.equal(text.copyFailed, text === labels ? '复制失败，请选择文本后手动复制。' : 'Copy failed. Select the text and copy it manually.');
		for (const record of [
			{ problem: { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, id: '55', url: 'https://www.luogu.com.cn/record/55' },
			{ problem: { site: 'atcoder', nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' }, id: '55', url: 'https://atcoder.jp/contests/abc086/submissions/55' },
			cfRecord,
			{ problem: { site: 'nowcoder', nativeId: 'problem/18204', url: 'https://ac.nowcoder.com/acm/problem/18204' }, id: '55', url: 'https://ac.nowcoder.com/acm/contest/view-submission?submissionId=55' }
		]) {
			state = { kind: 'record', labels: text, sourceName: 'solution.cpp', record, tracking: false, message: 'Read failed' };
			await page.goto(url); await page.locator('.record-verdict').waitFor();
			assert.equal(await page.locator('.record-verdict').textContent(), text.resultUnavailable, 'a stopped initial read never claims it is still running');
			assert.equal(await page.locator('.spinner').count(), 0);
			assert.equal(await page.getByRole('button', { name: text.continueQuery, exact: true }).count(), 0);
			await page.screenshot({ path: path.join(output, record.problem.site + '-stopped-initial-' + (text === labels ? 'zh' : 'en') + '.png'), fullPage: true });
			state = { ...state, tracking: true, message: undefined };
			await page.goto(url); await page.locator('.record-verdict .spinner').waitFor();
			assert.equal(await page.locator('.record-verdict').textContent(), text.tracking);
			state = { ...state, tracking: false, snapshot: { ref: record, phase: 'finished', rawStatus: 'CE', compileSucceeded: false, sourceVerification: 'unavailable' } };
			await page.goto(url); await page.locator('.record-verdict').waitFor();
			assert.equal(await page.locator('.record-verdict').textContent(), 'Compile Error');
			assert.equal(await page.getByText(text.compileUnavailable, { exact: true }).count(), 1, 'all sites explain explicitly missing failed compilation output');
			await page.screenshot({ path: path.join(output, record.problem.site + '-missing-compiler-' + (text === labels ? 'zh' : 'en') + '.png'), fullPage: true });
			assert.equal(await page.locator('h1').textContent(), (record.problem.site === 'luogu' ? 'R' : '#') + '55 ' + (text === labels ? '记录详情' : 'Submission Details'));
			for (const compileSucceeded of [true, undefined]) {
				state.snapshot = { ...state.snapshot, rawStatus: 'Unknown', compileSucceeded };
				await page.goto(url); await page.locator('.record-verdict').waitFor();
				assert.equal(await page.getByText(text.compileUnavailable, { exact: true }).count(), 0, 'missing compile status is not fabricated as a failed compilation');
			}
			state.snapshot = { ...state.snapshot, rawStatus: 'CE', compileSucceeded: false, compileMessage: '<literal compiler diagnostic>\n  ^\n' };
			await page.goto(url); await page.locator('pre').waitFor();
			assert.equal(await page.locator('pre code').textContent(), state.snapshot.compileMessage);
			await page.evaluate(() => { window.__failCopy = true; });
			await page.locator('pre').hover(); await page.locator('pre').getByRole('button', { name: text.copy, exact: true }).click();
			assert.equal(await page.getByRole('alert').textContent(), text.copyFailed);
			await page.screenshot({ path: path.join(output, record.problem.site + '-recovery-copy-' + (text === labels ? 'zh' : 'en') + '.png'), fullPage: true });
		}
	}
	for (const [phase, rawStatus, name, color] of [
		['queued', 'In queue', 'Waiting', 'rgb(52, 152, 219)'],
		['judging', 'Running on test 18', 'Judging', 'rgb(52, 152, 219)'],
		['judging', 'Running on pretest 2', 'Judging', 'rgb(52, 152, 219)'],
		['finished', 'Compilation error', 'Compile Error', 'rgb(250, 219, 20)'],
		['finished', 'Accepted', 'Accepted', 'rgb(82, 196, 26)'],
		['finished', 'Wrong answer on test 2', 'Wrong Answer', 'rgb(251, 99, 64)'],
		['finished', 'Time limit exceeded on test 5', 'Time Limit Exceeded', 'rgb(140, 158, 255)'],
		['unknown', 'NEW CF STATUS', 'NEW CF STATUS', 'rgb(127, 127, 127)']
	]) {
		state = { kind: 'record', labels, record: cfRecord, tracking: phase === 'queued' || phase === 'judging', snapshot: { ref: cfRecord, phase, rawStatus, problemTitle: 'Watermelon', submittedAt: '2026-11-18T09:54:00Z', owner: 'fixture_user', language: 'C++23 (GCC 14-64, msys2)', sourceVerification: 'matched', ...(rawStatus === 'Compilation error' ? { compileSucceeded: false, compileMessage: '<literal diagnostic>\n  ^\n' } : {}) } };
		for (const [width, background, foreground] of [[420, '#fff', '#222'], [700, '#252931', '#bbb']]) {
			await page.setViewportSize({ width, height: 700 }); await page.goto(url); await page.locator('.record-verdict').waitFor();
			await page.addStyleTag({ content: `body { --vscode-editor-background:${background};--vscode-editor-foreground:${foreground};--vscode-font-size:14px;--vscode-font-family:Segoe UI,sans-serif; }` });
			assert.ok((await page.locator('.record-verdict').textContent()).startsWith(name), 'CF shares the full common verdict name');
			assert.equal(await page.locator('.record-verdict').evaluate(element => getComputedStyle(element).color), color, 'CF shares the common verdict color');
			assert.equal(await page.locator('.record-verdict .spinner').count(), state.tracking ? 1 : 0);
			if (rawStatus.startsWith('Running')) {
				assert.equal(await page.locator('.record-progress').textContent(), rawStatus, 'preserve exact CF progress without a fabricated total');
				assert.notEqual(await page.locator('.record-progress').evaluate(element => getComputedStyle(element).color), color, 'native progress is secondary to the common verdict');
				assert.equal(await page.locator('.record-progress').evaluate(element => getComputedStyle(element).fontWeight), '400');
			}
			if (phase === 'finished') { assert.equal(await page.locator('.record-progress').count(), 0, 'terminal verdict details belong in the tooltip'); }
			assert.ok((await page.locator('.record-verdict').getAttribute('title')).includes(rawStatus), 'keep the original CF verdict in the tooltip');
			assert.equal(await page.locator('.testcase').count(), rawStatus.startsWith('Running') ? 1 : 0, 'only the current reported test gets a pending card; no fabricated total or CE cases');
			if (rawStatus.startsWith('Running')) {
				assert.equal(await page.locator('.testcase > div:first-child > div:first-child').textContent(), rawStatus.endsWith('18') ? '#18' : '#2');
				assert.equal(await page.locator('.testcase .spinner').count(), 1);
				assert.equal(await page.locator('.testcase > div:first-child').evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(52, 152, 219)');
			}
			assert.equal(await page.getByText(labels.score, { exact: true }).count(), 0, 'no invented CF score');
			assert.equal(await page.getByText(labels.owner, { exact: true }).count(), 0, 'CF omits the owner row');
			if (state.snapshot.compileMessage) { assert.equal(await page.locator('pre code').textContent(), state.snapshot.compileMessage); }
			await page.screenshot({ path: path.join(output, `codeforces-${rawStatus.toLowerCase().replace(/\s+/g, '-')}-${width}.png`), fullPage: true });
		}
	}
	state = { kind: 'record', labels, record: cfRecord, tracking: true, snapshot: { ref: cfRecord, phase: 'judging', rawStatus: 'Running on test 18', sourceVerification: 'matched', groups: [{ name: 'Test Cases', rows: [['1', 'OK', '31 ms', '4 KiB'], ['2', 'OK', '15 ms', '12 KiB']] }] } };
	await page.goto(url); await page.locator('.testcase').first().waitFor();
	assert.equal(await page.locator('.testcase').count(), 3, 'keep real results and add only the current test');
	assert.equal(await page.locator('.testcase .spinner').count(), 1);
	assert.equal(await page.locator('.testcase').last().locator(':scope > div:first-child > div:first-child').textContent(), '#18');
	await page.addStyleTag({ content: 'body { --vscode-editor-background:#252931;--vscode-editor-foreground:#bbb;--vscode-font-size:14px;--vscode-font-family:Segoe UI,sans-serif; }' });
	assert.equal(await page.locator('.testcase .spinner').evaluate(element => getComputedStyle(element).animationName), 'spin');
	await page.screenshot({ path: path.join(output, 'codeforces-pending-grid.png'), fullPage: true });
	await page.evaluate(() => { const next = structuredClone(window.__OJ_STATE__); next.tracking = false; window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state: next } })); });
	await page.locator('.testcase .spinner').waitFor({ state: 'detached' });
	assert.equal(await page.locator('.testcase').count(), 3, 'stopped tracking retains last known progress');
	state.snapshot.groups[0].rows.push(['18', 'OK', '937 ms', '16 KiB']);
	await page.goto(url); await page.locator('.testcase').first().waitFor();
	assert.equal(await page.locator('.testcase').count(), 3, 'a real result for the running index takes precedence without duplication');
	assert.equal(await page.locator('.testcase .spinner').count(), 0);
	for (const rawStatus of ['Running on test 0', 'Running on test 1025', 'Running on test 99999999999999999999', 'Compiling']) {
		state.snapshot = { ref: cfRecord, phase: 'judging', rawStatus, sourceVerification: 'matched' };
		await page.goto(url); await page.locator('.record-verdict').waitFor();
		assert.equal(await page.locator('.testcase').count(), 0, 'unknown or out-of-range progress never creates a grid');
	}
	state = { kind: 'record', labels, record: cfRecord, tracking: false, snapshot: { ref: cfRecord, phase: 'finished', rawStatus: 'Accepted', problemTitle: 'Watermelon', submittedAt: '2026-11-18T09:54:00Z', language: 'C++23 (GCC 14-64, msys2)', time: '31 ms', memory: '20480 B', sourceVerification: 'matched', groups: [{ name: 'Test Cases', rows: [['1', 'OK', '31 ms', '20480 B', 'private input', 'private output', 'private answer', 'private checker'], ['2', 'OK', '15 ms', '12 KiB'], ['3', 'OK', '0 ms', '0 KiB'], ['4', 'OK', '15 ms', '8 KiB']] }] } };
	for (const [width, background, foreground] of [[420, '#fff', '#222'], [700, '#252931', '#bbb']]) {
		await page.setViewportSize({ width, height: 800 }); await page.goto(url); await page.locator('.testcase').first().waitFor();
		await page.addStyleTag({ content: `body { --vscode-editor-background:${background};--vscode-editor-foreground:${foreground};--vscode-font-size:14px;--vscode-font-family:Segoe UI,sans-serif; }` });
		assert.equal(await page.locator('.record-info').getByRole('link').textContent(), '4/A Watermelon');
		assert.equal(await page.locator('.record-info > div').filter({ has: page.getByText(labels.resources, { exact: true }) }).locator('span').last().textContent(), '31ms / 20.00KiB', 'peak testcase memory renders with the common Luogu units');
		assert.equal(await page.locator('.testCaseData h3').count(), 0, 'a single default group does not repeat the testcase heading');
		for (const card of await page.locator('.testcase').all()) {
			assert.equal(await card.locator(':scope > div:first-child > div:nth-child(2)').textContent(), 'AC');
			assert.equal(await card.locator(':scope > div:first-child').evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(82, 196, 26)');
			assert.equal(await card.getAttribute('title'), null, 'use a single concise tooltip');
		}
		await page.locator('.testcase').first().hover();
		await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.testcase > div:nth-child(2)')).opacity) >= 0.79);
		assert.equal(await page.locator('.testcase').first().locator(':scope > div:nth-child(2)').textContent(), 'Accepted');
		assert.ok(!(await page.locator('.testCaseData').textContent()).includes('private'), 'test bodies never reach the rendered hover');
		await page.screenshot({ path: path.join(output, `codeforces-testcases-${width}.png`), fullPage: true });
	}
	for (const [rawStatus, status, color] of [['WRONG_ANSWER', 'WA', 'rgb(251, 99, 64)'], ['TIME_LIMIT_EXCEEDED', 'TLE', 'rgb(0, 18, 119)'], ['UNRECOGNIZED_NATIVE_STATUS', 'UNRECOGNIZED_NATIVE_STATUS', 'rgb(127, 127, 127)']]) {
		state.snapshot.groups[0].rows = [['1', rawStatus, '15 ms', '12 KiB', 'private input', 'private output', 'private answer', 'private checker', 'Exit with code -1']];
		await page.goto(url); await page.locator('.testcase').waitFor();
		assert.equal(await page.locator('.testcase > div:first-child > div:nth-child(2)').textContent(), status);
		assert.equal(await page.locator('.testcase > div:first-child').evaluate(element => getComputedStyle(element).backgroundColor), color);
		assert.ok(!(await page.locator('.testcase').textContent()).includes('private'));
		assert.ok((await page.locator('.testcase > div:nth-child(2)').textContent()).includes('Exit with code -1'));
	}
	for (const [time, memory, expected] of [[undefined, undefined, undefined], ['937 ms', undefined, '937ms'], [undefined, '16 KiB', '16.00KiB'], ['0 ms', '0 KB', '0ms / 0KB']]) {
		state.snapshot.time = time; state.snapshot.memory = memory;
		await page.goto(url); await page.locator('.record-verdict').waitFor();
		const row = page.locator('.record-info > div').filter({ has: page.getByText(labels.resources, { exact: true }) });
		assert.equal(await row.count(), expected === undefined ? 0 : 1);
		if (expected !== undefined) { assert.equal(await row.locator('span').last().textContent(), expected); }
	}
	state.snapshot.groups = [{ name: 'Subtask #1', rows: [['1', 'OK', '1 ms', '0 KiB']] }];
	await page.goto(url); await page.locator('.testCaseData h3').waitFor();
	assert.equal(await page.locator('.testCaseData h3').textContent(), 'Subtask #1', 'meaningful group names remain visible');
	// Deliberately keep Chinese status labels in the fixture: judging terminology must stay English.
	for (const site of ['luogu', 'atcoder', 'nowcoder', 'codeforces']) {
		const record = { ...cfRecord, problem: { ...cfProblem, site } };
		for (const [status, expected] of [['AC', 'Accepted'], ['WA', 'Wrong Answer'], ['CE', 'Compile Error'], ['TLE', 'Time Limit Exceeded'], ['MLE', 'Memory Limit Exceeded'], ['RE', 'Runtime Error'], ['OLE', 'Output Limit Exceeded'], ['QLE', 'Query Limit Exceeded'], ['IE', 'Internal Error'], ['PE', 'Presentation Error'], ['WJ', 'Waiting'], ['WR', 'Judging'], ['Compiling', 'Compiling'], ['Floating Point Exception', 'Floating Point Exception'], ['Segmentation Fault', 'Segmentation Fault'], ['Code Length Exceeded', 'Code Length Exceeded'], ['Nonzero Exit Code', 'Nonzero Exit Code']]) {
			state = { kind: 'record', labels, record, tracking: false, snapshot: { ref: record, phase: 'finished', rawStatus: status, sourceVerification: 'unavailable', groups: [{ name: 'Test Cases', rows: [['1', status, '15 ms', '20480 B']] }] } };
			await page.goto(url); await page.locator('.testcase').waitFor();
			assert.equal(await page.locator('.record-verdict').getAttribute('title'), site === 'codeforces' && status !== expected ? expected + ' · ' + status : expected, `${site} ${status} record explanation stays English while preserving the CF native verdict`);
			assert.equal(await page.locator('.testcase > div:nth-child(2)').textContent(), expected, `${site} ${status} testcase fallback stays English`);
		}
		state.snapshot.rawStatus = 'AC';
		state.snapshot.groups[0].rows = [['1', site === 'codeforces' ? 'OK' : 'AC', '15 ms', '20480 B', ...(site === 'codeforces' ? ['private input'] : ['ok accepted', 'Score: 10', 'Received signal 9']), 'Exit with code 0']];
		await page.goto(url); await page.locator('.testcase').waitFor();
		await page.addStyleTag({ content: 'body { --vscode-editor-background:#252931;--vscode-editor-foreground:#bbb;--vscode-font-size:14px;--vscode-font-family:Segoe UI,sans-serif; }' });
		const hover = await page.locator('.testcase > div:nth-child(2)').textContent();
		assert.equal(hover, site === 'codeforces' ? 'Accepted\nExit with code 0' : 'ok accepted\nScore: 10\nReceived signal 9\nExit with code 0', 'retain actual English judge details without translating or fabricating them');
		assert.ok((await page.locator('.testcase > div:first-child').textContent()).includes('20.00KiB'), 'byte resources use the shared Luogu display formatter');
		await page.locator('.testcase').hover();
		await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.testcase > div:nth-child(2)')).opacity) >= 0.79);
		await page.screenshot({ path: path.join(output, `${site}-english-hover.png`), fullPage: true });
	}
	await page.route('https://example.org/**', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="30"><rect width="100" height="30" fill="#507cab"/></svg>' }));
	await page.route('https://www.nowcoder.com/equation?**', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="24"><text y="18">a+b</text></svg>' }));
	for (const [site, ref, cppLabel, cLabel] of [
		['luogu', { site: 'luogu', nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' }, 'C++20 (GCC) (O2)', 'C17 (GCC) (O2)'],
		['atcoder', { site: 'atcoder', nativeId: 'abc484/abc484_c', url: 'https://atcoder.jp/contests/abc484/tasks/abc484_c' }, 'C++23 (GCC 15.2.0)', 'C23 (GCC 14.2.0)'],
		['codeforces', cfProblem, 'GNU G++23 14.2 (64 bit, msys2)', 'GNU GCC C17 7.3.0'],
		['nowcoder', { site: 'nowcoder', nativeId: 'problem/18204', url: 'https://ac.nowcoder.com/acm/problem/18204' }, 'C++(g++ 13)', 'C(gcc 10)'],
		['lanqiao', { site: 'lanqiao', nativeId: '254', url: 'https://www.lanqiao.cn/problems/254/learning/' }, 'C++（g++17）', 'C（gcc8.3.0）']
	]) {
		for (const family of ['cpp', 'c']) {
			const languages = [{ id: 'cpp', label: cppLabel, family: 'cpp' }, { id: 'c', label: cLabel, family: 'c' }].filter(option => option.family === family);
			const selected = defaultLanguage(languages, family, site);
			state = { kind: 'problem', labels, sourceName: 'solution.' + family, languages, languageId: selected.id, problem: { ref, title: 'Compiler selection', limits: [], bodies: [{ locale: 'en', sections: [{ format: 'html', content: '<p>Statement</p>' }] }], samples: [], interactive: false } };
			for (const width of [420, 700]) {
				await page.setViewportSize({ width, height: 500 }); await page.goto(url); await page.locator('article').waitFor();
				await page.addStyleTag({ content: 'body { --vscode-font-size:16px;--vscode-font-family:Segoe UI,sans-serif;--vscode-editor-background:#252931;--vscode-editor-foreground:#bbb;--vscode-button-background:#4b83ff;--vscode-button-foreground:white; }' });
				const compiler = page.getByRole('combobox', { name: englishLabels.submissionLanguage, exact: true });
				assert.equal(await compiler.inputValue(), selected.id);
				assert.equal(await compiler.locator('option:checked').textContent(), selected.label);
				assert.equal(await compiler.getAttribute('title'), selected.label, 'the complete official label remains available in a narrow pane');
				assert.equal(await compiler.locator('option').count(), 1, 'only the bound source language family is shown');
				await page.screenshot({ path: path.join(output, `${site}-compiler-${family}-${width}.png`) });
			}
		}
	}
	for (const site of ['atcoder', 'codeforces']) {
		state.problem.ref = site === 'codeforces' ? cfProblem : { site, nativeId: 'abc484/abc484_c', url: 'https://atcoder.jp/contests/abc484/tasks/abc484_c' };
		state.languages = []; state.languageId = undefined; state.languagesLoading = true;
		await page.goto(url); await page.locator('article').waitFor();
		const compiler = page.getByRole('combobox', { name: englishLabels.submissionLanguage, exact: true });
		assert.equal(await compiler.isDisabled(), true);
		assert.equal(await compiler.locator('option:checked').textContent(), englishLabels.languagesLoading);
		await page.screenshot({ path: path.join(output, `${site}-compiler-loading.png`) });
		state.languagesLoading = false;
	}
	for (const site of ['atcoder', 'codeforces', 'lanqiao']) {
		for (const family of ['c', 'cpp']) {
			state.problem.ref = site === 'lanqiao' ? { site, nativeId: '254', url: 'https://www.lanqiao.cn/problems/254/learning/' } : site === 'codeforces' ? cfProblem : { site, nativeId: 'abc484/abc484_c', url: 'https://atcoder.jp/contests/abc484/tasks/abc484_c' };
			state.languages = compilerCatalogue(site).filter(option => option.family === family);
			state.languageId = defaultLanguage(state.languages, family, site)?.id; state.usingCompilerCatalogue = true;
			for (const loading of [true, false]) {
				state.languagesLoading = loading; state.problem.languageError = loading ? undefined : 'login-required';
				await page.goto(url); await page.locator('article').waitFor();
				const compiler = page.getByRole('combobox', { name: englishLabels.submissionLanguage, exact: true });
				assert.equal(await compiler.isDisabled(), false, 'captured compilers stay selectable while loading or signed out');
				assert.ok((await compiler.getAttribute('title')).includes(englishLabels.compilerCatalogue), 'the tooltip identifies captured options and the later validation');
				assert.equal(await page.getByText(englishLabels.compilerCatalogue, { exact: true }).count(), 0, 'catalogue provenance stays in the tooltip');
				const selected = state.languages.at(-1);
				await compiler.selectOption(selected.id);
				await page.waitForFunction(id => window.__messages.some(message => message.data?.action === 'selectLanguage' && message.data.languageId === id), selected.id);
				await page.screenshot({ path: path.join(output, `${site}-compiler-catalogue-${family}-${loading ? 'loading' : 'signed-out'}.png`) });
			}
		}
	}
	state.usingCompilerCatalogue = false;
	for (const [languageError, expected] of [['unavailable', englishLabels.languagesUnavailable], ['login-required', englishLabels.languagesLoginRequired]]) {
		state.problem.languageError = languageError; state.languages = []; state.languageId = undefined;
		await page.goto(url); await page.locator('article').waitFor();
		const compiler = page.getByRole('combobox', { name: englishLabels.submissionLanguage, exact: true });
		assert.equal(await compiler.isDisabled(), true); assert.equal(await compiler.locator('option:checked').textContent(), expected);
	}
	for (const site of ['luogu', 'atcoder', 'nowcoder', 'codeforces']) {
		const ref = { site, nativeId: site === 'luogu' ? 'B2005' : site === 'atcoder' ? 'abc484/abc484_c' : site === 'codeforces' ? '2121/H' : 'problem/18204', url: site === 'codeforces' ? 'https://codeforces.com/contest/2121/problem/H' : 'https://example.org/problem' };
		state = { kind: 'problem', labels, sourceName: 'solution.cpp', languages: [{ id: 'cpp', label: 'C++23 (GCC 15.2.0) (O2)', family: 'cpp' }], languageId: 'cpp', problem: { ref, title: site === 'luogu' ? '入门测试题目' : 'A+B Problem', limits: [{ label: 'Time Limit', value: '1.00s' }, { label: 'Memory Limit', value: '128.00MiB' }], bodies: [{ locale: 'en', sections: [{ heading: '题目描述', format: 'markdown', content: '求两个整数的和。' }] }], samples: [] } };
		if (site === 'atcoder') { state.problem.title = 'Move One Card'; state.problem.bodies.push({ locale: 'zh-CN', sections: [] }); }
		if (site === 'luogu') { Object.assign(state.problem, { title: 'Character Triangle', difficulty: { label: '提高+/省选-', color: '#3498DB' }, tags: [{ label: '模拟', color: '#3498db' }] }); }
		if (site === 'codeforces') { Object.assign(state.problem, { title: 'Ice Baby', limits: [{ label: 'Time Limit', value: '2.00s' }, { label: 'Memory Limit', value: '512.00MiB' }] }); }
		for (const width of [320, 420, 480, 481, 532, 640, 700, 1000]) {
			await page.setViewportSize({ width, height: 700 }); await page.goto(url);
			await page.addStyleTag({ content: 'body { --vscode-font-size:16px;--vscode-font-family:Segoe UI,sans-serif;--vscode-editor-background:#252931;--vscode-editor-foreground:#bbb;--vscode-button-background:#4b83ff;--vscode-button-foreground:white; }' });
			await page.locator('article').waitFor();
			if (site === 'atcoder') { assert.equal(await page.locator('h1').textContent(), 'abc484_c Move One Card'); }
			if (site === 'codeforces') {
				assert.equal(await page.locator('h1').textContent(), 'H Ice Baby');
				assert.deepEqual(await page.locator('.problem-limit').allTextContents(), ['Time Limit2.00s', 'Memory Limit512.00MiB']);
			}
			if (site === 'luogu' && width > 480) {
				assert.equal(await page.locator('.problem-difficulty .tag').textContent(), 'Advanced+ / Provincial-');
				const controls = await page.locator('.submissionControls').boundingBox(), limits = await page.locator('.problem-limits').boundingBox();
				assert.ok(controls.x + controls.width <= limits.x, 'long difficulty does not overlap submission controls at ' + width);
			}
			await page.screenshot({ path: path.join(output, `${site}-compact-header-${width}.png`) });
			const titleGap = await page.locator('header').evaluate(element => {
				const title = element.querySelector('h1'), toolbar = title.nextElementSibling;
				const text = document.createRange(); text.selectNodeContents(title);
				return toolbar.getBoundingClientRect().top - text.getBoundingClientRect().bottom - parseFloat(getComputedStyle(title).marginBottom);
			});
			assert.ok(titleGap < 12, `${site} actions follow the title without waiting for the metadata height at ${width}px: gap ${titleGap}`);
			const row = await page.locator('header').evaluate(element => {
				const cph = element.querySelector('button'), submit = element.querySelector('.submissionControls button'), select = element.querySelector('.submissionControls select');
				return [cph, submit, select].map(control => { const box = control.getBoundingClientRect(); return { top: box.top, width: box.width }; });
			});
			assert.ok(row[0].top <= row[1].top && Math.abs(row[1].top - row[2].top) < 1, `${site} compiler stays beside submit when the toolbar wraps at ${width}px: ${JSON.stringify(row)}`);
			if (width >= 640 || width <= 480) { assert.ok(Math.abs(row[0].top - row[1].top) < 1, `${site} actions stay on one row when space allows`); }
			assert.ok(row[2].width >= 40, 'compiler selector retains a usable click target');
			assert.ok(row[2].width <= 225, `compiler selector stays compact instead of filling the toolbar: ${row[2].width}px`);
			assert.equal(await page.locator('.problem-limits').isVisible(), width > 480, 'metadata fits alongside the title in a third-width statement pane');
			if (width > 480) {
				assert.equal(await page.locator('.problem-limit').evaluateAll(elements => elements.every(element => [...element.children].every(child => child.getBoundingClientRect().height <= parseFloat(getComputedStyle(child).lineHeight) + 1))), true, 'limit labels and values remain on one line');
			}
			assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'compact header does not overflow');
		}
	}
	for (const site of ['luogu', 'atcoder']) {
		const ref = site === 'luogu' ? { site, nativeId: 'P1001', url: 'https://www.luogu.com.cn/problem/P1001' } : { site, nativeId: 'abc086/abc086_a', url: 'https://atcoder.jp/contests/abc086/tasks/abc086_a' };
		state = { kind: 'problem', labels, sourceName: site === 'luogu' ? 'P1001.cpp' : 'abc086_a.cpp', languages: [{ id: 'one', label: 'C++20 with O2', family: 'cpp' }, { id: 'two', label: 'C++23 with O2', family: 'cpp' }], languageId: 'one', problem: { ref, title: site === 'luogu' ? 'P1001 A+B Problem · 中文题面' : 'Product · A long title that wraps in a narrow editor', limits: [], interactive: false, bodies: [{ locale: site === 'luogu' ? 'zh-CN' : 'en', sections: [{ heading: '题目描述', format: site === 'luogu' ? 'markdown' : 'html', content: site === 'luogu' ? '求 $a+b$。\n\n$$a^2+b^2=c^2$$\n\n![figure](https://example.org/figure.png)\n\n<script data-remote>alert(1)</script><img src="/image.png" onerror="window.pwned=1"><a href="command:evil">bad</a>' : '<p>Determine whether <var>a \\times b</var> is odd.</p><img src="https://example.org/figure.png"><script data-remote>window.pwned=1</script><a href="javascript:alert(1)">bad</a>' }] }, { locale: 'zh-CN', sections: [{ format: 'html', content: '<h2>問題文</h2><p><var>a+b</var> を求めよ。</p>' }] }], samples: [{ input: ' 1  2\n\n', output: '3\n' }, { input: '', output: '' }] } };
		const pageLabels = site === 'luogu' ? labels : englishLabels;
		const snippets = [
			{ language: 'php', code: '<?php\n$input = trim(file_get_contents("php://stdin"));\necho $input;\n' },
			{ language: 'rust', code: 'use std::io;\nfn main() { let mut input = String::new(); }\n' },
			{ language: 'go', code: 'package main\nimport "fmt"\nfunc main() { fmt.Println(1) }\n' },
			{ language: 'html', code: '<div style="position:fixed">literal code</div>\n' },
			{ language: 'cpp', code: '  #include <iostream>\nint main() { const char* text = "<img src=x onerror=alert(1)>"; }\n\n' },
			{ language: '', code: '  plain pre with <literal> & whitespace\n\n' },
			{ language: 'unknown-language', code: '  literal <tag> & spaces\n\n' }
		];
		if (site === 'luogu') {
			Object.assign(state.problem, { limits: [{ label: 'Time Limit', value: '1.00s' }, { label: 'Memory Limit', value: '128.00MiB' }], difficulty: { label: '入门', color: '#FE4C61' }, tags: [{ label: '模拟', color: '#3498db' }] });
		}
		const escape = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
		const section = state.problem.bodies[0].sections[0];
		if (site === 'luogu') { section.content += '\n\n$\\color{red}{x} + \\boxed{x} + \\sqrt[3]{x}$\n\n$\\rule{2em}{1em}$'; }
		if (site === 'luogu') { section.content += '\n\n<div class="hostile-overlay" style="position:fixed;inset:0;z-index:2147483647;background:white">FAKE CONTROLS</div>'; }
		if (site === 'luogu') { section.content += '\r\n\r\n<span class="hostile-duplicate" style="color:red" STYLE="position:fixed;inset:0">duplicate styles</span>'; }
		if (site === 'luogu') { section.content += '\n\nLiteral dollar: \\$5. Math: $a+b$\n\n$$\n\\begin{aligned}\na &= b\\\\\n\nc &= d\n\\end{aligned}\n$$\n\n| Group | Value |\n| --- | --- |\n| n | 100 |\n| ^ | 200 |\n| n,m | < |\n\n:::warning[Important]{open}\nRequired warning\n:::\n\n::anti-ai[]'; }
		section.content += snippets.map(({ language, code }) => site === 'luogu' ? '\n\n```' + language + '\n' + code + '```\n' : language ? '<pre><code class="language-' + language + '">' + escape(code) + '</code></pre>' : '<pre>' + escape(code) + '</pre>').join('');
		if (site === 'atcoder') {
			section.content += '<p><a href="#a%2520b">Cross-section notes</a></p>';
			state.problem.bodies[0].sections.push({ kind: 'notes', format: 'html', content: '<h3 id="a%20b" class="section-target">Cross-section target</h3>' });
		}
		await page.goto(url); await page.locator('article').first().waitFor(); await page.locator('article pre').first().waitFor();
		if (site === 'atcoder') {
			await page.locator('.section-target').waitFor();
			await page.evaluate(() => { window.__scrolledTarget = undefined; window.__messages = []; window.__defaultLinkOpens = []; });
			await page.getByRole('link', { name: 'Cross-section notes', exact: true }).click();
			assert.equal(await page.evaluate(() => document.getElementById(window.__scrolledTarget)?.className), 'section-target', 'the actual Webview fragment bridge scrolls to the target across HTML sections');
			assert.deepEqual(await page.evaluate(() => [window.__messages, window.__defaultLinkOpens]), [[], []], 'fragment navigation stays within the statement');
		}
		if (site === 'luogu') {
			assert.equal(await page.locator('.hostile-overlay').evaluate(element => getComputedStyle(element).position), 'static', 'author styles cannot cover application controls');
			assert.equal(await page.locator('.hostile-duplicate').evaluate(element => getComputedStyle(element).position), 'static', 'duplicate raw attributes remain inert');
			assert.ok(await page.locator('.katex [style*="border-style"]').count() > 0, 'boxed math retains generated borders');
			assert.ok(await page.locator('.katex [style*="color:red"]').count() > 0, 'named math colors survive');
			assert.equal(await page.locator('.katex-error').count(), 0, 'literal escaped dollars and multiline formulas must render');
			assert.ok(await page.locator('td[rowspan],td[colspan]').count() >= 2, 'Luogu merged table semantics');
			assert.ok(await page.locator('details.md-block').count() > 0, 'native callout presentation');
			assert.ok(!(await page.locator('article').allTextContents()).join('').includes(':anti-ai'));
		}
		for (const { language, code } of snippets) {
			const block = page.locator('article pre > code').nth(snippets.findIndex(value => value.language === language));
			await block.waitFor({ timeout: 3000 }); const copiedCode = code; assert.equal(await block.textContent(), copiedCode);
			if (language && language !== 'unknown-language') { await block.locator('.code-line > span[style]').first().waitFor({ timeout: 10000 }); }
			const pre = block.locator('..');
			if (language === 'php') {
				await pre.evaluate(element => {
					const before = document.createElement('button'); before.id = 'before-copy'; before.textContent = 'Before';
					const after = document.createElement('button'); after.id = 'after-copy'; after.textContent = 'After';
					element.before(before); element.after(after);
				});
				await page.mouse.move(0, 0); await page.locator('#before-copy').focus(); await page.keyboard.press('Tab');
				assert.equal(await pre.locator('button').evaluate(button => document.activeElement === button), true, 'keyboard users can reach copy without a prior mouse hover');
				assert.equal(await pre.locator('.copyButton').evaluate(element => getComputedStyle(element).opacity), '1');
				await page.keyboard.press('Enter'); assert.equal(await page.evaluate(() => window.__copied), code);
				await page.locator('#after-copy').focus();
				await page.locator('#before-copy, #after-copy').evaluateAll(elements => elements.forEach(element => element.remove()));
			}
			await pre.hover();
			assert.equal(await pre.locator('.copyButton').evaluate(element => getComputedStyle(element).position), 'absolute', 'copy control belongs at the code block corner');
			const copy = pre.getByRole('button', { name: pageLabels.copy, exact: true });
			assert.equal(await copy.textContent(), '', 'copy controls show the icon without a text label');
			assert.equal(await copy.locator('svg[aria-hidden="true"]').count(), 1);
			const bounds = await copy.evaluate(button => {
				const control = button.getBoundingClientRect(), pre = button.closest('pre').getBoundingClientRect();
				return { width: control.width, height: control.height, right: pre.right - control.right, top: control.top - pre.top };
			});
			assert.deepEqual({ width: bounds.width, height: bounds.height }, { width: 28, height: 28 });
			assert.ok(Math.abs(bounds.right) <= 2 && Math.abs(bounds.top) <= 2, 'copy icon stays in the top-right corner');
			await copy.click(); assert.equal(await page.evaluate(() => window.__copied), copiedCode, 'copy exact uncolored displayed code');
		}
		await page.locator('.sample-grid pre').first().hover();
		const sampleCopy = page.locator('.sample-grid pre').first().locator('button');
		assert.equal(await sampleCopy.getAttribute('aria-label'), pageLabels.copy);
		assert.equal(await sampleCopy.textContent(), '', 'samples use the same icon-only control');
		assert.equal(await sampleCopy.locator('svg[aria-hidden="true"]').count(), 1);
		assert.equal(await sampleCopy.evaluate(button => button.getBoundingClientRect().width), 28);
		await page.locator('.sample-grid pre').first().getByRole('button', { name: pageLabels.copy, exact: true }).click();
		assert.equal(await page.evaluate(() => window.__copied), ' 1  2\n\n');
		await page.evaluate(() => { window.__failCopy = true; });
		await sampleCopy.click();
		await page.locator('.sample-grid pre').first().getByRole('alert').waitFor({ timeout: 1500 });
		assert.equal(await page.locator('.sample-grid pre').first().getByRole('alert').textContent(), pageLabels.copyFailed, 'sample clipboard failures are visible');
		assert.equal(await sampleCopy.getAttribute('title'), pageLabels.copy, 'failed copy clears a preceding success indication');
		await page.evaluate(() => { window.__failCopy = false; });
		await sampleCopy.click();
		assert.equal(await page.locator('.sample-grid pre').first().getByRole('alert').count(), 0, 'successful retry clears the failure');
		assert.equal(await sampleCopy.getAttribute('title'), pageLabels.copied);
		const themeColors = [];
		assert.equal(await page.locator('script[data-remote], [onerror], a[href^="command:"], a[href^="javascript:"]').count(), 0);
		assert.equal(await page.evaluate(() => window.pwned), undefined);
		assert.ok(await page.locator('.katex').count() > 0);
		if (site === 'luogu') { assert.ok(await page.locator('.katex [style]').count() > 0, 'trusted math positioning must survive sanitization'); }
		assert.equal(await page.locator('.sample-grid code').first().textContent(), ' 1  2\n\n');
		assert.equal(await page.getByRole('button', { name: '查看结果', exact: true }).count(), 0);
		assert.equal(await page.getByRole('button', { name: '打开原题', exact: true }).count(), 0);
		assert.ok(await page.getByRole('button', { name: pageLabels.submit + ' ' + state.sourceName, exact: true }).count() === 1);
		assert.equal(await page.getByRole('button', { name: pageLabels.importCph }).locator('svg').count(), 1);
		assert.equal(await page.getByRole('button', { name: pageLabels.submit + ' ' + state.sourceName, exact: true }).locator('svg').count(), 1);
		assert.equal(await page.getByRole('button', { name: pageLabels.importCph }).textContent(), '', 'CPH is an icon with an accessible name');
		assert.equal(await page.getByRole('button', { name: pageLabels.submit + ' ' + state.sourceName, exact: true }).textContent(), '', 'submission keeps the source name in its tooltip, not a text button');
		await page.addStyleTag({ content: 'body { --vscode-font-size:16px; }' });
		assert.equal(await page.locator('header h1').evaluate(element => getComputedStyle(element).fontSize), '32px', 'upstream h1 tracks the configured body font');
		for (const width of [260, 320, 420, 532]) {
			await page.setViewportSize({ width, height: 900 });
			const controls = await page.locator('.submissionControls').evaluate(element => {
				const button = element.querySelector('button'), select = element.querySelector('select');
				return { buttonHeight: button.getBoundingClientRect().height, selectHeight: select.getBoundingClientRect().height, fontSize: parseFloat(getComputedStyle(button).fontSize) };
			});
			assert.ok(controls.buttonHeight <= controls.fontSize * 2.5, `submission button remains a single line at ${width}px`);
			assert.ok(controls.selectHeight <= controls.fontSize * 2.5, `language selector does not stretch at ${width}px`);
			assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no viewport overflow at ${width}px`);
		}
		await page.setViewportSize({ width: 1000, height: 900 });
		if (site === 'luogu') {
			assert.equal(await page.locator('.problem-difficulty .tag').textContent(), '入门');
			assert.equal(await page.locator('.problem-difficulty .tag').evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(254, 76, 97)');
			await page.locator('.problem-tags').hover();
			await page.locator('.problem-tags .tag').waitFor({ state: 'visible' });
			await page.waitForTimeout(550);
			assert.equal(await page.locator('.problem-tag-list').evaluate(element => getComputedStyle(element).opacity), '1', 'upstream tags open on hover');
			assert.equal(await page.locator('.problem-tags .tag').textContent(), '模拟');
			await page.mouse.move(0, 0);
			await page.locator('.problem-tags').focus();
			await page.waitForTimeout(550);
			assert.equal(await page.locator('.problem-tag-list').evaluate(element => getComputedStyle(element).opacity), '1', 'keyboard focus can open tags');
			await page.locator('.problem-tags').evaluate(element => element.blur());
		} else { assert.equal(await page.locator('.problem-difficulty, .problem-tags').count(), 0); }
		if (site === 'atcoder') {
			await page.evaluate(() => { const next = structuredClone(window.__OJ_STATE__); next.languageId = undefined; window.__OJ_STATE__ = next; window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state: next } })); });
			await page.getByRole('combobox', { name: pageLabels.submissionLanguage, exact: true }).locator('option[value=""]').waitFor({ state: 'attached' });
			assert.equal(await page.getByRole('combobox', { name: pageLabels.submissionLanguage, exact: true }).inputValue(), '', 'an unavailable explicit preference is represented by an empty selection');
		}
		const compilerControl = page.getByRole('combobox', { name: pageLabels.submissionLanguage, exact: true });
		const submitControl = page.getByRole('button', { name: pageLabels.submit + ' ' + state.sourceName, exact: true });
		await page.evaluate(() => { window.__holdCompiler = true; });
		await compilerControl.selectOption('two');
		assert.deepEqual(await page.evaluate(() => window.__heldCompiler.data), { action: 'selectLanguage', languageId: 'two' });
		assert.ok(await compilerControl.isDisabled());
		assert.ok(await submitControl.isDisabled(), 'a pending compiler choice cannot dispatch the previous language');
		await page.evaluate(() => {
			window.__holdCompiler = false;
			const { data, uuid } = window.__heldCompiler;
			window.__OJ_STATE__ = { ...window.__OJ_STATE__, languageId: data.languageId };
			window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state: window.__OJ_STATE__ } }));
			window.dispatchEvent(new MessageEvent('message', { data: { uuid } }));
		});
		await page.waitForFunction(() => document.querySelector('.submissionControls select:enabled')?.value === 'two');
		assert.equal(await page.evaluate(() => window.__messages.at(-1).data.action), 'selectLanguage', 'saving does not send code');
		await submitControl.click();
		assert.deepEqual(await page.evaluate(() => window.__messages.at(-1).data), { action: 'submit' });
		for (const dark of [true, false]) {
			await page.evaluate(dark => { document.body.dataset.vscodeThemeKind = dark ? 'vscode-dark' : 'vscode-light'; }, dark);
			assert.equal(await page.locator('article pre').first().evaluate(pre => getComputedStyle(pre).backgroundColor), 'rgb(40, 44, 52)', 'fixed code background stays readable on both page themes');
			assert.equal(await page.locator('article pre > code').first().evaluate(code => getComputedStyle(code).backgroundColor), 'rgba(0, 0, 0, 0)', 'old page background cannot cover the fixed code palette');
			themeColors.push(await page.locator('article code.language-php .code-line > span[style]').first().evaluate(element => getComputedStyle(element).color));
			await page.addStyleTag({ content: `body { --vscode-editor-background:${dark ? '#1e1e1e' : '#fff'};--vscode-editor-foreground:${dark ? '#ddd' : '#222'};--vscode-descriptionForeground:${dark ? '#aaa' : '#666'};--vscode-button-background:#007acc;--vscode-button-hoverBackground:#006bb3;--vscode-button-foreground:#fff;--vscode-button-secondaryBackground:${dark ? '#333' : '#eee'};--vscode-button-secondaryForeground:${dark ? '#ddd' : '#222'};--vscode-focusBorder:#007acc;--vscode-textCodeBlock-background:${dark ? '#282828' : '#f4f4f4'};--vscode-font-size:14px;--vscode-font-family:'Segoe UI',sans-serif; }` });
			for (const width of [260, 320, 420, 460, 480, 481, 532, 640, 1000]) {
				await page.setViewportSize({ width, height: 900 });
				if (site === 'luogu') {
					if (width <= 480) { assert.equal(await page.locator('.problem-limits').isVisible(), false, 'metadata leaves room for the title in narrow editors'); }
					else {
						await page.locator('.problem-difficulty .tag').waitFor({ state: 'visible' });
						assert.equal(await page.locator('header').evaluate(element => { const title = element.querySelector('h1').getBoundingClientRect(), metadata = element.lastElementChild.getBoundingClientRect(); return metadata.left >= title.right; }), true, 'metadata stays to the right of the title');
					}
				}
				assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'header remains within a narrow editor');
				await page.screenshot({ path: path.join(output, `${site}-${dark ? 'dark' : 'light'}-${width}.png`), fullPage: true });
				if (width === 532) {
					const code = page.locator('article pre').first(), sample = page.locator('.sample-grid pre').last();
					await code.hover(); await code.screenshot({ path: path.join(output, `${site}-${dark ? 'dark' : 'light'}-copy-icon.png`) });
					await sample.hover();
					assert.ok(await sample.evaluate(pre => pre.scrollHeight <= pre.clientHeight + 1), 'copy icon must fit even an empty sample without adding a scrollbar');
					await sample.screenshot({ path: path.join(output, `${site}-${dark ? 'dark' : 'light'}-sample-copy.png`) });
				}
			}
		}
		assert.equal(themeColors[0], themeColors[1], 'syntax colors stay fixed when the editor theme changes');
		await page.getByRole('combobox', { name: pageLabels.statementLanguage, exact: true }).selectOption('zh-CN'); assert.deepEqual(await page.evaluate(() => window.__messages.at(-1).data), { action: 'selectLocale', locale: 'zh-CN' });
		if (site === 'atcoder') {
			// ABC467 E uses mathematical var nodes inside its input-format pre, not source code.
			const format = '<section><h3>Input</h3><pre><var>N</var> <var>M</var>\n<var>A_1</var> <var>A_2</var> <var>\\ldots</var> <var>A_N</var>\n<var>B_1</var> <var>B_2</var> <var>\\ldots</var> <var>B_{N-1}</var>\n</pre></section>';
			state.locale = 'en';
			state.problem.bodies = [{ locale: 'en', sections: [{ format: 'html', content: format }, { kind: 'sample-explanation', sampleIndex: 0, format: 'html', content: '<p>After the operations, <var>A=(6,8,7)</var>.</p>' }] }, { locale: 'zh-CN', sections: [{ format: 'html', content: format }, { kind: 'sample-explanation', sampleIndex: 0, format: 'html', content: '<p>操作後の列は <var>A=(6,8,7)</var> です。</p>' }] }];
			await page.goto(url); await page.locator('.oj-input-format .katex').first().waitFor();
			await page.locator('.sample-explanation .katex').waitFor();
			assert.equal(await page.locator('.oj-input-format .katex').count(), 10);
			assert.equal(await page.locator('.oj-input-format code,.oj-input-format .copyButton').count(), 0, 'mathematical input formats bypass source highlighting and copying');
			assert.equal(await page.locator('.oj-input-format').evaluate(element => getComputedStyle(element).whiteSpace), 'pre-wrap');
			const pair = page.locator('.sample-grid').first();
			assert.equal(await pair.locator('.sample-explanation').count(), 1);
			assert.equal(await page.locator('.sample-grid').last().locator('.sample-explanation').count(), 0);
			assert.equal(await pair.locator(':scope > div').last().getAttribute('class'), 'sample-explanation');
			assert.equal(await pair.locator('.sample-explanation').evaluate(element => getComputedStyle(element).gridColumn), '1 / -1');
			assert.equal(await pair.locator('pre code').first().textContent(), ' 1  2\n\n', 'sample bytes remain untouched');
			await page.screenshot({ path: path.join(output, 'atcoder-format-sample-explanation.png'), fullPage: true });
			state.locale = 'zh-CN'; await page.goto(url); await page.locator('.sample-explanation .katex').waitFor();
			assert.ok((await page.locator('.sample-explanation').textContent()).includes('操作後'));
			assert.ok(!(await page.locator('.sample-explanation').textContent()).includes('After the operations'));
		}
		const record = { problem: ref, id: '22', url: site === 'luogu' ? 'https://www.luogu.com.cn/record/22' : 'https://atcoder.jp/contests/abc086/submissions/22' };
		if (site === 'atcoder') {
			for (const localLabels of [labels, englishLabels]) {
				state = { kind: 'record', labels: localLabels, sourceName: 'solution.cpp', tracking: true, submission: { problem: ref, phase: 'verifying', language: 'C++23', codeLength: '171 B' } };
				await page.goto(url); await page.locator('.record-verdict').waitFor();
				assert.equal(await page.locator('.record-verdict').textContent(), localLabels === labels ? '正在等待官网验证…' : 'Waiting for site verification…');
				assert.equal(await page.locator('.record-verdict .spinner').count(), 1);
				assert.equal(await page.locator('h1 a, .testcase, .notice').count(), 0);
			}
			for (const phase of ['queued', 'judging', 'unknown']) {
				state = { kind: 'record', labels, sourceName: 'solution.cpp', record, tracking: true, snapshot: { ref: record, phase, rawStatus: phase === 'queued' ? 'WJ' : phase === 'judging' ? '1/21' : 'unknown', score: '0', sourceVerification: 'not-checked', groups: [] } };
				await page.goto(url); await page.locator('.record-verdict').waitFor();
				assert.equal(await page.getByText(labels.score, { exact: true }).count(), 0, 'a placeholder score must stay hidden before a final verdict');
				if (phase !== 'unknown') { await page.screenshot({ path: path.join(output, `atcoder-${phase}-score-hidden.png`), fullPage: true }); }
				await page.evaluate(() => { const next = structuredClone(window.__OJ_STATE__); next.tracking = false; window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state: next } })); });
				assert.equal(await page.getByText(labels.score, { exact: true }).count(), 0, 'stopping local tracking must not turn a placeholder into a final score');
			}
			await page.evaluate(() => { const next = structuredClone(window.__OJ_STATE__); next.snapshot.phase = 'finished'; next.snapshot.rawStatus = 'WA'; window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state: next } })); });
			await page.getByText(labels.score, { exact: true }).waitFor();
			assert.equal(await page.locator('.record-info > div').filter({ has: page.getByText(labels.score, { exact: true }) }).locator('span').last().textContent(), '0', 'a genuine final zero score remains visible');
			await page.screenshot({ path: path.join(output, 'atcoder-final-zero-score.png'), fullPage: true });
			await page.evaluate(() => { const next = structuredClone(window.__OJ_STATE__); delete next.snapshot.score; window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state: next } })); });
			await page.getByText(labels.score, { exact: true }).waitFor({ state: 'detached' });
			state = { kind: 'record', labels, sourceName: 'solution.cpp', record, tracking: true, snapshot: { ref: record, phase: 'judging', rawStatus: '1/21', sourceVerification: 'not-checked', groups: [] } };
			await page.goto(url); await page.locator('.record-verdict').waitFor();
			assert.equal(await page.locator('.testcase .spinner').count(), 21, 'real reported total drives the pending testcase grid');
			assert.equal(await page.locator('.testcase-grid').evaluate(element => getComputedStyle(element).display), 'flex');
			assert.equal(await page.locator('.testcase').first().locator(':scope > div').first().evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(52, 152, 219)');
			assert.equal(await page.locator('.testCaseData h3').count(), 0, 'no redundant generic subgroup heading');
			await page.addStyleTag({ content: 'body { --vscode-editor-background:#252931;--vscode-editor-foreground:#bbb;--vscode-font-size:14px;--vscode-font-family:Segoe UI,sans-serif; }' });
			await page.screenshot({ path: path.join(output, 'atcoder-pending-grid.png'), fullPage: true });
		}
		for (const [phase, rawStatus] of [['queued', 'WJ'], ['judging', 'WR']]) {
			state = { kind: 'record', labels, sourceName: 'solution.cpp', record, tracking: true, snapshot: { ref: record, phase, rawStatus, sourceVerification: 'not-checked', groups: [] } };
			await page.goto(url); await page.locator('.record-verdict').waitFor();
			assert.equal(await page.locator('.record-verdict .spinner').count(), 1, 'pending records spin before individual test cases are available');
			assert.equal(await page.locator('.record-verdict').textContent(), rawStatus === 'WJ' ? 'Waiting' : 'Judging', 'known pending aliases use the common full verdict');
			assert.equal(await page.locator('.testcase').count(), 0, 'WJ without a reported total cannot invent testcases');
			await page.evaluate(() => { const next = structuredClone(window.__OJ_STATE__); next.tracking = false; window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state: next } })); });
			await page.locator('.record-verdict .spinner').waitFor({ state: 'detached' });
		}
		state = { kind: 'record', labels, sourceName: 'solution.cpp', record, tracking: true, snapshot: { ref: record, phase: 'judging', rawStatus: 'Judging', sourceVerification: 'not-checked', groups: [{ name: 'Subtask #0', rows: [['1', 'Judging'], ['2', 'AC', '2ms', '1KiB']] }] } };
		await page.goto(url); await page.locator('.testcase .spinner').waitFor();
		await page.addStyleTag({ content: 'body { --vscode-editor-background:#252931;--vscode-editor-foreground:#bbb;--vscode-font-size:14px;--vscode-font-family:Segoe UI,sans-serif; }' });
		assert.equal(await page.locator('.testcase .spinner').count(), 1, 'only judging test cases spin');
		assert.equal(await page.locator('.testcase').first().locator(':scope > div').first().evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(52, 152, 219)');
		for (const rawStatus of ['WJ', 'WR']) {
			await page.evaluate(status => { const next = structuredClone(window.__OJ_STATE__); next.snapshot.groups[0].rows[0][1] = status; window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state: next } })); }, rawStatus);
			await page.locator(`.testcase .spinner[aria-label="${rawStatus}"]`).waitFor();
			assert.equal(await page.locator('.testcase').first().locator(':scope > div').first().evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(52, 152, 219)', 'existing pending aliases keep the common blue testcase color');
		}
		const spinner = page.locator('.testcase .spinner');
		assert.equal(await spinner.evaluate(element => getComputedStyle(element).animationName), 'spin');
		const rotation = await spinner.evaluate(element => getComputedStyle(element).transform);
		await page.waitForTimeout(100);
		assert.notEqual(await spinner.evaluate(element => getComputedStyle(element).transform), rotation, 'judging ring actually rotates');
		await page.emulateMedia({ reducedMotion: 'reduce' });
		assert.equal(await spinner.evaluate(element => getComputedStyle(element).animationName), 'none');
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await page.screenshot({ path: path.join(output, `${site}-judging.png`), fullPage: true });
		await page.evaluate(() => { const next = structuredClone(window.__OJ_STATE__); next.snapshot.phase = 'finished'; next.snapshot.rawStatus = 'AC'; next.snapshot.groups[0].rows[0][1] = 'AC'; window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state: next } })); });
		await page.locator('.testcase .spinner').waitFor({ state: 'detached' });
		state = { kind: 'record', labels, sourceName: 'solution.cpp', record, snapshot: { ref: record, problemTitle: 'A+B Problem', problemDifficulty: { label: '入门', color: '#fe4c61' }, phase: 'finished', rawStatus: 'AC', score: '50', owner: 'fixture-user', language: 'C++20', time: '40 ms', memory: '1 MiB', sourceVerification: 'unavailable', source: 'int main() {}', submittedAt: '2026-11-14 12:00:00', codeLength: '13 B', compileSucceeded: true, compileMessage: '  compiler output\n\n', groups: [{ name: 'Tests', rows: [['1', 'AC'], ['2', 'AC']] }] } };
		await page.goto(url); await page.locator('.record-verdict').waitFor();
		await page.addStyleTag({ content: 'body { --vscode-editor-background:#1e1e1e;--vscode-editor-foreground:#ddd;--vscode-font-size:14px;--vscode-font-family:Segoe UI,sans-serif; }' });
		assert.equal(await page.locator('.record-verdict').textContent(), 'Accepted', 'all supported sites use the full upstream verdict');
		const problemLink = page.locator('.record-info > div').first().locator('a');
		assert.equal(await problemLink.textContent(), record.problem.nativeId + ' A+B Problem', 'record retains the official problem name like upstream');
		assert.equal(await problemLink.locator('span').evaluate(element => getComputedStyle(element).color), 'rgb(254, 76, 97)', 'official difficulty colors the problem ID');
		if (site === 'atcoder') { assert.equal(await page.locator('.record-verdict').getAttribute('title'), 'Accepted'); }
		assert.equal(await page.locator('.record-info > div').filter({ has: page.getByText('50', { exact: true }) }).locator('span').last().evaluate(element => getComputedStyle(element).color), 'rgb(243, 156, 17)', 'upstream partial score uses orange');
		const infoLabels = await page.locator('.record-info > div > span:first-child').allTextContents();
		assert.ok(infoLabels.indexOf(labels.language) < infoLabels.indexOf(labels.codeLength), 'language precedes code length like upstream');
		assert.equal(await page.getByText(labels.owner, { exact: true }).count(), site === 'luogu' ? 1 : 0, 'only Luogu retains its owner row');
		assert.equal(await page.getByRole('button', { name: '继续查询', exact: true }).count(), 0, 'terminal records have no page query action');
		assert.equal(await page.getByRole('button', { name: '停止跟踪', exact: true }).count(), 0);
		assert.equal(await page.getByText('无法读取提交源码', { exact: true }).count(), 0);
		assert.ok(await page.locator('.testcase').count() > 0);
		assert.equal(await page.getByRole('link', { name: labels.viewSource }).getAttribute('title'), labels.officialSource, 'official source retains its provenance');
		const resourceRow = page.locator('.record-info > div').filter({ has: page.getByText(labels.resources, { exact: true }) });
		assert.equal(await resourceRow.locator('span').last().textContent(), '40ms / 1.00MiB');
		await page.getByRole('link', { name: '在 BeCoder 中查看' }).click();
		assert.deepEqual(await page.evaluate(() => window.__messages.at(-1).data), { action: 'viewSource' });
		const compiler = page.locator('pre');
		await compiler.hover();
		const compilerCopy = compiler.getByRole('button', { name: labels.copy, exact: true });
		await page.evaluate(() => { window.__failCopy = true; });
		await compilerCopy.click();
		await compiler.getByRole('alert').waitFor({ timeout: 1500 });
		await page.evaluate(() => { window.__failCopy = false; });
		await compilerCopy.click();
		assert.equal(await page.evaluate(() => window.__copied), state.snapshot.compileMessage, 'compiler output copy preserves whitespace');
		assert.equal(await compiler.getByRole('alert').count(), 0);
		await page.screenshot({ path: path.join(output, `${site}-record.png`), fullPage: true });
		state = { ...state, message: 'Connection stopped' };
		await page.goto(url); await page.locator('.notice').waitFor();
		assert.equal(await page.getByRole('button', { name: '继续查询', exact: true }).count(), 0);
		if (site === 'luogu') {
			for (const [rawStatus, message] of [['N/A', '该评测结果已隐藏。可在官网记录页查看更新。'], ['NEW-STATUS', '暂不识别该评测状态。可在官网记录页查看更新。']]) {
				state = { ...state, tracking: false, message, snapshot: { ref: record, phase: 'unknown', rawStatus, sourceVerification: 'unavailable', groups: [] } };
				await page.goto(url); await page.locator('.notice').waitFor();
				assert.equal(await page.getByRole('button', { name: '继续查询', exact: true }).count(), 0);
				assert.equal(await page.locator('.spinner').count(), 0);
				assert.ok((await page.locator('[role="status"]').textContent()).includes(message));
				assert.equal(await page.evaluate(() => window.__messages.filter(value => value.data?.action === 'continueQuery').length), 0);
				await page.screenshot({ path: path.join(output, `luogu-stopped-${rawStatus === 'N/A' ? 'hidden' : 'unknown'}.png`), fullPage: true });
			}
		}
		if (site === 'atcoder') {
			state = { ...state, message: undefined, snapshot: { ref: record, phase: 'finished', rawStatus: 'CE', compileSucceeded: false, compileMessage: './Main.cpp:4: error: cin was not declared\n  ^~~\n', sourceVerification: 'unavailable' } };
			await page.goto(url); await page.locator('pre').waitFor();
			assert.equal(await page.locator('.record-verdict').getAttribute('title'), 'Compile Error');
			assert.equal(await page.locator('.spinner').count(), 0);
			await page.locator('pre').hover();
			await page.locator('pre').getByRole('button', { name: labels.copy, exact: true }).click();
			assert.equal(await page.evaluate(() => window.__copied), state.snapshot.compileMessage);
			await page.screenshot({ path: path.join(output, 'atcoder-ce.png'), fullPage: true });
			state.snapshot.compileMessage = undefined;
			await page.goto(url); await page.getByText(labels.compileUnavailable, { exact: true }).waitFor();
			state.snapshot.rawStatus = 'NEW-STATUS'; state.snapshot.compileSucceeded = undefined;
			await page.goto(url); await page.locator('.record-verdict').waitFor();
			assert.equal(await page.locator('.record-verdict').textContent(), 'NEW-STATUS');
			assert.equal(await page.locator('.record-verdict').getAttribute('title'), null);
			state.snapshot.rawStatus = 'QLE';
			await page.goto(url); await page.locator('.record-verdict').waitFor();
			assert.equal(await page.locator('.record-verdict').getAttribute('title'), 'Query Limit Exceeded');
			assert.equal(await page.locator('.record-verdict').evaluate(element => getComputedStyle(element).color), 'rgb(140, 158, 255)');
		}
	}
	const nowcoderRef = { site: 'nowcoder', nativeId: 'problem/18204', url: 'https://ac.nowcoder.com/acm/problem/18204' };
	const nowcoderRecord = { problem: nowcoderRef, id: '123', url: 'https://ac.nowcoder.com/acm/contest/view-submission?submissionId=123' };
	state = { kind: 'problem', labels, sourceName: '18204.cpp', problem: { ref: nowcoderRef, title: 'A+B(1)', limits: [{ label: 'Time Limit', value: '1.00s' }], interactive: false, bodies: [{ locale: 'zh-CN', sections: [{ format: 'html', content: '<h2>描述</h2><p>计算 <img alt="a+b" src="https://www.nowcoder.com/equation?tex=a%2Bb">。</p><pre><code class="language-cpp">int main() { return 0; }\n</code></pre>' }] }], samples: [{ input: ' 1 2\n', output: '3\n' }] } };
	Object.assign(state, { sourceName: '322020.cpp', languages: [{ id: '2', label: 'C++（clang++18）', family: 'cpp' }], languageId: '2' });
	Object.assign(state.problem, { title: '小月的相同数对', ref: { site: 'nowcoder', nativeId: 'problem/322020', url: 'https://ac.nowcoder.com/acm/problem/322020' }, limits: [{ label: 'Time Limit', value: '2.00s' }, { label: 'Memory Limit', value: '256.00MiB' }] });
	state.problem.bodies[0].sections.push({ kind: 'sample-explanation', sampleIndex: 0, format: 'html', content: '<h2>说明</h2><div class="oj-input-format">样例说明 <img src="https://hr.nowcoder.com/equation?tex=a%2Bb"></div>' });
	for (const width of [320, 532, 700, 1000]) {
		await page.setViewportSize({ width, height: 900 }); await page.goto(url);
		await page.addStyleTag({ content: 'body { --vscode-editor-background:#252931;--vscode-editor-foreground:#bbb;--vscode-button-background:#4b83ff;--vscode-button-foreground:white;--vscode-font-size:16px;--vscode-font-family:Segoe UI,sans-serif; }' });
		await page.locator('article .katex').first().waitFor();
		await page.locator('article code .code-line > span[style]').first().waitFor();
		await page.locator('.oj-input-format .katex').waitFor();
		assert.ok(await page.locator('header h1').evaluate(element => element.getBoundingClientRect().height < 150), 'long limits must not squeeze the title into a vertical column');
		const cph = page.getByRole('button', { name: labels.importCph });
		assert.ok(await cph.evaluate(element => element.getBoundingClientRect().height < 45), 'CPH label remains on one line');
		assert.ok(await page.getByRole('combobox', { name: labels.submissionLanguage, exact: true }).evaluate(element => element.getBoundingClientRect().width > 100), 'compiler selector must stay readable');
		assert.ok((await page.locator('body').textContent()).includes('样例说明'));
		assert.equal(await page.locator('.problem-difficulty, .problem-tags').count(), 0);
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		await page.screenshot({ path: path.join(output, `nowcoder-problem-${width}.png`), fullPage: true });
	}
	for (const [phase, rawStatus] of [['queued', 'Waiting'], ['queued', 'Compiling'], ['judging', 'Judging'], ['finished', 'AC'], ['finished', 'WA'], ['finished', 'CE']]) {
		state = { kind: 'record', labels, sourceName: '18204.cpp', record: nowcoderRecord, tracking: phase !== 'finished', snapshot: { ref: nowcoderRecord, phase, rawStatus, groups: [], sourceVerification: 'not-checked', ...(rawStatus === 'CE' ? { compileSucceeded: false, compileMessage: 'main.cpp: error\n' } : {}) } };
		if (rawStatus === 'AC' || rawStatus === 'WA') { state.snapshot.testCaseSummary = { passed: rawStatus === 'AC' ? 24 : 3, total: 24 }; }
		await page.goto(url); await page.locator('.record-verdict').waitFor();
		assert.equal(await page.locator('.record-info > div').first().locator('a').textContent(), 'NC18204', 'internal routes are not user-facing problem names');
		assert.equal(await page.locator('.record-info > div').first().locator('a span').getAttribute('style'), null, 'missing difficulty has no invented color');
		assert.equal(await page.locator('.record-verdict').textContent(), rawStatus === 'AC' ? 'Accepted' : rawStatus === 'WA' ? 'Wrong Answer' : rawStatus === 'CE' ? 'Compile Error' : rawStatus);
		assert.ok(await page.locator('.record-verdict').getAttribute('title'), 'native verdict has an English explanation');
		if (phase !== 'finished') { assert.equal(await page.locator('.record-verdict').evaluate(element => getComputedStyle(element).color), 'rgb(52, 152, 219)', 'pending text and spinner share the readable judging blue'); }
		assert.equal(await page.locator('.record-verdict .spinner').count(), phase === 'finished' ? 0 : 1);
		assert.equal(await page.locator('.testcase').count(), 0, 'missing Nowcoder test details stay omitted');
		assert.equal(await page.locator('.record-info').getByText(labels.passedTests, { exact: true }).count(), 0, 'case totals are not record metadata');
		const summary = page.locator('.testCaseData p');
		assert.equal(await summary.count(), rawStatus === 'AC' || rawStatus === 'WA' ? 1 : 0);
		if (await summary.count()) {
			assert.equal(await summary.textContent(), labels.passedTests + ' ' + (rawStatus === 'AC' ? '24 / 24' : '3 / 24'));
			assert.equal(await page.locator('hr + .testCaseData > h2').textContent(), labels.testCases, 'case summary follows the shared separator and heading');
		}
		assert.equal(await page.locator('.record-info > div > span:first-child').filter({ hasText: new RegExp('^' + labels.score + '$') }).count(), 0, 'missing score stays omitted');
		await page.screenshot({ path: path.join(output, `nowcoder-${rawStatus}.png`), fullPage: true });
	}
	state.snapshot = { ...state.snapshot, problemTitle: 'A+B(1)', phase: 'finished', rawStatus: 'AC', testCaseSummary: { passed: 24, total: 24 }, language: 'C++23', owner: 'fixture-user', source: 'int main() {}\n', compileMessage: undefined, compileSucceeded: undefined };
	await page.goto(url); await page.locator('.record-verdict').waitFor();
	await page.addStyleTag({ content: 'body { --vscode-editor-background:#252931;--vscode-editor-foreground:#bbb;--vscode-font-size:14px;--vscode-font-family:Segoe UI,sans-serif; }' });
	assert.equal(await page.locator('.record-info > div').first().locator('a').textContent(), 'NC18204 A+B(1)');
	assert.equal(await page.getByText(labels.source, { exact: true }).count(), 1, 'the source row has one shared concise label');
	assert.equal(await page.getByRole('link', { name: labels.viewSource }).getAttribute('title'), labels.sentSource, 'the local snapshot remains distinguishable from official source');
	assert.equal(await page.getByText(labels.codeLength, { exact: true }).count(), 0, 'unavailable official length remains omitted');
	assert.equal(await page.getByText(labels.owner, { exact: true }).count(), 0, 'Nowcoder hides the account field');
	await page.screenshot({ path: path.join(output, 'nowcoder-record.png'), fullPage: true });
	const lanqiaoProblem = { site: 'lanqiao', nativeId: '254', url: 'https://www.lanqiao.cn/problems/254/learning/' };
	const lanqiaoRecord = { problem: lanqiaoProblem, id: '6aff1ff717e87398a15a4abf', url: 'https://www.lanqiao.cn/problems/254/submissions/6aff1ff717e87398a15a4abf/' };
	// Exercise the native section models as well as switching the surrounding labels.
	for (const site of ['luogu', 'codeforces', 'atcoder', 'nowcoder']) {
		const html = site === 'nowcoder' || site === 'atcoder';
		const bodies = ['zh-CN', 'en'].map(locale => {
			const chinese = locale === 'zh-CN', heading = chinese ? '题目描述' : 'Problem Statement', notes = chinese ? '说明' : 'Notes';
			return { locale, origin: chinese === (site === 'luogu' || site === 'nowcoder') ? 'site' : 'translation', sections: [
				html ? { format: 'html', content: `<h2>${heading}</h2><p>${locale}</p>` } : { heading, format: 'markdown', content: locale },
				{ format: 'markdown', kind: 'sample-explanation', sampleIndex: 0, content: locale },
				{ format: 'markdown', kind: 'notes', heading: notes, content: locale }
			] };
		});
		state = { kind: 'problem', labels, locale: 'zh-CN', problem: { ref: { site, nativeId: '229', url: 'https://example.com/229' }, title: '229', interactive: false, limits: [], bodies, samples: [{ input: '1\n', output: '2\n' }] } };
		await page.goto(url);
		for (const locale of ['zh-CN', 'en', 'zh-CN']) {
			state.locale = locale; await updateAcmState();
			await page.waitForFunction(value => {
				const articles = [...document.querySelectorAll('.problemContent article')];
				return articles.length === 3 && articles.every(article => article.querySelector('p')?.textContent === value);
			}, locale);
			assert.deepEqual(await page.locator('.problemContent h2').allTextContents(), locale === 'en' ? ['Problem Statement', 'Samples', 'Notes'] : ['题目描述', labels.samples, '说明'], `${site} keeps section order and levels in ${locale}`);
			assert.equal(await page.locator('.sample-explanation h3').count(), 1);
		}
	}
	// Synthetic statement shaped like the owner's229 screenshot, not a captured website response.
	const layoutStatement = '迷宫与陷阱\n\n### 题目描述\n\n题目描述\n\n在 $N \\times N$ 的迷宫中寻找出口。\n\n参见[输入](#输入描述)与[定义][format]。\n\n#### 子问题\n\n保留子标题。\n\n### 输入描述\n\n输入描述\n\n两个整数 $N,K$。\n\n### 输出描述\n\n输出描述\n\n输出最少步数。\n\n[format]: https://www.lanqiao.cn/problems/229/learning/\n';
	const layoutTranslation = 'The maze and its traps\n\n### Title description\n\nProblem description\n\nFind the exit of an $N \\times N$ maze.\n\nSee [format](#输入描述) and [details][format].\n\n#### Subproblem\n\nKeep this subheading.\n\n### Input format\n\nInput description\n\nTwo integers $N,K$.\n\n### Output description\n\nOutput format\n\nPrint the minimum number of steps.\n\n[format]: https://www.lanqiao.cn/problems/229/learning/\n';
	for (const width of [320, 520, 700]) {
		await page.setViewportSize({ width, height: 760 });
		const typography = [];
		for (const site of ['luogu', 'lanqiao']) {
			state = { kind: 'problem', labels, sourceName: '229.cpp', languageId: 'cpp', languages: [{ id: 'cpp', family: 'cpp', label: 'C++（g++17）' }], problem: { ref: site === 'lanqiao' ? { ...lanqiaoProblem, nativeId: '229', url: 'https://www.lanqiao.cn/problems/229/learning/' } : { site: 'luogu', nativeId: 'B2001', url: 'https://www.luogu.com.cn/problem/B2001' }, title: '迷宫与陷阱', interactive: false, limits: [], bodies: [{ locale: 'zh-CN', sections: site === 'lanqiao' ? [{ format: 'markdown', content: layoutStatement }] : [{ heading: '题目描述', format: 'markdown', content: '在 $N \\times N$ 的迷宫中寻找出口。' }] }], samples: [{ input: ' 1 2\n\n', output: '3\n' }] } };
			if (site === 'lanqiao') {
				state.problem.bodies.push({ locale: 'en', origin: 'translation', title: 'Mazes and traps', sections: [{ format: 'markdown', content: layoutTranslation }] });
				state.problem.limits = [{ label: 'Time Limit', value: '1.00s' }, { label: 'Memory Limit', value: '256MB' }];
				state.problem.difficulty = { label: '中 LV.8', color: '#faac2b' };
				state.problem.tags = [{ label: '动态规划 DP' }];
			}
			await page.goto(url); await page.locator('.katex').first().waitFor();
			await page.addStyleTag({ content: 'body { --vscode-font-size:16px;--vscode-font-family:Segoe UI,sans-serif;--vscode-editor-background:#252931;--vscode-editor-foreground:#bbb;--vscode-button-background:#4b83ff;--vscode-button-foreground:white; }' });
			const description = page.locator('.problemContent h2').filter({ hasText: /^题目描述$/ });
			assert.equal(await description.count(), 1, 'the main section uses the common h2 hierarchy');
			typography.push(await description.evaluate(element => {
				const style = getComputedStyle(element), rect = element.getBoundingClientRect();
				return { fontSize: style.fontSize, fontWeight: style.fontWeight, marginTop: style.marginTop, marginBottom: style.marginBottom, x: rect.x };
			}));
			if (site === 'lanqiao') {
				assert.equal(await page.locator('.problemContent').getByText('迷宫与陷阱', { exact: true }).count(), 0, 'the independent leading title is already in the page header');
				assert.deepEqual(await page.locator('.problemContent h2').allTextContents(), ['题目描述', '输入描述', '输出描述', labels.samples]);
				assert.equal(await page.locator('.problemContent h2 .heading-anchor').count(), 0, 'main section headings do not reserve a pin slot');
				assert.equal(await page.locator('.problemContent h3').filter({ hasText: /^子问题$/ }).count(), 0, 'the actual nested h4 is not promoted');
				assert.equal(await page.locator('.problemContent h4 .heading-anchor').count(), 1, 'real subheadings retain their anchor');
				assert.equal(await page.locator('.problemContent p').filter({ hasText: /^(题目描述|输入描述|输出描述)$/ }).count(), 0, 'adjacent duplicate pure labels are omitted');
				await page.evaluate(() => { window.__scrolledTarget = undefined; });
				await page.getByRole('link', { name: '输入', exact: true }).click();
				assert.equal(await page.evaluate(() => document.getElementById(window.__scrolledTarget)?.textContent), '输入描述', 'the normalized main heading keeps its fragment target');
				assert.equal(await page.getByRole('link', { name: '定义', exact: true }).getAttribute('href'), 'https://www.lanqiao.cn/problems/229/learning/', 'cross-section reference definitions survive the single parse scope');
				assert.equal(await page.locator('.sample-grid pre code').first().textContent(), ' 1 2\n\n');
				assert.ok(await page.locator('.katex').count() > 0);
				await page.evaluate(() => window.scrollTo(0, 0));
				await page.screenshot({ path: path.join(output, `lanqiao-statement-layout-${width}.png`), fullPage: true });
				state.locale = 'en'; await updateAcmState();
				await page.getByText('Print the minimum number of steps.', { exact: true }).waitFor();
				assert.deepEqual(await page.locator('.problemContent h2').allTextContents(), ['Problem Statement', 'Input', 'Output', 'Samples']);
				assert.equal(await page.locator('.problemContent h2 .heading-anchor').count(), 0);
				assert.equal(await page.locator('.problemContent h4 .heading-anchor').count(), 1);
				assert.equal(await page.locator('.problemContent p').filter({ hasText: /^(The maze and its traps|Problem description|Input description|Output format)$/ }).count(), 0);
				assert.equal(await page.locator('h1').textContent(), '229 Mazes and traps');
				assert.equal(await page.locator('.problem-action-retranslate').count(), 1);
				assert.equal(await page.locator('.sample-grid pre code').first().textContent(), ' 1 2\n\n');
				assert.ok(await page.locator('.katex').count() > 0);
				await page.getByRole('link', { name: 'format', exact: true }).click();
				assert.equal(await page.evaluate(() => document.getElementById(window.__scrolledTarget)?.textContent), 'Input');
				await page.evaluate(() => window.scrollTo(0, 0));
				assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `English statement fits at ${width}px`);
				await page.screenshot({ path: path.join(output, `lanqiao-statement-layout-en-${width}.png`), fullPage: true });
				if (width === 520) {
					await page.addStyleTag({ content: 'body { --vscode-font-size:13px; }' });
					const actionRows = await page.locator('header .statement-language, header .problem-action, header .submissionControls').evaluateAll(nodes => nodes.map(node => node.offsetTop));
					assert.equal(new Set(actionRows).size, 1, `translated actions stay together: ${actionRows}`);
					assert.ok(await page.locator('.submissionControls select').evaluate(select => select.offsetWidth >= 100), 'the compiler label has room for its dropdown arrow');
					assert.ok(await page.locator('header h1').evaluate(node => node.offsetHeight <= parseFloat(getComputedStyle(node).lineHeight) + 1), 'translated title fits above the actions');
					await page.screenshot({ path: path.join(output, 'lanqiao-229-en.png'), fullPage: true });
				}
				const englishHeight = await page.locator('header').evaluate(node => node.offsetHeight);
				state.locale = 'zh-CN'; await updateAcmState();
				await page.getByText('输出最少步数。', { exact: true }).waitFor();
				assert.deepEqual(await page.locator('.problemContent h2').allTextContents(), ['题目描述', '输入描述', '输出描述', labels.samples]);
				if (width === 520) {
					assert.equal(await page.locator('header').evaluate(node => node.offsetHeight), englishHeight, 'switching languages keeps the header height');
					await page.screenshot({ path: path.join(output, 'lanqiao-229-zh.png'), fullPage: true });
					state.locale = 'en'; await page.goto(url);
					await page.getByText('Print the minimum number of steps.', { exact: true }).waitFor();
					assert.deepEqual(await page.locator('.problemContent h2').allTextContents(), ['Problem Statement', 'Input', 'Output', 'Samples'], 'cold opening a saved translation uses the same hierarchy');
				}
			}
			assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
		}
		assert.deepEqual(typography[1], typography[0], 'Lanqiao main headings share Luogu size, weight, margins and left edge');
	}
	// Heading/percentage excerpts read from official2128/2109; these are not complete problem fixtures.
	for (const nativeId of ['2128', '2109']) {
		const title = nativeId === '2128' ? '重新排序' : '统计子矩阵';
		const excerpt = title + '\n\n### 问题描述\n\n' + (nativeId === '2128' ? String.raw`给定一个数组 $A$ 和一些查询 $L_i, R_i$。` : String.raw`给定一个 $N \times M$ 的矩阵 $A$。`) + '\n\n### 输入格式\n\n输入。\n\n### 输出格式\n\n输出。\n\n### 评测用例规模与约定\n\n' + (nativeId === '2128' ? String.raw`对于 $30 \\%$ 的评测用例， $n, m \leq 50$;` : String.raw`对于 $70 \\%$ 的数据, $N, M \leq 100$.`);
		for (const width of [320, 520, 1000]) {
			state = { kind: 'problem', labels, sourceName: nativeId + '.cpp', languageId: 'cpp', languages: [{ id: 'cpp', family: 'cpp', label: 'C++（g++17）' }], problem: { ref: { ...lanqiaoProblem, nativeId }, title, interactive: false, limits: [], bodies: [{ locale: 'zh-CN', sections: [{ format: 'markdown', content: excerpt }] }], samples: [] } };
			await page.setViewportSize({ width, height: 760 }); await page.goto(url);
			await page.locator('.problemContent .katex').first().waitFor();
			await page.addStyleTag({ content: 'body { --vscode-font-size:16px;--vscode-font-family:Segoe UI,sans-serif;--vscode-editor-background:#252931;--vscode-editor-foreground:#bbb;--vscode-button-background:#4b83ff;--vscode-button-foreground:white; }' });
			assert.deepEqual(await page.locator('.problemContent h2').allTextContents(), ['问题描述', '输入格式', '输出格式', '评测用例规模与约定']);
			assert.equal(await page.locator('.problemContent .heading-anchor').count(), 0);
			assert.equal(await page.locator('.problemContent .newline').count(), 0, 'a percentage does not force a KaTeX line break');
			assert.ok((await page.locator('.problemContent .katex-html').allTextContents()).some(value => value.includes(nativeId === '2128' ? '30%' : '70%')), 'percent signs remain visible');
			assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
			await page.screenshot({ path: path.join(output, `lanqiao-${nativeId}-headings-percent-${width}.png`), fullPage: true });
		}
	}
	for (const [locale, localLabels] of [['zh-cn', labels], ['en', englishLabels]]) {
		for (const width of [320, 480, 520, 700]) {
			state = { kind: 'problem', labels: localLabels, sourceName: '254.cpp', languageId: 'cpp', languages: [{ id: 'cpp', family: 'cpp', label: 'C++（g++17）' }], problem: { ref: lanqiaoProblem, title: 'A+B Problem', interactive: false, limits: [{ label: 'Time Limit', value: '1 s' }, { label: 'Memory Limit', value: '256 MB' }], difficulty: { label: '中 LV.8', color: '#faac2b' }, tags: [{ label: '基础' }, { label: 'C++' }], bodies: [{ locale: 'zh-CN', sections: [{ format: 'markdown', content: 'Compute the sum.' }] }], samples: [] } };
			await page.setViewportSize({ width, height: 650 }); await page.goto(url); await page.locator('article').waitFor();
			await page.addStyleTag({ content: 'body { --vscode-font-size:14px;--vscode-font-family:Segoe UI,sans-serif;--vscode-editor-background:#252931;--vscode-editor-foreground:#bbb;--vscode-button-background:#4b83ff;--vscode-button-foreground:white; }' });
			assert.deepEqual(await page.locator('.problem-limit').allTextContents(), [labels['Time Limit'] + '1.00s', labels['Memory Limit'] + '256MB']);
			assert.equal(await page.locator('.problem-difficulty .tag').textContent(), '中 LV.8');
			assert.deepEqual(await page.locator('.problem-tag-list .tag').allTextContents(), ['基础', 'C++']);
			assert.equal(await page.locator('.problem-limits').isVisible(), width > 480, 'Lanqiao follows the same metadata breakpoint as Luogu');
			if (width > 480) {
				const positions = await page.locator('.problem-limits > div').evaluateAll(elements => elements.map(element => { const rect = element.getBoundingClientRect(); return { x: rect.x, y: rect.y }; }));
				assert.equal(positions[0].y, positions[1].y);
				assert.equal(positions[2].y, positions[3].y);
				assert.equal(positions[0].x, positions[2].x);
				assert.equal(positions[1].x, positions[3].x);
				await page.locator('.problem-tags').focus();
				await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.problem-tag-list')).opacity) > 0.9);
				await page.locator('.problem-tags').blur();
				await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.problem-tag-list')).opacity) < 0.01);
			}
			assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
			await page.screenshot({ path: path.join(output, `lanqiao-problem-${locale}-${width}.png`), fullPage: true });
		}
	}
	state = { kind: 'record', labels, sourceName: '254.cpp', tracking: true, submission: { problem: lanqiaoProblem, phase: 'preparing', codeLength: '171 B' } };
	await page.setViewportSize({ width: 520, height: 650 }); await page.goto(url); await page.locator('.record-verdict').first().waitFor();
	await page.addStyleTag({ content: 'body { --vscode-editor-background:#252931;--vscode-editor-foreground:#bbb;--vscode-font-size:14px;--vscode-font-family:Segoe UI,sans-serif; }' });
	const updateLanqiao = async () => { await page.evaluate(value => window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state: value } })), state); };
	const assertNaturalRecordFlow = async () => {
		const unusedHeight = await page.locator('.record-info').evaluate(element => element.getBoundingClientRect().bottom - element.lastElementChild.getBoundingClientRect().bottom);
		assert.ok(unusedHeight < 1, 'record information ends after the last actual row, without reserved blank rows');
	};
	for (const phase of ['preparing', 'sending', 'judging', 'confirming']) {
		state.submission = { ...state.submission, phase, ...(phase !== 'preparing' ? { language: 'C++（g++17）' } : {}) };
		await updateLanqiao();
		const expected = phase === 'judging' ? 'Judging' : labels[phase === 'sending' ? 'submitting' : phase];
		await page.waitForFunction(text => document.querySelector('.record-verdict')?.textContent === text, expected);
		assert.equal(await page.locator('.testcase').count(), 0, 'no execution point count means no invented numbered cards');
		assert.equal(await page.locator('.testCaseData').count(), 0, 'no report means no testcase heading, section or anonymous waiting card');
		assert.equal(await page.locator('hr').count(), 0, 'no empty result section creates a separator');
		assert.equal(await page.locator('.spinner').count(), 1, 'only the actual overall phase shows a busy indicator');
		assert.equal(await page.locator('.notice').count(), 0, 'normal verification is not a warning');
		assert.equal(await page.locator('h1 a').count(), 0, 'pending execution is not a verified record link');
		assert.equal(await page.getByRole('link', { name: labels.viewSource }).count(), 0, 'pending source is not presented as official source');
		await assertNaturalRecordFlow();
		await page.screenshot({ path: path.join(output, 'lanqiao-pending-' + phase + '.png'), fullPage: true });
	}
	await page.emulateMedia({ reducedMotion: 'reduce' });
	assert.equal(await page.locator('.record-verdict .spinner').evaluate(element => getComputedStyle(element).animationName), 'none');
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	state.submission = { ...state.submission, groups: [{ name: 'Test Cases', rows: [['1', 'AC', '0 ms', '0 kb'], ['2', 'AC', '1 ms', '1 kb']] }] };
	await updateLanqiao(); await page.locator('.testcase').first().waitFor();
	assert.equal(await page.locator('.testcase .spinner').count(), 0, 'a returned report displays real verdicts without replaying a waiting animation');
	await assertNaturalRecordFlow();
	const reportCards = await page.locator('.testcase').allTextContents();
	const reportNode = await page.locator('.testcase').first().elementHandle();
	await page.screenshot({ path: path.join(output, 'lanqiao-pending-report.png'), fullPage: true });
	state.record = lanqiaoRecord;
	await updateLanqiao(); await page.locator('h1 a').waitFor();
	assert.deepEqual(await page.locator('.testcase').allTextContents(), reportCards, 'adopting the formal ID cannot clear a real report');
	assert.equal(await page.locator('.testcase').first().evaluate((element, node) => element === node, reportNode), true, 'formal adoption retains the mounted card');
	await assertNaturalRecordFlow();
	assert.equal(await page.locator('.record-verdict').textContent(), labels.confirming);
	assert.ok((await page.locator('.record-info').textContent()).includes('C++（g++17）'));
	assert.ok((await page.locator('.record-info').textContent()).includes('171B'));
	assert.equal(await page.getByRole('link', { name: labels.viewSource }).count(), 0);
	await page.screenshot({ path: path.join(output, 'lanqiao-adopted-awaiting-result.png'), fullPage: true });
	state.tracking = false;
	state.snapshot = { ref: lanqiaoRecord, phase: 'finished', rawStatus: 'AC', sourceVerification: 'matched', submittedAt: '2026-11-20T03:28:10Z', source: 'int main() {}', time: '1 ms', memory: '1 kb', groups: [{ name: 'Test Cases', rows: [['1', 'AC', '0 ms', '0 kb'], ['2', 'AC', '1 ms', '1 kb']] }] };
	await updateLanqiao(); await page.locator('h1 a').waitFor();
	await page.waitForFunction(() => document.querySelector('.record-verdict')?.textContent === 'Accepted');
	assert.equal(await page.locator('.spinner').count(), 0, 'final result stops the same page animation');
	assert.equal(await page.locator('.testcase').count(), 2);
	assert.equal(await page.locator('.testcase').first().evaluate((element, node) => element === node, reportNode), true, 'the first result snapshot updates existing cards');
	await assertNaturalRecordFlow();
	assert.ok((await page.locator('.record-info').textContent()).includes('171B'), 'local submitted size survives an omitted official size');
	assert.ok((await page.locator('.record-info').textContent()).includes('C++（g++17）'), 'selected language survives an omitted official label');
	assert.equal(await page.getByRole('link', { name: labels.viewSource }).count(), 1);
	await page.screenshot({ path: path.join(output, 'lanqiao-progress-finished.png'), fullPage: true });
	const retainedState = state, Module = require('module'), originalLoad = Module._load, recordModulePath = require.resolve('../out/views/recordPanel.js'), messagesPath = require.resolve('../out/messages.js');
	let queryAction, explicitReads = 0, chooseAction, notificationActions;
	const manualActions = [];
	const updateFailure = 'Could not update this record. View the official record for the latest result.';
	delete require.cache[recordModulePath]; delete require.cache[messagesPath];
	Module._load = function (id, ...args) {
		if (id === 'vscode') { return {
			l10n: { t: (value, ...args) => (translations[value] ?? value).replace(/\{(\d+)\}/g, (_, index) => args[index]) },
			commands: { executeCommand: async (...args) => { manualActions.push(args); } },
			window: { showWarningMessage: (_message, ...actions) => { notificationActions = actions; return new Promise(resolve => { chooseAction = resolve; }); } }
		}; }
		if (id === './webview') { return { labels: () => labels, Panel: class {
			constructor(_context, value, action) { state = value; queryAction = action; }
			update(value) { Object.assign(state, value); } reveal() { } dispose() { }
		} }; }
		return originalLoad.call(this, id, ...args);
	};
	let explicitPanel;
	try {
		const { RecordPanel } = require(recordModulePath);
		explicitPanel = new RecordPanel({}, [{ site: 'lanqiao', readRecord: async ref => { assert.deepEqual(ref, lanqiaoRecord); if (++explicitReads === 1) { throw new Error('lanqiao-request-failed'); } return retainedState.snapshot; } }], async () => { }, async () => { });
	} finally { Module._load = originalLoad; delete require.cache[recordModulePath]; delete require.cache[messagesPath]; }
	try {
		await explicitPanel.open(lanqiaoRecord, '', undefined, undefined, undefined, retainedState.snapshot);
		assert.equal(explicitReads, 0, 'opening a complete verified snapshot never rereads it automatically');
		await page.goto(url); await page.locator('.record-verdict').waitFor();
		assert.equal(await page.getByRole('button', { name: labels.continueQuery, exact: true }).count(), 0, 'terminal pages have no query button');
		// Exercise the retained internal query route; users recover through the failure notification.
		await queryAction({ action: 'continueQuery' }); await updateLanqiao();
		assert.equal(explicitReads, 1);
		assert.equal(await page.locator('.record-verdict').textContent(), 'Accepted');
		assert.equal(await page.locator('.testcase').count(), 2, 'a failed read retains the verified point cards');
		assert.deepEqual(notificationActions, ['查看官网记录']);
		assert.equal(state.message, translations[updateFailure]);
		chooseAction(notificationActions[0]); await new Promise(resolve => setImmediate(resolve)); await updateLanqiao();
		assert.deepEqual(manualActions, [['_becoder.ojConnect.openSubmissionPage', lanqiaoRecord]]);
		assert.equal(explicitReads, 1, 'the notification opens the official record without running another query');
		assert.equal(await page.getByRole('button', { name: labels.continueQuery, exact: true }).count(), 0);
		assert.equal(await page.locator('.spinner').count(), 0);
	} finally { chooseAction?.(undefined); explicitPanel.dispose(); state = retainedState; }
	state.message = translations[updateFailure];
	await updateLanqiao(); await page.locator('.notice').waitFor();
	assert.equal(await page.locator('.record-verdict').textContent(), 'Accepted');
	assert.equal(await page.locator('.testcase').count(), 2, 'a failed refresh retains the verified point cards');
	assert.equal(await page.getByRole('button', { name: labels.continueQuery }).count(), 0);
	assert.equal(await page.locator('.spinner').count(), 0);
	await page.screenshot({ path: path.join(output, 'lanqiao-verified-refresh-failed.png'), fullPage: true });
	for (const [locale, localLabels] of [['zh-cn', labels], ['en', englishLabels]]) {
		for (const width of [320, 520]) {
			await page.setViewportSize({ width, height: 650 });
			state = { kind: 'record', labels: localLabels, sourceName: '254.cpp', tracking: true, submission: { problem: lanqiaoProblem, phase: 'sending', language: 'C++（g++17）', codeLength: '171 B', groups: [{ name: 'Test Cases', rows: [['1', 'AC', '0 ms', '0 kb']] }] } };
			await updateLanqiao(); await page.locator('h1 a').waitFor({ state: 'detached' });
			const heading = await page.locator('h1').evaluate(element => ({ height: element.getBoundingClientRect().height, line: parseFloat(getComputedStyle(element).lineHeight) }));
			assert.ok(heading.height <= heading.line + 1, 'a pending title does not reserve space for a future record ID');
			await assertNaturalRecordFlow();
			state.record = lanqiaoRecord; state.submission.phase = 'confirming';
			await updateLanqiao(); await page.locator('h1 a').waitFor();
			await assertNaturalRecordFlow();
			const columns = await page.locator('.record-info > div > :last-child').evaluateAll(elements => elements.map(element => element.getBoundingClientRect().x));
			assert.ok(columns.every(value => value === columns[0]), 'metadata values retain a common left edge');
			assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'narrow metadata and long IDs do not overflow horizontally');
			state.tracking = false; state.message = locale === 'zh-cn' ? translations[updateFailure] : updateFailure;
			await updateLanqiao(); await page.locator('.notice').waitFor();
			assert.equal(await page.getByRole('button', { name: localLabels.continueQuery }).count(), 0);
			assert.equal(await page.locator('.testcase').count(), 1, 'failed result reads retain the known report');
			assert.equal(await page.locator('.spinner').count(), 0, 'stopped reads do not leave a busy indicator running');
			await page.screenshot({ path: path.join(output, `lanqiao-result-read-stopped-${locale}-${width}.png`), fullPage: true });
			state.message = undefined;
			state.snapshot = { ref: lanqiaoRecord, phase: 'finished', rawStatus: 'WA', sourceVerification: 'matched', language: 'Official C++', codeLength: '180 B', groups: [{ name: 'Test Cases', rows: [['1', 'WA', '3 ms', '2 kb']] }] };
			await updateLanqiao(); await page.waitForFunction(() => document.querySelector('.record-verdict')?.textContent === 'Wrong Answer');
			assert.ok((await page.locator('.record-info').textContent()).includes('180B'), 'official size takes precedence over submitted metadata');
			assert.ok(!(await page.locator('.record-info').textContent()).includes('171B'));
			assert.ok((await page.locator('.record-info').textContent()).includes('Official C++'));
			assert.ok((await page.locator('.testcase').textContent()).includes('WA'), 'official groups replace the projected report when present');
			assert.equal(await page.locator('.notice').count(), 0);
		}
	}
	for (const [name, snapshot] of [
		['accepted', { phase: 'finished', rawStatus: 'AC', groups: [{ name: 'Test Cases', rows: [['1', 'AC', '0 ms', '0 kb']] }], testCaseSummary: { passed: 1, total: 1 }, time: '0 ms', memory: '0 kb' }],
		['wrong-answer', { phase: 'finished', rawStatus: 'WA', groups: [{ name: 'Test Cases', rows: [['1', 'AC', '22 ms', '1112 kb'], ['2', 'Unknown', '9 ms', '2764 kb']] }], testCaseSummary: { passed: 1, total: 2 } }],
		['summary-only', { phase: 'finished', rawStatus: 'AC', testCaseSummary: { passed: 5, total: 5 } }],
		['unknown', { phase: 'unknown', rawStatus: 'NEW LANQIAO STATUS' }],
		['compile-missing', { phase: 'finished', rawStatus: 'CE', compileSucceeded: false }]
	]) {
		state = { kind: 'record', labels, sourceName: '254.cpp', record: lanqiaoRecord, tracking: false, snapshot: { ref: lanqiaoRecord, language: 'C++（g++17）', source: 'int main(){}\n', sourceVerification: 'matched', ...snapshot } };
		await page.setViewportSize({ width: 520, height: 650 }); await page.goto(url); await page.locator('.record-verdict').waitFor();
		await page.addStyleTag({ content: 'body { --vscode-editor-background:#252931;--vscode-editor-foreground:#bbb;--vscode-font-size:14px;--vscode-font-family:Segoe UI,sans-serif; }' });
		assert.equal(await page.getByText(labels.score, { exact: true }).count(), 0, 'Lanqiao has no fabricated score');
		assert.equal(await page.locator('.testcase').count(), name === 'accepted' ? 1 : name === 'wrong-answer' ? 2 : 0);
		assert.equal(await page.locator('.testCaseData p').count(), 0, 'Lanqiao does not repeat a passed-test count below the testcase heading');
		assert.equal(await page.locator('.testCaseData').count(), name === 'accepted' || name === 'wrong-answer' ? 1 : 0, 'omitting a count-only report leaves no empty testcase section');
		assert.equal(await page.locator('.spinner').count(), 0);
		assert.ok((await page.locator('body').textContent()).includes('C++（g++17）'));
		if (name === 'accepted') { assert.equal(await page.locator('.testcase > div:nth-child(2)').textContent(), 'Accepted'); await page.locator('.testcase').hover(); }
		await page.screenshot({ path: path.join(output, 'lanqiao-' + name + '.png'), fullPage: true });
	}
	await page.goto(url + 'accounts');
	assert.deepEqual(await menuFor('.account'), {}, 'login views never enable problem selection');
	assert.deepEqual(await page.evaluate(() => window.__messages.splice(0)), [{ ready: true }]);
	await page.evaluate(() => { const style = document.createElement('style'); style.nonce = 'fixture'; style.textContent = 'body { background:#1e1e1e;--vscode-foreground:#ddd;--vscode-font-size:13px;--vscode-font-family:Segoe UI,sans-serif;--vscode-textLink-foreground:#4daafc;--vscode-descriptionForeground:#aaa;--vscode-disabledForeground:#777; }'; document.head.append(style); });
	const modeSwitch = page.getByRole('checkbox', { name: 'ACM 模式', exact: true });
	assert.equal(await modeSwitch.isChecked(), false);
	const modeGap = await page.locator('.acm-mode:not(.group-by-contest):not(.statement-on-left)').evaluate(element => element.getBoundingClientRect().top - document.querySelector('[data-site="lanqiao"]').getBoundingClientRect().bottom);
	assert.equal(modeGap, 30, 'the mode switch sits one account row below Lanqiao');
	await modeSwitch.check();
	assert.deepEqual(await page.evaluate(() => window.__messages.splice(0)), [{ action: 'setAcmMode', enabled: true }]);
	await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { acmMode: false } })));
	assert.equal(await modeSwitch.isChecked(), false, 'external config updates the existing checkbox');
	await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { acmMode: true } })));
	const contestSwitch = page.getByRole('checkbox', { name: '按比赛创建子文件夹', exact: true });
	assert.equal(await contestSwitch.isChecked(), true);
	const contestGap = await page.locator('.group-by-contest').evaluate(element => element.getBoundingClientRect().top - document.querySelector('.acm-mode:not(.group-by-contest):not(.statement-on-left)').getBoundingClientRect().bottom);
	assert.equal(contestGap, 0, 'contest folders follow ACM in the same row style');
	await contestSwitch.uncheck();
	assert.deepEqual(await page.evaluate(() => window.__messages.splice(0)), [{ action: 'setGroupByContest', enabled: false }]);
	await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { groupByContest: true } })));
	assert.equal(await contestSwitch.isChecked(), true, 'external settings update the existing contest checkbox');
	const placementSwitch = page.getByRole('checkbox', { name: '题面显示在左侧', exact: true });
	assert.equal(await placementSwitch.isChecked(), false);
	const placementGap = await page.locator('.statement-on-left').evaluate(element => element.getBoundingClientRect().top - document.querySelector('.group-by-contest').getBoundingClientRect().bottom);
	assert.equal(placementGap, 0, 'reading position follows contest folders in the same row style');
	await placementSwitch.check();
	assert.deepEqual(await page.evaluate(() => window.__messages.splice(0)), [{ action: 'setStatementOnLeft', enabled: true }]);
	await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { statementOnLeft: false } })));
	assert.equal(await placementSwitch.isChecked(), false, 'external settings update the reading-side checkbox');
	for (const selector of ['.status', '.account img']) { for (const element of await page.locator(selector).all()) { await element.click(); } }
	assert.deepEqual(await page.evaluate(() => window.__messages), [], 'status text and logos remain inert');
	assert.equal(await page.locator('[data-site="codeforces"] button').isDisabled(), false);
	assert.equal(await page.locator('[data-site="codeforces"]').getAttribute('data-state'), 'unknown');
	assert.equal(await page.locator('[data-site="lanqiao"] button').isDisabled(), true);
	for (const icon of await page.locator('.account img').all()) {
		assert.equal(await icon.evaluate(element => getComputedStyle(element).opacity), '1');
		assert.equal(await icon.evaluate(element => getComputedStyle(element).filter), 'none');
	}
	await page.getByRole('button', { name: 'AtCoder', exact: true }).click();
	assert.deepEqual(await page.evaluate(() => window.__messages), [{ site: 'atcoder' }]);
	await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { rows: [{ site: 'atcoder', state: 'signed-in', checkState: 'complete', text: '已登录 · fixture-user' }] } })));
	assert.equal(await page.locator('[data-site="atcoder"] img').evaluate(element => getComputedStyle(element).opacity), '1');
	assert.equal(await page.locator('[data-site="atcoder"] .status').textContent(), '已登录 · fixture-user');
	for (const width of [240, 320, 500]) { await page.setViewportSize({ width, height: 300 }); await page.screenshot({ path: path.join(output, 'accounts-' + width + '.png') }); }
	const accountOffsets = () => page.locator('.account img, .account button, .acm-mode input').evaluateAll(elements => elements.map(element => element.getBoundingClientRect().left));
	const wideOffsets = await accountOffsets();
	for (const width of [221, 220, 170, 500]) {
		await page.setViewportSize({ width, height: 300 });
		assert.deepEqual(await accountOffsets(), wideOffsets, 'narrowing the sidebar keeps site icons, names and checkboxes aligned');
	}
	for (const locale of ['en', 'zh-cn']) {
		for (const checkState of ['checking', 'failed']) {
			const text = value => locale === 'en' ? value : translations[value];
			await page.goto(url + `accounts?locale=${locale}&check=${checkState}`);
			const expected = text(checkState === 'checking' ? 'Checking…' : 'Temporarily unable to confirm');
			assert.deepEqual(await page.locator('.status').allTextContents(), Array(5).fill(expected), 'SSR exposes the current probe state in both locales');
			assert.equal(await page.locator(`[data-state="unknown"][data-check-state="${checkState}"]`).count(), 5);
			const checking = checkState === 'checking';
			assert.equal(await page.locator('.spinner:visible').count(), checking ? 5 : 0);
			assert.equal(await page.locator('[role="status"][aria-busy="true"]').count(), checking ? 5 : 0);
			const nextState = checking ? 'failed' : 'checking';
			const nextText = text(nextState === 'checking' ? 'Checking…' : 'Temporarily unable to confirm');
			await page.evaluate(({ checkState, text }) => window.dispatchEvent(new MessageEvent('message', { data: { rows: [{ site: 'lanqiao', state: 'unknown', checkState, text }] } })), { checkState: nextState, text: nextText });
			assert.equal(await page.locator('[data-site="lanqiao"]').getAttribute('data-check-state'), nextState);
			assert.equal(await page.locator('[data-site="lanqiao"] .status').textContent(), nextText);
			assert.equal(await page.locator('[data-site="lanqiao"] .status').getAttribute('title'), nextText);
			assert.equal(await page.locator('[data-site="lanqiao"] .status').getAttribute('aria-busy'), String(!checking));
			assert.equal(await page.locator('.spinner:visible').count(), checking ? 4 : 1, 'a result only stops its own spinner');
			assert.equal(await page.locator('[data-site="lanqiao"] .spinner').evaluate(element => element.getAnimations().length), checking ? 0 : 1);
			await page.getByRole('button', { name: '蓝桥', exact: true }).click();
			assert.deepEqual(await page.evaluate(() => window.__messages.filter(message => message.site)), [{ site: 'lanqiao' }]);
			await page.screenshot({ path: path.join(output, `accounts-${locale}-${checkState}.png`) });
			await page.goto(url + `accounts?locale=${locale}&check=${checkState}&account=retained`);
			const retained = page.locator('[data-site="luogu"] .status');
			const identity = text('Signed in') + ' · fixture-user';
			assert.equal(await retained.locator('.identity').textContent(), identity, 'a confirmed identity is stable during automatic checks');
			assert.equal(await page.locator('.confirmation').count(), 0, 'neither type of check adds a permanent account marker');
			const detail = '\n' + text('Last confirmed:') + ' ' + new Date(accountConfirmedAt).toLocaleString() + '\n' + text('Showing the last confirmed account. Could not verify it this time.');
			assert.equal(await retained.getAttribute('title'), identity + (checking ? '' : detail));
			assert.equal(await retained.getAttribute('aria-label'), checking ? text('Checking…') + ' ' + identity : identity + detail);
			await page.screenshot({ path: path.join(output, `accounts-${locale}-${checkState}-retained.png`) });
			await page.goto(url + `accounts?locale=${locale}&check=${checkState}&account=retained&long=1`);
			const longIdentity = text('Signed in') + ' · fixture-user-with-a-long-account-name-0123456789';
			assert.deepEqual(await page.locator('.status').allTextContents(), Array(5).fill(longIdentity));
			assert.deepEqual(await page.locator('.status').evaluateAll(elements => elements.map(element => element.title)), Array(5).fill(longIdentity + (checking ? '' : detail)));
			for (const colorScheme of ['light', 'dark']) {
				await page.emulateMedia({ colorScheme, reducedMotion: 'no-preference' });
				for (const width of [200, 240, 320, 500]) {
					await page.setViewportSize({ width, height: 320 });
					assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
					if (width <= 320) {
						assert.ok(await page.locator('.identity').evaluateAll(elements => elements.every(element => element.scrollWidth > element.clientWidth && element.clientWidth > 0 && getComputedStyle(element).textOverflow === 'ellipsis')));
					}
					assert.equal(await page.locator('.spinner:visible').count(), checking ? 5 : 0);
					if (checking) {
						assert.ok(await page.locator('.spinner').evaluateAll((elements, expected) => elements.every(element => {
							const style = getComputedStyle(element), rect = element.getBoundingClientRect();
							return element.getAttribute('aria-hidden') === 'true' && style.borderTopColor === expected && style.width === '12px' && rect.left >= 0 && rect.right <= innerWidth && element.getAnimations().some(animation => animation.playState === 'running');
						}), colorScheme === 'dark' ? 'rgb(77, 170, 252)' : 'rgb(0, 95, 184)'));
					}
					await page.screenshot({ path: path.join(output, `accounts-${locale}-${checkState}-${colorScheme}-${width}.png`) });
				}
			}
			if (checking) {
				await page.emulateMedia({ reducedMotion: 'reduce' });
				assert.equal(await page.locator('.spinner:visible').count(), 5, 'reduced motion keeps a static checking cue');
				assert.ok(await page.locator('.spinner').evaluateAll(elements => elements.every(element => !element.getAnimations().length)));
				await page.emulateMedia({ reducedMotion: 'no-preference' });
				await page.evaluate(() => document.body.classList.add('vscode-reduce-motion'));
				assert.ok(await page.locator('.spinner').evaluateAll(elements => elements.every(element => !element.getAnimations().length)));
			}
		}
	}
	assert.deepEqual(errors, []);
	console.log(JSON.stringify({ passed: true, sites: 5, acmMode: true, acmLiveToggle: true, acmRecreation: true, acmLanqiaoReceipt: true, stoppedResultQuery: true, copyIcons: true, math: true, samplesPreserved: true, hostileMarkupRejected: true, fixedActions: true, metadata: true, judgingAnimation: true, terminalStopsAnimation: true, narrowSubmission: true }));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
