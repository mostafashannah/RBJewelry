export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureShopifyWebhooks, syncRecentOrders, removeDuplicateOrders } from "@/lib/shopify/admin";
import { announceMissedOrders, remindPendingOrders } from "@/lib/ai/order-alerts";

// Hit hourly by a cron job (one tiny request). It:
// 1. Touches the database so the free Supabase project never goes idle and pauses.
// 2. Daily: prunes stored webhook payloads older than 30 days, and makes sure
//    Shopify's order/product webhooks point at this site (orders then arrive
//    instantly by push — no polling).
// 3. Hourly safety net: pulls only orders changed in the last 3 days, in case
//    a webhook was ever missed.
let lastDaily = 0;
let lastOrderSync = 0;

export async function GET() {
  const report: Record<string, unknown> = { ok: true };
  try {
    await db.$queryRaw`SELECT 1`;
  } catch (err) {
    console.error("[health] database check failed:", err);
    return NextResponse.json({ ok: false }, { status: 503 });
  }

  if (Date.now() - lastDaily > 23 * 60 * 60 * 1000) {
    lastDaily = Date.now();
    const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    report.pruned = (await db.webhookEvent.deleteMany({ where: { receivedAt: { lt: cutoff } } })).count;
    report.duplicateOrdersRemoved = await removeDuplicateOrders().catch(() => 0);
    try {
      report.webhooks = await ensureShopifyWebhooks(process.env.APP_URL ?? "https://rbjewelry.store");
    } catch (err) {
      report.webhooks = { error: err instanceof Error ? err.message : String(err) };
      console.error("[health] webhook check failed:", err);
    }
  }

  if (Date.now() - lastOrderSync > 50 * 60 * 1000) {
    lastOrderSync = Date.now();
    try {
      report.recentOrdersSynced = await syncRecentOrders(3);
      report.missedOrderAlerts = await announceMissedOrders();
      report.pendingOrdersReminded = await remindPendingOrders();
    } catch (err) {
      report.recentOrdersSynced = { error: err instanceof Error ? err.message : String(err) };
      console.error("[health] recent order sync failed:", err);
    }
  }

  return NextResponse.json(report);
}
