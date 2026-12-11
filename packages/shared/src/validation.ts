import { OPTION_ACTION, optionCapacityLeft, type OrderImpact } from "./planner.ts";
import { actionArrivals, budgetLeft, project, startingStock, stockKey } from "./projection.ts";
import { timeLabel } from "./time.ts";
import type { ActionType, Employee, EmployeeRole, OpsData, PlanAction } from "./types.ts";

/** What the agent or the edit form sends; the server fills the rest from the option. */
export interface PlanActionInput {
  id?: string;
  type: ActionType;
  optionId?: string | null;
  shipmentId?: string | null;
  productId?: string | null;
  units: number;
  fromLocationId?: string | null;
  toLocationId: string;
  forOrderIds: string[];
  assigneeId?: string | null;
  instructions?: string | null;
  eta?: string | null;
}

export interface FieldIssue {
  actionId: string;
  field: string;
  message: string;
}

export interface ValidationResult {
  actions: PlanAction[];
  errors: FieldIssue[];
  warnings: FieldIssue[];
  impact: OrderImpact[];
  totals: { saved: number; lost: number; cost: number; unitsMoved: number };
  saved: string[];
  lost: string[];
  budgetLeft: number;
  dataVersion: number;
}

/** Roles that can carry out each kind of action. */
export const ACTION_ROLES: Record<ActionType, EmployeeRole[]> = {
  transfer: ["warehouse_supervisor", "manager"],
  reallocate: ["warehouse_supervisor", "shop_staff", "manager"],
  buy: ["purchasing", "manager"],
  expedite: ["purchasing", "manager"],
  reroute: ["driver", "manager"],
  delay_order: ["shop_staff", "manager"],
  split_order: ["shop_staff", "manager"],
  call_customer: ["shop_staff", "manager"],
  check_stock: ["warehouse_supervisor", "shop_staff", "manager"],
};

/**
 * The default person for an action: an on-shift supervisor at the source warehouse for transfers,
 * purchasing for buys, the vehicle's driver for reroutes, shop staff at the order's location for calls.
 */
export function defaultAssignee(data: OpsData, action: Pick<PlanAction, "type" | "fromLocationId" | "toLocationId" | "optionId">): Employee | null {
  const onShift = data.employees.filter(e => e.onShift);
  const pick = (role: EmployeeRole, locationId?: string | null) =>
    onShift.find(e => e.role === role && (!locationId || e.locationId === locationId)) ?? onShift.find(e => e.role === role) ?? null;
  switch (action.type) {
    case "transfer":
    case "reallocate":
      return pick("warehouse_supervisor", action.fromLocationId);
    case "buy":
    case "expedite":
      return pick("purchasing");
    case "reroute": {
      const option = data.options.find(o => o.id === action.optionId);
      const vehicle = data.vehicles.find(v => v.id === option?.vehicleId);
      const driver = onShift.find(e => e.id === vehicle?.driverEmployeeId);
      return driver ?? pick("driver");
    }
    case "check_stock": {
      const kind = data.locations.find(l => l.id === action.toLocationId)?.kind;
      return kind === "warehouse" ? pick("warehouse_supervisor", action.toLocationId) : pick("shop_staff", action.toLocationId);
    }
    default:
      return pick("shop_staff", action.toLocationId);
  }
}

/** Fill ETA, cost, product and source from the option; keep what the caller chose. */
export function fillAction(data: OpsData, input: PlanActionInput, index: number): PlanAction {
  const option = input.optionId ? data.options.find(o => o.id === input.optionId) : undefined;
  const shipment = input.shipmentId ? data.shipments.find(s => s.id === input.shipmentId) : undefined;
  const order = data.orders.find(o => input.forOrderIds.includes(o.id));
  const type = input.type;
  const units = Math.max(0, Math.round(input.units || 0));
  const base: PlanAction = {
    id: input.id || `A${index + 1}`,
    type,
    optionId: option?.id ?? input.optionId ?? null,
    shipmentId: option?.shipmentId ?? shipment?.id ?? input.shipmentId ?? null,
    productId: option?.productId ?? shipment?.productId ?? input.productId ?? order?.productId ?? "",
    units: type === "call_customer" || type === "check_stock" ? 0 : units,
    fromLocationId: option?.sourceLocationId ?? shipment?.sourceLocationId ?? input.fromLocationId ?? null,
    supplierId: option?.supplierId ?? shipment?.supplierId ?? null,
    toLocationId: input.toLocationId,
    forOrderIds: [...new Set(input.forOrderIds)],
    eta: option?.eta ?? input.eta ?? shipment?.eta ?? order?.due ?? `${data.settings.horizonStart}T00:00`,
    cost: option && type !== "call_customer" && type !== "check_stock" ? units * option.costPerUnit : 0,
    assigneeId: input.assigneeId ?? null,
    instructions: input.instructions ?? null,
  };
  if (!base.assigneeId) base.assigneeId = defaultAssignee(data, base)?.id ?? null;
  return base;
}

/**
 * Validate a set of actions against current data with the same rules as planning: stock that
 * exists, option capacity, budget, arrival before due, assignee on shift with a suitable role.
 */
export function validateActions(data: OpsData, inputs: PlanActionInput[]): ValidationResult {
  const actions = inputs.map((input, i) => fillAction(data, input, i));
  const errors: FieldIssue[] = [];
  const warnings: FieldIssue[] = [];
  const err = (a: PlanAction, field: string, message: string) => errors.push({ actionId: a.id, field, message });
  const orders = new Map(data.orders.map(o => [o.id, o]));
  const usedOnOption = new Map<string, number>();
  const usedFromSource = new Map<string, number>();
  const stock = startingStock(data);
  const suppliers = new Map(data.suppliers.map(s => [s.id, s]));

  for (const a of actions) {
    for (const id of a.forOrderIds) {
      const order = orders.get(id);
      if (!order) err(a, "forOrderIds", `No order ${id}.`);
      else if (a.type !== "call_customer" && a.type !== "check_stock" && order.productId !== a.productId) err(a, "forOrderIds", `${id} is for a different product.`);
    }
    if (!data.locations.some(l => l.id === a.toLocationId)) err(a, "toLocationId", `No location ${a.toLocationId}.`);

    if (a.type === "call_customer" || a.type === "delay_order" || a.type === "split_order") {
      if (!a.forOrderIds.length) err(a, "forOrderIds", "Pick the order this is about.");
    } else if (a.type === "check_stock") {
      if (a.productId && !data.products.some(p => p.id === a.productId)) err(a, "productId", `No product ${a.productId}.`);
    } else {
      if (!Number.isInteger(a.units) || a.units < 1) err(a, "units", "Enter a whole number of units, at least 1.");
      const option = a.optionId ? data.options.find(o => o.id === a.optionId) : undefined;
      if (a.type !== "reallocate" && !option) err(a, "optionId", a.optionId ? `No option ${a.optionId}.` : "Pick a source (option).");
      if (option) {
        if (OPTION_ACTION[option.kind] !== a.type) err(a, "type", `${option.id} is a ${option.kind.replace("_", " ")}, not a ${a.type}.`);
        if (!option.destinations.includes(a.toLocationId)) err(a, "toLocationId", `${option.id} cannot deliver to ${a.toLocationId}.`);
        if (option.supplierId && suppliers.get(option.supplierId)?.status !== "active") err(a, "optionId", `${suppliers.get(option.supplierId)?.name ?? option.supplierId} is ${suppliers.get(option.supplierId)?.status ?? "unknown"}.`);
        const used = usedOnOption.get(option.id) ?? 0;
        const left = optionCapacityLeft(data, option, used);
        if (a.units > left) err(a, "units", `${option.id} has only ${left} units of capacity left.`);
        usedOnOption.set(option.id, used + a.units);
      }
      if ((a.type === "transfer" || a.type === "reallocate") && a.fromLocationId) {
        const key = stockKey(a.fromLocationId, a.productId);
        const used = usedFromSource.get(key) ?? 0;
        const have = (stock.get(key) ?? 0) - used;
        if (a.units > have) err(a, "units", `Only ${Math.max(0, have)} units available at ${a.fromLocationId}.`);
        usedFromSource.set(key, used + a.units);
      }
      for (const id of a.forOrderIds) {
        const order = orders.get(id);
        if (order && a.eta > order.due) warnings.push({ actionId: a.id, field: "eta", message: `Won't arrive in time for ${id} (arrives ${timeLabel(a.eta)}, due ${timeLabel(order.due)}).` });
      }
    }

    if (a.assigneeId) {
      const person = data.employees.find(e => e.id === a.assigneeId);
      if (!person) err(a, "assigneeId", `No employee ${a.assigneeId}.`);
      else {
        if (!person.onShift) err(a, "assigneeId", `${person.name} is not on shift.`);
        if (!ACTION_ROLES[a.type].includes(person.role)) err(a, "assigneeId", `${person.name} (${person.role.replace("_", " ")}) cannot do a ${a.type.replace("_", " ")}.`);
      }
    } else err(a, "assigneeId", "Pick someone to do this.");
  }

  const cost = actions.reduce((t, a) => t + a.cost, 0);
  const left = budgetLeft(data);
  if (cost > left && actions[0]) err(actions[0], "cost", `Plan costs ₹${cost}, budget left is ₹${left}.`);

  const before = project(data);
  const after = project(data, actionArrivals(data, actions));
  const impact: OrderImpact[] = before.filter(p => !p.forecast).map(p => {
    const x = after.find(a => a.orderId === p.orderId)!;
    return { orderId: p.orderId, customerId: p.customerId, locationId: p.locationId, due: p.due, units: p.units, before: p.state, after: x.state, lateByHours: x.lateByHours, short: x.short };
  });
  const atRisk = before.filter(p => p.atRisk && !p.forecast);
  const saved = atRisk.filter(p => after.find(a => a.orderId === p.orderId)?.atRisk === false).map(p => p.orderId);
  const lost = [
    ...atRisk.filter(p => !saved.includes(p.orderId)).map(p => p.orderId),
    // Orders that were fine before but this plan breaks (stock moved away).
    ...before.filter(p => !p.atRisk && !p.forecast && after.find(a => a.orderId === p.orderId)?.atRisk).map(p => p.orderId),
  ];
  for (const id of lost) {
    const was = before.find(p => p.orderId === id);
    if (was && !was.atRisk && actions[0]) warnings.push({ actionId: actions[0].id, field: "impact", message: `This plan leaves ${id} short.` });
  }
  return {
    actions, errors, warnings, impact, saved, lost,
    totals: { saved: saved.length, lost: lost.length, cost, unitsMoved: actions.reduce((t, a) => t + a.units, 0) },
    budgetLeft: left,
    dataVersion: data.settings.dataVersion,
  };
}
