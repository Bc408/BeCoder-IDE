/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// allow-any-unicode-comment-file

/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2018 引领天下. MIT License.
 *  Adapted from yltx/vscode-luogu v4.18.2 (dbced7c2cd0aca345cfa6f91de64b59c02806341).
 *  BeCoder changes: shared OJ data/commands, localization, removed peripheral features.
 *  See ThirdPartyNotices.txt for the original license.
 *--------------------------------------------------------------------------------------------*/

import React, { useId, useLayoutEffect, useRef } from 'react';
import { VSCodeButton, VSCodeDropdown, VSCodeOption } from './uiToolkit';
import SubmissionControls from './submissionControls';
import type { PanelState } from '../../src/views/model';
import { localizeLabels } from '../../src/views/labels';
import chineseLabels from '../../l10n/bundle.l10n.zh-cn.json';
import type { Section } from '../../src/domain';
import { contentFragment, highlightCodeBlocks } from '../content';
import { lanqiaoStatement } from '../lanqiaoStatement';
import { difficultyLabel, tagLabel } from '../problemMetadata';
import type { Root } from 'hast';
import send from '../request';
import { installProblemSelection } from '../problemSelection';
import CopyablePre from './copyablePre';
import { installCodeCopyButtons } from './codeCopy';
import { CphIcon, RetranslateIcon, Spinner, Tag, resourceText } from './presentation';

// Each picker option uses its own language for translation status.
const statementStatus = {
	// allow-any-unicode-next-line
	'zh-CN': { missing: '未翻译', translated: '译文' },
	en: { missing: 'not translated yet', translated: 'translated' }
};

const translations: Readonly<Record<string, string>> = chineseLabels;
const statementLabels = {
	'zh-CN': localizeLabels(message => translations[message] ?? message),
	en: localizeLabels(message => message)
};

function Content({ section, url, scope, labels, lanqiao = false, problemTitle, originalContent, originalTitle }: { section: Section; url: string; scope: string; labels: Record<string, string>; lanqiao?: boolean; problemTitle?: string; originalContent?: string; originalTitle?: string }) {
	const root = useRef<HTMLElement>(null);
	// Reuse the displayed source on language changes; a saved translation can also open first.
	const sourceTree = useRef<{ content: string; tree: Root }>();
	// Remove the previous body before the new menu generation can accept a selection.
	useLayoutEffect(() => {
		let disposed = false, cleanup: (() => void) | undefined, syntax: { dispose(): void } | undefined;
		const article = root.current!;
		article.replaceChildren();
		article.setAttribute('aria-busy', 'true');
		const pending = document.createElement('span');
		pending.setAttribute('role', 'status');
		pending.textContent = labels.rendering;
		article.append(pending);
		const render = async () => {
			const cached = sourceTree.current;
			const [tree, original] = await Promise.all([
				send<Root>({ action: 'renderContent', content: section.content, format: section.format }),
				!originalContent ? undefined : cached?.content === originalContent ? cached.tree : send<Root>({ action: 'renderContent', content: originalContent, format: 'markdown' }).catch(() => undefined)
			]);
			if (disposed) { return; }
			let rendered = tree;
			if (lanqiao && section.format === 'markdown') {
				sourceTree.current = originalContent && original ? { content: originalContent, tree: original } : { content: section.content, tree };
				rendered = lanqiaoStatement(tree, problemTitle, original && { tree: original, title: originalTitle });
			}
			article.replaceChildren(contentFragment(rendered, section.format === 'html' ? scope : undefined));
			syntax = highlightCodeBlocks(article);
			article.setAttribute('aria-busy', 'false');
			cleanup = installCodeCopyButtons(article, labels);
		};
		void render().catch(() => {
			if (!disposed) {
				article.setAttribute('aria-busy', 'false');
				const error = document.createElement('p');
				error.setAttribute('role', 'alert');
				error.textContent = labels.renderFailed;
				article.replaceChildren(error);
			}
		});
		return () => { disposed = true; syntax?.dispose(); cleanup?.(); };
	}, [section.format, section.content, url, scope, lanqiao, problemTitle, originalContent, originalTitle, labels.rendering, labels.renderFailed, labels.copy, labels.copied, labels.copyFailed]);
	return <article className={'luogu-markdown'} ref={root} />;
}

// Cropped from viewProblem/app.tsx: the original header, controls and paired sample layout.
export default function Problem({ state: inputState }: { state: PanelState & { selectionVersion?: number } }) {
	const body = useRef<HTMLDivElement>(null);
	const { selectionVersion } = inputState;
	useLayoutEffect(() => {
		return body.current && selectionVersion !== undefined ? installProblemSelection(body.current, selectionVersion) : undefined;
	}, [selectionVersion]);
	const data = inputState.problem!, problemId = data.ref.site === 'nowcoder' ? data.ref.nativeId.replace(/^problem\//, 'NC').replace(/^contest\//, '').replace('/', ' / ') : data.ref.nativeId.split('/').at(-1)!, languagesList = ['zh-CN', 'en'] as const;
	const choosedLanguage = inputState.locale ?? data.bodies[0]?.locale;
	const problemContent = data.bodies.find(body => body.locale === choosedLanguage) ?? data.bodies[0];
	const scope = useId() + (problemContent?.locale ?? '');
	const locale = problemContent?.locale === 'zh-CN' ? 'zh-CN' : 'en';
	const state = { ...inputState, labels: statementLabels[locale] };
	const title = problemContent?.title ?? data.title;
	const translation = state.translation;
	const progressLabels = translation ? statementLabels[translation.target] : state.labels;
	const translationPhase = translation?.phase && progressLabels[{ waiting: 'translationWaiting', receiving: 'translationReceiving', validating: 'translationValidating', saving: 'translationSaving', retry: 'translationRetry' }[translation.phase]];
	const lanqiao = data.ref.site === 'lanqiao';
	const source = lanqiao && problemContent?.origin === 'translation' ? data.bodies.find(body => body.locale === 'zh-CN' && body.origin !== 'translation') : undefined;
	const content = (notes: boolean) => problemContent?.sections.map((section, index) => {
		if (section.kind === 'sample-explanation' || (section.kind === 'notes') !== notes) { return null; }
		const original = source?.sections[index];
		return <div key={index}>
			{section.heading && <h2>{section.heading}</h2>}
			<Content section={section} url={data.ref.url} scope={scope} labels={state.labels} lanqiao={lanqiao}
				problemTitle={!notes && index === 0 ? title : undefined} originalTitle={!notes && index === 0 ? source?.title ?? data.title : undefined}
				originalContent={original?.format === 'markdown' && section.format === 'markdown' && original.kind === section.kind ? original.content : undefined} />
		</div>;
	});
	return <>
		<header>
			<div>
				<h1><a href={data.ref.url}>{problemId}</a>{' '}{title.startsWith(problemId + ' ') ? title.slice(problemId.length + 1) : title}</h1>
				<div>
					<VSCodeDropdown className={'statement-language'} ariaLabelledby={state.labels.statementLanguage} value={choosedLanguage}
						onChange={event => { void send({ action: 'selectLocale', locale: event.target.value as 'zh-CN' | 'en' }).catch(() => undefined); }}>
						{languagesList.map(locale => {
							const body = data.bodies.find(body => body.locale === locale);
							const statusLabels = statementStatus[locale];
							const status = !body ? statusLabels.missing : body.origin === 'translation' ? statusLabels.translated : undefined;
							return <VSCodeOption value={locale} key={locale}>{locale + (status ? '(' + status + ')' : '')}</VSCodeOption>;
						})}
					</VSCodeDropdown>
					{problemContent?.origin === 'translation' && <VSCodeButton onClick={() => { void send({ action: 'retranslate' }).catch(() => undefined); }} appearance={'primary'} disabled={!!translation} className={'problem-action problem-action-retranslate'} aria-label={state.labels.retranslate} title={state.labels.retranslate}><RetranslateIcon /></VSCodeButton>}
					<VSCodeButton onClick={() => { void send({ action: 'importCph' }).catch(() => undefined); }} appearance={'primary'} className={'problem-action problem-action-cph'} aria-label={state.labels.importCph} title={state.labels.importCph}><CphIcon /></VSCodeButton>
					<SubmissionControls state={state} />
				</div>
			</div>
			<div className={'problem-limits'}>
				{data.limits.map(limit => <div className={'problem-limit'} key={limit.label}><div>{state.labels[limit.label] ?? limit.label}</div><div>{data.ref.site === 'lanqiao' ? resourceText(limit.value, limit.label === 'Time Limit') : limit.value}</div></div>)}
				{!state.acmMode && data.difficulty && <div className={'problem-difficulty'}><div>{state.labels.difficulty}</div><div><Tag label={difficultyLabel(data.difficulty.label, locale)} color={data.difficulty.color} /></div></div>}
				{!state.acmMode && !!data.tags?.length && <div className={'problem-tags haveTag'} tabIndex={0} aria-label={state.labels.tags}>
					<div>{state.labels.tags}</div>
					<div>
						<svg aria-hidden={'true'} viewBox={'0 0 16 16'}><path d={'m3 6 5 5 5-5'} /></svg>
					</div>
					<div><div className={'problem-tag-list'}>{data.tags.map((tag, index) => <Tag key={index} label={tagLabel(tag.label, locale)} color={tag.color} />)}</div></div>
				</div>}
				{data.interactive && <div><div>{state.labels.interactive}</div></div>}
			</div>
		</header>
		{translation && <div className={'statement-translation-progress'} lang={translation.target} role={'status'} aria-live={'polite'} aria-atomic={'true'}>
			<span className={'statement-translation-indicator'} aria-hidden={'true'}>{translation.phase !== 'retry' && <Spinner label={''} size={16} />}</span>
			<div className={'statement-translation-copy'}><strong>{translation.target === 'zh-CN' ? progressLabels.translatingChinese : progressLabels.translatingEnglish}</strong><span>{translationPhase}{translation.total > 1 && <span className={'statement-translation-count'}>{translation.completed}/{translation.total}</span>}</span></div>
			<div className={'statement-translation-actions'}>{translation.phase === 'retry' && <VSCodeButton appearance={'primary'} onClick={() => { void send({ action: 'retryTranslation' }).catch(() => undefined); }}>{progressLabels.retryTranslation}</VSCodeButton>}
				<VSCodeButton appearance={'secondary'} onClick={() => { void send({ action: 'cancelTranslation' }); }}>{progressLabels.cancelTranslation}</VSCodeButton></div>
		</div>}
		<div className={'problemContent'} ref={body}>
			{content(false)}
			{data.samples.length > 0 && <div>
				<h2>{state.labels.samples}</h2>
				<div className={'problemSamples'}>
					{data.samples.map(({ input, output }, id) => <div key={id} className={'sample-grid'}>
						<div><h3>{state.labels.input}#{id + 1}</h3><CopyablePre labels={state.labels}><code>{input}</code></CopyablePre></div>
						<div><h3>{state.labels.output}#{id + 1}</h3><CopyablePre labels={state.labels}><code>{output}</code></CopyablePre></div>
						{problemContent?.sections.filter(section => section.kind === 'sample-explanation' && section.sampleIndex === id).map((section, index) => <div className={'sample-explanation'} key={index}><h3>{state.labels.sampleExplanation} #{id + 1}</h3><Content section={section} url={data.ref.url} scope={scope} labels={state.labels} /></div>)}
					</div>)}
				</div>
			</div>}
			{content(true)}
		</div>
	</>;
}
