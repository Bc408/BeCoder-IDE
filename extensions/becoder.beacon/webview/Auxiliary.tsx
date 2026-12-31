/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { Fragment, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { readContentSelection } from '../../becoder.shared/browser/content/selection';
import type { AuxModels, AuxSelection, AuxTabView, AuxView } from '../src/auxiliaryProtocol';
import { DictionaryCard, type DictionaryAction } from './DictionaryCard';
import { MathFormula, MessageResponse } from './elements';
import { Icon } from './Icon';
import { AssistantActions, useClock } from './MessageActions';
import { ModelPicker } from './ModelPicker';
import './auxiliary.css';

const zh = document.documentElement.lang.startsWith('zh');
const t = (en: string, cn: string) => zh ? cn : en;
const prompts: Record<AuxTabView['kind'], string> = {
	diagnostic: t('Ask about this error', '继续询问这个错误'),
	quote: t('Ask about the quote', '针对引用内容提问'),
	translation: t('Ask about the translation', '针对翻译内容提问'),
	word: t('Ask about this word', '针对这个单词提问')
};

// Keep the last requested index local to its tab and list. Only the host can
// change the selected option, the visible card and the context of a question.
type LocalView = Omit<AuxView, 'tabs'> & { tabs: (AuxTabView & { pendingWord?: { index: number; revision: number } })[] };

function mergeView(previous: LocalView | undefined, next: AuxView): LocalView {
	if (!previous) { return next; }
	// Streaming snapshots can overtake edits, including edits in a tab just left.
	const tabs = new Map(previous.tabs.map(tab => [tab.id, tab]));
	return { ...next, tabs: next.tabs.map(tab => {
		const local = tabs.get(tab.id);
		if (!local) { return tab; }
		const current = local.draftRevision > tab.draftRevision ? { ...tab, draft: local.draft, draftRevision: local.draftRevision } : tab;
		const choice = tab.wordChoice;
		if (local.pendingWord && choice && choice.listRevision === local.wordChoice?.listRevision && choice.selectionRevision < local.pendingWord.revision) {
			return { ...current, pendingWord: local.pendingWord };
		}
		return current;
	}) };
}

function TaskIcon({ kind }: { kind: AuxTabView['kind'] }) {
	if (kind === 'translation' || kind === 'word') { return <Icon name={kind === 'translation' ? 'translate' : 'search'} />; }
	const path = kind === 'diagnostic'
		? 'M22 12A10 10 0 1 1 2 12a10 10 0 0 1 20 0ZM8.7 8.7l6.6 6.6m0-6.6-6.6 6.6'
		: 'M4 5h6v6c0 4-2 6-5 8l-1-2c2-1 3-3 3-5H4zM14 5h6v6c0 4-2 6-5 8l-1-2c2-1 3-3 3-5h-3z';
	return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>;
}

type BarAction = 'select' | 'closeTab';
type WindowAction = 'minimize' | 'toggleMaximize' | 'close';
type HostMessage = AuxView | AuxModels | { type: 'minimized'; instance: string; value: boolean } | { type: 'windowState'; instance: string; maximized: boolean } | { type: 'focus'; instance: string };

function adjacent(key: string, index: number, count: number) {
	switch (key) {
		case 'Home': return 0;
		case 'End': return count - 1;
		case 'ArrowLeft': case 'ArrowUp': return (index + count - 1) % count;
		case 'ArrowRight': case 'ArrowDown': return (index + 1) % count;
		default: return undefined;
	}
}

function TabBar({ view, maximized, act, control, post }: { post(message: unknown): void; view: AuxView; maximized: boolean; act(type: BarAction, tabId: string): void; control(action: WindowAction): void }) {
	const { tabs, activeId } = view;
	const strip = useRef<HTMLDivElement>(null);
	const menu = useRef<HTMLDivElement>(null);
	const [overflow, setOverflow] = useState(false);
	const all = t('List all tabs', '列出全部标签页');
	const minimize = t('Minimize', '最小化');
	const maximize = maximized ? t('Restore', '还原') : t('Maximize', '最大化');
	const close = t('Close all tabs and the auxiliary window', '关闭所有标签页和辅助窗口');
	const label = (tab: AuxTabView) => tab.unread && tab.id !== activeId ? `${tab.title} · ${t('Unread', '未读')}` : tab.title;
	useLayoutEffect(() => {
		const line = strip.current!;
		const items = line.querySelector<HTMLElement>('[role="tablist"]')!;
		const resize = new ResizeObserver(() => {
			setOverflow(items.offsetWidth > line.clientWidth);
			items.querySelector('[aria-selected="true"]')?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		});
		resize.observe(line);
		resize.observe(items);
		return () => resize.disconnect();
	}, []);
	useLayoutEffect(() => {
		strip.current?.querySelector('[aria-selected="true"]')?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	}, [activeId, overflow]);
	const drag = useRef<{ pointer: number; x: number; y: number; moved: boolean }>(undefined);
	const finish = () => { drag.current = undefined; };
	return <header className="aux-bar" onPointerDown={event => {
		finish();
		if (maximized || event.button !== 0 || !event.isPrimary || !(event.target instanceof Element)
			|| event.target.closest('button:not([role="tab"]), .aux-menu, .aux-window')) { return; }
		// Capture on the pressed tab itself: a click without movement must still select it.
		const target = event.target.closest('[role="tab"]') ?? event.currentTarget;
		target.setPointerCapture(event.pointerId);
		drag.current = { pointer: event.pointerId, x: event.screenX, y: event.screenY, moved: false };
	}} onPointerMove={event => {
		const start = drag.current;
		if (!start || event.pointerId !== start.pointer || !(event.buttons & 1)) { return; }
		const dx = event.screenX - start.x, dy = event.screenY - start.y;
		if (!start.moved && Math.hypot(dx, dy) < 4) { return; }
		post({ type: 'drag', instance: view.instance, phase: start.moved ? 'move' : 'start', dx, dy });
		start.moved = true;
	}} onPointerUp={event => {
		const start = drag.current;
		if (start?.moved && event.pointerId === start.pointer) {
			post({ type: 'drag', instance: view.instance, phase: 'end', dx: event.screenX - start.x, dy: event.screenY - start.y });
		}
	}} onPointerCancel={finish} onClickCapture={event => {
		if (drag.current?.moved && event.detail) { event.preventDefault(); event.stopPropagation(); }
		finish();
	}}>
		<div className="aux-strip" ref={strip}>
			<div className="aux-track" onWheel={event => {
				if (!event.ctrlKey && Math.abs(event.deltaY) > Math.abs(event.deltaX)) { event.currentTarget.scrollLeft += event.deltaY; }
			}}>
				<div role="tablist" aria-label={t('Tasks', '辅助任务')}>
					{tabs.map((tab, index) => {
						const active = tab.id === activeId;
						const closeLabel = t(`Close ${tab.title}`, `关闭${tab.title}`);
						return <div className="aux-tab" key={tab.id} data-kind={tab.kind} data-unread={!active && tab.unread || undefined}>
							<button role="tab" aria-selected={active} tabIndex={active ? 0 : -1} aria-label={label(tab)} data-becoder-tooltip={label(tab)}
								onClick={() => act('select', tab.id)} onKeyDown={event => {
									if (event.nativeEvent.isComposing) { return; }
									const remove = event.key === 'Delete';
									const next = remove ? (index + 1 < tabs.length ? index + 1 : index - 1) : adjacent(event.key, index, tabs.length);
									if (next === undefined) { return; }
									event.preventDefault();
									strip.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
									if (remove) { act('closeTab', tab.id); } else { act('select', tabs[next].id); }
								}}><TaskIcon kind={tab.kind} /><span>{tab.title}</span></button>
							<button className="aux-dismiss" tabIndex={active ? 0 : -1} aria-label={closeLabel} data-becoder-tooltip={closeLabel} onClick={() => act('closeTab', tab.id)}><Icon name="close" /></button>
						</div>;
					})}
				</div>
			</div>
			{overflow && <button className="aux-all" popoverTarget="aux-tabs" aria-haspopup="menu" aria-label={all} data-becoder-tooltip={all}><Icon name="chevron" /></button>}
			{overflow && <div className="aux-menu" id="aux-tabs" ref={menu} popover="auto" role="menu" aria-label={all} onBeforeToggle={event => {
				// Let the native popover focus the current item synchronously and restore its trigger on Escape.
				const item = event.currentTarget.querySelector<HTMLButtonElement>('[aria-checked="true"]');
				if (item) { item.autofocus = event.newState === 'open'; }
			}}>
				{tabs.map((tab, index) => <button key={tab.id} role="menuitemradio" aria-checked={tab.id === activeId} tabIndex={-1} onClick={() => {
					menu.current?.hidePopover();
					act('select', tab.id);
				}} onKeyDown={event => {
					const next = adjacent(event.key, index, tabs.length);
					if (next !== undefined) { event.preventDefault(); menu.current?.querySelectorAll('button')[next].focus(); }
				}}><TaskIcon kind={tab.kind} />{label(tab)}</button>)}
			</div>}
		</div>
		<div className="aux-window">
			<button aria-label={minimize} data-becoder-tooltip={minimize} onClick={() => control('minimize')}><Icon name="minus" /></button>
			<button aria-label={maximize} data-becoder-tooltip={maximize} onClick={() => control('toggleMaximize')}>
				<svg viewBox="0 0 24 24" aria-hidden="true" stroke="currentColor" strokeWidth="1.5" fill="none"><path d={maximized ? 'M8 8V4H20V16H16M4 8H16V20H4Z' : 'M5 5H19V19H5Z'} /></svg>
			</button>
			<button aria-label={close} data-becoder-tooltip={close} onClick={() => control('close')}><Icon name="close" /></button>
		</div>
	</header>;
}

function CopyButton({ text, label }: { text: string; label: string }) {
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) { return; }
		const timer = window.setTimeout(() => setCopied(false), 1600);
		return () => window.clearTimeout(timer);
	}, [copied]);
	const title = copied ? t('Copied', '已复制') : label;
	return <button type="button" className="aux-copy" aria-label={title} data-becoder-tooltip={title}
		onClick={() => { void navigator.clipboard.writeText(text).then(() => setCopied(true)).catch(() => setCopied(false)); }}>
		<Icon name={copied ? 'check' : 'copy'} />
	</button>;
}

/** Selection prose is literal text, not Markdown (numbered lines are not lists). */
function SelectionText({ text, quote = false }: { text: string; quote?: boolean }) {
	const runs = [];
	let offset = 0;
	for (const match of text.matchAll(/\\\(([\s\S]*?)\\\)|\\\[([\s\S]*?)\\\]/g)) {
		const before = text.slice(offset, match.index);
		const display = match[2] !== undefined;
		runs.push(quote && display ? before.trimEnd() : before, <MathFormula key={match.index} expression={match[1] ?? match[2]} display={display} />);
		offset = match.index + match[0].length;
		if (quote && display) {
			while (offset < text.length && /\s/.test(text[offset])) { offset++; }
		}
	}
	return <span className="aux-selection">{runs}{text.slice(offset)}</span>;
}

// Web pages supply only offsets, never markup. Keep ordinary quotes literal and skip math in code.
function QuoteText({ source, blocks }: AuxTabView) {
	if (!blocks?.length) { return <SelectionText quote text={source} />; }
	const parts: React.ReactNode[] = [];
	const prose = (start: number, end: number) => {
		const value = source.slice(start, end).trim();
		if (value) { parts.push(<SelectionText quote key={start} text={value} />); }
	};
	let offset = 0;
	for (const { start, end, kind } of blocks) {
		prose(offset, start);
		const value = source.slice(start, end);
		parts.push(kind === 'heading' ? <h3 key={start}><SelectionText text={value} /></h3> : <pre key={start}><code>{value}</code></pre>);
		offset = end;
	}
	prose(offset, source.length);
	return parts;
}

function Material({ tab, onChoose, act }: Pick<ContentProps, 'tab' | 'onChoose' | 'act'>) {
	switch (tab.kind) {
		case 'quote': return <>
			<div className="aux-label"><TaskIcon kind="quote" />{t('Quoted text', '引用内容')}</div>
			<blockquote className="aux-quote" data-aux-part="source"><QuoteText {...tab} /></blockquote>
		</>;
		case 'diagnostic': return <div className="aux-diagnostic">
			<TaskIcon kind="diagnostic" /><div><span data-aux-part="source">{tab.source}</span><div className="aux-muted">BeCoder GCC</div></div>
			{tab.messages[0]?.role === 'assistant' && tab.messages[0].text && <CopyButton text={tab.messages[0].text} label={t('Copy response', '复制回复')} />}
		</div>;
		case 'word': return tab.dictionary && tab.wordChoice
			? <DictionaryCard general={tab.general} busy={tab.busy} act={act} entry={tab.dictionary} raw={tab.source} choice={tab.wordChoice} onChoose={onChoose} />
			: <h2 className="aux-word-raw" data-aux-part="source">{tab.source}</h2>;
		case 'translation': return <div className="aux-original" data-aux-part="source">
			<div className="aux-label">{t('Original', '原文')}</div><SelectionText text={tab.source} />
		</div>;
	}
}

type TaskAction = DictionaryAction | 'retry' | 'settings' | 'translatePlain';

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
function onMotionChange(update: () => void) {
	reducedMotion.addEventListener('change', update);
	return () => reducedMotion.removeEventListener('change', update);
}

interface ContentProps {
	tab: AuxTabView;
	loading: boolean;
	act(type: TaskAction): void;
	onChoose(index: number): void;
	onRegenerate(index: number): void;
	canRegenerate: boolean;
}

function Contents({ tab, act, onChoose, loading, canRegenerate, onRegenerate }: ContentProps) {
	const now = useClock();
	// This surface does not use the main conversation's scrolling/motion provider.
	const reduced = useSyncExternalStore(onMotionChange, () => reducedMotion.matches);
	return <div className="aux-content">
		<Material tab={tab} onChoose={onChoose} act={act} />
		{tab.messages.map(({ role, text, headword, turnIndex, createdAt }, index) => {
			const subject = headword && <div className="aux-headword">{t('Headword', '词头')} · <span lang="en">{headword}</span></div>;
			if (role === 'user') { return <Fragment key={index}>{subject}<div className="user-content">{text}</div></Fragment>; }
			const translation = tab.kind === 'translation' && index === 0;
			const copy = text && !(tab.kind === 'diagnostic' && index === 0) && <CopyButton text={text} label={translation ? t('Copy translation', '复制译文') : t('Copy response', '复制回复')} />;
			return <div key={index} data-aux-part={turnIndex} className={translation ? 'aux-translation' : 'aux-response assistant'}>
				{subject}
				{translation && <div className="aux-label">{t('Translation', '译文')}{copy}</div>}
				{translation ? <SelectionText text={text} /> : <MessageResponse streaming={!reduced && tab.busy && turnIndex === undefined && index === tab.messages.length - 1}>{text}</MessageResponse>}
				{!translation && (turnIndex !== undefined
					? <AssistantActions key={createdAt} now={now} createdAt={createdAt} disabled={!canRegenerate} onRegenerate={() => onRegenerate(turnIndex)}>
						{copy}
					</AssistantActions>
					: copy)}
			</div>;
		})}
		{tab.busy && !tab.general?.localLoading && (tab.general?.stopped || tab.general?.status !== 'loading') && <div className="running-text" role="status">{t('Working…', '处理中…')}</div>}
		{tab.notice && <div className="aux-muted" role="status">{tab.notice}</div>}
		{(tab.plain || tab.retry || tab.settings) && <div className="aux-actions">
			{tab.plain && <button disabled={tab.busy || loading} onClick={() => act('translatePlain')}>{t('Use regular translation', '使用普通翻译')}</button>}
			{tab.retry && <button disabled={tab.busy} onClick={() => act('retry')}>{t('Retry', '重试')}</button>}
			{tab.settings && <button onClick={() => act('settings')}>{t('Settings', '设置')}</button>}
		</div>}
	</div>;
}

function Reading({ tab, positions, minimized, ...content }: ContentProps & { minimized: { readonly current: boolean }; positions: Map<string, number> }) {
	const viewport = useRef<HTMLElement>(null);
	const last = tab.messages.at(-1);
	const answer = last?.role === 'assistant' && !(tab.kind === 'translation' && tab.messages.length === 1) ? last.text : undefined;
	const currentAnswer = useRef(answer);
	useLayoutEffect(() => { currentAnswer.current = answer; }, [answer]);
	useLayoutEffect(() => {
		const element = viewport.current!;
		// Restore the actual offset, even when a background response has grown.
		element.scrollTop = positions.get(tab.id) ?? 0;
		// A scroll event can arrive after a stream append. Compare against the
		// previous layout, not the new bottom that the reader has never seen.
		const limit = () => element.scrollHeight - element.clientHeight;
		let bottom = limit();
		let previousAnswer = currentAnswer.current;
		const resize = new ResizeObserver(() => {
			const next = limit();
			// A short answer may overflow for the first time. Opening long material or resizing alone must not jump to the end.
			const newAnswer = currentAnswer.current !== undefined && currentAnswer.current !== previousAnswer;
			if ((bottom > 0 || newAnswer) && Math.abs(bottom - element.scrollTop) <= 2 && !minimized.current && !document.hidden) { element.scrollTop = next; }
			bottom = next;
			previousAnswer = currentAnswer.current;
		});
		resize.observe(element.firstElementChild!);
		resize.observe(element);
		return () => {
			positions.set(tab.id, element.scrollTop);
			resize.disconnect();
		};
	}, [positions, minimized, tab.id]);
	return <article className="aux-reading" data-tab-id={tab.id} ref={viewport} aria-label={tab.title} tabIndex={0}>
		<Contents tab={tab} {...content} />
	</article>;
}

const excluded = 'button, input, textarea, select, [contenteditable], [role="button"], [role="toolbar"], .message-actions, .aux-sources, .aux-online, .aux-label, .aux-headword';

function readSelection(target: EventTarget | null, view: AuxView, tab: AuxTabView): AuxSelection | undefined {
	if (!(target instanceof Element) || target.closest(excluded + ', .aux-references')) { return; }
	const body = target.closest<HTMLElement>('.aux-reading [data-aux-part]');
	const selection = window.getSelection();
	if (!body || !selection || selection.rangeCount !== 1 || selection.isCollapsed) { return; }
	const range = selection.getRangeAt(0);
	if (!body.contains(range.commonAncestorContainer) || !range.intersectsNode(target)) { return; }
	for (const element of body.querySelectorAll(excluded)) {
		if (range.intersectsNode(element)) { return; }
	}
	const text = readContentSelection(selection, range);
	if (!text.trim()) { return; }
	const part = body.dataset.auxPart;
	return { type: 'captureSelection', instance: view.instance, tabId: tab.id, revision: view.revision,
		captureId: crypto.randomUUID(), text, part: part === 'source' || part === 'card' ? part : Number(part) };
}

export function Auxiliary({ post }: { post(message: unknown): void }) {
	const instance = document.body.dataset.instance;
	const [view, setView] = useState<LocalView>();
	const [models, setModels] = useState<AuxModels>();
	const [maximized, setMaximized] = useState(false);
	const [focus, setFocus] = useState<{ id: string }>();
	const input = useRef<HTMLTextAreaElement>(null);
	const composing = useRef(false);
	const minimized = useRef(false);
	const [positions] = useState(() => new Map<string, number>());
	const tab = view?.tabs.find(item => item.id === view.activeId);
	useLayoutEffect(() => {
		if (!view || !tab) { return; }
		const menu = (event: MouseEvent) => {
			const selection = !minimized.current && !tab.pendingWord && readSelection(event.target, view, tab);
			if (selection) {
				document.body.dataset.vscodeContext = JSON.stringify({
					beCoderAuxiliarySelection: true, beCoderCaptureId: selection.captureId,
					beCoderAuxiliaryQuote: tab.kind === 'quote' || undefined
				});
				post(selection);
			} else {
				delete document.body.dataset.vscodeContext;
				post({ type: 'clearSelection', instance, tabId: tab.id });
			}
		};
		document.addEventListener('contextmenu', menu);
		return () => {
			document.removeEventListener('contextmenu', menu);
			delete document.body.dataset.vscodeContext;
		};
	}, [view, tab, instance, post]);
	useEffect(() => {
		if (!instance) { return; }
		let revision = -1;
		let activeId: string | undefined;
		const receive = ({ data }: MessageEvent<HostMessage>) => {
			if (data?.instance !== instance) { return; }
			switch (data.type) {
				case 'auxiliaryModels':
					setModels(previous => previous && previous.revision >= data.revision ? previous : data);
					break;
				case 'auxiliaryView':
					if (data.revision <= revision) { return; }
					revision = data.revision;
					activeId = data.activeId;
					setView(previous => mergeView(previous, data));
					break;
				case 'minimized': minimized.current = data.value; break;
				case 'windowState': setMaximized(data.maximized); break;
				case 'focus': {
					// A context menu may leave focus on the old article until React commits the new tab.
					const reading = document.activeElement?.closest<HTMLElement>('.aux-reading');
					if (activeId && !composing.current && !minimized.current && !document.hidden
						&& (document.activeElement === document.body || (reading && reading.dataset.tabId !== activeId))) {
						setFocus({ id: activeId });
					}
					break;
				}
			}
		};
		window.addEventListener('message', receive);
		post({ type: 'ready', instance });
		return () => window.removeEventListener('message', receive);
	}, [instance, post]);
	useEffect(() => {
		const ids = new Set(view?.tabs.map(item => item.id));
		for (const id of positions.keys()) {
			if (!ids.has(id)) { positions.delete(id); }
		}
	}, [positions, view?.tabs]);
	// Replacing the editor also ends its composition, even if the old input
	// was detached before the browser could deliver compositionend.
	useLayoutEffect(() => { composing.current = false; }, [tab?.id]);
	// Consume only this activation, including when batched with the first view.
	// The workbench focuses the outer frame before the inner document.
	useLayoutEffect(() => {
		if (focus && tab?.id === focus.id && !composing.current && !minimized.current && !document.hidden && document.activeElement === document.body) {
			input.current?.focus({ preventScroll: true });
		}
	}, [focus]);
	if (!view || !tab) { return null; }
	const act = (type: TaskAction | BarAction, tabId = tab.id) => post({ type, instance, tabId });
	const control = (action: WindowAction) => post({ type: 'window', instance, action });
	const edit = (text: string) => {
		const draftRevision = tab.draftRevision + 1;
		setView(previous => previous && { ...previous, tabs: previous.tabs.map(item => item.id === tab.id ? { ...item, draft: text, draftRevision } : item) });
		post({ type: 'draft', instance, tabId: tab.id, text, draftRevision });
	};
	const choice = tab.kind === 'word' && tab.dictionary ? tab.wordChoice : undefined;
	const choose = (index: number) => {
		if (!choice || index === (tab.pendingWord?.index ?? choice.index)) { return; }
		// Repeated selections of the same index can have older acknowledgements in flight.
		const pendingWord = { index, revision: (tab.pendingWord?.revision ?? choice.selectionRevision) + 1 };
		setView(previous => previous && { ...previous, tabs: previous.tabs.map(item =>
			item.id === tab.id && item.wordChoice?.listRevision === choice.listRevision ? { ...item, pendingWord } : item) });
		post({ type: 'selectWord', instance, tabId: tab.id, index, listRevision: choice.listRevision });
	};
	const waitingForWord = tab.pendingWord !== undefined || (tab.kind === 'word' && !choice);
	const awaitingTranslation = tab.kind === 'translation' && !tab.messages.length;
	const blocked = waitingForWord || tab.busy || !!models?.connection.loading || !!tab.stale || !!view.blocked;
	const unavailable = blocked || awaitingTranslation || !tab.draft.trim();
	const send = () => {
		if (unavailable || composing.current) { return; }
		post({ type: 'send', instance, tabId: tab.id, text: tab.draft, draftRevision: tab.draftRevision,
			...(choice && { wordIndex: choice.index, listRevision: choice.listRevision }) });
	};
	const label = tab.busy ? t('Stop', '停止') : t('Send', '发送');
	const disabled = tab.busy ? !Number.isSafeInteger(tab.generation) || tab.generation <= 0 : unavailable;
	// A press that spans a retry or headword change must not act on its successor.
	const actionKey = tab.busy ? `${tab.id}:stop:${tab.generation}`
		: choice ? `${tab.id}:send:${choice.listRevision}:${choice.index}` : `${tab.id}:send`;
	return <main className="auxiliary">
		<TabBar post={post} view={view} act={act} maximized={maximized} control={control} />
		<Reading key={tab.id} tab={tab} positions={positions} minimized={minimized} act={act} onChoose={choose} loading={!models || !!models.connection.loading}
			canRegenerate={!!models && !blocked}
			onRegenerate={index => post({ type: 'regenerate', instance, tabId: tab.id, generation: tab.generation, index })} />
		<div className="composer aux-composer">
			{view.blocked && !tab.busy && <div className="aux-blocked" role="status">{view.blocked}</div>}
			<textarea key={tab.id} ref={input} rows={1} aria-label={t('Follow-up', '追问')} placeholder={prompts[tab.kind]} value={tab.draft}
				onChange={event => edit(event.currentTarget.value)} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
				onKeyDown={event => {
					if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || composing.current || event.keyCode === 229) { return; }
					event.preventDefault();
					if (!event.repeat) { send(); }
				}} />
			<div className="composer-toolbar">
				<span className="composer-spacer" aria-hidden="true" />
				{models && <ModelPicker connection={models.connection} onManage={() => act('settings')}
					onSelect={(_, index) => post({ type: 'selectModel', instance, tabId: tab.id, index, modelRevision: models.connection.revision })} />}
				<button key={actionKey} type="button" className="send" aria-label={label} data-becoder-tooltip={label} disabled={disabled}
					onClick={() => tab.busy ? post({ type: 'stop', instance, tabId: tab.id, generation: tab.generation }) : send()}>
					<Icon name={tab.busy ? 'stop' : 'up'} />
				</button>
			</div>
		</div>
	</main>;
}
