/**
 * Task and customer message text (docs/08 "Task message format"). The same text goes to the inbox,
 * the email body and the task page. Pure: everything comes from the data passed in.
 */
import { timeLabel, type OpsData, type PlanAction } from "@sto/shared";

export const ACTION_KIND_LABEL: Record<PlanAction["type"], string> = {
  transfer: "Dispatch",
  buy: "Purchase",
  expedite: "Expedite",
  reroute: "Reroute",
  reallocate: "Reallocate",
  delay_order: "Reschedule",
  split_order: "Split order",
  call_customer: "Call customer",
  check_stock: "Check stock",
};

export interface ContactInfo {
  name: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  preferredChannel: "phone" | "email";
}

export interface MessageContext {
  data: OpsData;
  /** Customer contact details by customer id (not in OpsData on purpose). */
  contacts: Map<string, ContactInfo>;
}

function names(data: OpsData) {
  return {
    location: (id: string | null | undefined) => (id ? data.locations.find(l => l.id === id)?.name ?? id : "—"),
    supplier: (id: string | null | undefined) => (id ? data.suppliers.find(s => s.id === id)?.name ?? id : "—"),
    product: (id: string) => data.products.find(p => p.id === id),
    employee: (id: string | null | undefined) => (id ? data.employees.find(e => e.id === id) : undefined),
  };
}

const ROLE_LABEL: Record<string, string> = {
  manager: "Operations manager",
  purchasing: "Purchasing",
  warehouse_supervisor: "Warehouse supervisor",
  driver: "Driver",
  shop_staff: "Shop staff",
};
export const roleLabel = (role: string) => ROLE_LABEL[role] ?? role.replace("_", " ");

function orderLine(ctx: MessageContext, orderId: string): string {
  const order = ctx.data.orders.find(o => o.id === orderId);
  if (!order) return orderId;
  const customer = ctx.data.customers.find(c => c.id === order.customerId);
  return `${order.id} · ${customer?.name ?? order.customerId}${customer ? ` (${customer.tier} customer)` : ""} · due ${timeLabel(order.due)}`;
}

/** The instruction for one action, without the header lines (used by draft_staff_instruction and cards). */
export function actionInstruction(ctx: MessageContext, a: PlanAction): string {
  const n = names(ctx.data);
  const product = n.product(a.productId);
  const productText = product ? `${product.name} (${product.sku})` : a.productId;
  const lines: string[] = [];
  if (a.type === "call_customer") {
    for (const id of a.forOrderIds) {
      const order = ctx.data.orders.find(o => o.id === id);
      const contact = order ? ctx.contacts.get(order.customerId) : undefined;
      const who = contact ? `${contact.name}${contact.contactName ? ` (${contact.contactName}${contact.phone ? `, ${contact.phone}` : ""})` : contact.phone ? ` (${contact.phone})` : ""}` : order?.customerId ?? id;
      lines.push(`Call ${who} about ${order ? `${order.id} (${order.units} units, due ${timeLabel(order.due)})` : id}.`);
    }
    if (a.instructions) lines.push(`Say: "${a.instructions}"`);
    lines.push("Record the answer in the task.");
    return lines.join("\n");
  }
  if (a.type === "check_stock") {
    lines.push(`Count the stock at ${n.location(a.toLocationId)}${a.productId ? ` for ${productText}` : ""} and report on hand, reserved and anything damaged or missing.`);
    if (a.instructions) lines.push(`Note: ${a.instructions}`);
    lines.push("Record the counts in the task.");
    return lines.join("\n");
  }
  if (a.type === "reroute") {
    const shipment = ctx.data.shipments.find(s => s.id === a.shipmentId);
    const vehicle = ctx.data.vehicles.find(v => v.id === shipment?.vehicleId);
    lines.push(`${vehicle ? `${vehicle.kind === "truck" ? "Truck" : "Van"} ${vehicle.id}: ` : ""}do not unload ${a.shipmentId ?? "the shipment"} at ${n.location(shipment?.destinationLocationId)}.`);
    lines.push(`Take ${a.units} × ${productText} to ${n.location(a.toLocationId)} by ${timeLabel(a.eta)}.`);
  } else {
    lines.push(`${a.type === "buy" ? "Order" : "Send"} ${a.units} × ${productText}`);
    lines.push(`From: ${a.supplierId ? n.supplier(a.supplierId) : n.location(a.fromLocationId)}`);
    lines.push(`To:   ${n.location(a.toLocationId)}`);
  }
  if (a.forOrderIds.length) lines.push(`For:  ${a.forOrderIds.map(id => orderLine(ctx, id)).join("; ")}`);
  const option = ctx.data.options.find(o => o.id === a.optionId);
  const vehicle = ctx.data.vehicles.find(v => v.id === option?.vehicleId);
  if (vehicle && a.type !== "reroute") {
    const driver = n.employee(vehicle.driverEmployeeId);
    lines.push(`Vehicle: ${vehicle.id}${driver ? ` (driver ${driver.name})` : ""}`);
  }
  if (a.instructions) lines.push(`Note: ${a.instructions}`);
  return lines.join("\n");
}

export function taskTitle(ctx: MessageContext, a: PlanAction): string {
  const n = names(ctx.data);
  if (a.type === "call_customer") {
    const order = ctx.data.orders.find(o => o.id === a.forOrderIds[0]);
    return `Call ${ctx.contacts.get(order?.customerId ?? "")?.name ?? order?.customerId ?? "customer"} about ${a.forOrderIds.join(", ")}`;
  }
  if (a.type === "check_stock") {
    const what = n.product(a.productId)?.name;
    return `Check stock${what ? ` of ${what}` : ""} at ${n.location(a.toLocationId)}`;
  }
  const product = n.product(a.productId)?.name ?? a.productId;
  return `${ACTION_KIND_LABEL[a.type]} ${a.units} × ${product} → ${n.location(a.toLocationId)}`;
}

/** The full task message (header, approval line, instruction, why, manager note, reply line). */
export function taskMessage(
  ctx: MessageContext,
  input: { taskId: string; action: PlanAction; approverName: string; approverRole: string; approvedAt: string; why: string | null; note: string | null },
): string {
  const { action: a } = input;
  const due = a.type === "call_customer"
    ? (() => {
        const order = ctx.data.orders.find(o => o.id === a.forOrderIds[0]);
        return order ? `before ${timeLabel(order.due)}` : "today";
      })()
    : timeLabel(a.eta);
  return [
    `Task ${input.taskId} · ${ACTION_KIND_LABEL[a.type]} · due ${due}`,
    `Approved by ${input.approverName} (${roleLabel(input.approverRole)}) at ${input.approvedAt}`,
    "",
    actionInstruction(ctx, a),
    ...(input.why ? ["", `Why: ${input.why}`] : []),
    ...(input.note ? [`Note from manager: ${input.note}`] : []),
    "",
    "Reply in the app: Acknowledge · Start · Done · Can't do it",
  ].join("\n");
}

export type Situation = "late" | "partial" | "not_filled" | "on_time_after_change";

/** A customer message for an order, written from the data (draft only; nothing is sent). */
export function customerMessage(
  ctx: MessageContext,
  input: { orderId: string; situation: Situation; newTime?: string | null; tone?: "formal" | "friendly"; language?: "en" | "hi"; companyName: string },
): { to: { name: string; contactName: string | null; phone: string | null; preferredChannel: "phone" | "email" }; text: string } {
  const order = ctx.data.orders.find(o => o.id === input.orderId);
  if (!order) throw new Error(`No order ${input.orderId}. Use list_orders to find ids.`);
  const contact = ctx.contacts.get(order.customerId);
  const product = ctx.data.products.find(p => p.id === order.productId);
  const unit = product?.unit && product.unit !== "pcs" ? product.unit : "units";
  const what = `${order.units} ${unit} of ${product?.name ?? order.productId}`;
  const due = timeLabel(order.due);
  const newTime = input.newTime ? timeLabel(input.newTime) : null;
  const greet = contact?.contactName ? contact.contactName : contact?.name ?? "there";
  const friendly = input.tone === "friendly";
  let text: string;
  if (input.language === "hi") {
    const hello = `नमस्ते ${greet} जी,`;
    const body = {
      late: `हमारे सप्लायर की डिलीवरी रुकी है, इसलिए आपका ऑर्डर ${order.id} (${what}) ${due} की जगह ${newTime ?? "थोड़ी देर से"} तक तैयार होगा।`,
      partial: `हमारे सप्लायर की डिलीवरी रुकी है। ऑर्डर ${order.id} का कुछ हिस्सा ${due} पर तैयार होगा और बाकी ${newTime ?? "जल्द"} तक।`,
      not_filled: `हमारे सप्लायर की डिलीवरी रुकी है, इसलिए ऑर्डर ${order.id} (${what}) ${due} तक पूरा नहीं हो पाएगा। हम नया समय तय करने के लिए आपसे बात करना चाहेंगे।`,
      on_time_after_change: `आपका ऑर्डर ${order.id} (${what}) ${due} पर समय से तैयार रहेगा।`,
    }[input.situation];
    text = `${hello} ${body} — ${input.companyName}`;
  } else {
    const hello = friendly ? `Hi ${greet},` : `Dear ${greet},`;
    const body = {
      late: `our supplier has paused deliveries, so your order ${order.id} (${what}) will be ready on ${newTime ?? "a later date"} instead of ${due}.`,
      partial: `our supplier has paused deliveries. We can have part of your order ${order.id} (${what}) ready on ${due} and the rest ${newTime ? `on ${newTime}` : "soon after"}.`,
      not_filled: `our supplier has paused deliveries, so we cannot fill your order ${order.id} (${what}) by ${due}. We would like to agree a new time with you.`,
      on_time_after_change: `your order ${order.id} (${what}) will be ready on time, ${due}.`,
    }[input.situation];
    const close = input.situation === "on_time_after_change" ? "" : friendly ? " Sorry for the trouble. Which works for you?" : " We apologise for the inconvenience. Please let us know what works for you.";
    text = `${hello} ${body}${close} — ${input.companyName}`;
  }
  return { to: { name: contact?.name ?? order.customerId, contactName: contact?.contactName ?? null, phone: contact?.phone ?? null, preferredChannel: contact?.preferredChannel ?? "phone" }, text };
}
