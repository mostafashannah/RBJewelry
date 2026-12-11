"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, Mic } from "lucide-react";

type UserRow = { userId: string; userName: string; questions: number; lastAt: string | null };
type ConvRow = { conversationId: string; firstQuestion: string; questions: number; voice: boolean; lastAt: string; startedAt: string };
type Msg = {
  id: string;
  role: "user" | "assistant";
  content: string;
  mode: string;
  model: string | null;
  createdAt: string;
  stockDraft: { name: string; quantity: number; sku: string | null }[] | null;
};

const fmt = (d: string | null) => (d ? new Date(d).toLocaleString() : "—");

export default function RadwaChatsPage() {
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [user, setUser] = useState<UserRow | null>(null);
  const [convs, setConvs] = useState<ConvRow[] | null>(null);
  const [conv, setConv] = useState<ConvRow | null>(null);
  const [msgs, setMsgs] = useState<Msg[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const get = async <T,>(qs: string): Promise<T> => {
    const res = await fetch(`/api/ai/assistant-history${qs}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    return data;
  };

  useEffect(() => {
    get<{ users: UserRow[] }>("").then((d) => setUsers(d.users)).catch((e) => setError(e.message));
  }, []);

  const openUser = async (u: UserRow) => {
    setUser(u); setConv(null); setMsgs(null); setConvs(null);
    try { setConvs((await get<{ conversations: ConvRow[] }>(`?userId=${encodeURIComponent(u.userId)}`)).conversations); }
    catch (e) { setError(e instanceof Error ? e.message : "Failed"); }
  };

  const openConv = async (c: ConvRow) => {
    setConv(c); setMsgs(null);
    try { setMsgs((await get<{ messages: Msg[] }>(`?conversationId=${encodeURIComponent(c.conversationId)}`)).messages); }
    catch (e) { setError(e instanceof Error ? e.message : "Failed"); }
  };

  return (
    <div className="p-4 md:p-8 max-w-4xl space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-zinc-900">Radwa chats</h1>
        <p className="text-zinc-500 text-sm mt-1">Everything your team asked Radwa on the dashboard, and what she answered.</p>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}

      {/* Breadcrumb */}
      {(user || conv) && (
        <button
          onClick={() => (conv ? (setConv(null), setMsgs(null)) : (setUser(null), setConvs(null)))}
          className="flex items-center gap-1 text-sm text-zinc-500 hover:text-zinc-800"
        >
          <ArrowLeft size={14} /> {conv ? `Back to ${user?.userName}'s chats` : "All users"}
        </button>
      )}

      {/* Users */}
      {!user && (
        users === null ? <p className="text-sm text-zinc-400">Loading…</p> :
        users.length === 0 ? <p className="text-sm text-zinc-400">No conversations yet — they appear here once someone talks to Radwa.</p> :
        <div className="space-y-2">
          {users.map((u) => (
            <button key={u.userId} onClick={() => openUser(u)} className="w-full text-left rounded-xl border border-zinc-100 bg-white p-4 hover:bg-zinc-50">
              <p className="text-sm font-medium text-zinc-900">{u.userName}</p>
              <p className="text-xs text-zinc-500 mt-0.5">{u.questions} question{u.questions === 1 ? "" : "s"} · last {fmt(u.lastAt)}</p>
            </button>
          ))}
        </div>
      )}

      {/* Conversations of one user */}
      {user && !conv && (
        convs === null ? <p className="text-sm text-zinc-400">Loading…</p> :
        <div className="space-y-2">
          <h2 className="text-sm font-medium text-zinc-900">{user.userName}</h2>
          {convs.map((c) => (
            <button key={c.conversationId} onClick={() => openConv(c)} className="w-full text-left rounded-xl border border-zinc-100 bg-white p-4 hover:bg-zinc-50">
              <p className="text-sm text-zinc-900 line-clamp-2" dir="auto">{c.firstQuestion}</p>
              <p className="text-xs text-zinc-500 mt-1 flex items-center gap-1.5">
                {c.voice && <Mic size={12} />} {c.questions} question{c.questions === 1 ? "" : "s"} · {fmt(c.startedAt)}
              </p>
            </button>
          ))}
        </div>
      )}

      {/* One conversation */}
      {conv && (
        msgs === null ? <p className="text-sm text-zinc-400">Loading…</p> :
        <div className="space-y-3">
          {msgs.map((m) => (
            <div key={m.id} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
              <div className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap ${m.role === "user" ? "bg-zinc-900 text-white" : "bg-white border border-zinc-100 text-zinc-800"}`} dir="auto">
                {m.content}
                {m.stockDraft && m.stockDraft.length > 0 && (
                  <div className="mt-2 text-xs text-zinc-500 border-t border-zinc-100 pt-2" dir="ltr">
                    Stock draft: {m.stockDraft.map((d) => `${d.quantity} × ${d.name}${d.sku ? ` (${d.sku})` : ""}`).join(", ")}
                  </div>
                )}
                <p className={`text-[10px] mt-1 ${m.role === "user" ? "text-zinc-400" : "text-zinc-400"}`}>
                  {fmt(m.createdAt)}{m.mode === "voice" ? " · 🎙 voice" : m.mode === "analysis" ? " · analysis" : ""}{m.model ? ` · ${m.model}` : ""}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
