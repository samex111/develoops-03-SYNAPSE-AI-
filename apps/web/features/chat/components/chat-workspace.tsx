"use client";

/**
 * One conversation: header, messages (stored + the live turn), follow-up chips and the composer.
 * Ported from Aceraa chat-workspace.tsx; the side panel is our brief (opened through URL params).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownIcon, InfoIcon, LayersIcon, ShareIcon, ZapIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import type { ChatEvent } from "@sto/shared/browser";
import { ErrorState } from "@/components/feedback/states";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip } from "@/components/ui/tooltip";
import { useBriefParams } from "@/features/brief/use-brief-params";
import { attachToMessage } from "@/features/import/api/import.api";
import { messageOf } from "@/lib/api/api-error";
import { cn } from "@/lib/utils/cn";
import { useChatUi } from "@/stores/chat-ui.store";
import { chatKeys, chatQueries, saveFeedback } from "../api/chat.api";
import { useChatStream } from "../hooks/use-chat-stream";
import { useStickToBottom } from "../hooks/use-stick-to-bottom";
import { toDisplayMessage } from "../lib/to-display-message";
import type { DisplayMessage } from "../types";
import { AssistantMessage, EventMessage, FollowUps, UserMessage, type OpenBriefTarget } from "./chat-message";
import { ChatComposer } from "./chat-composer";
import type { StoredTimeline } from "./tool-chart";

const PILL = "inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-2.5 text-[13px] font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring";

export function ChatWorkspace({ conversationId }: { conversationId: string }) {
  const queryClient = useQueryClient();
  const { brief, set } = useBriefParams();
  const config = useQuery(chatQueries.config());

  const openBrief = useCallback(
    (target: OpenBriefTarget) => {
      set({ brief: target.disruptionId ?? "board", tab: target.tab && target.tab !== "overview" ? target.tab : null, location: target.locationId ?? null, product: target.productId ?? null });
    },
    [set],
  );

  // Read by the polling interval, which is set up before the stream hook.
  const liveStreamingRef = useRef(false);
  const conversation = useQuery({
    ...chatQueries.detail(conversationId),
    // A reply this tab is not receiving (an event run, another tab, a reload mid-reply): poll.
    refetchInterval: q => {
      const d = q.state.data;
      if (d?.messages.some(m => m.status === "streaming") && !liveStreamingRef.current) return 2_000;
      // A disruption chat opened a moment before its event run wrote the first message.
      if (d && d.disruptionId && d.messages.length === 0 && q.state.dataUpdateCount < 15) return 2_000;
      // A disruption chat is shared and agent-driven (event runs add messages on their own): keep it fresh.
      if (d?.disruptionId && !liveStreamingRef.current) return 5_000;
      return false;
    },
  });
  const disruptionId = conversation.data?.disruptionId ?? null;

  const onUiEvent = useCallback(
    (event: ChatEvent) => {
      if (event.event === "brief.update") openBrief({ disruptionId: event.data.disruptionId, tab: event.data.view });
      if (event.event === "recommendation") openBrief({ disruptionId, tab: "plans" });
      if (event.event === "chart") {
        void queryClient
          .fetchQuery(chatQueries.artifact(event.data.chartId))
          .then(a => {
            const t = a.kind === "stock_timeline" ? (a.data as StoredTimeline) : null;
            openBrief({ disruptionId, tab: "overview", locationId: t?.locationId, productId: t?.productId });
          })
          .catch(() => undefined);
      }
    },
    [disruptionId, openBrief, queryClient],
  );
  const { turn, isStreaming: liveStreaming, send, stop } = useChatStream(conversationId, { onUiEvent });
  liveStreamingRef.current = liveStreaming;
  const { scrollRef, contentRef, atBottom, scrollToBottom } = useStickToBottom<HTMLDivElement, HTMLDivElement>();

  const messages = useMemo(() => conversation.data?.messages.map(toDisplayMessage) ?? [], [conversation.data]);
  const answeredCardIds = useMemo(() => new Set(messages.flatMap(m => (m.answersCardId ? [m.answersCardId] : []))), [messages]);
  const visible = useMemo(() => {
    if (!turn) return messages;
    let foundUser = false;
    let foundAssistant = false;
    const updated = messages.map(m => {
      if (m.id === turn.user.id) { foundUser = true; return turn.user; }
      if (m.id === turn.assistant.id) { foundAssistant = true; return turn.assistant; }
      return m;
    });
    if (!foundUser) updated.push(turn.user);
    if (!foundAssistant) updated.push(turn.assistant);
    return updated;
  }, [messages, turn]);

  const last = messages.at(-1);
  const detachedReplyId = !turn && last?.role === "assistant" && last.status === "streaming" ? last.id : null;
  const isStreaming = liveStreaming || detachedReplyId !== null;
  const lastAssistant = [...visible].reverse().find(m => m.role === "assistant");

  const sendMessage = useCallback(
    (content: string, cardId?: string) => {
      scrollToBottom();
      return send(content, cardId);
    },
    [scrollToBottom, send],
  );

  // A message typed on the home page is sent once the conversation opens. The timeout lets
  // React's development double-mount cancel the first attempt instead of sending twice.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const pending = useChatUi.getState().takePendingMessage(conversationId);
      if (pending) void send(pending.content);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [conversationId, send]);

  const feedback = async (m: DisplayMessage, value: "up" | "down") => {
    try {
      await saveFeedback(conversationId, m.id, value);
      await queryClient.invalidateQueries({ queryKey: chatKeys.detail(conversationId) });
      toast.success("Thanks, feedback saved.");
    } catch (error) {
      toast.error(messageOf(error));
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ChatHeader
        title={conversation.data?.title ?? null}
        disruptionId={disruptionId}
        briefOpen={Boolean(brief)}
        onOpenBrief={tab => openBrief({ disruptionId, tab })}
        modelLabel={config.data?.modelLabel ?? null}
      />

      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto">
        <div ref={contentRef} className="mx-auto flex w-full max-w-[52rem] min-w-0 flex-col gap-8 px-6 pt-4 pb-10" data-testid="chat-messages">
          {conversation.isPending ? <MessagesSkeleton /> : null}
          {conversation.isError ? <ErrorState error={conversation.error} onRetry={() => void conversation.refetch()} title="Could not open this chat" /> : null}
          {visible.map(m => (
            <div key={m.id} id={`message-${m.id}`} className="scroll-mt-4">
              {m.role === "user" ? (
                <UserMessage message={m} />
              ) : m.role === "system" ? (
                <EventMessage message={m} />
              ) : (
                <div className="flex flex-col gap-3">
                  <AssistantMessage
                    message={m}
                    isLive={turn?.assistant.id === m.id}
                    activeStep={turn?.activeStep}
                    answeredCardIds={answeredCardIds}
                    onAnswer={(cardId, content) => sendMessage(content, cardId)}
                    onFeedback={m.status === "complete" && !m.id.startsWith("live") ? value => void feedback(m, value) : undefined}
                    onOpenBrief={openBrief}
                    conversationDisruptionId={disruptionId}
                  />
                  {m === lastAssistant && !isStreaming ? <FollowUps suggestions={m.followUps} onPick={text => void sendMessage(text)} /> : null}
                </div>
              )}
            </div>
          ))}
          {!conversation.isPending && !conversation.isError && visible.length === 0 ? (
            <p className="py-16 text-center text-[13px] text-muted-foreground">Ask your first question below.</p>
          ) : null}
        </div>
      </div>

      <div className="relative mx-auto w-full max-w-[52rem] shrink-0 px-4 pb-4">
        {!atBottom ? (
          <button
            type="button"
            onClick={() => scrollToBottom("smooth")}
            className="absolute -top-11 left-1/2 z-10 grid size-8 -translate-x-1/2 place-items-center rounded-full border border-border bg-background text-muted-foreground shadow-xs hover:text-foreground"
            aria-label="Jump to latest message"
          >
            <ArrowDownIcon className="size-4" />
          </button>
        ) : null}
        <ChatComposer
          draftKey={conversationId}
          isStreaming={isStreaming}
          onStop={() => void stop()}
          onSend={async (content, attachment) => {
            try {
              return await sendMessage(attachment ? await attachToMessage(content, attachment, conversationId) : content);
            } catch (error) {
              toast.error("Could not attach that file", { description: messageOf(error) });
              return false;
            }
          }}
          placeholder="Ask about the disruption…"
          modelLabel={config.data?.modelLabel ?? null}
          models={config.data?.models}
        />
      </div>
    </div>
  );
}

/** D0.4: title muted on the left; "Disruption", ⓘ, "Share chat" and "Brief" pills on the right. */
function ChatHeader({ title, disruptionId, briefOpen, onOpenBrief, modelLabel }: { title: string | null; disruptionId: string | null; briefOpen: boolean; onOpenBrief: (tab?: string) => void; modelLabel: string | null }) {
  async function share() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      toast.success("Link copied.");
    } catch {
      toast.error("Could not copy the link.");
    }
  }
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 px-4" data-testid="chat-header">
      <h1 className="min-w-0 flex-1 truncate text-sm font-normal text-muted-foreground" title={title ?? undefined}>{title ?? "New chat"}</h1>
      {disruptionId ? (
        <button type="button" className={cn(PILL, "hidden sm:inline-flex")} onClick={() => onOpenBrief("overview")}>
          <ZapIcon className="size-3.5" aria-hidden /> Disruption
        </button>
      ) : null}
      <Tooltip content={`Answers come from live data through tools${modelLabel ? ` · ${modelLabel}` : ""}. Plans need a human approval.`}>
        <button type="button" className="grid size-8 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground" aria-label="About this chat">
          <InfoIcon className="size-4" />
        </button>
      </Tooltip>
      <button type="button" className={cn(PILL, "hidden text-muted-foreground sm:inline-flex")} onClick={() => void share()}>
        <ShareIcon className="size-3.5" aria-hidden /> Share chat
      </button>
      {!briefOpen ? (
        <button type="button" className={PILL} onClick={() => onOpenBrief()} data-testid="open-brief">
          <LayersIcon className="size-3.5" aria-hidden /> Brief
        </button>
      ) : null}
    </header>
  );
}

function MessagesSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-label="Loading messages">
      <Skeleton className="ml-auto h-9 w-48 rounded-xl" />
      <div className="flex flex-col gap-2">
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    </div>
  );
}
