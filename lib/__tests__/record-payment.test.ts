import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase, payload, type Call } from "@/lib/__tests__/fake-supabase";

type Row = {
  id: string;
  type: string;
  status: string;
  total: number;
  paid_at: string | null;
  payment_source: string | null;
  payment_reference: string | null;
  stripe_payment_intent_id: string | null;
  square_invoice_id: string | null;
  reminders_paused_at: string | null;
  receipt_sent_at: string | null;
  receipt_reference: string | null;
  customers: { name: string; email: string | null };
};

const h = vi.hoisted(() => ({
  row: null as Row | null,
  sends: 0,
  failSend: false,
  claimError: null as string | null,
  pauses: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/document-paid", () => ({
  markDocumentPaid: async (_id: string, opts: { source: string; paidAt?: string | null; stripePaymentIntentId?: string | null }) => {
    const row = h.row;
    if (!row) return { updated: false, error: "missing" };
    if (row.status === "paid" || row.paid_at) return { updated: false };
    row.status = "paid";
    row.paid_at = opts.paidAt ?? "2026-12-04T17:00:00.000Z";
    row.payment_source = opts.source;
    row.stripe_payment_intent_id = opts.stripePaymentIntentId ?? null;
    return { updated: true };
  },
}));

vi.mock("@/lib/payment-receipt", () => ({
  sendPaidReceipt: async () => {
    h.sends += 1;
    return h.failSend ? { ok: false, error: "nope" } : { ok: true };
  },
}));

function answer(call: Call) {
  const row = h.row;
  const update = payload(call, "update");
  if (update && "reminders_paused" in update) {
    if (row) Object.assign(row, update);
    h.pauses.push(update);
    return { error: null };
  }
  if (update && "square_invoice_id" in update && !("receipt_sent_at" in update)) {
    if (row && update.square_invoice_id) row.square_invoice_id = String(update.square_invoice_id);
    return { error: null };
  }
  if (update && "receipt_sent_at" in update) {
    if (!row) return { data: [], error: null };
    if (update.receipt_sent_at && h.claimError) return { data: null, error: { message: h.claimError } };
    if (update.receipt_sent_at) {
      if (row.receipt_sent_at) return { data: [], error: null };
      row.receipt_sent_at = String(update.receipt_sent_at);
      row.receipt_reference = (update.receipt_reference as string | null) ?? null;
      return { data: [{ id: row.id }], error: null };
    }
    row.receipt_sent_at = null;
    row.receipt_reference = null;
    return { error: null };
  }
  return { data: row, error: null };
}

vi.mock("@/lib/supabase", () => {
  const { client } = fakeSupabase((call) => answer(call));
  return { supabase: client };
});

import { recordPayment } from "@/lib/record-payment";

function unpaid(over: Partial<Row> = {}): Row {
  return {
    id: "doc1",
    type: "invoice",
    status: "sent",
    total: 250,
    paid_at: null,
    payment_source: null,
    payment_reference: null,
    stripe_payment_intent_id: null,
    square_invoice_id: null,
    reminders_paused_at: null,
    receipt_sent_at: null,
    receipt_reference: null,
    customers: { name: "Pat", email: "pat@example.test" },
    ...over,
  };
}

beforeEach(() => {
  h.row = unpaid();
  h.sends = 0;
  h.failSend = false;
  h.claimError = null;
  h.pauses = [];
});

describe("recordPayment", () => {
  it("marks the invoice paid, pauses reminders, and emails one receipt", async () => {
    const result = await recordPayment({
      documentId: "doc1",
      method: "rho",
      amountCents: 25000,
      reference: "R-100",
      paidAt: "2026-12-04T17:00:00.000Z",
    });
    expect(result).toMatchObject({ ok: true, updated: true, receipt: "sent" });
    expect(h.row?.status).toBe("paid");
    expect(h.row?.payment_source).toBe("rho");
    expect(h.pauses[0]).toMatchObject({ reminders_paused: true, payment_reference: "R-100", payment_amount_cents: 25000 });
    expect(h.sends).toBe(1);
  });

  it("does not email again when the same payment is recorded twice", async () => {
    const input = { documentId: "doc1", method: "check" as const, amountCents: 25000, reference: "1042" };
    expect((await recordPayment(input)).receipt).toBe("sent");
    const again = await recordPayment(input);
    expect(again).toMatchObject({ ok: true, updated: false, receipt: "already_sent" });
    expect(again.duplicate).toBeUndefined();
    expect(h.sends).toBe(1);
  });

  it("does not mark paid when the reported amount is zero", async () => {
    const result = await recordPayment({ documentId: "doc1", method: "stripe", amountCents: 0, reference: "pi_0" });
    expect(result.mismatch).toBe(true);
    expect(h.row?.status).toBe("sent");
    expect(h.sends).toBe(0);
  });

  it("does not mark paid or email when the amount does not match", async () => {
    const result = await recordPayment({ documentId: "doc1", method: "check", amountCents: 100, reference: "1042" });
    expect(result.mismatch).toBe(true);
    expect(result.updated).toBe(false);
    expect(h.row?.status).toBe("sent");
    expect(h.sends).toBe(0);
  });

  it("treats a different reference on an already-paid invoice as a second payment and does not email", async () => {
    h.row = unpaid({
      status: "paid",
      paid_at: "2026-12-01T15:00:00Z",
      payment_source: "check",
      payment_reference: "1042",
      receipt_sent_at: "2026-12-01T15:05:00Z",
      receipt_reference: "1042",
    });
    const result = await recordPayment({ documentId: "doc1", method: "rho", amountCents: 25000, reference: "R-9" });
    expect(result.duplicate).toBe(true);
    expect(h.sends).toBe(0);
  });

  it("sends the receipt on the retry when the first email failed", async () => {
    h.failSend = true;
    const input = { documentId: "doc1", method: "square" as const, amountCents: 25000, reference: "sqpay_1", squareInvoiceId: "sqinv_1" };
    expect((await recordPayment(input)).receipt).toBe("failed");
    expect(h.row?.status).toBe("paid");
    expect(h.row?.receipt_sent_at).toBeNull();
    h.failSend = false;
    expect((await recordPayment(input)).receipt).toBe("sent");
    expect(h.sends).toBe(2);
    expect((await recordPayment(input)).receipt).toBe("already_sent");
    expect(h.sends).toBe(2);
  });

  it("asks the caller to retry when saving the receipt claim fails", async () => {
    h.claimError = "db down";
    const result = await recordPayment({ documentId: "doc1", method: "check", amountCents: 25000, reference: "1042" });
    expect(result).toMatchObject({ ok: false, updated: true, receipt: "failed" });
    expect(result.error).toMatch(/receipt/i);
    expect(h.sends).toBe(0);
    expect(h.row?.receipt_sent_at).toBeNull();
  });

  it("records the payment and skips the email when there is no address", async () => {
    h.row = unpaid({ customers: { name: "Pat", email: null } });
    const result = await recordPayment({ documentId: "doc1", method: "cash_check", amountCents: 25000 });
    expect(result).toMatchObject({ ok: true, updated: true, receipt: "skipped_no_email" });
    expect(h.sends).toBe(0);
  });
});
