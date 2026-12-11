"use client";

import { useEffect, useState } from "react";
import { Sparkles, X } from "lucide-react";

type Member = { id: string; name: string };
type Link = { userId: string; userName: string } | null;

// Inbox header control: link this conversation (an owner's own account) to a
// team member so their DMs are answered by Radwa instead of the customer bot.
export function OwnerLinkButton({ conversationId, onChange }: { conversationId: string; onChange?: (link: Link) => void }) {
  const [link, setLink] = useState<Link>(null);
  const [team, setTeam] = useState<Member[]>([]);
  const [open, setOpen] = useState(false);
  const [memberId, setMemberId] = useState("admin");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setOpen(false);
    setError(null);
    fetch(`/api/inbox/${conversationId}/owner-link`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        setLink(d.link);
        setTeam(d.team ?? []);
      })
      .catch(() => {});
  }, [conversationId]);

  const save = async () => {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/inbox/${conversationId}/owner-link`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: memberId, name: name.trim() || undefined }),
    });
    const d = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setError(d.error ?? "Couldn't link");
    setLink(d.link);
    onChange?.(d.link);
    setOpen(false);
  };

  const unlink = async () => {
    setBusy(true);
    await fetch(`/api/inbox/${conversationId}/owner-link`, { method: "DELETE" });
    setBusy(false);
    setLink(null);
    onChange?.(null);
    setOpen(false);
  };

  return (
    <div className="relative ml-auto shrink-0">
      <button
        onClick={() => setOpen((o) => !o)}
        className={`flex items-center gap-1.5 text-xs rounded-full px-3 py-1.5 border transition-colors ${
          link ? "bg-violet-50 border-violet-200 text-violet-700" : "border-zinc-200 text-zinc-600 hover:bg-zinc-50"
        }`}
      >
        <Sparkles size={13} />
        {link ? `Radwa · ${link.userName}` : "Link to Radwa"}
      </button>

      {open && (
        <div className="absolute right-0 top-10 z-30 w-72 bg-white border border-zinc-200 rounded-xl shadow-xl p-4 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs text-zinc-600">
              This account belongs to a team member: their messages will be answered by <b>Radwa</b> (store info, stock, orders), not the customer bot.
            </p>
            <button onClick={() => setOpen(false)} className="text-zinc-400 hover:text-zinc-700"><X size={14} /></button>
          </div>
          <label className="block text-xs text-zinc-500">
            Team member
            <select
              value={memberId}
              onChange={(e) => setMemberId(e.target.value)}
              className="mt-1 w-full border border-zinc-200 rounded-lg px-2 py-1.5 text-sm"
            >
              {team.map((m) => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
            </select>
          </label>
          <label className="block text-xs text-zinc-500">
            What should Radwa call them? (optional)
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Mostafa"
              className="mt-1 w-full border border-zinc-200 rounded-lg px-2 py-1.5 text-sm"
            />
          </label>
          {error && <p className="text-xs text-red-600">{error}</p>}
          <div className="flex gap-2">
            <button onClick={save} disabled={busy} className="flex-1 bg-zinc-900 text-white rounded-lg py-2 text-xs font-medium hover:bg-zinc-700 disabled:opacity-40">
              {link ? "Update link" : "Link to Radwa"}
            </button>
            {link && (
              <button onClick={unlink} disabled={busy} className="px-3 border border-zinc-200 rounded-lg text-xs text-zinc-600 hover:bg-zinc-50 disabled:opacity-40">
                Unlink
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
