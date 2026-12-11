export const dynamic = "force-dynamic";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";

// Radwa's voice: Microsoft neural text-to-speech — Salma, a female Egyptian
// Arabic voice, for Arabic and a female English voice otherwise.
// Uses the official Azure Speech API when AZURE_SPEECH_KEY/REGION are set,
// otherwise Microsoft Edge's free online voices (no key, but unofficial — if
// it fails, the dashboard falls back to the browser's built-in voice).
const VOICES = { ar: "ar-EG-SalmaNeural", en: "en-US-AvaMultilingualNeural" };
const EDGE_EN_VOICE = "en-US-AvaNeural";

async function edgeTts(text: string, voice: string): Promise<Buffer> {
  const tts = new MsEdgeTTS();
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(xmlEscape(text));
    const chunks: Buffer[] = [];
    const done = (async () => {
      for await (const c of audioStream) chunks.push(Buffer.from(c));
    })();
    await Promise.race([
      done,
      new Promise((_, reject) => setTimeout(() => reject(new Error("Edge TTS timed out")), 20_000)),
    ]);
    return Buffer.concat(chunks);
  } finally {
    tts.close();
  }
}

const schema = z.object({ text: z.string().min(1).max(3000) });

const xmlEscape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

export async function GET() {
  return NextResponse.json({
    available: true,
    provider: process.env.AZURE_SPEECH_KEY && process.env.AZURE_SPEECH_REGION ? "azure" : "edge",
  });
}

export async function POST(req: NextRequest) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });

  const text = parsed.data.text.replace(/[*#_`>]+/g, " ").trim();
  const arabic = /[\u0600-\u06FF]/.test(text);
  const key = process.env.AZURE_SPEECH_KEY;
  const region = process.env.AZURE_SPEECH_REGION;

  try {
    let audio: ArrayBuffer | Buffer;
    if (key && region) {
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
      if (!res.ok) throw new Error(`Azure TTS ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
      audio = await res.arrayBuffer();
    } else {
      audio = await edgeTts(text, arabic ? VOICES.ar : EDGE_EN_VOICE);
      if (!audio.byteLength) throw new Error("Edge TTS returned no audio");
    }
    return new NextResponse(new Uint8Array(audio as ArrayBuffer), {
      headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error("[tts] failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Voice service unavailable" }, { status: 502 });
  }
}
