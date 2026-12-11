"use client";

/*
 * Adapted from Aceraa's ChatComposer (itself after nao's chat input; Copyright 2025 nao Labs, Apache-2.0,
 * see /licenses/NAO-APACHE-2.0.txt). Drafts per conversation, Enter sends, Shift+Enter adds a line.
 */
import { ArrowUpIcon, ChevronDownIcon, FileSpreadsheetIcon, PlusIcon, SquareIcon, XIcon } from "lucide-react";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { LogoMark } from "@/components/brand/logo-mark";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils/cn";
import { useChatUi } from "@/stores/chat-ui.store";
import { ChatInputAnimatedBorder } from "./chat-input-animated-border";

const SEND_BUTTON_CLASS =
  "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-transparent bg-brand-gradient-border text-white transition-all hover:bg-brand-gradient-border-hover focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:cursor-default disabled:opacity-50 motion-safe:hover:scale-110";
const MAX_LENGTH = 8000;
/** Same limit as the import API (docs/04). */
const MAX_CSV_BYTES = 5 * 1024 * 1024;

export interface ComposerAttachment {
  name: string;
  content: string;
}

export function ChatComposer({
  draftKey,
  onSend,
  onStop,
  isStreaming = false,
  placeholder = "Ask about the disruption…",
  modelLabel,
  models,
  autoFocus,
  className,
}: {
  draftKey: string;
  onSend: (content: string, attachment: ComposerAttachment | null) => Promise<boolean> | boolean;
  onStop?: () => void;
  isStreaming?: boolean;
  placeholder?: string;
  modelLabel?: string | null;
  /** The models to choose from; with fewer than two the label is plain text. */
  models?: { id: "cloud" | "local"; label: string }[];
  autoFocus?: boolean;
  className?: string;
}) {
  const draft = useChatUi(s => s.drafts[draftKey] ?? "");
  const setDraft = useChatUi(s => s.setDraft);
  const chosen = useChatUi(s => s.model);
  const setModel = useChatUi(s => s.setModel);
  const choices = models ?? [];
  const selected = choices.find(m => m.id === chosen) ?? choices[0];
  const [attachment, setAttachment] = useState<ComposerAttachment | null>(null);
  const [sending, setSending] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const canSend = !isStreaming && !sending && (draft.trim().length > 0 || attachment !== null) && draft.length <= MAX_LENGTH;

  async function addFile(file: File | undefined) {
    if (!file) return;
    if (!/\.csv$/i.test(file.name) && file.type !== "text/csv") return void toast.error("Attach a CSV file.");
    if (file.size > MAX_CSV_BYTES) return void toast.error("CSV files up to 5 MB.");
    setAttachment({ name: file.name, content: await file.text() });
  }

  async function submit() {
    if (!canSend) return;
    setSending(true);
    try {
      const content = draft.trim() || `Import ${attachment?.name ?? "this file"}.`;
      const sent = await onSend(content, attachment);
      if (sent !== false) {
        setDraft(draftKey, "");
        setAttachment(null);
      }
    } finally {
      setSending(false);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  }

  return (
    <div
      className={cn("relative isolate flex flex-col rounded-2xl bg-background shadow-xs", className)}
      onDragOver={e => e.preventDefault()}
      onDrop={e => {
        e.preventDefault();
        void addFile(e.dataTransfer.files[0]);
      }}
    >
      <ChatInputAnimatedBorder />
      {attachment ? (
        <div className="px-3 pt-3">
          <span className="inline-flex max-w-full items-center gap-2 rounded-lg border border-border bg-panel py-1.5 pr-1 pl-2 text-xs">
            <FileSpreadsheetIcon className="size-4 shrink-0 text-success" aria-hidden />
            <span className="truncate font-medium">{attachment.name}</span>
            <span className="text-muted-foreground">CSV · {attachment.content.split(/\r?\n/).filter(Boolean).length - 1} rows</span>
            <button type="button" aria-label={`Remove ${attachment.name}`} onClick={() => setAttachment(null)} className="grid size-5 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground">
              <XIcon className="size-3" />
            </button>
          </span>
        </div>
      ) : null}
      <label htmlFor={inputId} className="sr-only">Message</label>
      <textarea
        id={inputId}
        value={draft}
        onChange={e => setDraft(draftKey, e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={isStreaming ? "Queue a follow-up, or steer the answer…" : placeholder}
        autoFocus={autoFocus}
        rows={2}
        maxLength={MAX_LENGTH}
        className="block max-h-[200px] min-h-[64px] w-full resize-none overscroll-contain bg-transparent px-3 pt-3 pb-2 text-sm leading-6 text-foreground outline-none [field-sizing:content] placeholder:text-muted-foreground"
      />
      <div className="flex w-full items-center gap-2 px-3 pb-3 text-sm text-muted-foreground">
        {choices.length > 1 ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md py-1 pr-1 text-[13px] outline-none transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              data-testid="model-label"
              aria-label="Choose model"
            >
              <LogoMark size={14} />
              <span className="truncate">{selected?.label ?? modelLabel ?? "Agent"}</span>
              <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="min-w-56">
              <DropdownMenuRadioGroup value={selected?.id} onValueChange={value => setModel(value as "cloud" | "local")}>
                {choices.map(m => (
                  <DropdownMenuRadioItem key={m.id} value={m.id}>
                    {m.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span className="flex min-w-0 items-center gap-1.5 text-[13px]" data-testid="model-label">
            <LogoMark size={14} />
            <span className="truncate">{modelLabel ?? "Agent"}</span>
            <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden />
          </span>
        )}
        <input ref={fileInput} type="file" accept=".csv,text/csv" hidden onChange={e => void addFile(e.target.files?.[0]).finally(() => (e.target.value = ""))} />
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <DropdownMenu>
            <DropdownMenuTrigger className="group/plus inline-flex size-7 cursor-pointer items-center justify-center rounded-full text-foreground outline-none transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring data-[state=open]:bg-accent" aria-label="Attach">
              <PlusIcon className="size-4 transition-transform duration-200 group-data-[state=open]/plus:rotate-45" />
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="end" className="min-w-44">
              <DropdownMenuItem onSelect={() => fileInput.current?.click()}>
                <FileSpreadsheetIcon /> Attach CSV
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {isStreaming ? (
            <Tooltip content="Stop">
              <button type="button" onClick={onStop} className={SEND_BUTTON_CLASS} aria-label="Stop the reply">
                <SquareIcon className="size-3" fill="currentColor" stroke="currentColor" />
              </button>
            </Tooltip>
          ) : (
            <button type="button" onClick={() => void submit()} disabled={!canSend} aria-label="Send message" className={SEND_BUTTON_CLASS}>
              <ArrowUpIcon className="size-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
