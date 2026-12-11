export const dynamic = "force-dynamic";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getRequestUser } from "@/lib/ai/assistant-log";
import { ensureReminderTable } from "@/lib/ai/reminders";

// The signed-in user's reminders that are due now or couldn't be delivered
// by DM — shown on the dashboard. DELETE ?id= dismisses one.
export async function GET(req: NextRequest) {
  const user = await getRequestUser(req);
  if (!user) return NextResponse.json({ reminders: [] });
  await ensureReminderTable();
  const reminders = await db.assistantReminder.findMany({
    where: {
      userId: user.id,
      OR: [{ sentAt: null, error: { not: null } }, { channel: "undelivered", sentAt: { gte: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000) } }],
    },
    orderBy: { dueAt: "asc" },
    take: 10,
    select: { id: true, text: true, dueAt: true },
  });
  return NextResponse.json({ reminders });
}

export async function DELETE(req: NextRequest) {
  const user = await getRequestUser(req);
  const id = req.nextUrl.searchParams.get("id");
  if (!user || !id) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  await ensureReminderTable();
  await db.assistantReminder.updateMany({
    where: { id, userId: user.id },
    data: { sentAt: new Date(), channel: "dismissed", error: null },
  });
  return NextResponse.json({ ok: true });
}
