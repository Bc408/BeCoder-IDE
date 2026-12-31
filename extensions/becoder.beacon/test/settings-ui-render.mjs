/* Copyright (c) BeCoder contributors. Licensed under MIT. */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

// Compile only the owning components into a test directory; leave production dist intact.
const root = path.resolve(import.meta.dirname, '..');
const output = path.resolve(root, '../../tmp/beacon-settings-ui');
fs.mkdirSync(output, { recursive: true });
await build({
	absWorkingDir: root, outfile: path.join(output, 'fixture.js'), bundle: true, jsx: 'automatic', loader: { '.svg': 'dataurl' },
	stdin: { resolveDir: root, loader: 'tsx', contents: `
		import {useState} from 'react'; import {createRoot} from 'react-dom/client';
		import {Settings} from './webview/Settings'; import {SettingsSelect,SettingsDialog} from './webview/SettingsDialogs'; import './webview/beacon.css';
		window.messages=[];
		const model=(id,name=id)=>({id,name,parameters:{},settings:{}});
		window.settings={revision:1,pending:false,error:'',keyConfigured:{},selection:{provider:'deepseek',model:'chat'},providers:{deepseek:{baseURL:'https://api.deepseek.com',enabled:false,models:[model('chat','Chat model'),model('translate','A translation model with a long descriptive name')]},bailian:{baseURL:'',models:[]},moonshot:{baseURL:'',models:[]},ollama:{baseURL:'',models:[]},custom:{baseURL:'',models:[]}}};
		window.publish=patch=>{window.settings={...window.settings,...patch};window.postMessage({type:'settingsSnapshot',settings:window.settings,busy:false},'*')};
		const post=message=>{window.messages.push(message);if(message.type==='ready'){window.publish({})}};
		function SelectFixture(){const [value,setValue]=useState('first');return <main className="settings-page settings-v3"><SettingsDialog title="Select fixture" close={()=>window.messages.push({type:'close'})}><div className="model-form-body" style={{height:160}}><div style={{height:220}}/><SettingsSelect label="Choice" value={value} options={[{value:'first',label:'First',provider:'deepseek'},{value:'missing',label:'Unavailable',disabled:true},{value:'last',label:'Last',provider:'ollama'},...Array.from({length:24},(_,i)=>({value:'extra-'+i,label:'Additional choice '+i}))]} onChange={value=>{setValue(value);window.messages.push({type:'choose',value})}}/><button id="after">After</button><div style={{height:220}}/></div></SettingsDialog></main>}
		createRoot(document.getElementById('root')).render(location.pathname==='/select'?<SelectFixture/>:<Settings post={post}/>);
	` }
});
const server = createServer((request, response) => {
	if (request.url === '/' || request.url === '/english' || request.url === '/select') {
		response.setHeader('Content-Type', 'text/html');
		response.end(`<!doctype html><html lang="${request.url === '/english' ? 'en' : 'zh-CN'}"><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><style>:root{--vscode-editor-background:#282c34;--vscode-foreground:#d4d5d8;--vscode-descriptionForeground:#aaa;--vscode-input-background:#21252b;--vscode-input-foreground:#d4d5d8;--vscode-widget-border:#444;--vscode-font-family:Segoe UI,sans-serif;--vscode-menu-background:#21252b}</style></head><body class="vscode-dark"><div id="root"></div><script src="/fixture.js"></script></body></html>`);
		return;
	}
	const file = path.join(output, request.url === '/fixture.css' ? 'fixture.css' : 'fixture.js');
	response.setHeader('Content-Type', file.endsWith('.css') ? 'text/css' : 'text/javascript');
	response.end(fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
	for (const language of ['zh', 'en']) {
		const page = await browser.newPage({ viewport: { width: 900, height: 820 } }), errors = [];
		page.on('pageerror', error => errors.push(error.message));
		const t = (en, cn) => language === 'zh' ? cn : en;
		await page.goto(`http://127.0.0.1:${server.address().port}/${language === 'en' ? 'english' : ''}`);
		await page.getByRole('button', { name: t('Translation', '翻译'), exact: true }).click();
		const service = page.getByRole('combobox', { name: t('Translation service', '翻译服务'), exact: true });
		assert.equal(await service.count(), 1, 'New configurations expose a translation service selector');
		assert.match(await service.textContent(), new RegExp(t('Microsoft Translator', '微软翻译')));
		assert.equal(await page.getByRole('combobox', { name: t('Translation thinking', '翻译思考'), exact: true }).count(), 0, 'Microsoft does not expose model thinking');
		assert.equal(await page.getByText(t('Translation uses a dedicated prompt without chat history. Select a missing language on the problem page to translate.', '翻译使用专用提示词，不携带聊天历史。在题面页选择缺失的语种即可翻译。'), { exact: true }).count(), 0, 'Microsoft is not described as using an LLM prompt');
		const assertTranslationControls = async expectedSelectors => {
			const translation = page.locator('.translation-settings');
			assert.doesNotMatch(await translation.innerText(), /English words|英文单词|dictionary|词典|competitive programming meanings|竞赛释义/i);
			assert.equal(await translation.getByRole('switch').count(), 0, 'No word ordering switch');
			assert.equal(await translation.getByRole('combobox').count(), expectedSelectors, 'Only the service and optional thinking selectors remain');
			assert.equal(await page.locator('audio, [aria-label*="pronunciation" i], [aria-label*="发音"]').count(), 0);
		};
		await assertTranslationControls(1);
		await service.click();
		const microsoft = page.getByRole('option', { name: t('Microsoft Translator (default)', '微软翻译（默认）'), exact: true });
		assert.equal(await microsoft.getAttribute('aria-selected'), 'true');
		assert.equal(await microsoft.locator('.provider-mark').count(), 1, 'The default service has a mark');
		assert.equal(await page.getByRole('option', { name: /DeepSeek.*long descriptive name/ }).locator('img.provider-mark').count(), 1, 'Model options retain provider logos');
		await page.getByRole('option', { name: /DeepSeek.*long descriptive name/ }).click();
		const selection = await page.evaluate(() => window.messages.at(-1));
		assert.equal(selection.type, 'selectTranslationModel'); assert.equal(selection.provider, 'deepseek'); assert.equal(selection.id, 'translate');
		assert.ok(await service.isDisabled(), 'A pending service change cannot be submitted twice');
		await page.evaluate(request => { window.publish({ revision: 2, translationService: 'model', translationSelection: { provider: request.provider, model: request.id } }); window.postMessage({ type: 'settingsResult', requestId: request.requestId, ok: true }, '*'); }, selection);
		const thinking = page.getByRole('combobox', { name: t('Translation thinking', '翻译思考'), exact: true });
		await thinking.waitFor();
		await assertTranslationControls(2);
		await thinking.click(); await thinking.press('End'); await thinking.press('Enter');
		const thinkingRequest = await page.evaluate(() => window.messages.at(-1));
		assert.equal(thinkingRequest.type, 'setTranslationThinking'); assert.equal(thinkingRequest.thinking, 'model-default');
		await page.evaluate(request => { window.publish({ revision: 3, translationThinking: request.thinking }); window.postMessage({ type: 'settingsResult', requestId: request.requestId, ok: true }, '*'); }, thinkingRequest);
		await service.click(); await microsoft.click();
		const switchRequest = await page.evaluate(() => window.messages.at(-1));
		assert.equal(switchRequest.type, 'setTranslationService'); assert.equal(switchRequest.service, 'microsoft');
		await page.evaluate(request => { window.publish({ revision: 4, translationService: 'microsoft' }); window.postMessage({ type: 'settingsResult', requestId: request.requestId, ok: true }, '*'); }, switchRequest);
		await thinking.waitFor({ state: 'detached' });
		assert.equal(await thinking.count(), 0);
		await assertTranslationControls(1);
		assert.deepStrictEqual(await page.evaluate(() => window.settings.selection), { provider: 'deepseek', model: 'chat' });
		assert.deepStrictEqual(await page.evaluate(() => window.settings.translationSelection), { provider: 'deepseek', model: 'translate' }, 'Switching to Microsoft preserves the previous model');
		await page.evaluate(() => window.publish({ translationService: undefined }));
		await thinking.waitFor();
		assert.match(await service.textContent(), /long descriptive name/, 'Legacy model selections remain effective without the new service field');
		await page.evaluate(() => window.publish({ translationSelection: { provider: 'deepseek', model: 'removed' } }));
		await service.click();
		const unavailable = page.getByRole('option', { name: t('Selected model unavailable', '所选模型不可用'), exact: true });
		assert.equal(await unavailable.getAttribute('aria-disabled'), 'true');
		await service.press('Home'); await service.press('ArrowDown');
		assert.match(await page.locator('#' + await service.getAttribute('aria-activedescendant')).textContent(), /Chat model/, 'Keyboard navigation skips unavailable model choices');
		await service.press('Escape');
		assert.equal(await service.evaluate(element => document.activeElement === element), true, 'Escape preserves trigger focus');
		await page.evaluate(() => window.publish({ translationService: 'microsoft' }));
		await thinking.waitFor({ state: 'detached' });
		while (await page.locator('.settings-notifications .notification-close:enabled').count()) { await page.locator('.settings-notifications .notification-close:enabled').first().click({ force: true }); }
		await page.waitForFunction(() => document.querySelectorAll('.settings-notifications .notification-card').length === 0);
		await page.evaluate(() => window.postMessage({ type: 'dictionaryState', state: { credential: 'guest', writing: false, testing: false } }, '*'));
		const key = page.locator('#dictionary-key');
		await key.waitFor();
		assert.equal(await key.getAttribute('type'), 'password');
		const testButton = page.getByRole('button', { name: t('Test connection', '测试连接'), exact: true });
		assert.ok(await testButton.isEnabled());
		assert.doesNotMatch(await page.locator('.dictionary-settings').innerText(), /符合使用条件|仅查本地|用户协议|I meet the terms|Local only|user agreement/i);
		const offsets = await page.locator('.settings-category > span').evaluateAll(items => items.map(item => item.getBoundingClientRect().left));
		assert.equal(offsets.length, 2); assert.equal(offsets[0], offsets[1]);
		await key.fill('synthetic-test-key');
		await testButton.click();
		const sent = await page.evaluate(() => window.messages.filter(item => item.type === 'dictionaryCommand'));
		assert.equal(sent.length, 1);
		assert.deepEqual([sent[0].action, sent[0].key], ['test', 'synthetic-test-key']);
		const notice = page.locator('.settings-notifications .notification-card');
		for (const [result, text] of [['hit', t('Connection successful.', '连接成功。')], ['timeout', t('The connection timed out.', '连接超时。')]]) {
			if (result === 'timeout') { await testButton.click(); }
			await page.evaluate(result => {
				const { requestId } = window.messages.findLast(item => item.type === 'dictionaryCommand');
				window.postMessage({ type: 'dictionaryResult', requestId, result }, '*');
			}, result);
			await notice.waitFor({ timeout: 2000 });
			assert.equal(await notice.locator('.notification-text').innerText(), text);
			assert.equal(await page.locator('.dictionary-settings .settings-feedback').count(), 0);
			assert.equal(await key.inputValue(), 'synthetic-test-key');
			await notice.locator('.notification-close').click();
			await notice.waitFor({ state: 'detached' });
		}
		await key.fill('');
		for (const theme of ['light', 'dark']) {
			await page.evaluate(theme => { document.body.className = 'vscode-' + theme; document.documentElement.style.setProperty('--vscode-editor-background', theme === 'light' ? '#fff' : '#282c34'); document.documentElement.style.setProperty('--vscode-foreground', theme === 'light' ? '#222' : '#d4d5d8'); document.documentElement.style.setProperty('--vscode-input-background', theme === 'light' ? '#f4f5f6' : '#21252b'); document.documentElement.style.setProperty('--vscode-input-foreground', theme === 'light' ? '#222' : '#d4d5d8'); document.documentElement.style.setProperty('--vscode-menu-background', theme === 'light' ? '#fff' : '#21252b'); }, theme);
			for (const width of [280, 360, 540, 900, 1440]) {
				await page.setViewportSize({ width, height: 820 });
				const navigation = await page.locator('.settings-navigation').boundingBox(), content = await page.locator('.translation-settings').boundingBox();
				assert.ok(navigation.x + navigation.width <= content.x + 1, 'Navigation stays left at ' + width);
				assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Settings do not overflow horizontally at ' + width);
				await service.click();
				const menu = await page.getByRole('listbox', { name: t('Translation service', '翻译服务'), exact: true }).boundingBox();
				assert.ok(menu.x >= 0 && menu.y >= 0 && menu.x + menu.width <= width && menu.y + menu.height <= 820, 'The service menu fits the viewport at ' + width);
				await page.screenshot({ path: path.join(output, `translation-${language}-${theme}-${width}.png`), fullPage: true });
				await service.press('Escape');
			}
		}
		for (const [height, name] of [[340, '翻译'.repeat(60)], [200, 'A'.repeat(120)]]) {
			// A resize deliberately dismisses open menus. Wait for that browser event before
			// clicking the trigger; setViewportSize can resolve before resize is delivered.
			await page.evaluate(() => { window.resized = new Promise(resolve => window.addEventListener('resize', () => resolve(), { once: true })); });
			await page.setViewportSize({ width: 280, height });
			await page.evaluate(() => window.resized);
			await page.evaluate(name => { const providers = structuredClone(window.settings.providers); providers.deepseek.models.find(model => model.id === 'translate').name = name; window.publish({ providers, translationService: 'model', translationSelection: { provider: 'deepseek', model: 'translate' } }); }, name);
			await thinking.waitFor();
			await service.evaluate(element => { const main = element.closest('.settings-page'); main.scrollTop += element.getBoundingClientRect().top - 1; });
			const trigger = await service.boundingBox();
			const point = { x: trigger.x + 6, y: Math.max(2, trigger.y + 10) };
			const hit = await service.evaluate((button, { x, y }) => {
				const element = document.elementFromPoint(x, y);
				return button.contains(element) ? 'trigger' : element?.outerHTML.slice(0, 180);
			}, point);
			assert.equal(hit, 'trigger', JSON.stringify({ trigger, point, height, hit }));
			await page.mouse.click(point.x, point.y);
			const oversizedMenu = page.getByRole('listbox', { name: t('Translation service', '翻译服务'), exact: true });
			await oversizedMenu.waitFor();
			const bounds = await oversizedMenu.boundingBox();
			assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= height && bounds.height >= 44, `A maximum-length wrapped trigger keeps a usable menu inside 280x${height}: ${JSON.stringify({ trigger, menu: bounds })}`);
			fs.writeFileSync(path.join(output, `oversized-trigger-${language}-${height}.json`), JSON.stringify({ trigger, menu: bounds }));
			await service.press('Home');
			await page.screenshot({ path: path.join(output, `oversized-trigger-${language}-${height}.png`) });
			await page.getByRole('option', { name: t('Microsoft Translator (default)', '微软翻译（默认）'), exact: true }).click();
			const request = await page.evaluate(() => window.messages.at(-1));
			assert.equal(request.type, 'setTranslationService');
			await page.evaluate(request => { window.publish({ translationService: 'microsoft', revision: window.settings.revision + 1 }); window.postMessage({ type: 'settingsResult', requestId: request.requestId, ok: true }, '*'); }, request);
			await thinking.waitFor({ state: 'detached' });
			while (await page.locator('.settings-notifications .notification-close:enabled').count()) { await page.locator('.settings-notifications .notification-close:enabled').first().click({ force: true }); }
			await page.waitForFunction(() => document.querySelectorAll('.settings-notifications .notification-card').length === 0);
		}
		await page.getByRole('button', { name: t('Model configuration', '模型配置'), exact: true }).click();
		for (const width of [280, 360, 540, 900]) {
			await page.setViewportSize({ width, height: 820 });
			assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Model configuration reflows beside navigation at ' + width);
			const address = await page.getByLabel(t('API address', 'API 地址'), { exact: true }).boundingBox();
			assert.ok(address.width > 0 && address.x + address.width <= width, 'Address remains within the reading column');
		}
		const provider = page.getByRole('combobox', { name: t('Provider', '供应商'), exact: true });
		await provider.click(); await page.getByRole('heading', { name: t('Model services', '模型服务'), exact: true }).click();
		assert.equal(await provider.getAttribute('aria-expanded'), 'false', 'Outside pointer closes shared provider menu');
		await provider.click(); await provider.press('Tab');
		assert.equal(await provider.getAttribute('aria-expanded'), 'false', 'Tab retires the menu while moving focus');
		assert.deepStrictEqual(errors, []); await page.close();
	}
	const page = await browser.newPage({ viewport: { width: 360, height: 340 } }), errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.goto(`http://127.0.0.1:${server.address().port}/select`);
	const control = page.getByRole('combobox', { name: 'Choice', exact: true });
	await control.scrollIntoViewIfNeeded(); await control.click();
	const menu = page.getByRole('listbox', { name: 'Choice', exact: true });
	assert.equal(await menu.locator('.provider-mark').count(), 2);
	assert.equal(await page.getByRole('option', { name: 'Unavailable', exact: true }).getAttribute('aria-disabled'), 'true');
	await page.getByRole('option', { name: 'Unavailable', exact: true }).click({ force: true });
	assert.deepStrictEqual(await page.evaluate(() => window.messages), [], 'Pointer activation cannot choose an unavailable option');
	await control.press('ArrowDown'); await control.press('Enter');
	assert.deepStrictEqual(await page.evaluate(() => window.messages.at(-1)), { type: 'choose', value: 'last' }, 'Disabled options are skipped and never selected');
	await control.click(); await control.press('Escape');
	assert.equal(await page.getByRole('dialog').count(), 1, 'Escape closes the menu before its modal');
	assert.equal(await page.evaluate(() => window.messages.some(message => message.type === 'close')), false);
	await control.click();
	await control.press('End');
	const lastOption = page.getByRole('option', { name: 'Additional choice 23', exact: true });
	assert.equal(await control.getAttribute('aria-activedescendant'), await lastOption.getAttribute('id'));
	assert.ok(await lastOption.evaluate(element => { const item = element.getBoundingClientRect(), list = element.parentElement.getBoundingClientRect(); return item.top >= list.top && item.bottom <= list.bottom; }), 'Keyboard navigation reveals the active option in a long menu');
	const bounds = await menu.boundingBox();
	assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 340, 'A modal menu escapes its scrolling body and fits a low viewport');
	await page.locator('.model-form-body').evaluate(element => { element.scrollTop = 0; });
	await menu.waitFor({ state: 'detached' });
	assert.deepStrictEqual(errors, [], 'Scrolling a generic settings menu never assumes a model form exists');
	await page.close();
	console.log('Settings UI passed: Microsoft default, legacy model, service commands, logos, disabled choices, keyboard/focus/modal/scroll handling, left navigation and wrapping at 280–1440px in Chinese/English and light/dark; maximum-length Chinese/Latin labels keep usable menus at 280x340 and 280x200. Screenshots: ' + output);
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
