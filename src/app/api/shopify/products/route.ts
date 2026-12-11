export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

type RawVariant = {
  title?: string;
  sku?: string;
  inventory_quantity?: number;
  inventory_tracked?: boolean;
  node?: { title?: string; sku?: string; inventoryQuantity?: number };
};
type RawProduct = {
  product_type?: string;
  productType?: string;
  variants?: RawVariant[] | { edges?: RawVariant[] };
};

export async function GET() {
  try {
    const rows = await db.shopifyProductCache.findMany({
      select: {
        id: true, handle: true, title: true, priceMin: true, priceMax: true,
        imageUrl: true, available: true, tags: true, rawJson: true,
      },
      orderBy: { syncedAt: "desc" },
    });

    // Send only what the products page reads, not the full Shopify payload
    // (descriptions, every image, options, etc.).
    const products = rows.map(({ rawJson, ...p }) => {
      const raw = (rawJson ?? {}) as RawProduct;
      const list = Array.isArray(raw.variants)
        ? raw.variants
        : (raw.variants?.edges ?? []).map((e) => ({
            title: e.node?.title,
            sku: e.node?.sku,
            inventory_quantity: e.node?.inventoryQuantity,
          }));
      return {
        ...p,
        rawJson: {
          productType: raw.productType ?? raw.product_type,
          variants: list.map((v) => ({
            title: v.title,
            sku: v.sku,
            inventory_quantity: v.inventory_quantity,
            inventory_tracked: (v as RawVariant).inventory_tracked,
          })),
        },
      };
    });

    return NextResponse.json({ products });
  } catch (err) {
    return NextResponse.json({ error: String(err), products: [] }, { status: 500 });
  }
}
