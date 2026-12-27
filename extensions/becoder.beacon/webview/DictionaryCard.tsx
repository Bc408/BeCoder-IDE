/* Copyright (c) BeCoder contributors. Licensed under MIT. */
import type { AuxTabView, DictionaryView } from '../src/auxiliaryProtocol';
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

interface Props {
	entry: DictionaryView;
	raw: string;
	choice: NonNullable<AuxTabView['wordChoice']>;
	onChoose(index: number): void;
}

export function DictionaryCard({ entry, raw, choice, onChoose }: Props) {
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
			{choice.options.map(({ word }, index) => <button type="button" key={word} lang="en" aria-pressed={index === choice.index}
				onMouseDown={event => event.preventDefault()} onClick={() => onChoose(index)}>{word}</button>)}
		</div>}
		{(entry.ukIpa || entry.usIpa) && <div className="aux-ipa">
			{entry.ukIpa && <span>{t('UK', '英')} <span lang="en-GB">{entry.ukIpa}</span></span>}
			{entry.usIpa && <span>{t('US', '美')} <span lang="en-US">{entry.usIpa}</span></span>}
			{entry.ipaSourceIds && references(entry.ipaSourceIds)}
		</div>}
		{!!entry.contest?.length && <section>
			<h3>{t('Competitive programming', '算法竞赛释义')}</h3>
			{entry.contest.map(({ id, text, collocations, collocationSourceIds, note, noteSourceIds, formula, sourceIds }) => <div key={id} className="aux-contest" lang="zh-CN">
				<p>{text}{references(sourceIds)}</p>
				{formula && <div className="aux-formula" role="math" aria-label={formula.text}>
					<MathFormula expression={formula.tex} display={true} /><span className="aux-formula-text">{formula.text}</span>{references(formula.sourceIds)}
				</div>}
				{note && <p>{note}{noteSourceIds && references(noteSourceIds)}</p>}
				{!!collocations?.length && <p className="aux-muted">{collocations.join(' · ')}{collocationSourceIds && references(collocationSourceIds)}</p>}
			</div>)}
		</section>}
		<section>
			<h3>{t('General meanings', '通用释义')}</h3>
			{Array.from(senses, ([pos, meanings]) => <div key={pos} className="aux-senses">
				<i lang="en">{pos}</i>
				<div lang="zh-CN">{meanings.map(({ id, text, sourceIds }) => <p key={id}>{text}{references(sourceIds)}</p>)}</div>
			</div>)}
		</section>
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
		{!!entry.sources.length && <section className="aux-sources">
			<h3>{t('Sources', '来源')}</h3>
			{entry.sources.map(({ id, title, url }, index) => {
				const href = sourceLink(url);
				return <p key={id}>[{index + 1}] {title}{href && <span className="aux-muted"> · {href}</span>}</p>;
			})}
		</section>}
	</div>;
}
