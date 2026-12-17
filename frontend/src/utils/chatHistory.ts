import type { ChatHistory, ChatMessage, Draft } from '../types/chat.ts';
import type { ScheduleSuggestion, ScheduleSuggestionEvent } from '../types/scheduleSuggestion.ts';

export const HISTORY_TTL = 48 * 60 * 60 * 1000;
export const MAX_MESSAGES = 20;
export const MAX_DRAFTS = 10;
export const emptyHistory = (): ChatHistory => ({ version: 1, messages: [], drafts: [] });
export const historyKey = (userId: number) => `schedulefitter:chat:v1:${userId}`;
const alive = (date: string, now: number) => Number.isFinite(Date.parse(date)) && Date.parse(date) <= now && now - Date.parse(date) < HISTORY_TTL;

export function pruneHistory(state: ChatHistory, now = Date.now()): ChatHistory {
	const messages = state.messages.filter((m) => alive(m.updatedAt, now)).slice(-MAX_MESSAGES);
	const referenced = new Set(messages.flatMap((m) => m.draftIds));
	const fresh = state.drafts.filter((d) => alive(d.updatedAt, now));
	const editing = fresh
		.filter((d) => d.edit_state === 'editing')
		.reverse()
		.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
		.slice(0, MAX_DRAFTS);
	const keep = new Set(editing.map((d) => d.event.draft_id));
	const drafts = fresh.filter((d) => keep.has(d.event.draft_id) || (d.edit_state === 'completed' && referenced.has(d.event.draft_id)));
	if (messages.length !== state.messages.length || drafts.length !== state.drafts.length) {
		return { version: 1, messages, drafts };
	}
	return state;
}

export function makeMessage(role: ChatMessage['role'], text: string, now = Date.now(), imageUrl?: string): ChatMessage {
	const timestamp = new Date(now).toISOString();
	const message: ChatMessage = {
		id: crypto.randomUUID(),
		type: 'text',
		role,
		text,
		createdAt: timestamp,
		updatedAt: timestamp,
		draftIds: [],
		imageUrl,
	};
	if (imageUrl) {
		message.hasImage = true;
	}
	return message;
}

export function mergeSuggestion(state: ChatHistory, suggestion: ScheduleSuggestion, now = Date.now()): ChatHistory {
	const timestamp = new Date(now).toISOString();
	const drafts = [...state.drafts];
	const changed = new Set<string>();
	const newIds: string[] = [];
	for (const event of suggestion.events) {
		const index = drafts.findIndex((d) => d.event.draft_id === event.draft_id);
		if (index >= 0) {
			const old = drafts[index];
			if (old.edit_state !== 'editing') continue;
			if (JSON.stringify(old.event) === JSON.stringify(event)) continue;
			drafts[index] = { ...old, event, updatedAt: timestamp };
		} else {
			drafts.push({ event, edit_state: 'editing', outcome: null, updatedAt: timestamp });
			newIds.push(event.draft_id);
		}
		changed.add(event.draft_id);
	}
	const untouched: ChatMessage[] = [];
	const moved: ChatMessage[] = [];
	for (const m of state.messages) {
		if (m.type === 'schedule_confirmation' && m.draftIds.some((id) => changed.has(id))) {
			moved.push({ ...m, createdAt: timestamp, updatedAt: timestamp });
		} else {
			untouched.push(m);
		}
	}
	let messages = [...untouched, ...moved];
	if (newIds.length) {
		messages = [...messages, { ...makeMessage('assistant', '予定として読み取りました', now), type: 'schedule_confirmation', draftIds: newIds }];
	} else if (!suggestion.events.length) {
		messages = [...messages, makeMessage('assistant', '予定を読み取れませんでした。画像や文章に予定の情報があるか確認してください。', now)];
	}
	return pruneHistory({ ...state, drafts, messages }, now);
}

export function summarizeSuggestionUpdate(
	before: ChatHistory,
	suggestion: ScheduleSuggestion,
): { updatedDraftIds: string[]; unchangedOnly: boolean } {
	if (!suggestion.events.length) return { updatedDraftIds: [], unchangedOnly: false };
	const updatedDraftIds: string[] = [];
	let hasNew = false;
	for (const event of suggestion.events) {
		const existing = before.drafts.find((d) => d.event.draft_id === event.draft_id);
		if (!existing) {
			hasNew = true;
			continue;
		}
		if (existing.edit_state !== 'editing') continue;
		if (JSON.stringify(existing.event) === JSON.stringify(event)) continue;
		updatedDraftIds.push(event.draft_id);
	}
	return { updatedDraftIds, unchangedOnly: !hasNew && updatedDraftIds.length === 0 };
}

export function finishDraft(state: ChatHistory, id: string, outcome: 'approved' | 'cancelled', now = Date.now()): ChatHistory {
	const updatedAt = new Date(now).toISOString();
	return pruneHistory({ ...state, drafts: state.drafts.map((d) => (d.event.draft_id === id ? { ...d, edit_state: 'completed', outcome, updatedAt } : d)), messages: state.messages.map((m) => (m.draftIds.includes(id) ? { ...m, updatedAt } : m)) }, now);
}

export function findDroppedDraftIds(initialEvents: readonly ScheduleSuggestionEvent[], workingEvents: readonly ScheduleSuggestionEvent[]): string[] {
	const remaining = new Set(workingEvents.map((e) => e.draft_id));
	return initialEvents.filter((e) => !remaining.has(e.draft_id)).map((e) => e.draft_id);
}

export function completeApproval(state: ChatHistory, approvedIds: readonly string[], droppedIds: readonly string[] = [], now = Date.now()): ChatHistory {
	const approvedSet = new Set(approvedIds);
	let next = state;
	for (const id of approvedSet) next = finishDraft(next, id, 'approved', now);
	for (const id of new Set(droppedIds)) {
		if (!approvedSet.has(id)) next = finishDraft(next, id, 'cancelled', now);
	}
	return next;
}

// Whitelist message and draft fields so transient data never reaches localStorage and output is canonical.
export function serializeHistory(state: ChatHistory, now = Date.now()): string {
	const clean = pruneHistory(state, now);
	return JSON.stringify({
		version: clean.version,
		messages: clean.messages.map((m) => ({
			id: m.id,
			type: m.type,
			role: m.role,
			text: m.text,
			createdAt: m.createdAt,
			updatedAt: m.updatedAt,
			draftIds: m.draftIds,
			...(m.hasImage ? { hasImage: true } : {}),
		})),
		drafts: clean.drafts.map((d) => ({
			event: d.event,
			updatedAt: d.updatedAt,
			edit_state: d.edit_state,
			outcome: d.outcome,
		})),
	});
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const stringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const date = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));

export function validEvent(v: unknown): v is ScheduleSuggestionEvent {
	if (!record(v) || typeof v.draft_id !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(v.draft_id) || typeof v.title !== 'string' || typeof v.context_notes !== 'string' || typeof v.all_day !== 'boolean' || !stringList(v.missing_fields) || !['ready', 'needs_clarification'].includes(v.status as string)) return false;
	if (!['description', 'location', 'category'].every((k) => v[k] === null || typeof v[k] === 'string')) return false;
	if (!['start_at', 'end_at'].every((k) => v[k] === null || date(v[k]))) return false;
	return v.conflicts === null || (Array.isArray(v.conflicts) && v.conflicts.every((c) => record(c) && typeof c.id === 'number' && typeof c.title === 'string' && date(c.start_at) && date(c.end_at) && typeof c.all_day === 'boolean'));
}

export function parseHistory(raw: string, now = Date.now()): ChatHistory {
	if (raw.length > 1_000_000) throw new Error('履歴データが大きすぎます。');
	const value: unknown = JSON.parse(raw);
	if (!record(value) || value.version !== 1 || !Array.isArray(value.messages) || !Array.isArray(value.drafts)) throw new Error('Invalid history');
	const messages: ChatMessage[] = value.messages.map((m) => {
		if (!record(m) || typeof m.id !== 'string' || !['text', 'schedule_confirmation'].includes(m.type as string) || !['user', 'assistant'].includes(m.role as string) || typeof m.text !== 'string' || !date(m.createdAt) || !date(m.updatedAt) || !stringList(m.draftIds)) throw new Error('Invalid message');
		if (m.hasImage !== undefined && typeof m.hasImage !== 'boolean') {
			throw new Error('Invalid message');
		}
		return {
			id: m.id,
			type: m.type as ChatMessage['type'],
			role: m.role as ChatMessage['role'],
			text: m.text,
			createdAt: m.createdAt,
			updatedAt: m.updatedAt,
			draftIds: m.draftIds,
			...(m.hasImage ? { hasImage: true } : {}),
		};
	});
	const drafts: Draft[] = value.drafts.map((d) => {
		if (!record(d) || !validEvent(d.event) || !date(d.updatedAt) || !['editing', 'completed'].includes(d.edit_state as string) || ![null, 'approved', 'cancelled'].includes(d.outcome as null | string)) throw new Error('Invalid draft');
		return { event: d.event, updatedAt: d.updatedAt, edit_state: d.edit_state as Draft['edit_state'], outcome: d.outcome as Draft['outcome'] };
	});
	if (new Set(drafts.map((d) => d.event.draft_id)).size !== drafts.length) throw new Error('Duplicate drafts');
	return pruneHistory({ version: 1, messages, drafts }, now);
}

export function readHistory(userId: number, now = Date.now()): { history: ChatHistory; warning: string } {
	try {
		const raw = localStorage.getItem(historyKey(userId));
		if (!raw) return { history: emptyHistory(), warning: '' };
		const history = parseHistory(raw, now);
		if (serializeHistory(history, now) !== raw && !writeHistory(userId, history, now)) {
			return { history, warning: '履歴を保存できません。この画面では続けられますが、再読み込みで失われる場合があります。' };
		}
		return { history, warning: '' };
	} catch {
		return { history: emptyHistory(), warning: '保存した履歴を読み込めませんでした。' };
	}
}

export function writeHistory(userId: number, state: ChatHistory, now = Date.now()): boolean {
	try {
		const serialized = serializeHistory(state, now);
		if (serialized.length > 1_000_000) return false;
		if (localStorage.getItem(historyKey(userId)) !== serialized) localStorage.setItem(historyKey(userId), serialized);
		return true;
	} catch {
		return false;
	}
}

export function editingEvents(state: ChatHistory): ScheduleSuggestionEvent[] {
	return pruneHistory(state)
		.drafts.filter((d) => d.edit_state === 'editing')
		.map((d) => d.event);
}
