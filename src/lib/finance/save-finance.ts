import { z } from "zod";
import { db } from "@/lib/db";
import { invalidateBusinessContext } from "@/lib/ai/business-context";

// Expenses and shareholder investments that Radwa drafted and a user
// confirmed (dashboard card or "أكد" in a DM).
export const EXPENSE_CATEGORIES = ["Ad Spend", "Shipping", "Materials", "Operations", "Marketing", "Other"] as const;

export const financeEntrySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("expense"),
    category: z.enum(EXPENSE_CATEGORIES),
    amount: z.number().positive().max(10_000_000),
    description: z.string().max(300).nullish(),
    date: z.string().max(30).nullish(), // YYYY-MM-DD, defaults to today
  }),
  z.object({
    kind: z.literal("investment"),
    name: z.string().min(1).max(80),
    amount: z.number().positive().max(10_000_000),
    notes: z.string().max(300).nullish(),
    date: z.string().max(30).nullish(),
  }),
]);
export const financeEntriesSchema = z.array(financeEntrySchema).min(1).max(20);
export type FinanceEntry = z.infer<typeof financeEntrySchema>;

const toDate = (d?: string | null) => {
  const parsed = d ? new Date(`${d.slice(0, 10)}T12:00:00Z`) : new Date();
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
};

export async function saveFinanceEntries(entries: FinanceEntry[], addedBy: string) {
  const saved: string[] = [];
  for (const e of entries) {
    if (e.kind === "expense") {
      await db.expense.create({
        data: {
          category: e.category,
          amount: e.amount,
          description: [e.description, `added by Radwa for ${addedBy}`].filter(Boolean).join(" — "),
          date: toDate(e.date),
        },
      });
      saved.push(`expense ${e.category} ${e.amount}`);
    } else {
      await db.shareholderInvestment.create({
        data: {
          name: e.name,
          amount: e.amount,
          notes: [e.notes, `added by Radwa for ${addedBy}`].filter(Boolean).join(" — "),
          date: toDate(e.date),
        },
      });
      saved.push(`investment ${e.name} ${e.amount}`);
    }
  }
  invalidateBusinessContext();
  return saved;
}

export function describeFinanceEntry(e: FinanceEntry): string {
  return e.kind === "expense"
    ? `مصروف ${e.category}: ${e.amount.toLocaleString()} جنيه${e.description ? ` — ${e.description}` : ""}${e.date ? ` (${e.date})` : ""}`
    : `استثمار من ${e.name}: ${e.amount.toLocaleString()} جنيه${e.notes ? ` — ${e.notes}` : ""}${e.date ? ` (${e.date})` : ""}`;
}
