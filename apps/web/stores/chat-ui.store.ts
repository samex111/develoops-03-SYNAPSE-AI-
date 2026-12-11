"use client";

import { create } from "zustand";

export const HOME_DRAFT_KEY = "home";

export interface PendingMessage {
  content: string;
  attachmentIds: string[];
}

/** Chat UI state only: composer drafts per conversation and the first message of a new chat. */
interface ChatUiStore {
  drafts: Record<string, string>;
  pending: Record<string, PendingMessage>;
  /** The model picked in the composer; every message is sent to it. */
  model: "cloud" | "local";
  setModel: (model: "cloud" | "local") => void;
  setDraft: (key: string, text: string) => void;
  queuePendingMessage: (conversationId: string, message: PendingMessage) => void;
  takePendingMessage: (conversationId: string) => PendingMessage | null;
}

export const useChatUi = create<ChatUiStore>()((set, get) => ({
  drafts: {},
  pending: {},
  model: "cloud",
  setModel: model => set({ model }),
  setDraft: (key, text) => set(s => ({ drafts: { ...s.drafts, [key]: text } })),
  queuePendingMessage: (id, message) => set(s => ({ pending: { ...s.pending, [id]: message } })),
  takePendingMessage: id => {
    const message = get().pending[id] ?? null;
    if (message) set(s => {
      const { [id]: _, ...rest } = s.pending;
      return { pending: rest };
    });
    return message;
  },
}));
