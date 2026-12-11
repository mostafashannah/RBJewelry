import { db } from "@/lib/db";
import { ensureOwnerLinkTables } from "./owner-links";
import { sendOwnerMessage } from "./owner-dm";
import { sendPushNotification } from "@/lib/push";

// Reminders Radwa sets ("فكريني بكرة …"). Delivered by Instagram/Messenger DM
// to the user's linked account; if that fails (e.g. Instagram's 24-hour rule),
// they stay pending and show on the dashboard. Table created on first use.
let ensured: Promise<void> | null = null;
export function ensureReminderTable(): Promise<void> {
  ensured ??= (async () => {
    await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "AssistantReminder" (
      "id" TEXT PRIMARY KEY,
      "userId" TEXT NOT NULL,
      "userName" TEXT NOT NULL,
      "text" TEXT NOT NULL,
      "dueAt" TIMESTAMP(3) NOT NULL,
      "sentAt" TIMESTAMP(3),
      "channel" TEXT,
      "error" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "AssistantReminder_dueAt_idx" ON "AssistantReminder"("dueAt")`);
    await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "AssistantReminder_userId_idx" ON "AssistantReminder"("userId")`);
  })().catch((err) => {
    ensured = null;
    throw err;
  });
  return ensured;
}

export async function createReminder(user: { id: string; name: string }, text: string, dueAt: Date) {
  await ensureReminderTable();
  return db.assistantReminder.create({
    data: { userId: user.id, userName: user.name, text: text.trim().slice(0, 500), dueAt },
    select: { id: true, dueAt: true },
  });
}

export async function cancelReminder(user: { id: string }, id: string) {
  await ensureReminderTable();
  return (await db.assistantReminder.deleteMany({ where: { id, userId: user.id, sentAt: null } })).count > 0;
}

// Upcoming reminders plus due ones that couldn't be delivered.
export async function remindersForUser(userId: string) {
  await ensureReminderTable();
  return db.assistantReminder.findMany({
    where: { userId, sentAt: null },
    orderBy: { dueAt: "asc" },
    take: 30,
    select: { id: true, text: true, dueAt: true, error: true },
  });
}

// Called every few minutes by cron: deliver reminders that are due.
export async function deliverDueReminders(): Promise<{ sent: number; failed: number }> {
  await Promise.all([ensureReminderTable(), ensureOwnerLinkTables()]);
  const due = await db.assistantReminder.findMany({
    where: { sentAt: null, dueAt: { lte: new Date() } },
    take: 20,
  });
  let sent = 0;
  let failed = 0;
  for (const r of due) {
    const text = `⏰ رضوى بتفكرك: ${r.text}`;
    const links = await db.ownerLink.findMany({ where: { userId: r.userId } });
    let delivered: string | null = null;
    let lastError: string | null = null;
    for (const l of links) {
      const conv = await db.conversation.findUnique({
        where: { platform_externalId: { platform: l.platform as never, externalId: l.externalId } },
        select: { id: true, platform: true, externalId: true },
      });
      if (!conv) continue;
      try {
        await sendOwnerMessage(conv, text);
        delivered = l.platform;
        break;
      } catch (err) {
        lastError = err instanceof Error ? err.message.slice(0, 300) : String(err);
      }
    }
    sendPushNotification("⏰ Reminder", r.text, "/dashboard").catch(() => {});
    if (delivered) {
      await db.assistantReminder.update({ where: { id: r.id }, data: { sentAt: new Date(), channel: delivered, error: null } });
      sent++;
    } else {
      // Stay pending (shown on the dashboard); retry hourly — e.g. once the
      // owner messages the account again — and give up after 3 days.
      const giveUp = Date.now() - r.createdAt.getTime() > 3 * 24 * 60 * 60 * 1000;
      await db.assistantReminder.update({
        where: { id: r.id },
        data: {
          error: lastError ?? (links.length ? "Couldn't send" : "No linked Instagram/Messenger account"),
          ...(giveUp ? { sentAt: new Date(), channel: "undelivered" } : { dueAt: new Date(Date.now() + 60 * 60 * 1000) }),
        },
      });
      failed++;
    }
  }
  return { sent, failed };
}
