import type { ChatHistory, ChatMessage, ConfirmationState, Draft } from '../types/chat.ts';
import type { ScheduleSuggestion } from '../types/scheduleSuggestion.ts';

export type PresentedMessage = ChatMessage & {
  suggestion: ScheduleSuggestion;
  confirmationState: ConfirmationState;
  errorMessage?: string;
};

// Adapt the persisted model to main's existing card contract without changing its UI.
export function presentHistory(history: ChatHistory, busy = false): PresentedMessage[] {
  const card = (message: ChatMessage, drafts: Draft[], suffix = ''): PresentedMessage => ({
    ...message, id: message.id + suffix, draftIds: drafts.map(d => d.event.draft_id),
    suggestion: { events: drafts.map(d => d.event), clarification: null },
    confirmationState: drafts.every(d => d.outcome === 'approved') ? 'approved'
      : drafts.every(d => d.outcome === 'cancelled') ? 'cancelled'
      : busy || drafts.some(d => ['saving', 'unknown'].includes(d.registration)) ? 'saving'
      : drafts.some(d => d.registration === 'failed') ? 'failed' : 'pending',
  });
  const messages = history.messages.flatMap((message): PresentedMessage[] => {
    if (message.type === 'text') return [{ ...message, suggestion: { events: [], clarification: null }, confirmationState: 'pending' }];
    const drafts = history.drafts.filter(d => message.draftIds.includes(d.event.draft_id));
    if (!drafts.length) return [{ ...message, type: 'text', text: 'この予定候補は期限または保存件数の上限により削除されました。', suggestion: { events: [], clarification: null }, confirmationState: 'cancelled' }];
    return [drafts.filter(d => d.edit_state === 'editing'), drafts.filter(d => d.outcome === 'approved'), drafts.filter(d => d.outcome === 'cancelled')]
      .flatMap((group, i) => group.length ? [card(message, group, i ? `-${i}` : '')] : []);
  });
  const shown = new Set(history.messages.flatMap(m => m.draftIds));
  const hidden = history.drafts.filter(d => d.edit_state === 'editing' && !shown.has(d.event.draft_id));
  if (hidden.length) messages.push(card({ id: 'retained-drafts', type: 'schedule_confirmation', role: 'assistant', text: '',
    createdAt: hidden[0].updatedAt, updatedAt: hidden[0].updatedAt, draftIds: [] }, hidden));
  return messages;
}
