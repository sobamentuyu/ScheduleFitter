import type { ScheduleSuggestionEvent } from './scheduleSuggestion.ts';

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
  updatedAt: string;
};
export type ChatHistory = {
  version: 1;
  messages: ChatMessage[];
  drafts: Draft[];
};
