import crypto from "crypto";

// Shopify signs webhooks with the webhook secret for custom/legacy apps, or with
// the app's client secret for apps installed via OAuth (how this app registers
// its webhooks). Accept either, so webhooks aren't all rejected when
// SHOPIFY_WEBHOOK_SECRET is left empty.
export function verifyShopifyHmac(rawBody: Buffer, hmacHeader: string): boolean {
  if (!hmacHeader) return false;
  const secrets = [process.env.SHOPIFY_WEBHOOK_SECRET, process.env.SHOPIFY_CLIENT_SECRET].filter(
    (s): s is string => Boolean(s),
  );
  const received = Buffer.from(hmacHeader);
  return secrets.some((secret) => {
    const digest = Buffer.from(crypto.createHmac("sha256", secret).update(rawBody).digest("base64"));
    return digest.length === received.length && crypto.timingSafeEqual(digest, received);
  });
}
