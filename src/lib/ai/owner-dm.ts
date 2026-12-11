import { db } from "@/lib/db";
import { Direction } from "@prisma/client";
import { askAssistant } from "./assistant";
import { logAssistantExchange } from "./assistant-log";
import { platformToSocialFlowChannel } from "@/lib/socialflow/channel";
import { sendSocialFlowReply } from "@/lib/socialflow/send";
import { saveStockItems, stockItemsSchema } from "@/lib/inventory/save-stock";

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
    // Confirming or cancelling a stock draft from an earlier reply
    if (link.pendingDraft && CONFIRM.test(inbound.body)) {
      const items = stockItemsSchema.parse(link.pendingDraft);
      const result = await saveStockItems(items, user.name);
      await db.ownerLink.update({ where: { id: link.id }, data: { pendingDraft: undefined } });
      const pieces = result.items.reduce((n, it) => n + it.quantity, 0);
      await sendOwnerMessage(conv, `تم ✅ اتضاف ${pieces} قطعة للمخزن.`);
      return;
    }
    if (link.pendingDraft && CANCEL.test(inbound.body)) {
      await db.ownerLink.update({ where: { id: link.id }, data: { pendingDraft: undefined } });
      await sendOwnerMessage(conv, "تمام، لغيت الإضافة ومحدش اتضاف للمخزن.");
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
    if (result.stockDraft?.length) {
      await db.ownerLink.update({ where: { id: link.id }, data: { pendingDraft: result.stockDraft as object } });
      const lines = result.stockDraft.map(
        (d) => `• ${d.quantity} × ${d.name}${d.sku ? ` (${d.sku})` : ""} — ${d.weightG}g, ${d.material}`,
      );
      reply += `\n\n${lines.join("\n")}\n\nابعت "أكد" عشان أضيفهم، أو "الغي".`;
    }
    await sendOwnerMessage(conv, reply);
    logAssistantExchange({
      conversationId: `dm-${conv.id}`,
      user,
      question: inbound.body,
      answer: reply,
      mode: "dm",
      model: result.model,
      stockDraft: result.stockDraft,
    }).catch(() => {});
  } catch (err) {
    console.error("[owner-dm] failed:", err);
  }
}
