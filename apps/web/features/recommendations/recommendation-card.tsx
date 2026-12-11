"use client";

/**
 * The plan card (docs/08 "The recommendation card"): compact in chat, full in the brief's Plans
 * tab. Draft → manager can edit (live validation), reject with a reason or approve; stale shows a
 * yellow bar with Refresh; approved shows each task's status; rejected shows the reason.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { rupees, type PlanActionInput } from "@sto/shared/browser";
import { AlertTriangleIcon, ArrowUpRightIcon, CheckIcon, PencilIcon, PhoneIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useEmployee } from "@/features/session/session-context";
import { messageOf } from "@/lib/api/api-error";
import { cn } from "@/lib/utils/cn";
import { approveCard, invalidateCards, recommendationQueries, rejectCard, saveEdit, type CardAction, type RecommendationView } from "./api/recommendations.api";
import { EditActions } from "./edit-actions";

export const ACTION_VERB: Record<string, string> = {
  transfer: "Send", buy: "Buy", expedite: "Expedite", reroute: "Reroute", reallocate: "Move", call_customer: "Call", delay_order: "Delay", split_order: "Split", check_stock: "Check stock",
};
export const ROLE_LABEL: Record<string, string> = {
  manager: "manager", purchasing: "purchasing", warehouse_supervisor: "supervisor", driver: "driver", shop_staff: "shop staff",
};
const STATUS_BADGE: Record<string, BadgeVariant> = { draft: "accent", stale: "warning", approved: "success", rejected: "neutral", superseded: "outline" };
const TASK_BADGE: Record<string, BadgeVariant> = { sent: "accent", acknowledged: "accent", in_progress: "warning", done: "success", blocked: "danger", cancelled: "neutral" };

/** A card action back into the shape the edit endpoint takes. */
export function toInput(a: CardAction): PlanActionInput {
  return {
    id: a.id, type: a.type, optionId: a.optionId ?? null, shipmentId: a.shipmentId ?? null, productId: a.productId, units: a.units,
    fromLocationId: a.fromLocationId ?? null, toLocationId: a.toLocationId, forOrderIds: a.forOrderIds, assigneeId: a.assigneeId ?? null,
    instructions: a.instructions ?? null, eta: a.type === "call_customer" || a.type === "check_stock" || a.type === "delay_order" || a.type === "split_order" ? a.eta : null,
  };
}

function orderList(rows: RecommendationView["impact"]["saved"]) {
  return rows.map(r => `${r.orderId} ${r.customerName}`).join(", ");
}

function lostLine(r: RecommendationView["impact"]["lost"][number]) {
  const detail = r.lateByHours !== null ? `${r.short || r.units} units, late by ${Math.round(r.lateByHours)} h` : `${r.short || r.units} units, not filled`;
  return `${r.orderId} ${r.customerName} (${detail})`;
}

export function ActionRow({ action, index, call, showTask }: { action: CardAction; index: number; call?: string | null; showTask: boolean }) {
  const isCall = action.type === "call_customer";
  const isCheck = action.type === "check_stock";
  const who = action.assigneeName ? `${action.assigneeName} (${ROLE_LABEL[action.assigneeRole ?? ""] ?? action.assigneeRole})` : "Unassigned";
  return (
    <li className="flex gap-3 py-2.5" data-testid="action-row" data-action-type={action.type}>
      <span className="mt-px w-4 shrink-0 text-right text-[12px] tabular-nums text-muted-foreground">{index + 1}</span>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="text-[13.5px] font-medium">
            {isCall
              ? `Call ${action.orders.map(o => o.customerName).join(", ")} about ${action.forOrderIds.join(", ")}`
              : isCheck ? "Check stock"
              : `${ACTION_VERB[action.type] ?? action.type} ${action.units} units`}
            {!isCall ? <span className="font-normal text-muted-foreground"> {action.fromName ? `${action.fromName} → ` : ""}{action.toName}</span> : null}
          </span>
          {!isCall && !isCheck ? <span className="text-[12.5px] text-muted-foreground tabular-nums">by {action.etaLabel}</span> : null}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-3 text-[12.5px] text-muted-foreground">
          <span>
            {!isCall && !isCheck && action.forOrderIds.length ? `for ${action.forOrderIds.join(", ")} · ` : ""}
            {who}
          </span>
          <span className="flex items-center gap-2">
            {showTask && action.task ? (
              <Badge variant={TASK_BADGE[action.task.status] ?? "neutral"} data-testid="task-status" data-status={action.task.status}>
                {action.task.id} · {action.task.status.replace("_", " ")}
              </Badge>
            ) : null}
            {!isCall && !isCheck ? <span className="tabular-nums text-foreground/80">{rupees(action.cost)}</span> : null}
          </span>
        </div>
        {showTask && action.task?.blockedReason ? <p className="text-[12.5px] text-danger">Can&apos;t do it: &ldquo;{action.task.blockedReason}&rdquo;</p> : null}
        {isCall && call ? <p className="line-clamp-2 text-[12.5px] italic text-muted-foreground">&ldquo;{call}&rdquo;</p> : null}
      </div>
    </li>
  );
}

export function RecommendationCard({ id, variant = "full", onOpen }: { id: string; variant?: "compact" | "full"; onOpen?: () => void }) {
  const query = useQuery(recommendationQueries.detail(id));
  const employee = useEmployee();
  const qc = useQueryClient();
  const [mode, setMode] = useState<"view" | "edit" | "reject">("view");
  const [busy, setBusy] = useState<null | "approve" | "reject" | "refresh">(null);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [editSeed, setEditSeed] = useState<PlanActionInput[] | null>(null);

  if (query.isPending) return <Skeleton className="h-40 w-full rounded-xl" />;
  if (query.isError || !query.data) return <div className="rounded-xl border border-border px-4 py-3 text-[13px] text-muted-foreground">Could not load this plan. {messageOf(query.error)}</div>;
  const card = query.data;
  const isManager = employee.role === "manager";
  const open = card.status === "draft" || card.status === "stale";
  const compact = variant === "compact";
  const callFor = (a: CardAction) => card.customerCalls.find(c => a.forOrderIds.includes(c.orderId))?.message ?? null;

  const approve = async () => {
    setBusy("approve");
    try {
      const result = await approveCard(card.id, card.revision, note.trim() || undefined);
      toast.success(`Approved · ${result.taskIds.length} task${result.taskIds.length === 1 ? "" : "s"} sent`);
      qc.setQueryData(recommendationQueries.detail(card.id).queryKey, result.recommendation);
      invalidateCards(qc);
    } catch (e) {
      toast.error(messageOf(e));
      void query.refetch();
    } finally {
      setBusy(null);
    }
  };
  const reject = async () => {
    if (!reason.trim()) return;
    setBusy("reject");
    try {
      const result = await rejectCard(card.id, reason.trim());
      toast.success(result.replanning ? "Rejected. The planner is proposing again." : "Rejected.");
      qc.setQueryData(recommendationQueries.detail(card.id).queryKey, result.recommendation);
      setMode("view");
      invalidateCards(qc);
    } catch (e) {
      toast.error(messageOf(e));
    } finally {
      setBusy(null);
    }
  };
  // Stale: re-check the same actions on current data and store them as a new revision.
  const refresh = async () => {
    setBusy("refresh");
    try {
      const result = await saveEdit(card.id, card.actions.map(toInput));
      qc.setQueryData(recommendationQueries.detail(card.id).queryKey, result.recommendation);
      toast.success(`Plan re-checked on current data (revision ${result.recommendation.revision}).`);
      invalidateCards(qc);
    } catch (e) {
      toast.error(`${messageOf(e)} Edit the plan to fix it.`);
      setEditSeed(card.actions.map(toInput));
      setMode("edit");
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      className={cn(
        "overflow-hidden rounded-xl border bg-background text-[13.5px]",
        card.status === "approved" ? "border-success/40" : card.status === "stale" ? "border-warning/50" : "border-border",
        (card.status === "rejected" || card.status === "superseded") && "opacity-80",
      )}
      data-testid="recommendation-card"
      data-status={card.status}
      data-revision={card.revision}
      data-recommendation-id={card.id}
    >
      <header className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h3 className="truncate text-[14px] font-medium">Plan · {card.strategyLabel}</h3>
          <p className="truncate text-[12.5px] text-muted-foreground">{card.title}</p>
        </div>
        <Badge variant={STATUS_BADGE[card.status] ?? "neutral"} className="shrink-0" data-testid="card-status">{card.status} · rev {card.revision}</Badge>
      </header>

      {card.status === "stale" ? (
        <div className="flex items-center gap-2 border-b border-warning/30 bg-warning-soft px-4 py-2 text-[13px] text-warning" data-testid="stale-bar">
          <AlertTriangleIcon className="size-4 shrink-0" aria-hidden />
          <span className="flex-1">Data changed since this plan</span>
          {isManager ? (
            <Button size="sm" variant="ghost" className="h-7 text-warning" onClick={refresh} disabled={busy !== null} data-testid="refresh-card">
              <RefreshCwIcon className={cn("size-3.5", busy === "refresh" && "animate-spin")} /> Refresh
            </Button>
          ) : null}
        </div>
      ) : null}

      {mode === "edit" && isManager ? (
        <EditActions
          card={card}
          initial={editSeed ?? card.actions.map(toInput)}
          onCancel={() => { setMode("view"); setEditSeed(null); }}
          onSaved={rec => { qc.setQueryData(recommendationQueries.detail(card.id).queryKey, rec); setMode("view"); setEditSeed(null); invalidateCards(qc); }}
        />
      ) : (
        <>
          <div className="space-y-1 px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <p className="min-w-0">
                <span className="text-muted-foreground">Saves </span>
                <span data-testid="card-saved">{card.impact.saved.length ? orderList(card.impact.saved) : "no orders"}</span>
              </p>
              <span className="shrink-0 font-medium tabular-nums" data-testid="card-cost">{card.impact.costLabel}</span>
            </div>
            {card.impact.lost.length ? (
              <p className="text-danger" data-testid="card-lost"><span className="text-muted-foreground">Loses </span>{card.impact.lost.map(lostLine).join(", ")}</p>
            ) : null}
            {card.impact.warnings.length && open ? <p className="text-[12.5px] text-warning">{card.impact.warnings.map(w => w.message).join(" ")}</p> : null}
          </div>

          <ol className="divide-y divide-border border-t border-border px-4">
            {(compact ? card.actions.slice(0, 4) : card.actions).map((a, i) => (
              <ActionRow key={a.id} action={a} index={i} call={callFor(a)} showTask={card.status === "approved"} />
            ))}
            {compact && card.actions.length > 4 ? <li className="py-2 text-[12.5px] text-muted-foreground">+ {card.actions.length - 4} more</li> : null}
          </ol>

          {!compact && card.customerCalls.length ? (
            <div className="border-t border-border px-4 py-3">
              <h4 className="mb-1.5 text-[12.5px] font-medium text-muted-foreground">Customer calls</h4>
              <ul className="space-y-2" data-testid="customer-calls">
                {card.customerCalls.map(c => (
                  <li key={c.orderId} className="text-[13px]">
                    <div className="flex flex-wrap items-center gap-x-2">
                      <PhoneIcon className="size-3.5 text-muted-foreground" aria-hidden />
                      <span className="font-medium">{c.customerName}</span>
                      <span className="text-muted-foreground">{c.orderId}{c.phone ? ` · ${c.phone}` : ""}</span>
                    </div>
                    <p className="mt-0.5 pl-5 text-[12.5px] italic text-muted-foreground">&ldquo;{c.message}&rdquo;</p>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {!compact && card.rationale ? (
            <p className="border-t border-border px-4 py-3 text-[13px] text-foreground/80"><span className="font-medium text-foreground">Why: </span>{card.rationale}</p>
          ) : null}

          {card.status === "approved" ? (
            <p className="border-t border-border bg-success-soft px-4 py-2 text-[12.5px] text-success" data-testid="approved-line">
              <CheckIcon className="mr-1 inline size-3.5" aria-hidden />Approved by {card.decidedBy}
              {card.editedBy ? ` · edited by ${card.editedBy}` : ""}
            </p>
          ) : null}
          {card.status === "rejected" ? (
            <p className="border-t border-border bg-panel px-4 py-2 text-[12.5px] text-muted-foreground" data-testid="rejected-line">Rejected by {card.decidedBy}: &ldquo;{card.rejectReason}&rdquo;</p>
          ) : null}
          {card.status === "superseded" ? <p className="border-t border-border bg-panel px-4 py-2 text-[12.5px] text-muted-foreground">Replaced by another plan.</p> : null}

          {mode === "reject" ? (
            <div className="space-y-2 border-t border-border px-4 py-3">
              <label htmlFor={`reject-${card.id}`} className="text-[12.5px] font-medium">Why reject this plan?</label>
              <Textarea id={`reject-${card.id}`} value={reason} onChange={e => setReason(e.target.value)} maxLength={500} rows={2} autoFocus placeholder="For example: do not use that supplier, their last batch failed QC" data-testid="reject-reason" />
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => setMode("view")}>Cancel</Button>
                <Button size="sm" variant="danger" onClick={reject} disabled={!reason.trim() || busy !== null} data-testid="confirm-reject">Reject plan</Button>
              </div>
            </div>
          ) : null}

          {(open && isManager && mode === "view") || onOpen ? (
            <footer className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-2.5">
              {onOpen ? (
                <Button size="sm" variant="ghost" onClick={onOpen} aria-label="Open in Plans" data-testid="open-plan">
                  Open in Plans <ArrowUpRightIcon className="size-3.5" />
                </Button>
              ) : null}
              {open && isManager && mode === "view" && !compact ? (
                <>
                  <Button size="sm" variant="outline" onClick={() => { setEditSeed(null); setMode("edit"); }} data-testid="edit-card"><PencilIcon className="size-3.5" /> Edit</Button>
                  <Button size="sm" variant="outline" onClick={() => setMode("reject")} data-testid="reject-card"><XIcon className="size-3.5" /> Reject…</Button>
                  <Input value={note} onChange={e => setNote(e.target.value)} maxLength={500} placeholder="Note to assignees (optional)" className="h-8 min-w-40 flex-1 text-[13px]" aria-label="Note to assignees" />
                </>
              ) : <span className="flex-1" />}
              {open && isManager && mode === "view" ? (
                <Button size="sm" onClick={approve} disabled={card.status === "stale" || busy !== null} data-testid="approve-card" className="ml-auto">
                  {busy === "approve" ? "Approving…" : "Approve"} <CheckIcon className="size-3.5" />
                </Button>
              ) : null}
            </footer>
          ) : null}
          {open && !isManager && !compact ? <p className="border-t border-border px-4 py-2 text-[12.5px] text-muted-foreground">Only the manager can approve this plan.</p> : null}
        </>
      )}
    </section>
  );
}
