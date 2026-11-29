/* Copyright (c) BeCoder contributors. Licensed under MIT. */
import { providers, type ProviderId } from '../src/connection';
import deepseekLogo from '../resources/deepseek.svg';
import bailianLogo from '../resources/bailian-color.svg';
import moonshotLogo from '../resources/moonshot.svg';
import ollamaLogo from '../resources/ollama.svg';
import openaiLogo from '../resources/openai.svg';

const logos = { deepseek: deepseekLogo, bailian: bailianLogo, moonshot: moonshotLogo, ollama: ollamaLogo };

export function providerName(provider: ProviderId): string {
	if (provider === 'custom') { return document.documentElement.lang.startsWith('zh') ? '自定义' : 'Custom'; }
	return provider === 'bailian' ? document.documentElement.lang.startsWith('zh') ? '百炼' : 'Bailian' : providers[provider].name;
}
export function ProviderMark({ provider }: { provider: ProviderId }) {
	if (provider === 'custom') { return <span className="provider-mark provider-mark-openai" style={{ maskImage: `url(${JSON.stringify(openaiLogo)})` }} aria-hidden="true" />; }
	return <img className={'provider-mark' + (provider === 'moonshot' || provider === 'ollama' ? ' provider-mark-mono' : '')} src={logos[provider]} alt="" />;
}
export function MicrosoftMark() {
	return <svg className="provider-mark" viewBox="0 0 20 20" aria-hidden="true"><path fill="#f25022" d="M0 0h9v9H0z" /><path fill="#7fba00" d="M11 0h9v9h-9z" /><path fill="#00a4ef" d="M0 11h9v9H0z" /><path fill="#ffb900" d="M11 11h9v9h-9z" /></svg>;
}
