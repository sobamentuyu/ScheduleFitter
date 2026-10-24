import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyHistory, finishDraft, HISTORY_TTL, makeMessage, mergeSuggestion, parseHistory, pruneHistory, serializeHistory, readHistory, writeHistory } from '../src/utils/chatHistory.ts';
import type { ScheduleSuggestionEvent } from '../src/types/scheduleSuggestion.ts';

const now = Date.parse('2026-10-24T10:00:00Z');
function event(id = 'draft-1'): ScheduleSuggestionEvent {
  return { draft_id: id, context_notes: '15時から2時間、日付未定', title: '会議', description: null, location: null, category: null,
    start_at: null, end_at: null, all_day: false, missing_fields: ['date'], status: 'needs_clarification', conflicts: null };
}
const initial = () => mergeSuggestion(emptyHistory(), { events: [event()], clarification: null }, now);

test('48h expires at boundary; unchanged response/read/save do not renew', () => {
  const state = initial();
  assert.equal(pruneHistory(state, now + HISTORY_TTL - 1).drafts.length, 1);
  assert.equal(pruneHistory(state, now + HISTORY_TTL).drafts.length, 0);
  const same = mergeSuggestion(state, { events: [event()], clarification: null }, now + 1000);
  assert.equal(same.drafts[0].updatedAt, state.drafts[0].updatedAt);
  assert.equal(parseHistory(serializeHistory(same, now + 2000), now + 3000).drafts[0].updatedAt, state.drafts[0].updatedAt);
});

test('changed candidate only renews timestamp and updates existing card', () => {
  const state = mergeSuggestion(initial(), { events: [event('draft-2')], clarification: null }, now);
  const next = mergeSuggestion(state, { events: [{ ...event(), location: '大学' }], clarification: null }, now + 1000);
  assert.equal(next.messages.length, 2);
  assert.equal(next.drafts[0].updatedAt, new Date(now + 1000).toISOString());
  assert.equal(next.drafts[1].updatedAt, new Date(now).toISOString());
});

test('20 message cap does not evict an editing draft; images are never persisted', () => {
  const state = initial();
  state.messages.push(...Array.from({ length: 25 }, (_, i) => makeMessage('user', String(i), now + i, 'blob:test-image')));
  const pruned = pruneHistory(state, now + 30);
  assert.equal(pruned.messages.length, 20);
  assert.equal(pruned.drafts.length, 1);
  const raw = serializeHistory(pruned, now + 30);
  assert.equal(raw.includes('blob:'), false);
  assert.equal(raw.includes('imageUrl'), false);
  assert.equal(parseHistory(raw, now + 30).drafts[0].event.context_notes, event().context_notes);
});

test('more than 10 editing candidates evicts least recently updated', () => {
  let state = emptyHistory();
  for (let i = 0; i < 10; i++) state = mergeSuggestion(state, { events: [event(`d-${i}`)], clarification: null }, now + i);
  state = mergeSuggestion(state, { events: [{ ...event('d-0'), location: '更新' }], clarification: null }, now + 20);
  state = mergeSuggestion(state, { events: [event('d-10')], clarification: null }, now + 21);
  assert.equal(state.drafts.length, 10);
  assert(state.drafts.some(d => d.event.draft_id === 'd-0'));
  assert(!state.drafts.some(d => d.event.draft_id === 'd-1'));
});

test('a batch over 10 keeps the last candidates when timestamps tie', () => {
  const state = mergeSuggestion(emptyHistory(), { events: Array.from({ length: 12 }, (_, i) => event(`batch-${i}`)), clarification: null }, now);
  assert.equal(state.drafts.length, 10);
  assert(!state.drafts.some(d => d.event.draft_id === 'batch-0'));
  assert(state.drafts.some(d => d.event.draft_id === 'batch-11'));
});

test('completed and uncertain candidates cannot be overwritten by model responses', () => {
  let state = mergeSuggestion(initial(), { events: [event('draft-2')], clarification: null }, now);
  state = finishDraft(state, 'draft-1', 'approved', now + 1);
  state.drafts[1].registration = 'unknown';
  const result = mergeSuggestion(state, { events: [{ ...event(), location: '変更' }, { ...event('draft-2'), location: '変更' }], clarification: null }, now + 2);
  assert.equal(result.drafts[0].event.location, null);
  assert.equal(result.drafts[0].edit_state, 'completed');
  assert.equal(result.drafts[1].event.location, null);
});

test('clarification survives reload and cannot select completed/expired candidates', () => {
  const state = mergeSuggestion(initial(), { events: [event('draft-2')], clarification: null }, now);
  const waiting = mergeSuggestion(state, { events: [], clarification: { candidate_ids: ['draft-1', 'draft-2'], request: '15時にして' } }, now + 10);
  assert.deepEqual(waiting.drafts, state.drafts);
  assert.equal(parseHistory(serializeHistory(waiting, now + 10), now + 20).clarification?.request, '15時にして');
  const cancelled = finishDraft(waiting, 'draft-1', 'cancelled', now + 30);
  assert.deepEqual(cancelled.clarification?.candidateIds, ['draft-2']);
  assert.equal(pruneHistory(cancelled, now + HISTORY_TTL + 50).clarification, null);
});

test('partial success remains completed, saving on reload becomes uncertain', () => {
  const state = mergeSuggestion(initial(), { events: [event('draft-2')], clarification: null }, now);
  state.drafts[1].registration = 'saving';
  const result = finishDraft(state, 'draft-1', 'approved', now + 100);
  const loaded = parseHistory(serializeHistory(result, now + 100), now + 200);
  assert.equal(loaded.drafts[0].edit_state, 'completed');
  assert.equal(loaded.drafts[0].outcome, 'approved');
  assert.equal(loaded.drafts[1].registration, 'unknown');
});

test('malformed storage is rejected; users are isolated; unavailable storage is handled', () => {
  assert.throws(() => parseHistory('{}', now));
  assert.throws(() => parseHistory('{', now));
  assert.throws(() => parseHistory(JSON.stringify({ ...initial(), drafts: [{}] }), now));
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  } });
  const current = mergeSuggestion(emptyHistory(), { events: [event()], clarification: null });
  assert.equal(writeHistory(1, current), true);
  assert.equal(readHistory(1).history.drafts.length, 1);
  assert.equal(readHistory(2).history.drafts.length, 0);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('blocked'); } });
  assert.equal(writeHistory(1, current), false);
  assert(readHistory(1).warning);
  Reflect.deleteProperty(globalThis, 'localStorage');
});
