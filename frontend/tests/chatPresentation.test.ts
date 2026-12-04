import { test } from 'node:test';
import assert from 'node:assert/strict';
import { presentHistory } from '../src/utils/chatPresentation.ts';
import { emptyHistory, mergeSuggestion, finishDraft, serializeHistory, parseHistory } from '../src/utils/chatHistory.ts';
import type { ScheduleSuggestionEvent } from '../src/types/scheduleSuggestion.ts';

const now = Date.parse('2026-12-01T10:00:00Z');
const event = (id: string): ScheduleSuggestionEvent => ({ draft_id: id, context_notes: '', title: id,
  description: null, location: null, category: null, start_at: '2026-12-10T10:00:00+09:00',
  end_at: '2026-12-10T11:00:00+09:00', all_day: false, missing_fields: [], status: 'ready', conflicts: null });
const initial = () => mergeSuggestion(emptyHistory(), { events: [event('a'), event('b')], clarification: null }, now);

test('main card contract preserves unselected drafts after partial approval', () => {
  const history = finishDraft(initial(), 'a', 'approved', now + 1);
  const messages = presentHistory(history);
  assert.deepEqual(messages.find(m => m.confirmationState === 'pending')?.suggestion.events.map(e => e.draft_id), ['b']);
  assert.deepEqual(messages.find(m => m.confirmationState === 'approved')?.draftIds, ['a']);
});
test('latest candidate data and hidden drafts reach the unchanged main card', () => {
  const history = mergeSuggestion(initial(), { events: [{ ...event('a'), location: '大学' }], clarification: null }, now + 1);
  assert.equal(presentHistory(history)[0].suggestion.events[0].location, '大学');
  history.messages = [];
  assert.equal(presentHistory(history)[0].suggestion.events.length, 2);
});
test('uncertain approval restores exact request and uses the existing failed-card retry', () => {
  const history = initial();
  history.drafts[0].registration = 'saving';
  history.pendingApproval = { draftIds: ['a'], creates: [{ ...event('a'), start_at: event('a').start_at!, end_at: event('a').end_at!, client_request_id: 'a' }],
    updates: [{ id: 5, start_at: '2026-12-10T12:00:00+09:00', end_at: '2026-12-10T13:00:00+09:00', all_day: false }], deletes: [6] };
  const loaded = parseHistory(serializeHistory(history, now + 1), now + 2);
  assert.deepEqual(loaded.pendingApproval, history.pendingApproval);
  assert.equal(loaded.drafts[0].registration, 'unknown');
  assert.equal(presentHistory(loaded)[0].confirmationState, 'failed');
  assert.match(presentHistory(loaded)[0].errorMessage!, /前回の登録内容全体/);
  const malformed = JSON.parse(serializeHistory(history, now + 1));
  malformed.pendingApproval.creates[0].client_request_id = 'wrong';
  assert.throws(() => parseHistory(JSON.stringify(malformed), now + 2));
});
