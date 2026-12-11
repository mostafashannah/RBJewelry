export const dynamic = "force-dynamic";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { saveStockItems, stockItemsSchema } from "@/lib/inventory/save-stock";
import { getRequestUser } from "@/lib/ai/assistant-log";

// Saves stock items that Radwa drafted and the user confirmed on the dashboard.
const schema = z.object({ items: stockItemsSchema });

export async function POST(req: NextRequest) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid items", details: parsed.error.issues.slice(0, 3) }, { status: 400 });
  }
  const user = await getRequestUser(req);
  const result = await saveStockItems(parsed.data.items, user?.name ?? "dashboard");
  return NextResponse.json({ ok: true, ...result });
}
