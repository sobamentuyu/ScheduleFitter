import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyHistory, finishDraft, HISTORY_TTL, historyKey, makeMessage, mergeSuggestion, parseHistory, pruneHistory, serializeHistory, summarizeSuggestionUpdate, readHistory, writeHistory } from '../src/utils/chatHistory.ts';
import type { ScheduleSuggestionEvent } from '../src/types/scheduleSuggestion.ts';

const now = Date.parse('2026-10-24T10:00:00Z');
function event(id = 'draft-1'): ScheduleSuggestionEvent {
  return { draft_id: id, context_notes: '15時から2時間、日付未定', title: '会議', description: null, location: null, category: null,
    start_at: null, end_at: null, all_day: false, missing_fields: ['date'], status: 'needs_clarification', conflicts: null };
}
const initial = () => mergeSuggestion(emptyHistory(), { events: [event()] }, now);

test('48h expires at boundary; unchanged response/read/save do not renew', () => {
  const state = initial();
  assert.equal(pruneHistory(state, now + HISTORY_TTL - 1), state);
  assert.equal(pruneHistory(state, now + HISTORY_TTL - 1).drafts.length, 1);
  assert.equal(pruneHistory(state, now + HISTORY_TTL).drafts.length, 0);
  const same = mergeSuggestion(state, { events: [event()] }, now + 1000);
  assert.equal(same.drafts[0].updatedAt, state.drafts[0].updatedAt);
  assert.equal(parseHistory(serializeHistory(same, now + 2000), now + 3000).drafts[0].updatedAt, state.drafts[0].updatedAt);
});

test('changed candidate only renews timestamp and moves updated card to the bottom', () => {
  const state = mergeSuggestion(initial(), { events: [event('draft-2')] }, now);
  const withUser = { ...state, messages: [...state.messages, makeMessage('user', '場所を大学に', now + 500)] };
  const next = mergeSuggestion(withUser, { events: [{ ...event(), location: '大学' }] }, now + 1000);
  assert.equal(next.messages.length, 3);
  assert.deepEqual(next.messages[2].draftIds, ['draft-1']);
  assert.equal(next.messages[2].createdAt, new Date(now + 1000).toISOString());
  assert.equal(next.drafts[0].updatedAt, new Date(now + 1000).toISOString());
  assert.equal(next.drafts[1].updatedAt, new Date(now).toISOString());
});

test('summarizeSuggestionUpdate detects changed drafts and unchanged responses', () => {
  const state = mergeSuggestion(initial(), { events: [{ ...event('draft-2'), title: '歯医者' }] }, now);
  assert.deepEqual(summarizeSuggestionUpdate(state, { events: [] }), { updatedDraftIds: [], unchangedOnly: false });
  assert.deepEqual(summarizeSuggestionUpdate(state, { events: [event('draft-3')] }), { updatedDraftIds: [], unchangedOnly: false });
  assert.deepEqual(
    summarizeSuggestionUpdate(state, { events: [{ ...event(), location: '大学' }] }),
    { updatedDraftIds: ['draft-1'], unchangedOnly: false },
  );
  assert.deepEqual(
    summarizeSuggestionUpdate(state, {
      events: [{ ...event(), location: '大学' }, { ...event('draft-2'), title: '歯医者', location: '新宿' }],
    }),
    { updatedDraftIds: ['draft-1', 'draft-2'], unchangedOnly: false },
  );
  assert.deepEqual(
    summarizeSuggestionUpdate(state, { events: [event()] }),
    { updatedDraftIds: [], unchangedOnly: true },
  );
  const completed = finishDraft(state, 'draft-1', 'approved', now + 1);
  assert.deepEqual(
    summarizeSuggestionUpdate(completed, { events: [{ ...event(), location: '変更' }] }),
    { updatedDraftIds: [], unchangedOnly: true },
  );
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
  const restored = parseHistory(raw, now + 30);
  assert.equal(restored.drafts[0].event.context_notes, event().context_notes);
  assert.equal(restored.messages.every(m => m.hasImage === true), true);
});

test('more than 10 editing candidates evicts least recently updated', () => {
  let state = emptyHistory();
  for (let i = 0; i < 10; i++) state = mergeSuggestion(state, { events: [event(`d-${i}`)] }, now + i);
  state = mergeSuggestion(state, { events: [{ ...event('d-0'), location: '更新' }] }, now + 20);
  state = mergeSuggestion(state, { events: [event('d-10')] }, now + 21);
  assert.equal(state.drafts.length, 10);
  assert(state.drafts.some(d => d.event.draft_id === 'd-0'));
  assert(!state.drafts.some(d => d.event.draft_id === 'd-1'));
});

test('a batch over 10 keeps the last candidates when timestamps tie', () => {
  const state = mergeSuggestion(emptyHistory(), { events: Array.from({ length: 12 }, (_, i) => event(`batch-${i}`)) }, now);
  assert.equal(state.drafts.length, 10);
  assert(!state.drafts.some(d => d.event.draft_id === 'batch-0'));
  assert(state.drafts.some(d => d.event.draft_id === 'batch-11'));
});

test('completed candidates cannot be overwritten by model responses', () => {
  let state = mergeSuggestion(initial(), { events: [event('draft-2')] }, now);
  state = finishDraft(state, 'draft-1', 'approved', now + 1);
  const result = mergeSuggestion(state, { events: [{ ...event(), location: '変更' }, { ...event('draft-2'), location: '変更' }] }, now + 2);
  assert.equal(result.drafts[0].event.location, null);
  assert.equal(result.drafts[0].edit_state, 'completed');
  assert.equal(result.drafts[1].event.location, '変更');
});

test('legacy clarification is discarded without losing messages or drafts', () => {
  const state = initial();
  const legacy = { ...state, clarification: { candidateIds: ['draft-1'], request: '15時にして', updatedAt: new Date(now).toISOString() } };
  const restored = parseHistory(JSON.stringify(legacy), now);
  assert.deepEqual(restored, JSON.parse(serializeHistory(state, now)));
  assert.equal('clarification' in JSON.parse(serializeHistory(restored, now)), false);
});

test('legacy registration state is discarded while completed and editing drafts survive', () => {
  const state = mergeSuggestion(initial(), { events: [event('draft-2')] }, now);
  const result = finishDraft(state, 'draft-1', 'approved', now + 100);
  const legacy = JSON.parse(serializeHistory(result, now + 100));
  legacy.drafts[1].registration = 'unknown';
  legacy.pendingApproval = { draftIds: ['draft-2'], creates: [], updates: [], deletes: [] };
  const loaded = parseHistory(JSON.stringify(legacy), now + 200);
  assert.equal(loaded.drafts[0].edit_state, 'completed');
  assert.equal(loaded.drafts[0].outcome, 'approved');
  assert.equal(loaded.drafts[1].edit_state, 'editing');
  assert.equal('registration' in loaded.drafts[1], false);
  assert.equal('pendingApproval' in loaded, false);
});

test('malformed storage is rejected; users are isolated; unavailable storage is handled', () => {
  assert.throws(() => parseHistory('{}', now));
  assert.throws(() => parseHistory('{', now));
  assert.throws(() => parseHistory(JSON.stringify({ ...initial(), drafts: [{}] }), now));
  const invalidHasImage = JSON.parse(serializeHistory(initial(), now));
  invalidHasImage.messages[0].hasImage = 'yes';
  assert.throws(() => parseHistory(JSON.stringify(invalidHasImage), now));
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  } });
  const current = mergeSuggestion(emptyHistory(), { events: [event()] });
  assert.equal(writeHistory(1, current), true);
  assert.equal(readHistory(1).history.drafts.length, 1);
  assert.equal(readHistory(2).history.drafts.length, 0);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('blocked'); } });
  assert.equal(writeHistory(1, current), false);
  assert(readHistory(1).warning);
  Reflect.deleteProperty(globalThis, 'localStorage');
});

test('readHistory writes back pruned state on expiry without touching fresh or malformed storage', () => {
  const data = new Map<string, string>();
  let writes = 0;
  let throwOnSet = false;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        writes += 1;
        if (throwOnSet) throw new Error('quota');
        data.set(key, value);
      },
    },
  });

  try {
    const key = historyKey(1);
    const mixed = mergeSuggestion(
      { ...emptyHistory(), messages: [makeMessage('user', '古い発言', now)] },
      { events: [event('fresh-1')] },
      now + 10_000,
    );
    assert.equal(writeHistory(1, mixed, now + 10_000), true);
    writes = 0;

    // Before expiry: readHistory does not write back unnecessarily.
    const freshRead = readHistory(1, now + HISTORY_TTL - 1);
    assert.equal(freshRead.warning, '');
    assert.equal(freshRead.history.messages.length, 2);
    assert.equal(writes, 0);

    // Partial expiry: old user message is pruned and written back once; fresh draft survives with unchanged updatedAt.
    const partialRead = readHistory(1, now + HISTORY_TTL);
    assert.equal(partialRead.warning, '');
    assert.equal(partialRead.history.messages.length, 1);
    assert.equal(partialRead.history.drafts.length, 1);
    assert.equal(partialRead.history.drafts[0].updatedAt, new Date(now + 10_000).toISOString());
    assert.equal(writes, 1);
    assert.equal(data.get(key)?.includes('古い発言'), false);

    // Idempotent on immediate second read (e.g. StrictMode double-init).
    readHistory(1, now + HISTORY_TTL);
    assert.equal(writes, 1);

    // Full expiry: expired records are physically removed from localStorage.
    const expiredRead = readHistory(1, now + 10_000 + HISTORY_TTL);
    assert.equal(expiredRead.warning, '');
    assert.equal(expiredRead.history.messages.length, 0);
    assert.equal(expiredRead.history.drafts.length, 0);
    assert.equal(writes, 2);
    assert.equal(data.get(key), JSON.stringify(emptyHistory()));

    // Write failure during startup cleanup still returns pruned history with warning.
    assert.equal(writeHistory(1, mixed, now + 10_000), true);
    writes = 0;
    throwOnSet = true;
    const failedWriteRead = readHistory(1, now + HISTORY_TTL);
    assert.equal(failedWriteRead.history.drafts.length, 1);
    assert(failedWriteRead.warning);
    assert.equal(writes, 1);

    // Malformed storage is never overwritten.
    throwOnSet = false;
    writes = 0;
    data.set(key, '{broken');
    const brokenRead = readHistory(1, now + HISTORY_TTL);
    assert(brokenRead.warning);
    assert.equal(writes, 0);
    assert.equal(data.get(key), '{broken');
  } finally {
    Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
