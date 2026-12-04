import type { ScheduleSuggestionEvent } from './scheduleSuggestion.ts';
import type { ExistingEventUpdate } from './scheduleSuggestion.ts';
import type { CreateEventPayload } from './event.ts';

export type ChatRole = "user" | "assistant";

export type ConfirmationState =
  | "pending"
  | "saving"
  | "approved"
  | "cancelled"
  | "failed";

export type ChatMessage = {
  id: string;
  type: "text" | "schedule_confirmation";
  role: ChatRole;
  text: string;
  createdAt: string;
  updatedAt: string;
  draftIds: string[];
  imageUrl?: string;
};

export type Draft = {
  event: ScheduleSuggestionEvent;
  edit_state: 'editing' | 'completed';
  outcome: 'approved' | 'cancelled' | null;
  registration: 'idle' | 'saving' | 'failed' | 'unknown';
  updatedAt: string;
};
export type PendingClarification = {
  request: string;
  candidateIds: string[];
  updatedAt: string;
};
export type ChatHistory = {
  version: 1;
  messages: ChatMessage[];
  drafts: Draft[];
  clarification: PendingClarification | null;
  pendingApproval?: {
    draftIds: string[];
    creates: CreateEventPayload[];
    updates: ExistingEventUpdate[];
    deletes: number[];
  };
};
