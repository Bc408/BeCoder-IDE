/* Copyright (c) BeCoder contributors. Licensed under MIT. */
import type { AuxTabView, DictionaryProgress, DictionaryView } from '../src/auxiliaryProtocol';
import { MathFormula } from './elements';

const zh = document.documentElement.lang.startsWith('zh');
const t = (en: string, cn: string) => zh ? cn : en;
const relations = new Map([
	['exact', t('Exact match', '精确匹配')],
	['plural', t('Plural', '复数')],
	['thirdPerson', t('Third-person singular', '第三人称单数')],
	['past', t('Past tense', '过去式')],
	['pastParticiple', t('Past participle', '过去分词')],
	['presentParticiple', t('Present participle', '现在分词')],
	['comparative', t('Comparative', '比较级')],
	['superlative', t('Superlative', '最高级')]
]);

function describe(values: readonly string[]) {
	return values.map(value => relations.get(value)).filter(Boolean).join(t(', ', '、'));
}

function sourceLink(value?: string) {
	if (!value || !URL.canParse(value)) { return undefined; }
	const url = new URL(value);
	return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
}

export type DictionaryAction = 'retryDictionary' | 'dictionarySettings';

const statuses = {
	loading: t('Looking up general meanings…', '正在查询通用释义…'),
	miss: t('No general entry found.', '在线词典未收录该词。'),
	auth: t('Check your UApiPro API key.', 'UApiPro 密钥无效，请检查密钥。'),
	forbidden: t('This key cannot access the dictionary.', '当前密钥无权使用单词查询。'),
	quota: t('Dictionary quota exhausted.', '在线词典额度已用尽。'),
	rate: t('Too many lookups. Try again later.', '查词过于频繁，请稍后重试。'),
	timeout: t('The dictionary request timed out.', '在线查词超时。'),
	invalid: t('No usable definition was returned.', '未取得有效的通用释义。'),
	unavailable: t('General meanings are temporarily unavailable.', '通用释义暂不可用。'),
	changed: t('Dictionary settings changed. Retry to use the new settings.', '词典设置已更改，请重试。'),
	storage: t('Cannot read the saved key.', '无法读取已保存的密钥。')
};

function OnlineMeanings({ progress, act, busy }: { progress: DictionaryProgress; act(type: DictionaryAction): void; busy: boolean }) {
	const { status, query, entry, localError } = progress;
	const settings = ['auth', 'forbidden', 'storage', 'quota'].includes(status);
	const retry = progress.stopped || localError || !['loading', 'miss', 'hit'].includes(status);
	// This subtree is display-only. It is never a selection source for a new translation or quote.
	return <div className="aux-online" key={query}>
		{entry && <>
			<section>
				<h3>{t('General meanings', '通用释义')}</h3>
				{entry.word !== query && <strong lang="en">{entry.word}</strong>}
				{(entry.ukIpa || entry.usIpa) && <div className="aux-ipa aux-muted">
					{entry.ukIpa && <span>{t('UK', '英')} <span lang="en-GB">{entry.ukIpa}</span></span>}
					{entry.usIpa && <span>{t('US', '美')} <span lang="en-US">{entry.usIpa}</span></span>}
				</div>}
				{Array.from(Map.groupBy(entry.senses, sense => sense.pos), ([pos, meanings]) => <div className="aux-senses" key={pos}>
					<i lang="en">{pos}</i><div lang="zh-CN">{meanings.map(({ text }, i) => <p key={i}>{text}</p>)}</div>
				</div>)}
			</section>
			{!!entry.forms.length && <section><h3>{t('Word forms', '词形变化')}</h3>
				{entry.forms.map(({ name, value }, i) => <p key={i}><span className="aux-muted">{name}</span> <span lang="en">{value}</span></p>)}
			</section>}
			{[entry.phrases, entry.examples].map((rows, group) => {
				if (!rows.length) { return null; }
				const items = rows.map(({ en, zh }, i) => <p key={i}><span lang="en">{en}</span>{group ? <br /> : ' '}<span className="aux-muted" lang="zh-CN">{zh}</span></p>);
				return <section key={group}><h3>{group ? t('Examples', '双语例句') : t('Common phrases', '常用搭配')}</h3>
					{items.slice(0, 3)}
					{items.length > 3 && <details><summary>{t('More', '查看更多')} ({items.length - 3})</summary>{items.slice(3)}</details>}
				</section>;
			})}
		</>}
		{localError && <p className="aux-muted">{t('Local dictionary unavailable.', '本地竞赛词库暂不可用。')}</p>}
		{status !== 'hit' && !progress.stopped && <p className="aux-muted" role="status">{statuses[status]}</p>}
		{(settings || retry) && <div className="aux-actions">
			{settings && <button onClick={() => act('dictionarySettings')}>{t('Dictionary settings', '词典设置')}</button>}
			{retry && <button disabled={busy} onClick={() => act('retryDictionary')}>{t('Retry lookup', '重新查词')}</button>}
		</div>}
	</div>;
}

interface Props {
	general?: DictionaryProgress;
	busy: boolean;
	act(type: DictionaryAction): void;
	entry: DictionaryView;
	raw: string;
	choice: NonNullable<AuxTabView['wordChoice']>;
	onChoose(index: number): void;
}

export function DictionaryCard({ entry, raw, choice, onChoose, general, busy, act }: Props) {
	const selected = choice.options[choice.index];
	const senses = Map.groupBy(entry.senses, sense => sense.pos);
	const numbers = new Map(entry.sources.map(({ id }, index) => [id, index + 1]));
	const references = (ids: readonly string[]) => {
		const refs = ids.map(id => numbers.get(id)).filter(Boolean).join(', ');
		return refs && <sup className="aux-references" aria-label={`${t('Sources', '来源')}: ${refs}`}>[{refs}]</sup>;
	};
	return <div className="aux-dictionary" data-aux-part="card">
		<h2 lang="en">{entry.word}</h2>
		{(raw !== entry.word || selected.relations.some(value => value !== 'exact')) && <div className="aux-relation aux-muted">
			{t('Original', '原文')} <span className="aux-word-raw" lang="en">{raw}</span> · {describe(selected.relations)}
		</div>}
		{choice.options.length > 1 && <div key={choice.listRevision} className="aux-choices" role="group" aria-label={t('Choose headword', '切换词头')}>
			{choice.options.map(({ word }, index) => <button type="button" key={word} lang="en" disabled={!!general && busy && (general.status !== 'loading' || !!general.stopped)} aria-pressed={index === choice.index}
				onMouseDown={event => event.preventDefault()} onClick={() => onChoose(index)}>{word}</button>)}
		</div>}
		{(entry.ukIpa || entry.usIpa) && <div className="aux-ipa">
			{entry.ukIpa && <span>{t('UK', '英')} <span lang="en-GB">{entry.ukIpa}</span></span>}
			{entry.usIpa && <span>{t('US', '美')} <span lang="en-US">{entry.usIpa}</span></span>}
			{entry.ipaSourceIds && references(entry.ipaSourceIds)}
		</div>}
		{general?.localLoading && <p className="aux-muted" role="status">{t('Looking up competitive programming terms…', '正在查询竞赛释义…')}</p>}
		{!!entry.contest?.length && <section>
			<h3>{t('Competitive programming', '算法竞赛释义')}</h3>
			{entry.contestWord && <p className="aux-muted">{t('Headword', '词头')} · <span lang="en">{entry.contestWord}</span></p>}
			{entry.contest.map(({ id, text, collocations, collocationSourceIds, note, noteSourceIds, formula, sourceIds }) => <div key={id} className="aux-contest" lang="zh-CN">
				<p>{text}{references(sourceIds)}</p>
				{formula && <div className="aux-formula" role="math" aria-label={formula.text}>
					<MathFormula expression={formula.tex} display={true} /><span className="aux-formula-text">{formula.text}</span>{references(formula.sourceIds)}
				</div>}
				{note && <p>{note}{noteSourceIds && references(noteSourceIds)}</p>}
				{!!collocations?.length && <p className="aux-muted">{collocations.join(' · ')}{collocationSourceIds && references(collocationSourceIds)}</p>}
			</div>)}
		</section>}
		{!!entry.senses.length && <section>
			<h3>{t('General meanings', '通用释义')}</h3>
			{Array.from(senses, ([pos, meanings]) => <div key={pos} className="aux-senses">
				<i lang="en">{pos}</i>
				<div lang="zh-CN">{meanings.map(({ id, text, sourceIds }) => <p key={id}>{text}{references(sourceIds)}</p>)}</div>
			</div>)}
		</section>}
		{!!entry.forms?.length && <section>
			<h3>{t('Word forms', '词形变化')}</h3>
			{entry.forms.map(({ word, relations, note, sourceIds }) => <p key={word}>
				<span lang="en">{word}</span> <span className="aux-muted">{describe(relations)}{note && ` · ${note}`}</span>{references(sourceIds)}
			</p>)}
			{entry.formsNote && <p className="aux-muted">{entry.formsNote.text}{references(entry.formsNote.sourceIds)}</p>}
		</section>}
		{!!entry.examples?.length && <section>
			<h3>{t('Examples', '双语例句')}</h3>
			{entry.examples.map(({ en, zh, sourceIds }, index) => <p key={index}>
				<span lang="en">{en}</span><br /><span className="aux-muted" lang="zh-CN">{zh}</span>{references(sourceIds)}
			</p>)}
		</section>}
		{general && <OnlineMeanings progress={general} busy={busy} act={act} />}
		{(!!entry.sources.length || general?.entry) && <section className="aux-sources">
			<h3>{t('Sources', '来源')}</h3>
			{general?.entry && <p>UApiPro · {t('General meanings (display only; cannot be quoted or translated)', '通用释义（仅供阅读，不支持引用或再次翻译）')}</p>}
			{entry.sources.map(({ id, title, url }, index) => {
				const href = sourceLink(url);
				return <p key={id}>[{index + 1}] {title}{href && <span className="aux-muted"> · {href}</span>}</p>;
			})}
		</section>}
	</div>;
}
