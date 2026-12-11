/**
 * POST a chat message and stream the reply (ported from Aceraa lib/streaming/chat-stream.ts, with
 * plain `fetch` instead of its API client). EventSource cannot POST, so this reads a streamed
 * body. Every event is validated against the shared contract; invalid ones are skipped.
 *
 * Throws ApiError before the stream starts (401, 403, 409 "reply still being written"…).
 * Abort `signal` to stop reading; the server also stops when the connection closes.
 */
import { parseChatEvent, type ChatEvent } from "@sto/shared/browser";
import { toApiError } from "@/lib/api/api-error";
import { SseParser } from "./sse-parser";

export interface SendMessageInput {
  conversationId: string;
  content: string;
  /** Set when the message answers a clarification card. */
  cardId?: string;
  /** The composer's model choice. */
  model?: "cloud" | "local";
}

export async function streamChatMessage(input: SendMessageInput, onEvent: (event: ChatEvent) => void, signal: AbortSignal): Promise<void> {
  const response = await fetch(`/api/chat/conversations/${input.conversationId}/messages`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify({ content: input.content, ...(input.cardId ? { cardId: input.cardId } : {}), ...(input.model ? { model: input.model } : {}) }),
    signal,
  }).catch((cause: unknown) => {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    throw toApiError(undefined, undefined);
  });

  if (!response.ok || !response.body) {
    const body: unknown = await response.json().catch(() => undefined);
    throw toApiError(response, body);
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const parser = new SseParser();
  const emit = (raw: { event: string; data: string }[]) => {
    for (const { event, data } of raw) {
      let json: unknown;
      try {
        json = JSON.parse(data);
      } catch {
        continue;
      }
      const parsed = parseChatEvent(event, json);
      if (parsed) onEvent(parsed);
      else if (process.env.NODE_ENV !== "production") console.warn(`[chat-stream] dropped event "${event}" that does not match the contract`, json);
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      emit(parser.push(value));
    }
    emit(parser.end());
  } finally {
    reader.releaseLock();
  }
}
