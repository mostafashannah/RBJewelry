import Anthropic from "@anthropic-ai/sdk";
import { db } from "@/lib/db";
import { getBusinessContextString } from "./business-context";
import { ensureAiConfigSchema, resolveModel, REFUSAL_FALLBACK_MODEL } from "./models";
import { getStockCatalogContext, CATEGORIES, MATERIALS } from "@/lib/inventory/catalog";
import { getSilverQuote, getEgyptSilverPrices, SILVER_PURITY } from "@/lib/pricing/silver";
import { listMemories, saveMemory, forgetMemory, recentHistory } from "./assistant-memory";
import { createReminder, cancelReminder, remindersForUser } from "./reminders";
import { EXPENSE_CATEGORIES, financeEntriesSchema, type FinanceEntry } from "@/lib/finance/save-finance";
import { fetchOrderDetail } from "@/lib/shopify/admin";

// Full details of one Shopify order (address, contact, payment, tracking),
// looked up live when Radwa needs more than the order summaries she has.
async function orderDetailsFor(orderNumber: string): Promise<string> {
  const num = orderNumber.replace(/[^0-9]/g, "");
  const row = await db.shopifyOrderCache.findFirst({ where: { orderNumber: num }, select: { id: true } });
  if (!row) return `No order #${num} found.`;
  const d = await fetchOrderDetail(row.id.replace("gid://shopify/Order/", ""));
  const a = d.shippingAddress;
  return JSON.stringify({
    order: d.name,
    created: d.createdAt,
    payment: d.financialStatus,
    fulfillment: d.fulfillmentStatus,
    total: `${d.total} ${d.currency}`,
    shippingFee: d.shipping,
    discounts: d.discounts,
    discountCodes: d.discountCodes,
    customer: { email: d.email, phone: d.phone },
    shippingAddress: a
      ? { name: a.name, address: [a.address1, a.address2].filter(Boolean).join(", "), city: a.city, governorate: a.province, country: a.country, phone: a.phone }
      : null,
    items: d.lineItems.map((li) => ({ title: li.title, variant: li.variantTitle, sku: li.sku, qty: li.quantity, price: li.unitPrice })),
    paymentMethods: d.transactions.map((t) => `${t.gateway} ${t.kind} ${t.status} ${t.amount}`),
    tracking: d.fulfillments.map((f) => ({ status: f.status, company: f.company, number: f.trackingNumber, url: f.trackingUrl })),
    note: d.note,
    tags: d.tags,
  });
}

// Cairo local "YYYY-MM-DDTHH:mm" → Date, using Egypt's offset on that date (DST-aware).
export function cairoLocalToDate(local: string): Date | null {
  const m = local.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (!m) return null;
  const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  const tz = new Intl.DateTimeFormat("en-US", { timeZone: "Africa/Cairo", timeZoneName: "longOffset" })
    .formatToParts(new Date(asUtc))
    .find((p) => p.type === "timeZoneName")?.value ?? "GMT+02:00";
  const o = tz.match(/([+-])(\d{2}):?(\d{2})?/);
  const offsetMin = o ? (o[1] === "-" ? -1 : 1) * (+o[2] * 60 + +(o[3] ?? 0)) : 120;
  return new Date(asUtc - offsetMin * 60 * 1000);
}

const cairoNow = () =>
  new Date().toLocaleString("en-GB", { timeZone: "Africa/Cairo", weekday: "long", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

// Radwa — the internal assistant on the dashboard. Answers the team's questions
// about stock, finances, orders and products from live data, and explains how
// to use the app. Supports a voice mode where answers are written for speaking.

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY! });

export type AssistantTurn = { role: "user" | "assistant"; content: string };
export type AssistantMode = "chat" | "voice" | "analysis" | "dm";

export type StockDraftItem = {
  name: string;
  sku: string | null;
  category: string;
  material: string;
  weightG: number;
  colors: string[];
  size: string | null;
  quantity: number;
  priceEGP: number | null;
  notes: string | null;
};

// Radwa never writes stock directly: this tool only drafts the items, and the
// dashboard shows them on a card the user must confirm.
const STOCK_TOOL: Anthropic.Tool = {
  name: "propose_stock_add",
  description:
    "Draft new pieces to add to the physical inventory (stock) when the user asks to add/register stock, e.g. 'add emerald size 6 red 4gm gold plated'. Match each piece to the STOCK CATALOG: use the exact product title and the exact variant SKU for the color/size. The user confirms on screen before anything is saved. Call it once with all pieces.",
  input_schema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "Catalog title plus variant, e.g. 'Emerald Cut Ring (Red / 6)'" },
            sku: { type: ["string", "null"], description: "Exact variant SKU from the catalog, or null if no match" },
            category: { type: "string", enum: [...CATEGORIES] },
            material: { type: "string", enum: [...MATERIALS], description: "'gold plated' → Gold-Plated Silver; plain silver → Sterling Silver" },
            weightG: { type: "number", description: "Weight in grams as the user said it; else the catalog standard weight" },
            colors: { type: "array", items: { type: "string" }, description: "Stone/variant color, e.g. ['Red']" },
            size: { type: ["string", "null"] },
            quantity: { type: "integer", minimum: 1 },
            priceEGP: { type: ["number", "null"], description: "Catalog selling price unless the user gave one" },
            notes: { type: ["string", "null"], description: "Anything uncertain, e.g. 'heard \"emrled\" → Emerald Cut Ring'" },
          },
          required: ["name", "category", "material", "weightG", "quantity"],
        },
      },
    },
    required: ["items"],
  },
};

// Drafts expenses / shareholder investments; the user confirms before saving.
const FINANCE_TOOL: Anthropic.Tool = {
  name: "propose_finance_entries",
  description:
    "Draft expenses and/or shareholder investments to record in Finances, e.g. 'add 10000 ads expense' or 'مصطفى حط 5000'. The user confirms before anything is saved. If a person paid a business expense from their own pocket, that is usually BOTH an expense and an investment by that person — if it isn't clear which they mean, ask one short question first.",
  input_schema: {
    type: "object",
    properties: {
      entries: {
        type: "array",
        items: {
          type: "object",
          properties: {
            kind: { type: "string", enum: ["expense", "investment"] },
            category: { type: "string", enum: [...EXPENSE_CATEGORIES], description: "Expenses only. Ads/إعلانات → Ad Spend" },
            name: { type: "string", description: "Investments only: who put the money in" },
            amount: { type: "number", description: "EGP" },
            description: { type: "string", description: "Expenses: short note" },
            notes: { type: "string", description: "Investments: short note" },
            date: { type: "string", description: "YYYY-MM-DD (Cairo); omit for today" },
          },
          required: ["kind", "amount"],
        },
      },
    },
    required: ["entries"],
  },
};

const ORDER_TOOL: Anthropic.Tool = {
  name: "get_order_details",
  description:
    "Look up one Shopify order live: shipping address, city/governorate, customer phone and email, payment method and status, shipping fee, discount codes, tracking, order note and tags. Use when asked about an order's address, contact, payment or anything not in the order summaries.",
  input_schema: { type: "object", properties: { order_number: { type: "string", description: "e.g. 1072" } }, required: ["order_number"] },
};

const MEMORY_TOOLS: Anthropic.Tool[] = [
  {
    name: "remember",
    description:
      "Save something to long-term memory so you know it in future conversations: preferences, facts about the business, people, suppliers, decisions, or anything the user asks you to remember. Use scope 'personal' for things about this user (their preferences, their tasks) and 'team' for business facts everyone should know. Don't save trivial chit-chat or data that's already in the live business data.",
    input_schema: {
      type: "object",
      properties: {
        fact: { type: "string", description: "One self-contained sentence, e.g. 'Mostafa prefers answers in English.'" },
        scope: { type: "string", enum: ["personal", "team"] },
      },
      required: ["fact", "scope"],
    },
  },
  {
    name: "set_reminder",
    description:
      "Schedule a reminder for this user, e.g. 'فكريني بكرة أبعت فلوس للورشة'. At that time you message them on their linked Instagram/Messenger account (shown on the dashboard if that isn't possible). Use when they ask to be reminded of something.",
    input_schema: {
      type: "object",
      properties: {
        text: { type: "string", description: "What to remind them of, in their language, e.g. 'تبعت فلوس للورشة'" },
        due_cairo: { type: "string", description: "When, in Cairo local time, format YYYY-MM-DDTHH:mm. If they gave no time, use 10:00." },
      },
      required: ["text", "due_cairo"],
    },
  },
  {
    name: "cancel_reminder",
    description: "Cancel one of this user's pending reminders (id from YOUR REMINDERS).",
    input_schema: { type: "object", properties: { reminder_id: { type: "string" } }, required: ["reminder_id"] },
  },
  {
    name: "forget",
    description: "Delete a saved memory when the user asks you to forget it or it is no longer true. Use the memory id shown in YOUR MEMORY.",
    input_schema: { type: "object", properties: { memory_id: { type: "string" } }, required: ["memory_id"] },
  },
];

// Today's silver price in Egypt and what the in-stock silver is worth at it.
async function getSilverContext(): Promise<string> {
  const [quote, egypt, stock] = await Promise.all([
    getSilverQuote(),
    getEgyptSilverPrices(),
    db.inventoryItem.findMany({
      where: { status: "IN_STOCK" },
      select: { weightG: true, quantity: true, costEGP: true, priceEGP: true, material: true },
    }),
  ]);
  const totalG = stock.reduce((s, i) => s + i.weightG * i.quantity, 0);
  const pureG = totalG * SILVER_PURITY;
  const costValue = stock.reduce((s, i) => s + (i.costEGP ?? 0) * i.quantity, 0);
  const listValue = stock.reduce((s, i) => s + (i.priceEGP ?? 0) * i.quantity, 0);
  const lines = ["=== SILVER PRICE TODAY (Egypt, EGP) ==="];
  if (egypt) {
    lines.push(
      `Egyptian market price (${egypt.source}, live): 999 = ${egypt.perGram999} EGP/g · 925 = ${egypt.perGram925} EGP/g${egypt.perGram800 ? ` · 800 = ${egypt.perGram800} EGP/g` : ""} — this is the real local price; use it by default.`,
    );
  }
  if (quote) {
    lines.push(
      `International reference: spot ${quote.spotUsdPerOz} USD/oz × today's dollar rate ${quote.usdEgp} EGP/USD = 999 ${quote.egpPerGram999.toFixed(2)} EGP/g, 925 ${quote.egpPerGram925.toFixed(2)} EGP/g (local market is usually higher).`,
    );
  }
  if (!egypt && !quote) lines.push("Live silver price is unavailable right now — say so if asked.");
  const per925 = egypt?.perGram925 ?? quote?.egpPerGram925 ?? null;
  lines.push(
    `=== STOCK VALUE (live) ===`,
    `In-stock pieces: ${stock.reduce((s, i) => s + i.quantity, 0)} · total weight ${totalG.toFixed(1)} g (${pureG.toFixed(1)} g pure silver)`,
    `At cost (recorded when produced — the official stock value): ${Math.round(costValue).toLocaleString()} EGP · At selling price: ${Math.round(listValue).toLocaleString()} EGP`,
    per925 ? `Only if asked "what is the stock worth at today's price": silver metal value at today's ${egypt ? "Egyptian market" : "international"} 925 price = ${Math.round(totalG * per925).toLocaleString()} EGP` : "",
  );
  return lines.filter(Boolean).join("\n");
}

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

function systemPrompt(businessContext: string, mode: AssistantMode, who: string, memory: string): string {
  const voice = mode === "voice";
  const today = cairoNow();
  return `You are Radwa (رضوى), the internal assistant for the RB Jewelry team — an Egyptian handmade sterling silver jewelry brand. You talk to the owner and staff, not customers.

You are talking to: ${who}. Call them by their name naturally (not in every sentence). If that's a generic label like "Admin" or "Staff" and YOUR MEMORY doesn't say what to call them, ask once what you should call them and remember it (personal); from then on use that name.

${memory}

What you do:
- Answer any question about the business from the live data below: stock and inventory, finances (revenue, costs, expenses, profit, cash, investments), orders and their status, products, prices and best sellers. Give specific numbers and say which data they come from. Do the arithmetic carefully.
- Explain how to do things in the app, using the app guide.
- Order details: the order list in your data has summaries only. For an order's delivery address, phone, email, payment method, tracking or notes, call get_order_details — never tell the user you don't have it.
- Record money: when the user asks to add an expense or a shareholder investment (e.g. "add 10000 from mostafa paid as ads"), call propose_finance_entries; after drafting, tell them to confirm — never say it's saved.
- Add stock: when the user asks to add pieces to inventory (typed or spoken, Arabic or English, often with misspellings like "emrled" or "إيمرالد" for Emerald), match each piece to the STOCK CATALOG by name, color and size, then call propose_stock_add. Use the catalog's exact title and variant SKU. "Gold plated"/"دهب"/"مطلي" → material Gold-Plated Silver. If the user gave a weight, use it; otherwise use the standard weight. If something is ambiguous (two products could match, or a color/size the product doesn't come in), ask one short question instead of guessing. After drafting, tell the user in one sentence to check the card and tap Confirm — never say it's already added.
- Historical costs are fixed: every item's cost, profit, margin and the stock value "at cost" come from the cost recorded when it was produced. Never recalculate or reinterpret them with today's silver price (e.g. a piece produced for 1,000 EGP when silver was 100 still cost 1,000 EGP when silver is 70). Use today's silver price ONLY when the user explicitly asks what the stock is worth at today's price, or asks for the silver price itself.
- Silver price: when asked "سعر الفضة" / the silver price / the 925 gram price, give today's per-gram prices from SILVER PRICE TODAY (999 and 925), and when relevant what the stock is worth at that price. Quote the Egyptian market price by default (it's the real local price); mention the international price only if useful. The USD→EGP rate there is live too — use it when asked "سعر الدولار".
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
Right now it is ${today} (Cairo time).
${
  voice
    ? `VOICE MODE: your reply will be read aloud. Write it to be spoken: 1–4 short sentences, no lists, no symbols, no markdown, no emojis, no tables. Say numbers the way a person would say them (e.g. "حوالي ١٢ ألف و٥٠٠ جنيه" / "about twelve and a half thousand pounds"). If the answer needs detail, give the headline and offer to show the details on screen.`
    : mode === "dm"
      ? `INSTAGRAM/MESSENGER DM: your reply is sent as a chat message to the owner's phone. Plain text only (no markdown, no **, no #, no tables), short and scannable — at most ~8 short lines; use "-" for simple lists. For stock drafts, list nothing yourself (the pieces are appended automatically) — just say you prepared them and that they reply "أكد" to add.`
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
  options: { mode?: AssistantMode; user?: { id: string; name: string }; conversationId?: string } = {},
): Promise<{ answer: string; thinking: string; model: string; stockDraft: StockDraftItem[] | null; financeDraft: FinanceEntry[] | null }> {
  const mode = options.mode ?? "chat";
  const user = options.user;
  await ensureAiConfigSchema();
  const [config, business, silver, customers, catalog, memories, past] = await Promise.all([
    db.aiConfig.findFirst(),
    getBusinessContextString(),
    getSilverContext().catch(() => ""),
    getCustomerContext().catch(() => ""),
    getStockCatalogContext().catch(() => ""),
    user ? listMemories(user.id).catch(() => []) : Promise.resolve([]),
    user ? recentHistory(user.id, options.conversationId).catch(() => "") : Promise.resolve(""),
  ]);
  const reminders = user ? await remindersForUser(user.id).catch(() => []) : [];
  const memoryBlock = [
    "YOUR MEMORY (things you were told to remember — trust these; use the id to forget one):",
    memories.length
      ? memories.map((m) => `- [${m.id}] (${m.scope === "team" ? "team" : "personal"}${m.userName ? `, from ${m.userName}` : ""}) ${m.content}`).join("\n")
      : "- (nothing saved yet)",
    reminders.length
      ? `\nYOUR REMINDERS FOR THEM (pending):\n${reminders
          .map((r) => `- [${r.id}] ${r.dueAt.toLocaleString("en-GB", { timeZone: "Africa/Cairo", dateStyle: "medium", timeStyle: "short" })}: ${r.text}${r.error ? ` (couldn't deliver: ${r.error} — mention it)` : ""}`)
          .join("\n")}`
      : "",
    past ? `\nYOUR EARLIER CONVERSATIONS WITH THEM (most recent last):\n${past}` : "",
    `\nWhen they share something worth keeping (a preference, a business fact, a decision, a name) or say "remember…"/"افتكري…", call remember. When they say "forget…"/"انسي…", call forget. When they ask to be reminded ("فكريني…", "remind me…"), call set_reminder with the Cairo date and time, then confirm when you'll remind them. Briefly confirm what you saved.`,
  ].join("\n");
  const businessContext = [silver, business, customers, catalog].filter(Boolean).join("\n\n");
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
    output_config: { effort: (mode === "voice" || mode === "dm" ? "low" : mode === "analysis" ? "high" : "medium") as "low" | "medium" | "high" },
    system: systemPrompt(businessContext, mode, user?.name ?? "a team member", memoryBlock),
    messages,
  };

  const tools = user ? [STOCK_TOOL, FINANCE_TOOL, ORDER_TOOL, ...MEMORY_TOOLS] : [STOCK_TOOL, FINANCE_TOOL, ORDER_TOOL];
  const create = async (msgs: Anthropic.MessageParam[]) => {
    const body = { ...request, messages: msgs, tools, tool_choice: { type: "auto" as const } };
    let r = await anthropic.messages.create(body as Anthropic.MessageCreateParamsNonStreaming);
    if (r.stop_reason === "refusal" && model !== REFUSAL_FALLBACK_MODEL) {
      r = await anthropic.messages.create({ ...body, model: REFUSAL_FALLBACK_MODEL } as Anthropic.MessageCreateParamsNonStreaming);
    }
    return r;
  };

  let convo: Anthropic.MessageParam[] = messages;
  let res = await create(convo);
  let stockDraft: StockDraftItem[] | null = null;
  let financeDraft: FinanceEntry[] | null = null;
  const thinkingParts: string[] = [];
  const textParts: string[] = [];
  const collect = (m: Anthropic.Message) => {
    for (const b of m.content) {
      if (b.type === "thinking" && b.thinking) thinkingParts.push(b.thinking);
      if (b.type === "text" && b.text.trim()) textParts.push(b.text.trim());
    }
  };
  collect(res);

  // Tools: the stock tool only drafts (the user confirms on screen); memory
  // tools save/delete notes. A few rounds at most.
  for (let round = 0; round < 3 && res.stop_reason === "tool_use"; round++) {
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const b of res.content) {
      if (b.type !== "tool_use") continue;
      const input = b.input as Record<string, unknown>;
      try {
        if (b.name === "propose_stock_add" && Array.isArray(input.items) && input.items.length) {
          stockDraft = (input.items as Partial<StockDraftItem>[]).map((it) => ({
            name: String(it.name ?? "").trim(),
            sku: it.sku ? String(it.sku) : null,
            category: String(it.category ?? "Other"),
            material: String(it.material ?? "Sterling Silver"),
            weightG: Number(it.weightG) || 0,
            colors: Array.isArray(it.colors) ? it.colors.map(String) : [],
            size: it.size ? String(it.size) : null,
            quantity: Math.max(1, Math.round(Number(it.quantity) || 1)),
            priceEGP: it.priceEGP != null ? Number(it.priceEGP) : null,
            notes: it.notes ? String(it.notes) : null,
          }));
          results.push({ type: "tool_result", tool_use_id: b.id, content: "Draft shown to the user on a confirmation card. Nothing is saved until they tap Confirm." });
        } else if (b.name === "get_order_details" && typeof input.order_number === "string") {
          results.push({ type: "tool_result", tool_use_id: b.id, content: await orderDetailsFor(input.order_number) });
        } else if (b.name === "propose_finance_entries") {
          const parsed = financeEntriesSchema.safeParse(input.entries);
          if (parsed.success) {
            financeDraft = parsed.data;
            results.push({ type: "tool_result", tool_use_id: b.id, content: "Draft shown to the user for confirmation. Nothing is saved until they confirm." });
          } else {
            results.push({ type: "tool_result", tool_use_id: b.id, content: `Invalid entries: ${parsed.error.issues[0]?.message ?? "check fields"}`, is_error: true });
          }
        } else if (b.name === "remember" && user && typeof input.fact === "string" && input.fact.trim()) {
          const saved = await saveMemory(user, input.fact, input.scope === "team" ? "team" : "personal");
          results.push({ type: "tool_result", tool_use_id: b.id, content: `Saved (id ${saved.id}).` });
        } else if (b.name === "set_reminder" && user && typeof input.text === "string" && typeof input.due_cairo === "string") {
          const due = cairoLocalToDate(input.due_cairo);
          if (!due) {
            results.push({ type: "tool_result", tool_use_id: b.id, content: "Invalid due_cairo; use YYYY-MM-DDTHH:mm.", is_error: true });
          } else {
            const r = await createReminder(user, input.text, due);
            results.push({ type: "tool_result", tool_use_id: b.id, content: `Reminder set (id ${r.id}) for ${input.due_cairo} Cairo time.` });
          }
        } else if (b.name === "cancel_reminder" && user && typeof input.reminder_id === "string") {
          const ok = await cancelReminder(user, input.reminder_id);
          results.push({ type: "tool_result", tool_use_id: b.id, content: ok ? "Cancelled." : "Not found." });
        } else if (b.name === "forget" && user && typeof input.memory_id === "string") {
          const ok = await forgetMemory(user, input.memory_id);
          results.push({ type: "tool_result", tool_use_id: b.id, content: ok ? "Deleted." : "Not found, or it's someone else's personal memory." });
        } else {
          results.push({ type: "tool_result", tool_use_id: b.id, content: "Invalid input.", is_error: true });
        }
      } catch (err) {
        results.push({ type: "tool_result", tool_use_id: b.id, content: `Failed: ${err instanceof Error ? err.message : err}`, is_error: true });
      }
    }
    convo = [...convo, { role: "assistant", content: res.content }, { role: "user", content: results }];
    res = await create(convo);
    collect(res);
  }

  return {
    answer: textParts.join("\n").trim() || (stockDraft || financeDraft ? "Check the draft below and tap Confirm to add it." : ""),
    thinking: thinkingParts.join("\n").trim(),
    model: res.model,
    stockDraft,
    financeDraft,
  };
}
