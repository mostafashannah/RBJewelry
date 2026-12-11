// Live silver spot price (USD / troy oz) and USD→EGP rate, shared by the
// silver-value report and inventory cost calculation.

export const TROY_OZ_PER_GRAM = 1 / 31.1035;
export const SILVER_PURITY = 0.925;

// Today's USD→EGP rate. open.er-api.com is a free, key-less daily rate feed;
// Yahoo Finance is a fallback. Cached for 30 minutes.
let fxCache: { rate: number; at: number } | null = null;
export async function fetchUsdEgpRate(): Promise<number | null> {
  if (fxCache && Date.now() - fxCache.at < 30 * 60 * 1000) return fxCache.rate;
  const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36";
  let rate: number | null = null;
  try {
    const r = await fetch("https://open.er-api.com/v6/latest/USD", { headers: { Accept: "application/json" } });
    if (r.ok) {
      const data = (await r.json()) as { result?: string; rates?: Record<string, number> };
      if (data.rates?.EGP && data.rates.EGP > 0) rate = data.rates.EGP;
    }
  } catch { /* try next */ }
  if (!rate) {
    try {
      const r = await fetch(
        "https://query1.finance.yahoo.com/v7/finance/quote?symbols=USDEGP%3DX&fields=regularMarketPrice",
        { headers: { "User-Agent": UA, "Accept": "application/json" } }
      );
      if (r.ok) {
        const data = await r.json() as { quoteResponse?: { result?: { regularMarketPrice?: number }[] } };
        const v = data?.quoteResponse?.result?.[0]?.regularMarketPrice;
        if (v && v > 0) rate = v;
      }
    } catch { /* fail */ }
  }
  if (rate) fxCache = { rate, at: Date.now() };
  return rate;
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


// Today's silver price in Egypt, from the international spot price and today's
// exchange rate. Cached for 30 minutes so Radwa and cost calculations stay fast.
export type SilverQuote = {
  spotUsdPerOz: number;
  usdEgp: number;
  egpPerGram999: number;
  egpPerGram925: number;
  asOf: string;
};
let quoteCache: { quote: SilverQuote; at: number } | null = null;
export async function getSilverQuote(): Promise<SilverQuote | null> {
  if (quoteCache && Date.now() - quoteCache.at < 30 * 60 * 1000) return quoteCache.quote;
  const [spot, fx] = await Promise.all([fetchSilverPrice(), fetchUsdEgpRate()]);
  if (!spot || !fx) return quoteCache?.quote ?? null;
  const perGram999 = spot * TROY_OZ_PER_GRAM * fx;
  const quote: SilverQuote = {
    spotUsdPerOz: Math.round(spot * 100) / 100,
    usdEgp: Math.round(fx * 100) / 100,
    egpPerGram999: Math.round(perGram999 * 100) / 100,
    egpPerGram925: Math.round(perGram999 * SILVER_PURITY * 100) / 100,
    asOf: new Date().toISOString(),
  };
  quoteCache = { quote, at: Date.now() };
  return quote;
}
