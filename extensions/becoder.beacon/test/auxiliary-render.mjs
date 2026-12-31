/* Copyright (c) BeCoder contributors. Licensed under MIT. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import offlineDictionary from '../dist-test/offlineDictionary.cjs';

// The workbench owns panel geometry and focus grants. Exercise only the actual Webview bundle here.
const root = path.resolve(import.meta.dirname, '..');
const dist = path.resolve(process.env.BEACON_RENDER_DIST ?? path.join(root, 'dist'));
const output = path.resolve(process.env.BEACON_RENDER_OUTPUT ?? path.join(root, '../../tmp/beacon-render'));
fs.mkdirSync(output, { recursive: true });
const instance = 'window-1';
const quote = { id: 'q', generation: 0, title: '引用追问', kind: 'quote', source: '倒序枚举容量，可以保证每个物品最多只选一次。', messages: [], draft: '', draftRevision: 0, unread: false, busy: false };
const browser = await chromium.launch({ headless: true });
const errors = [];

async function fixture(language = 'zh-CN', width = 538, height = 544) {
	const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
	page.setDefaultTimeout(4000);
	page.on('pageerror', error => errors.push(error.message));
	await page.route('**/*', async route => {
		const url = new URL(route.request().url());
		if (url.origin !== 'http://127.0.0.1') {
			errors.push(`Unexpected request: ${url.origin}`);
			return route.abort();
		}
		if (url.pathname === '/') {
			return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="${language}"><head><meta charset="utf-8">
				<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-fixture' 'wasm-unsafe-eval'; worker-src blob:; connect-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:">
				<link rel="stylesheet" href="/beacon.css"><style>
				:root{--vscode-font-family:'Segoe UI','Microsoft YaHei UI',sans-serif;--vscode-editor-font-family:Consolas,monospace;--vscode-foreground:#d9dde4;--vscode-sideBar-background:#21252b;--vscode-editor-background:#282c34;--vscode-input-background:#2a2e35;--vscode-descriptionForeground:#a4adba;--vscode-focusBorder:#68b7ff;--vscode-textLink-foreground:#68b7ff;--vscode-errorForeground:#ff766e;--vscode-widget-border:#ffffff14;--vscode-list-hoverBackground:#ffffff10;--vscode-input-foreground:var(--vscode-foreground)}
				</style></head><body class="vscode-dark" data-surface="auxiliary" data-instance="${instance}"><div id="root"></div><script nonce="fixture" src="/beacon.js"></script></body></html>` });
		}
		const file = path.resolve(dist, '.' + url.pathname);
		if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
			errors.push(`Missing resource: ${url.pathname}`);
			return route.abort();
		}
		return route.fulfill({ path: file });
	});
	await page.addInitScript(() => {
		window.actions = [];
		window.acquireVsCodeApi = () => ({ postMessage: action => window.actions.push(action) });
		window.focusCalls = 0;
		const focus = HTMLTextAreaElement.prototype.focus;
		HTMLTextAreaElement.prototype.focus = function (...args) { window.focusCalls++; focus.apply(this, args); };
	});
	await page.goto('http://127.0.0.1/');
	await page.waitForFunction(() => window.actions.length);
	const actions = () => page.evaluate(() => window.actions.splice(0));
	assert.deepEqual(await actions(), [{ type: 'ready', instance }]);
	const deliver = (...messages) => page.evaluate(async messages => {
		for (const data of messages) { window.dispatchEvent(new MessageEvent('message', { data })); }
		await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
	}, messages);
	let revision = 0;
	const show = (tabs, options = {}, ...events) => deliver({ type: 'auxiliaryView', instance, revision: ++revision, activeId: tabs[0]?.id, tabs, ...options }, ...events);
	return { page, actions, show, deliver, input: page.getByRole('textbox'), focusCalls: () => page.evaluate(() => window.focusCalls) };
}

async function checkFocus() {
	const { page, actions, show, deliver, input, focusCalls } = await fixture();
	const focus = { type: 'focus', instance };
	await show([{ ...quote, source: 'other window' }], { instance: 'other' });
	assert.equal(await input.count(), 0);
	await deliver(focus);
	await show([quote]);
	assert.ok((await page.locator('body').innerText()).includes(quote.source), 'The auxiliary surface must display the frozen quote, not main chat');
	assert.deepEqual(await actions(), [], 'Opening a quote must not request an answer');
	assert.equal(await focusCalls(), 0);
	await show([quote], {}, focus);
	assert.ok(await input.evaluate(element => element === document.activeElement));
	await input.evaluate(element => element.blur());
	await page.evaluate(() => Object.defineProperty(document, 'hidden', { value: true, configurable: true }));
	await deliver(focus);
	await page.evaluate(() => { delete document.hidden; window.dispatchEvent(new Event('focus')); });
	await show([quote], { focus: 1 });
	await deliver({ ...focus, instance: 'foreign' });
	await show([{ ...quote, source: 'stale' }], { revision: 1 });
	await show([{ ...quote, source: 'other window' }], { instance: 'other' });
	assert.equal(await focusCalls(), 1);
	assert.ok((await page.locator('body').innerText()).includes(quote.source));
	await page.getByRole('article').focus();
	await deliver(focus);
	assert.equal(await focusCalls(), 1, 'Do not displace the current reading target');
	await input.click();
	await input.fill('问');
	await input.dispatchEvent('compositionstart');
	await deliver(focus);
	await input.press('Enter');
	await input.dispatchEvent('compositionend');
	await show([quote]);
	assert.equal(await focusCalls(), 1, 'No deferred focus after IME composition');
	await input.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true });
	await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
	await input.press('Shift+Enter');
	assert.ok((await input.inputValue()).includes('\n'));
	assert.ok((await actions()).every(action => action.type === 'draft'));
	await page.close();
}

async function checkActivation() {
	const { page, show, deliver, actions, input, focusCalls } = await fixture();
	const focus = { type: 'focus', instance };
	await show([quote, translation], {}, focus);
	assert.equal(await focusCalls(), 1, 'First projection and activation can arrive in one commit');
	await input.evaluate(el => el.blur());
	await deliver(focus, { type: 'auxiliaryView', instance, revision: 2, activeId: 't', tabs: [quote, translation] });
	assert.equal(await focusCalls(), 1, 'Do not forward a pending activation to a different tab');
	await input.click();
	await input.dispatchEvent('compositionstart');
	await input.fill('comp');
	await show([quote, translation], { revision: 3 });
	await input.fill('new');
	await input.press('Enter');
	assert.deepEqual(await actions(), [
		{ type: 'draft', instance, tabId: 't', text: 'comp', draftRevision: 1 },
		{ type: 'draft', instance, tabId: 'q', text: 'new', draftRevision: 1 },
		{ type: 'send', instance, tabId: 'q', text: 'new', draftRevision: 1 }
	], 'A composition belongs to its original editor only');
	await page.close();
}

const diagnostic = {
	...quote, id: 'd', kind: 'diagnostic', title: '报错分析', source: "expected ';' before 'return'",
	messages: [{ role: 'assistant', text: '## 第 13 行末尾少了一个分号\n\n红色波浪线虽然标在 `return` 上，但问题出在上一行。输出语句还没结束，编译器就读到了下一条语句。\n\n```cpp\ncout << dp[W] << \'\\n\';\nreturn 0;\n```\n\n这里的 $dp[W]$ 表示容量为 $W$ 时的最优值。' }]
};
const translation = {
	...quote, id: 't', kind: 'translation', title: '划词翻译', source: 'Each item can be chosen at most once.',
	messages: [{ role: 'assistant', text: '每件物品最多只能选择一次。' }]
};
const word = { ...quote, id: 'w', kind: 'word', title: 'graph', source: '“graph”' };

const models = {
	type: 'auxiliaryModels', instance, revision: 1,
	connection: { provider: 'deepseek', model: 'flash', displayName: 'DeepSeek Flash', revision: 7, loading: false,
		choices: [{ provider: 'deepseek', id: 'flash', name: 'DeepSeek Flash' }, { provider: 'deepseek', id: 'chat', name: 'DeepSeek Chat' }] }
};

async function checkAnswerActions() {
	const { page, actions, show, input } = await fixture('zh-CN', 600, 500);
	const date = new Date();
	date.setHours(17, 25, 0, 0);
	const answer = { role: 'assistant', turnIndex: 0, text: '倒序更新时，只有上一轮的状态会参与转移。', createdAt: date.getTime() };
	const tab = { ...quote, generation: 3, messages: [{ role: 'user', text: '为什么要倒序？' }, answer] };
	await show([tab], {}, models);
	const row = page.locator('.assistant-actions');
	const time = row.locator('time');
	const redo = row.getByRole('button', { name: '重新回答' });
	assert.deepEqual(await row.evaluate(el => Array.from(el.children, item => item.tagName)), ['BUTTON', 'BUTTON', 'TIME']);
	assert.equal(await time.isVisible(), false);
	await page.locator('.aux-response p').hover();
	await time.waitFor({ state: 'visible' });
	assert.equal(await time.innerText(), '17:25');
	await page.screenshot({ path: path.join(output, 'auxiliary-answer-actions.png') });
	await input.hover();
	await time.waitFor({ state: 'hidden' });
	await redo.focus();
	await time.waitFor({ state: 'visible' });
	await redo.click();
	assert.deepEqual(await actions(), [{ type: 'regenerate', instance, tabId: 'q', generation: 3, index: 0 }]);
	await show([tab], { blocked: '正在保存用户行为上下文' });
	assert.ok(await redo.isDisabled());
	await show([{ ...tab, busy: true, messages: [...tab.messages, { role: 'assistant', text: '生成中' }] }]);
	assert.ok(await redo.isDisabled());
	assert.equal(await row.count(), 1);
	await show([{ ...translation, messages: [{ ...translation.messages[0], turnIndex: 0 }] }]);
	assert.equal(await row.count(), 0);
	await show([{ ...translation, generation: 5, messages: [...translation.messages, tab.messages[0], { ...answer, turnIndex: 1 }] }]);
	await redo.click();
	assert.deepEqual(await actions(), [{ type: 'regenerate', instance, tabId: 't', generation: 5, index: 1 }]);
	await show([{ ...diagnostic, generation: 1, messages: [answer] }]);
	assert.equal(await page.getByRole('button', { name: '复制回复' }).count(), 1);
	assert.ok(await redo.isEnabled());
	await page.close();
}

async function checkReadingMenu() {
	const { page, actions, show, input } = await fixture();
	const menu = selector => page.locator(selector).first().evaluate(element => {
		const selection = window.getSelection();
		selection.selectAllChildren(element);
		element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
		return JSON.parse(document.body.dataset.vscodeContext ?? '{}');
	});
	const expectCapture = async (selector, part, text, quoteTab = false) => {
		const data = await menu(selector);
		const [capture] = await actions();
		assert.equal(capture.type, 'captureSelection');
		assert.deepEqual(data, { beCoderAuxiliarySelection: true, beCoderCaptureId: capture.captureId, ...(quoteTab && { beCoderAuxiliaryQuote: true }) });
		assert.match(capture.captureId, /^[\da-f-]{36}$/i);
		assert.equal(capture.part, part);
		assert.equal(capture.text, text);
	};
	const completed = { ...translation, messages: [{ ...translation.messages[0], turnIndex: 0 },
		{ role: 'user', text: 'question' }, { role: 'assistant', text: 'answer', turnIndex: 1 },
		{ role: 'assistant', text: 'partial' }] };
	await show([completed]);
	await expectCapture('.aux-original .aux-selection', 'source', translation.source);
	await expectCapture('.aux-translation .aux-selection', 0, translation.messages[0].text);
	await expectCapture('.aux-response p', 1, 'answer');
	for (const selector of ['.user-content', '.aux-response:not([data-aux-part]) p', '.aux-copy', '.assistant-actions', 'textarea']) {
		assert.deepEqual(await menu(selector), {});
		assert.deepEqual(await actions(), [{ type: 'clearSelection', instance, tabId: 't' }]);
	}
	await page.getByRole('article').focus();
	await show([quote, completed], {}, { type: 'focus', instance });
	assert.ok(await input.evaluate(element => document.activeElement === element));
	assert.equal(await page.locator('.aux-label').innerText(), '引用内容');
	await expectCapture('.aux-quote .aux-selection', 'source', quote.source, true);
	await show([{ ...quote, messages: [{ role: 'assistant', text: 'answer', turnIndex: 0 }] }]);
	await expectCapture('.aux-response p', 0, 'answer', true);
	await show([{ ...word, dictionary: { word: 'graph', senses: [], examples: [{ en: 'A graph', zh: '一张图', sourceIds: ['a'] }],
		sources: [{ id: 'a', title: 'source' }] }, wordChoice: { index: 0, listRevision: 1, selectionRevision: 0, options: [{ word: 'graph', relations: ['exact'] }] } }]);
	await expectCapture('.aux-dictionary p span[lang="en"]', 'card', 'A graph');
	assert.deepEqual(await menu('.aux-sources p'), {});
	await actions();
	const preview = { ...word, dictionary: { word: 'graph', senses: [], sources: [], contest: [{ id: 'c', text: '图结构', sourceIds: [] }] },
		wordChoice: { index: 0, listRevision: 2, selectionRevision: 0, options: [{ word: 'graph', relations: ['exact'] }] } };
	const online = (status, entry) => show([{ ...preview, general: { status, query: 'graph', localError: false, entry } }]);
	await online('loading');
	assert.equal(await page.locator('.aux-online button').count(), 0);
	await online('quota');
	await page.getByRole('button', { name: '词典设置' }).click();
	assert.deepEqual(await actions(), [{ instance, tabId: word.id, type: 'dictionarySettings' }]);
	await online('hit', { word: 'graph', ukIpa: '/test/', senses: [{ pos: 'n.', text: '图表' }], forms: [], phrases: [],
		examples: Array.from({ length: 4 }, (_, i) => ({ en: `Example ${i}`, zh: `示例 ${i}` })) });
	assert.deepEqual((await page.locator('.aux-dictionary h3').allTextContents()).slice(0, 2), ['算法竞赛释义', '通用释义']);
	assert.ok(await page.getByText('Example 3').isHidden());
	await page.locator('.aux-online summary').click();
	assert.ok(await page.getByText('Example 3').isVisible());
	await expectCapture('.aux-contest p', 'card', '图结构');
	assert.deepEqual(await menu('.aux-online .aux-senses p'), {});
	assert.deepEqual(await actions(), [{ type: 'clearSelection', instance, tabId: word.id }]);
	await page.evaluate(() => {
		const local = document.querySelector('.aux-contest p'), remote = document.querySelector('.aux-online .aux-senses p');
		window.getSelection().setBaseAndExtent(local.firstChild, 0, remote.firstChild, 1);
		local.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
	});
	assert.deepEqual(await actions(), [{ type: 'clearSelection', instance, tabId: word.id }]);
	await page.close();
}

async function checkModelPicker() {
	const { page, actions, show, deliver, input } = await fixture('en', 318, 238);
	const choices = [...models.connection.choices, ...Array.from({ length: 20 }, (_, i) => ({ provider: 'custom', id: String(i), name: 'Long model name '.repeat(4) + i }))];
	await show([quote], {}, { ...models, connection: { ...models.connection, choices } });
	await input.fill('keep this draft');
	await actions();
	const trigger = page.locator('.model-label'), menu = page.locator('.model-picker-menu');
	await trigger.click();
	const box = await menu.boundingBox();
	assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 318 && box.y + box.height <= 238, JSON.stringify(box));
	assert.ok(await menu.evaluate(el => el.scrollHeight > el.clientHeight));
	assert.ok(await menu.locator('button').first().locator('svg').isVisible());
	await page.keyboard.press('Escape');
	assert.ok(await menu.isHidden());
	assert.ok(await trigger.evaluate(el => document.activeElement === el));
	await trigger.click();
	await menu.getByText('DeepSeek Chat', { exact: false }).first().click();
	assert.deepEqual(await actions(), [{ type: 'selectModel', instance, tabId: 'q', index: 1, modelRevision: 7 }]);
	await deliver({ ...models, revision: 2, connection: { ...models.connection, loading: true } });
	assert.ok(await page.locator('.send').isDisabled());
	await input.press('Enter');
	const changed = { ...models.connection, model: 'chat', displayName: 'DeepSeek Chat', revision: 8 };
	await deliver({ ...models, revision: 3, connection: changed }, models, { ...models, instance: 'other', revision: 4 });
	assert.equal(await trigger.getAttribute('aria-label'), 'DeepSeek Chat');
	assert.equal(await input.inputValue(), 'keep this draft');
	assert.ok(await page.locator('.send').isEnabled());
	assert.deepEqual(await actions(), [], 'Changing models never sends or replays a draft');
	await trigger.click();
	await menu.getByText('Manage models').click();
	await deliver({ ...models, revision: 4, connection: { ...changed, choices: [], model: '', displayName: '' } });
	await trigger.click();
	assert.ok(await menu.isHidden());
	assert.deepEqual(await actions(), Array(2).fill({ type: 'settings', instance, tabId: 'q' }));
	await page.close();
}

async function checkComposerFocus() {
	const { page, show, input } = await fixture();
	await show([quote], {}, models);
	const border = () => page.locator('.aux-composer').evaluate(el => {
		const read = () => {
			// Reduced motion still gives transitions a nonzero duration.
			el.getAnimations().forEach(animation => animation.finish());
			const style = getComputedStyle(el);
			return [style.borderColor, style.boxShadow];
		};
		const auxiliary = read();
		// Compare the same focus state against the chat composer's shared CSS.
		el.classList.remove('aux-composer');
		const chat = read();
		el.classList.add('aux-composer');
		return { auxiliary, chat };
	});
	for (const foreground of ['#d9dde4', '#242424']) {
		await page.evaluate(value => document.documentElement.style.setProperty('--vscode-foreground', value), foreground);
		const idle = await border();
		await input.click();
		const focused = await border();
		assert.deepEqual(focused.auxiliary, focused.chat, 'Follow-up focus matches chat, not the theme focus ring');
		assert.deepEqual(idle.auxiliary, idle.chat);
		assert.notDeepEqual(focused.auxiliary, idle.auxiliary);
		await input.blur();
		assert.deepEqual(await border(), idle);
	}
	await page.close();
}

async function checkCompactPanel() {
	const { page, show } = await fixture('zh-CN', 598, 358);
	const tabs = [{ ...translation, source: 'permission。', messages: [{ role: 'assistant', text: '许可。' }] }, diagnostic];
	await show(tabs, {}, models);
	const article = page.getByRole('article');
	const motion = () => article.evaluate(el => getComputedStyle(el).animationName);
	assert.equal(await motion(), 'none');
	assert.equal(await page.locator('.composer-toolbar > span svg').count(), 0);
	assert.equal(await page.locator('.model-picker-name').innerText(), 'DeepSeek Flash');
	const picker = await page.locator('.model-label').boundingBox();
	const send = await page.locator('.model-picker + .send').boundingBox();
	assert.ok(Math.abs(send.x - (picker.x + picker.width) - 6) < 1, 'Picker sits directly beside Send');
	const text = await article.locator('.aux-translation .aux-selection').boundingBox();
	const viewport = await article.boundingBox();
	assert.ok(text.y + text.height <= viewport.y + viewport.height, 'Both short lines fit above the composer');
	await page.screenshot({ path: path.join(output, 'auxiliary-compact.png') });
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await show(tabs, { activeId: diagnostic.id });
	assert.notEqual(await motion(), 'none');
	await article.evaluate(el => { el.getAnimations().forEach(animation => animation.finish()); });
	await show(tabs, { activeId: diagnostic.id });
	assert.equal(await article.evaluate(el => el.getAnimations().length), 0, 'Stream snapshots must not replay tab motion');
	await page.evaluate(() => document.body.classList.add('vscode-reduce-motion'));
	await show(tabs);
	assert.equal(await motion(), 'none');
	await page.close();
}

async function checkContent() {
	const { page, actions, show } = await fixture();
	const read = page.getByRole('article');
	const text = () => read.innerText();
	const screenshot = name => page.screenshot({ path: path.join(output, `auxiliary-${name}.png`) });
	const tabs = [diagnostic, translation, quote];
	await show(tabs);
	assert.equal(await read.locator('.code-block').count(), 1, 'GCC answer should reuse the Beacon code renderer');
	assert.ok((await text()).includes(diagnostic.source));
	assert.equal(await read.locator('.katex').count(), 2);
	await read.locator('.code-line').first().waitFor();
	assert.equal(await read.locator('.aux-diagnostic').getByRole('button', { name: '复制回复' }).count(), 1, 'Keep the diagnostic copy action in the source row');
	await screenshot('diagnostic');
	await show(tabs, { activeId: 't' });
	assert.ok((await text()).includes(translation.source) && (await text()).includes('译文') && (await text()).includes(translation.messages[0].text));
	await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.copied = value; } } }));
	await page.getByRole('button', { name: '复制译文' }).click();
	assert.equal(await page.evaluate(() => window.copied), translation.messages[0].text);
	const sample = 'Width \\(8\\) and \\(a_i^2\\); 8 8.\n\nNext paragraph.';
	await show([{ ...translation, source: sample, messages: [{ role: 'assistant', text: '宽度 \\(8\\)，公式 \\(a_i^2\\)；8 8.\n\n下一段。' }] }]);
	for (const selector of ['.aux-original', '.aux-translation']) {
		const block = read.locator(selector);
		assert.deepEqual(await block.locator('annotation').allTextContents(), ['8', 'a_i^2']);
		assert.ok((await block.innerText()).includes('8 8.\n\n'));
	}
	assert.equal(await page.getByRole('button', { name: '关闭所有标签页和辅助窗口' }).count(), 1);
	await screenshot('translation');
	await show(tabs, { activeId: 'q' });
	await screenshot('quote');
	const code = '  a\\(x\\)\n  b';
	const proof = '证明\n\n当 \\(i \\ne j\\) 时，满足 \\(x \\equiv a_i \\pmod{n_i}\\)。\n\n\\[\\begin{aligned}x&=\\sum_{i=1}^k a_i\\\\&=b\\end{aligned}\\]\n\n' + code;
	await show([{ ...quote, source: proof, blocks: [{ kind: 'heading', start: 0, end: 2 }, { kind: 'code', start: proof.length - code.length, end: proof.length }] }]);
	const preview = read.locator('.aux-quote');
	assert.equal(await preview.locator('h3').textContent({ timeout: 1500 }), '证明');
	assert.equal(await preview.locator('pre').textContent(), code);
	assert.equal(await preview.locator('.katex').count(), 3);
	assert.equal(await preview.locator('.katex-display').count(), 1);
	assert.equal(await preview.evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
	await screenshot('quote-proof');
	await show([{ ...quote, source: `\\[${'x+'.repeat(100)}y\\]` }]);
	assert.ok(await preview.locator('.katex-display').evaluate(node => node.scrollWidth > node.clientWidth));
	assert.ok(await read.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
	await show([{ ...word, busy: true, generation: 1 }]);
	assert.ok((await text()).includes(word.source));
	assert.equal(await read.getByRole('button').count(), 0, 'A lookup in progress is not a miss');
	{
		const notice = '词典暂不可用';
		await show([{ ...word, notice, plain: true, retry: true, settings: true }]);
		assert.ok((await text()).includes(notice));
		assert.equal(await read.locator('.aux-dictionary').count(), 0);
		assert.equal(await read.getByRole('button', { name: '使用普通翻译' }).count(), 1);
	}
	const missing = { ...word, plain: true, retry: true, settings: true };
	await show([missing], {}, { ...models, connection: { ...models.connection, loading: true } });
	assert.ok(await read.getByRole('button', { name: '使用普通翻译' }).isDisabled());
	await show([missing], {}, { ...models, revision: 2 });
	assert.deepEqual(await actions(), [], 'No automatic fallback');
	for (const [name, type] of [['使用普通翻译', 'translatePlain'], ['重试', 'retry'], ['设置', 'settings']]) {
		await read.getByRole('button', { name }).click();
		assert.deepEqual(await actions(), [{ type, instance, tabId: 'w' }]);
	}
	await show([{ ...word, kind: 'translation', retry: true }]);
	await page.getByRole('textbox').fill('继续');
	await page.getByRole('textbox').press('Enter');
	assert.deepEqual((await actions()).map(action => action.type), ['draft'], 'Follow-ups require a translation');
	await show([{ ...word, kind: 'translation', messages: [{ role: 'assistant', text: '图形' }] }]);
	assert.match(await text(), /原文.*“graph”.*译文.*图形/s);
	assert.equal(await read.getByRole('button', { name: '使用普通翻译' }).count(), 0);
	await page.getByRole('textbox').press('Enter');
	assert.deepEqual(await actions(), [
		{ type: 'send', instance, tabId: 'w', text: '继续', draftRevision: 1 }
	]);
	await show([{ ...quote, source: '<img src="https://example.org/untrusted">', messages: [{ role: 'assistant', text: '[unsafe](command:invalid) ![image](https://example.org/image)' }] }]);
	assert.equal(await read.locator('img, a[href^="command:"]').count(), 0);
	assert.ok((await text()).includes('<img'));
	await page.close();
}

// Only the active projection from the built-in dictionary crosses the Webview boundary.
function projectWord(source, candidates, index, listRevision) {
	const options = candidates.map(({ card, relations }) => ({ word: card.word, relations }));
	return { ...word, source, title: source, dictionary: candidates[index].card, wordChoice: { index, listRevision, selectionRevision: 0, options } };
}

async function checkDictionarySamples(root) {
	const { page, show, actions } = await fixture();
	const card = page.locator('.aux-dictionary');
	const queries = ['graph', 'edge', 'heap', 'permutation', 'constraint', 'algorithm', 'array', 'queue', 'path', 'Statement',
		'distinct', 'consecutive', 'relax', 'umbrella', 'vertices', 'indices', 'queries', 'matrices', 'chosen', 'leaves'];
	const lookupIndex = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf8'));
	const headwords = new Set(Object.keys(lookupIndex).filter(key => lookupIndex[key].some(entry => entry.id === key)));
	const covered = new Set(queries.flatMap(raw => lookupIndex[raw.toLowerCase()].map(entry => entry.id)));
	queries.push(...[...headwords].filter(key => !covered.has(key)));
	const seen = new Set();
	for (const [revision, raw] of queries.entries()) {
		const result = await offlineDictionary.lookupWord(root, raw.toLowerCase(), new AbortController().signal);
		assert.equal(result.kind, 'hit', raw);
		const { candidates } = result;
		const options = candidates.map(({ card }) => card.word);
		if (headwords.has(raw)) { assert.equal(options[0], raw); }
		if (raw === 'given') { assert.deepEqual(options, ['given', 'give']); }
		if (raw === 'queries') { assert.deepEqual(options, ['query']); }
		if (raw === 'increasing') { assert.deepEqual(options, ['increasing', 'increase']); }
		if (raw === 'decreasing') { assert.deepEqual(options, ['decreasing', 'decrease']); }
		if (raw === 'chosen') { assert.deepEqual(options, ['chosen', 'choose']); }
		if (raw === 'leaves') { assert.deepEqual(options, ['leaf', 'leave']); }
		for (const [index, { card: entry }] of candidates.entries()) {
			seen.add(entry.word);
			await show([projectWord(raw, candidates, index, revision + 1)]);
			assert.equal(await card.locator('h2').innerText(), entry.word);
			const text = await card.textContent();
			if (raw !== entry.word) { assert.equal(await card.locator('.aux-word-raw').innerText(), raw); }
			if (raw === 'Statement') { assert.match(await card.locator('.aux-relation').innerText(), /精确匹配/); }
			const group = card.getByRole('group', { name: '切换词头' });
			assert.equal(await group.count(), Number(options.length > 1));
			assert.deepEqual(await group.getByRole('button').allTextContents(), options.length > 1 ? options : []);
			if (options.length > 1) { assert.equal(await group.getByRole('button', { pressed: true }).innerText(), entry.word); }
			assert.equal(await card.locator('.aux-ipa').count(), Number(!!(entry.ukIpa || entry.usIpa)), entry.word);
			assert.deepEqual(await card.locator('.aux-ipa [lang]').allTextContents(), [entry.ukIpa, entry.usIpa].filter(Boolean));
			assert.deepEqual(await card.locator('h3').allTextContents(), [
				entry.contest?.length && '算法竞赛释义', '通用释义', entry.forms?.length && '词形变化',
				entry.examples?.length && '双语例句', '来源'
			].filter(Boolean), entry.word);
			assert.deepEqual(await card.locator('i').allTextContents(), [...new Set(entry.senses.map(sense => sense.pos))]);
			for (const sense of entry.contest ?? []) {
				for (const value of [sense.text, ...(sense.collocations ?? []), sense.note].filter(Boolean)) { assert.ok(text.includes(value), value); }
			}
			for (const { text: meaning } of entry.senses) { assert.ok(text.includes(meaning), meaning); }
			for (const form of entry.forms ?? []) { assert.ok(text.includes(form.word), form.word); }
			for (const { en, zh } of entry.examples ?? []) { assert.ok(text.includes(en) && text.includes(zh), en); }
			assert.deepEqual(await card.locator('.aux-sources p').allTextContents(), entry.sources.map(({ title, url }, i) =>
				`[${i + 1}] ${title}${url ? ' · ' + new URL(url).href : ''}`));
			assert.equal(await card.locator('audio, video, iframe, a, img').count(), 0);
			if (['graph', 'leaves', 'relax', 'given', 'formula', 'stack', 'interactive'].includes(raw)) {
				const name = raw === 'graph' ? 'word' : entry.word;
				await page.screenshot({ path: path.join(output, `auxiliary-${name}.png`) });
			}
			const refs = async selector => (await card.locator(selector + ' .aux-references').first().innerText()).slice(1, -1).split(', ').map(n => entry.sources[Number(n) - 1].id);
			if (raw === 'heap') {
				assert.deepEqual(await refs('.aux-contest p:first-child'), ['B', 'O.heap']);
				assert.deepEqual(await refs('.aux-contest p:nth-child(2)'), ['B', 'W.heap.memory']);
			}
			if (raw === 'distinct') {
				assert.doesNotMatch(await card.locator('.aux-contest').innerText(), /更清晰/);
				assert.match(await card.locator('section').filter({ hasText: '词形变化' }).innerText(), /表示「更清晰」时可比较/);
			}
			if (raw === 'umbrella') { assert.equal(await card.getByRole('heading', { name: '算法竞赛释义' }).count(), 0); }
			if (raw === 'queries') {
				const relation = await card.locator('.aux-relation').innerText();
				assert.match(relation, /复数/);
				assert.match(relation, /第三人称单数/);
			}
			if (entry.formsNote) { assert.ok(text.includes(entry.formsNote.text), entry.word); }
			if (raw === 'read') { assert.match(await card.locator('.aux-relation').innerText(), /精确匹配、过去式、过去分词/); }
			if (raw === 'relax') {
				assert.match(text, /把较小的值赋值给 d\[v\]/);
				assert.deepEqual(await refs('.aux-formula'), ['O.shortest']);
				assert.deepEqual(await refs('.aux-contest p:nth-child(3)'), ['B']);
			}
			const formulas = (entry.contest ?? []).map(sense => sense.formula).filter(Boolean);
			assert.deepEqual(await card.locator('.katex annotation').allTextContents(), formulas.map(f => f.tex));
			assert.deepEqual(await card.locator('[role="math"]').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label'))), formulas.map(f => f.text));
		}
		if (raw === 'leaves') { await checkWordConversation(candidates); }
	}
	assert.deepEqual(seen, headwords);
	assert.deepEqual(await actions(), [], 'Rendering any lookup or changing a projection never sends an action');
	await page.close();
}

async function checkDictionaryEdges() {
	const { page, show, actions, input } = await fixture('en', 318, 350);
	await page.evaluate(() => {
		document.body.className = 'vscode-light';
		for (const [name, value] of Object.entries({ foreground: '#202020', descriptionForeground: '#545454', 'sideBar-background': '#f5f5f5', 'editor-background': '#fff', 'textLink-foreground': '#1460a8' })) {
			document.documentElement.style.setProperty(`--vscode-${name}`, value);
		}
	});
	const literal = '1. <img src="https://example.org/untrusted">\n2. [click](command:invalid)';
	const url = `https://example.org/${'long'.repeat(90)}`;
	const entry = {
		word: 'small', usIpa: '/test/', ipaSourceIds: ['a'],
		contest: [{ id: 'c', text: literal, formula: { tex: '\\broken{', text: 'readable fallback', sourceIds: ['b'] }, sourceIds: ['b'] }],
		senses: [{ id: 'g', pos: 'adj.', text: '<script>throw 1</script>', sourceIds: ['a', 'b'] }],
		forms: [{ word: 'smallest', relations: ['superlative'], sourceIds: ['a'] }],
		sources: [{ id: 'a', title: 'Plain text', url }, { id: 'b', title: 'No link', url: 'command:unsafe' }, { id: 'c', title: 'Offline only' }]
	};
	const tab = projectWord('“Smaller”', [{ card: entry, relations: ['comparative'] }], 0, 81);
	await show([tab]);
	const read = page.getByRole('article');
	const text = await read.innerText();
	assert.ok(text.includes(literal) && text.includes('<script>throw 1</script>'));
	assert.match(text, /“Smaller”.*comparative/is);
	assert.match(text, /smallest.*superlative/is);
	assert.match(text, /US.*\/test\//s);
	assert.ok(text.includes(url) && text.includes('Offline only'));
	assert.match(text, /readable fallback/);
	assert.doesNotMatch(text, /UK|Examples|command:unsafe|broken|undefined/);
	assert.deepEqual(await read.locator('.aux-references').allTextContents(), ['[1]', '[2]', '[2]', '[1, 2]', '[1]']);
	assert.equal(await read.locator('a, audio, video, iframe, img, script, ol, .markdown, button').count(), 0);
	assert.ok(await read.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth));
	const footer = await input.boundingBox();
	await read.evaluate(el => { el.scrollTop = el.scrollHeight; });
	assert.deepEqual(await input.boundingBox(), footer);
	await show([{ ...tab, dictionary: { ...entry, usIpa: undefined, ukIpa: '/only/', contest: [], examples: [], forms: [] } }]);
	assert.deepEqual(await read.locator('h3').allTextContents(), ['General meanings', 'Sources']);
	assert.match(await read.innerText(), /UK.*\/only\//s);
	assert.doesNotMatch(await read.innerText(), /US|fallback/);
	assert.deepEqual(await actions(), []);
	await page.close();
}

async function checkWordConversation(candidates) {
	const { page, show, input, actions, focusCalls } = await fixture('en', 354, 400);
	const leaf = projectWord('leaves', candidates, 0, 37);
	const leave = projectWord('leaves', candidates, 1, 37);
	const card = page.locator('.aux-dictionary');
	const group = card.getByRole('group', { name: 'Choose headword' });
	const first = group.getByRole('button', { name: 'leaf', exact: true });
	const second = group.getByRole('button', { name: 'leave', exact: true });
	const send = page.getByRole('button', { name: 'Send', exact: true });
	const select = index => ({ type: 'selectWord', instance, tabId: 'w', listRevision: 37, index });
	await show([leaf, quote], {}, models);
	assert.match(await card.innerText(), /leaves.*plural/is);
	assert.equal(await group.getByRole('button').count(), 2);
	assert.ok(await group.evaluate(el => el.getAnimations({ subtree: true }).length === 0), 'Respect reduced motion');
	await input.fill('Why?');
	await input.press('Enter');
	const [draft, before, ...extra] = await actions();
	assert.deepEqual(extra, []);
	assert.deepEqual(draft, { type: 'draft', instance, tabId: 'w', text: 'Why?', draftRevision: 1 });
	assert.deepEqual(before, { ...draft, type: 'send', wordIndex: 0, listRevision: 37 });
	await input.dispatchEvent('compositionstart');
	await input.fill('保留');
	const next = { ...draft, text: '保留', draftRevision: 2 };
	await second.click(); await first.click(); await second.click();
	assert.deepEqual(await actions(), [next, select(1), select(0), select(1)]);
	assert.ok(await input.evaluate(el => document.activeElement === el));
	await show([{ ...leaf, draft: draft.text, draftRevision: 1 }, quote]);
	assert.ok(await send.isDisabled(), 'A draft echo is not a headword acknowledgement');
	assert.equal(await first.getAttribute('aria-pressed'), 'true');
	const acknowledged = (tab, selectionRevision) => ({ ...tab, wordChoice: { ...tab.wordChoice, selectionRevision } });
	await show([acknowledged(leave, 1), quote]);
	assert.ok(await send.isDisabled(), 'An earlier choice of the same word is not the latest acknowledgement');
	await show([acknowledged(leaf, 2), quote]);
	assert.ok(await send.isDisabled());
	await show([acknowledged(leave, 3), quote]);
	assert.equal(await second.getAttribute('aria-pressed'), 'true');
	assert.match(await card.innerText(), /leaves.*third.person singular.*plural.*名词复数限可数用法/is);
	assert.equal(await input.inputValue(), next.text);
	await input.dispatchEvent('keydown', { key: 'Enter', bubbles: true });
	assert.deepEqual(await actions(), [], 'Composition survives a same-tab switch');
	await input.dispatchEvent('compositionend');
	const content = await card.textContent();
	for (const value of [leaf.dictionary.ukIpa, leaf.dictionary.usIpa, leaf.dictionary.contest[0].text, leaf.dictionary.examples[0].en]) {
		assert.ok(!content.includes(value), `Previous entry leaked: ${value}`);
	}
	const messages = [{ role: 'user', text: before.text, headword: 'leaf' }, { role: 'assistant', text: 'Old answer', headword: 'leaf' }];
	const running = { ...acknowledged(leave, 3), generation: 2, busy: true, draftRevision: 1, messages };
	await show([running, quote]);
	assert.deepEqual(await page.locator('.aux-headword [lang="en"]').allTextContents(), ['leaf', 'leaf']);
	assert.equal(await page.locator('.user-content').innerText(), before.text);
	assert.equal(await page.locator('.markdown').innerText(), 'Old answer');
	await first.press('Space');
	await second.press('Enter');
	assert.deepEqual(await actions(), [select(0), select(1)], 'Allow rapid reversal during a streaming response');
	await show([{ ...running, ...acknowledged(leaf, 4), busy: true, messages }, quote]);
	assert.ok(await second.evaluate(el => el === document.activeElement));
	await show([{ ...acknowledged(leave, 5), messages, retry: true }, quote]);
	assert.equal(await input.inputValue(), next.text);
	await page.getByRole('button', { name: 'Retry', exact: true }).click();
	assert.deepEqual(await actions(), [{ type: 'retry', instance, tabId: 'w' }]);
	await send.click();
	const sent = await actions();
	assert.equal(sent.length, 1);
	const [after] = sent;
	assert.equal(after.tabId, before.tabId);
	assert.deepEqual(after, { ...next, type: 'send', wordIndex: 1, listRevision: 37 });
	await first.click();
	assert.deepEqual(await actions(), [select(0)]);
	await input.press('Enter');
	assert.deepEqual(await actions(), [], 'Enter cannot send an unconfirmed word');
	await show([leave, quote], { activeId: quote.id });
	await input.fill('Other tab');
	const focusCount = await focusCalls();
	await show([{ ...acknowledged(leaf, 6), messages }, quote], { activeId: quote.id });
	assert.equal(await input.inputValue(), 'Other tab');
	assert.equal(await card.count(), 0);
	assert.equal(await focusCalls(), focusCount);
	await show([leaf, quote]);
	assert.ok(await send.isEnabled());
	assert.equal(await input.inputValue(), next.text);
	await second.click();
	await show([projectWord('leaves', candidates, 0, 38)]);
	assert.ok(await send.isEnabled(), 'A replacement list retires the previous pending choice');
	assert.deepEqual(await actions(), [{ type: 'draft', instance, tabId: quote.id, draftRevision: 1, text: 'Other tab' }, select(1)]);
	await send.hover();
	await page.mouse.down();
	await show([projectWord('leaves', candidates, 1, 39)]);
	await page.mouse.up();
	assert.deepEqual(await actions(), [], 'A held send button must not dispatch against a replacement word');
	await show([quote]);
	await show([{ ...leaf, id: 'reopened' }]);
	assert.equal(await input.inputValue(), '');
	assert.equal(await page.locator('.aux-headword').count(), 0);
	assert.deepEqual(await actions(), []);
	await page.close();
}

async function checkStream() {
	const { page, show } = await fixture();
	const read = page.getByRole('article');
	const answer = 'New response. '.repeat(95).trim();
	const running = { ...quote, busy: true, generation: 1, messages: [{ role: 'assistant', text: answer }] };
	await show([running]);
	assert.equal(await read.locator('.markdown').innerText(), answer, 'Reduced motion shows the complete available text without type-in');
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await read.locator('.markdown[data-streaming]').waitFor();
	await read.evaluate(el => { el.scrollTop = 80; });
	await show([{ ...running, messages: [{ role: 'assistant', text: answer + ' More text.' }] }]);
	await page.waitForFunction(() => document.querySelector('.markdown').innerText.endsWith('More text.'));
	assert.equal(await read.evaluate(el => el.scrollTop), 80);
	await page.close();
}

async function checkFirstOverflow() {
	const { page, show, deliver } = await fixture('zh-CN', 600, 500);
	const read = page.getByRole('article');
	const position = () => read.evaluate(el => [el.scrollTop, el.scrollHeight - el.clientHeight]);
	const reply = (lines, busy = true) => ({ ...quote, generation: 1, busy, messages: [
		{ role: 'user', text: 'Why?' }, { role: 'assistant', text: 'Explanation.\n\n'.repeat(lines), turnIndex: busy ? undefined : 0 }
	] });
	await show([reply(2)]);
	assert.deepEqual(await position(), [0, 0]);
	await show([reply(45)]);
	const [top, bottom] = await position();
	assert.ok(bottom > 500 && Math.abs(bottom - top) <= 2, 'Follow the first overflow of a foreground answer');
	await read.evaluate(el => { el.scrollTop = 90; });
	await show([reply(50, false)]);
	assert.equal((await position())[0], 90, 'Do not steal an earlier reading position on completion');
	await show([reply(2)]);
	await deliver({ type: 'minimized', instance, value: true });
	await show([reply(45)]);
	await deliver({ type: 'minimized', instance, value: false });
	assert.equal((await position())[0], 0, 'Do not follow first overflow when minimized');
	await show([reply(2)]);
	await show([reply(45, false)]);
	const [end, limit] = await position();
	assert.ok(limit > 500 && Math.abs(limit - end) <= 2, 'Follow a final chunk that first overflows');
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await show([{ ...reply(45, false), busy: true, generation: 2 }]);
	assert.equal(await read.locator('.markdown[data-streaming]').count(), 0, 'Keep completed answers static while waiting');
	await show([{ ...reply(45, false), notice: 'Stopped.' }]);
	const [after, max] = await position();
	assert.ok(max > 500 && Math.abs(max - after) <= 2, 'A pre-output stop preserves the visible end of the original branch');
	await page.close();
}

async function checkReading() {
	const { page, show, deliver, input, focusCalls } = await fixture('en', 354, 400);
	const read = page.getByRole('article');
	const long = { ...quote, title: 'Follow-up', messages: [{ role: 'assistant', text: 'Explanation.\n\n'.repeat(65) + `$$\n${'x+'.repeat(90)}y\n$$` }] };
	await show([long, translation]);
	assert.ok((await read.evaluate(el => el.scrollHeight > el.clientHeight)), 'Only the content pane scrolls');
	assert.equal(await read.locator('.katex-display').count(), 1, 'Render the long display formula');
	await read.evaluate(el => { el.scrollTop = 219; });
	const top = () => read.evaluate(el => el.scrollTop);
	const footer = await input.boundingBox();
	await show([long, translation], { activeId: 't' });
	assert.equal(await top(), 0);
	await input.fill('my question');
	await input.dispatchEvent('compositionstart');
	const completed = { ...long, unread: true, messages: [...long.messages, { role: 'assistant', text: 'More.\n\n'.repeat(45) }] };
	await show([completed, translation], { activeId: 't' });
	assert.equal(await input.inputValue(), 'my question');
	assert.equal(await focusCalls(), 0);
	await input.dispatchEvent('compositionend');
	await show([{ ...completed, unread: false }, translation]);
	assert.equal(await top(), 219);
	await show([{ ...completed, unread: false, messages: [...completed.messages, { role: 'assistant', text: 'Still more.' }] }, translation]);
	assert.equal(await top(), 219);
	await read.evaluate(el => { el.scrollTop = el.scrollHeight; });
	await page.waitForFunction(() => document.querySelector('article').scrollTop > 219);
	await show([{ ...completed, messages: [...completed.messages, { role: 'assistant', text: 'Last line.\n\n'.repeat(25) }] }, translation]);
	assert.ok(await read.evaluate(el => Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) < 2), 'Stay at the bottom only when already following the end');
	const anchor = await top();
	await deliver({ type: 'minimized', instance, value: true });
	await show([{ ...completed, messages: [...completed.messages, { role: 'assistant', text: 'More.\n\n'.repeat(50) }] }, translation]);
	await deliver({ type: 'minimized', instance, value: false });
	assert.equal(await top(), anchor, 'The hidden iframe must not follow a growing answer');
	assert.deepEqual(await input.boundingBox(), footer);
	assert.ok(footer.y + footer.height < 400);
	assert.ok(await read.evaluate(el => el.scrollWidth <= el.clientWidth));
	assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight));
	await page.close();
}

async function checkTabs() {
	const { page, actions, show, deliver, input } = await fixture('en', 354, 400);
	const tabs = Array.from({ length: 30 }, (_, i) => ({ ...quote, id: `t${i}`, title: `Follow-up ${i + 1}`, unread: i === 1 }));
	const list = page.getByRole('tablist');
	const items = list.getByRole('tab');
	const button = name => page.getByRole('button', { name, exact: true });
	await show(tabs);
	assert.equal(await items.count(), 30, 'All tasks remain accessible in one horizontal tab strip');
	assert.match(await items.nth(1).getAttribute('aria-label'), /unread/i);
	assert.equal((await page.locator('header').boundingBox()).height, 41, 'Match the single row in prototype B');
	assert.equal((await page.locator('.composer').boundingBox()).height, 89);
	const first = await items.first().boundingBox();
	assert.ok(first.x >= 4 && first.x <= 10, 'No reserved native drag corner');
	for (const label of ['Minimize', 'Maximize', 'Close all tabs and the auxiliary window']) {
		const box = await button(label).boundingBox();
		assert.ok(Math.abs(box.y + box.height / 2 - first.y - first.height / 2) < 1 && box.width === box.height && box.x + box.width <= 354);
	}
	const move = async (x, y) => {
		await page.mouse.move(x, y); await page.mouse.down();
		await page.mouse.move(x + 24, y + 15, { steps: 4 }); await page.mouse.up();
		return actions();
	};
	for (const y of [2, 18]) {
		const events = await move(first.x + 20, y);
		assert.ok(events.length >= 2 && events.every(item => item.type === 'drag'));
		assert.equal(events[0].phase, 'start');
		assert.deepEqual(events.at(-1), { type: 'drag', phase: 'end', instance, dx: 24, dy: 15 });
	}
	await items.first().click();
	assert.deepEqual(await actions(), [{ type: 'select', instance, tabId: 't0' }]);
	await items.first().press('ArrowLeft');
	assert.equal(await items.last().evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
	assert.equal(await items.last().evaluate(el => getComputedStyle(el).transitionProperty), 'none');
	assert.deepEqual(await actions(), [{ type: 'select', instance, tabId: 't29' }]);
	await show(tabs, { activeId: 't29' });
	const last = await items.last().boundingBox();
	const bounds = await list.evaluate(el => { const { x, width } = el.parentElement.getBoundingClientRect(); return { x, width }; });
	assert.ok(last.x >= bounds.x - 1 && last.x + last.width <= bounds.x + bounds.width + 1);
	await items.last().press('Home');
	assert.deepEqual(await actions(), [{ type: 'select', instance, tabId: 't0' }]);
	await show(tabs);
	await items.first().press('Delete');
	assert.deepEqual(await actions(), [{ type: 'closeTab', instance, tabId: 't0' }]);
	const all = button('List all tabs');
	await all.click();
	const menu = page.getByRole('menu');
	assert.ok(await menu.isVisible());
	await all.click();
	assert.ok(await menu.isHidden(), 'Clicking the same trigger closes the menu');
	await all.press('Enter');
	await page.keyboard.press('Escape');
	assert.ok(await menu.isHidden());
	assert.ok(await all.evaluate(el => el === document.activeElement), 'Escape returns focus to the trigger');
	await all.click();
	assert.equal(await menu.getByRole('menuitemradio').count(), 30);
	await page.keyboard.press('End');
	await page.keyboard.press('Enter');
	assert.deepEqual(await actions(), [{ type: 'select', instance, tabId: 't29' }]);
	await show(tabs, { activeId: 't29' });
	await button('Close Follow-up 30').click();
	assert.deepEqual(await actions(), [{ type: 'closeTab', instance, tabId: 't29' }]);
	await show(tabs.slice(0, 2).map(item => ({ ...item, unread: false })), { activeId: 't1' });
	assert.doesNotMatch(await items.nth(1).getAttribute('aria-label'), /unread/i);
	await button('Minimize').click();
	await button('Maximize').click();
	await deliver({ type: 'windowState', instance: 'other', maximized: true });
	assert.ok(await button('Maximize').isVisible());
	await deliver({ type: 'windowState', instance, maximized: true });
	await show(tabs);
	await button('Restore').click();
	await button('Close all tabs and the auxiliary window').click();
	assert.deepEqual(await actions(), ['minimize', 'toggleMaximize', 'toggleMaximize', 'close'].map(action => ({ type: 'window', instance, action })));
	await page.mouse.move(150, 200);
	await page.evaluate(() => {
		document.body.className = 'vscode-light';
		for (const [key, value] of Object.entries({ foreground: '#30353e', 'sideBar-background': '#f1f3f6', 'editor-background': '#fafbfc', 'input-background': '#fff', 'input-foreground': '#30353e', descriptionForeground: '#596375', 'focusBorder': '#0067c0', 'textLink-foreground': '#0067c0', 'list-hoverBackground': '#17263c14' })) {
			document.documentElement.style.setProperty(`--vscode-${key}`, value);
		}
	});
	// Even reduced-motion transitions can retain the previous theme for a frame.
	await page.waitForFunction(() => !document.getAnimations().some(animation =>
		animation instanceof CSSTransition && animation.transitionProperty === 'background-color'));
	assert.equal(await input.getAttribute('aria-label'), 'Follow-up');
	assert.equal(await page.locator('header').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(241, 243, 246)');
	assert.equal(await page.locator('.composer').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)');
	await page.screenshot({ path: path.join(output, 'auxiliary-light-354.png') });
	await show(tabs.slice(0, 2));
	await all.click();
	await page.setViewportSize({ width: 900, height: 600 });
	await deliver();
	assert.ok(await menu.isHidden(), 'Remove the menu when the strip fits');
	assert.ok(await button('List all tabs').isHidden());
	await page.close();
}

async function checkStopGeneration() {
	const { page, actions, show } = await fixture('en');
	const stop = page.getByRole('button', { name: 'Stop', exact: true });
	const running = { ...diagnostic, generation: 17, busy: true };
	await show([running]);
	await stop.click();
	assert.deepEqual(await actions(), [{ type: 'stop', instance, tabId: 'd', generation: 17 }]);
	await show([{ ...running, busy: false, retry: true }]);
	await page.getByRole('button', { name: 'Retry' }).click();
	assert.deepEqual(await actions(), [{ type: 'retry', instance, tabId: 'd' }]);
	await show([{ ...running, generation: 18 }]);
	await show([running], { revision: 1 });
	await stop.click();
	assert.deepEqual(await actions(), [{ type: 'stop', instance, tabId: 'd', generation: 18 }]);
	// A gesture may straddle a retry even before the click reaches the transport.
	await stop.hover();
	await page.mouse.down();
	await show([{ ...running, generation: 19 }]);
	await page.mouse.up();
	assert.deepEqual(await actions(), [], 'A press on generation 18 must not stop generation 19');
	await show([{ ...running, generation: undefined }]);
	assert.ok(await stop.isDisabled(), 'Never send an unbound stop');
	await page.close();
}

async function checkDrafts() {
	const { page, actions, show, input, focusCalls } = await fixture();
	const first = { ...quote, draft: '旧草稿', draftRevision: 7 };
	const send = page.getByRole('button', { name: '发送', exact: true });
	const stop = page.getByRole('button', { name: '停止', exact: true });
	await show([first, translation]);
	await input.fill('第一问');
	await input.press('Enter');
	assert.deepEqual(await actions(), [
		{ type: 'draft', instance, tabId: 'q', text: '第一问', draftRevision: 8 },
		{ type: 'send', instance, tabId: 'q', text: '第一问', draftRevision: 8 }
	]);
	assert.equal(await input.inputValue(), '第一问', 'Send alone is not acceptance');
	await show([first, translation]);
	assert.equal(await input.inputValue(), '第一问');
	await input.fill('下一问');
	assert.deepEqual(await actions(), [{ type: 'draft', instance, tabId: 'q', text: '下一问', draftRevision: 9 }]);
	const accepted = { ...quote, generation: 1, busy: true, draftRevision: 8, messages: [{ role: 'user', text: '第一问' }] };
	await show([accepted, translation], { activeId: 't' });
	assert.equal(await input.inputValue(), '');
	await input.fill('translation draft');
	assert.deepEqual(await actions(), [{ type: 'draft', instance, tabId: 't', text: 'translation draft', draftRevision: 1 }]);
	await show([accepted, translation]);
	assert.equal(await input.inputValue(), '下一问', 'A late acceptance must not clear a newer draft');
	await input.press('Enter');
	assert.deepEqual(await actions(), []);
	await stop.click();
	assert.deepEqual(await actions(), [{ type: 'stop', instance, tabId: 'q', generation: 1 }]);
	const blocked = '正在保存用户行为上下文';
	await show([quote, translation], { blocked });
	assert.ok((await page.locator('body').innerText()).includes(blocked));
	assert.ok(await send.isDisabled());
	assert.equal(await stop.count(), 0);
	await input.press('Enter');
	await show([quote, translation]);
	assert.equal(await input.inputValue(), '下一问');
	assert.deepEqual(await actions(), [], 'No replay when the gate opens');
	await send.click();
	assert.deepEqual(await actions(), [{ type: 'send', instance, tabId: 'q', text: '下一问', draftRevision: 9 }]);
	await show([{ ...quote, draftRevision: 9, draft: '下一问', notice: '请求未受理' }, translation]);
	assert.equal(await input.inputValue(), '下一问');
	await send.click();
	assert.deepEqual(await actions(), [{ type: 'send', instance, tabId: 'q', text: '下一问', draftRevision: 9 }]);
	await show([{ ...quote, generation: 2, draftRevision: 9, busy: true }, translation]);
	assert.equal(await input.inputValue(), '');
	await show([quote, translation], { activeId: 't' });
	assert.equal(await input.inputValue(), 'translation draft');
	assert.equal(await focusCalls(), 0);
	await input.fill('  ');
	assert.ok(await send.isDisabled());
	await page.close();
}

try {
	await checkFocus();
	await checkActivation();
	await checkReadingMenu();
	await checkAnswerActions();
	await checkStream();
	await checkComposerFocus();
	await checkCompactPanel();
	await checkModelPicker();
	await checkContent();
	await checkDictionaryEdges();
	await checkDictionarySamples(path.join(root, 'resources/dictionary'));
	await checkFirstOverflow();
	await checkReading();
	await checkTabs();
	await checkStopGeneration();
	await checkDrafts();
	assert.deepEqual(errors, []);
	console.log('Auxiliary Webview: instance routing, one-shot focus, IME, content, built-in word cards and choices, reading position, 30 tabs, window controls, generation-bound stop and draft acceptance passed.');
} finally {
	await browser.close();
}
