/**
 * Texts from Josh's Quo (formerly OpenPhone) number, through Quo's public API.
 *
 * Checked against Quo's docs (2026-11-28):
 *   https://www.quo.com/docs/mdx/api-reference/messages/send-a-text-message
 *   https://www.quo.com/docs/api-reference/send-your-first-message
 *   https://www.quo.com/docs/mdx/api-reference/phone-numbers/list-phone-numbers
 * - POST https://api.quo.com/v1/messages, header `Authorization: <API key>` (no "Bearer").
 * - Body { content (1-1600 chars), from (a PN... number id or E.164), to: [E.164] }.
 * - 202 Accepted with { data: { id: "AC...", status, ... } }.
 * - GET /v1/phone-numbers lists the workspace numbers ({ data: [{ id: "PN...", number }] }).
 *
 * Env: QUO_API_KEY (Settings > API in Quo), QUO_FROM_NUMBER (the number id PN... or the
 * number in E.164). Without QUO_FROM_NUMBER the workspace's number is used only when it
 * has exactly one.
 *
 * Never throws. Never logs the key, and never logs the text with the phone number.
 */
import { toE164 } from "@/lib/phone";

export const QUO_API_BASE = "https://api.quo.com";
export const QUO_TIMEOUT_MS = 10_000;
/** Quo's own limit on `content`. The rundown keeps drafts far shorter (TEXT_BODY_MAX). */
export const QUO_CONTENT_MAX = 1_600;

export type QuoSendResult = {
  ok: boolean;
  /** Quo's message id (AC...) when it took the message. */
  id?: string;
  error?: string;
  /** Quo answered with a status that means it did not take the message and a later try may work (429, 503). */
  retryable?: boolean;
  /** Timed out, lost the connection or a Quo 5xx (not 503): the customer may already have it. Never retried. */
  maybeSent?: boolean;
};

const E164 = /^\+[1-9]\d{1,14}$/;
const PHONE_ID = /^PN\S+$/;

export function quoApiKey(): string | null {
  return process.env.QUO_API_KEY?.trim() || null;
}

/** The configured sender, if it is a valid number id or E.164 number. */
export function quoFromSetting(): string | null {
  const raw = process.env.QUO_FROM_NUMBER?.trim();
  if (!raw) return null;
  if (PHONE_ID.test(raw)) return raw;
  const e164 = toE164(raw);
  return E164.test(e164) ? e164 : null;
}

/** The exact request the send makes. Pure, so the shape is tested. */
export function quoMessageRequest(input: { apiKey: string; from: string; to: string; content: string }): {
  url: string;
  init: RequestInit;
} {
  return {
    url: `${QUO_API_BASE}/v1/messages`,
    init: {
      method: "POST",
      headers: { Authorization: input.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ content: input.content, from: input.from, to: [input.to] }),
    },
  };
}

async function timedFetch(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(QUO_TIMEOUT_MS), cache: "no-store" });
}

/** Quo's error title/message, never the request. */
async function quoError(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const json = JSON.parse(text) as { title?: string; message?: string; code?: string };
    const words = [json.title, json.message].filter(Boolean).join(": ");
    return `Quo ${res.status}${words ? ` ${words}` : ""}${json.code ? ` (${json.code})` : ""}`.slice(0, 300);
  } catch {
    return `Quo ${res.status}`;
  }
}

/**
 * The number to send from: QUO_FROM_NUMBER, else the workspace's only number.
 * Returns { error } when neither works (no number, or more than one and none chosen).
 */
export async function resolveQuoFrom(apiKey: string): Promise<{ from: string } | { error: string }> {
  const setting = quoFromSetting();
  if (setting) return { from: setting };
  if (process.env.QUO_FROM_NUMBER?.trim()) {
    return { error: "QUO_FROM_NUMBER isn't a Quo number id (PN...) or a phone number." };
  }
  try {
    const res = await timedFetch(`${QUO_API_BASE}/v1/phone-numbers`, { headers: { Authorization: apiKey } });
    if (!res.ok) return { error: `Couldn't list Quo numbers: ${await quoError(res)}` };
    const json = (await res.json()) as { data?: { id?: string }[] };
    const ids = (json.data ?? []).map((n) => n.id).filter((id): id is string => Boolean(id && PHONE_ID.test(id)));
    if (ids.length === 1) return { from: ids[0] };
    if (ids.length === 0) return { error: "No phone number found in the Quo workspace." };
    return { error: "The Quo workspace has more than one number. Set QUO_FROM_NUMBER to the one to text from." };
  } catch (err) {
    return { error: err instanceof Error && err.name === "TimeoutError" ? "Quo didn't answer in time." : "Couldn't reach Quo." };
  }
}

/**
 * Sends one text. `to` is the customer's phone from the CRM. A timeout or a dropped
 * connection is never marked retryable: Quo may have sent it, and a second try could
 * text the customer twice.
 */
export async function sendQuoText(to: string | null | undefined, content: string): Promise<QuoSendResult> {
  const apiKey = quoApiKey();
  if (!apiKey) return { ok: false, error: "QUO_API_KEY is not set." };
  const number = to ? toE164(to.trim()) : "";
  if (!E164.test(number)) return { ok: false, error: "The customer's phone number isn't a full US number." };
  const text = content.trim();
  if (!text) return { ok: false, error: "The text is empty." };
  if (text.length > QUO_CONTENT_MAX) return { ok: false, error: `The text is over ${QUO_CONTENT_MAX} characters.` };

  const sender = await resolveQuoFrom(apiKey);
  if ("error" in sender) return { ok: false, error: sender.error };

  const { url, init } = quoMessageRequest({ apiKey, from: sender.from, to: number, content: text });
  try {
    const res = await timedFetch(url, init);
    if (!res.ok) {
      return {
        ok: false,
        error: await quoError(res),
        retryable: res.status === 429 || res.status === 503,
        maybeSent: res.status >= 500 && res.status !== 503,
      };
    }
    const json = (await res.json().catch(() => ({}))) as { data?: { id?: string } };
    return { ok: true, id: json.data?.id };
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    return {
      ok: false,
      maybeSent: true,
      error: timedOut
        ? "Quo didn't answer within 10 seconds"
        : "lost the connection to Quo",
    };
  }
}
