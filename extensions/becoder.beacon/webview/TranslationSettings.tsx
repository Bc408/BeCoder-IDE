/* Copyright (c) BeCoder contributors. Licensed under MIT. */
import type { SettingsCommand, SettingsSnapshot } from '../src/modelConfiguration';
import { resolveCapabilities } from '../src/models';
import { MicrosoftMark, providerName } from './ProviderIdentity';
import type { ProviderId } from '../src/connection';
import { SettingsSelect, Switch, type SettingsSelectOption } from './SettingsDialogs';

const zh = document.documentElement.lang.startsWith('zh');
const t = (en: string, cn: string) => zh ? cn : en;
export function TranslationSettings({ snapshot, run, error }: { snapshot: SettingsSnapshot; run(command: Omit<SettingsCommand, 'requestId' | 'revision'>): Promise<boolean>; error?: string }) {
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
		<h2>{t('English words', '英文单词')}</h2>
		<section className="settings-card"><div className="settings-row"><div className="settings-row-copy">
			<span className="settings-row-title">{t('Dictionary source', '词典来源')}</span><small>{t('No dictionary is available. For a single word, choose regular translation manually.', '通用词典暂不可用。查询单词时可手动选择普通翻译。')}</small>
		</div></div>
		<div className="settings-row"><div className="settings-row-copy"><span className="settings-row-title">{t('Show competitive programming meanings first', '优先显示算法竞赛释义')}</span>
			<small>{t('Only affects the order when both meanings are available.', '仅在两类释义均可用时调整展示顺序。')}</small></div>
			<div className="settings-row-control"><Switch label={t('Show competitive programming meanings first', '优先显示算法竞赛释义')} checked={snapshot.contestFirst ?? true} disabled={snapshot.pending}
				onChange={enabled => { void run({ type: 'setContestFirst', provider: selected?.provider ?? 'deepseek', enabled }); }} /></div>
		</div></section>
		{(error || snapshot.translationError) && <p role="alert" className="settings-feedback failure">{error || snapshot.translationError}</p>}
	</>;
}
