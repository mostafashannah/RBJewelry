export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

import { TROY_OZ_PER_GRAM, SILVER_PURITY, fetchSilverPrice, fetchUsdEgpRate, getEgyptSilverPrices } from "@/lib/pricing/silver";

export async function GET() {
  const [items, soldItems, pricePerOz, usdEgpRate, egypt] = await Promise.all([
    db.inventoryItem.findMany({
      where: { status: "IN_STOCK", material: { contains: "Silver" } },
      select: { weightG: true, quantity: true, priceEGP: true },
    }),
    db.inventoryItem.findMany({
      where: { status: "SOLD" },
      select: { weightG: true, quantity: true, costEGP: true, priceEGP: true },
    }),
    fetchSilverPrice(),
    fetchUsdEgpRate(),
    getEgyptSilverPrices(),
  ]);

  const totalWeightG = items.reduce((s, i) => s + i.weightG * i.quantity, 0);
  const pureSilverG = totalWeightG * SILVER_PURITY;
  const totalListingValueEGP = items
    .filter((i) => i.priceEGP)
    .reduce((s, i) => s + (i.priceEGP ?? 0) * i.quantity, 0);

  const pricePerGram = pricePerOz ? pricePerOz * TROY_OZ_PER_GRAM : null;
  const silverValueUSD = pricePerGram ? pureSilverG * pricePerGram : null;

  const soldTotalWeightG = soldItems.reduce((s, i) => s + i.weightG * i.quantity, 0);
  const soldTotalCostEGP = soldItems
    .filter((i) => i.costEGP != null)
    .reduce((s, i) => s + (i.costEGP ?? 0) * i.quantity, 0);
  const soldTotalPriceEGP = soldItems
    .filter((i) => i.priceEGP != null)
    .reduce((s, i) => s + (i.priceEGP ?? 0) * i.quantity, 0);

  // Metal cost = weight × 92.5% purity × spot price per gram (USD) × USD/EGP rate
  const soldMetalCostEGP = (pricePerGram && usdEgpRate)
    ? soldTotalWeightG * SILVER_PURITY * pricePerGram * usdEgpRate
    : null;

  return NextResponse.json({
    totalItems: items.length,
    totalWeightG: Math.round(totalWeightG * 100) / 100,
    pureSilverG: Math.round(pureSilverG * 100) / 100,
    totalListingValueEGP,
    spot: pricePerOz
      ? {
          pricePerOzUSD: Math.round(pricePerOz * 100) / 100,
          pricePerGramUSD: Math.round((pricePerGram ?? 0) * 1000) / 1000,
          silverValueUSD: Math.round((silverValueUSD ?? 0) * 100) / 100,
        }
      : null,
    usdEgpRate,
    // Real Egyptian market price per gram (iSagha) — used for new items' metal cost
    egypt: egypt ? { perGram999: egypt.perGram999, perGram925: egypt.perGram925, source: egypt.source } : null,
    stockValueAtEgypt925EGP: egypt ? Math.round(totalWeightG * egypt.perGram925) : null,
    soldItems: soldItems.length,
    soldTotalWeightG: Math.round(soldTotalWeightG * 100) / 100,
    soldTotalCostEGP: Math.round(soldTotalCostEGP),
    soldTotalPriceEGP: Math.round(soldTotalPriceEGP),
    soldMetalCostEGP: soldMetalCostEGP != null ? Math.round(soldMetalCostEGP) : null,
  });
}
