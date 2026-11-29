import { TEXT_BODY_MAX, readTextDraftBetweenMarkers } from "@/lib/rundown-rules";
import { completedByOwner, type DoneItem } from "@/lib/rundown-done";

export type { SendOutcome } from "@/lib/rundown-done";

/**
 * Step 4: a "Texts to approve" card Josh completes in Planner is texted to the customer
 * from his Quo number. Pure rules only (tested in lib/__tests__/rundown-send.test.ts);
 * the database and Quo side is lib/rundown-send-store.ts.
 *
 * Sent only when all of these hold:
 * - the item has a text draft and was completed on the board by the plan owner (Josh);
 * - "Send approved texts through Quo" is on (/account) and the card was completed at or
 *   after the moment it was turned on (cards completed earlier never send);
 * - it hasn't been sent, and no other sync is sending it right now;
 * - the customer exists, has a phone, has sms_consent and canText passes;
 * - the wording (the card's current text between the markers, else the stored draft) is
 *   not empty and at most TEXT_BODY_MAX characters.
 * The phone always comes from the CRM customer record, never from Grok or the card.
 */

/** Tries per card. Only a Quo "busy, try later" (429/503) or a Planner read failure uses another try. */
export const SEND_MAX_ATTEMPTS = 3;
/** A claim older than this with no sent_at means a run died mid-send: never resent automatically. */
export const SEND_CLAIM_STALE_MS = 10 * 60_000;
/** Sends per sync run, so a pile of approvals can't run the cron past its minute. */
export const SENDS_PER_RUN = 5;

export type SendItem = DoneItem & {
  send_claimed_at?: string | null;
  send_attempts?: number | null;
  send_error?: string | null;
};

export type SendRefusal = "no_customer" | "no_phone" | "no_consent" | "opted_out" | "quo_not_set_up" | "empty_body" | "too_long";

export function refusalText(reason: SendRefusal): string {
  switch (reason) {
    case "no_customer":
      return "customer not found in the CRM";
    case "no_phone":
      return "no phone number on the customer";
    case "no_consent":
      return "no text consent on the customer (sms_consent is off)";
    case "opted_out":
      return "the number opted out of texts (STOP) or is on the do-not-text list";
    case "quo_not_set_up":
      return "Quo not set up (QUO_API_KEY missing on Vercel)";
    case "empty_body":
      return "the text is empty";
    case "too_long":
      return `the text is over ${TEXT_BODY_MAX} characters`;
  }
}

/**
 * Whether a completed text card may be sent at all: owner completion on the board, at
 * or after the time sending was turned on, not sent yet. Consent is checked after.
 */
export function textCardSendable(item: DoneItem, ownerUserId: string | null, sendEnabledAt: string | null): boolean {
  if (!sendEnabledAt || !item.text_draft || item.sent_at) return false;
  if (item.status !== "done" || item.done_source !== "planner" || !item.done_at) return false;
  if (!completedByOwner(item.done_by, ownerUserId)) return false;
  const doneAt = new Date(item.done_at).getTime();
  const enabledAt = new Date(sendEnabledAt).getTime();
  if (Number.isNaN(doneAt) || Number.isNaN(enabledAt)) return false;
  return doneAt >= enabledAt;
}

/**
 * The wording to send: Josh's text between the card markers wins (even emptied, which is
 * then refused as empty), else the stored draft when the markers are gone.
 */
export function pickTextBody(description: string | null | undefined, storedBody: string | null | undefined): string {
  return (readTextDraftBetweenMarkers(description) ?? storedBody ?? "").trim();
}

export function bodyProblem(body: string): SendRefusal | null {
  const text = body.trim();
  if (!text) return "empty_body";
  if (text.length > TEXT_BODY_MAX) return "too_long";
  return null;
}

export type SendCustomer = { phone: string | null; sms_consent: boolean | null };

export function recipientProblem(customer: SendCustomer | null, canTextOk: boolean): SendRefusal | null {
  if (!customer) return "no_customer";
  if (!customer.phone?.trim()) return "no_phone";
  if (customer.sms_consent !== true) return "no_consent";
  if (!canTextOk) return "opted_out";
  return null;
}

/** Where the once-only claim stands for this item. */
export type ClaimState = "sent" | "free" | "busy" | "stale" | "exhausted";

export function claimState(item: SendItem, now: Date = new Date()): ClaimState {
  if (item.sent_at) return "sent";
  if (item.send_claimed_at) {
    const claimed = new Date(item.send_claimed_at).getTime();
    if (Number.isNaN(claimed) || now.getTime() - claimed > SEND_CLAIM_STALE_MS) return "stale";
    return "busy";
  }
  if ((item.send_attempts ?? 0) >= SEND_MAX_ATTEMPTS) return "exhausted";
  return "free";
}

/** After a failed try: wait for the next sync (another try) or give up for good. */
export function afterFailure(attemptsSoFar: number, retryable: boolean): "wait" | "final" {
  return retryable && attemptsSoFar < SEND_MAX_ATTEMPTS ? "wait" : "final";
}

/**
 * What the sync does with one card before anything is claimed or sent:
 * - off: not a sendable card (no draft, sending off, completed before it was on, not Josh);
 * - sent: already went out (only the log line is left);
 * - wait: another run holds the claim; look again next sync;
 * - given_up: tries used up, or a run died mid-send (never resent; Josh checks Quo);
 * - claim: claim it, then run checkRecipient / bodyProblem and send.
 */
export type PreSendStep =
  | { kind: "off" }
  | { kind: "sent" }
  | { kind: "wait" }
  | { kind: "given_up"; reason: string; maybeSent?: boolean }
  | { kind: "claim" };

export const UNKNOWN_SEND_REASON = "a send started but didn't finish";

/** Stored on send_error when the customer may already have the text, so a later read still says so. */
export const MAYBE_SENT_PREFIX = "maybe sent: ";

export function preSendStep(
  item: SendItem,
  ownerUserId: string | null,
  sendEnabledAt: string | null,
  now: Date = new Date()
): PreSendStep {
  if (item.sent_at) return { kind: "sent" };
  if (!textCardSendable(item, ownerUserId, sendEnabledAt)) return { kind: "off" };
  const state = claimState(item, now);
  if (state === "busy") return { kind: "wait" };
  if (state === "stale") return { kind: "given_up", reason: UNKNOWN_SEND_REASON, maybeSent: true };
  if (state === "exhausted") {
    const stored = item.send_error?.trim() ?? "";
    const maybeSent = stored.startsWith(MAYBE_SENT_PREFIX);
    const reason = (maybeSent ? stored.slice(MAYBE_SENT_PREFIX.length) : stored).trim() || "Quo didn't take it after several tries";
    return { kind: "given_up", reason, maybeSent };
  }
  return { kind: "claim" };
}

/**
 * The checks after the claim, in order: Quo set up, the customer record, then the
 * wording. Returns the body to send, or the refusal.
 */
export function sendCheck(input: {
  quoReady: boolean;
  customer: SendCustomer | null;
  canTextOk: boolean;
  description: string | null | undefined;
  storedBody: string | null | undefined;
}): { ok: true; body: string } | { ok: false; reason: SendRefusal } {
  if (!input.quoReady) return { ok: false, reason: "quo_not_set_up" };
  const recipient = recipientProblem(input.customer, input.canTextOk);
  if (recipient) return { ok: false, reason: recipient };
  const body = pickTextBody(input.description, input.storedBody);
  const problem = bodyProblem(body);
  if (problem) return { ok: false, reason: problem };
  return { ok: true, body };
}
