export const dynamic = "force-dynamic";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { financeEntriesSchema, saveFinanceEntries } from "@/lib/finance/save-finance";
import { getRequestUser } from "@/lib/ai/assistant-log";

// Saves expenses/investments that Radwa drafted and the user confirmed on the dashboard.
export async function POST(req: NextRequest) {
  const parsed = z.object({ entries: financeEntriesSchema }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid entries" }, { status: 400 });
  const user = await getRequestUser(req);
  const saved = await saveFinanceEntries(parsed.data.entries, user?.name ?? "dashboard");
  return NextResponse.json({ ok: true, saved });
}
