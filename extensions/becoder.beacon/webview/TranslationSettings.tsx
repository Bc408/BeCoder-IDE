/* Copyright (c) BeCoder contributors. Licensed under MIT. */
import type { SettingsCommand, SettingsSnapshot } from '../src/modelConfiguration';
import { resolveCapabilities } from '../src/models';
import { providerName } from './ProviderIdentity';
import type { ProviderId } from '../src/connection';

const zh = document.documentElement.lang.startsWith('zh');
const t = (en: string, cn: string) => zh ? cn : en;
export function TranslationSettings({ snapshot, run, error }: { snapshot: SettingsSnapshot; run(command: Omit<SettingsCommand, 'requestId' | 'revision'>): Promise<boolean>; error?: string }) {
	const selected = snapshot.translationSelection;
	const choices = Object.entries(snapshot.providers).flatMap(([id, profile]) => profile.models.filter(model => ['chat', 'unknown'].includes(resolveCapabilities(id as ProviderId, profile.baseURL, model.id, model.discovered, model.settings).purpose)).map(model => ({ provider: id as ProviderId, id: model.id, name: providerName(id as ProviderId) + ' · ' + model.name })));
	const selectedValue = selected ? JSON.stringify(selected) : '';
	const selectedName = choices.find(choice => choice.provider === selected?.provider && choice.id === selected?.model)?.name;
	return <>
		<header className="settings-header"><h1>{t('Problem translation', '题面翻译')}</h1></header>
		<section className="settings-card"><div className="settings-row"><div className="settings-row-copy"><label className="settings-row-title" htmlFor="translation-model">{t('Translation model', '翻译模型')}</label><small>{t('Choose independently; uses the saved provider connection and API key.', '独立选择，复用已保存的服务商连接与密钥。')}</small></div>
		<div className="settings-row-control"><select id="translation-model" value={selectedValue} title={selectedName} disabled={snapshot.pending} onChange={event => {
			const selection = JSON.parse(event.target.value);
			void run({ type: 'selectTranslationModel', provider: selection.provider, id: selection.model });
		}}><option value="" disabled>{t('Choose a model', '选择模型')}</option>{selected && !choices.some(choice => choice.provider === selected.provider && choice.id === selected.model) && <option value={selectedValue} disabled>{t('Selected model unavailable', '所选模型不可用')}</option>}{choices.map(choice => <option key={choice.provider + ':' + choice.id} value={JSON.stringify({ provider: choice.provider, model: choice.id })}>{choice.name}</option>)}</select></div></div></section>
		{selectedName && <p className="settings-note translation-selected-model">{selectedName}</p>}
		<section className="settings-card"><div className="settings-row"><div className="settings-row-copy"><label className="settings-row-title" htmlFor="translation-thinking">{t('Translation thinking', '翻译思考')}</label><small>{t('Applies to the next translation. Keep model settings if the service requires thinking.', '仅影响下一次翻译。服务要求开启思考时，可沿用模型设置。')}</small></div>
		<div className="settings-row-control"><select id="translation-thinking" value={snapshot.translationThinking ?? 'disabled'} disabled={snapshot.pending} onChange={event => {
			void run({ type: 'setTranslationThinking', provider: selected?.provider ?? 'deepseek', thinking: event.target.value as 'disabled' | 'model-default' });
		}}><option value="disabled">{t('Prefer thinking off (default)', '优先关闭思考（默认）')}</option><option value="model-default">{t('Keep model settings', '沿用模型设置')}</option></select></div></div></section>
		{selected?.provider === 'custom' && <p className="settings-note">{t('Custom uses the service default for reasoning; BeCoder cannot confirm that thinking is disabled.', '自定义服务使用服务默认的推理行为，BeCoder 无法确认已关闭思考。')}</p>}
		<p className="settings-note">{t('Translation uses a dedicated prompt without chat history. Select a missing language on the problem page to translate.', '翻译使用专用提示词，不携带聊天历史。在题面页选择缺失的语种即可翻译。')}</p>
		{!choices.length && <p className="settings-note">{t('Add a text model under Model configuration first.', '请先在“模型配置”中添加文本模型。')}</p>}
		{(error || snapshot.translationError) && <p role="alert" className="settings-feedback failure">{error || snapshot.translationError}</p>}
	</>;
}
