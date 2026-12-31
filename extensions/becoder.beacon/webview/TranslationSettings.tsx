/* Copyright (c) BeCoder contributors. Licensed under MIT. */
import { useEffect, useRef, useState } from 'react';
import type { DictionaryFeedback, DictionaryState } from '../src/dictionarySettings';
import type { SettingsCommand, SettingsSnapshot } from '../src/modelConfiguration';
import { resolveCapabilities } from '../src/models';
import { MicrosoftMark, providerName } from './ProviderIdentity';
import type { ProviderId } from '../src/connection';
import { SettingsSelect, type SettingsSelectOption } from './SettingsDialogs';

const zh = document.documentElement.lang.startsWith('zh');
const t = (en: string, cn: string) => zh ? cn : en;
export function TranslationSettings({ snapshot, run, error, dictionary, post, notify }: { dictionary?: DictionaryState; post(message: unknown): void; notify(text: string): void; snapshot: SettingsSnapshot; run(command: Omit<SettingsCommand, 'requestId' | 'revision'>): Promise<boolean>; error?: string }) {
	const selected = snapshot.translationSelection;
	const service = snapshot.translationService ?? (selected ? 'model' : 'microsoft');
	const choices = Object.entries(snapshot.providers).flatMap(([id, profile]) => profile.models.filter(model => ['chat', 'unknown'].includes(resolveCapabilities(id as ProviderId, profile.baseURL, model.id, model.discovered, model.settings).purpose)).map(model => ({ provider: id as ProviderId, id: model.id, name: providerName(id as ProviderId) + ' · ' + model.name })));
	const selectedValue = selected ? JSON.stringify(selected) : '';
	const options: SettingsSelectOption[] = [{ value: 'microsoft', label: t('Microsoft Translator (default)', '微软翻译（默认）'), icon: <MicrosoftMark /> }];
	if (service === 'model' && !selected) { options.push({ value: '', label: t('Choose a model', '选择模型'), disabled: true }); }
	if (selected && !choices.some(choice => choice.provider === selected.provider && choice.id === selected.model)) { options.push({ value: selectedValue, label: t('Selected model unavailable', '所选模型不可用'), provider: selected.provider, disabled: true }); }
	options.push(...choices.map(choice => ({ value: JSON.stringify({ provider: choice.provider, model: choice.id }), label: choice.name, provider: choice.provider })));
	return <>
		<header className="settings-header"><h1>{t('Translation', '翻译')}</h1></header>
		<section className="settings-card"><div className="settings-row"><div className="settings-row-copy"><label className="settings-row-title" htmlFor="translation-service">{t('Translation service', '翻译服务')}</label><small>{t('Microsoft works without an API key; models use saved connections and keys.', '微软翻译无需密钥；模型复用已保存的连接与密钥。')}</small></div>
		<div className="settings-row-control"><SettingsSelect id="translation-service" label={t('Translation service', '翻译服务')} value={service === 'microsoft' ? 'microsoft' : selectedValue} options={options} disabled={snapshot.pending} onChange={value => {
			if (value === 'microsoft') { void run({ type: 'setTranslationService', provider: selected?.provider ?? 'deepseek', service: 'microsoft' }); }
			else { const selection = JSON.parse(value) as { provider: ProviderId; model: string }; void run({ type: 'selectTranslationModel', provider: selection.provider, id: selection.model }); }
		}} /></div></div></section>
		{service === 'model' && <><section className="settings-card"><div className="settings-row"><div className="settings-row-copy"><label className="settings-row-title" htmlFor="translation-thinking">{t('Translation thinking', '翻译思考')}</label><small>{t('Applies to the next translation. Keep model settings if the service requires thinking.', '仅影响下一次翻译。服务要求开启思考时，可沿用模型设置。')}</small></div>
		<div className="settings-row-control"><SettingsSelect id="translation-thinking" label={t('Translation thinking', '翻译思考')} value={snapshot.translationThinking ?? 'disabled'} disabled={snapshot.pending} options={[{ value: 'disabled', label: t('Prefer thinking off (default)', '优先关闭思考（默认）') }, { value: 'model-default', label: t('Keep model settings', '沿用模型设置') }]} onChange={thinking => {
			void run({ type: 'setTranslationThinking', provider: selected?.provider ?? 'deepseek', thinking: thinking as 'disabled' | 'model-default' });
		}} /></div></div></section>
		{selected?.provider === 'custom' && <p className="settings-note">{t('Custom uses the service default for reasoning; BeCoder cannot confirm that thinking is disabled.', '自定义服务使用服务默认的推理行为，BeCoder 无法确认已关闭思考。')}</p>}
		<p className="settings-note">{t('Translation uses a dedicated prompt without chat history. Select a missing language on the problem page to translate.', '翻译使用专用提示词，不携带聊天历史。在题面页选择缺失的语种即可翻译。')}</p>
		{!choices.length && <p className="settings-note">{t('Add a text model under Model configuration to use model translation.', '使用模型翻译前，请在“模型配置”中添加文本模型。')}</p>}</>}
		{service === 'microsoft' && <p className="settings-note">{t('Only the problem text or selection is sent to Microsoft, without chat history. The original is kept if translation fails.', '仅将题面文字或所选文字发送给微软，不携带聊天历史；翻译失败时保留原文。')}</p>}
		{(error || snapshot.translationError) && <p role="alert" className="settings-feedback failure">{error || snapshot.translationError}</p>}
		{dictionary && <DictionaryCard state={dictionary} post={post} notify={notify} />}
	</>;
}

const feedback: Record<DictionaryFeedback, string> = {
	ok: '',
	saved: t('Key saved for the next lookup. No test was sent.', '密钥已保存，下次查词生效。未发起测试。'),
	removed: t('Key removed. The next online lookup will use guest access.', '密钥已移除，下次在线查词将使用访客额度。'),
	hit: t('Connection successful.', '连接成功。'),
	miss: t('Connected, but the sample word was not found.', '已连接，但未收录示例词。'),
	auth: t('The API key was rejected.', 'API 密钥无效。'),
	forbidden: t('This account cannot use the dictionary.', '当前账号没有词典访问权限。'),
	quota: t('Dictionary quota exhausted.', '词典额度已用完。'),
	rate: t('Too many requests. Try again later.', '请求过于频繁，请稍后再试。'),
	timeout: t('The connection timed out.', '连接超时。'),
	unavailable: t('The dictionary is temporarily unavailable.', '词典服务暂不可用。'),
	invalid: t('Unexpected dictionary response.', '词典响应异常。'),
	changed: t('The test was cancelled. Its result was discarded.', '测试已取消，未采用本次结果。'),
	storage: t('Could not access secret storage. Check the saved key status.', '无法操作安全存储，请检查密钥保存状态。'),
	busy: t('Another operation is in progress. Try again later.', '当前正忙，请稍后再试。'),
	badKey: t('Enter a valid API key.', '请输入有效的 API 密钥。'),
	link: t('Could not open the link in your browser.', '无法在外部浏览器中打开链接。')
};

let dictionaryRequest = 0;
function DictionaryCard({ state, post, notify }: { state: DictionaryState; post(message: unknown): void; notify(text: string): void }) {
	const [draft, setDraft] = useState('');
	const [result, setResult] = useState<DictionaryFeedback>('ok');
	const latest = useRef<{ requestId: number; test: boolean } | undefined>(undefined);
	useEffect(() => {
		const receive = (event: MessageEvent) => {
			const request = latest.current;
			if (!request || event.data?.type !== 'dictionaryResult' || event.data.requestId !== request.requestId) { return; }
			latest.current = undefined;
			const response: DictionaryFeedback = event.data.result;
			if (request.test) { notify(feedback[response]); return; }
			if (response === 'saved' || response === 'removed') { setDraft(''); }
			setResult(response);
		};
		const hide = () => { if (document.hidden) { setDraft(''); } };
		window.addEventListener('message', receive);
		document.addEventListener('visibilitychange', hide);
		return () => { window.removeEventListener('message', receive); document.removeEventListener('visibilitychange', hide); };
	}, [notify]);
	const send = (action: 'console' | 'test' | 'save' | 'remove') => {
		const requestId = ++dictionaryRequest;
		latest.current = { requestId, test: action === 'test' };
		setResult('ok');
		const key = (action === 'test' || action === 'save') && draft ? draft : undefined;
		post({ type: 'dictionaryCommand', requestId, action, key });
	};
	const keyStatus = {
		loading: t('Checking secret storage…', '正在读取密钥状态…'),
		storage: t('Could not read the key. No guest fallback.', '密钥读取失败，不会自动切换到访客。'),
		guest: t('Using guest quota.', '当前使用访客额度。'),
		saved: t('Using your saved key.', '已使用个人密钥。')
	}[state.credential];
	const success = result === 'saved' || result === 'removed';
	return <section className="settings-card dictionary-settings" aria-labelledby="dictionary-title">
		<div className="settings-row"><div className="settings-row-copy">
			<h2 className="settings-row-title" id="dictionary-title">{t('UApiPro dictionary', 'UApiPro 在线词典')}</h2>
			<small>{t('Looks up the selected English word for general meanings. Competitive programming meanings stay local.', '选中的英文单词将发送至 UApiPro 查询通用释义，竞赛释义来自本地。')}</small>
		</div></div>
		<div className="settings-row"><div className="settings-row-copy">
			<label className="settings-row-title" htmlFor="dictionary-key">{t('Personal API key (optional)', '个人 API 密钥（可选）')}</label>
			<small>{keyStatus} {t('On shared computers, remove your key before leaving.', '使用共用电脑时，离开前请移除个人密钥。')}</small>
			<button type="button" className="settings-text-action" onClick={() => send('console')}>{t('Get an API key ↗', '获取密钥 ↗')}</button>
		</div><div className="settings-row-copy">
			<input id="dictionary-key" type="password" autoComplete="new-password" spellCheck={false} maxLength={4096} disabled={state.writing || state.testing} value={draft} placeholder={t('Enter a UApiPro API key', '输入 UApiPro API 密钥')} onChange={event => { setDraft(event.target.value); setResult('ok'); }} />
			<small id="dictionary-test-note">{t('Tests “constraint” once using the entered key or current access. May use quota. Does not save.', '测试用输入的密钥或当前身份查询一次 constraint，可能消耗额度，不保存密钥。')}</small>
			<div className="settings-form-actions">
				<button type="button" aria-describedby="dictionary-test-note" disabled={state.testing || state.writing || state.credential === 'loading'} onClick={() => send('test')}>{state.testing ? t('Testing…', '测试中…') : t('Test connection', '测试连接')}</button>
				<button type="button" disabled={state.writing || state.credential === 'guest' || state.credential === 'loading'} onClick={() => send('remove')}>{t('Remove key', '移除密钥')}</button>
				<button type="button" className="settings-primary" disabled={state.writing || !draft.trim()} onClick={() => send('save')}>{t('Save key', '保存密钥')}</button>
			</div>
		</div></div>
		{feedback[result] && <div role={success ? 'status' : 'alert'} className={`settings-feedback${success ? '' : ' failure'}`}>{feedback[result]}</div>}
	</section>;
}
