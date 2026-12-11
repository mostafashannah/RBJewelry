const REPLY_URL = process.env.SOCIALFLOW_REPLY_URL ?? "https://socialflow.admepro.com/external-bot-reply.php";

export async function sendSocialFlowReply(params: {
  channel: string;
  recipientId?: string | null;
  externalId?: string | null;
  message: string;
}): Promise<void> {
  const clientId = process.env.SOCIALFLOW_CLIENT_ID;
  const apiKey = process.env.SOCIALFLOW_API_KEY;
  if (!clientId || !apiKey) {
    throw new Error("SOCIALFLOW_CLIENT_ID / SOCIALFLOW_API_KEY not configured");
  }

  const body: Record<string, unknown> = {
    client_id: clientId,
    channel: params.channel,
    message: params.message,
  };
  if (params.externalId) {
    body.external_id = params.externalId;
  } else {
    body.recipient_id = params.recipientId;
  }

  const res = await fetch(REPLY_URL, {
    method: "POST",
    headers: {
      "X-Api-Key": apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  // SocialFlow can answer 200 while the send failed on its side (e.g. an expired
  // Meta token), so log what it said and treat an error in the body as a failure.
  const text = await res.text().catch(() => "");
  console.log(`[socialflow] reply ${params.channel} -> HTTP ${res.status}: ${text.slice(0, 300)}`);
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  const b = parsed as { ok?: boolean; success?: boolean; error?: unknown } | null;
  if (!res.ok || (b && (b.error || b.ok === false || b.success === false))) {
    throw new Error(`SocialFlow reply failed (${res.status}): ${text.slice(0, 500)}`);
  }
}
