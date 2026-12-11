# 06 · Agent tools

Every tool is defined once with `defineTool(name, { description, step, run, toModelOutput? })`. The input schema lives in `packages/shared/src/contracts/tool-inputs.ts` (zod, like Aceraa's `tutorToolInputs`), so the UI and tests can reuse it. `run(input, t: ToolContext)` uses services in `apps/web/lib/server/*`, never raw SQL in the tool.

`ToolContext`: `{ db, employee, conversationId, messageId, disruptionId?, emit(event, data), addPart(part), signal, dataVersion }`.

## Output rules

- Return JSON the model can read in one glance: ids, names, numbers, short strings. No nested blobs.
- Lists: `{ items: [...≤20], total, cursor? }`. Inputs accept `cursor` and `limit` (max 50).
- Times as `YYYY-MM-DDTHH:MM` plus a `label` like `"26 Mar, 12:00"` where the model is likely to quote it.
- Every result that came from the projection includes `dataVersion`, so the model and the trace can tell when numbers went stale.
- Errors: throw an `Error` with a message written for the model ("No order PU-999. Use list_orders to find ids."). `runTool` returns it as an error result.
- Never return customer phone/email to the model except from `get_customer` and `draft_customer_message`, which need them.

## Read tools (safe, no side effects)

| Tool | Step label | Input | Output |
|---|---|---|---|
| `get_risk_overview` | Checking what breaks first | `{ disruptionId?, locationId?, productId? }` | KPIs (orders at risk, units short, value at risk, first breach), at-risk orders (id, customer, tier, location, due, short, lateByHours, priority), budget left, dataVersion |
| `list_orders` | Looking at customer orders | `{ status?: "at_risk"\|"covered"\|"all", locationId?, customerId?, dueBefore?, cursor?, limit? }` | Orders with projection status |
| `get_order` | Opening order {id} | `{ orderId }` | Order, customer summary, projection trace for that order (stock before, arrivals counted, shortfall) |
| `get_inventory` | Checking stock | `{ locationId?, productId? }` | Per location+product: on hand, reserved, available, safety stock, next arrivals |
| `get_stock_timeline` | Building the stock timeline | `{ locationId, productId, from?, to? }` | Points `{t, onHand, demandCumulative, arrivals, dueOrders}`; stored server-side and returned as `timelineId` + 5-point preview (the UI draws it) |
| `list_suppliers` | Checking suppliers | `{ productId?, status? }` | Suppliers with status, lead time, unit cost, capacity per day, destinations |
| `list_options` | Listing ways to get stock | `{ productId?, toLocationId?, kind? }` | Options with remaining capacity (after reservations and current card), ETA, cost per unit, lands-in-time flags per at-risk order |
| `get_customer` | Looking up {name} | `{ customerId }` | Tier, since, lifetime revenue, margin, contact, open orders, priority score with its breakdown |
| `list_customers` | Looking at customers | `{ tier?, hasOrdersAtRisk?, cursor?, limit? }` | Customers with scores |
| `find_employees` | Finding who can do it | `{ role?, locationId?, onShift?, skill? }` | Employees with role, location, on shift, open task count |
| `list_vehicles` | Checking vehicles | `{ status?, locationId? }` | Vehicles with driver, location, status, load |
| `get_decisions` | Checking past decisions | `{ disruptionId?, limit? }` | Recommendations with status, who decided, reason; tasks with status |
| `list_disruptions` | Checking disruptions | `{ status? }` | Disruptions with window and effects summary |

## Analysis tools (compute, no writes to operational data)

| Tool | Step label | Input | Output |
|---|---|---|---|
| `compare_plans` | Comparing plans | `{ strategies?: Strategy[] (default all), budget?, lockedOrderIds?, excludeOptionIds?, mustUseOptionIds? }` | One entry per strategy: saved, lost, cost, actions (compact), per-order impact, `sameAs` groups, and a machine-written `tradeoff` (which orders differ and the cost difference). Calls the planner in `packages/shared`. Read-only |
| `simulate_change` | Trying a what-if | `{ changes: Array<{ kind: "order_due"\|"order_units"\|"option_eta"\|"option_capacity"\|"option_cost"\|"budget"\|"shipment_delay"\|"supplier_capacity_pct"\|"stock_adjust", id?, value }> , strategy? }` | Before/after KPIs and plans on a copy of the data. Never saved. Used for "what if the van is 6 hours late?" |
| `score_customers` | Ranking customers | `{ weights? }` | Scores with breakdown under default or given weights |
| `inspect_upload` | Reading your file | `{ importId }` | Headers, 5 sample rows, row count, guessed target |

## UI tools (create something the user sees; stop or not as noted)

| Tool | Step label | Input | Effect | Stops the turn |
|---|---|---|---|---|
| `display_chart` | Drawing a chart | `{ kind: "stock_timeline"\|"bar"\|"line"\|"kpi", title, sourceId (timelineId or a stored query id), series?: [{dataKey,label,type?,yAxis?}], xKey?, valueFormat? }` | Emits `chart` event, adds a `chart` part. Spec shape follows nao's `display_chart` (series, data_key, value_format, mixed bar+line, right axis) | No |
| `display_table` | Making a table | `{ title, columns: [{key,label,format?}], sourceId? , rows? (≤20) }` | `table` part | No |
| `update_brief` | Updating the brief | `{ disruptionId, summary (≤280 chars), highlightOrderIds?, tab? }` | Writes the agent summary shown on the brief Overview and switches tab | No |
| `propose_plan` | Preparing a plan card | `{ strategy, title, actions: PlanActionInput[], rationale (≤600 chars), customerCalls?: [{orderId, message}], previousRecommendationId? }` | Server validates every action with the engine, computes impact, stores a `recommendations` row (or a new revision), emits `recommendation`, adds a part. Returns `{ recommendationId, revision, impact }` or validation errors for the model to fix | Yes, after a successful call with text in the same step |
| `clarification` | Asking you | `{ question, options?: string[2..5] }` | Emits `clarification`, adds a part. The next user message answers it | Yes |
| `suggest_follow_ups` | — | `{ suggestions: string[≤3] }` | Chips under the reply (nao pattern) | Yes, if the step has text |
| `propose_import_mapping` | Matching your columns | `{ importId, target, mapping: Record<csvHeader, field> }` | Card with preview; user confirms in UI | Yes |

`PlanActionInput`: `{ type, optionId?, shipmentId?, units, toLocationId, forOrderIds, assigneeId?, instructions? }`. The server fills `eta`, `cost`, `productId`, `fromLocationId`/`supplierId` from the option, and picks a default assignee (on-shift supervisor at the source warehouse for transfers, purchasing for `buy`, the vehicle's driver for `reroute`, the location's shop staff for `call_customer`; the warehouse supervisor or shop staff at the location for `check_stock`, which has no units or cost) when none is given.

## Message tools (drafts only)

| Tool | Step label | Input | Output |
|---|---|---|---|
| `draft_customer_message` | Drafting a customer message | `{ orderId, situation: "late"\|"partial"\|"not_filled"\|"on_time_after_change", newTime?, tone?: "formal"\|"friendly", language?: "en"\|"hi" }` | `{ to: {name, phone, preferredChannel}, text }`. The text is attached to the card's customer calls; nothing is sent |
| `draft_staff_instruction` | Writing the instruction | `{ action: PlanActionInput, assigneeId }` | Instruction text in the format of [08](08-approvals-and-notifications.md#task-message-format), used by `propose_plan` when `instructions` is empty |

## Tools the agent must not have

No tool approves, rejects, edits operational rows, creates tasks, sends notifications or emails, or records disruptions. Recording a disruption from chat ("Central Cable is shut for a week") goes through `clarification` → the UI shows a prefilled "Record disruption" form → the human saves it. This keeps every real-world change behind a human click and in the audit log.

## Tests per tool ([10](10-testing.md))

Each tool gets: one success test on the seed, one invalid-input test (error result, not a throw), and for write-like tools one test that operational tables are unchanged after the call.
