import type { OpsData } from "@sto/shared";
import type * as t from "../schema.ts";

type Row<T extends { $inferInsert: unknown }> = T["$inferInsert"];

/** Everything `writeSeed` inserts. The starter and the extended demo are both one of these. */
export interface SeedProfile {
  settings: Omit<Row<typeof t.settings>, "id">;
  products: Row<typeof t.products>[];
  locations: Row<typeof t.locations>[];
  inventory: Row<typeof t.inventory>[];
  suppliers: Row<typeof t.suppliers>[];
  supplierProducts: Row<typeof t.supplierProducts>[];
  shipments: Row<typeof t.inboundShipments>[];
  options: Row<typeof t.options>[];
  customers: Row<typeof t.customers>[];
  orders: Row<typeof t.orders>[];
  employees: Row<typeof t.employees>[];
  vehicles: Row<typeof t.vehicles>[];
  forecast: Row<typeof t.forecastDemand>[];
}

/** The profile as the engine sees it (for tests, checks and a fresh database). */
export function profileOpsData(p: SeedProfile): OpsData {
  return structuredClone({
    settings: p.settings,
    products: p.products,
    locations: p.locations.map(({ address: _a, ...l }) => l),
    inventory: p.inventory,
    suppliers: p.suppliers.map(s => ({ id: s.id, name: s.name, kind: s.kind, status: s.status ?? "active" })),
    shipments: p.shipments,
    options: p.options.map(({ notes: _n, ...o }) => o),
    customers: p.customers.map(c => ({ id: c.id, name: c.name, tier: c.tier ?? "standard", customerSince: c.customerSince, marginPct: c.marginPct ?? 0 })),
    orders: p.orders.map(({ kind: _k, notes: _n, ...o }) => o),
    employees: p.employees.map(e => ({ id: e.id, name: e.name, role: e.role, locationId: e.locationId ?? null, onShift: e.onShift ?? true })),
    vehicles: p.vehicles,
    forecast: p.forecast.map(f => ({ locationId: f.locationId, productId: f.productId, date: f.date, units: f.units })),
  }) as unknown as OpsData;
}
