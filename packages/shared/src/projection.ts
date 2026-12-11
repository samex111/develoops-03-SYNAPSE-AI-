import { orderScores } from "./scoring.ts";
import { addHours, horizonEnd, hoursBetween, timeLabel } from "./time.ts";
import type { Arrival, Kpis, LocalTime, OpsData, OrderProjection, PlanAction } from "./types.ts";

export const stockKey = (locationId: string, productId: string) => `${locationId}|${productId}`;

/** Planned stock at the start of the horizon: on hand minus units held for approved actions. */
export function startingStock(data: OpsData): Map<string, number> {
  const stock = new Map<string, number>();
  for (const row of data.inventory) stock.set(stockKey(row.locationId, row.productId), row.onHand - row.reserved);
  return stock;
}

/** Inbound shipments that will still land (not cancelled, not yet received). */
export function shipmentArrivals(data: OpsData): Arrival[] {
  return data.shipments
    .filter(s => s.status === "scheduled" || s.status === "in_transit")
    .map(s => ({
      id: s.id,
      locationId: s.destinationLocationId,
      productId: s.productId,
      units: s.units,
      eta: s.eta,
      source: s.supplierId ?? s.sourceLocationId ?? "",
    }));
}

/**
 * Arrivals a set of plan actions would add. A transfer also takes the units out of the source
 * warehouse at the start; a reroute takes the units away from the shipment's original destination.
 */
export function actionArrivals(data: OpsData, actions: PlanAction[]): Arrival[] {
  const out: Arrival[] = [];
  const start = `${data.settings.horizonStart}T00:00`;
  for (const action of actions) {
    if (action.units <= 0 || action.type === "call_customer" || action.type === "check_stock" || action.type === "delay_order" || action.type === "split_order") continue;
    out.push({ id: action.id, locationId: action.toLocationId, productId: action.productId, units: action.units, eta: action.eta, source: action.fromLocationId ?? action.supplierId ?? "" });
    if ((action.type === "transfer" || action.type === "reallocate") && action.fromLocationId) {
      out.push({ id: action.id + ":out", locationId: action.fromLocationId, productId: action.productId, units: -action.units, eta: start, source: action.fromLocationId });
    }
    if (action.type === "reroute" && action.shipmentId) {
      const shipment = data.shipments.find(s => s.id === action.shipmentId);
      if (shipment) {
        out.push({ id: action.id + ":away", locationId: shipment.destinationLocationId, productId: shipment.productId, units: -action.units, eta: shipment.eta, source: shipment.id });
      }
    }
  }
  return out;
}

interface DemandRow {
  orderId: string;
  customerId: string;
  productId: string;
  locationId: string;
  units: number;
  due: LocalTime;
  locked: boolean;
  priority: number;
  forecast: boolean;
}

/** Open customer orders plus walk-in forecast (12:00 each day, lowest priority), in walking order. */
export function demandRows(data: OpsData): DemandRow[] {
  const scores = orderScores(data);
  const rows: DemandRow[] = data.orders
    .filter(o => o.status === "open")
    .map(o => ({
      orderId: o.id, customerId: o.customerId, productId: o.productId, locationId: o.locationId,
      units: o.units, due: o.due, locked: o.locked, priority: scores.get(o.id)?.total ?? 0, forecast: false,
    }));
  for (const f of data.forecast) {
    if (f.units <= 0) continue;
    rows.push({
      orderId: `FC:${f.locationId}:${f.productId}:${f.date}`, customerId: "", productId: f.productId, locationId: f.locationId,
      units: f.units, due: `${f.date.slice(0, 10)}T12:00`, locked: false, priority: -1, forecast: true,
    });
  }
  // Orders by due, then priority (only breaks ties at the same minute), then id.
  return rows.sort((a, b) => a.due.localeCompare(b.due) || b.priority - a.priority || a.orderId.localeCompare(b.orderId));
}

/**
 * Walk orders in due order per location and product. Arrivals land at their ETA; an order is filled
 * whole or not at all, and an unfilled order leaves its stock for later ones.
 */
export function project(data: OpsData, extra: Arrival[] = []): OrderProjection[] {
  const stock = startingStock(data);
  const arrivals = [...shipmentArrivals(data), ...extra].sort((a, b) => a.eta.localeCompare(b.eta) || b.units - a.units);
  const rows = demandRows(data);
  const counted = new Map<string, number>();
  let next = 0;
  const end = horizonEnd(data.settings.horizonStart, data.settings.horizonDays);

  const result = rows.map(row => {
    while (next < arrivals.length && arrivals[next]!.eta <= row.due) {
      const a = arrivals[next++]!;
      const key = stockKey(a.locationId, a.productId);
      stock.set(key, (stock.get(key) ?? 0) + a.units);
      if (a.units > 0) counted.set(key, (counted.get(key) ?? 0) + a.units);
    }
    const key = stockKey(row.locationId, row.productId);
    const available = Math.max(0, stock.get(key) ?? 0);
    const atRisk = available < row.units;
    if (!atRisk) stock.set(key, (stock.get(key) ?? 0) - row.units);
    const projection: OrderProjection = {
      orderId: row.orderId, customerId: row.customerId, productId: row.productId, locationId: row.locationId,
      units: row.units, due: row.due, locked: row.locked, priority: row.priority, forecast: row.forecast,
      available, atRisk, short: atRisk ? row.units - available : 0,
      lateByHours: null, coverableAt: null, state: atRisk ? "not_filled" : "covered",
      arrivalsCounted: counted.get(key) ?? 0,
    };
    return projection;
  });

  // Late-by: the first arrival after `due` (within the horizon) at which the stock left for the
  // order plus later arrivals at that location would cover it.
  for (const p of result) {
    if (!p.atRisk) continue;
    let have = p.available;
    for (const a of arrivals) {
      if (a.eta <= p.due || a.eta > end || a.locationId !== p.locationId || a.productId !== p.productId) continue;
      have += a.units;
      if (have >= p.units) {
        p.coverableAt = a.eta;
        p.lateByHours = Math.round(hoursBetween(p.due, a.eta) * 10) / 10;
        p.state = "late";
        break;
      }
    }
  }
  return result;
}

export function budgetSpent(data: OpsData): number {
  return data.shipments.filter(s => s.origin === "approved_task" && s.status !== "cancelled").reduce((t, s) => t + s.cost, 0);
}

export function budgetLeft(data: OpsData): number {
  return Math.max(0, data.settings.disruptionBudget - budgetSpent(data));
}

export function computeKpis(data: OpsData, projection: OrderProjection[]): Kpis {
  const orders = new Map(data.orders.map(o => [o.id, o]));
  const atRisk = projection.filter(p => p.atRisk && !p.forecast);
  const first = atRisk[0];
  const spent = budgetSpent(data);
  return {
    ordersAtRisk: atRisk.length,
    unitsShort: atRisk.reduce((t, p) => t + p.short, 0),
    valueAtRisk: atRisk.reduce((t, p) => t + p.units * (orders.get(p.orderId)?.unitPrice ?? 0), 0),
    firstBreach: first ? { orderId: first.orderId, customerId: first.customerId, locationId: first.locationId, due: first.due, short: first.short } : null,
    budget: data.settings.disruptionBudget,
    budgetSpent: spent,
    budgetLeft: Math.max(0, data.settings.disruptionBudget - spent),
    ordersTotal: projection.filter(p => !p.forecast).length,
  };
}

export interface TimelinePoint {
  t: LocalTime;
  label: string;
  onHand: number;
  demandCumulative: number;
  arrivals: number;
  dueOrders: string[];
  shortOrders: string[];
  short: number;
}

/** Stock over time at one location for one product: a point at the start and at every arrival or due time. */
export function stockTimeline(data: OpsData, locationId: string, productId: string, extra: Arrival[] = []): TimelinePoint[] {
  const projection = project(data, extra);
  const key = stockKey(locationId, productId);
  let onHand = startingStock(data).get(key) ?? 0;
  let demand = 0;
  const start = `${data.settings.horizonStart}T00:00`;
  const events = new Map<string, TimelinePoint>();
  const point = (t: LocalTime) => {
    let p = events.get(t);
    if (!p) {
      p = { t, label: timeLabel(t), onHand: 0, demandCumulative: 0, arrivals: 0, dueOrders: [], shortOrders: [], short: 0 };
      events.set(t, p);
    }
    return p;
  };
  point(start);
  const arrivals = [...shipmentArrivals(data), ...extra].filter(a => a.locationId === locationId && a.productId === productId);
  for (const a of arrivals) point(a.eta).arrivals += a.units;
  const orders = projection.filter(p => p.locationId === locationId && p.productId === productId);
  for (const o of orders) point(o.due).dueOrders.push(o.orderId);

  const times = [...events.keys()].sort();
  for (const t of times) {
    const p = events.get(t)!;
    onHand += p.arrivals;
    for (const id of p.dueOrders) {
      const o = orders.find(x => x.orderId === id)!;
      demand += o.units;
      if (o.atRisk) {
        p.shortOrders.push(id);
        p.short += o.short;
      } else onHand -= o.units;
    }
    p.onHand = Math.max(0, onHand);
    p.demandCumulative = demand;
  }
  return times.map(t => events.get(t)!);
}

/** The days of the planning horizon, `YYYY-MM-DD`. */
export function horizonDays(data: OpsData): string[] {
  const days: string[] = [];
  for (let i = 0; i < data.settings.horizonDays; i++) days.push(addHours(`${data.settings.horizonStart}T00:00`, i * 24).slice(0, 10));
  return days;
}
