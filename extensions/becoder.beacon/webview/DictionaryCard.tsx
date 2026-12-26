/* Copyright (c) BeCoder contributors. Licensed under MIT. */
import type { DictionaryView } from '../src/auxiliaryProtocol';

const zh = document.documentElement.lang.startsWith('zh');
const t = (en: string, cn: string) => zh ? cn : en;

function sourceLink(value: string) {
	if (!URL.canParse(value)) { return undefined; }
	const url = new URL(value);
	return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
}

export function DictionaryCard({ entry }: { entry: DictionaryView }) {
	const contest = (entry.contest || !!entry.collocations?.length) && <section>
		<h3>{t('Competitive programming', '算法竞赛释义')}</h3>
		{entry.contest && <p>{entry.contest}</p>}
		{!!entry.collocations?.length && <p className="aux-muted">{entry.collocations.join(' · ')}</p>}
	</section>;
	return <div className="aux-dictionary">
		<h2 lang="en">{entry.word}</h2>
		{(entry.ukIpa || entry.usIpa) && <div className="aux-ipa">
			{entry.ukIpa && <span>{t('UK', '英')} <span lang="en-GB">{entry.ukIpa}</span></span>}
			{entry.usIpa && <span>{t('US', '美')} <span lang="en-US">{entry.usIpa}</span></span>}
		</div>}
		{entry.contestFirst && contest}
		{!!entry.senses?.length && <section>
			<h3>{t('General meanings', '常用释义')}</h3>
			{entry.senses.map(({ pos, text }, index) => <p key={index}><i>{pos}</i> {text}</p>)}
		</section>}
		{!entry.contestFirst && contest}
		{!!entry.forms?.length && <section><h3>{t('Word forms', '词形变化')}</h3><p>{entry.forms.join(' · ')}</p></section>}
		{!!entry.examples?.length && <section>
			<h3>{t('Examples', '双语例句')}</h3>
			{entry.examples.map(({ en, zh }, index) => <p key={index}><span lang="en">{en}</span><br /><span className="aux-muted" lang="zh-CN">{zh}</span></p>)}
		</section>}
		{!!entry.sources.length && <section className="aux-sources">
			<h3>{t('Sources', '来源')}</h3>
			{entry.sources.map(({ title, url }, index) => {
				const href = sourceLink(url);
				return <span key={index}>{title}{href && <span className="aux-muted"> · {href}</span>}</span>;
			})}
		</section>}
	</div>;
}
