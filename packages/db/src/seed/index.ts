import { sql } from "drizzle-orm";
import type { Db } from "../client.ts";
import * as t from "../schema.ts";
import * as seed from "./seed-data.ts";
import { extendedProfile } from "./seed-extended.ts";
import type { SeedProfile } from "./profiles.ts";
import { SETTINGS_ID } from "../ops.ts";

export * from "./seed-data.ts";
export { profileOpsData, type SeedProfile } from "./profiles.ts";

const ALL_TABLES = [
  "agent_run_events", "agent_runs", "tool_artifacts", "messages", "conversations",
  "recommendation_revisions", "recommendations", "tasks", "notifications", "outbox", "audit_log", "imports",
  "disruption_effects", "disruptions",
  "inventory", "supplier_products", "inbound_shipments", "options", "orders", "forecast_demand",
  "customers", "vehicles", "employees", "suppliers", "locations", "products", "settings",
];

/** Chat history. No foreign keys into the operational tables, so it can survive a reset. */
const CHAT_TABLES = ["agent_run_events", "agent_runs", "tool_artifacts", "messages", "conversations"];

/** The small starter scenario the docs and tests pin. */
export const starterProfile: SeedProfile = {
  settings: seed.SEED_SETTINGS,
  products: [seed.SEED_PRODUCT],
  locations: seed.SEED_LOCATIONS,
  inventory: seed.SEED_INVENTORY,
  suppliers: seed.SEED_SUPPLIERS,
  supplierProducts: seed.SEED_SUPPLIER_PRODUCTS,
  shipments: seed.SEED_SHIPMENTS,
  options: seed.SEED_OPTIONS,
  customers: seed.SEED_CUSTOMERS,
  orders: seed.SEED_ORDERS,
  employees: seed.SEED_EMPLOYEES,
  vehicles: seed.SEED_VEHICLES,
  forecast: [],
};

export const SEED_PROFILES = { starter: starterProfile, extended: extendedProfile } as const;
export type SeedProfileName = keyof typeof SEED_PROFILES;

/** `SEED_PROFILE=extended` picks the fuller demo; anything else is the starter. */
export function seedProfileFromEnv(): SeedProfileName {
  return process.env.SEED_PROFILE === "extended" ? "extended" : "starter";
}

/**
 * Wipe everything and write the seed. Used by `db:setup` on an empty database and by "Reset demo".
 * `keepChats` leaves the conversation history untouched so a reset never empties the sidebar.
 */
export async function writeSeed(db: Db, opts: { keepChats?: boolean; profile?: SeedProfileName } = {}): Promise<void> {
  const p = SEED_PROFILES[opts.profile ?? "starter"];
  const tables = opts.keepChats ? ALL_TABLES.filter(n => !CHAT_TABLES.includes(n)) : ALL_TABLES;
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`TRUNCATE ${tables.map(n => `"${n}"`).join(", ")} RESTART IDENTITY CASCADE`));
    await tx.insert(t.settings).values({ id: SETTINGS_ID, ...p.settings });
    await tx.insert(t.products).values(p.products);
    await tx.insert(t.locations).values(p.locations);
    await tx.insert(t.inventory).values(p.inventory);
    await tx.insert(t.suppliers).values(p.suppliers);
    await tx.insert(t.supplierProducts).values(p.supplierProducts);
    await tx.insert(t.inboundShipments).values(p.shipments);
    await tx.insert(t.options).values(p.options);
    await tx.insert(t.customers).values(p.customers);
    await tx.insert(t.orders).values(p.orders);
    await tx.insert(t.employees).values(p.employees);
    await tx.insert(t.vehicles).values(p.vehicles);
    if (p.forecast.length) await tx.insert(t.forecastDemand).values(p.forecast);
  });
}

export async function isSeeded(db: Db): Promise<boolean> {
  const rows = await db.select({ id: t.settings.id }).from(t.settings).limit(1);
  return rows.length > 0;
}
