export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { deliverDueReminders } from "@/lib/ai/reminders";

// Hit every few minutes by cron. One indexed query when nothing is due.
export async function GET() {
  try {
    return NextResponse.json({ ok: true, ...(await deliverDueReminders()) });
  } catch (err) {
    console.error("[reminders] run failed:", err);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
