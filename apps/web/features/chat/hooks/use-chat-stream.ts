"use client";

/**
 * Sends a message and folds the SSE reply into a live turn (ported from Aceraa use-chat-stream.ts).
 * When the reply ends, the stored conversation is refetched and the live turn is dropped, so the
 * server stays the source of truth.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useReducer, useRef } from "react";
import { toast } from "sonner";
import type { ChatEvent } from "@sto/shared/browser";
import { ApiError, messageOf } from "@/lib/api/api-error";
import { streamChatMessage } from "@/lib/streaming/chat-stream";
import { useChatUi } from "@/stores/chat-ui.store";
import { boardKeys } from "@/features/brief/api/board.api";
import { chatKeys, stopReply } from "../api/chat.api";
import { emptyMessage, type DisplayMessage } from "../types";

/** The turn in flight: the user's message and the reply as it streams in. */
export interface LiveTurn {
  user: DisplayMessage;
  assistant: DisplayMessage;
  /** The step currently running, for the shimmer line. */
  activeStep: string | null;
}

type Action =
  | { type: "start"; content: string; cardId?: string }
  | { type: "event"; event: ChatEvent; now: number }
  | { type: "text"; text: string; now: number }
  | { type: "reasoning"; text: string }
  | { type: "fail"; message: string }
  | { type: "reset" };

interface State {
  turn: LiveTurn | null;
  startedAt: number;
}

function reducer(state: State, action: Action): State {
  if (action.type === "start") {
    const user = emptyMessage("live-user", "user", action.content, "complete");
    if (action.cardId) user.answersCardId = action.cardId;
    return { startedAt: Date.now(), turn: { user, assistant: emptyMessage("live-assistant", "assistant", "", "pending"), activeStep: null } };
  }
  if (action.type === "reset") return { ...state, turn: null };
  if (!state.turn) return state;
  const { turn } = state;
  const a = turn.assistant;
  const put = (assistant: DisplayMessage, activeStep = turn.activeStep): State => ({ ...state, turn: { ...turn, assistant, activeStep } });

  if (action.type === "fail") return put({ ...a, status: "error", errorMessage: action.message }, null);
  if (action.type === "text") {
    const thinkingMs = a.thinkingMs ?? action.now - state.startedAt;
    return put({ ...a, text: a.text + action.text, status: "streaming", thinkingMs }, null);
  }
  if (action.type === "reasoning") return put({ ...a, reasoning: a.reasoning + action.text, status: "streaming" });

  const { event } = action;
  switch (event.event) {
    case "message.start":
      return { ...state, turn: { ...turn, user: { ...turn.user, id: event.data.userMessageId }, assistant: { ...a, id: event.data.messageId, status: "streaming" } } };
    case "step":
      return put({ ...a, steps: [...a.steps, { label: event.data.label, tool: event.data.tool, status: "running" }] }, event.data.label);
    case "step.end": {
      let index = -1;
      a.steps.forEach((s, i) => { if (s.tool === event.data.tool && s.status === "running") index = i; });
      if (index < 0) return state;
      const steps = a.steps.map((s, i) => (i === index ? { ...s, status: event.data.ok ? ("done" as const) : ("error" as const) } : s));
      return put({ ...a, steps }, null);
    }
    case "chart":
      return put({ ...a, charts: [...a.charts, { chartId: event.data.chartId, spec: event.data.spec }] });
    case "table":
      return put({ ...a, tables: [...a.tables, event.data] });
    case "brief.update":
      return put({ ...a, briefs: [...a.briefs, event.data] });
    case "recommendation":
      return put({ ...a, recommendations: [...a.recommendations, event.data] });
    case "clarification":
      return put({ ...a, clarifications: [...a.clarifications, event.data] });
    case "import_mapping":
      return put({ ...a, importMappings: [...a.importMappings, { importId: event.data.importId, target: event.data.target }] });
    case "follow_ups":
      return put({ ...a, followUps: event.data.suggestions });
    case "message.end":
      return put({ ...a, status: event.data.status }, null);
    case "error":
      return put({ ...a, status: "error", errorMessage: event.data.message }, null);
    default:
      return state;
  }
}

export function useChatStream(conversationId: string, opts: { onUiEvent?: (event: ChatEvent) => void } = {}) {
  const queryClient = useQueryClient();
  const [state, dispatch] = useReducer(reducer, { turn: null, startedAt: 0 });
  const abortRef = useRef<AbortController | null>(null);
  const assistantIdRef = useRef<string | null>(null);
  const pendingText = useRef("");
  const pendingReasoning = useRef("");
  const streamError = useRef(false);
  const frame = useRef<number | null>(null);
  const onUiEvent = useRef(opts.onUiEvent);
  onUiEvent.current = opts.onUiEvent;

  // Deltas arrive many times a second; render them at most once per frame.
  const flush = useCallback(() => {
    frame.current = null;
    if (pendingReasoning.current) {
      dispatch({ type: "reasoning", text: pendingReasoning.current });
      pendingReasoning.current = "";
    }
    if (pendingText.current) {
      dispatch({ type: "text", text: pendingText.current, now: Date.now() });
      pendingText.current = "";
    }
  }, []);

  const handleEvent = useCallback(
    (event: ChatEvent) => {
      if (event.event === "text.delta" || event.event === "reasoning.delta") {
        if (event.event === "text.delta") pendingText.current += event.data.text;
        else pendingReasoning.current += event.data.text;
        frame.current ??= requestAnimationFrame(flush);
        return;
      }
      flush();
      if (event.event === "error" || (event.event === "message.end" && event.data.status === "error")) streamError.current = true;
      if (event.event === "message.start") {
        assistantIdRef.current = event.data.messageId;
        void queryClient.invalidateQueries({ queryKey: chatKeys.list() });
      }
      if (event.event === "chart" || event.event === "brief.update" || event.event === "recommendation") onUiEvent.current?.(event);
      if (event.event === "brief.update") void queryClient.invalidateQueries({ queryKey: boardKeys.all });
      dispatch({ type: "event", event, now: Date.now() });
    },
    [flush, queryClient],
  );

  const send = useCallback(
    async (content: string, cardId?: string) => {
      const text = content.trim();
      if (!text || abortRef.current) return false;
      const controller = new AbortController();
      abortRef.current = controller;
      assistantIdRef.current = null;
      streamError.current = false;
      dispatch({ type: "start", content: text, cardId });
      let accepted = false;
      try {
        await streamChatMessage({ conversationId, content: text, cardId, model: useChatUi.getState().model }, handleEvent, controller.signal);
        flush();
        accepted = !streamError.current;
      } catch (error) {
        flush();
        if (error instanceof DOMException && error.name === "AbortError") {
          // Stopped by the user; the server marks the reply "stopped".
        } else if (error instanceof ApiError && error.status === 409) {
          toast.info(error.message);
          dispatch({ type: "reset" });
        } else {
          dispatch({ type: "fail", message: messageOf(error) });
        }
      } finally {
        abortRef.current = null;
        // Replace the live turn with what the server stored (the title may have changed too).
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: chatKeys.detail(conversationId) }),
          queryClient.invalidateQueries({ queryKey: chatKeys.list() }),
        ]);
        dispatch({ type: "reset" });
      }
      return accepted;
    },
    [conversationId, flush, handleEvent, queryClient],
  );

  const stop = useCallback(async () => {
    const messageId = assistantIdRef.current;
    if (messageId) await stopReply(conversationId, messageId).catch(() => undefined);
    abortRef.current?.abort();
  }, [conversationId]);

  // Leaving the conversation closes the stream; the server notices and stops generating.
  useEffect(
    () => () => {
      abortRef.current?.abort();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  return {
    turn: state.turn,
    isStreaming: state.turn !== null && (state.turn.assistant.status === "pending" || state.turn.assistant.status === "streaming"),
    send,
    stop,
  };
}
