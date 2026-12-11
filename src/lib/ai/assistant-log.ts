import { db } from "@/lib/db";
import { getSessionFromRequest } from "@/lib/auth";

// Stores Radwa conversations so the admin can review them per user.
// Deploys don't migrate the database, so the table is created on first use.
let ensured: Promise<void> | null = null;
export function ensureAssistantLogTable(): Promise<void> {
  ensured ??= (async () => {
    await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "AssistantMessage" (
      "id" TEXT PRIMARY KEY,
      "conversationId" TEXT NOT NULL,
      "userId" TEXT NOT NULL,
      "userName" TEXT NOT NULL,
      "role" TEXT NOT NULL,
      "content" TEXT NOT NULL,
      "mode" TEXT NOT NULL DEFAULT 'chat',
      "model" TEXT,
      "stockDraft" JSONB,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    await db.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "AssistantMessage_userId_createdAt_idx" ON "AssistantMessage"("userId", "createdAt")`,
    );
    await db.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "AssistantMessage_conversationId_idx" ON "AssistantMessage"("conversationId")`,
    );
  })().catch((err) => {
    ensured = null;
    throw err;
  });
  return ensured;
}

export async function getRequestUser(req: Request): Promise<{ id: string; name: string; role: string } | null> {
  const session = await getSessionFromRequest(req);
  if (!session) return null;
  if (session.id === "admin") return { id: "admin", name: "Admin", role: "ADMIN" };
  const user = await db.user.findUnique({ where: { id: session.id }, select: { name: true, email: true } }).catch(() => null);
  return { id: session.id, name: user?.name || user?.email || "Staff", role: session.role };
}

export async function logAssistantExchange(entry: {
  conversationId: string;
  user: { id: string; name: string };
  question: string;
  answer: string;
  mode: string;
  model: string;
  stockDraft: unknown;
}): Promise<void> {
  await ensureAssistantLogTable();
  const base = { conversationId: entry.conversationId, userId: entry.user.id, userName: entry.user.name, mode: entry.mode };
  await db.assistantMessage.createMany({
    data: [
      { ...base, role: "user", content: entry.question },
      {
        ...base,
        role: "assistant",
        content: entry.answer,
        model: entry.model,
        stockDraft: entry.stockDraft ? (entry.stockDraft as object) : undefined,
        // keep the answer strictly after the question when sorting
        createdAt: new Date(Date.now() + 1),
      },
    ],
  });
}
