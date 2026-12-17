import type { ChatHistory, ChatMessage, ConfirmationState, Draft } from '../types/chat.ts';
import type { ScheduleSuggestion } from '../types/scheduleSuggestion.ts';
import { buildConflictQueue } from './conflictResolution.ts';

export type PresentedMessage = ChatMessage & {
  suggestion: ScheduleSuggestion;
  confirmationState: ConfirmationState;
  errorMessage?: string;
  statusNotice?: string;
};

// Keep one card per response. Only unfinished candidates remain actionable.
export function presentHistory(history: ChatHistory): PresentedMessage[] {
  const card = (message: ChatMessage, drafts: Draft[]): PresentedMessage => {
    const editing = drafts.filter(d => d.edit_state === 'editing');
    const visible = editing.length ? editing : drafts;
    return { ...message, draftIds: visible.map(d => d.event.draft_id),
      suggestion: { events: visible.map(d => d.event) },
      confirmationState: editing.length ? 'pending' : drafts.some(d => d.outcome === 'approved') ? 'approved' : 'cancelled' };
  };
  const messages = history.messages.flatMap((message): PresentedMessage[] => {
    if (message.type === 'text') return [{ ...message, suggestion: { events: [] }, confirmationState: 'pending' }];
    const drafts = history.drafts.filter(d => message.draftIds.includes(d.event.draft_id));
    return drafts.length ? [card(message, drafts)] : [];
  });
  // Editing candidates outlive their surrounding display history.
  const shown = new Set(history.messages.flatMap(m => m.draftIds));
  const hidden = history.drafts.filter(d => d.edit_state === 'editing' && !shown.has(d.event.draft_id));
  if (hidden.length) messages.push(card({ id: 'retained-drafts', type: 'schedule_confirmation', role: 'assistant', text: '',
    createdAt: hidden[0].updatedAt, updatedAt: hidden[0].updatedAt, draftIds: [] }, hidden));
  return messages;
}

// Merge in-memory transient messages (sending / failed sends / temporary errors) in chronological order without persisting them.
export function mergePresentedMessages(
  presented: PresentedMessage[],
  transient: ChatMessage[],
): PresentedMessage[] {
  if (!transient.length) return presented;
  const retained = presented.filter((m) => m.id === 'retained-drafts');
  const timeline = [
    ...presented.filter((m) => m.id !== 'retained-drafts'),
    ...transient.map((message): PresentedMessage => ({
      ...message,
      suggestion: { events: [] },
      confirmationState: 'pending',
    })),
  ].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return [...timeline, ...retained];
}

// Lock chat input while any pending confirmation card has unresolved existing or peer conflicts.
export function hasPendingConflicts(history: ChatHistory): boolean {
  return presentHistory(history).some(
    (message) =>
      message.type === 'schedule_confirmation' &&
      message.confirmationState === 'pending' &&
      buildConflictQueue(message.suggestion.events).length > 0,
  );
}
