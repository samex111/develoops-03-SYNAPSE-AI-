/**
 * Input schemas for every planner tool (docs/06-tools.md), one zod schema per tool name.
 * Pattern from Aceraa `tutorToolInputs`: the server tools, the UI and tests share these.
 * Browser-safe: no Node imports.
 */
import { z } from "zod";
import { STRATEGY_IDS } from "../types.ts";

const id = z.string().min(1).max(80);
const localTime = z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/, "use YYYY-MM-DD or YYYY-MM-DDTHH:MM");
const cursor = z.string().max(20).optional();
const limit = z.number().int().min(1).max(50).optional();
const strategy = z.enum(STRATEGY_IDS);
const tier = z.enum(["strategic", "key", "standard"]);
const role = z.enum(["manager", "purchasing", "warehouse_supervisor", "driver", "shop_staff"]);
const actionType = z.enum(["transfer", "buy", "expedite", "reroute", "reallocate", "delay_order", "split_order", "call_customer", "check_stock"]);

export const planActionInputSchema = z.object({
  type: actionType,
  optionId: id.nullish(),
  shipmentId: id.nullish(),
  /** Only for reallocate, which has no option: the product and the location giving stock. */
  productId: id.nullish(),
  fromLocationId: id.nullish(),
  units: z.number().int().min(0).max(100_000),
  toLocationId: id,
  forOrderIds: z.array(id).max(20),
  assigneeId: id.nullish(),
  instructions: z.string().max(600).nullish(),
});
export type PlanActionToolInput = z.infer<typeof planActionInputSchema>;

export const SIMULATE_CHANGE_KINDS = [
  "order_due", "order_units", "option_eta", "option_capacity", "option_cost", "budget", "shipment_delay", "supplier_capacity_pct", "stock_adjust",
] as const;

export const chartKindSchema = z.enum(["stock_timeline", "bar", "line", "kpi"]);

export const plannerToolInputs = {
  // --- read ---------------------------------------------------------------------------------
  get_risk_overview: z.object({ disruptionId: id.optional(), locationId: id.optional(), productId: id.optional() }),
  list_orders: z.object({
    status: z.enum(["at_risk", "covered", "all"]).optional(),
    locationId: id.optional(),
    customerId: id.optional(),
    dueBefore: localTime.optional(),
    cursor,
    limit,
  }),
  get_order: z.object({ orderId: id }),
  get_inventory: z.object({ locationId: id.optional(), productId: id.optional() }),
  get_stock_timeline: z.object({ locationId: id, productId: id, from: localTime.optional(), to: localTime.optional() }),
  list_suppliers: z.object({ productId: id.optional(), status: z.enum(["active", "paused", "blocked"]).optional() }),
  list_options: z.object({ productId: id.optional(), toLocationId: id.optional(), kind: z.enum(["warehouse_transfer", "backup_supplier", "expedite", "reroute"]).optional() }),
  get_customer: z.object({ customerId: id }),
  list_customers: z.object({ tier: tier.optional(), hasOrdersAtRisk: z.boolean().optional(), cursor, limit }),
  find_employees: z.object({ role: role.optional(), locationId: id.optional(), onShift: z.boolean().optional(), skill: z.string().max(40).optional() }),
  list_vehicles: z.object({ status: z.enum(["available", "in_transit", "maintenance"]).optional(), locationId: id.optional() }),
  get_decisions: z.object({ disruptionId: id.optional(), limit }),
  list_disruptions: z.object({ status: z.enum(["active", "resolved"]).optional() }),

  // --- analysis -----------------------------------------------------------------------------
  compare_plans: z.object({
    strategies: z.array(strategy).min(1).max(STRATEGY_IDS.length).optional(),
    budget: z.number().min(0).max(10_000_000).optional(),
    lockedOrderIds: z.array(id).max(50).optional(),
    excludeOptionIds: z.array(id).max(50).optional(),
    mustUseOptionIds: z.array(id).max(50).optional(),
  }),
  simulate_change: z.object({
    changes: z.array(z.object({ kind: z.enum(SIMULATE_CHANGE_KINDS), id: id.optional(), value: z.union([z.number(), z.string()]) })).min(1).max(10),
    strategy: strategy.optional(),
  }),
  score_customers: z.object({
    weights: z.object({
      tier: z.number().min(0).max(10),
      tenure: z.number().min(0).max(10),
      margin: z.number().min(0).max(10),
      value: z.number().min(0).max(10),
      penalty: z.number().min(0).max(10),
      locked: z.number().min(0).max(1000),
    }).partial().optional(),
  }),
  inspect_upload: z.object({ importId: id }),

  // --- UI -----------------------------------------------------------------------------------
  display_chart: z.object({
    kind: chartKindSchema,
    title: z.string().min(1).max(120),
    sourceId: id,
    series: z.array(z.object({ dataKey: z.string().max(40), label: z.string().max(60), type: z.enum(["bar", "line", "area"]).optional(), yAxis: z.enum(["left", "right"]).optional() })).max(6).optional(),
    xKey: z.string().max(40).optional(),
    valueFormat: z.enum(["number", "rupees", "units", "hours"]).optional(),
  }),
  display_table: z.object({
    title: z.string().min(1).max(120),
    columns: z.array(z.object({ key: z.string().max(40), label: z.string().max(60), format: z.enum(["text", "number", "rupees", "time"]).optional() })).min(1).max(10),
    sourceId: id.optional(),
    rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))).max(20).optional(),
  }),
  update_brief: z.object({
    disruptionId: id,
    summary: z.string().min(1).max(280),
    highlightOrderIds: z.array(id).max(20).optional(),
    tab: z.enum(["overview", "orders", "options", "plans", "activity"]).optional(),
  }),
  propose_plan: z.object({
    strategy,
    title: z.string().min(1).max(120),
    actions: z.array(planActionInputSchema).min(1).max(20),
    rationale: z.string().max(600),
    customerCalls: z.array(z.object({ orderId: id, message: z.string().max(600) })).max(20).optional(),
    previousRecommendationId: id.optional(),
  }),
  clarification: z.object({ question: z.string().min(1).max(300), options: z.array(z.string().min(1).max(120)).min(2).max(5).optional() }),
  suggest_follow_ups: z.object({ suggestions: z.array(z.string().min(1).max(120)).min(1).max(3) }),
  propose_import_mapping: z.object({ importId: id, target: z.string().max(40), mapping: z.record(z.string(), z.string()) }),

  // --- message drafts -----------------------------------------------------------------------
  draft_customer_message: z.object({
    orderId: id,
    situation: z.enum(["late", "partial", "not_filled", "on_time_after_change"]),
    newTime: localTime.optional(),
    tone: z.enum(["formal", "friendly"]).optional(),
    language: z.enum(["en", "hi"]).optional(),
  }),
  draft_staff_instruction: z.object({ action: planActionInputSchema, assigneeId: id }),
} as const;

export type PlannerToolName = keyof typeof plannerToolInputs;
export type PlannerToolInput<N extends PlannerToolName> = z.infer<(typeof plannerToolInputs)[N]>;
export const PLANNER_TOOL_NAMES = Object.keys(plannerToolInputs) as PlannerToolName[];
