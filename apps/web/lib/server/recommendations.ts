/**
 * Plan cards (docs/08): propose (agent), view, edit with live validation, approve, reject.
 *
 * A card stores its actions per revision. Approving one runs every effect in one operational
 * write: tasks, shipments and reservations, reroutes, notifications, outbox emails, audit, and an
 * event line in the conversation. Nothing is sent or changed before a manager approves.
 */
import "server-only";
import {
  and, asc, conversations, customers as customersTable, desc, disruptions, employees, eq, getDb, inArray, inboundShipments, inventory, loadOpsData, messages,
  notifications, outbox, recommendationRevisions, recommendations, sql, tasks, type CustomerCall, type Db, type DbOrTx, type Tx,
} from "@sto/db";
import {
  ACTION_ROLES, STRATEGIES, callList, optionCapacityLeft, project, rupees, timeLabel, validateActions,
  type OpsData, type PlanAction, type PlanActionInput, type Strategy, type ValidationResult,
} from "@sto/shared";
import { badRequest, conflict, forbidden, notFound } from "@/lib/http";
import type { SessionEmployee } from "./session";
import { customerMessage, taskMessage, taskTitle, type ContactInfo, type MessageContext } from "./task-message";
import { localNow } from "./agent/context";
import { htmlEmail } from "./email";
import { auditWrite, operationalWrite } from "./writes";

export type RecommendationRow = typeof recommendations.$inferSelect;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPEN_STATUSES = ["draft", "stale"] as const;

export async function loadContacts(db: DbOrTx): Promise<Map<string, ContactInfo>> {
  const rows = await db.select().from(customersTable);
  return new Map(rows.map(c => [c.id, { name: c.name, contactName: c.contactName, phone: c.phone, email: c.email, preferredChannel: c.preferredChannel }]));
}

/** What a revision's `impact` column holds. */
export interface StoredImpact {
  saved: string[];
  lost: string[];
  cost: number;
  unitsMoved: number;
  budgetLeft: number;
  orders: ValidationResult["impact"];
  warnings: ValidationResult["warnings"];
  dataVersion: number;
}

function toStoredImpact(v: ValidationResult): StoredImpact {
  return { saved: v.saved, lost: v.lost, cost: v.totals.cost, unitsMoved: v.totals.unitsMoved, budgetLeft: v.budgetLeft, orders: v.impact, warnings: v.warnings, dataVersion: v.dataVersion };
}

/** A plan's actions as inputs again (the engine refills ETA, cost and source from current data). */
export function asInputs(actions: PlanAction[]): PlanActionInput[] {
  return actions.map(a => ({
    id: a.id, type: a.type, optionId: a.optionId, shipmentId: a.shipmentId, productId: a.productId, units: a.units,
    fromLocationId: a.fromLocationId, toLocationId: a.toLocationId, forOrderIds: a.forOrderIds, assigneeId: a.assigneeId, instructions: a.instructions,
    eta: a.type === "call_customer" || a.type === "check_stock" || a.type === "delay_order" || a.type === "split_order" ? a.eta : null,
  }));
}

/** Customer calls for the orders a plan does not keep on time: the agent's text when given, else a drafted one. */
function buildCalls(data: OpsData, ctx: MessageContext, v: ValidationResult, given: { orderId: string; message: string }[] = []): CustomerCall[] {
  const items = callList(data, { impact: v.impact, lost: v.lost });
  const extra = new Set([...given.map(g => g.orderId), ...v.actions.filter(a => a.type === "call_customer").flatMap(a => a.forOrderIds)]);
  for (const i of v.impact) if (extra.has(i.orderId) && !items.some(x => x.orderId === i.orderId)) items.push({ ...i, customerName: i.customerId, newTime: null });
  return items.map(item => {
    const impact = v.impact.find(i => i.orderId === item.orderId);
    const situation = impact?.after === "covered" ? "on_time_after_change" : item.newTime ? (item.short < item.units ? "partial" : "late") : "not_filled";
    const contact = ctx.contacts.get(item.customerId);
    const drafted = customerMessage(ctx, { orderId: item.orderId, situation, newTime: item.newTime, companyName: data.settings.companyName });
    return {
      orderId: item.orderId, customerId: item.customerId, customerName: contact?.name ?? item.customerName, phone: contact?.phone ?? null,
      due: item.due, newTime: item.newTime, message: given.find(g => g.orderId === item.orderId)?.message ?? drafted.text,
    };
  });
}

export interface ProposeInput {
  strategy: Strategy;
  title: string;
  actions: PlanActionInput[];
  rationale: string;
  customerCalls?: { orderId: string; message: string }[];
  previousRecommendationId?: string;
}

/**
 * The agent's propose_plan: validate every action with the engine; on errors return them so the
 * model can fix its call; otherwise store a card (or a new revision of an earlier one).
 */
export async function proposePlan(
  input: ProposeInput,
  ctx: { db: Db; conversationId: string | null; messageId: string | null; disruptionId: string | null; createdBy: string },
): Promise<{ ok: true; recommendationId: string; revision: number; validation: ValidationResult } | { ok: false; validation: ValidationResult }> {
  const data = await loadOpsData(ctx.db);
  const validation = validateActions(data, input.actions);
  if (validation.errors.length) return { ok: false, validation };
  const messageCtx: MessageContext = { data, contacts: await loadContacts(ctx.db) };
  const calls = buildCalls(data, messageCtx, validation, input.customerCalls);

  const result = await ctx.db.transaction(async tx => {
    if (input.previousRecommendationId) {
      if (!UUID.test(input.previousRecommendationId)) throw badRequest(`No plan ${input.previousRecommendationId}.`);
      const [prev] = await tx.select().from(recommendations).where(eq(recommendations.id, input.previousRecommendationId));
      if (!prev) throw badRequest(`No plan ${input.previousRecommendationId}. Propose a new one without previousRecommendationId.`);
      if (prev.status === "approved" || prev.status === "rejected") throw badRequest(`Plan ${prev.id} is already ${prev.status}. Propose a new one without previousRecommendationId.`);
      const revision = prev.currentRevision + 1;
      await tx.insert(recommendationRevisions).values({ recommendationId: prev.id, revision, actions: validation.actions, impact: toStoredImpact(validation) as unknown as Record<string, unknown>, rationale: input.rationale, customerCalls: calls, editedBy: null });
      await tx.update(recommendations).set({ currentRevision: revision, status: "draft", title: input.title, strategy: input.strategy, dataVersion: data.settings.dataVersion, messageId: ctx.messageId ?? prev.messageId }).where(eq(recommendations.id, prev.id));
      return { recommendationId: prev.id, revision };
    }
    const [row] = await tx
      .insert(recommendations)
      .values({ disruptionId: ctx.disruptionId, conversationId: ctx.conversationId, messageId: ctx.messageId, strategy: input.strategy, title: input.title, status: "draft", currentRevision: 1, createdBy: ctx.createdBy, dataVersion: data.settings.dataVersion })
      .returning({ id: recommendations.id });
    await tx.insert(recommendationRevisions).values({ recommendationId: row!.id, revision: 1, actions: validation.actions, impact: toStoredImpact(validation) as unknown as Record<string, unknown>, rationale: input.rationale, customerCalls: calls });
    return { recommendationId: row!.id, revision: 1 };
  });
  return { ok: true, ...result, validation };
}

// --- views ---------------------------------------------------------------------------------------

function enrichActions(data: OpsData, actions: PlanAction[], taskRows: (typeof tasks.$inferSelect)[] = []) {
  const location = (id: string | null | undefined) => (id ? data.locations.find(l => l.id === id)?.name ?? id : null);
  const customers = new Map(data.customers.map(c => [c.id, c.name]));
  return actions.map(a => {
    const assignee = data.employees.find(e => e.id === a.assigneeId);
    const task = taskRows.find(t => t.actionId === a.id);
    return {
      ...a,
      productName: data.products.find(p => p.id === a.productId)?.name ?? a.productId,
      fromName: a.supplierId ? data.suppliers.find(s => s.id === a.supplierId)?.name ?? a.supplierId : location(a.fromLocationId),
      toName: location(a.toLocationId) ?? a.toLocationId,
      etaLabel: timeLabel(a.eta),
      assigneeName: assignee?.name ?? null,
      assigneeRole: assignee?.role ?? null,
      orders: a.forOrderIds.map(id => {
        const o = data.orders.find(x => x.id === id);
        return { orderId: id, customerName: o ? customers.get(o.customerId) ?? o.customerId : id, due: o?.due ?? null };
      }),
      task: task ? { id: task.id, status: task.status, blockedReason: task.blockedReason, assigneeId: task.assigneeId } : null,
    };
  });
}

function impactView(data: OpsData, impact: StoredImpact) {
  const customers = new Map(data.customers.map(c => [c.id, c.name]));
  const orders = new Map(data.orders.map(o => [o.id, o]));
  const row = (id: string) => {
    const o = orders.get(id);
    const i = impact.orders.find(x => x.orderId === id);
    return { orderId: id, customerName: o ? customers.get(o.customerId) ?? o.customerId : id, units: o?.units ?? 0, short: i?.short ?? 0, lateByHours: i?.lateByHours ?? null, after: i?.after ?? null };
  };
  return { saved: impact.saved.map(row), lost: impact.lost.map(row), cost: impact.cost, costLabel: rupees(impact.cost), unitsMoved: impact.unitsMoved, warnings: impact.warnings };
}

export async function recommendationView(db: DbOrTx, rec: RecommendationRow, data?: OpsData) {
  const ops = data ?? (await loadOpsData(db));
  const [rev] = await db.select().from(recommendationRevisions).where(and(eq(recommendationRevisions.recommendationId, rec.id), eq(recommendationRevisions.revision, rec.currentRevision)));
  const taskRows = rec.status === "approved" ? await db.select().from(tasks).where(eq(tasks.recommendationId, rec.id)).orderBy(asc(tasks.id)) : [];
  const decider = ops.employees.find(e => e.id === rec.decidedBy);
  const stale = rec.status === "stale" || (rec.status === "draft" && rec.dataVersion !== ops.settings.dataVersion);
  const impact = (rev?.impact ?? { saved: [], lost: [], cost: 0, unitsMoved: 0, budgetLeft: 0, orders: [], warnings: [], dataVersion: rec.dataVersion }) as unknown as StoredImpact;
  return {
    id: rec.id,
    title: rec.title,
    strategy: rec.strategy,
    strategyLabel: STRATEGIES[rec.strategy as Strategy]?.label ?? rec.strategy,
    status: stale && rec.status === "draft" ? ("stale" as const) : rec.status,
    revision: rec.currentRevision,
    disruptionId: rec.disruptionId,
    conversationId: rec.conversationId,
    createdAt: rec.createdAt.toISOString(),
    createdBy: rec.createdBy,
    decidedBy: decider?.name ?? rec.decidedBy,
    decidedAt: rec.decidedAt?.toISOString() ?? null,
    rejectReason: rec.rejectReason,
    dataVersion: rec.dataVersion,
    currentDataVersion: ops.settings.dataVersion,
    rationale: rev?.rationale ?? "",
    editedBy: rev?.editedBy ? ops.employees.find(e => e.id === rev.editedBy)?.name ?? rev.editedBy : null,
    actions: enrichActions(ops, rev?.actions ?? [], taskRows),
    impact: impactView(ops, impact),
    customerCalls: rev?.customerCalls ?? [],
  };
}
export type RecommendationView = Awaited<ReturnType<typeof recommendationView>>;

export async function getRecommendationRow(db: DbOrTx, id: string): Promise<RecommendationRow> {
  if (!UUID.test(id)) throw notFound("No such plan.");
  const [row] = await db.select().from(recommendations).where(eq(recommendations.id, id));
  if (!row) throw notFound("No such plan.");
  return row;
}

export async function getRecommendation(id: string, db?: Db) {
  const database = db ?? (await getDb());
  return recommendationView(database, await getRecommendationRow(database, id));
}

export async function listRecommendations(filters: { disruptionId?: string | null; conversationId?: string | null; open?: boolean } = {}, db?: Db) {
  const database = db ?? (await getDb());
  const conds = [
    filters.disruptionId && UUID.test(filters.disruptionId) ? eq(recommendations.disruptionId, filters.disruptionId) : undefined,
    filters.conversationId && UUID.test(filters.conversationId) ? eq(recommendations.conversationId, filters.conversationId) : undefined,
    filters.open ? inArray(recommendations.status, [...OPEN_STATUSES]) : undefined,
  ].filter(Boolean);
  const rows = await database.select().from(recommendations).where(conds.length ? and(...conds) : undefined).orderBy(desc(recommendations.createdAt)).limit(30);
  const data = await loadOpsData(database);
  return Promise.all(rows.map(r => recommendationView(database, r, data)));
}

// --- edit ----------------------------------------------------------------------------------------

function enrichValidation(data: OpsData, v: ValidationResult) {
  return { ...v, actions: enrichActions(data, v.actions), impact: impactView(data, toStoredImpact(v)) };
}

/** Validate edited actions against current data; with `save`, store them as a new revision. */
export async function editRecommendation(id: string, body: { actions: PlanActionInput[]; save?: boolean; rationale?: string }, employee: SessionEmployee, db?: Db) {
  if (employee.role !== "manager") throw forbidden("Only the manager can edit a plan.");
  const database = db ?? (await getDb());
  const rec = await getRecommendationRow(database, id);
  if (rec.status !== "draft" && rec.status !== "stale") throw conflict(`This plan is ${rec.status}.`);
  const data = await loadOpsData(database);
  const validation = validateActions(data, body.actions);
  if (!body.save) return { validation: enrichValidation(data, validation), recommendation: null };
  if (validation.errors.length) throw badRequest("Fix the highlighted fields before saving.", { validation: enrichValidation(data, validation) });
  const [rev] = await database.select().from(recommendationRevisions).where(and(eq(recommendationRevisions.recommendationId, rec.id), eq(recommendationRevisions.revision, rec.currentRevision)));
  const contacts = await loadContacts(database);
  const calls = buildCalls(data, { data, contacts }, validation, (rev?.customerCalls ?? []).map(c => ({ orderId: c.orderId, message: c.message })));
  const revision = rec.currentRevision + 1;
  await database.transaction(async tx => {
    await tx.insert(recommendationRevisions).values({
      recommendationId: rec.id, revision, actions: validation.actions, impact: toStoredImpact(validation) as unknown as Record<string, unknown>,
      rationale: body.rationale ?? rev?.rationale ?? "", customerCalls: calls, editedBy: employee.id,
    });
    await tx.update(recommendations).set({ currentRevision: revision, status: "draft", dataVersion: data.settings.dataVersion }).where(eq(recommendations.id, rec.id));
    await auditWrite(tx, employee.id, "recommendation.edited", "recommendation", rec.id, { revision: rec.currentRevision }, { revision, actions: validation.actions.length, cost: validation.totals.cost });
    await addConversationEvent(tx, rec.conversationId, "recommendation.edited", `${employee.name} edited plan "${rec.title}" to revision ${revision}: ${describeEdit(data, validation)}.`);
  });
  return { validation: enrichValidation(data, validation), recommendation: await getRecommendation(rec.id, database) };
}

function describeEdit(data: OpsData, v: ValidationResult): string {
  const customers = new Map(data.customers.map(c => [c.id, c.name]));
  const orders = new Map(data.orders.map(o => [o.id, o]));
  const saved = v.saved.map(id => `${id} ${customers.get(orders.get(id)?.customerId ?? "") ?? ""}`.trim());
  return `${v.actions.length} action${v.actions.length === 1 ? "" : "s"}, saves ${saved.join(", ") || "none"}, cost ${rupees(v.totals.cost)}`;
}

/** A system line in the conversation, so the agent sees the human decision next turn. */
async function addConversationEvent(tx: DbOrTx, conversationId: string | null, kind: string, text: string) {
  if (!conversationId) return;
  await tx.insert(messages).values({ conversationId, role: "system", content: `[event] ${text}`, parts: [{ type: "event", kind, text }] });
  await tx.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversationId));
}

// --- approve -------------------------------------------------------------------------------------

async function nextTaskNumber(tx: Tx): Promise<number> {
  const [row] = await tx.select({ max: sql<number | null>`max(cast(substring(${tasks.id} from 3) as integer))` }).from(tasks);
  return (Number(row?.max) || 0) + 1;
}
const taskId = (n: number) => `T-${String(n).padStart(3, "0")}`;

/** "25 Mar, 09:12" in the company's time zone. */
function approvedAtLabel(timezone: string): string {
  return timeLabel(localNow(timezone).replace(" ", "T"));
}

export interface ApproveResult {
  recommendation: RecommendationView;
  taskIds: string[];
  outboxIds: string[];
}

export async function approveRecommendation(
  id: string,
  body: { revision: number; note?: string | null },
  employee: SessionEmployee,
  opts: { db?: Db; appUrl?: string } = {},
): Promise<ApproveResult> {
  if (employee.role !== "manager") throw forbidden("Only the manager can approve a plan.");
  const database = opts.db ?? (await getDb());
  const rec = await getRecommendationRow(database, id);
  if (rec.status === "stale") throw conflict("Data changed since this plan. Refresh it first.", { stale: true });
  if (rec.status !== "draft") throw conflict(`This plan is ${rec.status}.`);
  if (body.revision !== rec.currentRevision) throw conflict(`This plan is at revision ${rec.currentRevision}; you approved revision ${body.revision}. Reload it.`);
  const data = await loadOpsData(database);
  if (rec.dataVersion !== data.settings.dataVersion) {
    await database.update(recommendations).set({ status: "stale" }).where(eq(recommendations.id, rec.id));
    throw conflict("Data changed since this plan. Refresh it first.", { stale: true });
  }
  const [rev] = await database.select().from(recommendationRevisions).where(and(eq(recommendationRevisions.recommendationId, rec.id), eq(recommendationRevisions.revision, rec.currentRevision)));
  if (!rev) throw notFound("This plan has no actions.");
  const validation = validateActions(data, asInputs(rev.actions));
  if (validation.errors.length) throw conflict("This plan no longer fits the data: " + validation.errors.map(e => e.message).join(" "), { errors: validation.errors });

  const contacts = await loadContacts(database);
  const ctx: MessageContext = { data, contacts };
  const appUrl = (opts.appUrl ?? process.env.APP_URL ?? "").replace(/\/$/, "");
  const why = rev.rationale ? rev.rationale.slice(0, 300) : null;
  const disruptionTitle = rec.disruptionId ? (await database.select({ title: disruptions.title }).from(disruptions).where(eq(disruptions.id, rec.disruptionId)))[0]?.title ?? null : null;
  const emails = new Map((await database.select({ id: employees.id, name: employees.name, email: employees.email }).from(employees)).map(e => [e.id, e]));

  const { value } = await operationalWrite(employee.id, "recommendation.approved", async tx => {
    const taskIds: string[] = [];
    const outboxIds: string[] = [];
    let n = await nextTaskNumber(tx);
    const approvedAt = approvedAtLabel(data.settings.timezone);

    for (const a of validation.actions) {
      const id = taskId(n++);
      taskIds.push(id);
      let shipmentId: string | null = null;

      // Operational effect of the action.
      if (a.type === "transfer" || a.type === "reallocate" || a.type === "buy" || a.type === "expedite") {
        shipmentId = `SH-${id}`;
        await tx.insert(inboundShipments).values({
          id: shipmentId, supplierId: a.supplierId ?? null, sourceLocationId: a.fromLocationId ?? null, productId: a.productId, destinationLocationId: a.toLocationId,
          units: a.units, dispatchAt: `${data.settings.horizonStart}T00:00`, eta: a.eta, status: "scheduled", vehicleId: data.options.find(o => o.id === a.optionId)?.vehicleId ?? null,
          origin: "approved_task", recommendationId: rec.id, optionId: a.optionId ?? null, cost: a.cost,
        });
        if ((a.type === "transfer" || a.type === "reallocate") && a.fromLocationId) {
          const [before] = await tx.select().from(inventory).where(and(eq(inventory.locationId, a.fromLocationId), eq(inventory.productId, a.productId)));
          if (before) {
            await tx.update(inventory).set({ reserved: before.reserved + a.units, updatedAt: new Date() }).where(and(eq(inventory.locationId, a.fromLocationId), eq(inventory.productId, a.productId)));
            await auditWrite(tx, employee.id, "inventory.reserved", "inventory", `${a.fromLocationId}:${a.productId}`, { reserved: before.reserved }, { reserved: before.reserved + a.units });
          }
        }
        await auditWrite(tx, employee.id, "shipment.created", "shipment", shipmentId, null, { units: a.units, to: a.toLocationId, eta: a.eta, cost: a.cost });
      } else if (a.type === "reroute" && a.shipmentId) {
        const [s] = await tx.select().from(inboundShipments).where(eq(inboundShipments.id, a.shipmentId));
        if (s) {
          if (a.units >= s.units) {
            await tx.update(inboundShipments).set({ destinationLocationId: a.toLocationId, eta: a.eta, origin: "approved_task", optionId: a.optionId ?? null, cost: a.cost, recommendationId: rec.id }).where(eq(inboundShipments.id, s.id));
            shipmentId = s.id;
          } else {
            await tx.update(inboundShipments).set({ units: s.units - a.units }).where(eq(inboundShipments.id, s.id));
            shipmentId = `${s.id}-${id}`;
            await tx.insert(inboundShipments).values({ ...s, id: shipmentId, units: a.units, destinationLocationId: a.toLocationId, eta: a.eta, origin: "approved_task", optionId: a.optionId ?? null, cost: a.cost, recommendationId: rec.id });
          }
          await auditWrite(tx, employee.id, "shipment.rerouted", "shipment", s.id, { destination: s.destinationLocationId, eta: s.eta, units: s.units }, { destination: a.toLocationId, eta: a.eta, units: a.units });
        }
      }

      // The task, its message, the notification and the email.
      const text = taskMessage(ctx, { taskId: id, action: a, approverName: employee.name, approverRole: employee.role, approvedAt, why: why ?? (disruptionTitle ? `${disruptionTitle}.` : null), note: body.note ?? null });
      const title = taskTitle(ctx, a);
      await tx.insert(tasks).values({
        id, recommendationId: rec.id, actionId: a.id, assigneeId: a.assigneeId!, title, kind: a.type, instructions: text,
        dueAt: a.type === "call_customer" ? data.orders.find(o => o.id === a.forOrderIds[0])?.due ?? null : a.eta, status: "sent", shipmentId, orderIds: a.forOrderIds,
      });
      await auditWrite(tx, employee.id, "task.created", "task", id, null, { assigneeId: a.assigneeId, title });
      await tx.insert(notifications).values({ employeeId: a.assigneeId!, kind: "task.assigned", title: `${id} · ${title}`, body: text.split("\n").slice(3, 6).join(" ").trim(), taskId: id, link: `/inbox?task=${id}` });
      const assignee = emails.get(a.assigneeId!);
      if (assignee?.email) {
        const subject = text.split("\n")[0]!;
        const [row] = await tx
          .insert(outbox)
          .values({ toEmail: assignee.email, toName: assignee.name, subject, bodyText: text, bodyHtml: htmlEmail(text, `${appUrl}/inbox?task=${id}`), status: "recorded", taskId: id })
          .returning({ id: outbox.id });
        outboxIds.push(row!.id);
      }
    }

    await tx.update(recommendations).set({ status: "approved", decidedBy: employee.id, decidedAt: new Date() }).where(eq(recommendations.id, rec.id));
    await auditWrite(tx, employee.id, "recommendation.approved", "recommendation", rec.id, { status: "draft" }, { status: "approved", revision: rec.currentRevision, tasks: taskIds, note: body.note ?? null });
    // Other open plans for the same disruption (or chat) are replaced by this decision.
    const scope = rec.disruptionId ? eq(recommendations.disruptionId, rec.disruptionId) : rec.conversationId ? eq(recommendations.conversationId, rec.conversationId) : undefined;
    if (scope) await tx.update(recommendations).set({ status: "superseded" }).where(and(scope, inArray(recommendations.status, [...OPEN_STATUSES])));
    await addConversationEvent(tx, rec.conversationId, "recommendation.approved", `Approved "${rec.title}" (revision ${rec.currentRevision}) by ${employee.name} · ${taskIds.length} task${taskIds.length === 1 ? "" : "s"} sent (${taskIds.join(", ")})`);
    return { taskIds, outboxIds };
  }, database);

  return { recommendation: await getRecommendation(rec.id, database), ...value };
}

// --- reject --------------------------------------------------------------------------------------

export async function rejectRecommendation(id: string, body: { reason: string }, employee: SessionEmployee, db?: Db) {
  if (employee.role !== "manager") throw forbidden("Only the manager can reject a plan.");
  const reason = body.reason.trim();
  if (!reason) throw badRequest("Say why you reject this plan.");
  const database = db ?? (await getDb());
  const rec = await getRecommendationRow(database, id);
  if (rec.status !== "draft" && rec.status !== "stale") throw conflict(`This plan is ${rec.status}.`);
  await database.transaction(async tx => {
    await tx.update(recommendations).set({ status: "rejected", rejectReason: reason, decidedBy: employee.id, decidedAt: new Date() }).where(eq(recommendations.id, rec.id));
    await auditWrite(tx, employee.id, "recommendation.rejected", "recommendation", rec.id, { status: rec.status }, { status: "rejected", reason });
  });
  return {
    recommendation: await getRecommendation(rec.id, database),
    conversationId: rec.conversationId,
    /** The message for the agent turn that proposes again (docs/08 Reject). */
    followUp: `[${employee.name} rejected plan "${rec.title}": "${reason}"] Propose again with that constraint.`,
  };
}

// --- edit form choices ---------------------------------------------------------------------------

/** What the edit form offers: options, shipments to reroute, locations, people and orders. */
export async function editChoices(db?: Db) {
  const database = db ?? (await getDb());
  const data = await loadOpsData(database);
  const locations = new Map(data.locations.map(l => [l.id, l.name]));
  const suppliers = new Map(data.suppliers.map(s => [s.id, s.name]));
  const products = new Map(data.products.map(p => [p.id, p.name]));
  const customers = new Map(data.customers.map(c => [c.id, c.name]));
  const projection = project(data);
  return {
    dataVersion: data.settings.dataVersion,
    options: data.options.map(o => ({
      id: o.id, kind: o.kind, productId: o.productId, productName: products.get(o.productId) ?? o.productId,
      sourceName: o.supplierId ? suppliers.get(o.supplierId) ?? o.supplierId : locations.get(o.sourceLocationId ?? "") ?? o.sourceLocationId ?? "",
      destinations: o.destinations, eta: o.eta, etaLabel: timeLabel(o.eta), costPerUnit: o.costPerUnit, capacityLeft: optionCapacityLeft(data, o), shipmentId: o.shipmentId,
    })),
    shipments: data.shipments.filter(s => s.status === "scheduled" || s.status === "in_transit").map(s => ({
      id: s.id, productId: s.productId, units: s.units, destinationLocationId: s.destinationLocationId, eta: s.eta, etaLabel: timeLabel(s.eta), vehicleId: s.vehicleId,
    })),
    locations: data.locations.map(l => ({ id: l.id, name: l.name, kind: l.kind })),
    employees: data.employees.map(e => ({ id: e.id, name: e.name, role: e.role, locationId: e.locationId, onShift: e.onShift })),
    orders: projection.filter(p => !p.forecast).map(p => ({
      id: p.orderId, customerName: customers.get(p.customerId) ?? p.customerId, productId: p.productId, locationId: p.locationId, units: p.units,
      due: p.due, dueLabel: timeLabel(p.due), atRisk: p.atRisk,
    })),
    products: data.products.map(p => ({ id: p.id, name: p.name })),
    actionRoles: ACTION_ROLES,
  };
}
export type EditChoices = Awaited<ReturnType<typeof editChoices>>;
