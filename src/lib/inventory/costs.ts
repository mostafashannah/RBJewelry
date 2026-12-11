import { db } from "@/lib/db";
import { DEFAULT_COST_RULES, type CostRules } from "@/lib/cost-settings";
import { fetchSilverPrice, fetchUsdEgpRate, TROY_OZ_PER_GRAM, SILVER_PURITY } from "@/lib/pricing/silver";

// Same cost formula the Inventory page uses when adding an item by hand:
// metal = weight × 92.5% × live silver price × (1 + markup), manufacturing as
// a % of metal (or per gram), plating by category, fixed packaging/transport.

export type ItemCosts = {
  metalCostEGP: number | null;
  manufacturingCostEGP: number | null;
  platingCostEGP: number;
  packagingCostEGP: number;
  transportationCostEGP: number;
  stoneCostEGP: number | null;
  costEGP: number;
};

export async function loadCostInputs(): Promise<{ rules: CostRules; silverPerGramEGP: number | null }> {
  const [record, pricePerOz, fx] = await Promise.all([
    db.appSettings.findUnique({ where: { id: "singleton" } }),
    fetchSilverPrice(),
    fetchUsdEgpRate(),
  ]);
  const rules = { ...DEFAULT_COST_RULES, ...((record?.costRules as Partial<CostRules> | null) ?? {}) } as CostRules;
  const rate = fx ?? rules.usdEgpRate;
  return { rules, silverPerGramEGP: pricePerOz ? pricePerOz * TROY_OZ_PER_GRAM * rate : null };
}

export async function averageStoneCost(sku: string | null | undefined): Promise<number | null> {
  const base = sku?.match(/^([A-Z]\d{5})/)?.[1];
  if (!base) return null;
  const agg = await db.inventoryItem.aggregate({
    where: { sku: { startsWith: base }, stoneCostEGP: { gt: 0 } },
    _avg: { stoneCostEGP: true },
  });
  return agg._avg.stoneCostEGP ? Math.round(agg._avg.stoneCostEGP) : null;
}

export function computeItemCosts(
  input: { weightG: number; category: string; stoneCostEGP?: number | null },
  { rules, silverPerGramEGP }: { rules: CostRules; silverPerGramEGP: number | null },
): ItemCosts {
  const plating = (rules.plating as Record<string, number>)[input.category] ?? rules.plating.Other ?? 0;
  const packaging = rules.packaging.fixed;
  const transport = rules.transportation.fixed;
  let metal: number | null = null;
  let mfg: number | null = null;
  if (silverPerGramEGP && input.weightG > 0) {
    metal = Math.round(input.weightG * SILVER_PURITY * silverPerGramEGP * (1 + rules.metal.markupPct / 100));
    mfg = rules.manufacturing.mode === "percentage"
      ? Math.round((metal * rules.manufacturing.pct) / 100)
      : Math.round(input.weightG * rules.manufacturing.perGram);
  }
  const stone = input.stoneCostEGP ?? null;
  return {
    metalCostEGP: metal,
    manufacturingCostEGP: mfg,
    platingCostEGP: plating,
    packagingCostEGP: packaging,
    transportationCostEGP: transport,
    stoneCostEGP: stone,
    costEGP: (metal ?? 0) + (mfg ?? 0) + plating + packaging + transport + (stone ?? 0),
  };
}
