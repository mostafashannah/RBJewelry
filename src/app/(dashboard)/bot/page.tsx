"use client";

import { useCallback, useEffect, useState } from "react";

interface Activity {
  today: { replies: number; inbound: number; inputTokens: number; outputTokens: number; avgMs: number };
  lastHour: number;
  recent: {
    id: string;
    createdAt: string;
    reply: string;
    tokens: number;
    ms: number;
    delivered: boolean;
    platform: string;
    customer: string | null;
  }[];
}

const PLATFORM_LABEL: Record<string, string> = {
  INSTAGRAM_DM: "Instagram DM",
  INSTAGRAM_COMMENT: "Instagram comment",
  FACEBOOK_DM: "Messenger",
  FACEBOOK_COMMENT: "Facebook comment",
  WHATSAPP: "WhatsApp",
};

export default function BotActivityPage() {
  const [data, setData] = useState<Activity | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/ai/activity");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setData(await res.json());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // A loop shows up as a sudden spike of replies in the last hour.
  const spike = data ? data.lastHour > 40 : false;
  const failed = data ? data.recent.filter((r) => !r.delivered).length : 0;

  return (
    <div className="p-4 md:p-8 max-w-4xl space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-zinc-900">Bot activity</h1>
          <p className="text-zinc-500 text-sm mt-1">What the AI assistant has been replying today.</p>
        </div>
        <button
          onClick={load}
          className="bg-zinc-900 text-white text-sm font-medium rounded-lg px-3 py-2 hover:bg-zinc-700 transition-colors"
        >
          Refresh
        </button>
      </div>

      {error && <p className="text-sm text-red-600">Couldn&apos;t load activity: {error}</p>}

      {spike && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {data!.lastHour} replies in the last hour — unusually high. Check the replies below for a loop.
        </div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            {[
              { label: "Replies today", value: data.today.replies },
              { label: "Messages received today", value: data.today.inbound },
              { label: "Tokens today", value: (data.today.inputTokens + data.today.outputTokens).toLocaleString() },
              { label: "Avg reply time", value: `${(data.today.avgMs / 1000).toFixed(1)}s` },
            ].map((s) => (
              <div key={s.label} className="bg-zinc-50 rounded-xl p-4">
                <p className="text-xs text-zinc-500">{s.label}</p>
                <p className="text-2xl font-semibold text-zinc-900 mt-1">{s.value}</p>
              </div>
            ))}
          </div>

          {failed > 0 && (
            <p className="text-sm text-amber-700">
              {failed} of the latest replies weren&apos;t confirmed as delivered.
            </p>
          )}

          <div className="space-y-2">
            <h2 className="text-sm font-medium text-zinc-900">Latest replies</h2>
            {data.recent.length === 0 ? (
              <p className="text-sm text-zinc-400">No replies yet.</p>
            ) : (
              data.recent.map((r) => (
                <div key={r.id} className="rounded-xl border border-zinc-100 p-4">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500">
                    <span className="font-medium text-zinc-700">{r.customer ?? "Customer"}</span>
                    <span>{PLATFORM_LABEL[r.platform] ?? r.platform}</span>
                    <span>{new Date(r.createdAt).toLocaleString()}</span>
                    <span>{r.tokens.toLocaleString()} tokens · {(r.ms / 1000).toFixed(1)}s</span>
                    {!r.delivered && <span className="text-amber-700">not delivered</span>}
                  </div>
                  <p className="text-sm text-zinc-800 mt-2 whitespace-pre-wrap" dir="auto">{r.reply}</p>
                </div>
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}
