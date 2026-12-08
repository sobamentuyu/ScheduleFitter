import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergePresentedMessages, presentHistory } from '../src/utils/chatPresentation.ts';
import { emptyHistory, mergeSuggestion, finishDraft, makeMessage } from '../src/utils/chatHistory.ts';
import type { ScheduleSuggestionEvent } from '../src/types/scheduleSuggestion.ts';

const now = Date.parse('2026-12-01T10:00:00Z');
const event = (id: string): ScheduleSuggestionEvent => ({ draft_id: id, context_notes: '', title: id,
  description: null, location: null, category: null, start_at: '2026-12-10T10:00:00+09:00',
  end_at: '2026-12-10T11:00:00+09:00', all_day: false, missing_fields: [], status: 'ready', conflicts: null });
const initial = () => mergeSuggestion(emptyHistory(), { events: [event('a'), event('b')] }, now);

test('main card contract preserves unselected drafts after partial approval', () => {
  const history = finishDraft(initial(), 'a', 'approved', now + 1);
  const messages = presentHistory(history);
  assert.deepEqual(messages.find(m => m.confirmationState === 'pending')?.suggestion.events.map(e => e.draft_id), ['b']);
  assert.equal(messages.length, 1); // No extra completed card is inserted.
});
test('latest candidate data and hidden drafts reach the unchanged main card', () => {
  const history = mergeSuggestion(initial(), { events: [{ ...event('a'), location: '大学' }] }, now + 1);
  assert.equal(presentHistory(history)[0].suggestion.events[0].location, '大学');
  history.messages = [];
  assert.equal(presentHistory(history)[0].suggestion.events.length, 2);
});
test('completion and cancellation use the existing card states without adding messages', () => {
  let history = finishDraft(initial(), 'a', 'approved', now + 1);
  history = finishDraft(history, 'b', 'approved', now + 2);
  assert.equal(presentHistory(history).length, 1);
  assert.equal(presentHistory(history)[0].confirmationState, 'approved');
  let cancelled = finishDraft(initial(), 'a', 'cancelled', now + 1);
  cancelled = finishDraft(cancelled, 'b', 'cancelled', now + 2);
  assert.equal(presentHistory(cancelled).length, 1);
  assert.equal(presentHistory(cancelled)[0].confirmationState, 'cancelled');
});

test('transient errors and failed sends merge chronologically while keeping retained drafts last', () => {
  const history = mergeSuggestion(
    { ...emptyHistory(), messages: [makeMessage('user', '成功した入力', now + 2000)] },
    { events: [event('a')] },
    now + 2000,
  );
  const transient = [
    makeMessage('user', '失敗した入力', now + 1000),
    makeMessage('assistant', '通信エラー', now + 1500),
  ];
  const merged = mergePresentedMessages(presentHistory(history), transient);
  assert.deepEqual(merged.map((m) => m.text), ['失敗した入力', '通信エラー', '成功した入力', '予定として読み取りました']);

  const withRetained = { ...history, messages: [makeMessage('user', '最新メッセージ', now + 3000)] };
  const mergedWithRetained = mergePresentedMessages(presentHistory(withRetained), transient);
  assert.equal(mergedWithRetained[mergedWithRetained.length - 1].id, 'retained-drafts');
  assert.deepEqual(mergedWithRetained.slice(0, -1).map((m) => m.text), ['失敗した入力', '通信エラー', '最新メッセージ']);
});
