export const dynamic = "force-dynamic";
import { NextRequest, NextResponse } from "next/server";
import { checkAvailability, type AvailabilityItem } from "@/lib/inventory/availability";

export async function POST(req: NextRequest) {
  const { items } = await req.json() as { items: AvailabilityItem[] };
  if (!Array.isArray(items) || items.length === 0) return NextResponse.json({ results: [] });
  return NextResponse.json({ results: await checkAvailability(items) });
}
