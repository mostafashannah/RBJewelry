export const dynamic = "force-dynamic";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { signSession, verifyPassword } from "@/lib/auth";

const COOKIE_OPTS = {
  httpOnly: true,
  path: "/",
  maxAge: 60 * 60 * 24 * 30,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
};

export async function POST(req: NextRequest) {
  const { email: rawEmail, password } = await req.json().catch(() => ({}));
  const email = typeof rawEmail === "string" ? rawEmail.toLowerCase().trim() : "";

  if (!email || !password) {
    return NextResponse.json({ error: "Email and password required" }, { status: 400 });
  }

  // Owner account — configured via ADMIN_EMAIL / ADMIN_PASSWORD on the server.
  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase().trim();
  if (adminEmail && email === adminEmail) {
    if (!process.env.ADMIN_PASSWORD || password !== process.env.ADMIN_PASSWORD) {
      return NextResponse.json({ error: "Invalid email or password" }, { status: 401 });
    }
    const token = await signSession({ id: "admin", role: "ADMIN" });
    const res = NextResponse.json({ ok: true, role: "ADMIN" });
    res.cookies.set("rb_session", token, COOKIE_OPTS);
    return res;
  }

  // Staff accounts — stored in the database (managed from Settings → Users).
  const user = await db.user.findUnique({ where: { email } });
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    return NextResponse.json({ error: "Invalid email or password" }, { status: 401 });
  }
  const token = await signSession({ id: user.id, role: user.role });
  const res = NextResponse.json({ ok: true, role: user.role });
  res.cookies.set("rb_session", token, COOKIE_OPTS);
  return res;
}
