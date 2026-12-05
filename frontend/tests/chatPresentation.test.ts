import { test } from 'node:test';
import assert from 'node:assert/strict';
import { presentHistory } from '../src/utils/chatPresentation.ts';
import { emptyHistory, mergeSuggestion, finishDraft } from '../src/utils/chatHistory.ts';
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
