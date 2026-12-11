"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Loader2, Mic, Send, Square, Volume2, VolumeX } from "lucide-react";

type StockDraftItem = {
  name: string; sku: string | null; category: string; material: string; weightG: number;
  colors: string[]; size: string | null; quantity: number; priceEGP: number | null; notes: string | null;
};
type DraftState = "pending" | "saving" | "saved" | "cancelled" | "failed";
type Turn = {
  role: "user" | "assistant";
  content: string;
  thinking?: string;
  draft?: StockDraftItem[];
  draftState?: DraftState;
  draftMsg?: string;
  finance?: FinanceEntry[];
};
type FinanceEntry =
  | { kind: "expense"; category: string; amount: number; description?: string | null; date?: string | null }
  | { kind: "investment"; name: string; amount: number; notes?: string | null; date?: string | null };
type Lang = "ar-EG" | "en-US";
type Mode = "chat" | "voice" | "analysis";

// One-tap prompts for the advisor side of Radwa (use deeper reasoning).
const QUICK_ACTIONS: { label: string; prompt: string }[] = [
  { label: "📊 تحليل شامل وخطة", prompt: "اعملي تحليل شامل للبيزنس دلوقتي: الأرقام المهمة، المشاكل، الحلول، وخطة للأسبوع ده والشهر ده." },
  { label: "⚠️ المشاكل وحلولها", prompt: "إيه أهم المشاكل اللي شايفاها في البيزنس دلوقتي، وإزاي نحلها؟" },
  { label: "📦 المخزون: أعيد طلب إيه؟", prompt: "حللي المخزون: إيه اللي بيتباع كويس ومحتاج أعيد تصنيعه، وإيه اللي واقف ومحتاج عرض؟" },
  { label: "💰 Finances review", prompt: "Review our finances: revenue, costs, expenses by category, margins and cash. What should we change?" },
];

// Minimal typing for the browser speech-recognition API (Chrome / Safari).
type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

function getRecognition(): Recognition | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return Ctor ? new Ctor() : null;
}

const newConversationId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `c-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const isArabic = (text: string) => /[؀-ۿ]/.test(text);

// Browser fallback voice (used only when the Azure voice isn't configured):
// prefer a female Egyptian voice, then any female Arabic voice, then any Arabic voice.
const FEMALE_HINTS = /female|woman|salma|laila|layla|mariam|maryam|hoda|zeina|amira|nour|sara|google/i;
function pickVoice(lang: Lang): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis?.getVoices() ?? [];
  const pool = voices.filter((v) => (lang === "ar-EG" ? v.lang.startsWith("ar") : v.lang.startsWith("en")));
  return (
    pool.find((v) => v.lang === lang && FEMALE_HINTS.test(v.name)) ??
    pool.find((v) => FEMALE_HINTS.test(v.name)) ??
    pool.find((v) => v.lang === lang) ??
    pool[0] ??
    null
  );
}

export function RadwaAssistant() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [lang, setLang] = useState<Lang>("ar-EG");
  const [voiceSupported, setVoiceSupported] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(true);
  const [reminders, setReminders] = useState<{ id: string; text: string; dueAt: string }[]>([]);

  // Reminders that are due but couldn't reach the user by DM.
  useEffect(() => {
    fetch("/api/ai/reminders").then((r) => (r.ok ? r.json() : { reminders: [] })).then((d) => setReminders(d.reminders ?? [])).catch(() => {});
  }, []);
  const dismissReminder = (id: string) => {
    setReminders((prev) => prev.filter((r) => r.id !== id));
    fetch(`/api/ai/reminders?id=${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
  };
  const recRef = useRef<Recognition | null>(null);
  // Groups this conversation's messages in the admin's "Radwa chats" history.
  const conversationIdRef = useRef<string>(newConversationId());
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setVoiceSupported(Boolean(getRecognition()));
    // Voices load asynchronously in some browsers.
    window.speechSynthesis?.getVoices();
  }, []);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns, busy]);

  const audioRef = useRef<HTMLAudioElement | null>(null);

  // iPhones only allow audio that starts from a tap. Prime one audio element
  // during the tap (mic / send) and reuse it for the reply that arrives later.
  const unlockAudio = () => {
    if (audioRef.current) return;
    const a = new Audio("data:audio/mp3;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4Ljc2LjEwMAAAAAAAAAAAAAAA//tQxAADB8AhSmxhIIEVCSiJrDCQBTcu3UrAIwUdkRgQbFAZC1CQEwTJ9mjRvBA4UOLD8nKVOWfh+UlK3z/177OXrfOdKl7pyn3Xf//WreyTRUoAWgBgkOAGbZHBgG1OF6zM82DWbZaUmMBptgQhGjsyYqc9ae9XFz280948NMBWInljyzsNRFLPWdnZGWrddDsjK1unuSrVN9jJsK8KuQtQCtMBjCEtImISdNKJOopIpBFpNSMbIHCSRpRR5iakjTiyzLhchUUBwCgyKiweBv/7UsQbg8isVNoMPMjAAAA0gAAABEVFGmgqK////9bP/6XCykxBTUUzLjEwMKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq");
    a.play().catch(() => {});
    audioRef.current = a;
  };

  // Radwa's voice: the Egyptian female neural voice from the server when it's
  // configured, otherwise the browser's built-in voice.
  const speakWithBrowser = useCallback((text: string) => {
    const synth = window.speechSynthesis;
    if (!synth) return;
    synth.cancel();
    const l: Lang = isArabic(text) ? "ar-EG" : "en-US";
    const u = new SpeechSynthesisUtterance(text.replace(/[*#_`>-]+/g, " "));
    u.lang = l;
    const v = pickVoice(l);
    if (v) u.voice = v;
    u.pitch = 1.15;
    u.onstart = () => setSpeaking(true);
    u.onend = () => setSpeaking(false);
    u.onerror = () => setSpeaking(false);
    synth.speak(u);
  }, []);

  const speak = useCallback(
    async (text: string) => {
      audioRef.current?.pause();
      window.speechSynthesis?.cancel();
      try {
        setSpeaking(true);
        const res = await fetch("/api/ai/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: text.slice(0, 3000) }),
        });
        if (!res.ok) throw new Error("tts unavailable");
        const url = URL.createObjectURL(await res.blob());
        const audio = audioRef.current ?? new Audio();
        audioRef.current = audio;
        audio.src = url;
        audio.onended = () => { setSpeaking(false); URL.revokeObjectURL(url); };
        audio.onerror = () => { setSpeaking(false); URL.revokeObjectURL(url); };
        await audio.play();
      } catch {
        setSpeaking(false);
        speakWithBrowser(text);
      }
    },
    [speakWithBrowser],
  );

  const stopSpeaking = () => {
    audioRef.current?.pause();
    window.speechSynthesis?.cancel();
    setSpeaking(false);
  };

  const send = useCallback(
    async (text: string, mode: Mode) => {
      const viaVoice = mode === "voice";
      const question = text.trim();
      if (!question || busy) return;
      setError(null);
      const next: Turn[] = [...turns, { role: "user", content: question }];
      setTurns(next);
      setInput("");
      setBusy(true);
      setOpen(true);
      try {
        const res = await fetch("/api/ai/analytics", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: next.map(({ role, content }) => ({ role, content })),
            mode,
            conversationId: conversationIdRef.current,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.answer) throw new Error(data.error ?? "No answer");
        setTurns([
          ...next,
          {
            role: "assistant",
            content: data.answer,
            thinking: data.thinking || undefined,
            draft: Array.isArray(data.stockDraft) && data.stockDraft.length ? data.stockDraft : undefined,
            finance: Array.isArray(data.financeDraft) && data.financeDraft.length ? data.financeDraft : undefined,
            draftState: (data.stockDraft?.length || data.financeDraft?.length) ? "pending" : undefined,
          },
        ]);
        if (viaVoice) speak(data.answer);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Something went wrong");
        setTurns(turns); // drop the unanswered question so it can be retried
        setInput(question);
      } finally {
        setBusy(false);
      }
    },
    [busy, turns, speak],
  );

  const updateTurn = (index: number, patch: Partial<Turn>) =>
    setTurns((prev) => prev.map((t, i) => (i === index ? { ...t, ...patch } : t)));

  const confirmDraft = async (index: number) => {
    const turn = turns[index];
    if (!turn?.draft && !turn?.finance) return;
    updateTurn(index, { draftState: "saving" });
    try {
      const msgs: string[] = [];
      if (turn.draft) {
        const res = await fetch("/api/inventory/quick-add", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items: turn.draft }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error ?? "Save failed");
        const pieces = data.items.reduce((n: number, it: { quantity: number }) => n + it.quantity, 0);
        msgs.push(`Added ${pieces} piece${pieces === 1 ? "" : "s"} to stock ✓`);
      }
      if (turn.finance) {
        const res = await fetch("/api/finances/quick-add", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entries: turn.finance }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error ?? "Save failed");
        msgs.push(`Recorded ${data.saved.length} finance entr${data.saved.length === 1 ? "y" : "ies"} ✓`);
      }
      updateTurn(index, { draftState: "saved", draftMsg: msgs.join(" · ") });
    } catch (e) {
      updateTurn(index, { draftState: "failed", draftMsg: e instanceof Error ? e.message : "Save failed" });
    }
  };

  const toggleMic = () => {
    if (listening) {
      recRef.current?.stop();
      return;
    }
    const rec = getRecognition();
    if (!rec) return;
    stopSpeaking();
    unlockAudio();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false;
    let finalText = "";
    rec.onresult = (e) => {
      let interim = "";
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      setInput(finalText + interim);
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed") setError("Microphone access was blocked — allow it in the browser settings.");
      else if (e.error !== "no-speech" && e.error !== "aborted") setError(`Voice input error: ${e.error}`);
    };
    rec.onend = () => {
      setListening(false);
      recRef.current = null;
      if (finalText.trim()) send(finalText, "voice");
    };
    recRef.current = rec;
    setListening(true);
    rec.start();
  };

  const newConversation = () => {
    stopSpeaking();
    setTurns([]);
    setError(null);
    conversationIdRef.current = newConversationId();
  };

  // Docked at the bottom of the page: the input bar is always visible and the
  // conversation opens above it. Sits above the mobile bottom nav and to the
  // right of the desktop sidebar.
  return (
    <>
      {/* Keeps page content from hiding behind the docked bar */}
      <div className="h-40" aria-hidden />
      <div
        className="fixed z-20 left-0 right-0 md:left-56 bottom-[calc(env(safe-area-inset-bottom)+68px)] md:bottom-0 px-3 md:px-8 pb-3 md:pb-5 pointer-events-none"
      >
        <div className="max-w-4xl mx-auto pointer-events-auto">
          {/* Conversation panel */}
          {open && turns.length > 0 && (
            <div className="bg-white border border-zinc-200 rounded-2xl shadow-xl mb-2 flex flex-col max-h-[55vh]">
              <div className="flex items-center justify-between px-4 py-2.5 border-b border-zinc-100 shrink-0">
                <p className="text-sm font-semibold text-zinc-900">Radwa · رضوى</p>
                <div className="flex items-center gap-3">
                  <button onClick={newConversation} className="text-[11px] text-zinc-400 hover:text-zinc-700">
                    New conversation
                  </button>
                  <button onClick={() => setOpen(false)} className="text-zinc-400 hover:text-zinc-700" title="Minimize">
                    <ChevronDown size={18} />
                  </button>
                </div>
              </div>
              <div ref={listRef} className="overflow-y-auto space-y-3 p-4">
          {turns.map((t, i) => (
            <div key={i} className={`flex ${t.role === "user" ? "justify-end" : "justify-start"}`}>
              <div
                dir="auto"
                className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap leading-relaxed ${
                  t.role === "user" ? "bg-zinc-900 text-white" : "bg-zinc-50 text-zinc-800"
                }`}
              >
                {t.role === "assistant" ? t.content.replace(/\*\*|__|^#+\s*/gm, "") : t.content}
                {(t.draft || t.finance) && (
                  <div className="mt-3 rounded-xl border border-zinc-200 bg-white p-3 text-zinc-800" dir="ltr">
                    <p className="text-xs font-medium text-zinc-500 mb-2">{t.draft ? "Add to stock" : "Record in Finances"} — please check</p>
                    <div className="space-y-2">
                      {(t.finance ?? []).map((e, j) => (
                        <div key={`f${j}`} className="text-xs border-b border-zinc-100 last:border-0 pb-2 last:pb-0">
                          <p className="text-sm font-medium">
                            {e.kind === "expense" ? `Expense · ${e.category}` : `Investment · ${e.name}`}: {e.amount.toLocaleString()} EGP
                          </p>
                          <p className="text-zinc-500">{(e.kind === "expense" ? e.description : e.notes) || ""}{e.date ? ` · ${e.date}` : ""}</p>
                        </div>
                      ))}
                      {(t.draft ?? []).map((it, j) => (
                        <div key={j} className="text-xs border-b border-zinc-100 last:border-0 pb-2 last:pb-0">
                          <p className="text-sm font-medium">{it.quantity} × {it.name}</p>
                          <p className="text-zinc-500">
                            {[it.sku ?? "no SKU", it.category, it.material, `${it.weightG} g`, it.size && `size ${it.size}`, it.colors.join(", "), it.priceEGP != null && `${it.priceEGP} EGP`]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                          {it.notes && <p className="text-amber-700 mt-0.5">{it.notes}</p>}
                        </div>
                      ))}
                    </div>
                    {t.draftState === "pending" || t.draftState === "failed" ? (
                      <div className="flex gap-2 mt-3">
                        <button
                          onClick={() => confirmDraft(i)}
                          className="flex-1 bg-zinc-900 text-white rounded-lg py-2 text-xs font-medium hover:bg-zinc-700"
                        >
                          Confirm · أكّد
                        </button>
                        <button
                          onClick={() => updateTurn(i, { draftState: "cancelled", draftMsg: "Cancelled — nothing was added." })}
                          className="px-3 border border-zinc-200 rounded-lg text-xs text-zinc-600 hover:bg-zinc-50"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : t.draftState === "saving" ? (
                      <p className="text-xs text-zinc-500 mt-3 flex items-center gap-1"><Loader2 size={12} className="animate-spin" /> Saving…</p>
                    ) : null}
                    {t.draftMsg && (
                      <p className={`text-xs mt-2 ${t.draftState === "saved" ? "text-emerald-700" : t.draftState === "failed" ? "text-red-600" : "text-zinc-500"}`}>
                        {t.draftMsg}
                      </p>
                    )}
                  </div>
                )}
                {t.role === "assistant" && (
                  <div className="flex items-center gap-3 mt-2">
                    <button
                      onClick={() => { if (speaking) { stopSpeaking(); } else { unlockAudio(); speak(t.content); } }}
                      className="text-zinc-400 hover:text-zinc-700"
                      title={speaking ? "Stop" : "Read aloud"}
                    >
                      {speaking ? <VolumeX size={14} /> : <Volume2 size={14} />}
                    </button>
                    {t.thinking && (
                      <details className="text-xs text-zinc-400">
                        <summary className="cursor-pointer select-none">How I worked this out</summary>
                        <p className="mt-1 whitespace-pre-wrap">{t.thinking}</p>
                      </details>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
                {busy && (
                  <div className="flex items-center gap-2 text-xs text-zinc-400">
                    <Loader2 size={14} className="animate-spin" /> Radwa is thinking… (a full analysis can take up to a minute)
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Docked bar */}
          <div className="bg-white border border-zinc-200 rounded-2xl shadow-lg p-3">
            {reminders.length > 0 && (
              <div className="mb-2.5 space-y-1.5">
                {reminders.map((r) => (
                  <div key={r.id} className="flex items-center justify-between gap-2 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900" dir="auto">
                    <span>⏰ {r.text}</span>
                    <button onClick={() => dismissReminder(r.id)} className="text-amber-700 hover:text-amber-900 shrink-0">Done</button>
                  </div>
                ))}
              </div>
            )}
            {turns.length === 0 ? (
              <div className="flex gap-2 mb-2.5 overflow-x-auto no-scrollbar">
                {QUICK_ACTIONS.map((a) => (
                  <button
                    key={a.label}
                    onClick={() => send(a.prompt, "analysis")}
                    disabled={busy}
                    className="text-xs border border-zinc-200 rounded-full px-3 py-1.5 text-zinc-700 hover:bg-zinc-50 disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    {a.label}
                  </button>
                ))}
              </div>
            ) : (
              !open && (
                <button
                  onClick={() => setOpen(true)}
                  className="w-full flex items-center justify-between text-xs text-zinc-500 hover:text-zinc-800 mb-2.5 px-1"
                >
                  <span>Radwa · {turns.length} message{turns.length === 1 ? "" : "s"}{busy ? " · thinking…" : ""}</span>
                  <ChevronUp size={16} />
                </button>
              )
            )}

            {error && <p className="text-xs text-red-500 mb-2 px-1">{error}</p>}

            <div className="flex gap-2">
              {voiceSupported && (
                <button
                  onClick={toggleMic}
                  disabled={busy}
                  className={`px-3 rounded-xl border transition-colors shrink-0 ${
                    listening ? "bg-red-500 border-red-500 text-white animate-pulse" : "border-zinc-200 text-zinc-600 hover:bg-zinc-50"
                  } disabled:opacity-40`}
                  title={listening ? "Stop listening" : "Speak to Radwa"}
                >
                  {listening ? <Square size={16} /> : <Mic size={16} />}
                </button>
              )}
              <input
                value={input}
                dir="auto"
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") send(input, "chat");
                }}
                onFocus={() => turns.length > 0 && setOpen(true)}
                placeholder={listening ? "Listening… / بسمعك…" : "اسألي رضوى… · Ask Radwa"}
                className="flex-1 text-sm border border-zinc-200 rounded-xl px-4 py-2.5 focus:outline-none focus:border-zinc-400 min-w-0"
              />
              {voiceSupported && (
                <button
                  onClick={() => setLang(lang === "ar-EG" ? "en-US" : "ar-EG")}
                  className="hidden sm:block text-[11px] border border-zinc-200 rounded-xl px-2.5 text-zinc-600 hover:bg-zinc-50 shrink-0"
                  title="Language for voice input"
                >
                  {lang === "ar-EG" ? "عربي" : "EN"}
                </button>
              )}
              <button
                onClick={() => send(input, "chat")}
                disabled={busy || !input.trim()}
                className="px-4 py-2.5 bg-zinc-900 text-white rounded-xl hover:bg-zinc-700 disabled:opacity-40 transition-colors shrink-0"
              >
                {busy ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
