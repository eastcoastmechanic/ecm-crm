import { describe, expect, it } from "vitest";
import {
  MAYBE_SENT_PREFIX,
  SEND_CLAIM_STALE_MS,
  SEND_MAX_ATTEMPTS,
  UNKNOWN_SEND_REASON,
  afterFailure,
  bodyProblem,
  claimState,
  pickTextBody,
  preSendStep,
  recipientProblem,
  refusalText,
  sendCheck,
  textCardSendable,
  type SendItem,
} from "../rundown-send";
import { TEXT_DRAFT_END, TEXT_DRAFT_START } from "../rundown-rules";

const OWNER = "owner-planner-id";
const CUSTOMER = "22222222-2222-4222-8222-222222222222";
const ENABLED = "2026-11-28T12:00:00.000Z";
const NOW = new Date("2026-11-28T15:00:00.000Z");

function card(over: Partial<SendItem> = {}): SendItem {
  return {
    title: "Reply about Tuesday",
    section: "waiting",
    source: "quo",
    job_id: null,
    lead_id: null,
    customer_id: CUSTOMER,
    text_draft: { customer_id: CUSTOMER, body: "Tuesday at 9 works." },
    status: "done",
    done_at: "2026-11-28T14:00:00.000Z",
    done_by: OWNER,
    done_source: "planner",
    crm_logged_at: null,
    sent_at: null,
    send_claimed_at: null,
    send_attempts: 0,
    send_error: null,
    ...over,
  };
}

const desc = (body: string) => `Some detail\n\n${TEXT_DRAFT_START}\n${body}\n${TEXT_DRAFT_END}\nNotes`;
const okCustomer = { phone: "(508) 555-0100", sms_consent: true };

describe("textCardSendable", () => {
  it("Josh's completion after sending was turned on: sendable", () => {
    expect(textCardSendable(card(), OWNER, ENABLED)).toBe(true);
  });
  it("completed exactly at the enable time counts", () => {
    expect(textCardSendable(card({ done_at: ENABLED }), OWNER, ENABLED)).toBe(true);
  });
  it("sending off: never", () => {
    expect(textCardSendable(card(), OWNER, null)).toBe(false);
  });
  it("completed before sending was turned on: never", () => {
    expect(textCardSendable(card({ done_at: "2026-11-28T11:59:59.000Z" }), OWNER, ENABLED)).toBe(false);
  });
  it("completed by someone other than the plan owner: never", () => {
    expect(textCardSendable(card({ done_by: "someone-else" }), OWNER, ENABLED)).toBe(false);
    expect(textCardSendable(card(), null, ENABLED)).toBe(false);
  });
  it("closed by Grok or auto-closed: never", () => {
    expect(textCardSendable(card({ done_source: "grok", done_by: "bot:grok" }), OWNER, ENABLED)).toBe(false);
    expect(textCardSendable(card({ done_source: "auto" }), OWNER, ENABLED)).toBe(false);
  });
  it("already sent, no draft, or not done: never", () => {
    expect(textCardSendable(card({ sent_at: "2026-11-28T14:01:00.000Z" }), OWNER, ENABLED)).toBe(false);
    expect(textCardSendable(card({ text_draft: null }), OWNER, ENABLED)).toBe(false);
    expect(textCardSendable(card({ status: "dropped" }), OWNER, ENABLED)).toBe(false);
    expect(textCardSendable(card({ done_at: null }), OWNER, ENABLED)).toBe(false);
  });
});

describe("pickTextBody", () => {
  it("Josh's edited wording on the card wins over the stored draft", () => {
    expect(pickTextBody(desc("Tuesday at 10 works, thanks."), "Tuesday at 9 works.")).toBe("Tuesday at 10 works, thanks.");
  });
  it("markers gone (or card deleted): the stored draft", () => {
    expect(pickTextBody("Josh rewrote the notes", "Tuesday at 9 works.")).toBe("Tuesday at 9 works.");
    expect(pickTextBody("", "Tuesday at 9 works.")).toBe("Tuesday at 9 works.");
    expect(pickTextBody(null, " Tuesday at 9 works. ")).toBe("Tuesday at 9 works.");
  });
  it("Josh emptied the wording: empty, never the stored draft", () => {
    expect(pickTextBody(desc("   "), "Tuesday at 9 works.")).toBe("");
  });
  it("Planner's Windows line endings are trimmed", () => {
    expect(pickTextBody(desc("Hi there").replace(/\n/g, "\r\n"), "x")).toBe("Hi there");
  });
});

describe("bodyProblem", () => {
  it("empty and too long are refused; 1000 characters is fine", () => {
    expect(bodyProblem("")).toBe("empty_body");
    expect(bodyProblem("   ")).toBe("empty_body");
    expect(bodyProblem("a".repeat(1000))).toBeNull();
    expect(bodyProblem(`  ${"a".repeat(1000)}  `)).toBeNull();
    expect(bodyProblem("a".repeat(1001))).toBe("too_long");
  });
});

describe("recipientProblem", () => {
  it("customer record decides: missing, no phone, consent off, opted out", () => {
    expect(recipientProblem(null, true)).toBe("no_customer");
    expect(recipientProblem({ phone: null, sms_consent: true }, true)).toBe("no_phone");
    expect(recipientProblem({ phone: "  ", sms_consent: true }, true)).toBe("no_phone");
    expect(recipientProblem({ phone: "5085550100", sms_consent: false }, true)).toBe("no_consent");
    expect(recipientProblem({ phone: "5085550100", sms_consent: null }, true)).toBe("no_consent");
    expect(recipientProblem(okCustomer, false)).toBe("opted_out");
    expect(recipientProblem(okCustomer, true)).toBeNull();
  });
});

describe("sendCheck (the full matrix after the claim)", () => {
  const base = { quoReady: true, customer: okCustomer, canTextOk: true, description: desc("Tuesday at 9 works."), storedBody: "x" };

  it("all good: sends the card's wording", () => {
    expect(sendCheck(base)).toEqual({ ok: true, body: "Tuesday at 9 works." });
  });
  it("Quo not set up comes first", () => {
    expect(sendCheck({ ...base, quoReady: false, customer: null })).toEqual({ ok: false, reason: "quo_not_set_up" });
  });
  it("consent off", () => {
    expect(sendCheck({ ...base, customer: { ...okCustomer, sms_consent: false } })).toEqual({ ok: false, reason: "no_consent" });
  });
  it("opted out", () => {
    expect(sendCheck({ ...base, canTextOk: false })).toEqual({ ok: false, reason: "opted_out" });
  });
  it("no phone", () => {
    expect(sendCheck({ ...base, customer: { phone: null, sms_consent: true } })).toEqual({ ok: false, reason: "no_phone" });
  });
  it("empty and too long", () => {
    expect(sendCheck({ ...base, description: desc("") })).toEqual({ ok: false, reason: "empty_body" });
    expect(sendCheck({ ...base, description: desc("a".repeat(1001)) })).toEqual({ ok: false, reason: "too_long" });
  });
  it("edited description wins over the stored draft", () => {
    expect(sendCheck({ ...base, description: desc("Edited by Josh"), storedBody: "Grok's draft" })).toEqual({
      ok: true,
      body: "Edited by Josh",
    });
  });
  it("every refusal has plain words", () => {
    for (const r of ["no_customer", "no_phone", "no_consent", "opted_out", "quo_not_set_up", "empty_body", "too_long"] as const) {
      expect(refusalText(r).length).toBeGreaterThan(5);
    }
    expect(refusalText("quo_not_set_up")).toContain("Quo not set up");
  });
});

describe("once only: claimState and preSendStep", () => {
  it("free when nothing claimed and tries left", () => {
    expect(claimState(card(), NOW)).toBe("free");
    expect(preSendStep(card(), OWNER, ENABLED, NOW)).toEqual({ kind: "claim" });
  });
  it("already sent: never claimed again", () => {
    const sent = card({ sent_at: "2026-11-28T14:01:00.000Z", send_claimed_at: "2026-11-28T14:00:30.000Z" });
    expect(claimState(sent, NOW)).toBe("sent");
    expect(preSendStep(sent, OWNER, ENABLED, NOW)).toEqual({ kind: "sent" });
  });
  it("another run holds a fresh claim: wait", () => {
    const busy = card({ send_claimed_at: new Date(NOW.getTime() - 60_000).toISOString() });
    expect(claimState(busy, NOW)).toBe("busy");
    expect(preSendStep(busy, OWNER, ENABLED, NOW)).toEqual({ kind: "wait" });
  });
  it("a claim left by a run that died: given up, never resent", () => {
    const stale = card({ send_claimed_at: new Date(NOW.getTime() - SEND_CLAIM_STALE_MS - 1).toISOString() });
    expect(claimState(stale, NOW)).toBe("stale");
    expect(preSendStep(stale, OWNER, ENABLED, NOW)).toEqual({ kind: "given_up", reason: UNKNOWN_SEND_REASON, maybeSent: true });
  });
  it("tries used up: given up with the stored reason", () => {
    const used = card({ send_attempts: SEND_MAX_ATTEMPTS, send_error: "no phone number on the customer" });
    expect(claimState(used, NOW)).toBe("exhausted");
    expect(preSendStep(used, OWNER, ENABLED, NOW)).toEqual({ kind: "given_up", reason: "no phone number on the customer", maybeSent: false });
    const maybe = card({ send_attempts: SEND_MAX_ATTEMPTS, send_error: `${MAYBE_SENT_PREFIX}Quo didn't answer within 10 seconds` });
    expect(preSendStep(maybe, OWNER, ENABLED, NOW)).toEqual({ kind: "given_up", reason: "Quo didn't answer within 10 seconds", maybeSent: true });
  });
  it("not a sendable card: off (sending off, before enable, not Josh)", () => {
    expect(preSendStep(card(), OWNER, null, NOW)).toEqual({ kind: "off" });
    expect(preSendStep(card({ done_at: "2026-11-28T11:00:00.000Z" }), OWNER, ENABLED, NOW)).toEqual({ kind: "off" });
    expect(preSendStep(card({ done_by: "x" }), OWNER, ENABLED, NOW)).toEqual({ kind: "off" });
  });
});

describe("afterFailure", () => {
  it("retry only Quo's try-later answers, and only up to the cap", () => {
    expect(afterFailure(1, true)).toBe("wait");
    expect(afterFailure(SEND_MAX_ATTEMPTS - 1, true)).toBe("wait");
    expect(afterFailure(SEND_MAX_ATTEMPTS, true)).toBe("final");
    expect(afterFailure(1, false)).toBe("final");
  });
});
