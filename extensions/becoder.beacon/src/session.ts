/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import type { ModelMessage } from 'ai';
import { randomUUID } from 'crypto';
import { effectiveUnits, selectCompaction, type EffectiveUnit, type BeaconCompaction, type CompactionExpectation } from './compaction';
import { beaconFingerprint } from './contextBudget';
import type { FileInput, FileOutput, FileTool } from './fileTools';
import { replayProtocol, type ProtocolTurn, type ClosedProtocolSnapshot, type CompletedToolFact } from './protocol';
import type { ProtocolSource } from './protocol';
import type { WebSource } from './webTools';
import type { ToolError } from './toolFeedback';
import { attachmentParts, validAttachments, type Attachment } from './attachments';
import { RequestRecoveryError, type RequestFailure, type RequestRetry } from './requestRecovery';

export interface FileResult {
	id: string;
	path: string;
	input: FileInput;
	output: FileOutput;
}

export { fileModelOutput } from './toolModelOutput';

export interface Message {
	answerRevision?: number; // View only; never persisted or used in model input.
	transition?: 'temporary' | 'persistent';
	failure?: RequestFailure;
	attachments?: Attachment[];
	id: number;
	role: 'user' | 'assistant';
	text: string;
	reasoning?: string;
	activities: ToolActivity[];
	status: 'complete' | 'streaming' | 'stopped' | 'error';
	createdAt?: number;
	durationMs?: number;
	activeStartedAt?: number;
	toolResults?: FileResult[];
	protocol?: ProtocolTurn[];
	sources?: WebSource[];
	model?: string;
	provider?: string;
	baseURL?: string;
}

export interface ToolActivity {
	id: string;
	type: 'read' | 'list' | 'find' | 'search' | 'web-search' | 'web-fetch' | 'notebook-edit';
	path: string;
	status: 'running' | 'complete' | 'error' | 'stopped';
	error?: ToolError;
}

export interface Snapshot {
	retry?: RequestRetry;
	messages: Message[];
	busy: boolean;
	error: string;
	stopping?: boolean;
}

export type ToolResultDelta = { type: 'tool-result'; result: FileResult } | { type: 'web-result'; sources: WebSource[] };
export type Delta = { type: 'text'; text: string; turn?: ProtocolTurn; sequence?: number } | { type: 'reasoning'; text: string; turn?: ProtocolTurn; sequence?: number } | { type: 'activity'; activity: ToolActivity; logicalStepId?: string } | ToolResultDelta | { type: 'protocol'; turn: ProtocolTurn; sequence?: number };
export interface GenerationContext {
	requestId: string; replyId: number; turnIndex: number;
	acceptClosed(snapshot: ClosedProtocolSnapshot): void;
	acceptCompletedTool(fact: CompletedToolFact, activity?: ToolActivity, result?: ToolResultDelta): void;
	prepare(snapshot: ClosedProtocolSnapshot, signal: AbortSignal): Promise<{ conversationId: string; units: readonly EffectiveUnit[]; checkpoints: readonly BeaconCompaction[] }>;
	commitCompaction(candidate: BeaconCompaction, expected: CompactionExpectation, signal: AbortSignal): Promise<void>;
}
export interface SessionCompactionHost { current(): { conversationId: string; checkpoints: readonly BeaconCompaction[] }; commit(candidate: BeaconCompaction, expected: CompactionExpectation, signal: AbortSignal): Promise<void> }
export type Generate = (messages: ReadonlyArray<ModelMessage>, signal: AbortSignal, files: FileTool, progress?: (retry: RequestRetry | undefined) => void, context?: GenerationContext) => AsyncIterable<Delta>;
type ResponseSource = { model: string; provider: string; baseURL?: string };

const unavailableFileTool: FileTool = async input => ({ ok: false, path: input.path, error: 'Local file access is disabled.' });

let nextAnswerRevision = 0;

/** The extension host owns request retirement, partial answers and durable tool context. */
export class ChatSession {
	private readonly revisions = new WeakMap<Message, number>();

	hasAnswer(answerId: number, revision: number): boolean {
		return !this.disposed && Number.isSafeInteger(revision) && this.messages.some(message => message.id === answerId && message.role === 'assistant' && message.status === 'complete' && this.revisions.get(message) === revision);
	}

	quote(answerId: number, revision: number): { question: string; answer: string } | undefined {
		const index = this.messages.findIndex(message => message.id === answerId);
		const answer = this.messages[index], question = this.messages[index - 1];
		if (!this.hasAnswer(answerId, revision)
			|| question?.role !== 'user' || !question.text.trim() || !answer.text.trim()) { return; }
		return { question: question.text, answer: answer.text };
	}
	private messages: Message[] = [];
	private controller: AbortController | undefined;
	private sequence = 0;
	private error = '';
	private retry: RequestRetry | undefined;
	private disposed = false;
	private requestId: string | undefined;
	private compaction: BeaconCompaction | undefined;
	private activeTurn: { messageId: number; turnIndex: number } | undefined;
	get activeRequestId(): string | undefined { return this.requestId; }
	effectiveContextUnits(source?: ProtocolSource): EffectiveUnit[] { return effectiveUnits(this.messages, source, this.activeTurn); }

	constructor(private readonly changed: () => void, private readonly describeError: (error: unknown) => string, private readonly compactionHost?: SessionCompactionHost) { }

	get busy(): boolean { return !!this.controller; }
	get hasMessages(): boolean { return this.messages.length > 0; }
	get suggestedTitle(): string {
		const first = this.messages[0];
		return (first?.text || first?.attachments?.map(item => item.name).join(', ') || '').replace(/\s+/g, ' ').slice(0, 80);
	}

	hasImagesBefore(id: number): boolean {
		return this.messages.some(message => message.id < id && (message.attachments?.some(item => item.kind === 'image') || message.toolResults?.some(item => item.output.kind === 'image')));
	}

	messageText(id: number, role?: Message['role']): string | undefined {
		return this.messages.find(message => message.id === id && (!role || message.role === role))?.text;
	}

	findAttachment(id: string, kind?: Attachment['kind']): Attachment | undefined {
		for (const message of this.messages) {
			const item = message.attachments?.find(item => item.id === id && (!kind || item.kind === kind));
			if (item) { return { ...item }; }
		}
		return undefined;
	}

	get snapshot(): Snapshot { return this.makeSnapshot(false); }
	get viewSnapshot(): Snapshot { return this.makeSnapshot(true); }

	private makeSnapshot(forView: boolean): Snapshot {
		const messages = this.messages.map(message => {
			const { attachments, ...content } = message;
			// Remove model-only data before copying. Neither tools nor complete page
			// bodies belong in a Webview snapshot, even during a partial reply.
			if (forView) {
				delete content.toolResults;
				delete content.protocol;
				if (content.sources) { content.sources = content.sources.map(source => ({ ...source, text: '' })); }
			}
			const copy: Message = structuredClone(content);
			delete copy.answerRevision;
			if (forView && message.role === 'assistant' && message.status === 'complete' && message.text.trim()) {
				copy.answerRevision = this.revisions.get(message) ?? ++nextAnswerRevision;
				this.revisions.set(message, copy.answerRevision);
			}
			if (attachments) { copy.attachments = attachments.map(item => ({ ...item, contents: forView ? '' : item.contents })); }
			return copy;
		});
		return { messages, busy: this.busy, error: this.error, ...(this.retry ? { retry: { ...this.retry } } : {}), ...(this.controller?.signal.aborted ? { stopping: true } : {}) };
	}

	private publish(): void {
		if (!this.disposed) { this.changed(); }
	}

	async send(text: string, generate: Generate, source?: ResponseSource, files: FileTool = unavailableFileTool, attachments: Attachment[] = [], transition?: Message['transition']): Promise<void> {
		if (this.disposed || this.controller) { return; }
		text = text.trim();
		if ((!text && !attachments.length) || text.length > 32000 || !validAttachments(attachments)) { return; }
		this.messages.push({ id: ++this.sequence, role: 'user', text, ...(transition ? { transition } : {}), ...(attachments.length ? { attachments: structuredClone(attachments) } : {}), activities: [], status: 'complete', createdAt: Date.now() });
		await this.respond(generate, files, source);
	}

	async edit(id: number, text: string, generate: Generate, source?: ResponseSource, files: FileTool = unavailableFileTool): Promise<void> {
		text = text.trim();
		const index = this.messages.findIndex(message => message.id === id && message.role === 'user');
		if (this.disposed || this.controller || index < 0 || (!text && !this.messages[index].attachments?.length) || text.length > 32000) { return; }
		this.messages[index] = { ...this.messages[index], text, createdAt: Date.now() };
		this.messages.splice(index + 1);
		await this.respond(generate, files, source);
	}

	async regenerate(id: number, generate: Generate, source?: ResponseSource, files: FileTool = unavailableFileTool): Promise<void> {
		const index = this.messages.findIndex(message => message.id === id && message.role === 'assistant');
		if (this.disposed || this.controller || index < 1 || this.messages[index - 1].role !== 'user') { return; }
		this.messages.splice(index);
		await this.respond(generate, files, source);
	}

	async resume(id: number, generate: Generate, source?: ResponseSource, files: FileTool = unavailableFileTool): Promise<void> {
		const reply = this.messages.at(-1);
		if (this.disposed || this.controller || reply?.id !== id || reply.role !== 'assistant' || reply.status !== 'stopped') { return; }
		await this.respond(generate, files, source, reply);
	}

	private modelContext(source?: ResponseSource): ModelMessage[] {
		const context: ModelMessage[] = [];
		for (const message of this.messages) {
			if (!['complete', 'stopped', 'error'].includes(message.status)) { continue; }
			if (message.protocol?.length) {
				for (const turn of message.protocol) { context.push(...replayProtocol(turn, source, message.status === 'error' ? 'completed-tools' : 'conversation')); }
				continue;
			}
			if (message.status === 'error') { continue; }
			if (message.role === 'user' && message.attachments?.length) {
				context.push({ role: 'user', content: [...(message.text ? [{ type: 'text' as const, text: message.text }] : []), ...attachmentParts(message.attachments)] });
				continue;
			}
			if (message.text) { context.push({ role: message.role, content: message.text }); }
		}
		return context;
	}

	private async respond(generate: Generate, files: FileTool, source?: ResponseSource, resumedReply?: Message): Promise<void> {
		const context = this.modelContext(source);
		if (resumedReply) {
			context.push({ role: 'user', content: 'The user asked to resume the paused answer. Your text will be appended to the existing answer. Continue from its end, preserving any unfinished sentence, code block or formula, without repeating the existing text or adding an introduction. If no answer text exists, answer the original request. Reuse completed tool observations in their original context; obtain additional permitted context only as needed.' });
		}
		const startedAt = Date.now();
		const reply: Message = resumedReply ?? { id: ++this.sequence, role: 'assistant', text: '', reasoning: '', activities: [], status: 'streaming', createdAt: startedAt, ...source };
		const previousDuration = reply.durationMs ?? 0;
		const previousText = reply.text;
		if (resumedReply && !reply.protocol?.length && (reply.text || reply.reasoning)) {
			const content: Exclude<Extract<ModelMessage, { role: 'assistant' }>['content'], string> = [];
			if (reply.reasoning && reply.provider && reply.baseURL && reply.model) { content.push({ type: 'reasoning', text: reply.reasoning }); }
			if (reply.text) { content.push({ type: 'text', text: reply.text }); }
			reply.protocol = [{ provider: reply.provider ?? '', baseURL: reply.baseURL ?? '', model: reply.model ?? '', messages: [{ role: 'assistant', content }] }];
		}
		const protocolOffset = reply.protocol?.length ?? 0;
		this.activeTurn = { messageId: reply.id, turnIndex: protocolOffset };
		const activityOffset = reply.activities.length;
		// Activities and file results share a bounded local ID. Keep the provider's
		// original call ID in the protocol, including on a resumed answer.
		const activityIds = new Map<string, string>();
		const usedIds = new Set(reply.activities.map(item => item.id));
		for (const result of reply.toolResults ?? []) { usedIds.add(result.id); }
		const activityId = (id: string) => {
			const existing = activityIds.get(id);
			if (existing) { return existing; }
			let local = activityOffset ? `${id}:${activityOffset}` : id;
			while (!local || local.length > 256 || usedIds.has(local)) { local = randomUUID(); }
			usedIds.add(local);
			activityIds.set(id, local);
			return local;
		};
		const installActivity = (value: ToolActivity) => {
			const activity = { ...value, id: activityId(value.id) };
			const index = reply.activities.findIndex(item => item.id === activity.id);
			if (index < 0) { reply.activities.push(activity); }
			else { reply.activities[index] = activity; }
		};
		const installResult = (delta: ToolResultDelta) => {
			if (delta.type === 'tool-result') {
				(reply.toolResults ??= []).push({ ...structuredClone(delta.result), id: activityId(delta.result.id) });
				return;
			}
			const sources = new Map((reply.sources ?? []).map(source => [source.id, source]));
			for (const source of delta.sources) {
				if (sources.get(source.id)?.kind !== 'page' || source.kind === 'page') { sources.set(source.id, structuredClone(source)); }
			}
			reply.sources = [...sources.values()];
		};
		reply.status = 'streaming';
		delete reply.failure;
		reply.activeStartedAt = startedAt;
		if (source) { Object.assign(reply, source); }
		if (!resumedReply) { this.messages.push(reply); }
		const controller = new AbortController();
		this.controller = controller;
		this.error = '';
		this.retry = undefined;
		this.publish();
		const requestId = randomUUID(); let installedSequence = 0;
		this.requestId = requestId;
		const completed = new Map<string, CompletedToolFact>();
		const completedActivities = new Set<string>();
		let raw: ProtocolTurn = { provider: source?.provider ?? '', baseURL: source?.baseURL ?? '', model: source?.model ?? '', messages: [] };
		const continuation = resumedReply ? [structuredClone(context.at(-1)!)] : [];
		const install = () => {
			// Raw turns and completed facts were detached at ingestion. Reuse
			// these owned values until a consumer asks for a detached snapshot.
			const sealedSteps = new Set(raw.stepEnds?.map(step => step.stepId) ?? []);
			const extra: ModelMessage[] = [];
			for (const fact of completed.values()) {
				if (sealedSteps.has(fact.logicalStepId)) { continue; }
				extra.push({ role: 'assistant', content: [{ type: 'tool-call', toolCallId: fact.toolCallId, toolName: fact.toolName, input: fact.input }] }, { role: 'tool', content: [{ type: 'tool-result', toolCallId: fact.toolCallId, toolName: fact.toolName, output: fact.output }] });
			}
			(reply.protocol ??= [])[protocolOffset] = { ...raw, ...(raw.stepEnds ? { stepEnds: raw.stepEnds.map(step => ({ ...step, end: step.end + continuation.length })) } : {}), messages: [...continuation, ...raw.messages, ...extra] };
		};
		const generation: GenerationContext = {
			requestId, replyId: reply.id, turnIndex: protocolOffset,
			acceptClosed: snapshot => {
				if (snapshot.requestId !== requestId || snapshot.sequence <= installedSequence || this.controller !== controller) { return; }
				installedSequence = snapshot.sequence; raw = structuredClone({ ...snapshot.turn, stepEnds: [...snapshot.stepEnds] }); install(); this.publish();
			},
			acceptCompletedTool: (fact, activity, result) => {
				if (fact.requestId !== requestId || fact.turnIndex !== protocolOffset || this.controller !== controller) { return; }
				const key = `${fact.logicalStepId}:${fact.toolCallId}`;
				if (completed.has(key)) { return; }
				completed.set(key, structuredClone(fact));
				if (activity?.id === fact.toolCallId) { installActivity(activity); completedActivities.add(key); }
				if (result) { installResult(result); }
				install(); this.publish();
			},
			prepare: async (snapshot, signal) => {
				signal.throwIfAborted(); generation.acceptClosed(snapshot);
				const host = this.compactionHost?.current();
				const units = this.effectiveContextUnits({ provider: snapshot.turn.provider, baseURL: snapshot.turn.baseURL, model: snapshot.turn.model });
				if (resumedReply && !reply.protocol?.[protocolOffset]) { const message = context.at(-1)!; units.push({ key: `${reply.id}:continuation`, messageId: reply.id, unitIndex: Number.MAX_SAFE_INTEGER, messages: [message], fingerprint: beaconFingerprint(message) }); }
				return { conversationId: host?.conversationId ?? requestId, units, checkpoints: host?.checkpoints ?? (this.compaction ? [this.compaction] : []) };
			},
			commitCompaction: async (candidate, expected, signal) => {
				signal.throwIfAborted();
				if (expected.requestId !== requestId || this.controller !== controller || !selectCompaction(this.effectiveContextUnits(source?.baseURL ? { ...source, baseURL: source.baseURL } : undefined), [candidate])) { throw new Error('beacon-compaction-stale'); }
				if (this.compactionHost) { await this.compactionHost.commit(candidate, expected, signal); }
				else { this.compaction = structuredClone(candidate); }
			}
		};
		try {
			for await (const delta of generate(context, controller.signal, files, retry => { if (!controller.signal.aborted) { this.retry = retry; this.publish(); } }, generation)) {
				if (controller.signal.aborted) { break; }
				if ('turn' in delta && delta.turn) {
					const sealedSteps = new Set(raw.stepEnds?.map(step => step.stepId) ?? []);
					const hasUnsealedFacts = [...completed.values()].some(fact => !sealedSteps.has(fact.logicalStepId));
					if (delta.sequence === undefined || (!hasUnsealedFacts && delta.sequence >= installedSequence && delta.turn.messages.length >= raw.messages.length)) {
						raw = structuredClone(delta.turn); installedSequence = delta.sequence ?? installedSequence;
						install();
					}
				}
				if (delta.type === 'protocol') { this.publish(); continue; }
				if (delta.type === 'text') {
					reply.text += delta.text;
				} else if (delta.type === 'reasoning') {
					reply.reasoning = (reply.reasoning ?? '') + delta.text;
				} else if (delta.type === 'tool-result' || delta.type === 'web-result') {
					installResult(delta);
				} else {
					// An execution observer can finish before its buffered stream events
					// arrive. Keep that step's terminal state; a later step may reuse the ID.
					if (!delta.logicalStepId || !completedActivities.has(`${delta.logicalStepId}:${delta.activity.id}`)) { installActivity(delta.activity); }
				}
				this.publish();
			}
			if (!controller.signal.aborted && !reply.text.slice(previousText.length).trim()) { throw new Error('empty-response'); }
			reply.status = controller.signal.aborted ? 'stopped' : 'complete';
		} catch (error) {
			reply.status = controller.signal.aborted || resumedReply ? 'stopped' : 'error';
			if (!controller.signal.aborted) { this.error = this.describeError(error); if (error instanceof RequestRecoveryError) { reply.failure = { ...error.failure }; } }
		} finally {
			for (const activity of reply.activities) {
				if (activity.status === 'running') { activity.status = controller.signal.aborted ? 'stopped' : 'error'; }
			}
			reply.durationMs = previousDuration + Math.max(0, Date.now() - startedAt);
			delete reply.activeStartedAt;
			this.controller = undefined;
			this.requestId = undefined;
			this.activeTurn = undefined;
			this.retry = undefined;
			this.publish();
		}
	}

	stop(): void { if (this.controller && !this.controller.signal.aborted) { this.controller.abort(); this.publish(); } }

	restore(snapshot: Pick<Snapshot, 'messages' | 'error'>): void {
		if (this.controller || this.disposed) { return; }
		this.messages = structuredClone(snapshot.messages).map((message): Message => {
			delete message.activeStartedAt;
			return { ...message, activities: message.activities.map(activity => ({ ...activity, status: activity.status === 'running' ? 'stopped' : activity.status })), status: message.status === 'streaming' ? 'stopped' : message.status };
		});
		this.sequence = this.messages.reduce((maximum, message) => Math.max(maximum, message.id), 0);
		this.error = snapshot.error;
		this.publish();
	}

	clear(): void {
		if (this.controller) { return; }
		this.messages = [];
		this.compaction = undefined;
		this.error = '';
		this.publish();
	}

	dispose(): void { this.disposed = true; this.stop(); }
}
