export const dynamic = "force-dynamic";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyShopifyHmac } from "@/lib/shopify/webhook-verify";
import { syncProductsToCache } from "@/lib/ai/product-context";
import { syncOrderById } from "@/lib/shopify/admin";
import { announceNewOrder } from "@/lib/ai/order-alerts";
import { sendPushNotification } from "@/lib/push";

interface ShopifyOrderPayload {
  id: number;
  order_number: number;
  email?: string;
  phone?: string;
  total_price: string;
  currency: string;
  financial_status: string;
  fulfillment_status: string | null;
  created_at: string;
  line_items: unknown[];
}

// A single order or bulk edit fires many products/* webhooks at once, and each
// full sync downloads the whole catalog. Coalesce a burst into one sync.
let productSyncTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleProductSync() {
  if (productSyncTimer) return;
  productSyncTimer = setTimeout(() => {
    productSyncTimer = null;
    syncProductsToCache().catch(console.error);
  }, 60_000);
}

export async function POST(req: NextRequest) {
  const ab = await req.arrayBuffer();
  const rawBody = Buffer.from(ab);
  const hmac = req.headers.get("x-shopify-hmac-sha256") ?? "";
  const topic = req.headers.get("x-shopify-topic") ?? "";

  if (!verifyShopifyHmac(rawBody, hmac)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  const payload = JSON.parse(rawBody.toString("utf-8"));

  await db.webhookEvent.create({
    data: { source: "SHOPIFY", eventType: topic, payload, processed: false },
  });

  if (topic.startsWith("products/")) {
    scheduleProductSync();
  }

  if (
    topic === "orders/create" ||
    topic === "orders/updated" ||
    topic === "orders/paid" ||
    topic === "orders/fulfilled" ||
    topic === "fulfillments/create" ||
    topic === "fulfillments/update"
  ) {
    // Fetch the order itself and store it the same way the sync does — a
    // fulfillment payload is a shipment (its order is order_id), and the raw
    // webhook shapes differ from what the app stores.
    const p = payload as { id: number; order_id?: number; admin_graphql_api_id?: string };
    const orderGid = topic.startsWith("fulfillments/")
      ? `gid://shopify/Order/${p.order_id}`
      : p.admin_graphql_api_id ?? `gid://shopify/Order/${p.id}`;
    try {
      await syncOrderById(orderGid);
      // Radwa tells the admins about new orders, with stock availability.
      if (topic === "orders/create") {
        announceNewOrder(orderGid).catch((err) => console.error("[order-alert] failed:", err));
      }
    } catch (err) {
      console.error(`[shopify webhook] could not sync ${orderGid}:`, err);
    }

    const order = payload as ShopifyOrderPayload;
    if (topic === "orders/create") {
      const total = parseFloat(order.total_price).toLocaleString();
      sendPushNotification(
        `New Order #${order.order_number}`,
        `${total} ${order.currency}`,
        "/orders",
      ).catch(() => {});
    }
  }

  return NextResponse.json({ ok: true });
}
