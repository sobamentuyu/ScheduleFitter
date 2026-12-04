import type { ChatHistory, ChatMessage, Draft } from '../types/chat.ts';
import type { ScheduleSuggestion, ScheduleSuggestionEvent } from '../types/scheduleSuggestion.ts';

export const HISTORY_TTL = 48 * 60 * 60 * 1000;
export const MAX_MESSAGES = 20;
export const MAX_DRAFTS = 10;
export const MAX_INPUT = 4000;
export const emptyHistory = (): ChatHistory => ({ version: 1, messages: [], drafts: [], clarification: null });
export const historyKey = (userId: number) => `schedulefitter:chat:v1:${userId}`;
const alive = (date: string, now: number) => Number.isFinite(Date.parse(date)) && Date.parse(date) <= now && now - Date.parse(date) < HISTORY_TTL;

export function pruneHistory(state: ChatHistory, now = Date.now()): ChatHistory {
  const messages = state.messages.filter(m => alive(m.updatedAt, now)).slice(-MAX_MESSAGES);
  const referenced = new Set(messages.flatMap(m => m.draftIds));
  const fresh = state.drafts.filter(d => alive(d.updatedAt, now));
  const editing = fresh.filter(d => d.edit_state === 'editing').reverse()
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, MAX_DRAFTS);
  const keep = new Set(editing.map(d => d.event.draft_id));
  const drafts = fresh.filter(d => keep.has(d.event.draft_id) || (d.edit_state === 'completed' && referenced.has(d.event.draft_id)));
  let clarification = state.clarification;
  if (clarification) {
    const candidateIds = clarification.candidateIds.filter(id => keep.has(id));
    clarification = alive(clarification.updatedAt, now) && candidateIds.length > 0
      ? { ...clarification, candidateIds } : null;
  }
  const pendingApproval = state.pendingApproval?.draftIds.some(id => keep.has(id)) ? state.pendingApproval : undefined;
  return { version: 1, messages, drafts, clarification, ...(pendingApproval ? { pendingApproval } : {}) };
}

export function makeMessage(role: ChatMessage['role'], text: string, now = Date.now(), imageUrl?: string): ChatMessage {
  const timestamp = new Date(now).toISOString();
  return { id: crypto.randomUUID(), type: 'text', role, text, createdAt: timestamp, updatedAt: timestamp, draftIds: [], imageUrl };
}

export function mergeSuggestion(state: ChatHistory, suggestion: ScheduleSuggestion, now = Date.now()): ChatHistory {
  const timestamp = new Date(now).toISOString();
  if (suggestion.clarification) {
    return pruneHistory({ ...state, clarification: {
      request: suggestion.clarification.request, candidateIds: suggestion.clarification.candidate_ids, updatedAt: timestamp,
    } }, now);
  }
  const drafts = [...state.drafts];
  const changed = new Set<string>();
  const newIds: string[] = [];
  for (const event of suggestion.events) {
    const index = drafts.findIndex(d => d.event.draft_id === event.draft_id);
    if (index >= 0) {
      const old = drafts[index];
      if (old.edit_state !== 'editing' || ['saving', 'unknown'].includes(old.registration)) continue;
      if (JSON.stringify(old.event) === JSON.stringify(event)) continue;
      drafts[index] = { ...old, event, updatedAt: timestamp, registration: 'idle' };
    } else {
      drafts.push({ event, edit_state: 'editing', outcome: null, registration: 'idle', updatedAt: timestamp });
      newIds.push(event.draft_id);
    }
    changed.add(event.draft_id);
  }
  let messages = state.messages.map(m => m.draftIds.some(id => changed.has(id)) ? { ...m, updatedAt: timestamp } : m);
  if (newIds.length) {
    messages = [...messages, { ...makeMessage('assistant', '予定として読み取りました', now), type: 'schedule_confirmation', draftIds: newIds }];
  } else if (!suggestion.events.length) {
    messages = [...messages, makeMessage('assistant', '予定を読み取れませんでした。画像や文章に予定の情報があるか確認してください。', now)];
  }
  return pruneHistory({ ...state, drafts, messages, clarification: null }, now);
}

export function finishDraft(state: ChatHistory, id: string, outcome: 'approved' | 'cancelled', now = Date.now()): ChatHistory {
  const updatedAt = new Date(now).toISOString();
  return pruneHistory({ ...state,
    drafts: state.drafts.map(d => d.event.draft_id === id ? { ...d, edit_state: 'completed', outcome, registration: 'idle', updatedAt } : d),
    messages: state.messages.map(m => m.draftIds.includes(id) ? { ...m, updatedAt } : m),
  }, now);
}

// Whitelist message fields so transient image previews never reach localStorage.
export function serializeHistory(state: ChatHistory, now = Date.now()): string {
  const clean = pruneHistory(state, now);
  return JSON.stringify({ ...clean, messages: clean.messages.map(m => ({
    id: m.id, type: m.type, role: m.role, text: m.text, createdAt: m.createdAt, updatedAt: m.updatedAt, draftIds: m.draftIds,
  })) });
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const stringList = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string');
const date = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));

export function validEvent(v: unknown): v is ScheduleSuggestionEvent {
  if (!record(v) || typeof v.draft_id !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(v.draft_id)
    || typeof v.title !== 'string' || typeof v.context_notes !== 'string' || v.context_notes.length > 2000
    || typeof v.all_day !== 'boolean' || !stringList(v.missing_fields)
    || !['ready', 'needs_clarification'].includes(v.status as string)) return false;
  if (!['description', 'location', 'category'].every(k => v[k] === null || typeof v[k] === 'string')) return false;
  if (!['start_at', 'end_at'].every(k => v[k] === null || date(v[k]))) return false;
  return v.conflicts === null || (Array.isArray(v.conflicts) && v.conflicts.every(c => record(c)
    && typeof c.id === 'number' && typeof c.title === 'string' && date(c.start_at) && date(c.end_at) && typeof c.all_day === 'boolean'));
}

export function parseHistory(raw: string, now = Date.now()): ChatHistory {
  if (raw.length > 1_000_000) throw new Error('履歴データが大きすぎます。');
  const value: unknown = JSON.parse(raw);
  if (!record(value) || value.version !== 1 || !Array.isArray(value.messages) || !Array.isArray(value.drafts)) throw new Error('Invalid history');
  const messages: ChatMessage[] = value.messages.map(m => {
    if (!record(m) || typeof m.id !== 'string' || !['text', 'schedule_confirmation'].includes(m.type as string)
      || !['user', 'assistant'].includes(m.role as string) || typeof m.text !== 'string'
      || !date(m.createdAt) || !date(m.updatedAt) || !stringList(m.draftIds)) throw new Error('Invalid message');
    return { id: m.id, type: m.type as ChatMessage['type'], role: m.role as ChatMessage['role'], text: m.text,
      createdAt: m.createdAt, updatedAt: m.updatedAt, draftIds: m.draftIds };
  });
  const drafts: Draft[] = value.drafts.map(d => {
    if (!record(d) || !validEvent(d.event) || !date(d.updatedAt)
      || !['editing', 'completed'].includes(d.edit_state as string)
      || !['idle', 'saving', 'failed', 'unknown'].includes(d.registration as string)
      || ![null, 'approved', 'cancelled'].includes(d.outcome as null | string)) throw new Error('Invalid draft');
    return { event: d.event, updatedAt: d.updatedAt, edit_state: d.edit_state as Draft['edit_state'],
      outcome: d.outcome as Draft['outcome'], registration: d.registration === 'saving' ? 'unknown' : d.registration as Draft['registration'] };
  });
  if (new Set(drafts.map(d => d.event.draft_id)).size !== drafts.length) throw new Error('Duplicate drafts');
  let clarification: ChatHistory['clarification'] = null;
  if (value.clarification !== null) {
    const c = value.clarification;
    if (!record(c) || typeof c.request !== 'string' || [...c.request].length > MAX_INPUT || !stringList(c.candidateIds) || !date(c.updatedAt)) throw new Error('Invalid clarification');
    clarification = { request: c.request, candidateIds: c.candidateIds, updatedAt: c.updatedAt };
  }
  const pending = value.pendingApproval;
  if (pending !== undefined) {
    const draftIds = record(pending) && stringList(pending.draftIds) ? pending.draftIds : [];
    if (!record(pending) || !stringList(pending.draftIds) || !pending.draftIds.length
      || !Array.isArray(pending.creates) || pending.creates.length !== pending.draftIds.length
      || !pending.creates.every((e, i) => record(e) && e.client_request_id === draftIds[i]
        && typeof e.title === 'string' && date(e.start_at) && date(e.end_at) && typeof e.all_day === 'boolean'
        && ['description', 'location', 'category'].every(k => e[k] === null || typeof e[k] === 'string'))
      || !Array.isArray(pending.updates) || !pending.updates.every(e => record(e) && Number.isInteger(e.id)
        && date(e.start_at) && date(e.end_at) && typeof e.all_day === 'boolean')
      || !Array.isArray(pending.deletes) || !pending.deletes.every(id => Number.isInteger(id) && id > 0)) throw new Error('Invalid pending approval');
  }
  return pruneHistory({ version: 1, messages, drafts, clarification,
    ...(pending ? { pendingApproval: pending as ChatHistory['pendingApproval'] } : {}) }, now);
}

export function readHistory(userId: number): { history: ChatHistory; warning: string } {
  try {
    const raw = localStorage.getItem(historyKey(userId));
    return { history: raw ? parseHistory(raw) : emptyHistory(), warning: '' };
  } catch {
    return { history: emptyHistory(), warning: '保存した履歴を読み込めませんでした。' };
  }
}

export function writeHistory(userId: number, state: ChatHistory): boolean {
  try {
    const serialized = serializeHistory(state);
    if (serialized.length > 1_000_000) return false;
    if (localStorage.getItem(historyKey(userId)) !== serialized) localStorage.setItem(historyKey(userId), serialized);
    return true;
  } catch { return false; }
}

export function editingEvents(state: ChatHistory): ScheduleSuggestionEvent[] {
  return pruneHistory(state).drafts.filter(d => d.edit_state === 'editing' && !['unknown', 'saving'].includes(d.registration)).map(d => d.event);
}
