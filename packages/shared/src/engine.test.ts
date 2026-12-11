import { describe, expect, it } from "vitest";
import { seedOpsData } from "../../db/src/seed/seed-data.ts";
import {
  applyChanges, applyEffects, buildPlan, callList, comparePlans, computeKpis, disruptionEffects, project,
  stockTimeline, validateActions, type OpsData,
} from "./index.ts";

const paused = (): OpsData => applyChanges(seedOpsData(), [{ kind: "supplier_shutdown", id: "S-CCS", value: 7 }]);
const withBudget = (d: OpsData, budget: number) => applyChanges(d, [{ kind: "budget", value: budget }]);
const atRisk = (d: OpsData) => project(d).filter(p => p.atRisk).map(p => p.orderId);

describe("projection", () => {
  it("covers every order with no disruption", () => {
    expect(atRisk(seedOpsData())).toEqual([]);
  });

  it("supplier pause cancels PO-461 and PO-462 and puts PU-216, PU-218, PU-219 at risk", () => {
    const d = paused();
    expect(d.shipments.filter(s => s.status === "cancelled").map(s => s.id)).toEqual(["PO-461", "PO-462"]);
    expect(atRisk(d)).toEqual(["PU-216", "PU-218", "PU-219"]);
    const kpis = computeKpis(d, project(d));
    expect(kpis.firstBreach).toMatchObject({ orderId: "PU-216", locationId: "rau", due: "2027-03-26T12:00", short: 6 });
  });

  it("computes late-by from a later arrival", () => {
    const d = paused();
    d.shipments.push({ ...d.shipments[0]!, id: "PO-900", status: "scheduled", destinationLocationId: "rau", units: 10, dispatchAt: "2027-03-26T20:00", eta: "2027-03-27T08:00" });
    const p216 = project(d).find(p => p.orderId === "PU-216")!;
    expect(p216.state).toBe("late");
    expect(p216.lateByHours).toBe(20);
  });

  it("builds a stock timeline with shortages at due times", () => {
    const points = stockTimeline(paused(), "rau", "P-USBC-1M");
    expect(points[0]!.onHand).toBe(10);
    const due216 = points.find(p => p.dueOrders.includes("PU-216"))!;
    expect(due216.shortOrders).toContain("PU-216");
  });

  it("applies a disruption as reversible effects", () => {
    const seed = seedOpsData();
    const effects = disruptionEffects(seed, { type: "supplier_shutdown", entityType: "supplier", entityId: "S-CCS", startsAt: "2027-03-25T00:00", endsAt: "2027-04-01T00:00", magnitude: { days: 7 } });
    const after = applyEffects(seed, effects);
    expect(atRisk(after)).toHaveLength(3);
    expect(atRisk(applyEffects(after, effects, "revert"))).toEqual([]);
  });
});

describe("planner", () => {
  // Q-31 (Malwa, ₹30, 27 Mar 09:00) is cheaper than Palasia and lands in time for PU-218 and PU-219,
  // so the full rescue is ₹620 (12 depot @ ₹20 + 10 Malwa @ ₹30 + 2 Palasia @ ₹40), not the starter's ₹720.
  it("full budget, most-orders saves everything at the lowest cost", () => {
    const plan = buildPlan(paused(), "most-orders");
    expect(plan.lost).toEqual([]);
    expect(plan.cost).toBe(620);
  });

  it("₹500 makes most-orders and earliest-deadline disagree", () => {
    const d = withBudget(paused(), 500);
    const most = buildPlan(d, "most-orders");
    const earliest = buildPlan(d, "earliest-deadline");
    expect([...most.saved].sort()).toEqual(["PU-216", "PU-219"]);
    expect(most.cost).toBe(300);
    expect([...earliest.saved].sort()).toEqual(["PU-216", "PU-218"]);
    expect(earliest.cost).toBe(360);
    expect(callList(d, most).map(c => c.orderId)).toEqual(["PU-218"]);
    const comparison = comparePlans(d);
    expect(comparison.tradeoff).not.toBeNull();
  });

  it("a locked order wins over the strategy at ₹500", () => {
    const d = withBudget(paused(), 500);
    for (const strategy of ["most-orders", "customer-priority", "earliest-deadline", "most-units", "lowest-cost"] as const) {
      expect(buildPlan(d, strategy, { lockedOrderIds: ["PU-218"] }).saved).toContain("PU-218");
    }
  });

  it("customer priority prefers Rahul Industries and Gupta Telecom over Indore Tech Hub", () => {
    const plan = buildPlan(withBudget(paused(), 500), "customer-priority");
    expect([...plan.saved].sort()).toEqual(["PU-216", "PU-218"]);
  });

  it("delaying the depot transfer past PU-216's due switches PU-216 to Palasia", () => {
    const d = applyChanges(paused(), [{ kind: "option_eta", id: "Q-17", value: "2027-03-26T13:00" }]);
    const plan = buildPlan(d, "most-orders");
    const for216 = plan.actions.filter(a => a.forOrderIds.includes("PU-216"));
    expect(for216.every(a => a.optionId !== "Q-17")).toBe(true);
    expect(plan.saved).toContain("PU-216");
  });

  it("moving PU-216 to 09:00 means nothing lands in time", () => {
    const d = applyChanges(paused(), [{ kind: "order_due", id: "PU-216", value: "2027-03-26T09:00" }]);
    for (const strategy of ["most-orders", "customer-priority", "earliest-deadline"] as const) {
      expect(buildPlan(d, strategy).lost).toContain("PU-216");
    }
    const p = project(d).find(x => x.orderId === "PU-216")!;
    expect(p.atRisk).toBe(true);
  });
});

describe("edit validation", () => {
  const d = paused();
  const base = { type: "transfer" as const, optionId: "Q-17", toLocationId: "rau", forOrderIds: ["PU-216"], assigneeId: "E-IMRAN" };

  it("accepts a valid transfer and computes impact", () => {
    const r = validateActions(d, [{ ...base, units: 6 }]);
    expect(r.errors).toEqual([]);
    expect(r.saved).toContain("PU-216");
    expect(r.totals.cost).toBe(120);
  });
  it("rejects more units than stock", () => {
    const r = validateActions(d, [{ ...base, units: 13 }]);
    expect(r.errors.some(e => e.field === "units")).toBe(true);
  });
  it("rejects more than option capacity", () => {
    const r = validateActions(d, [{ type: "buy", optionId: "Q-31", units: 11, toLocationId: "rau", forOrderIds: ["PU-218"], assigneeId: "E-NEHA" }]);
    expect(r.errors.some(e => e.message.includes("capacity"))).toBe(true);
  });
  it("rejects going over budget", () => {
    const r = validateActions(withBudget(d, 100), [{ ...base, units: 6 }]);
    expect(r.errors.some(e => e.field === "cost")).toBe(true);
  });
  it("warns when the ETA is after the due time", () => {
    const r = validateActions(d, [{ type: "buy", optionId: "Q-31", units: 6, toLocationId: "rau", forOrderIds: ["PU-216"], assigneeId: "E-NEHA" }]);
    expect(r.warnings.some(w => w.message.includes("Won't arrive in time for PU-216"))).toBe(true);
  });
  it("rejects an off-shift assignee and fills a default one", () => {
    expect(validateActions(d, [{ ...base, units: 6, assigneeId: "E-DEEPAK" }]).errors.some(e => e.field === "assigneeId")).toBe(true);
    const r = validateActions(d, [{ ...base, units: 6, assigneeId: null }]);
    expect(r.actions[0]!.assigneeId).toBe("E-IMRAN");
  });
});

describe("check_stock action", () => {
  it("needs no option, units or orders, costs nothing and picks the warehouse supervisor", () => {
    const d = seedOpsData();
    const warehouse = d.locations.find(l => l.kind === "warehouse")!;
    const r = validateActions(d, [{ type: "check_stock", units: 0, toLocationId: warehouse.id, forOrderIds: [], instructions: "Count USB-C cables" }]);
    expect(r.errors).toEqual([]);
    expect(r.totals).toMatchObject({ cost: 0, unitsMoved: 0 });
    const person = d.employees.find(e => e.id === r.actions[0]!.assigneeId);
    expect(person?.role).toBe("warehouse_supervisor");
  });
});
