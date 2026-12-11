export const dynamic = "force-dynamic";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionFromRequest } from "@/lib/auth";
import { ensureAssistantLogTable } from "@/lib/ai/assistant-log";

// Admin-only review of Radwa conversations.
// GET                      → users with message counts and last activity
// GET ?userId=x            → that user's conversations (newest first)
// GET ?conversationId=y    → all messages of one conversation
export async function GET(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (session?.role !== "ADMIN") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  await ensureAssistantLogTable();

  const { searchParams } = req.nextUrl;
  const conversationId = searchParams.get("conversationId");
  const userId = searchParams.get("userId");

  if (conversationId) {
    const messages = await db.assistantMessage.findMany({
      where: { conversationId },
      orderBy: { createdAt: "asc" },
      take: 400,
    });
    return NextResponse.json({ messages });
  }

  if (userId) {
    const rows = await db.assistantMessage.findMany({
      where: { userId, role: "user" },
      orderBy: { createdAt: "desc" },
      take: 500,
      select: { conversationId: true, content: true, mode: true, createdAt: true },
    });
    const byConv = new Map<string, { conversationId: string; firstQuestion: string; questions: number; voice: boolean; lastAt: Date; startedAt: Date }>();
    for (const r of rows) {
      const c = byConv.get(r.conversationId);
      if (!c) {
        byConv.set(r.conversationId, {
          conversationId: r.conversationId, firstQuestion: r.content, questions: 1,
          voice: r.mode === "voice", lastAt: r.createdAt, startedAt: r.createdAt,
        });
      } else {
        c.questions += 1;
        c.firstQuestion = r.content; // rows are newest-first, so this ends on the first question
        c.startedAt = r.createdAt;
        c.voice ||= r.mode === "voice";
      }
    }
    return NextResponse.json({ conversations: Array.from(byConv.values()) });
  }

  const grouped = await db.assistantMessage.groupBy({
    by: ["userId", "userName"],
    where: { role: "user" },
    _count: { _all: true },
    _max: { createdAt: true },
  });
  const users = grouped
    .map((g) => ({ userId: g.userId, userName: g.userName, questions: g._count._all, lastAt: g._max.createdAt }))
    .sort((a, b) => (b.lastAt?.getTime() ?? 0) - (a.lastAt?.getTime() ?? 0));
  return NextResponse.json({ users });
}
