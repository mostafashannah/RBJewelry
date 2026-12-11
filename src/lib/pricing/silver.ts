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

// Real Egyptian market silver prices (EGP per gram) from iSagha's live price
// table — the price shops actually quote, which runs well above the
// international spot price converted to EGP. Cached for 30 minutes.
export type EgyptSilverPrices = { perGram999: number; perGram925: number; perGram800: number | null; source: string; asOf: string };
let egyptCache: { prices: EgyptSilverPrices; at: number } | null = null;

function rowPrice(html: string, unit: string): number | null {
  // Attribute order can vary; find the row tag for this unit.
  const found = new RegExp(`<tr[^>]*data-testid="prices-row"[^>]*data-unit="${unit}"|<tr[^>]*data-unit="${unit}"[^>]*data-testid="prices-row"`).exec(html);
  if (!found) return null;
  const i = found.index;
  const marker = found[0];
  // Only this row: stop at the next row (or the end of the table).
  const next = html.indexOf('data-testid="prices-row"', i + marker.length);
  const end = Math.min(next === -1 ? i + 4000 : next, html.indexOf("</tbody>", i) === -1 ? Infinity : html.indexOf("</tbody>", i));
  const text = html.slice(i, end).replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
  // A row holds the selling price, the buying price and the change (e.g.
  // "▲ 0.84 ج.م"); the selling price is the largest of them.
  const values = Array.from(text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*ج\.م/g))
    .map((m) => parseFloat(m[1].replace(/,/g, "")))
    .filter((v) => Number.isFinite(v) && v > 0);
  return values.length ? Math.max(...values) : null;
}

export async function getEgyptSilverPrices(): Promise<EgyptSilverPrices | null> {
  if (egyptCache && Date.now() - egyptCache.at < 30 * 60 * 1000) return egyptCache.prices;
  try {
    const res = await fetch("https://market.isagha.com/prices/silver", {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
        "Accept-Language": "ar-EG,ar;q=0.9",
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`iSagha ${res.status}`);
    const html = await res.text();
    const p999 = rowPrice(html, "999");
    if (p999 == null) {
      const title = html.match(/<title>([^<]*)<\/title>/)?.[1]?.trim();
      console.warn(`[silver] iSagha page had no 999 row: status ${res.status}, ${html.length} bytes, title "${title ?? "?"}"`);
    }
    const p925 = rowPrice(html, "925") ?? (p999 ? Math.round(p999 * SILVER_PURITY * 100) / 100 : null);
    // Sanity range guards against a page layout change being misread
    if (!p999 || !p925 || p925 < 10 || p925 > 2000 || p925 > p999 * 1.02) {
      throw new Error(`unexpected values (999=${p999}, 925=${p925})`);
    }
    const prices = { perGram999: p999, perGram925: p925, perGram800: rowPrice(html, "800"), source: "iSagha", asOf: new Date().toISOString() };
    egyptCache = { prices, at: Date.now() };
    return prices;
  } catch (err) {
    console.error("[silver] Egypt price unavailable:", err instanceof Error ? err.message : err);
    return egyptCache?.prices ?? null;
  }
}
