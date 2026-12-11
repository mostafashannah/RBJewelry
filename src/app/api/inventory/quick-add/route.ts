export const dynamic = "force-dynamic";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { CATEGORIES, MATERIALS } from "@/lib/inventory/catalog";
import { averageStoneCost, computeItemCosts, loadCostInputs } from "@/lib/inventory/costs";

// Saves stock items that Radwa drafted and the user confirmed. Costs are
// computed here with the same rules as the Inventory page.
const item = z.object({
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
const schema = z.object({ items: z.array(item).min(1).max(30) });

export async function POST(req: NextRequest) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid items", details: parsed.error.issues.slice(0, 3) }, { status: 400 });
  }

  const inputs = await loadCostInputs();
  const created = [];
  for (const it of parsed.data.items) {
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
          notes: it.notes ? `${it.notes} (added by Radwa)` : "Added by Radwa",
          ...costs,
        },
        select: { id: true, name: true, sku: true, quantity: true, costEGP: true },
      }),
    );
  }
  return NextResponse.json({ ok: true, items: created, silverPriceUsed: Boolean(inputs.silverPerGramEGP) });
}
