export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export async function GET() {
  try {
    const orders = await db.shopifyOrderCache.findMany({
      orderBy: { createdAt: "desc" },
      select: {
        id: true, orderNumber: true, status: true, totalPrice: true, currency: true,
        customerEmail: true, customerPhone: true, trackingNumber: true, trackingUrl: true,
        fulfillmentStatus: true, createdAt: true, lineItemsJson: true,
      },
    });
    return NextResponse.json({ orders });
  } catch (err) {
    return NextResponse.json({ error: String(err), orders: [] }, { status: 500 });
  }
}
