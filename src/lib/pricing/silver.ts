// Live silver spot price (USD / troy oz) and USD→EGP rate, shared by the
// silver-value report and inventory cost calculation.

export const TROY_OZ_PER_GRAM = 1 / 31.1035;
export const SILVER_PURITY = 0.925;

export async function fetchUsdEgpRate(): Promise<number | null> {
  const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36";
  try {
    const r = await fetch(
      "https://query1.finance.yahoo.com/v7/finance/quote?symbols=USDEGP%3DX&fields=regularMarketPrice",
      { headers: { "User-Agent": UA, "Accept": "application/json" } }
    );
    if (r.ok) {
      const data = await r.json() as { quoteResponse?: { result?: { regularMarketPrice?: number }[] } };
      const rate = data?.quoteResponse?.result?.[0]?.regularMarketPrice;
      if (rate && rate > 0) return rate;
    }
  } catch { /* fail */ }
  return null;
}

export async function fetchSilverPrice(): Promise<number | null> {
  const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36";

  // Attempt 1: metals.live — no auth required
  try {
    const r = await fetch("https://api.metals.live/v1/spot/silver", {
      headers: { "User-Agent": UA, "Accept": "application/json" },
    });
    if (r.ok) {
      const data = await r.json() as { silver?: number }[];
      const price = Array.isArray(data) ? data[0]?.silver : (data as Record<string,number>)?.silver;
      if (price && price > 0) return price;
    }
  } catch { /* try next */ }

  // Attempt 2: Yahoo Finance v8 — SI=F (silver futures, USD/troy oz)
  try {
    const r = await fetch(
      "https://query2.finance.yahoo.com/v8/finance/chart/SI%3DF?interval=1d&range=1d",
      { headers: { "User-Agent": UA, "Accept": "application/json", "Origin": "https://finance.yahoo.com", "Referer": "https://finance.yahoo.com/" } }
    );
    if (r.ok) {
      const data = await r.json() as { chart?: { result?: { meta?: { regularMarketPrice?: number } }[] } };
      const price = data?.chart?.result?.[0]?.meta?.regularMarketPrice;
      if (price && price > 0) return price;
    }
  } catch { /* try next */ }

  // Attempt 3: Yahoo Finance v7 quote
  try {
    const r = await fetch(
      "https://query1.finance.yahoo.com/v7/finance/quote?symbols=SI%3DF&fields=regularMarketPrice",
      { headers: { "User-Agent": UA, "Accept": "application/json" } }
    );
    if (r.ok) {
      const data = await r.json() as { quoteResponse?: { result?: { regularMarketPrice?: number }[] } };
      const price = data?.quoteResponse?.result?.[0]?.regularMarketPrice;
      if (price && price > 0) return price;
    }
  } catch { /* fail */ }

  return null;
}
