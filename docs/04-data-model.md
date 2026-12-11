# 04 · Data model

Drizzle schema in `packages/db/src/schema.ts`, Postgres. The current prototype schema (scenarios, locations, orders, deliveries, quotes, decisions) is replaced by the tables below through a new migration (`pnpm db:generate`). Keep the conventions already in place:

- Operational times are local Indore strings `YYYY-MM-DDTHH:MM` (`text`), compared as strings by the engine. System times (`created_at`, `read_at`…) are `timestamptz`.
- Money is whole rupees (`integer`).
- Ids are short readable text for seeded business entities (`PU-216`, `rau`, `S-CCS`) and `uuid` (`defaultRandom()`) for system rows.
- One company, so no tenant column. A single `settings` row holds company-wide knobs.

## Entity map

```
suppliers ─< supplier_products >─ products ─< inventory >─ locations
    │                                 │                      │
    └─< inbound_shipments >───────────┘──────────────────────┘
options (warehouse transfer · backup supplier · expedite · reroute) ── products, locations
customers ─< orders >─ products, locations
vehicles ── employees (driver)          employees ── locations
disruptions ─< disruption_effects

conversations ─< messages (parts jsonb)      agent_runs ─< agent_run_events
recommendations ─< recommendation_revisions (actions jsonb, impact jsonb)
tasks >─ recommendations, employees ;  notifications >─ employees, tasks ;  outbox ; audit_log
imports
```

## Operational tables

**settings** (one row, id `default`)
`id`, `company_name`, `timezone` (`Asia/Kolkata`), `horizon_start` (text date), `horizon_days` (int), `disruption_budget` (int ₹), `default_strategy` (text), `priority_weights` (jsonb `{tier, tenure, margin, value, penalty, locked}`), `updated_at`.

**products**
`id` (`P-USBC-1M`), `sku`, `name`, `unit` (`pcs`), `unit_cost` (₹), `unit_price` (₹), `category`.

**locations**
`id` (`depot`, `rau`, `vijay`), `name`, `kind` (`warehouse` | `shop` | `customer_site`), `city`, `address`, `lat`, `lng` (nullable, for a future map), `manager_employee_id` (nullable).

**inventory** — PK (`location_id`, `product_id`)
`on_hand` (int), `reserved` (int, units held for approved actions), `safety_stock` (int), `updated_at`. Available to plan = `on_hand − reserved`.

**suppliers**
`id`, `name`, `kind` (`primary` | `backup`), `contact_name`, `phone`, `email`, `city`, `reliability` (0–1, display only), `status` (`active` | `paused` | `blocked`), `notes`.

**supplier_products** — PK (`supplier_id`, `product_id`)
`unit_cost` (₹), `lead_time_hours` (int, from booking to arrival), `capacity_per_day` (int), `min_order_qty` (int), `destinations` (jsonb string[] of location ids it can deliver to).

**inbound_shipments** (the starter's `deliveries`)
`id` (`PO-461`), `supplier_id` (nullable for internal transfers), `source_location_id` (nullable), `product_id`, `destination_location_id`, `units`, `dispatch_at`, `eta`, `status` (`scheduled` | `in_transit` | `received` | `cancelled`), `vehicle_id` (nullable), `origin` (`plan` | `manual` | `approved_task`), `recommendation_id` (nullable).

**options** (the starter's `quotes`: ways to get more stock, editable live)
`id` (`Q-17`), `kind` (`warehouse_transfer` | `backup_supplier` | `expedite` | `reroute`), `product_id`, `source_location_id` (warehouses) or `supplier_id` (suppliers), `destinations` (jsonb string[]), `capacity` (int units), `eta` (text, when units land if booked now), `cost_per_unit` (₹), `vehicle_id` (nullable), `valid_until` (text, nullable), `notes`.
Reroute options are generated from `inbound_shipments` in transit plus a vehicle; they move an existing shipment to a different destination with a new ETA.

**customers**
`id` (`C-RAHUL`), `name` (`Rahul Industries`), `tier` (`strategic` | `key` | `standard`), `customer_since` (date text), `lifetime_revenue` (₹), `margin_pct` (int), `contact_name`, `phone`, `email`, `preferred_channel` (`phone` | `email`), `notes`.

**orders** (the starter's pickups, now with customer and product)
`id` (`PU-216`), `customer_id`, `product_id`, `location_id` (where it is fulfilled or picked up), `units`, `due` (text), `unit_price` (₹), `late_penalty_per_day` (₹, 0 if none), `kind` (`pickup` | `delivery`), `locked` (bool, "must not slip"), `status` (`open` | `fulfilled` | `cancelled`), `notes`.

**forecast_demand** (walk-in demand, optional in the seed)
PK (`location_id`, `product_id`, `date`): `units` (int), `method` (`manual` | `moving_average_4w`). The engine treats it as a pseudo-order at 12:00 each day with the lowest priority, so it never displaces a customer order but shows up as "walk-in stock at risk".

**vehicles**
`id` (`MP09-AB-1234`), `kind` (`van` | `truck`), `capacity_units`, `current_location_id`, `status` (`available` | `in_transit` | `maintenance`), `driver_employee_id`.

**employees**
`id` (`E-IMRAN`), `name`, `role` (`manager` | `purchasing` | `warehouse_supervisor` | `driver` | `shop_staff`), `location_id`, `phone`, `email`, `on_shift` (bool), `skills` (jsonb string[], e.g. `["dispatch","forklift"]`).

**disruptions**
`id` (uuid), `type` (catalogue D1–D12 code: `supplier_shutdown`, `supplier_capacity`, `shipment_delay`, `quality_reject`, `location_outage`, `demand_spike`, `order_change`, `budget_cut`, `option_change`, `staff_unavailable`), `title`, `entity_type`, `entity_id`, `starts_at`, `ends_at`, `magnitude` (jsonb, e.g. `{ "hours": 6 }`, `{ "pct": 50 }`, `{ "units": -4 }`), `status` (`active` | `resolved`), `source` (`manual` | `chat` | `import`), `recorded_by` (employee id), `conversation_id` (the analysis conversation), `created_at`.

**disruption_effects** — what a disruption changed, so it can be reverted exactly
`id`, `disruption_id`, `table_name`, `row_id`, `column`, `before` (jsonb), `after` (jsonb).

## Agent and conversation tables (ported from Aceraa)

**conversations**: `id` uuid, `title`, `employee_id`, `disruption_id` (nullable), `summary` (text), `summary_through` (int), `created_at`, `updated_at`.

**messages**: `id` uuid, `conversation_id`, `role` (`user` | `assistant` | `system`), `content` (text), `parts` (jsonb `MessagePart[]`), `status` (`complete` | `streaming` | `stopped` | `error`), `model`, `tokens_in`, `tokens_out`, `created_at`, `heartbeat_at`.

`MessagePart` union (zod in `packages/shared/src/contracts/chat-events.ts`):
`{type:"step", label}` · `{type:"tool", name}` · `{type:"reasoning", text}` · `{type:"chart", chartId, spec}` · `{type:"table", title, columns, rows}` · `{type:"recommendation", recommendationId, revision}` · `{type:"clarification", cardId, question, options?}` · `{type:"clarification_response", cardId, value}` · `{type:"brief", disruptionId, view}` · `{type:"event", kind, text}` (system notes such as "Approved by …") · `{type:"feedback", value}`.

**agent_runs**: `id` uuid, `agent` (`planner` | `summarizer` | `import_mapper`), `trigger` (`chat` | `disruption.recorded` | `data.changed` | `task.blocked` | `replay`), `prompt_version`, `model`, `status` (`ok` | `error` | `stopped`), `duration_ms`, `tokens_in`, `tokens_out`, `cost_usd` (numeric, nullable), `steps` (jsonb), `conversation_id`, `message_id`, `employee_id`, `created_at`.

**agent_run_events**: `id`, `run_id`, `seq`, `kind` (`turn.accepted`, `context.snapshot`, `tool.proposed`, `tool.started`, `tool.finished`, `model_call.finished`, `stream.first_text`, `fallback.started`, `turn.completed`, `turn.failed`, `turn.cancelled`), `status`, `name`, `step_index`, `duration_ms`, `tokens_in`, `tokens_out`, `cost_usd`, `detail` (jsonb ≤ 2 KB), `at`. Same bounds as Aceraa's `TurnTrace`.

## Decision and execution tables

**recommendations**: `id` uuid, `disruption_id`, `conversation_id`, `message_id`, `strategy`, `title`, `status` (`draft` | `approved` | `rejected` | `stale` | `superseded`), `current_revision` (int), `created_by` (`agent` | employee id), `decided_by`, `decided_at`, `reject_reason`, `data_version` (int: the `settings`/data version the impact was computed on; a mismatch marks the card stale).

**recommendation_revisions**: PK (`recommendation_id`, `revision`): `actions` (jsonb `PlanAction[]`), `impact` (jsonb: per order `{orderId, before, after, lateByHours, short}`, totals `{saved, lost, cost, unitsMoved}`), `rationale` (text from the agent), `customer_calls` (jsonb), `edited_by`, `created_at`.

`PlanAction` = `{ id, type: "transfer" | "buy" | "expedite" | "reroute" | "reallocate" | "delay_order" | "split_order" | "call_customer" | "check_stock", optionId?, shipmentId?, productId, units, fromLocationId?, supplierId?, toLocationId, forOrderIds: string[], eta, cost, assigneeId?, instructions? }`.

**tasks**: `id` (`T-001` sequence), `recommendation_id`, `action_id`, `assignee_id`, `title`, `instructions` (text, the full message), `due_at` (text), `status` (`sent` | `acknowledged` | `in_progress` | `done` | `blocked` | `cancelled`), `blocked_reason`, `updated_at`, `created_at`.

**notifications**: `id` uuid, `employee_id`, `kind` (`task.assigned` | `task.updated` | `task.blocked` | `recommendation.ready` | `disruption.recorded`), `title`, `body`, `task_id` (nullable), `link` (app path), `read_at`, `created_at`.

**outbox**: `id` uuid, `to_email`, `to_name`, `subject`, `body_text`, `body_html`, `status` (`recorded` | `sent` | `failed`), `provider_id`, `error`, `task_id`, `created_at`, `sent_at`.

**audit_log**: `id`, `actor_id`, `action` (`disruption.recorded`, `order.updated`, `recommendation.approved`…), `entity_type`, `entity_id`, `before` (jsonb), `after` (jsonb), `at`.

**imports**: `id` uuid, `target`, `filename`, `rows_total`, `rows_ok`, `rows_failed`, `mapping` (jsonb), `errors` (jsonb, first 50), `status`, `employee_id`, `created_at`.

## Engine changes in `packages/shared`

The starter projection works on one product. Generalise without changing its rules:

- Key stock by `(locationId, productId)`.
- Arrivals = non-cancelled `inbound_shipments` + planned actions, each landing at its ETA.
- Orders sorted by `due`, then priority score descending, then id (priority only breaks ties at the same minute).
- Whole orders only; an unfilled order leaves its stock for later orders (unchanged rule).
- Add `lateByHours`: for an at-risk order, the first time after `due` when cumulative stock would cover it, or `null` if never in the horizon.
- Disruptions are applied as data before projection (the effect rows), so the projection itself stays pure.
- Keep `planner.ts` search: enumerate subsets of at-risk orders (cap 14, earliest first), allocate cheapest feasible options per order respecting stock, capacity, budget and ETA ≤ due, verify by re-running the projection, then rank with the strategy key. Add the `customer-priority` and `lowest-cost` strategies and the `locked` constraint (already present).

## Seed data (keep it this small)

Extend `data/pickups.json`'s scenario into `packages/db/src/seed/*.ts`. Values below are the seed; do not add more rows.

| Table | Rows |
|---|---|
| products | 1: `P-USBC-1M` USB-C cable · 1 m, cost ₹60, price ₹150 |
| locations | `depot` Indore warehouse, `rau` Rau shop, `vijay` Vijay Nagar shop |
| inventory | depot 12, rau 10, vijay 10 (from the starter) |
| suppliers | `S-CCS` Central Cable Supply (primary), `S-PEW` Palasia Electrical Wholesale (backup), `S-MKT` Malwa Kabel Traders (backup, slower, cheaper: ₹30/unit, ETA 27 Mar 09:00, capacity 10) |
| inbound_shipments | PO-461, PO-462 from the starter |
| options | Q-17 (depot transfer), Q-22 (Palasia), Q-31 (Malwa) |
| customers | 6, one per starter order: PU-214 Sharma Electronics (standard), PU-215 Verma Mobile Point (key), PU-216 **Rahul Industries** (strategic, since 2016, margin 22 %), PU-217 Nisha Traders (standard), PU-218 Gupta Telecom (key, penalty ₹200/day), PU-219 Indore Tech Hub (standard, large repeat buyer) |
| orders | The six starter pickups, with the customers above, unit price ₹150 |
| employees | Aarav Mehta (manager), Neha Joshi (purchasing), Imran Khan (supervisor, depot), Suresh Yadav (driver), Priya Sharma (shop staff, rau), Karan Verma (shop staff, vijay), Deepak Rao (supervisor, depot, `on_shift=false` to show D10) |
| vehicles | `MP09-AB-1234` van (driver Suresh, at depot, available), `MP09-CD-5678` truck (in transit with PO-462, reroutable) |
| settings | start 2027-03-25, 7 days, budget ₹1200, default strategy `customer-priority`, default weights from [01](01-problem-statement.md#decision-rules-the-product-must-expose) |

Seeded email addresses use `@example.com`; set `DEMO_EMAIL_OVERRIDE` to receive demo emails.

The existing tests' expected numbers (₹720 full rescue; the ₹500 budget trade-off) must still hold with the extended seed. If adding Q-31 changes the cheapest plan, update the tests deliberately and record the new numbers in [10](10-testing.md).

## Import

Two ways to get data in, one code path:

1. **Data → Import** page: upload CSV → `POST /api/import/preview` parses (papaparse), guesses a column mapping by header name and synonyms, validates rows with the target's zod schema, returns the first 5 mapped rows and errors → user adjusts mapping → `POST /api/import/commit` upserts in batches of 500 and writes an `imports` row.
2. **Chat attachment**: the user attaches a CSV in the composer. The upload is stored in `imports` as `pending`. The agent calls `inspect_upload` (headers, 5 sample rows, row count) and `propose_import_mapping` (a card the user confirms). Commit goes through the same `/api/import/commit`. The agent never sees more than the sample.

A "CRM export" is just a customers CSV (and optionally orders). Synonyms: `company|account|customer_name → name`, `segment|tier|class → tier`, `since|created|first_order → customer_since`, `margin|gm% → margin_pct`, `mobile|phone|contact_no → phone`.

Uploads larger than 5 MB or 50 000 rows are rejected with a message; large datasets are a future concern.
