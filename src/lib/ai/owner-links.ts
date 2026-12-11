import { db } from "@/lib/db";

// Links an owner's social account (an Inbox conversation) to their dashboard
// user, so their DMs are answered by Radwa instead of the customer bot.
// The table is created on first use since deploys don't migrate the database.
let ensured: Promise<void> | null = null;
export function ensureOwnerLinkTables(): Promise<void> {
  ensured ??= (async () => {
    await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "OwnerLink" (
      "id" TEXT PRIMARY KEY,
      "platform" TEXT NOT NULL,
      "externalId" TEXT NOT NULL,
      "userId" TEXT NOT NULL,
      "userName" TEXT NOT NULL,
      "pendingDraft" JSONB,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    await db.$executeRawUnsafe(
      `CREATE UNIQUE INDEX IF NOT EXISTS "OwnerLink_platform_externalId_key" ON "OwnerLink"("platform", "externalId")`,
    );
  })().catch((err) => {
    ensured = null;
    throw err;
  });
  return ensured;
}

export async function findOwnerLink(platform: string, externalId: string) {
  await ensureOwnerLinkTables();
  return db.ownerLink.findUnique({ where: { platform_externalId: { platform, externalId } } });
}

export async function linkConversation(conversationId: string, user: { id: string; name: string }) {
  await ensureOwnerLinkTables();
  const conv = await db.conversation.findUnique({ where: { id: conversationId }, select: { platform: true, externalId: true } });
  if (!conv) throw new Error("Conversation not found");
  return db.ownerLink.upsert({
    where: { platform_externalId: { platform: conv.platform, externalId: conv.externalId } },
    update: { userId: user.id, userName: user.name, pendingDraft: undefined },
    create: { platform: conv.platform, externalId: conv.externalId, userId: user.id, userName: user.name },
  });
}

export async function unlinkConversation(conversationId: string) {
  await ensureOwnerLinkTables();
  const conv = await db.conversation.findUnique({ where: { id: conversationId }, select: { platform: true, externalId: true } });
  if (!conv) return;
  await db.ownerLink.deleteMany({ where: { platform: conv.platform, externalId: conv.externalId } });
}

// Links for a set of conversations (for badges in the Inbox).
export async function linksForConversations(convs: { id: string; platform: string; externalId: string }[]) {
  if (!convs.length) return {} as Record<string, { userId: string; userName: string }>;
  await ensureOwnerLinkTables();
  const links = await db.ownerLink.findMany({
    where: { OR: convs.map((c) => ({ platform: c.platform, externalId: c.externalId })) },
  });
  const out: Record<string, { userId: string; userName: string }> = {};
  for (const c of convs) {
    const l = links.find((x) => x.platform === c.platform && x.externalId === c.externalId);
    if (l) out[c.id] = { userId: l.userId, userName: l.userName };
  }
  return out;
}
