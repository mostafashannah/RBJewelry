export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionFromRequest } from "@/lib/auth";

// Live view of what the bot has been doing: today's volume, token use and the latest replies.
export async function GET(req: Request) {
  const session = await getSessionFromRequest(req);
  if (session?.role !== "ADMIN") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const lastHour = new Date(Date.now() - 60 * 60 * 1000);

  const [todayTotals, lastHourCount, inboundToday, recent] = await Promise.all([
    db.aiReply.aggregate({
      where: { createdAt: { gte: startOfDay } },
      _count: { _all: true },
      _sum: { inputTokens: true, outputTokens: true },
      _avg: { processingMs: true },
    }),
    db.aiReply.count({ where: { createdAt: { gte: lastHour } } }),
    db.message.count({ where: { direction: "INBOUND", createdAt: { gte: startOfDay } } }),
    db.aiReply.findMany({
      orderBy: { createdAt: "desc" },
      take: 25,
      select: {
        id: true, createdAt: true, finalReply: true, inputTokens: true, outputTokens: true, processingMs: true,
        conversation: { select: { id: true, platform: true, displayName: true } },
        message: { select: { deliveredAt: true } },
      },
    }),
  ]);

  return NextResponse.json({
    today: {
      replies: todayTotals._count._all,
      inbound: inboundToday,
      inputTokens: todayTotals._sum.inputTokens ?? 0,
      outputTokens: todayTotals._sum.outputTokens ?? 0,
      avgMs: Math.round(todayTotals._avg.processingMs ?? 0),
    },
    lastHour: lastHourCount,
    recent: recent.map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      reply: r.finalReply,
      tokens: r.inputTokens + r.outputTokens,
      ms: r.processingMs,
      delivered: Boolean(r.message.deliveredAt),
      conversationId: r.conversation.id,
      platform: r.conversation.platform,
      customer: r.conversation.displayName,
    })),
  });
}
