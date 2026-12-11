export const dynamic = "force-dynamic";
import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/auth";

// TEMPORARY admin-only diagnostic: fetch a page from the server and return
// snippets around a keyword, to find a reliable Egyptian silver price source.
// Remove once the source is chosen.
export async function GET(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (session?.role !== "ADMIN") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const url = req.nextUrl.searchParams.get("url");
  const needle = req.nextUrl.searchParams.get("q") ?? "925";
  if (!url || !/^https:\/\//.test(url)) return NextResponse.json({ error: "https url required" }, { status: 400 });
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
        "Accept": "text/html,application/json;q=0.9,*/*;q=0.8",
        "Accept-Language": "ar-EG,ar;q=0.9,en;q=0.8",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    const snippets: string[] = [];
    let i = text.indexOf(needle);
    while (i !== -1 && snippets.length < 12) {
      snippets.push(text.slice(Math.max(0, i - 400), i + 400));
      i = text.indexOf(needle, i + 400);
    }
    return NextResponse.json({ status: res.status, finalUrl: res.url, length: text.length, head: text.slice(0, 300), snippets });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}
