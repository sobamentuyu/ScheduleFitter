import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasPendingConflicts, mergePresentedMessages, presentHistory } from '../src/utils/chatPresentation.ts';
import { completeApproval, emptyHistory, findDroppedDraftIds, mergeSuggestion, finishDraft, makeMessage } from '../src/utils/chatHistory.ts';
import { applyConflictResolution, buildConflictQueue } from '../src/utils/conflictResolution.ts';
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

test('hasPendingConflicts detects existing, peer, and retained conflicts and clears when resolved', () => {
  const nonOverlapping = mergeSuggestion(
    emptyHistory(),
    {
      events: [
        event('a'),
        { ...event('b'), start_at: '2026-12-10T12:00:00+09:00', end_at: '2026-12-10T13:00:00+09:00' },
      ],
    },
    now,
  );
  assert.equal(hasPendingConflicts(nonOverlapping), false);

  const existingConflict = mergeSuggestion(
    emptyHistory(),
    {
      events: [
        {
          ...event('a'),
          status: 'needs_clarification',
          conflicts: [
            {
              id: 1,
              title: '学校',
              start_at: '2026-12-10T00:00:00+09:00',
              end_at: '2026-12-11T00:00:00+09:00',
              all_day: true,
              location: null,
            },
          ],
        },
      ],
    },
    now,
  );
  assert.equal(hasPendingConflicts(existingConflict), true);
  assert.equal(hasPendingConflicts({ ...existingConflict, messages: [] }), true); // retained-drafts card
  assert.equal(hasPendingConflicts(finishDraft(existingConflict, 'a', 'approved', now + 1)), false);
  assert.equal(hasPendingConflicts(finishDraft(existingConflict, 'a', 'cancelled', now + 1)), false);

  // initial() puts 'a' and 'b' at identical 10:00-11:00 times => peer conflict.
  const peerConflict = initial();
  assert.equal(hasPendingConflicts(peerConflict), true);
  assert.equal(hasPendingConflicts(finishDraft(peerConflict, 'a', 'cancelled', now + 1)), false);

  // Drafts with missing_fields are not conflict-locked so users can supply missing details via chat.
  const missingDate = mergeSuggestion(
    emptyHistory(),
    {
      events: [
        {
          ...event('a'),
          start_at: null,
          end_at: null,
          missing_fields: ['date'],
          status: 'needs_clarification',
        },
      ],
    },
    now,
  );
  assert.equal(hasPendingConflicts(missingDate), false);
});

test('conflict-dropped drafts are marked cancelled on approve while manually unchecked drafts stay editing', () => {
  // Case 1: A and B overlap; keep A, drop B, then approve A => B does not resurrect.
  const peerHistory = initial();
  const initialEvents = presentHistory(peerHistory)[0].suggestion.events;
  const [pair] = buildConflictQueue(initialEvents);
  const resolved = applyConflictResolution({
    workingEvents: initialEvents,
    knownExistings: {},
    existingOverrides: {},
    deletedIds: [],
    pair,
    keptSide: 'new',
    action: 'delete',
    draft: null,
  });
  assert.equal(resolved.ok, true);
  if (!resolved.ok) return;

  const dropped = findDroppedDraftIds(initialEvents, resolved.workingEvents);
  assert.deepEqual(dropped, ['b']);

  const afterApprove = completeApproval(peerHistory, ['a'], dropped, now + 1);
  assert.equal(afterApprove.drafts.find((d) => d.event.draft_id === 'a')?.outcome, 'approved');
  assert.equal(afterApprove.drafts.find((d) => d.event.draft_id === 'b')?.edit_state, 'completed');
  assert.equal(afterApprove.drafts.find((d) => d.event.draft_id === 'b')?.outcome, 'cancelled');
  assert.equal(presentHistory(afterApprove)[0].confirmationState, 'approved');
  assert.equal(hasPendingConflicts(afterApprove), false);

  // Case 2: A and B overlap alongside C (non-overlapping). Drop B, uncheck C, approve A => B is cancelled, C stays editing.
  const eventC = { ...event('c'), start_at: '2026-12-10T14:00:00+09:00', end_at: '2026-12-10T15:00:00+09:00' };
  const mixedHistory = mergeSuggestion(emptyHistory(), { events: [event('a'), event('b'), eventC] }, now);
  const mixedEvents = presentHistory(mixedHistory)[0].suggestion.events;
  const [mixedPair] = buildConflictQueue(mixedEvents);
  const mixedResolved = applyConflictResolution({
    workingEvents: mixedEvents,
    knownExistings: {},
    existingOverrides: {},
    deletedIds: [],
    pair: mixedPair,
    keptSide: 'new',
    action: 'delete',
    draft: null,
  });
  assert.equal(mixedResolved.ok, true);
  if (!mixedResolved.ok) return;

  const mixedDropped = findDroppedDraftIds(mixedEvents, mixedResolved.workingEvents);
  assert.deepEqual(mixedDropped, ['b']);

  const afterPartial = completeApproval(mixedHistory, ['a'], mixedDropped, now + 1);
  const pendingCard = presentHistory(afterPartial).find((m) => m.confirmationState === 'pending');
  assert.deepEqual(pendingCard?.suggestion.events.map((e) => e.draft_id), ['c']);
  assert.equal(hasPendingConflicts(afterPartial), false);
});
