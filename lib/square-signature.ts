import { createHmac } from "node:crypto";
import { safeEqual } from "@/lib/bearer-auth";

/**
 * Square signs `notificationUrl + rawBody` with HMAC-SHA256 and base64.
 * The URL is the exact string saved in the Square dashboard, not whatever
 * host the request happened to arrive on.
 * Fails closed when the key, the URL, or the header is missing.
 */
export function squareWebhookSignatureValid(opts: {
  body: string;
  signature: string | null;
  signatureKey: string | null | undefined;
  notificationUrl: string | null | undefined;
}): boolean {
  const key = opts.signatureKey?.trim();
  const url = opts.notificationUrl?.trim();
  const signature = opts.signature?.trim();
  if (!key || !url || !signature) return false;
  const expected = createHmac("sha256", key).update(url + opts.body).digest("base64");
  return safeEqual(expected, signature);
}

/** The URL Square must have on the webhook subscription. Env wins; otherwise the public app URL. */
export function squareNotificationUrl(fallbackOrigin?: string | null): string | null {
  const configured = process.env.SQUARE_WEBHOOK_NOTIFICATION_URL?.trim();
  if (configured) return configured;
  const app = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/$/, "");
  if (app) return `${app}/api/square/webhook`;
  const origin = fallbackOrigin?.trim().replace(/\/$/, "");
  if (origin) return `${origin}/api/square/webhook`;
  return null;
}
