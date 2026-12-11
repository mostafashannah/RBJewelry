import { db } from "@/lib/db";
import { Direction } from "@prisma/client";
import { askAssistant } from "./assistant";
import { logAssistantExchange } from "./assistant-log";
import { platformToSocialFlowChannel } from "@/lib/socialflow/channel";
import { sendSocialFlowReply } from "@/lib/socialflow/send";
import { saveStockItems, stockItemsSchema } from "@/lib/inventory/save-stock";
import { saveFinanceEntries, financeEntriesSchema, describeFinanceEntry } from "@/lib/finance/save-finance";

// Pending draft awaiting "أكد": stock pieces and/or finance entries.
// (Older rows stored a bare array of stock items.)
function readDraft(raw: unknown): { stock?: unknown; finance?: unknown } | null {
  if (!raw) return null;
  if (Array.isArray(raw)) return { stock: raw };
  return raw as { stock?: unknown; finance?: unknown };
}

type Link = { id: string; userId: string; userName: string; pendingDraft: unknown };
type Conv = { id: string; platform: string; externalId: string };

const CONFIRM = /^\s*(confirm|ok|yes|y|أكد|اكد|أكّد|تمام|ايوه|أيوه|اه|آه|موافق)\s*[.!]*\s*$/i;
const CANCEL = /^\s*(cancel|no|لا|الغي|إلغي|الغاء|إلغاء)\s*[.!]*\s*$/i;

// Instagram/Messenger messages are limited in length; split on line breaks.
function chunks(text: string, max = 950): string[] {
  const out: string[] = [];
  let cur = "";
  for (const line of text.split("\n")) {
    if ((cur + "\n" + line).length > max && cur) {
      out.push(cur);
      cur = line;
    } else cur = cur ? `${cur}\n${line}` : line;
  }
  if (cur) out.push(cur);
  return out.flatMap((c) => (c.length > max ? c.match(new RegExp(`[\\s\\S]{1,${max}}`, "g")) ?? [] : [c]));
}

export async function sendOwnerMessage(conv: Conv, text: string) {
  const channel = platformToSocialFlowChannel(conv.platform as never);
  if (!channel) throw new Error(`Can't message on ${conv.platform}`);
  for (const part of chunks(text)) {
    await sendSocialFlowReply({ channel, recipientId: conv.externalId, message: part });
  }
  await db.message.create({
    data: { conversationId: conv.id, direction: Direction.OUTBOUND, body: text, isAiGenerated: true, deliveredAt: new Date() },
  });
}

// A linked owner messaged the business account: answer as Radwa.
export async function handleOwnerMessage(conv: Conv, link: Link, inbound: { id: string; body: string }) {
  const user = { id: link.userId, name: link.userName };
  try {
    // Confirming or cancelling a draft from an earlier reply
    const draft = readDraft(link.pendingDraft);
    if (draft && CONFIRM.test(inbound.body)) {
      const done: string[] = [];
      if (draft.stock) {
        const result = await saveStockItems(stockItemsSchema.parse(draft.stock), user.name);
        done.push(`${result.items.reduce((n, it) => n + it.quantity, 0)} قطعة للمخزن`);
      }
      if (draft.finance) {
        const saved = await saveFinanceEntries(financeEntriesSchema.parse(draft.finance), user.name);
        done.push(`${saved.length} قيد في الحسابات`);
      }
      await db.ownerLink.update({ where: { id: link.id }, data: { pendingDraft: undefined } });
      await sendOwnerMessage(conv, `تم ✅ اتضاف ${done.join(" و")}.`);
      return;
    }
    if (draft && CANCEL.test(inbound.body)) {
      await db.ownerLink.update({ where: { id: link.id }, data: { pendingDraft: undefined } });
      await sendOwnerMessage(conv, "تمام، لغيت ومحدش اتسجل.");
      return;
    }

    // Recent messages in this DM as conversation history
    const recent = await db.message.findMany({
      where: { conversationId: conv.id, id: { not: inbound.id } },
      orderBy: { sentAt: "desc" },
      take: 12,
      select: { direction: true, body: true },
    });
    const history = recent
      .reverse()
      .map((m) => ({ role: (m.direction === Direction.INBOUND ? "user" : "assistant") as "user" | "assistant", content: m.body }))
      .filter((t) => t.content.trim());
    history.push({ role: "user", content: inbound.body });

    const result = await askAssistant(history, { mode: "dm", user, conversationId: `dm-${conv.id}` });
    let reply = result.answer || "معلش، مقدرتش أرد دلوقتي. جرّب تاني.";
    if (result.stockDraft?.length || result.financeDraft?.length) {
      await db.ownerLink.update({
        where: { id: link.id },
        data: { pendingDraft: { stock: result.stockDraft ?? undefined, finance: result.financeDraft ?? undefined } as object },
      });
      const lines = [
        ...(result.stockDraft ?? []).map((d) => `• ${d.quantity} × ${d.name}${d.sku ? ` (${d.sku})` : ""} — ${d.weightG}g, ${d.material}`),
        ...(result.financeDraft ?? []).map((e) => `• ${describeFinanceEntry(e)}`),
      ];
      reply += `\n\n${lines.join("\n")}\n\nابعت "أكد" عشان أسجلهم، أو "الغي".`;
    }
    await sendOwnerMessage(conv, reply);
    logAssistantExchange({
      conversationId: `dm-${conv.id}`,
      user,
      question: inbound.body,
      answer: reply,
      mode: "dm",
      model: result.model,
      stockDraft: result.stockDraft ?? result.financeDraft,
    }).catch(() => {});
  } catch (err) {
    console.error("[owner-dm] failed:", err);
  }
}
