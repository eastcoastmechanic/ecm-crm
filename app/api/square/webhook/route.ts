import { NextResponse } from "next/server";
import { processSquareEvent, type SquareWebhookEvent } from "@/lib/square-webhook";
import { squareNotificationUrl, squareWebhookSignatureValid } from "@/lib/square-signature";

/**
 * Square → CRM when an invoice is paid or a payment completes.
 * Signature: HMAC-SHA256 of SQUARE_WEBHOOK_NOTIFICATION_URL + raw body, base64,
 * header x-square-hmacsha256-signature, key SQUARE_WEBHOOK_SIGNATURE_KEY.
 */
export async function POST(request: Request) {
  const body = await request.text();
  const signature = request.headers.get("x-square-hmacsha256-signature");
  let origin: string | null = null;
  try {
    origin = new URL(request.url).origin;
  } catch {
    origin = null;
  }

  if (
    !squareWebhookSignatureValid({
      body,
      signature,
      signatureKey: process.env.SQUARE_WEBHOOK_SIGNATURE_KEY,
      notificationUrl: squareNotificationUrl(origin),
    })
  ) {
    return NextResponse.json({ error: "Invalid Square webhook signature" }, { status: 400 });
  }

  let event: SquareWebhookEvent;
  try {
    event = JSON.parse(body) as SquareWebhookEvent;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const result = await processSquareEvent(event);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 500 });
  return NextResponse.json({ received: true });
}
