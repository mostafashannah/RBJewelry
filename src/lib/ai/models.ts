import { db } from "@/lib/db";

// Models offered in Settings → AI. Sonnet 5.5 is the default: fast and strong for chat.
export const AI_MODELS = [
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", note: "Recommended — fast, strong, $2 / $10 per 1M tokens" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", note: "Smartest, slower — $4 / $20 per 1M tokens" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", note: "Fastest and cheapest — $0.10 / $0.50 per 1M tokens" },
] as const;

export const DEFAULT_AI_MODEL = "claude-sonnet-5-5";
// Used once if the chosen model declines a message for safety reasons.
export const REFUSAL_FALLBACK_MODEL = "claude-sonnet-5";

export function resolveModel(model: string | null | undefined): string {
  return AI_MODELS.some((m) => m.id === model) ? (model as string) : DEFAULT_AI_MODEL;
}

// Deploys don't run database migrations, so add the AiConfig.model column on
// first use. Idempotent and runs once per server process.
let ensured: Promise<void> | null = null;
export function ensureAiConfigSchema(): Promise<void> {
  ensured ??= db
    .$executeRawUnsafe(
      `ALTER TABLE "AiConfig" ADD COLUMN IF NOT EXISTS "model" TEXT NOT NULL DEFAULT '${DEFAULT_AI_MODEL}'`,
    )
    .then(() => undefined)
    .catch((err) => {
      ensured = null;
      throw err;
    });
  return ensured;
}
