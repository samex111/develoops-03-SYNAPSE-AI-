/** Local Indore time, `YYYY-MM-DDTHH:MM`. Compared as strings. */
export type LocalTime = string;

export type LocationKind = "warehouse" | "shop" | "customer_site";
export type CustomerTier = "strategic" | "key" | "standard";
export type EmployeeRole = "manager" | "purchasing" | "warehouse_supervisor" | "driver" | "shop_staff";
export type OptionKind = "warehouse_transfer" | "backup_supplier" | "expedite" | "reroute";
export type ShipmentStatus = "scheduled" | "in_transit" | "received" | "cancelled";
export type OrderStatus = "open" | "fulfilled" | "cancelled";

export const STRATEGY_IDS = ["customer-priority", "most-orders", "earliest-deadline", "most-units", "lowest-cost"] as const;
export type Strategy = (typeof STRATEGY_IDS)[number];

export interface PriorityWeights {
  tier: number;
  tenure: number;
  margin: number;
  value: number;
  penalty: number;
  locked: number;
}

export interface Settings {
  companyName: string;
  timezone: string;
  horizonStart: string;
  horizonDays: number;
  disruptionBudget: number;
  defaultStrategy: Strategy;
  priorityWeights: PriorityWeights;
  dataVersion: number;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  unit: string;
  unitCost: number;
  unitPrice: number;
  category: string | null;
}

export interface Location {
  id: string;
  name: string;
  kind: LocationKind;
  city: string | null;
}

export interface InventoryRow {
  locationId: string;
  productId: string;
  onHand: number;
  reserved: number;
  safetyStock: number;
}

export interface Supplier {
  id: string;
  name: string;
  kind: "primary" | "backup";
  status: "active" | "paused" | "blocked";
}

export interface Shipment {
  id: string;
  supplierId: string | null;
  sourceLocationId: string | null;
  productId: string;
  destinationLocationId: string;
  units: number;
  dispatchAt: LocalTime;
  eta: LocalTime;
  status: ShipmentStatus;
  vehicleId: string | null;
  origin: "plan" | "manual" | "approved_task";
  optionId: string | null;
  cost: number;
}

export interface SupplyOption {
  id: string;
  kind: OptionKind;
  productId: string;
  sourceLocationId: string | null;
  supplierId: string | null;
  shipmentId: string | null;
  destinations: string[];
  capacity: number;
  eta: LocalTime;
  costPerUnit: number;
  vehicleId: string | null;
  validUntil: LocalTime | null;
}

export interface Customer {
  id: string;
  name: string;
  tier: CustomerTier;
  customerSince: string;
  marginPct: number;
}

export interface Order {
  id: string;
  customerId: string;
  productId: string;
  locationId: string;
  units: number;
  due: LocalTime;
  unitPrice: number;
  latePenaltyPerDay: number;
  locked: boolean;
  status: OrderStatus;
}

export interface Employee {
  id: string;
  name: string;
  role: EmployeeRole;
  locationId: string | null;
  onShift: boolean;
}

export interface Vehicle {
  id: string;
  kind: "van" | "truck";
  capacityUnits: number;
  currentLocationId: string | null;
  status: "available" | "in_transit" | "maintenance";
  driverEmployeeId: string | null;
}

export interface ForecastDemand {
  locationId: string;
  productId: string;
  date: string;
  units: number;
}

/** Everything the engine needs, loaded from the database. Pure data, no behaviour. */
export interface OpsData {
  settings: Settings;
  products: Product[];
  locations: Location[];
  inventory: InventoryRow[];
  suppliers: Supplier[];
  shipments: Shipment[];
  options: SupplyOption[];
  customers: Customer[];
  orders: Order[];
  employees: Employee[];
  vehicles: Vehicle[];
  forecast: ForecastDemand[];
}

export type ActionType =
  | "transfer"
  | "buy"
  | "expedite"
  | "reroute"
  | "reallocate"
  | "delay_order"
  | "split_order"
  | "call_customer"
  /** Ask someone to count and report stock at a location; moves nothing and costs nothing. */
  | "check_stock";

/** One step of a plan, as stored on a recommendation revision. */
export interface PlanAction {
  id: string;
  type: ActionType;
  optionId?: string | null;
  shipmentId?: string | null;
  productId: string;
  units: number;
  fromLocationId?: string | null;
  supplierId?: string | null;
  toLocationId: string;
  forOrderIds: string[];
  eta: LocalTime;
  cost: number;
  assigneeId?: string | null;
  instructions?: string | null;
}

export type OrderState = "covered" | "late" | "not_filled";

export interface OrderProjection {
  orderId: string;
  customerId: string;
  productId: string;
  locationId: string;
  units: number;
  due: LocalTime;
  locked: boolean;
  priority: number;
  /** Units at the location when the order comes due (after earlier orders). */
  available: number;
  atRisk: boolean;
  short: number;
  /** Hours after `due` until stock would cover the order; null when covered or never in the horizon. */
  lateByHours: number | null;
  /** When the order could be filled late, the local time it becomes coverable. */
  coverableAt: LocalTime | null;
  state: OrderState;
  /** Walk-in forecast demand, not a customer order. */
  forecast: boolean;
  /** Arrivals at this location counted before the due time. */
  arrivalsCounted: number;
}

export interface Arrival {
  id: string;
  locationId: string;
  productId: string;
  units: number;
  eta: LocalTime;
  source: string;
}

export interface Kpis {
  ordersAtRisk: number;
  unitsShort: number;
  valueAtRisk: number;
  firstBreach: { orderId: string; customerId: string; locationId: string; due: LocalTime; short: number } | null;
  budget: number;
  budgetSpent: number;
  budgetLeft: number;
  ordersTotal: number;
}
