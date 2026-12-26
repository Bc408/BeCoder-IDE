/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { useEffect, useRef, useState } from 'react';
import { providers, type ModelPickerState } from '../src/connection';
import { Icon } from './Icon';
import { providerName } from './ProviderIdentity';
import { capabilitySummary } from './Settings';

const zh = document.documentElement.lang.startsWith('zh');
const t = (en: string, cn: string) => zh ? cn : en;

interface Props {
	connection: ModelPickerState;
	onSelect(model: NonNullable<ModelPickerState['choices']>[number], index: number): void;
	onManage(): void;
}

export function ModelPicker({ connection, onSelect, onManage }: Props) {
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
	return <div className="model-picker" ref={node}
		onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) { setOpen(false); } }}
		onKeyDown={event => { if (event.key === 'Escape') { setOpen(false); node.current?.querySelector('button')?.focus(); } }}>
		<button className="model-label" type="button" aria-label={modelName} aria-expanded={hasChoices ? open : undefined}
			onClick={() => {
				if (!hasChoices) { onManage(); return; }
				if (!open) { document.dispatchEvent(new CustomEvent('beacon-menu-open', { detail: 'model' })); }
				setOpen(!open);
			}} data-becoder-tooltip={modelName + '\n' + t('Choose provider and model', '选择服务商和模型') + '\n' + (connection.capabilities ? capabilitySummary(connection.capabilities) : '')}>
			<span className="model-compact-icon"><Icon name="chat" /></span>
			<span className="model-picker-name">{modelName}</span>{hasChoices && <Icon name="chevron" />}
		</button>
		{open && hasChoices && <div className="model-picker-menu">
			{connection.choices?.map((model, index) => <button type="button" key={model.provider + ':' + model.id} disabled={connection.loading}
				onClick={() => { setOpen(false); onSelect(model, index); }}>
				<span>{model.name}<small>{model.provider === 'custom' ? providerName(model.provider) : providers[model.provider].name}</small></span>
				{connection.provider === model.provider && connection.model === model.id && <Icon name="check" />}
			</button>)}
			<button type="button" onClick={() => { setOpen(false); onManage(); }}><Icon name="settings" />{t('Manage models', '管理模型')}</button>
		</div>}
	</div>;
}
