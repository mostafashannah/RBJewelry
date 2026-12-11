import { db } from "@/lib/db";

// The product catalog as Radwa sees it for stock updates: every Shopify
// product and variant with its SKU, category and standard weight.

// Fallback weights by main SKU (grams) — used when Shopify variant has no grams set
const WEIGHT_BY_MAIN_SKU: Record<string, number> = {
  R00001: 2.38, R00002: 5.62, R00003: 3.79, R00004: 5.36,
  R00005: 1.60, R00006: 6.62, R00007: 2.20, R00008: 5.37,
  R00009: 4.85, R00010: 1.22, R00011: 2.66, R00012: 2.98,
  B00001: 6.34, B00002: 6.63, B00003: 8.29,
  E00001: 7.79, E00002: 5.78,
  N00001: 18.68,
};

export function mainSkuWeight(sku: string | undefined | null): number {
  if (!sku) return 0;
  const m = sku.match(/^([A-Z]\d{5})/);
  return m ? (WEIGHT_BY_MAIN_SKU[m[1]] ?? 0) : 0;
}

export const CATEGORY_BY_PREFIX: Record<string, string> = {
  R: "Ring", E: "Earrings", N: "Necklace", B: "Bracelet", S: "Set", A: "Anklet", O: "Other",
};
export const CATEGORIES = ["Ring", "Earrings", "Necklace", "Bracelet", "Anklet", "Set", "Other"] as const;
export const MATERIALS = ["Sterling Silver", "Gold-Plated Silver", "Rose Gold-Plated", "18K Gold", "Other"] as const;

export function categoryFromSku(sku: string | null | undefined): string | null {
  const p = sku?.trim().charAt(0).toUpperCase();
  return p ? CATEGORY_BY_PREFIX[p] ?? null : null;
}

type RawVariant = { title?: string; sku?: string; price?: string; grams?: number };

export async function getStockCatalogContext(): Promise<string> {
  const products = await db.shopifyProductCache.findMany({
    select: { title: true, rawJson: true, priceMin: true },
    orderBy: { title: "asc" },
  });
  const lines = products.map((p) => {
    const variants = ((p.rawJson as { variants?: RawVariant[] } | null)?.variants ?? []).filter((v) => v.sku);
    const first = variants[0];
    const weight = first?.grams || mainSkuWeight(first?.sku);
    const vs = variants
      .map((v) => (v.title && v.title !== "Default Title" ? `${v.title}=${v.sku}` : v.sku))
      .join(", ");
    return `- ${p.title} | ${categoryFromSku(first?.sku) ?? "?"} | standard weight ${weight || "?"}g | ${p.priceMin} EGP | SKUs: ${vs || "none"}`;
  });
  return `=== STOCK CATALOG (product | category | standard weight | price | variant=SKU) ===
${lines.join("\n")}
SKU pattern: <letter><5 digits>[-<color code>]-<size>, e.g. R00001-GR-6. Letters: R ring, E earrings, N necklace, B bracelet, S set, A anklet.`;
}
