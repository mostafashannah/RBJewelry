export const dynamic = "force-dynamic";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

// Radwa's voice: Azure neural text-to-speech. Egyptian Arabic female voice
// (Salma) for Arabic, a female English voice otherwise. Needs AZURE_SPEECH_KEY
// and AZURE_SPEECH_REGION; without them the dashboard falls back to the
// browser's built-in voice.
const VOICES = { ar: "ar-EG-SalmaNeural", en: "en-US-AvaMultilingualNeural" };

const schema = z.object({ text: z.string().min(1).max(3000) });

const xmlEscape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

export async function GET() {
  return NextResponse.json({ available: Boolean(process.env.AZURE_SPEECH_KEY && process.env.AZURE_SPEECH_REGION) });
}

export async function POST(req: NextRequest) {
  const key = process.env.AZURE_SPEECH_KEY;
  const region = process.env.AZURE_SPEECH_REGION;
  if (!key || !region) return NextResponse.json({ error: "Voice service not configured" }, { status: 501 });

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });

  const text = parsed.data.text.replace(/[*#_`>]+/g, " ").trim();
  const arabic = /[؀-ۿ]/.test(text);
  const voice = arabic ? VOICES.ar : VOICES.en;
  const lang = arabic ? "ar-EG" : "en-US";
  const ssml = `<speak version="1.0" xml:lang="${lang}"><voice name="${voice}">${xmlEscape(text)}</voice></speak>`;

  const res = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: "POST",
    headers: {
      "Ocp-Apim-Subscription-Key": key,
      "Content-Type": "application/ssml+xml",
      "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3",
      "User-Agent": "rbjewelry-dashboard",
    },
    body: ssml,
  });
  if (!res.ok) {
    console.error(`[tts] Azure returned ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
    return NextResponse.json({ error: "Voice service error" }, { status: 502 });
  }
  return new NextResponse(await res.arrayBuffer(), {
    headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" },
  });
}
