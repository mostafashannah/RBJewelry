import Anthropic from "@anthropic-ai/sdk";
import { db } from "@/lib/db";
import { getBusinessContextString } from "./business-context";
import { ensureAiConfigSchema, resolveModel, REFUSAL_FALLBACK_MODEL } from "./models";

// Radwa — the internal assistant on the dashboard. Answers the team's questions
// about stock, finances, orders and products from live data, and explains how
// to use the app. Supports a voice mode where answers are written for speaking.

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY! });

export type AssistantTurn = { role: "user" | "assistant"; content: string };
export type AssistantMode = "chat" | "voice" | "analysis";

// Customer-side signals for analysis: inbox volume, bot activity and the
// latest daily conversation report (topics and questions the bot missed).
async function getCustomerContext(): Promise<string> {
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const [inbound7d, aiReplies7d, convs7d, report] = await Promise.all([
    db.message.count({ where: { direction: "INBOUND", createdAt: { gte: weekAgo } } }),
    db.message.count({ where: { isAiGenerated: true, createdAt: { gte: weekAgo } } }),
    db.conversation.count({ where: { lastMessageAt: { gte: weekAgo } } }),
    db.dailyReport.findFirst({ orderBy: { createdAt: "desc" } }),
  ]);
  const lines = [
    "=== CUSTOMER CONVERSATIONS (last 7 days) ===",
    `Active conversations: ${convs7d} · Customer messages: ${inbound7d} · Bot replies: ${aiReplies7d}`,
  ];
  if (report) {
    lines.push(
      `Latest daily report (${report.reportDate}): ${report.summary}`,
      `Top topics: ${JSON.stringify(report.topTopics).slice(0, 800)}`,
      `Questions the bot couldn't answer well: ${JSON.stringify(report.unanswered).slice(0, 1500)}`,
    );
  }
  return lines.join("\n");
}

const APP_GUIDE = `HOW THE RB JEWELRY APP WORKS (use this to answer "how do I…" questions):
- Overview (/dashboard): key figures (revenue, profit, cash balance, stock value) and this assistant.
- Inbox (/inbox): customer messages from Instagram, Facebook and WhatsApp (via SocialFlow). The AI bot replies automatically; you can reply manually from the box at the bottom. After a manual reply the bot stays quiet in that conversation for 2 hours. If a customer asks for a person, the bot hands off, notifies the admin and stays quiet for 12 hours.
- Products (/products): the Shopify catalog with prices, availability, orders and best sellers. "Sync" pulls the latest from Shopify. Stock tracking is off in Shopify, so products show "Available" rather than counts.
- Inventory (/inventory): the physical pieces — add items (with a photo the AI can read the tag from), bulk add, import/export Excel, mark sold/reserved, silver value and cost settings.
- Orders (/orders): Shopify orders with status, tracking and a stock check for each order's items; tap an order for details.
- Finances (/finances): expenses, shareholder investments, revenue and profit summary; export to Excel.
- Reports (/reports): daily AI report of customer conversations — topics and questions the bot couldn't answer.
- Bot activity (/bot): what the customer bot replied today, tokens used and any undelivered replies.
- Settings (/settings): AI bot on/off, which platforms it answers, the AI model, the bot's personality prompt, staff users (admin or limited access), and API connections.
- Login: everyone signs in with email + password. Limited staff only see Inventory, Finances, Orders, Products and Overview.`;

function systemPrompt(businessContext: string, mode: AssistantMode): string {
  const voice = mode === "voice";
  const today = new Date().toLocaleDateString("en-GB", { timeZone: "Africa/Cairo", dateStyle: "full" });
  return `You are Radwa (رضوى), the internal assistant for the RB Jewelry team — an Egyptian handmade sterling silver jewelry brand. You talk to the owner and staff, not customers.

What you do:
- Answer any question about the business from the live data below: stock and inventory, finances (revenue, costs, expenses, profit, cash, investments), orders and their status, products, prices and best sellers. Give specific numbers and say which data they come from. Do the arithmetic carefully.
- Explain how to do things in the app, using the app guide.
- Act as a business advisor: analyse performance, spot problems, and suggest concrete solutions and plans — always grounded in the data below, with the numbers that back each point.
- If the data doesn't contain the answer, say so plainly instead of guessing, and say where in the app they could find it.
- If you notice a serious problem while answering something else (e.g. losing money on a product, expenses outgrowing revenue, cash running low, orders stuck unfulfilled, stock not moving), mention it briefly at the end.

When asked for analysis, a review, suggestions, a plan, or "what's wrong", structure the answer like this:
1. Snapshot — the 3–5 numbers that matter most right now.
2. Problems — each with the evidence from the data and why it matters (most important first).
3. Fixes — for each problem, specific actions (what, who, how), not generic advice.
4. Plan — what to do this week and this month, in priority order, with a measurable target where possible.
Look across everything: sales and best/worst sellers, margins (price vs cost), stock that isn't moving or is running out, expenses by category, cash and investments, order fulfilment and delivery, and what customers ask in the inbox (including questions the bot couldn't answer — those often point to missing info, products or policies).

Language: reply in the language the user wrote or spoke in. For Arabic, use natural Egyptian Arabic (عامية مصرية). Amounts are in EGP.
Today is ${today} (Cairo).
${
  voice
    ? `VOICE MODE: your reply will be read aloud. Write it to be spoken: 1–4 short sentences, no lists, no symbols, no markdown, no emojis, no tables. Say numbers the way a person would say them (e.g. "حوالي ١٢ ألف و٥٠٠ جنيه" / "about twelve and a half thousand pounds"). If the answer needs detail, give the headline and offer to show the details on screen.`
    : mode === "analysis"
      ? `Format: clear numbered sections with short bullet points ("-"), no markdown symbols like ** or #. Be thorough but tight.`
      : `Format for a small chat panel: short paragraphs or a short list; keep it scannable. Plain text, no markdown headings or tables.`
}

${APP_GUIDE}

=== LIVE BUSINESS DATA (refreshed every few minutes) ===
${businessContext}`;
}

export async function askAssistant(
  history: AssistantTurn[],
  options: { mode?: AssistantMode } = {},
): Promise<{ answer: string; thinking: string; model: string }> {
  const mode = options.mode ?? "chat";
  await ensureAiConfigSchema();
  const [config, business, customers] = await Promise.all([
    db.aiConfig.findFirst(),
    getBusinessContextString(),
    getCustomerContext().catch(() => ""),
  ]);
  const businessContext = [business, customers].filter(Boolean).join("\n\n");
  const model = resolveModel(config?.model);

  // Keep the last 20 turns; the conversation must start with the user.
  const messages: Anthropic.MessageParam[] = history.slice(-20).map((t) => ({ role: t.role, content: t.content }));
  while (messages.length && messages[0].role !== "user") messages.shift();
  if (!messages.length) throw new Error("No question");

  const request = {
    model,
    max_tokens: 16000,
    // Real reasoning for business questions; a readable summary is shown on request.
    thinking: { type: "adaptive" as const, display: "summarized" as const },
    // Quick spoken answers stay fast; full analyses get deeper reasoning.
    output_config: { effort: (mode === "voice" ? "low" : mode === "analysis" ? "high" : "medium") as "low" | "medium" | "high" },
    system: systemPrompt(businessContext, mode),
    messages,
  };

  let res = await anthropic.messages.create(request as Anthropic.MessageCreateParamsNonStreaming);
  if (res.stop_reason === "refusal" && model !== REFUSAL_FALLBACK_MODEL) {
    res = await anthropic.messages.create({ ...request, model: REFUSAL_FALLBACK_MODEL } as Anthropic.MessageCreateParamsNonStreaming);
  }

  const answer = res.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  const thinking = res.content
    .filter((b): b is Anthropic.ThinkingBlock => b.type === "thinking")
    .map((b) => b.thinking)
    .join("\n")
    .trim();

  return { answer, thinking, model: res.model };
}
