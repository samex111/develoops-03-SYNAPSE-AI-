/**
 * The extended demo profile (SEED_PROFILE=extended): the same Indore cable retailer with a fuller week —
 * five products, five locations, five suppliers, ~30 customers' worth of orders, walk-in forecast.
 * It is a superset of the starter scenario (same PU-214…PU-219, PO-461/462, Q-17/22/31) so the story still
 * reads the same, but there is enough going on for a disruption to force real trade-offs.
 * The starter seed (seed-data.ts) stays small and is what the tests and docs pin; nothing here changes it.
 */
import type { SeedProfile } from "./profiles.ts";
import { SEED_CUSTOMERS, SEED_EMPLOYEES, SEED_LOCATIONS, SEED_SETTINGS, SEED_SUPPLIERS, SEED_VEHICLES } from "./seed-data.ts";

const D = (day: number, hhmm: string) => `2027-03-${day}T${hhmm}`;

const PRODUCTS = [
  { id: "P-USBC-1M", sku: "USBC-1M", name: "USB-C cable · 1 m", unit: "pcs", unitCost: 60, unitPrice: 150, category: "Cables" },
  { id: "P-USBC-2M", sku: "USBC-2M", name: "USB-C cable · 2 m", unit: "pcs", unitCost: 85, unitPrice: 210, category: "Cables" },
  { id: "P-LTN-1M", sku: "LTN-1M", name: "Lightning cable · 1 m", unit: "pcs", unitCost: 110, unitPrice: 280, category: "Cables" },
  { id: "P-CHG-20W", sku: "CHG-20W", name: "20 W fast charger", unit: "pcs", unitCost: 240, unitPrice: 550, category: "Chargers" },
  { id: "P-PB-10K", sku: "PB-10K", name: "Power bank · 10000 mAh", unit: "pcs", unitCost: 420, unitPrice: 899, category: "Power banks" },
] as const;
const [USBC1, USBC2, LTN, CHG, PB] = PRODUCTS.map(p => p.id) as [string, string, string, string, string];

const NEW_LOCATIONS = [
  { id: "sudama", name: "Sudama Nagar shop", kind: "shop" as const, city: "Indore", address: "Sudama Nagar, Indore" },
  { id: "mr10", name: "MR-10 shop", kind: "shop" as const, city: "Indore", address: "MR-10 Road, Indore" },
];
const SHOPS = ["rau", "vijay", "sudama", "mr10"] as const;
const ALL_SHOPS = [...SHOPS];

/** On hand per product: [depot, rau, vijay, sudama, mr10]. */
const STOCK: Record<string, number[]> = {
  [USBC1]: [30, 14, 14, 12, 10],
  [USBC2]: [30, 10, 12, 10, 8],
  [LTN]: [24, 14, 10, 12, 10],
  [CHG]: [16, 10, 8, 8, 6],
  [PB]: [10, 5, 5, 5, 4],
};
const LOCATION_ORDER = ["depot", ...SHOPS];

const inventory = PRODUCTS.flatMap(p =>
  LOCATION_ORDER.map((locationId, i) => ({
    locationId, productId: p.id, onHand: STOCK[p.id]![i]!, reserved: 0,
    safetyStock: locationId === "depot" ? 0 : p.id === PB ? 1 : 2,
  })),
);

const NEW_SUPPLIERS = [
  { id: "S-SRK", name: "Shree Ram Components", kind: "primary" as const, contactName: "Dinesh Pandey", phone: "+91 98260 44004", email: "dispatch@shreeram.example.com", city: "Indore", reliability: 0.9, status: "active" as const, notes: "Primary for chargers and power banks. Dispatch 09:00." },
  { id: "S-ABX", name: "Anand Mobile Accessories", kind: "backup" as const, contactName: "Kavita Anand", phone: "+91 98260 55005", email: "kavita@anandmobile.example.com", city: "Bhopal", reliability: 0.81, status: "active" as const, notes: "Backup for chargers and power banks. Courier, premium prices." },
];

/** [supplier, product, unitCost, leadTimeHours, capacityPerDay, minOrderQty] */
const SUPPLIER_PRODUCTS: [string, string, number, number, number, number][] = [
  ["S-CCS", USBC1, 60, 3, 40, 10], ["S-CCS", USBC2, 85, 3, 30, 10], ["S-CCS", LTN, 110, 3, 24, 8],
  ["S-PEW", USBC1, 100, 18, 24, 1], ["S-PEW", USBC2, 130, 18, 16, 1], ["S-PEW", LTN, 165, 18, 12, 1], ["S-PEW", CHG, 330, 24, 8, 1],
  ["S-MKT", USBC1, 90, 48, 10, 1], ["S-MKT", LTN, 140, 48, 8, 1],
  ["S-SRK", CHG, 240, 4, 20, 5], ["S-SRK", PB, 420, 4, 12, 3],
  ["S-ABX", CHG, 300, 30, 12, 1], ["S-ABX", PB, 540, 30, 8, 1],
];

/** [id, supplier, product, destination, units, dispatch, eta, vehicle?] */
const SHIPMENTS: [string, string, string, string, number, string, string, string?][] = [
  ["PO-461", "S-CCS", USBC1, "rau", 24, D(25, "08:00"), D(25, "11:00")],
  ["PO-462", "S-CCS", USBC1, "vijay", 12, D(26, "08:00"), D(26, "11:00"), "MP09-CD-5678"],
  ["PO-463", "S-CCS", USBC2, "rau", 12, D(25, "08:00"), D(25, "11:00")],
  ["PO-464", "S-CCS", USBC2, "vijay", 12, D(26, "08:00"), D(26, "11:00")],
  ["PO-465", "S-CCS", LTN, "rau", 16, D(26, "08:00"), D(26, "11:00")],
  ["PO-466", "S-CCS", LTN, "sudama", 12, D(27, "08:00"), D(27, "11:00")],
  ["PO-467", "S-SRK", CHG, "vijay", 10, D(25, "09:00"), D(25, "13:00")],
  ["PO-468", "S-SRK", CHG, "sudama", 8, D(27, "09:00"), D(27, "13:00")],
  ["PO-469", "S-SRK", CHG, "mr10", 8, D(28, "09:00"), D(28, "13:00")],
  ["PO-470", "S-SRK", PB, "mr10", 6, D(26, "09:00"), D(26, "13:00")],
  ["PO-471", "S-SRK", PB, "sudama", 6, D(28, "09:00"), D(28, "13:00")],
  ["PO-472", "S-CCS", USBC1, "sudama", 12, D(27, "08:00"), D(27, "11:00")],
  ["PO-473", "S-CCS", USBC1, "mr10", 12, D(27, "08:00"), D(27, "11:00")],
  ["PO-474", "S-SRK", CHG, "rau", 12, D(29, "09:00"), D(29, "13:00")],
  ["PO-475", "S-CCS", USBC2, "mr10", 10, D(28, "08:00"), D(28, "11:00")],
  ["PO-476", "S-SRK", PB, "rau", 6, D(29, "09:00"), D(29, "13:00")],
  ["PO-477", "S-CCS", LTN, "vijay", 10, D(28, "08:00"), D(28, "11:00")],
  ["PO-478", "S-CCS", USBC2, "sudama", 10, D(28, "08:00"), D(28, "11:00")],
];

const VAN = "MP09-AB-1234";
/** [id, kind, product, source|supplier, capacity, eta, costPerUnit, notes, vehicle?] */
const OPTIONS: [string, "warehouse_transfer" | "backup_supplier", string, string, number, string, number, string, string?][] = [
  ["Q-17", "warehouse_transfer", USBC1, "depot", 12, D(26, "10:00"), 20, "Van from the warehouse", VAN],
  ["Q-22", "backup_supplier", USBC1, "S-PEW", 24, D(26, "10:00"), 40, "Backup van from Palasia"],
  ["Q-31", "backup_supplier", USBC1, "S-MKT", 10, D(27, "09:00"), 30, "Malwa truck, slower and cheaper"],
  ["Q-40", "warehouse_transfer", USBC2, "depot", 20, D(26, "10:00"), 20, "Van from the warehouse", VAN],
  ["Q-41", "backup_supplier", USBC2, "S-PEW", 16, D(26, "11:00"), 45, "Backup van from Palasia"],
  ["Q-42", "warehouse_transfer", LTN, "depot", 14, D(26, "10:00"), 25, "Van from the warehouse", VAN],
  ["Q-43", "backup_supplier", LTN, "S-PEW", 12, D(26, "12:00"), 55, "Backup van from Palasia"],
  ["Q-44", "backup_supplier", LTN, "S-MKT", 8, D(28, "09:00"), 35, "Malwa truck, slower and cheaper"],
  ["Q-45", "warehouse_transfer", CHG, "depot", 10, D(26, "10:00"), 40, "Van from the warehouse", VAN],
  ["Q-46", "backup_supplier", CHG, "S-ABX", 12, D(26, "14:00"), 90, "Anand courier from Bhopal"],
  ["Q-47", "backup_supplier", CHG, "S-PEW", 8, D(27, "10:00"), 80, "Backup van from Palasia"],
  ["Q-48", "warehouse_transfer", PB, "depot", 6, D(26, "10:00"), 60, "Van from the warehouse", VAN],
  ["Q-49", "backup_supplier", PB, "S-ABX", 8, D(27, "12:00"), 150, "Anand courier from Bhopal"],
];

const EXTRA_CUSTOMERS = [
  { id: "C-AGRW", name: "Agrawal Mobiles", tier: "key" as const, customerSince: "2020-03-12", lifetimeRevenue: 420000, marginPct: 18, contactName: "Pramod Agrawal", phone: "+91 97520 10007", email: "agrw@example.com", preferredChannel: "phone" as const, notes: "" },
  { id: "C-JAIN", name: "Jain Digital", tier: "standard" as const, customerSince: "2023-01-18", lifetimeRevenue: 61000, marginPct: 14, contactName: "Ritu Jain", phone: "+91 97520 10008", email: "jain@example.com", preferredChannel: "email" as const, notes: "" },
  { id: "C-KHAN", name: "Khan Telecom", tier: "key" as const, customerSince: "2018-08-02", lifetimeRevenue: 510000, marginPct: 17, contactName: "Salman Khan", phone: "+91 97520 10009", email: "khan@example.com", preferredChannel: "phone" as const, notes: "Pays on time, orders every week." },
  { id: "C-MEHTA", name: "Mehta Computers", tier: "strategic" as const, customerSince: "2015-05-20", lifetimeRevenue: 1250000, marginPct: 21, contactName: "Dilip Mehta", phone: "+91 98260 00030", email: "mehta@example.com", preferredChannel: "phone" as const, notes: "Second largest account. Contract has a late penalty." },
  { id: "C-SINGH", name: "Singh Gadgets", tier: "standard" as const, customerSince: "2022-10-03", lifetimeRevenue: 74000, marginPct: 13, contactName: "Harpreet Singh", phone: "+91 97520 10011", email: "singh@example.com", preferredChannel: "phone" as const, notes: "" },
  { id: "C-PATIL", name: "Patil Retail", tier: "standard" as const, customerSince: "2024-02-14", lifetimeRevenue: 38000, marginPct: 15, contactName: "Sneha Patil", phone: "+91 97520 10012", email: "patil@example.com", preferredChannel: "email" as const, notes: "Newer account, growing." },
];
const CUSTOMER_PENALTY: Record<string, number> = { "C-GUPTA": 200, "C-MEHTA": 300, "C-KHAN": 150 };

/** [id, customer, product, location, units, due] — the starter six first. */
const ORDERS: [string, string, string, string, number, string][] = [
  ["PU-214", "C-SHARMA", USBC1, "rau", 8, D(25, "17:00")],
  ["PU-215", "C-VERMA", USBC1, "vijay", 6, D(25, "18:00")],
  ["PU-216", "C-RAHUL", USBC1, "rau", 8, D(26, "12:00")],
  ["PU-217", "C-NISHA", USBC1, "vijay", 4, D(26, "16:00")],
  ["PU-218", "C-GUPTA", USBC1, "rau", 10, D(27, "12:00")],
  ["PU-219", "C-ITH", USBC1, "vijay", 8, D(27, "16:00")],
  ["PU-220", "C-AGRW", USBC2, "rau", 6, D(25, "15:00")],
  ["PU-221", "C-MEHTA", CHG, "vijay", 5, D(25, "17:00")],
  ["PU-222", "C-KHAN", LTN, "sudama", 8, D(25, "18:00")],
  ["PU-223", "C-JAIN", USBC1, "sudama", 6, D(26, "11:00")],
  ["PU-224", "C-PATIL", PB, "mr10", 3, D(26, "13:00")],
  ["PU-225", "C-MEHTA", CHG, "rau", 6, D(26, "15:00")],
  ["PU-226", "C-SINGH", LTN, "vijay", 5, D(26, "17:00")],
  ["PU-227", "C-AGRW", USBC1, "mr10", 5, D(27, "10:00")],
  ["PU-228", "C-KHAN", CHG, "sudama", 4, D(27, "14:00")],
  ["PU-229", "C-RAHUL", USBC2, "vijay", 10, D(27, "15:00")],
  ["PU-230", "C-VERMA", PB, "rau", 3, D(27, "17:00")],
  ["PU-231", "C-ITH", LTN, "rau", 12, D(28, "11:00")],
  ["PU-232", "C-JAIN", USBC1, "vijay", 6, D(28, "13:00")],
  ["PU-233", "C-PATIL", CHG, "mr10", 5, D(28, "16:00")],
  ["PU-234", "C-GUPTA", USBC2, "sudama", 8, D(29, "12:00")],
  ["PU-235", "C-SHARMA", PB, "vijay", 2, D(29, "15:00")],
  ["PU-236", "C-MEHTA", USBC1, "rau", 10, D(29, "17:00")],
  ["PU-237", "C-NISHA", LTN, "mr10", 6, D(30, "11:00")],
  ["PU-238", "C-KHAN", PB, "sudama", 4, D(30, "14:00")],
  ["PU-239", "C-RAHUL", CHG, "rau", 8, D(30, "16:00")],
  ["PU-240", "C-AGRW", USBC2, "mr10", 6, D(31, "12:00")],
  ["PU-241", "C-SINGH", USBC1, "sudama", 5, D(31, "15:00")],
  ["PU-242", "C-ITH", CHG, "vijay", 10, D(31, "17:00")],
  ["PU-243", "C-GUPTA", LTN, "rau", 6, D(31, "11:00")],
];

/** Walk-in demand per shop and day: a base rate by product, one more on the weekend (27–28 Mar). */
const WALK_IN_BASE: Record<string, number> = { [USBC1]: 1, [USBC2]: 0, [LTN]: 1, [CHG]: 0, [PB]: 0 };
const forecast = PRODUCTS.flatMap(p =>
  ALL_SHOPS.flatMap(locationId =>
    Array.from({ length: 7 }, (_, i) => {
      const day = 25 + i;
      const weekend = day === 27 || day === 28;
      return { locationId, productId: p.id, date: `2027-03-${day}`, units: WALK_IN_BASE[p.id]! + (weekend && WALK_IN_BASE[p.id]! > 0 ? 1 : 0), method: "manual" as const };
    }),
  ),
).filter(f => f.units > 0);

const ADDRESS_BY_ID = new Map(SEED_LOCATIONS.map(l => [l.id, l.address]));

export const extendedProfile: SeedProfile = {
  settings: { ...SEED_SETTINGS, disruptionBudget: 3000 },
  products: PRODUCTS.map(p => ({ ...p })),
  locations: [...SEED_LOCATIONS.map(l => ({ ...l, address: ADDRESS_BY_ID.get(l.id) })), ...NEW_LOCATIONS],
  inventory,
  suppliers: [...SEED_SUPPLIERS, ...NEW_SUPPLIERS],
  supplierProducts: SUPPLIER_PRODUCTS.map(([supplierId, productId, unitCost, leadTimeHours, capacityPerDay, minOrderQty]) => ({
    supplierId, productId, unitCost, leadTimeHours, capacityPerDay, minOrderQty, destinations: ALL_SHOPS,
  })),
  shipments: SHIPMENTS.map(([id, supplierId, productId, destinationLocationId, units, dispatchAt, eta, vehicleId]) => ({
    id, supplierId, sourceLocationId: null, productId, destinationLocationId, units, dispatchAt, eta, status: "scheduled" as const,
    vehicleId: vehicleId ?? null, origin: "plan" as const, optionId: null, cost: 0,
  })),
  options: OPTIONS.map(([id, kind, productId, source, capacity, eta, costPerUnit, notes, vehicleId]) => ({
    id, kind, productId,
    sourceLocationId: kind === "warehouse_transfer" ? source : null,
    supplierId: kind === "backup_supplier" ? source : null,
    shipmentId: null, destinations: ALL_SHOPS, capacity, eta, costPerUnit, vehicleId: vehicleId ?? null, validUntil: null, notes,
  })),
  customers: [...SEED_CUSTOMERS, ...EXTRA_CUSTOMERS],
  orders: ORDERS.map(([id, customerId, productId, locationId, units, due]) => ({
    id, customerId, productId, locationId, units, due,
    unitPrice: PRODUCTS.find(p => p.id === productId)!.unitPrice,
    latePenaltyPerDay: CUSTOMER_PENALTY[customerId] ?? 0, kind: "pickup" as const, locked: false, status: "open" as const, notes: "",
  })),
  employees: [
    ...SEED_EMPLOYEES,
    { id: "E-ANITA", name: "Anita Deshmukh", role: "shop_staff" as const, locationId: "sudama", phone: "+91 90000 00008", email: "anita@example.com", onShift: true, skills: ["counter"] },
    { id: "E-ROHAN", name: "Rohan Patel", role: "shop_staff" as const, locationId: "mr10", phone: "+91 90000 00009", email: "rohan@example.com", onShift: true, skills: ["counter"] },
    { id: "E-FARHAN", name: "Farhan Ali", role: "driver" as const, locationId: "depot", phone: "+91 90000 00010", email: "farhan@example.com", onShift: true, skills: ["van"] },
  ],
  vehicles: [...SEED_VEHICLES, { id: "MP09-EF-9012", kind: "van" as const, capacityUnits: 80, currentLocationId: "depot", status: "available" as const, driverEmployeeId: "E-FARHAN" }],
  forecast,
};
