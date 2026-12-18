/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type ReactNode } from 'react';
import type { Message, Snapshot } from '../src/session';
import type { HistoryItem } from '../src/history';
import { Conversation, MessageResponse } from './elements';
import { Icon } from './Icon';
import { capabilitySummary } from './Settings';
import { resolveCapabilities } from '../src/models';
import { ResponseActivity } from './ResponseActivity';
import { Workspace } from './Workspace';
import type { IBeaconContext } from '../../../src/vs/platform/beacon/common/beaconContextTypes';
import { Permissions } from './Permissions';
import { Notifications, type Notification } from './Notifications';
import { ImagePreview } from './ImagePreview';
import { readClipboardImages } from './clipboard';
import type { FilePermission } from '../src/fileTools';
import type { Attachment } from '../src/attachments';
import { providers, type ConnectionState } from '../src/connection';
import { providerName } from './ProviderIdentity';
import beaconIcon from '@vscode/codicons/src/icons/mortar-board.svg';

declare const acquireVsCodeApi: () => { postMessage(message: unknown): void };
const api = acquireVsCodeApi();
const zh = document.documentElement.lang.startsWith('zh');
const t = (en: string, cn: string) => zh ? cn : en;
type State = Snapshot & { navigationBusy?: boolean; replacingDraft?: boolean; modeTransitionPending?: boolean; responseBusy?: boolean; context?: IBeaconContext; screen: 'home' | 'conversation'; canSend: boolean; temporary: boolean; viewKey: string; draftText?: string; homeHasDraft?: boolean; attachments: Attachment[]; connection: ConnectionState; configured: boolean; activeId: string; history: HistoryItem[]; saveFailed: boolean; historyUnreadable: boolean; permission: FilePermission; webEnabled: boolean; requestNotice?: { id: number; text: string } };
// Reuse formatters across messages, history rows and minute ticks.
const locale = zh ? 'zh-CN' : 'en';
const clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long' });
const monthDay = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
const fullDate = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' });

// Calendar-day comparison avoids daylight-saving transitions changing the date label.
const formatTime = (date: Date, now: number) => {
	const today = new Date(now);
	const time = clock.format(date);
	const day = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
	const distance = (day(today) - day(date)) / 86400000;
	if (distance === 0) { return time; }
	if (distance === 1) { return t('Yesterday', '昨天') + ' ' + time; }
	if (distance > 1 && distance <= 7) { return weekday.format(date) + ' ' + time; }
	return (date.getFullYear() === today.getFullYear() ? monthDay : fullDate).format(date) + ' ' + time;
};

// Streaming snapshots replace message objects, but not their timestamps.
const Timestamp = memo(function Timestamp({ value, now }: { value: number; now: number }) {
	const date = new Date(value);
	return Number.isFinite(date.getTime()) ? <time dateTime={date.toISOString()}>{formatTime(date, now)}</time> : null;
});

function AttachmentCard({ item, remove, busy, preview }: { item: Attachment; remove?: () => void; busy?: boolean; preview: (item: Attachment, url?: string) => void }) {
	const [url, setUrl] = useState<string>();
	useEffect(() => {
		if (item.kind !== 'image') { return; }
		const receive = (event: MessageEvent) => {
			if (event.data?.type === 'attachmentPreview' && event.data.id === item.id && /^data:image\/(png|jpeg|webp|gif);base64,/.test(event.data.url)) { setUrl(event.data.url); }
		};
		window.addEventListener('message', receive);
		api.postMessage({ type: 'previewAttachment', id: item.id });
		return () => window.removeEventListener('message', receive);
	}, [item.id, item.kind]);
	return <div className="attachment-card" data-becoder-tooltip={item.source === 'clipboard' ? item.name : item.path}>
		<button className="attachment-open" type="button" aria-label={(item.kind === 'image' ? t('Preview image', '预览图片') : t('Open in editor', '在编辑器中打开')) + ' ' + item.name} onClick={() => preview(item, url)}>
			{url ? <img src={url} alt={item.name} /> : <Icon name={item.kind === 'image' ? 'image' : 'file'} />}
			<span><strong>{item.name}</strong><small>{item.kind === 'image' ? t('Image', '图片') : item.kind === 'binary' ? t('Binary excerpt', '二进制摘要') : t('Text', '文本')}{item.truncated ? t(' · excerpt', ' · 节选') : ''}</small></span>
		</button>
		{remove && <button className="attachment-remove" type="button" disabled={busy} onClick={remove} aria-label={t('Remove attachment', '移除附件') + ' ' + item.name}><Icon name="close" /></button>}
	</div>;
}

// Host snapshots cross a structured-clone boundary. Pass flat message fields to
// memo and share the common empty list; real tool, source and attachment updates
// must still invalidate the row, even if its id and text have not changed.
const noActivities: Message['activities'] = [];

interface MessageRowProps extends Message {
	now: number;
	copied: boolean;
	disabled: boolean;
	defer: boolean;
	retry?: Snapshot['retry'];
	error?: string;
	editor?: ReactNode;
	onCopy: (id: number) => void;
	onEdit: (message: Message) => void;
	onRegenerate: (id: number) => void;
	openAttachment: (items: Attachment[], item: Attachment, url?: string) => void;
}

const MessageRow = memo(function MessageRow({ now, copied, disabled, defer, retry, error, editor, onCopy, onEdit, onRegenerate, openAttachment, ...message }: MessageRowProps) {
	return <>
		{message.transition && <div className="conversation-transition" role="separator"><span>{message.transition === 'temporary' ? t('Context inherited. Starting a temporary conversation.', '已继承上文，开始临时对话') : t('Context inherited. Creating a persistent conversation.', '已继承上文，建立持久化对话')}</span></div>}
		<article className={`message ${message.role} ${editor ? 'editing' : ''}`}>
			{message.role === 'user' ? <>
				{!!message.attachments?.length && <div className="attachments message-attachments">{message.attachments.map(item => <AttachmentCard key={item.id} item={item} preview={(item, url) => openAttachment(message.attachments!, item, url)} />)}</div>}
				{editor ?? <div className="user-content">{message.text}</div>}
				{!editor && <div className="message-actions user-actions">{message.createdAt !== undefined && <Timestamp value={message.createdAt} now={now} />}<button onClick={() => onCopy(message.id)} data-becoder-tooltip={copied ? t('Copied', '已复制') : t('Copy message', '复制消息')} aria-label={copied ? t('Copied', '已复制') : t('Copy message', '复制消息')}><Icon name={copied ? 'check' : 'copy'} /></button><button disabled={disabled} onClick={() => onEdit(message)} data-becoder-tooltip={t('Edit message', '编辑消息')} aria-label={t('Edit message', '编辑消息')}><Icon name="edit" /></button></div>}
			</> : <>
				<ResponseActivity message={message} retry={retry} />
				{message.text && <MessageResponse streaming={message.status === 'streaming'} defer={defer}>{message.text}</MessageResponse>}
				{!!message.sources?.length && <details className="web-sources"><summary><Icon name="globe" />{t('Sources', '来源')} · {message.sources.length}<Icon name="chevron" /></summary><ul>{message.sources.map(source => <li key={source.id}><a href={source.url} data-becoder-tooltip={source.url}>{source.title}<span>{new URL(source.url).hostname}</span></a><small>{source.kind === 'search' ? t('Search excerpt', '搜索摘要') : t('Page excerpt', '网页节选')}{source.truncated ? t(' · truncated', ' · 已截断') : ''}</small></li>)}</ul></details>}
				{message.status === 'stopped' && <div className="message-status">{t('Paused', '已暂停')}</div>}
				{error && <div className={message.failure ? 'connection-notice' : 'error'} role="alert">{message.failure && <Icon name="info" />}{error}</div>}
				{message.status !== 'streaming' && <div className="message-actions assistant-actions">
					{message.text && <button onClick={() => onCopy(message.id)} data-becoder-tooltip={copied ? t('Copied', '已复制') : t('Copy response', '复制回复')} aria-label={copied ? t('Copied', '已复制') : t('Copy response', '复制回复')}><Icon name={copied ? 'check' : 'copy'} /></button>}
					<button disabled={disabled} onClick={() => onRegenerate(message.id)} data-becoder-tooltip={t('Regenerate response', '重新回答')} aria-label={t('Regenerate response', '重新回答')}><Icon name="retry" /></button>
					{message.createdAt !== undefined && <Timestamp value={message.createdAt} now={now} />}
				</div>}
			</>}
		</article>
	</>;
});

export function App() {
	const [state, setState] = useState<State>({ screen: 'home', canSend: false, temporary: true, viewKey: '', attachments: [], messages: [], busy: false, error: '', configured: false, connection: { provider: 'deepseek', baseURL: providers.deepseek.baseURL, model: providers.deepseek.model, parameters: {}, keyConfigured: false, loading: true, error: '' }, activeId: '', history: [], saveFailed: false, historyUnreadable: false, permission: 'none', webEnabled: true });
	const [notices, setNotices] = useState<Notification[]>([]);
	const lastNotice = useRef<number | undefined>(undefined);
	const dismissNotice = useCallback((id: number) => setNotices(previous => previous.filter(notice => notice.id !== id)), []);
	const [ready, setReady] = useState(false);
	const [loadFailed, setLoadFailed] = useState(false);
	const [draft, setDraft] = useState('');
	const [now, setNow] = useState(Date.now);
	const [confirmDelete, setConfirmDelete] = useState<string>();
	const draftRef = useRef('');
	const draftEditRevision = useRef(0);
	const draftPending = useRef(false);
	const activeRef = useRef('');
	const [pending, setPending] = useState<'navigation' | 'response' | false>(false);
	const [pasting, setPasting] = useState(false);
	const pasteJob = useRef<AbortController | undefined>(undefined);
	const [copied, setCopied] = useState<number>();
	const [editing, setEditing] = useState<number>();
	const [editingDraft, setEditingDraft] = useState('');
	const editingRef = useRef<number | undefined>(undefined);
	const editingRevision = useRef(0);
	const submittedEdit = useRef<{ id: number; viewKey: string; editRevision: number } | undefined>(undefined);
	const [preview, setPreview] = useState<{ items: Attachment[]; index: number; url?: string }>();
	const editInput = useRef<HTMLTextAreaElement>(null);
	const composing = useRef(false);
	useEffect(() => { setPreview(undefined); pasteJob.current?.abort(); }, [state.viewKey]);
	useEffect(() => () => pasteJob.current?.abort(), []);
	const openAttachment = useCallback((items: Attachment[], item: Attachment, url?: string) => {
		if (item.kind === 'image') {
			const images = items.filter(item => item.kind === 'image');
			setPreview({ items: images, index: images.findIndex(image => image.id === item.id), url });
		} else { api.postMessage({ type: 'openAttachment', id: item.id }); }
	}, []);
	useEffect(() => {
		const listener = (event: MessageEvent) => {
			if (event.data?.type === 'editAccepted') {
				const submitted = submittedEdit.current;
				if (submitted && event.data.viewKey === activeRef.current && event.data.viewKey === submitted.viewKey && event.data.id === submitted.id && event.data.id === editingRef.current && event.data.editRevision === submitted.editRevision && event.data.editRevision === editingRevision.current) {
					submittedEdit.current = undefined; editingRef.current = undefined; setEditing(undefined);
				}
			}
			if (event.data?.type === 'sendAccepted' && activeRef.current === event.data.viewKey) {
				if (event.data.editRevision === undefined || event.data.editRevision === draftEditRevision.current) {
					if (draftRef.current === event.data.text) { draftRef.current = ''; setDraft(''); }
					draftPending.current = false;
				}
			}
			if (event.data?.type === 'chatLoad') { setLoadFailed(event.data.state === 'failed'); setReady(false); }
			if (event.data?.type === 'snapshot') {
				const notice = event.data.requestNotice as Notification | undefined;
				if (notice && notice.id !== lastNotice.current) {
					lastNotice.current = notice.id;
					setNotices(previous => [notice, ...previous].slice(0, 3));
				}
				if (typeof event.data.viewKey === 'string' && activeRef.current !== event.data.viewKey) {
					const transfer = event.data.acceptedInputView;
					const preserveInput = draftPending.current && transfer?.previous === activeRef.current && transfer.current === event.data.viewKey && typeof transfer.editRevision === 'number' && draftEditRevision.current > transfer.editRevision;
					activeRef.current = event.data.viewKey;
					if (preserveInput) { api.postMessage({ type: 'draft', text: draftRef.current, viewKey: activeRef.current }); }
					else {
						draftRef.current = event.data.draftText ?? '';
						draftPending.current = false;
						setDraft(draftRef.current);
					}
					setCopied(undefined);
					setConfirmDelete(undefined);
					editingRef.current = undefined; submittedEdit.current = undefined; editingRevision.current++;
					setEditing(undefined);
				}
				else if (typeof event.data.draftText === 'string' && (!draftPending.current || event.data.draftText === draftRef.current)) {
					draftPending.current = false; draftRef.current = event.data.draftText; setDraft(event.data.draftText);
				}
				setState(previous => ({ ...previous, stopping: false, retry: undefined, ...event.data })); setReady(true); setPending(false);
			}
		};
		window.addEventListener('message', listener);
		api.postMessage({ type: 'ready' });
		return () => window.removeEventListener('message', listener);
	}, []);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 60000);
		return () => clearInterval(timer);
	}, []);
	useLayoutEffect(() => {
		const textarea = editInput.current;
		if (textarea && editing !== undefined) {
			const end = textarea.value.length;
			textarea.focus();
			textarea.setSelectionRange(end, end);
		}
	}, [editing]);
	useEffect(() => {
		if (copied === undefined) { return; }
		const timer = setTimeout(() => setCopied(undefined), 1800);
		return () => clearTimeout(timer);
	}, [copied]);
	const busy = !!(state.busy || pending || pasting || state.context?.busy || state.context?.runtimeBusy);
	const requestBlocked = busy || !state.canSend || !!state.context?.collectionPending;
	const navigate = (message: unknown) => { setPending('navigation'); api.postMessage(message); };
	// Reuse the existing lock; only navigation-only presentation stays quiet.
	const taskBusy = (state.busy && !state.navigationBusy) || pending === 'response' || pasting || state.responseBusy || state.context?.busy || state.context?.runtimeBusy;
	const navigationOnly = (pending === 'navigation' || state.navigationBusy) && !taskBusy;
	const pasteImages = (event: ClipboardEvent<HTMLTextAreaElement>) => {
		let files = [...event.clipboardData.files].filter(file => file.type.startsWith('image/'));
		if (!files.length) { files = [...event.clipboardData.items].filter(item => item.kind === 'file' && item.type.startsWith('image/')).map(item => item.getAsFile()).filter((file): file is File => !!file); }
		if (!files.length) { return; }
		event.preventDefault();
		if (busy || pasteJob.current) { api.postMessage({ type: 'attachmentInputError', code: 'busy' }); return; }
		if (!ready || state.historyUnreadable) { return; }
		const viewKey = activeRef.current;
		const controller = new AbortController();
		pasteJob.current = controller; setPasting(true);
		void readClipboardImages(files, controller.signal).then(images => {
			if (!controller.signal.aborted && activeRef.current === viewKey) { api.postMessage({ type: 'pasteImages', images, viewKey, activeId: state.activeId }); }
		}).catch(error => {
			if (!controller.signal.aborted) { api.postMessage({ type: 'attachmentInputError', code: error instanceof Error && error.message === 'budget' ? 'budget' : 'image' }); }
		}).finally(() => { if (pasteJob.current === controller) { pasteJob.current = undefined; setPasting(false); } });
	};
	const pausedReply = state.messages.at(-1);
	const canContinue = !state.modeTransitionPending && !state.context?.runtimeBusy && !state.context?.collectionPending && pausedReply?.role === 'assistant' && pausedReply.status === 'stopped' && !draft.trim() && !state.attachments.length;
	const capabilities = state.connection.capabilities ?? resolveCapabilities(state.connection.provider, state.connection.baseURL, state.connection.model, undefined, state.connection.modelSettings);
	const blocked = !capabilities.vision && (state.attachments.some(item => item.kind === 'image') || state.messages.some(message => message.attachments?.some(item => item.kind === 'image'))) ? t('Select a vision-capable model to send images. No automatic OCR or model switch is performed.', '请选择支持视觉的模型后发送图片，不会自动 OCR 或切换模型。') : '';
	const sendUnavailable = !ready || !state.canSend || !state.configured || state.historyUnreadable || !!blocked || (!draft.trim() && !state.attachments.length && !canContinue);
	const send = () => {
		if (requestBlocked || sendUnavailable) { return; }
		setPending('response');
		if (canContinue) { api.postMessage({ type: 'continue', id: pausedReply.id, viewKey: activeRef.current }); return; }
		api.postMessage({ type: 'send', text: draft, editRevision: draftEditRevision.current, viewKey: activeRef.current });
	};
	const hasConversation = state.screen === 'conversation';
	const home = state.screen === 'home';
	// A settled message plus its actions and gap takes at least 48px. Give
	// the latest viewport priority over older Markdown, math and syntax work.
	const firstEager = state.messages.length - Math.ceil(window.innerHeight / 48) - 1;
	const copy = useCallback((id: number) => {
		api.postMessage({ type: 'copy', id });
		setCopied(id);
	}, []);
	const edit = useCallback((message: Message) => {
		editingRef.current = message.id;
		editingRevision.current++;
		submittedEdit.current = undefined;
		setEditing(message.id);
		setEditingDraft(message.text);
	}, []);
	const regenerate = useCallback((id: number) => {
		setPending('response');
		api.postMessage({ type: 'regenerate', id, viewKey: activeRef.current });
	}, []);
	// Draft typing, notification dismissal and previews do not change the transcript.
	const rows = useMemo(() => state.messages.map((message, index) => <MessageRow key={`${state.activeId}:${message.id}`}
		{...message} activities={message.activities?.length ? message.activities : noActivities}
		now={now} copied={copied === message.id} defer={index < firstEager}
		disabled={!!state.modeTransitionPending || (message.role === 'user' ? busy : requestBlocked || !state.configured || state.historyUnreadable)}
		retry={message.status === 'streaming' ? state.retry : undefined}
		error={message.status === 'error' && index === state.messages.length - 1 ? state.error : undefined}
		onCopy={copy} onEdit={edit} onRegenerate={regenerate} openAttachment={openAttachment}
		editor={editing === message.id ? <form className="message-edit" onSubmit={event => { event.preventDefault(); const text = editingDraft.trim(); if ((!text && !message.attachments?.length) || requestBlocked) { return; } const submitted = { id: message.id, viewKey: activeRef.current, editRevision: editingRevision.current }; submittedEdit.current = submitted; setPending('response'); api.postMessage({ type: 'edit', text, ...submitted }); }}>
			<textarea ref={editInput} rows={1} maxLength={32000} value={editingDraft} aria-label={t('Edit message', '编辑消息')} onChange={event => { editingRevision.current++; setEditingDraft(event.target.value); }} onKeyDown={event => {
				if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !composing.current && event.keyCode !== 229) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
			}} />
			<div><button type="button" onClick={() => { editingRef.current = undefined; submittedEdit.current = undefined; editingRevision.current++; setEditing(undefined); }}>{t('Cancel', '取消')}</button><button className="edit-submit" type="submit" disabled={(!editingDraft.trim() && !message.attachments?.length) || requestBlocked}>{t('Send', '发送')}</button></div>
		</form> : undefined} />),
	[state, now, copied, firstEager, busy, requestBlocked, copy, edit, regenerate, openAttachment, editing, editingDraft]);
	const visibleHistory = state.context?.workspaceState === 'ready' ? state.history : [];
	const failedReply = state.messages.at(-1)?.status === 'error';
	const temporaryFailure = !!state.messages.at(-1)?.failure;
	const welcome = !state.configured ? t('Click the settings button in the upper right to configure a provider and select a model', '点击右上角设置按钮，配置服务商并选择模型后开始')
		: state.permission === 'none' ? t('Start a temporary chat, or look at the current code together', '临时聊聊，或一起看看当前代码')
			: t('Read problems, ask questions, understand code, and learn together', '读题、提问、解释代码，一起学习');
	const webTitle = (state.webEnabled ? t('Web search on · Exa', '联网已开启 · Exa') : t('Web search off', '联网已关闭')) + (!capabilities.tools ? '\n' + t('This model does not support tools. Web search is unavailable; check its capabilities in settings.', '当前模型不支持工具，联网不可用；请在设置中检查模型能力。') : '\n' + t('Search public information when needed, without a search API key.', '按需查询公开信息，无需配置搜索密钥。'));
	const renderHistory = (items: HistoryItem[]) => items.map(item => <div className={`history-row ${item.id === state.activeId ? 'active' : ''} ${item.id === confirmDelete ? 'confirming' : ''}`} key={item.id}
		onMouseLeave={() => { if (confirmDelete === item.id) { setConfirmDelete(undefined); } }}
		onBlur={() => { if (confirmDelete === item.id) { setConfirmDelete(undefined); } }}>
		<button className="history-open" disabled={busy} aria-current={item.id === state.activeId ? 'true' : undefined} onClick={() => navigate({ type: 'openHistory', conversationId: item.id })} data-becoder-tooltip={[item.title, ...(item.workspace ?? []).map(root => root.path)].join('\n')}><span>{item.title}</span><Timestamp value={item.updatedAt} now={now} /></button>
		<div className="history-actions"><button className="history-rename" disabled={busy} onClick={() => api.postMessage({ type: 'renameHistory', conversationId: item.id })} data-becoder-tooltip={t('Rename chat', '重命名聊天')} aria-label={t('Rename chat', '重命名聊天')}><Icon name="edit" /></button><button className={`history-delete ${item.id === confirmDelete ? 'delete-confirm' : ''}`} disabled={busy} onClick={() => { if (item.id === confirmDelete) { setConfirmDelete(undefined); api.postMessage({ type: 'deleteHistory', conversationId: item.id }); } else { setConfirmDelete(item.id); } }} data-becoder-tooltip={item.id === confirmDelete ? t('Confirm delete', '确认删除') : t('Delete chat', '删除聊天')} aria-label={item.id === confirmDelete ? t('Confirm delete', '确认删除') : t('Delete chat', '删除聊天')}>{item.id === confirmDelete ? t('Confirm', '确认') : <Icon name="trash" />}</button></div>
	</div>);
	if (!ready) {
		return <main>
			<header className="workspace-header home-header"><div className="conversation-heading"><span className="conversation-title chats-title">{t('Chats', '聊天')}</span></div>
				<div className="header-actions"><button onClick={() => api.postMessage({ type: 'settings' })} aria-label={t('Connection settings', '连接设置')}><Icon name="settings" /></button></div>
			</header>
			{loadFailed ? <div className="history-notice" role="alert">{t('Could not restore chat. Your saved data has been preserved.', '无法恢复聊天，已保留原有数据。')}<button onClick={() => api.postMessage({ type: 'retryChat' })}>{t('Retry', '重试')}</button></div>
				: <div className="history-notice" role="status">{t('Restoring chat…', '正在恢复聊天…')}</div>}
		</main>;
	}
	return <main data-navigation-lock={navigationOnly && ready && !state.historyUnreadable && !state.saveFailed || undefined} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); api.postMessage({ type: 'unsupportedDrop' }); }}>
		<header className={`workspace-header ${home ? 'home-header' : ''}`}><div className="conversation-heading">
			{hasConversation && <button className="conversation-back" disabled={busy} onClick={() => navigate({ type: 'back' })} data-becoder-tooltip={t('Back', '返回')} aria-label={t('Back', '返回')}><Icon name="back" /></button>}
			<span className={`conversation-title ${home ? 'chats-title' : ''}`}>{home ? t('Chats', '聊天') : state.history.find(item => item.id === state.activeId)?.title || t('Chat', '聊天')}</span>
		</div><div className="header-actions">
			{home && <Workspace context={state.context} busy={busy || state.saveFailed} post={navigate} />}
			<button onClick={() => api.postMessage({ type: 'settings' })} data-becoder-tooltip={t('Connection settings', '连接设置')} aria-label={t('Connection settings', '连接设置')}><Icon name="settings" /></button>
			<button disabled={busy || !ready || state.historyUnreadable} onClick={() => { navigate({ type: 'newChat' }); setCopied(undefined); }} data-becoder-tooltip={(hasConversation && state.homeHasDraft ? t('Unsent draft', '已有未发送草稿') : t('New chat', '新聊天'))} aria-label={(hasConversation && state.homeHasDraft ? t('Unsent draft', '已有未发送草稿') : t('New chat', '新聊天'))}><Icon name={hasConversation && state.homeHasDraft ? 'file' : 'new'} /></button>
		</div></header>
		<Notifications notices={notices} latest={state.requestNotice} dismiss={dismissNotice} />
		{state.historyUnreadable && <div className="history-notice" role="alert">{t('Chat history could not be read. Your saved data has been preserved. Reload the window to try again.', '无法读取聊天记录，已保留原有数据。请重新加载窗口后再试。')}</div>}
		{state.saveFailed && !state.historyUnreadable && <div className="history-notice" role="alert">{t('Changes have not been saved. Keep this window open and retry.', '更改尚未保存，请保留此窗口并重试。')}<button onClick={() => api.postMessage({ type: 'saveHistory' })}>{t('Retry saving', '重试保存')}</button></div>}
		{home && visibleHistory.length > 0 && <section className="history-list" aria-label={t('Chats', '聊天列表')}>{renderHistory(visibleHistory)}</section>}
		<Conversation hidden={home && visibleHistory.length > 0} conversationId={state.activeId} label={t('Back to bottom', '回到底部')} streaming={!!state.responseBusy}>
			<div className="conversation-content">
				{home && <div className="welcome"><div className="welcome-mark" aria-hidden="true" style={{ maskImage: `url(${JSON.stringify(beaconIcon)})` }} /><p>{welcome}</p></div>}
				{rows}
			</div>
		</Conversation>
		<footer>
			{!failedReply && state.error && <div className={temporaryFailure ? 'connection-notice' : 'error'} role="alert">{temporaryFailure && <Icon name="info" />}{state.error}</div>}
			{state.context?.collectionPending && <div className="attachment-warning" role="status">{t('Saving user activity context', '正在保存用户行为上下文')}</div>}
			<form className="composer" onSubmit={event => { event.preventDefault(); send(); }}>
				{!!state.attachments.length && <div className="attachments draft-attachments">{state.attachments.map(item => <AttachmentCard key={item.id} item={item} busy={busy} preview={(item, url) => openAttachment(state.attachments, item, url)} remove={() => api.postMessage({ type: 'removeAttachment', id: item.id })} />)}</div>}
				{blocked && <div className="attachment-warning" role="status">{blocked}</div>}
				<textarea value={draft} readOnly={pending === 'navigation' || state.replacingDraft} maxLength={32000} rows={1} aria-label={t('Message Beacon', '向 Beacon 提问')} placeholder={t('Ask Beacon…', '向 Beacon 提问…')} onPaste={pasteImages} onChange={event => { draftEditRevision.current++; draftRef.current = event.target.value; draftPending.current = true; setDraft(event.target.value); api.postMessage({ type: 'draft', text: event.target.value, viewKey: activeRef.current }); }} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} onKeyDown={event => {
					if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !composing.current && event.keyCode !== 229) { event.preventDefault(); send(); }
				}} />
				<div className="composer-toolbar">
					<button className="add-files" type="button" disabled={!ready || busy || state.historyUnreadable} data-becoder-tooltip={t('Add files', '添加文件')} aria-label={t('Add files', '添加文件')} onClick={() => api.postMessage({ type: 'addFiles' })}><Icon name="plus" /></button>
					<button className="web-toggle" type="button" disabled={!ready} aria-label={t('Web search', '联网搜索')} aria-pressed={state.webEnabled} data-available={capabilities.tools} data-becoder-tooltip={webTitle} onClick={() => api.postMessage({ type: 'setWebEnabled', enabled: !state.webEnabled })}><Icon name="globe" /></button>
					<Permissions permission={state.permission} ready={ready} usable={!!state.context?.usable} busy={busy} post={message => api.postMessage(message)} />
					<span className="composer-spacer" aria-hidden="true" />
					<ModelPicker connection={state.connection} />
					{state.responseBusy ? <button className="send" type="button" disabled={state.stopping} onClick={() => { pasteJob.current?.abort(); setState(previous => ({ ...previous, stopping: true })); api.postMessage({ type: 'stop' }); }} data-becoder-tooltip={state.stopping ? t('Pausing response', '正在暂停') : t('Pause response', '暂停生成')} aria-label={state.stopping ? t('Pausing response', '正在暂停') : t('Pause response', '暂停生成')}><Icon name="stop" /></button> : <button className="send" type="submit" data-unavailable={sendUnavailable || undefined} disabled={requestBlocked || sendUnavailable} data-becoder-tooltip={canContinue ? t('Continue response', '继续回答') : t('Send', '发送')} aria-label={canContinue ? t('Continue response', '继续回答') : t('Send', '发送')}><Icon name={canContinue ? 'play' : 'up'} /></button>}
				</div>
			</form>
		</footer>
		{preview && <ImagePreview key={preview.items[preview.index].id} items={preview.items} initialIndex={preview.index} initialUrl={preview.url} post={api.postMessage} close={() => setPreview(undefined)} />}
	</main>;
}

function ModelPicker({ connection }: { connection: ConnectionState }) {
	const [open, setOpen] = useState(false);
	const node = useRef<HTMLDivElement>(null);
	const modelName = connection.displayName || connection.model || t('Select a model', '选择模型');
	const hasChoices = !!connection.choices?.length;
	useEffect(() => {
		if (!open) { return; }
		const close = (event: PointerEvent) => { if (!node.current?.contains(event.target as Node)) { setOpen(false); } };
		const otherMenu = (event: Event) => { if ((event as CustomEvent<string>).detail !== 'model') { setOpen(false); } };
		document.addEventListener('pointerdown', close);
		document.addEventListener('beacon-menu-open', otherMenu);
		return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('beacon-menu-open', otherMenu); };
	}, [open]);
	return <div className="model-picker" ref={node} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) { setOpen(false); } }} onKeyDown={event => { if (event.key === 'Escape') { setOpen(false); node.current?.querySelector('button')?.focus(); } }}>
		<button className="model-label" type="button" aria-label={modelName} aria-expanded={hasChoices ? open : undefined} onClick={() => { if (!hasChoices) { api.postMessage({ type: 'settings' }); return; } if (!open) { document.dispatchEvent(new CustomEvent('beacon-menu-open', { detail: 'model' })); } setOpen(!open); }} data-becoder-tooltip={modelName + '\n' + t('Choose provider and model', '选择服务商和模型') + '\n' + (connection.capabilities ? capabilitySummary(connection.capabilities) : '')}><span className="model-compact-icon"><Icon name="chat" /></span><span className="model-picker-name">{modelName}</span>{hasChoices && <Icon name="chevron" />}</button>
		{open && <div className="model-picker-menu">{connection.choices?.map(model => <button type="button" key={model.provider + ':' + model.id} disabled={connection.loading} onClick={() => { setOpen(false); api.postMessage({ type: 'selectModel', provider: model.provider, id: model.id, revision: connection.revision, requestId: Date.now() }); }}><span>{model.name}<small>{model.provider === 'custom' ? providerName(model.provider) : providers[model.provider].name}</small></span>{connection.provider === model.provider && connection.model === model.id && <Icon name="check" />}</button>)}<button type="button" onClick={() => { setOpen(false); api.postMessage({ type: 'settings' }); }}><Icon name="settings" />{t('Manage models', '管理模型')}</button></div>}
	</div>;
}
