/**
 * Plan and draft tools (docs/06-tools.md): propose_plan stores a card for the manager to approve;
 * the draft tools write text only. None of them changes operational data or sends anything.
 */
import "server-only";
import { disruptions, eq } from "@sto/db";
import { fillAction, rupees, type ValidationResult } from "@sto/shared";
import { proposePlan, loadContacts } from "../../recommendations";
import { actionInstruction, customerMessage, taskTitle } from "../../task-message";
import { defineTool, toolError, type PlannerTool } from "../tools";

function errorList(v: ValidationResult): string {
  return v.errors.map(e => `${e.actionId}.${e.field}: ${e.message}`).join("\n");
}

export const proposePlanTool = defineTool("propose_plan", {
  description:
    "Put a plan card in front of the manager. Actions come from list_options (optionId sets source, ETA and cost) or reroute a shipment; call_customer needs forOrderIds; check_stock asks someone to count stock at toLocationId (optional productId, put what to look for in instructions, units 0). Leave assigneeId empty to use the default person. The server validates every action; on errors fix them and call again. Pass previousRecommendationId to revise an earlier card. After a successful call, write 1-3 sentences explaining the card. Nothing happens until the manager approves.",
  step: "Preparing a plan card",
  timeoutMs: 15_000,
  async run(input, t) {
    let disruptionId = t.disruptionId ?? null;
    if (!disruptionId) {
      const active = await t.db.select({ id: disruptions.id }).from(disruptions).where(eq(disruptions.status, "active"));
      if (active.length === 1) disruptionId = active[0]!.id;
    }
    const result = await proposePlan(input, {
      db: t.db, conversationId: t.conversationId, messageId: t.messageId, disruptionId, createdBy: t.employee.id,
    });
    if (!result.ok) throw toolError(`The plan has problems. Fix these and call propose_plan again:\n${errorList(result.validation)}`);
    const v = result.validation;
    t.emit("recommendation", { recommendationId: result.recommendationId, revision: result.revision });
    t.addPart({ type: "recommendation", recommendationId: result.recommendationId, revision: result.revision });
    return {
      recommendationId: result.recommendationId,
      revision: result.revision,
      impact: { saved: v.saved, lost: v.lost, cost: rupees(v.totals.cost), unitsMoved: v.totals.unitsMoved, budgetLeftBefore: rupees(v.budgetLeft) },
      actions: v.actions.map(a => ({ id: a.id, type: a.type, units: a.units, to: a.toLocationId, eta: a.eta, cost: a.cost, assigneeId: a.assigneeId })),
      warnings: v.warnings.map(w => w.message),
    };
  },
});

export const draftCustomerMessageTool = defineTool("draft_customer_message", {
  description: "Draft what to tell a customer about their order (English or Hindi). Returns who to contact and the text. Nothing is sent; pass the text in propose_plan customerCalls.",
  step: "Drafting a customer message",
  async run(input, t) {
    const data = await t.data();
    if (!data.orders.some(o => o.id === input.orderId)) throw toolError(`No order ${input.orderId}. Use list_orders to find it.`);
    const msg = customerMessage({ data, contacts: await loadContacts(t.db) }, { ...input, companyName: data.settings.companyName });
    return msg;
  },
});

export const draftStaffInstructionTool = defineTool("draft_staff_instruction", {
  description: "Write the instruction a staff member will receive for one action, in the task message format. For check-inventory requests use action type check_stock with toLocationId set to the location to count (units 0). The draft is only delivered once the manager approves a plan containing it.",
  step: "Writing the instruction",
  async run(input, t) {
    const data = await t.data();
    const person = data.employees.find(e => e.id === input.assigneeId);
    if (!person) throw toolError(`No employee ${input.assigneeId}. Use find_employees.`);
    const action = fillAction(data, { ...input.action, assigneeId: input.assigneeId }, 0);
    const ctx = { data, contacts: await loadContacts(t.db) };
    return { title: taskTitle(ctx, action), instruction: actionInstruction(ctx, action), assignee: { id: person.id, name: person.name, role: person.role } };
  },
});

export const PLAN_TOOLS: PlannerTool[] = [proposePlanTool, draftCustomerMessageTool, draftStaffInstructionTool] as PlannerTool[];
