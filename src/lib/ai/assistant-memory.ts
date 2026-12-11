import { db } from "@/lib/db";
import { ensureAssistantLogTable } from "./assistant-log";

// Radwa's long-term memory: facts she was told to keep, either personal (one
// user) or shared with the whole team. Created on first use since deploys
// don't migrate the database.
let ensured: Promise<void> | null = null;
export function ensureMemoryTable(): Promise<void> {
  ensured ??= (async () => {
    await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "AssistantMemory" (
      "id" TEXT PRIMARY KEY,
      "userId" TEXT,
      "userName" TEXT,
      "scope" TEXT NOT NULL DEFAULT 'personal',
      "content" TEXT NOT NULL,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "AssistantMemory_userId_idx" ON "AssistantMemory"("userId")`);
  })().catch((err) => {
    ensured = null;
    throw err;
  });
  return ensured;
}

export type MemoryItem = { id: string; scope: string; content: string; userName: string | null; createdAt: Date };

export async function listMemories(userId: string): Promise<MemoryItem[]> {
  await ensureMemoryTable();
  return db.assistantMemory.findMany({
    where: { OR: [{ scope: "team" }, { scope: "personal", userId }] },
    orderBy: { createdAt: "asc" },
    take: 200,
    select: { id: true, scope: true, content: true, userName: true, createdAt: true },
  });
}

export async function saveMemory(user: { id: string; name: string }, content: string, scope: "personal" | "team") {
  await ensureMemoryTable();
  return db.assistantMemory.create({
    data: { userId: user.id, userName: user.name, scope, content: content.trim().slice(0, 1000) },
    select: { id: true },
  });
}

// Users may delete their own memories and team memories, not other people's personal ones.
export async function forgetMemory(user: { id: string }, id: string): Promise<boolean> {
  await ensureMemoryTable();
  const res = await db.assistantMemory.deleteMany({
    where: { id, OR: [{ scope: "team" }, { userId: user.id }] },
  });
  return res.count > 0;
}

// The user's recent earlier conversations with Radwa, for continuity.
export async function recentHistory(userId: string, excludeConversationId?: string): Promise<string> {
  await ensureAssistantLogTable();
  const rows = await db.assistantMessage.findMany({
    where: { userId, ...(excludeConversationId ? { NOT: { conversationId: excludeConversationId } } : {}) },
    orderBy: { createdAt: "desc" },
    take: 16,
    select: { role: true, content: true, createdAt: true },
  });
  if (!rows.length) return "";
  return rows
    .reverse()
    .map((r) => `[${r.createdAt.toISOString().slice(0, 16).replace("T", " ")}] ${r.role === "user" ? "They" : "You"}: ${r.content.replace(/\s+/g, " ").slice(0, 300)}`)
    .join("\n");
}
