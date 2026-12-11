"use client";

/*
 * Layout adapted from nao's home route, PromptSuggestions and StoryCard via Aceraa's NewChatHome
 * (Copyright 2025 nao Labs; Apache-2.0, see /licenses/NAO-APACHE-2.0.txt). Content is our own.
 */
import { useQuery } from "@tanstack/react-query";
import { rupees } from "@sto/shared/browser";
import { ArrowUpRightIcon, CornerDownRightIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { boardQueries, type Board } from "@/features/brief/api/board.api";
import { disruptionQueries } from "@/features/disruptions/api/disruptions.api";
import { useEmployee } from "@/features/session/session-context";
import { formatTimeAgoShort } from "@/lib/utils/format-time";
import { HOME_DRAFT_KEY, useChatUi } from "@/stores/chat-ui.store";
import { ChatComposer, type ComposerAttachment } from "./chat-composer";

/** Starter questions built from the current data, so nothing here is fixed to the seed. */
export function suggestionsFor(board: Board | undefined): string[] {
  const list = ["What breaks first?"];
  if (board) {
    const budget = board.kpis.budget;
    const smaller = Math.floor(budget / 2 / 100) * 100;
    if (smaller > 0) list.push(`Compare plans for a ${rupees(smaller)} budget`);
    list.push("Who should we call today?");
    const backup = board.options.find(o => o.usable && o.kind === "backup_supplier") ?? board.options.find(o => o.usable);
    if (backup) list.push(`What if ${backup.sourceName} is 6 hours late?`);
  }
  return list;
}

export function NewChatHome({ onStart, modelLabel, models }: { onStart: (content: string, attachment: ComposerAttachment | null) => Promise<boolean> | boolean; modelLabel?: string | null; models?: { id: "cloud" | "local"; label: string }[] }) {
  const employee = useEmployee();
  const first = employee.name.split(" ")[0];

  useEffect(() => {
    if (window.matchMedia("(pointer: fine)").matches) document.querySelector<HTMLTextAreaElement>("#main textarea")?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="relative flex min-h-full flex-1 flex-col justify-center">
      <div className="relative flex w-full flex-1 flex-col items-center justify-center gap-4 p-4 pt-16 md:pt-24">
        <h1 className="relative z-10 mb-6 px-6 text-center text-xl font-normal tracking-tight md:text-[28px]">{first}, what do you want to analyze?</h1>
        <div className="relative mx-auto flex w-full max-w-[660px] flex-col gap-4">
          <div className="w-full px-3">
            <ChatComposer draftKey={HOME_DRAFT_KEY} onSend={onStart} modelLabel={modelLabel} models={models} />
          </div>
          <SuggestedIdeas />
        </div>
        <LatestBriefs />
      </div>
    </div>
  );
}

function SuggestedIdeas() {
  const { data: board } = useQuery(boardQueries.board({}, false));
  const suggestions = useMemo(() => suggestionsFor(board), [board]);
  const fill = (prompt: string) => {
    useChatUi.getState().setDraft(HOME_DRAFT_KEY, prompt);
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>("#main textarea")?.focus());
  };
  return (
    <div className="flex w-full flex-col px-1" data-testid="suggestions">
      <span className="mb-2 px-3 text-[15px] font-medium text-foreground">Suggested questions for today&apos;s data</span>
      {suggestions.map((suggestion, index) => (
        <button key={suggestion} type="button" onClick={() => fill(suggestion)}
          style={{ animationDelay: `${index * 50}ms`, animationDuration: "600ms" }}
          className="group inline-flex h-auto animate-fade-in cursor-pointer items-center justify-start gap-2 rounded-lg px-3 py-1 text-left text-sm whitespace-normal focus-visible:outline-2 focus-visible:outline-ring">
          <CornerDownRightIcon size={14} className="shrink-0 text-foreground" aria-hidden />
          <span className="line-clamp-2 font-normal text-muted-foreground group-hover:text-foreground">{suggestion}</span>
        </button>
      ))}
    </div>
  );
}

/** nao's "Latest stories" row: our briefs (one per disruption) plus the live stock brief. */
function LatestBriefs() {
  const { data, isPending } = useQuery(disruptionQueries.list());
  if (isPending) {
    return (
      <div className="mx-auto grid w-full max-w-[660px] grid-cols-1 gap-x-5 gap-y-2 px-4 py-6 sm:grid-cols-3">
        {[0, 1, 2].map(i => <Skeleton key={i} className="h-40 rounded-lg" />)}
      </div>
    );
  }
  const cards = [
    ...(data ?? []).slice(0, 2).map(d => ({ href: `/?brief=${d.id}${d.conversationId ? `&c=${d.conversationId}` : ""}`, title: d.title, meta: [d.status === "active" ? "Active" : "Resolved", formatTimeAgoShort(d.createdAt)] })),
    { href: "/?brief=board", title: "Stock and promises", meta: ["Live", "now"] },
  ].slice(0, 3);
  return (
    <div className="mx-auto flex w-full max-w-[660px] flex-col gap-3 px-4 py-6">
      <div className="text-[15px] font-medium">Latest briefs</div>
      <div className="grid grid-cols-1 gap-x-5 gap-y-3 sm:grid-cols-3">
        {cards.map(card => (
          <Link key={card.href} href={card.href} className="group/card flex h-full min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-background transition-colors hover:border-input focus-visible:outline-2 focus-visible:outline-ring">
            <BriefThumbnail />
            <div className="flex min-w-0 items-end gap-2 px-3 pt-2 pb-3">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="truncate text-[13px] font-medium">{card.title}</span>
                <span className="truncate text-[11px] text-muted-foreground" suppressHydrationWarning>{card.meta.join(" • ")}</span>
              </div>
              <ArrowUpRightIcon className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/card:opacity-100" aria-hidden />
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}

function BriefThumbnail() {
  const bars = [70, 55, 20, 15, 60, 85, 40];
  return (
    <div aria-hidden className="relative m-1.5 mb-0 h-24 overflow-hidden rounded-md bg-panel">
      <div className="absolute top-3 left-3 flex flex-col gap-1.5">
        <span className="h-1 w-16 rounded-full bg-muted-foreground/40" />
        <span className="h-1 w-10 rounded-full bg-muted-foreground/25" />
      </div>
      <div className="absolute right-3 bottom-2 left-3 flex h-10 items-end gap-1">
        {bars.map((h, i) => <span key={i} className={i === 2 || i === 3 ? "flex-1 rounded-[1px] bg-destructive/60" : "flex-1 rounded-[1px] bg-chart-1/70"} style={{ height: `${h}%` }} />)}
      </div>
    </div>
  );
}
