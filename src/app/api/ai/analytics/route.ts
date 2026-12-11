export const dynamic = "force-dynamic";
import { NextRequest, NextResponse } from "next/server";
import { askAssistant } from "@/lib/ai/assistant";
import { z } from "zod";

// Radwa, the dashboard assistant. Takes the whole conversation so she can
// follow up; `question` alone still works for older callers.
const turn = z.object({ role: z.enum(["user", "assistant"]), content: z.string().min(1).max(8000) });
const schema = z.object({
  messages: z.array(turn).min(1).max(40).optional(),
  question: z.string().min(1).max(2000).optional(),
  voice: z.boolean().optional(),
  mode: z.enum(["chat", "voice", "analysis"]).optional(),
});

export async function POST(req: NextRequest) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success || (!parsed.data.messages && !parsed.data.question)) {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  const history = parsed.data.messages ?? [{ role: "user" as const, content: parsed.data.question! }];

  try {
    const mode = parsed.data.mode ?? (parsed.data.voice ? "voice" : "chat");
    const result = await askAssistant(history, { mode });
    return NextResponse.json(result);
  } catch (err) {
    console.error("[assistant] failed:", err);
    return NextResponse.json({ error: "Radwa couldn't answer right now — try again." }, { status: 500 });
  }
}
