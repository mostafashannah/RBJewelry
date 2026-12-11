import { z } from "zod";
import { db } from "@/lib/db";
import { invalidateBusinessContext } from "@/lib/ai/business-context";
import { CATEGORIES, MATERIALS } from "./catalog";
import { averageStoneCost, computeItemCosts, loadCostInputs } from "./costs";

// Saves stock items that Radwa drafted and a user confirmed (dashboard card or
// "confirm" in an Instagram DM). Costs use the same rules as the Inventory page.
export const stockItemSchema = z.object({
  name: z.string().min(1).max(200),
  sku: z.string().max(60).nullish(),
  category: z.enum(CATEGORIES),
  material: z.enum(MATERIALS).default("Sterling Silver"),
  weightG: z.number().positive().max(500),
  colors: z.array(z.string().max(30)).max(5).default([]),
  size: z.string().max(10).nullish(),
  quantity: z.number().int().min(1).max(500).default(1),
  priceEGP: z.number().nonnegative().nullish(),
  notes: z.string().max(500).nullish(),
});
export const stockItemsSchema = z.array(stockItemSchema).min(1).max(30);
export type StockItemInput = z.infer<typeof stockItemSchema>;

export async function saveStockItems(items: StockItemInput[], addedBy: string) {
  const inputs = await loadCostInputs();
  const created = [];
  for (const it of items) {
    const costs = computeItemCosts(
      { weightG: it.weightG, category: it.category, stoneCostEGP: await averageStoneCost(it.sku) },
      inputs,
    );
    created.push(
      await db.inventoryItem.create({
        data: {
          name: it.name,
          sku: it.sku || null,
          category: it.category,
          material: it.material,
          weightG: it.weightG,
          colors: it.colors,
          size: it.size || null,
          quantity: it.quantity,
          priceEGP: it.priceEGP ?? null,
          notes: [it.notes, `Added by Radwa for ${addedBy}`].filter(Boolean).join(" — "),
          ...costs,
        },
        select: { id: true, name: true, sku: true, quantity: true, costEGP: true },
      }),
    );
  }
  invalidateBusinessContext();
  return { items: created, silverPriceUsed: Boolean(inputs.egypt925PerGramEGP ?? inputs.silverPerGramEGP) };
}
