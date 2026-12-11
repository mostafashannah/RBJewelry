export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

// Hit daily by a cron job. Two jobs:
// 1. Touch the database so the free Supabase project never goes idle and pauses.
// 2. Delete stored webhook payloads older than 30 days so the table doesn't grow forever.
let lastPrune = 0;

export async function GET() {
  try {
    await db.$queryRaw`SELECT 1`;

    let pruned = 0;
    if (Date.now() - lastPrune > 60 * 60 * 1000) {
      lastPrune = Date.now();
      const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      ({ count: pruned } = await db.webhookEvent.deleteMany({ where: { receivedAt: { lt: cutoff } } }));
    }

    return NextResponse.json({ ok: true, pruned });
  } catch (err) {
    console.error("[health] check failed:", err);
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
