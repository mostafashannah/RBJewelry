import { db } from "@/lib/db";
import { checkAvailability } from "@/lib/inventory/availability";
import { ensureOwnerLinkTables } from "./owner-links";
import { sendOwnerMessage } from "./owner-dm";
import { sendPushNotification } from "@/lib/push";
import { fetchOrderDetail } from "@/lib/shopify/admin";

// When a new Shopify order arrives, Radwa DMs every admin who linked their
// Instagram/Messenger account: the order, and whether each piece is in stock.
let ensured: Promise<void> | null = null;
function ensureOrderAlertTable(): Promise<void> {
  ensured ??= db
    .$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "OrderAlert" (
      "orderId" TEXT PRIMARY KEY,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`)
    .then(() => undefined)
    .catch((err) => {
      ensured = null;
      throw err;
    });
  return ensured;
}

type LineItems = { customerName?: string | null; items?: { title: string; quantity: number; variantTitle?: string; sku?: string }[] };

async function buildOrderMessage(orderId: string): Promise<string | null> {
  const order = await db.shopifyOrderCache.findUnique({ where: { id: orderId } });
  if (!order) return null;
  const li = (order.lineItemsJson ?? {}) as LineItems;
  const items = li.items ?? [];
  const availability = items.length ? await checkAvailability(items) : [];

  const lines = items.map((it, i) => {
    const a = availability[i];
    const label = `${it.title}${it.variantTitle ? ` (${it.variantTitle})` : ""} ×${it.quantity}`;
    let stock: string;
    if (a && a.found && a.sizeMatched && a.inStock >= it.quantity) stock = `✅ موجود في المخزن (${a.inStock})`;
    else if (a && a.found && a.sizeMatched && a.inStock > 0) stock = `⚠️ موجود ${a.inStock} بس — محتاج ${it.quantity - a.inStock} يتصنع`;
    else if (a && a.found && !a.sizeMatched) stock = "⚠️ موجود بمقاس/لون تاني بس — محتاج يتصنع";
    else stock = "❌ مش موجود — محتاج يتصنع";
    return `- ${label}\n  ${stock}`;
  });

  const customer = [li.customerName, order.customerPhone].filter(Boolean).join(" — ");
  let address = "";
  try {
    const a = (await fetchOrderDetail(order.id.replace("gid://shopify/Order/", ""))).shippingAddress;
    if (a) address = [a.address1, a.address2, a.city, a.province].filter(Boolean).join("، ");
  } catch {
    /* address is a nice-to-have */
  }
  return [
    `🛍️ أوردر جديد #${order.orderNumber}`,
    customer ? `العميل: ${customer}` : "",
    address ? `العنوان: ${address}` : "",
    `الإجمالي: ${Math.round(order.totalPrice).toLocaleString()} ${order.currency} (${order.status})`,
    "\u0000",
    "القطع:",
    ...(lines.length ? lines : ["- (مفيش تفاصيل للقطع)"]),
  ]
    .filter((l) => l !== "")
    .map((l) => (l === "\u0000" ? "" : l)) // keep the one intended blank line
    .join("\n");
}

async function adminLinks() {
  await ensureOwnerLinkTables();
  const admins = new Set(["admin", ...(await db.user.findMany({ where: { role: "ADMIN" }, select: { id: true } })).map((u) => u.id)]);
  return (await db.ownerLink.findMany()).filter((l) => admins.has(l.userId));
}

export async function announceNewOrder(orderId: string): Promise<void> {
  await ensureOrderAlertTable();
  // Claim the order first so a duplicate webhook can't announce it twice.
  const claimed = await db.$executeRawUnsafe(
    `INSERT INTO "OrderAlert" ("orderId") VALUES ($1) ON CONFLICT DO NOTHING`,
    orderId,
  );
  if (!claimed) return;

  const text = await buildOrderMessage(orderId);
  if (!text) return;
  const links = await adminLinks();
  let delivered = 0;
  for (const l of links) {
    const conv = await db.conversation.findUnique({
      where: { platform_externalId: { platform: l.platform as never, externalId: l.externalId } },
      select: { id: true, platform: true, externalId: true },
    });
    if (!conv) continue;
    try {
      await sendOwnerMessage(conv, text);
      delivered++;
    } catch (err) {
      console.error(`[order-alert] couldn't DM ${l.userName}:`, err instanceof Error ? err.message : err);
    }
  }
  if (!delivered) sendPushNotification("🛍️ New order", text.split("\n")[0], "/orders").catch(() => {});
}

// Safety net (hourly): announce recent orders whose webhook was missed.
export async function announceMissedOrders(): Promise<number> {
  await ensureOrderAlertTable();
  const since = new Date(Date.now() - 6 * 60 * 60 * 1000);
  const recent = await db.shopifyOrderCache.findMany({ where: { createdAt: { gte: since } }, select: { id: true } });
  if (!recent.length) return 0;
  const done = await db.orderAlert.findMany({ where: { orderId: { in: recent.map((r) => r.id) } }, select: { orderId: true } });
  const doneIds = new Set(done.map((d) => d.orderId));
  let n = 0;
  for (const r of recent) {
    if (doneIds.has(r.id)) continue;
    await announceNewOrder(r.id).catch((err) => console.error("[order-alert] missed-order alert failed:", err));
    n++;
  }
  return n;
}

// ─── Pending-order reminders ──────────────────────────────────────────────────
// Once a day (daytime, Cairo), Radwa DMs admins a digest of orders that still
// haven't shipped: after 3 days as a reminder, after 7 days (past the 5–7
// business-day promise) as late. Each order is mentioned at most once a day.
const REMIND_AFTER_DAYS = 3;
const LATE_AFTER_DAYS = 7;
const CLOSED_PAYMENT = ["VOIDED", "REFUNDED", "CANCELLED", "EXPIRED"];

let pendingCol: Promise<void> | null = null;
function ensurePendingColumn(): Promise<void> {
  pendingCol ??= ensureOrderAlertTable()
    .then(() => db.$executeRawUnsafe(`ALTER TABLE "OrderAlert" ADD COLUMN IF NOT EXISTS "lastPendingReminderAt" TIMESTAMP(3)`))
    .then(() => undefined)
    .catch((err) => {
      pendingCol = null;
      throw err;
    });
  return pendingCol;
}

function cairoHour(): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", hour: "2-digit", hour12: false }).format(new Date()));
}

export async function remindPendingOrders(): Promise<number> {
  const hour = cairoHour();
  if (hour < 9 || hour >= 21) return 0;
  await ensurePendingColumn();

  const cutoff = new Date(Date.now() - REMIND_AFTER_DAYS * 24 * 60 * 60 * 1000);
  const candidates = await db.shopifyOrderCache.findMany({
    where: { createdAt: { lte: cutoff, gte: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000) } },
    orderBy: { createdAt: "asc" },
    select: { id: true, orderNumber: true, status: true, fulfillmentStatus: true, createdAt: true, totalPrice: true, lineItemsJson: true },
  });
  const open = candidates.filter((o) => {
    const [payment = "", fulfillment = ""] = o.status.toUpperCase().split(" / ");
    if (CLOSED_PAYMENT.some((c) => payment.includes(c))) return false;
    const f = (o.fulfillmentStatus ?? fulfillment).toUpperCase();
    return !(f === "FULFILLED" || f === "RESTOCKED");
  });
  if (!open.length) return 0;

  // Skip orders already mentioned in the last ~day.
  const recent = await db.$queryRawUnsafe<{ orderId: string }[]>(
    `SELECT "orderId" FROM "OrderAlert" WHERE "lastPendingReminderAt" > NOW() - INTERVAL '20 hours' AND "orderId" = ANY($1)`,
    open.map((o) => o.id),
  );
  const skip = new Set(recent.map((r) => r.orderId));
  const due = open.filter((o) => !skip.has(o.id));
  if (!due.length) return 0;

  const days = (d: Date) => Math.floor((Date.now() - d.getTime()) / (24 * 60 * 60 * 1000));
  const lines = due.map((o) => {
    const d = days(o.createdAt);
    const li = (o.lineItemsJson ?? {}) as LineItems;
    const who = li.customerName ? ` — ${li.customerName}` : "";
    const pieces = (li.items ?? []).map((it) => `${it.title}${it.variantTitle ? ` (${it.variantTitle})` : ""}`).join("، ");
    return `${d >= LATE_AFTER_DAYS ? "🔴 متأخر" : "⏳"} #${o.orderNumber}${who} — من ${d} يوم${pieces ? `\n   ${pieces}` : ""}`;
  });
  const late = due.filter((o) => days(o.createdAt) >= LATE_AFTER_DAYS).length;
  const text = [
    `⏳ رضوى بتفكرك: ${due.length} أوردر لسه متشحنوش${late ? ` (منهم ${late} متأخرين عن ميعاد الـ 5–7 أيام)` : ""}:`,
    "",
    ...lines,
  ].join("\n");

  const links = await adminLinks();
  let delivered = 0;
  for (const l of links) {
    const conv = await db.conversation.findUnique({
      where: { platform_externalId: { platform: l.platform as never, externalId: l.externalId } },
      select: { id: true, platform: true, externalId: true },
    });
    if (!conv) continue;
    try {
      await sendOwnerMessage(conv, text);
      delivered++;
    } catch (err) {
      console.error(`[pending-orders] couldn't DM ${l.userName}:`, err instanceof Error ? err.message : err);
    }
  }

  // Not delivered by DM → show on the dashboard chat bar for the admins.
  if (!delivered) {
    const { createReminder } = await import("./reminders");
    const adminIds = new Set(["admin", ...(await db.user.findMany({ where: { role: "ADMIN" }, select: { id: true } })).map((u) => u.id)]);
    for (const id of Array.from(adminIds)) {
      const r = await createReminder({ id, name: id === "admin" ? "Admin" : "Admin" }, text.slice(0, 500), new Date());
      await db.assistantReminder.update({ where: { id: r.id }, data: { error: "Couldn't DM — shown on dashboard" } });
    }
  }

  for (const o of due) {
    await db.$executeRawUnsafe(
      `INSERT INTO "OrderAlert" ("orderId", "lastPendingReminderAt") VALUES ($1, NOW())
       ON CONFLICT ("orderId") DO UPDATE SET "lastPendingReminderAt" = NOW()`,
      o.id,
    );
  }
  return due.length;
}
