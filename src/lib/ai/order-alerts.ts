import { db } from "@/lib/db";
import { checkAvailability } from "@/lib/inventory/availability";
import { ensureOwnerLinkTables } from "./owner-links";
import { sendOwnerMessage } from "./owner-dm";
import { sendPushNotification } from "@/lib/push";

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
  return [
    `🛍️ أوردر جديد #${order.orderNumber}`,
    customer ? `العميل: ${customer}` : "",
    `الإجمالي: ${Math.round(order.totalPrice).toLocaleString()} ${order.currency} (${order.status})`,
    "",
    "القطع:",
    ...(lines.length ? lines : ["- (مفيش تفاصيل للقطع)"]),
  ]
    .filter((l, i) => l !== "" || i === 3)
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
