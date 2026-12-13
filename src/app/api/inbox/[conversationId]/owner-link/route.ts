export const dynamic = "force-dynamic";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getSessionFromRequest } from "@/lib/auth";
import { linkConversation, unlinkConversation, linksForConversations } from "@/lib/ai/owner-links";

// Admin-only: link an Inbox conversation (an owner's Instagram/Facebook/
// WhatsApp account) to a team member, so their DMs go to Radwa.
async function requireAdmin(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  return session?.role === "ADMIN";
}

async function teamMembers() {
  const users = await db.user.findMany({ select: { id: true, name: true, email: true }, orderBy: { createdAt: "asc" } });
  return [{ id: "admin", name: "Admin (owner login)" }, ...users.map((u) => ({ id: u.id, name: u.name || u.email }))];
}

export async function GET(req: NextRequest, { params: paramsPromise }: { params: Promise<{ conversationId: string }> }) {
  const params = await paramsPromise;
  if (!(await requireAdmin(req))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const conv = await db.conversation.findUnique({ where: { id: params.conversationId }, select: { id: true, platform: true, externalId: true } });
  if (!conv) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const links = await linksForConversations([conv]);
  return NextResponse.json({ link: links[conv.id] ?? null, team: await teamMembers() });
}

const body = z.object({ userId: z.string().min(1), name: z.string().min(1).max(80).optional() });

export async function POST(req: NextRequest, { params: paramsPromise }: { params: Promise<{ conversationId: string }> }) {
  const params = await paramsPromise;
  if (!(await requireAdmin(req))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const member = (await teamMembers()).find((m) => m.id === parsed.data.userId);
  if (!member) return NextResponse.json({ error: "Unknown team member" }, { status: 400 });
  const name = parsed.data.name?.trim() || (member.id === "admin" ? "Admin" : member.name);
  const link = await linkConversation(params.conversationId, { id: member.id, name });
  return NextResponse.json({ link: { userId: link.userId, userName: link.userName } });
}

export async function DELETE(req: NextRequest, { params: paramsPromise }: { params: Promise<{ conversationId: string }> }) {
  const params = await paramsPromise;
  if (!(await requireAdmin(req))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  await unlinkConversation(params.conversationId);
  return NextResponse.json({ ok: true });
}
