import { queryOptions } from "@tanstack/react-query";
import type { MessagePart } from "@sto/shared/browser";
import { apiFetch } from "@/lib/api/api-error";

export interface ConversationSummary {
  id: string;
  title: string | null;
  disruptionId: string | null;
  employeeId: string;
  createdAt: string;
  updatedAt: string;
  streaming: boolean;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  parts: MessagePart[];
  status: "complete" | "streaming" | "stopped" | "error";
  model: string | null;
  createdAt: string;
}

export interface ConversationDetail extends ConversationSummary {
  messages: ChatMessage[];
}

export interface ChatArtifact {
  id: string;
  kind: string;
  data: unknown;
  createdAt: string;
}

export interface ChatModelChoice {
  id: "cloud" | "local";
  label: string;
}

export interface ChatConfig {
  modelLabel: string;
  offline: boolean;
  models: ChatModelChoice[];
}

export const chatKeys = {
  all: ["chat"] as const,
  list: () => [...chatKeys.all, "list"] as const,
  detail: (id: string) => [...chatKeys.all, "detail", id] as const,
  artifact: (id: string) => [...chatKeys.all, "artifact", id] as const,
  config: () => [...chatKeys.all, "config"] as const,
};

export const chatQueries = {
  list: () => queryOptions({ queryKey: chatKeys.list(), queryFn: () => apiFetch<ConversationSummary[]>("/api/chat/conversations"), refetchInterval: 10_000 }),
  detail: (id: string) =>
    queryOptions({
      queryKey: chatKeys.detail(id),
      queryFn: () => apiFetch<ConversationDetail>(`/api/chat/conversations/${id}`),
    }),
  /** Chart and table data is immutable once stored. */
  artifact: (id: string) => queryOptions({ queryKey: chatKeys.artifact(id), queryFn: () => apiFetch<ChatArtifact>(`/api/chat/artifacts/${id}`), staleTime: Infinity }),
  config: () => queryOptions({ queryKey: chatKeys.config(), queryFn: () => apiFetch<ChatConfig>("/api/chat/config"), staleTime: 5 * 60_000 }),
};

export function createConversation(body: { title?: string; disruptionId?: string } = {}) {
  return apiFetch<ConversationSummary>("/api/chat/conversations", { method: "POST", json: body });
}

export function stopReply(conversationId: string, messageId: string) {
  return apiFetch<{ stopping: boolean }>(`/api/chat/conversations/${conversationId}/messages/${messageId}/stop`, { method: "POST" });
}

export function saveFeedback(conversationId: string, messageId: string, value: "up" | "down") {
  return apiFetch<{ saved: true }>(`/api/chat/conversations/${conversationId}/messages/${messageId}/feedback`, { method: "POST", json: { value } });
}
