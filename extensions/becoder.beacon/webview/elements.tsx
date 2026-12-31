/*
 * Adapted from Vercel AI Elements conversation.tsx and message.tsx.
 * Copyright 2023 Vercel, Inc. Licensed under Apache-2.0.
 * See UPSTREAM.md and licenses/ai-elements.txt. BeCoder replaces styling and
 * controls for its Webview and omits branches, downloads and Mermaid.
 */
import { Children, createContext, isValidElement, memo, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { toJsxRuntime } from 'hast-util-to-jsx-runtime';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { parseBeaconMarkdown } from 'becoder-content';
import katex from 'katex';
import type { Root, Element, Text } from 'hast';
import { CodeBlock } from './CodeBlock';
import { Icon } from './Icon';

const StreamingContext = createContext(false);
const ReducedMotionContext = createContext(false);

export const MathFormula = memo(function MathFormula({ expression, display }: { expression: string; display: boolean }) {
	const streaming = useContext(StreamingContext);
	const previous = useRef<{ expression: string; display: boolean; html: string } | undefined>(undefined);
	const rendered = useMemo(() => {
		try { return katex.renderToString(expression, { displayMode: display, throwOnError: true, strict: 'ignore', trust: false }); }
		catch { return undefined; }
	}, [expression, display]);
	useLayoutEffect(() => {
		if (rendered) { previous.current = { expression, display, html: rendered }; }
	}, [expression, display, rendered]);
	// A growing command, group or environment can temporarily be unparseable.
	// Retain only an append-compatible result from this formula, never another one.
	const retained = streaming && previous.current?.display === display && expression.startsWith(previous.current.expression) ? previous.current.html : undefined;
	const html = rendered ?? retained;
	const markup = useMemo(() => html ? { __html: html } : undefined, [html]);
	return markup ? <span className="math-formula" data-math-pending={!rendered || undefined} dangerouslySetInnerHTML={markup} />
		: <span className={`math-pending${display ? ' is-display' : ''}`}>{expression}</span>;
});

/** Keep generated formula markup and highlighted code outside prose animation. */
function rehypeStreamingText() {
	return (tree: Root) => {
		const visit = (parent: Root | Element) => {
			if (parent.type === 'element' && (['pre', 'code'].includes(parent.tagName) || (parent.properties.className as string[] | undefined)?.some(name => name.startsWith('katex') || name === 'math-formula'))) { return; }
			parent.children = parent.children.map(child => {
				if (child.type === 'element') { visit(child); }
				if (child.type !== 'text' || !child.value.trim()) { return child; }
				// JSX keys count siblings by tag. Prose must not renumber formula spans when streaming ends.
				return { type: 'element', tagName: 'beacon-stream-text', properties: { 'data-stream-text': true }, children: [child as Text] } as Element;
			});
		};
		visit(tree);
	};
}

function StreamingSpan({ children, ...props }: ComponentProps<'span'>) {
	const streaming = useContext(StreamingContext);
	const reduced = useContext(ReducedMotionContext);
	const target = Children.toArray(children).join('');
	const text = useStreamingText(target, streaming, reduced);
	const history = useRef({ text: '', prefix: '', runs: [] as { id: number; text: string; at: number }[], next: 0 });
	const [visible, setVisible] = useState(history.current);
	useLayoutEffect(() => {
		const previous = history.current;
		if (!streaming || reduced || !text.startsWith(previous.text)) {
			history.current = { ...previous, text, prefix: text, runs: [] };
		} else if (text !== previous.text) {
			const now = performance.now();
			const settled = previous.runs.filter(run => now - run.at >= 160);
			history.current = { text, prefix: previous.prefix + settled.map(run => run.text).join(''), runs: [...previous.runs.filter(run => now - run.at < 160), { id: previous.next, text: text.slice(previous.text.length), at: now }], next: previous.next + 1 };
		}
		setVisible(history.current);
	}, [text, streaming, reduced]);
	return <span {...props}>{streaming && !reduced ? <>{visible.prefix}{visible.runs.map(run => <span className="streaming-run" key={run.id}>{run.text}</span>)}</> : children}</span>;
}

function MarkdownSpan({ children, ...props }: ComponentProps<'span'>) {
	if (props.className?.split(' ').includes('math-formula')) { return <MathFormula expression={Children.toArray(children).join('')} display={props.className.includes('math-display')} />; }
	return <span {...props}>{children}</span>;
}

function useReducedMotion() {
	const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
	useEffect(() => {
		const media = matchMedia('(prefers-reduced-motion: reduce)');
		const update = () => setReduced(media.matches);
		media.addEventListener('change', update);
		return () => media.removeEventListener('change', update);
	}, []);
	return reduced;
}

/** Spread transport bursts across paint frames, with at most 180ms of presentation lag. */
function useStreamingText(text: string, streaming: boolean, reduced: boolean) {
	const [visible, setVisible] = useState(streaming && !reduced ? '' : text);
	const cursor = useRef(visible.length);
	const target = useRef(text);
	const frame = useRef<number | undefined>(undefined);
	const deadline = useRef(0);
	useLayoutEffect(() => {
		const previous = target.current;
		target.current = text;
		deadline.current = performance.now() + 180;
		if (!streaming || reduced || !text.startsWith(previous)) {
			if (frame.current !== undefined) { cancelAnimationFrame(frame.current); frame.current = undefined; }
			cursor.current = text.length;
			setVisible(text);
			return;
		}
		if (frame.current !== undefined || cursor.current >= text.length) { return; }
		let last = performance.now();
		const paint = (now: number) => {
			const source = target.current;
			const remaining = source.length - cursor.current;
			// A frame timestamp can precede the layout effect that scheduled it.
			const elapsed = Math.max(0, now - last);
			cursor.current = Math.max(0, Math.min(source.length, cursor.current + Math.max(60, remaining / Math.max(0.016, (deadline.current - last) / 1000)) * elapsed / 1000));
			let end = Math.floor(cursor.current);
			// Never paint half of a UTF-16 surrogate pair.
			if (end > 0 && end < source.length && /[\uD800-\uDBFF]/.test(source[end - 1])) { end--; }
			setVisible(source.slice(0, end));
			last = Math.max(last, now);
			if (cursor.current < source.length) { frame.current = requestAnimationFrame(paint); }
			else { frame.current = undefined; }
		};
		frame.current = requestAnimationFrame(paint);
	}, [text, streaming, reduced]);
	useEffect(() => () => { if (frame.current !== undefined) { cancelAnimationFrame(frame.current); } }, []);
	return !streaming || reduced ? text : visible;
}

function MarkdownPre({ children, ...props }: ComponentProps<'pre'>) {
	const streaming = useContext(StreamingContext);
	const codeElement = Children.toArray(children).find(child => isValidElement(child) && child.type === 'code');
	if (!isValidElement(codeElement)) { return <pre {...props}>{children}</pre>; }
	const codeProps = codeElement.props as { children?: ReactNode; className?: string };
	const language = /(?:^|\s)language-([^\s]+)/.exec(codeProps.className ?? '')?.[1] ?? '';
	const readCode = (node: ReactNode): string => {
		if (typeof node === 'string' || typeof node === 'number') { return String(node); }
		if (Array.isArray(node)) { return node.map(readCode).join(''); }
		return isValidElement(node) ? readCode((node.props as { children?: ReactNode }).children) : '';
	};
	return <CodeBlock text={readCode(codeProps.children)} language={language} streaming={streaming} />;
}

const components = { img: () => null, pre: MarkdownPre, span: MarkdownSpan, 'beacon-stream-text': StreamingSpan, a: ({ title, ...props }: ComponentProps<'a'>) => <a {...props} data-becoder-tooltip={title} /> };

export function Conversation({ conversationId, label, streaming, hidden, children }: {
	conversationId: string;
	label: string;
	streaming: boolean;
	hidden: boolean;
	children: ReactNode;
}) {
	const reduced = useReducedMotion();
	const viewport = useRef<HTMLDivElement>(null);
	const animation = useRef<number | undefined>(undefined);
	const [away, setAway] = useState(false);
	const stopReturn = () => {
		if (animation.current !== undefined) {
			cancelAnimationFrame(animation.current);
			animation.current = undefined;
		}
	};
	useLayoutEffect(() => {
		const element = viewport.current!;
		let bottom = element.scrollHeight - element.clientHeight;
		let following = true;
		element.scrollTop = bottom;
		setAway(false);
		// Scroll events can be delivered after the next chunk has reflowed.
		// Compare with the previous bottom too, so an append cannot detach a
		// pinned reader and a pending wheel movement cannot be overwritten.
		const sync = () => {
			if (!element.clientHeight) { return; }
			const next = element.scrollHeight - element.clientHeight;
			if (following && animation.current === undefined && next > bottom && element.scrollTop >= bottom - 2) {
				element.scrollTop = next;
			}
			bottom = next;
			const atBottom = bottom - element.scrollTop <= 2;
			if (atBottom !== following) {
				following = atBottom;
				setAway(!following);
			}
		};
		const resize = new ResizeObserver(sync);
		resize.observe(element);
		resize.observe(element.firstElementChild!);
		element.addEventListener('scroll', sync);
		return () => {
			element.removeEventListener('scroll', sync);
			resize.disconnect();
			stopReturn();
		};
	}, [conversationId, hidden]);

	const returnToBottom = () => {
		const element = viewport.current!;
		if (reduced || animation.current !== undefined) {
			stopReturn();
			element.scrollTop = element.scrollHeight;
			return;
		}
		// Ease over the remaining distance to the live bottom, including any
		// text that arrived since the previous frame.
		const started = performance.now();
		let remaining = 1;
		const step = (now: number) => {
			const next = Math.max(0, Math.min(1, 1 - (now - started) / 300)) ** 3;
			const gap = element.scrollHeight - element.clientHeight - element.scrollTop;
			element.scrollTop += gap * (1 - next / remaining);
			remaining = next;
			animation.current = next > 0 ? requestAnimationFrame(step) : undefined;
		};
		animation.current = requestAnimationFrame(step);
	};

	return <ReducedMotionContext.Provider value={reduced}>
		<div className="conversation" role="log" hidden={hidden} onWheel={event => { if (event.deltaY < 0) { stopReturn(); } }}
			onKeyDown={event => { if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.shiftKey && event.key === ' ')) { stopReturn(); } }}>
			<div className="conversation-scroll" ref={viewport} data-reading={away || undefined}
				onPointerDown={event => { if (!(event.target instanceof globalThis.Element && event.target.closest('.scroll-bottom'))) { stopReturn(); } }}>
				{children}
				{away && <div className="scroll-bottom-host">
					<button className="scroll-bottom" type="button" data-becoder-tooltip={label} aria-label={label} onClick={returnToBottom}>
						{streaming ? <span className="scroll-typing" aria-hidden="true"><span /><span /><span /></span> : <Icon name="down" />}
					</button>
				</div>}
			</div>
		</div>
	</ReducedMotionContext.Provider>;
}

export const MessageResponse = memo(function MessageResponse({ children, streaming, defer, answerId, answerRevision }: { children: string; streaming: boolean; defer?: boolean; answerId?: number; answerRevision?: number }) {
	// Only defer the initial formatting of older replies. Never defer a change
	// of source, reuse markup from another conversation or hide the raw text.
	const ready = useDeferredValue(true, !defer);
	const reduced = useContext(ReducedMotionContext);
	// On resume the existing prefix must not animate in again.
	const wasStreaming = useRef(streaming);
	useLayoutEffect(() => { wasStreaming.current = streaming; }, [streaming]);
	// Batch transport bursts for one frame. Animation stays inside parsed text
	// leaves and never drives another whole-message Markdown parse.
	const [settled, setSettled] = useState(children);
	const latest = useRef(children);
	latest.current = children;
	const text = !streaming || !children.startsWith(settled) ? children : settled;
	const timer = useRef<number | undefined>(undefined);
	useEffect(() => {
		if (!streaming) { window.clearTimeout(timer.current); timer.current = undefined; setSettled(children); return; }
		if (children !== settled && timer.current === undefined) {
			timer.current = window.setTimeout(() => { timer.current = undefined; setSettled(latest.current); }, 16);
		}
	}, [children, settled, streaming]);
	useEffect(() => () => window.clearTimeout(timer.current), []);
	const content = useMemo(() => {
		if (!ready && !streaming) { return <span style={{ whiteSpace: 'pre-wrap' }}>{text}</span>; }
		const tree = parseBeaconMarkdown(text, { streaming });
		// Deeply nested author markup can crash the native renderer before an
		// error boundary can intervene. Preserve the complete source as text.
		const pending: { node: Root | Element; depth: number }[] = [{ node: tree, depth: 0 }];
		while (pending.length) {
			const { node, depth } = pending.pop()!;
			if (depth > 64) { return <span style={{ whiteSpace: 'pre-wrap' }}>{text}</span>; }
			for (const child of node.children) {
				if (child.type === 'element') { pending.push({ node: child, depth: depth + 1 }); }
			}
		}
		if (streaming) { rehypeStreamingText()(tree); }
		return toJsxRuntime(tree, { Fragment, jsx, jsxs, components });
	}, [ready, text, streaming]);
	return <ReducedMotionContext.Provider value={reduced || !wasStreaming.current}><StreamingContext.Provider value={streaming}><div className="markdown" data-answer-id={answerId} data-answer-revision={!streaming ? answerRevision : undefined} data-streaming={streaming || undefined}>{content}</div></StreamingContext.Provider></ReducedMotionContext.Provider>;
});
