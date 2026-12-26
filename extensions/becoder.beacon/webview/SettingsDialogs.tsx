/* Copyright (c) BeCoder contributors. Licensed under MIT. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { ModelDiscovery } from '../src/modelConfiguration';
import { Icon } from './Icon';
import { providers, type ProviderId } from '../src/connection';
import { ProviderMark, providerName } from './ProviderIdentity';
const t = (en: string, cn: string) => document.documentElement.lang.startsWith('zh') ? cn : en;
export function ProviderSelector({ value, disabled, onChange }: { value: ProviderId; disabled?: boolean; onChange(value: ProviderId): void }) {
	return <div className="settings-provider-picker"><SettingsSelect id="settings-provider" listId="settings-providers" label={t('Provider', '供应商')} value={value} disabled={disabled} options={(Object.keys(providers) as ProviderId[]).map(provider => ({ value: provider, label: providerName(provider), provider }))} onChange={value => onChange(value as ProviderId)} /></div>;
}
export interface SettingsSelectOption { value: string; label: string; provider?: ProviderId; icon?: ReactNode; disabled?: boolean }
// Keep a shared menu in its settings/modal layer, outside the scrolling form body.
export function SettingsSelect({ id, listId, label, value, options, disabled, onChange }: { id?: string; listId?: string; label: string; value: string; options: SettingsSelectOption[]; disabled?: boolean; onChange(value: string): void }) {
	const generatedId = useId();
	const menuId = listId ?? generatedId;
	const trigger = useRef<HTMLButtonElement>(null);
	const menu = useRef<HTMLDivElement>(null);
	const [position, setPosition] = useState<{ left: number; top: number; width: number; maxHeight: number; transform?: string }>();
	const [active, setActive] = useState(0);
	const open = !!position && !disabled;
	const enabled = options.flatMap((option, index) => option.disabled ? [] : [index]);
	const selected = options.find(option => option.value === value);
	const locate = () => {
		const rect = trigger.current!.getBoundingClientRect();
		const height = Math.min(options.length * 42 + 12, 260, Math.max(0, innerHeight - 16));
		const below = Math.max(0, innerHeight - rect.bottom - 12), above = Math.max(0, rect.top - 12);
		const down = below >= height || below >= above;
		const width = Math.min(rect.width, Math.max(0, innerWidth - 16));
		const left = Math.max(8, Math.min(rect.left, innerWidth - width - 8));
		// A wrapped label may cover the viewport; give its menu independent space.
		if (Math.max(below, above) < Math.min(height, 96)) {
			return { left, top: Math.max(8, Math.min(rect.top, innerHeight - height - 8)), width, maxHeight: height };
		}
		const maxHeight = Math.min(height, down ? below : above);
		return { left, top: Math.max(8, down ? rect.bottom + 4 : rect.top - 4), width, maxHeight, transform: down ? undefined : 'translateY(-100%)' };
	};
	const show = (index = options.findIndex(option => option.value === value && !option.disabled)) => { if (enabled.length) { setActive(index < 0 ? enabled[0] : index); setPosition(locate()); } };
	const choose = (index: number) => { if (!options[index] || options[index].disabled) { return; } onChange(options[index].value); setPosition(undefined); trigger.current?.focus(); };
	useEffect(() => { if (open && !enabled.includes(active)) { if (enabled.length) { setActive(enabled[0]); } else { setPosition(undefined); } } }, [open, active, enabled.join(',')]);
	useEffect(() => { if (open) { menu.current?.children[active]?.scrollIntoView({ block: 'nearest' }); } }, [active, open]);
	useEffect(() => {
		if (!open) { if (disabled) { setPosition(undefined); } return; }
		const outside = (event: PointerEvent) => { if (!trigger.current?.contains(event.target as Node) && !menu.current?.contains(event.target as Node)) { setPosition(undefined); } };
		const scroll = (event: Event) => { if (!menu.current?.contains(event.target as Node)) {
			const rect = trigger.current!.getBoundingClientRect();
			let clipped = rect.bottom <= 0 || rect.top >= innerHeight || rect.right <= 0 || rect.left >= innerWidth;
			for (let parent = trigger.current!.parentElement; parent && !clipped; parent = parent.parentElement) {
				const style = getComputedStyle(parent), bounds = parent.getBoundingClientRect();
				clipped = /auto|scroll|hidden|clip/.test(style.overflowY) && (rect.bottom <= bounds.top || rect.top >= bounds.bottom);
			}
			setPosition(clipped ? undefined : locate());
		} };
		const resize = () => setPosition(undefined);
		document.addEventListener('pointerdown', outside);
		document.addEventListener('scroll', scroll, true);
		window.addEventListener('resize', resize);
		return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('scroll', scroll, true); window.removeEventListener('resize', resize); };
	}, [open, disabled, options.length]);
	const mark = (option: SettingsSelectOption) => option.icon ?? (option.provider && <ProviderMark provider={option.provider} />);
	return <><button ref={trigger} id={id} type="button" className="settings-select-trigger" role="combobox" aria-label={label} aria-expanded={open} aria-haspopup="listbox" aria-controls={open ? menuId : undefined} aria-activedescendant={open ? `${menuId}-${active}` : undefined} disabled={disabled || !enabled.length} onClick={() => open ? setPosition(undefined) : show()} onBlur={() => setPosition(undefined)} onKeyDownCapture={event => {
		if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); setPosition(undefined); }
		else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
			event.preventDefault();
			const next = event.key === 'Home' ? enabled[0] : event.key === 'End' ? enabled.at(-1)! : enabled[(enabled.indexOf(active) + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length];
			if (!open) { show(event.key === 'Home' || event.key === 'End' ? next : undefined); }
			else { setActive(next); }
		} else if ((event.key === 'Enter' || event.key === ' ') && open) { event.preventDefault(); choose(active); }
	}}><span className="settings-select-value">{selected && mark(selected)}<span>{selected?.label}</span></span><Icon name="chevron" /></button>
	{open && createPortal(<div ref={menu} id={menuId} role="listbox" aria-label={label} className="settings-select-menu" style={position} onMouseDown={event => { if ((event.target as Element).closest('[role="option"]')) { event.preventDefault(); } }}>{options.map((option, index) => <div key={option.value} id={`${menuId}-${index}`} role="option" aria-selected={option.value === value} aria-disabled={option.disabled || undefined} className={index === active ? 'active' : undefined} onPointerMove={() => { if (!option.disabled) { setActive(index); } }} onClick={() => choose(index)}>{mark(option)}<span>{option.label}</span>{option.value === value && <Icon name="check" />}</div>)}</div>, trigger.current!.closest('.settings-dialog, .settings-page') ?? document.body)}
	</>;
}
export function SettingsDialog({ title, heading, close, children }: { title: string; heading?: ReactNode; close(): void; children: ReactNode }) {
	const ref = useRef<HTMLDivElement>(null);
	const closeRef = useRef(close); closeRef.current = close;
	useEffect(() => {
		const previous = document.activeElement as HTMLElement | null;
		const root = ref.current!;
		// A pending action may disable the focused control; keep background controls out of Tab order.
		const background: [HTMLElement, boolean][] = [];
		for (let branch: HTMLElement = root; branch !== document.body && branch.parentElement; branch = branch.parentElement) {
			for (const sibling of branch.parentElement.children) {
				if (sibling !== branch && sibling instanceof HTMLElement) {
					background.push([sibling, sibling.inert]); sibling.inert = true;
				}
			}
		}
		root.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled)')?.focus();
		const key = (event: KeyboardEvent) => {
			if (event.key === 'Escape') { event.preventDefault(); closeRef.current(); }
			if (event.key !== 'Tab') { return; }
			const items = [...root.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), summary, [tabindex="0"]')].filter(item => item.getClientRects().length);
			const first = items[0], last = items.at(-1);
			if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
			else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
		};
		root.addEventListener('keydown', key);
		return () => { root.removeEventListener('keydown', key); for (const [element, inert] of background) { element.inert = inert; } if (previous?.isConnected) { previous.focus(); } };
	}, []);
	return <div className="settings-overlay"><div ref={ref} className="settings-dialog" role="dialog" aria-modal="true" aria-label={title}><header><h2>{heading ?? title}</h2><button className="settings-icon" aria-label={t('Close dialog', '关闭弹窗')} onClick={close}><Icon name="close" /></button></header>{children}</div></div>;
}
export function ModelDiscoveryDialog({ provider, discovery, configuredIds, pending, error, confirm, cancel, setup, retry }: { provider: ProviderId; discovery?: ModelDiscovery; configuredIds: string[]; pending: boolean; error?: string; confirm(ids: string[]): void; cancel(): void; setup?: boolean; retry?(): void }) {
	const [query, setQuery] = useState('');
	// The first interactive render must already include configured models.
	// Only user edits belong to local state, scoped to this discovery.
	const [selection, setSelection] = useState<{ discoveryId: string; ids: string[] }>();
	const selected = !discovery ? [] : selection?.discoveryId === discovery.id ? selection.ids : discovery.models.filter(model => configuredIds.includes(model.id)).map(model => model.id);
	const setSelected = (ids: string[]) => { if (discovery) { setSelection({ discoveryId: discovery.id, ids }); } };
	const visible = discovery?.models.filter(model => (model.id + ' ' + (model.name ?? '')).toLowerCase().includes(query.toLowerCase())) ?? [];
	const all = !!visible.length && visible.every(model => selected.includes(model.id));
	return <SettingsDialog title={setup ? t('Choose models', '选择模型') : t('Fetch models', '获取模型')} close={cancel}><div className="settings-dialog-body">
		{error && <p className="settings-warning" role="alert">{error}</p>}
		{!discovery ? <p role="status">{pending ? t('Fetching models…', '正在获取模型…') : provider === 'custom' ? t('Could not fetch models. You can still add a model ID manually.', '未能获取模型，仍可手动添加模型 ID。') : t('Could not fetch models. Your saved key is kept.', '未能获取模型，已保存的密钥仍保留。')}</p> : <>
		<div className="discovery-tools"><label className="discovery-search"><Icon name="search" /><input type="search" aria-label={t('Search models', '搜索模型')} placeholder={t('Search models...', '搜索模型...')} value={query} onChange={event => setQuery(event.target.value)} /></label><button disabled={!visible.length} onClick={() => setSelected(all ? selected.filter(id => !visible.some(model => model.id === id)) : [...new Set([...selected, ...visible.map(model => model.id)])])}>{all ? t('Deselect all', '取消全选') : t('Select all', '选择所有')}</button></div>
		<div className="discovery-list">{visible.map(model => <label key={model.id} className="discovery-row"><input type="checkbox" checked={selected.includes(model.id)} onChange={event => setSelected(event.target.checked ? [...selected, model.id] : selected.filter(id => id !== model.id))} /><span><strong>{model.name ?? model.id}</strong><small>{model.id}</small></span></label>)}{!visible.length && <p className="settings-empty">{discovery.models.length ? t('No matching models.', '没有匹配的模型。') : t('The service returned no models.', '服务端未返回模型。')}</p>}</div>
		</>}
	</div><footer><button onClick={cancel}>{t('Cancel', '取消')}</button>{!discovery && !pending && retry && <button onClick={retry}>{t('Retry', '重试')}</button>}<button className="settings-primary" disabled={!discovery || pending} onClick={() => confirm(selected)}>{setup ? t('Add and test', '添加所选模型并检测') : t('Confirm', '确认')}</button></footer></SettingsDialog>;
}

export function Switch({ checked, disabled, label, onChange }: { checked: boolean; disabled?: boolean; label: string; onChange(value: boolean): void }) {
	return <button type="button" className="settings-switch" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}><span /></button>;
}
