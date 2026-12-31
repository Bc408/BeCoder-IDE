/* Copyright (c) BeCoder contributors. Licensed under MIT. */
import { memo, useEffect, useState, type ReactNode } from 'react';
import { Icon } from './Icon';

const zh = document.documentElement.lang.startsWith('zh');
const t = (en: string, cn: string) => zh ? cn : en;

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
export const Timestamp = memo(function Timestamp({ value, now }: { value: number; now: number }) {
	const date = new Date(value);
	return Number.isFinite(date.getTime()) ? <time dateTime={date.toISOString()}>{formatTime(date, now)}</time> : null;
});

export function useClock(): number {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 60000);
		return () => clearInterval(timer);
	}, []);
	return now;
}

export function AssistantActions({ children, disabled, onRegenerate, createdAt, now }: {
	children: ReactNode; disabled: boolean; onRegenerate(): void; createdAt?: number; now: number;
}) {
	const label = t('Regenerate response', '重新回答');
	return <div className="message-actions assistant-actions">
		{children}
		<button type="button" disabled={disabled} onClick={onRegenerate} data-becoder-tooltip={label} aria-label={label}><Icon name="retry" /></button>
		{createdAt !== undefined && <Timestamp value={createdAt} now={now} />}
	</div>;
}
