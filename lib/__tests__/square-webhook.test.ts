import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { squareWebhookSignatureValid } from "@/lib/square-signature";

const h = vi.hoisted(() => ({
  bySquareId: null as { id: string; doc_number: string; type: string } | null,
  byNumber: [] as { id: string; doc_number: string }[],
  orders: [] as { document_id: string | null; square_invoice_id: string | null }[],
  record: vi.fn(),
  recordResult: { ok: true, updated: true, receipt: "sent" } as {
    ok: boolean;
    updated: boolean;
    receipt: string;
    mismatch?: boolean;
    duplicate?: boolean;
    error?: string;
  },
  notify: vi.fn(),
}));

vi.mock("@/lib/record-payment", () => ({
  recordPayment: (...args: unknown[]) => {
    h.record(...args);
    return Promise.resolve(h.recordResult);
  },
}));

vi.mock("@/lib/notify-owner", () => ({
  notifyOwnerOfMoney: (...args: unknown[]) => {
    h.notify(...args);
    return Promise.resolve();
  },
  centsToMoney: (cents: number | null | undefined) => `$${((cents ?? 0) / 100).toFixed(2)}`,
}));

vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: (table: string) => {
      const filters: unknown[][] = [];
      const b: Record<string, unknown> = {};
      const finish = () => {
        if (table === "square_invoices") return { data: h.orders, error: null };
        const bySquare = filters.some((f) => f[0] === "eq" && f[1] === "square_invoice_id");
        if (bySquare) return { data: h.bySquareId, error: null };
        return { data: h.byNumber, error: null };
      };
      const chain = () => b;
      for (const method of ["select", "eq", "or", "ilike", "limit"]) {
        b[method] = (...args: unknown[]) => {
          filters.push([method, ...args]);
          return b;
        };
      }
      b.maybeSingle = () => Promise.resolve(finish());
      b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve(finish()).then(resolve, reject);
      return chain();
    },
  },
}));

import { POST } from "@/app/api/square/webhook/route";

const URL = "https://ecm-crm.vercel.app/api/square/webhook";
const KEY = "square-test-key";

function sign(body: string) {
  return createHmac("sha256", KEY).update(URL + body).digest("base64");
}

function post(body: string, signature: string | null) {
  return POST(
    new Request(URL, {
      method: "POST",
      body,
      headers: signature ? { "x-square-hmacsha256-signature": signature } : {},
    })
  );
}

beforeEach(() => {
  process.env.SQUARE_WEBHOOK_SIGNATURE_KEY = KEY;
  process.env.SQUARE_WEBHOOK_NOTIFICATION_URL = URL;
  h.bySquareId = null;
  h.byNumber = [];
  h.orders = [];
  h.record.mockClear();
  h.notify.mockClear();
  h.recordResult = { ok: true, updated: true, receipt: "sent" };
});

describe("Square webhook signature", () => {
  it("accepts the HMAC of the notification URL plus the raw body and rejects anything else", () => {
    const body = "{\"ok\":true}";
    expect(squareWebhookSignatureValid({ body, signature: sign(body), signatureKey: KEY, notificationUrl: URL })).toBe(true);
    expect(squareWebhookSignatureValid({ body, signature: sign("other"), signatureKey: KEY, notificationUrl: URL })).toBe(false);
    expect(squareWebhookSignatureValid({ body, signature: sign(body), signatureKey: "", notificationUrl: URL })).toBe(false);
    expect(squareWebhookSignatureValid({ body, signature: null, signatureKey: KEY, notificationUrl: URL })).toBe(false);
  });
});

describe("Square webhook", () => {
  it("rejects a missing or bad signature and does not record a payment", async () => {
    const body = JSON.stringify({ type: "invoice.payment_made" });
    expect((await post(body, null)).status).toBe(400);
    expect((await post(body, "nope")).status).toBe(400);
    expect(h.record).not.toHaveBeenCalled();
  });

  it("records a paid Square invoice linked by its Square id", async () => {
    h.bySquareId = { id: "doc1", doc_number: "INV-1", type: "invoice" };
    const body = JSON.stringify({
      type: "invoice.payment_made",
      data: {
        object: {
          invoice: {
            id: "sqinv_1",
            status: "PAID",
            invoice_number: "INV-1",
            updated_at: "2026-12-04T17:00:00Z",
            payment_requests: [
              { total_completed_amount_money: { amount: 25000 }, tenders: [{ payment_id: "sqpay_1" }] },
            ],
          },
        },
      },
    });
    expect((await post(body, sign(body))).status).toBe(200);
    expect(h.record).toHaveBeenCalledTimes(1);
    expect(h.record).toHaveBeenCalledWith({
      documentId: "doc1",
      method: "square",
      amountCents: 25000,
      paidAt: "2026-12-04T17:00:00Z",
      reference: "sqpay_1",
      squareInvoiceId: "sqinv_1",
    });
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("matches a completed payment by an exact reference and ignores one that is not completed", async () => {
    h.byNumber = [{ id: "doc9", doc_number: "INV-9" }];
    const paid = {
      type: "payment.updated",
      data: {
        object: {
          payment: {
            id: "sqpay_9",
            status: "COMPLETED",
            reference_id: "INV-9",
            created_at: "2026-12-04T18:00:00Z",
            amount_money: { amount: 18000 },
          },
        },
      },
    };
    const body = JSON.stringify(paid);
    expect((await post(body, sign(body))).status).toBe(200);
    expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ documentId: "doc9", reference: "sqpay_9", method: "square" }));

    h.record.mockClear();
    const pending = JSON.stringify({
      type: "payment.created",
      data: { object: { payment: { id: "sqpay_wait", status: "PENDING", reference_id: "INV-9" } } },
    });
    expect((await post(pending, sign(pending))).status).toBe(200);
    expect(h.record).not.toHaveBeenCalled();
  });

  it("alerts the owner and does not guess when nothing matches", async () => {
    const body = JSON.stringify({
      type: "payment.updated",
      data: { object: { payment: { id: "sqpay_x", status: "COMPLETED", note: "paid today", amount_money: { amount: 5000 } } } },
    });
    expect((await post(body, sign(body))).status).toBe(200);
    expect(h.record).not.toHaveBeenCalled();
    const alert = h.notify.mock.calls.at(-1)?.[0] as { title: string; body: string };
    expect(alert.title).toMatch(/could not be matched/);
    expect(alert.body).toContain("sqpay_x");
    expect(alert.body).toContain("$50.00");
  });

  it("alerts on an amount mismatch and answers 200 so Square does not retry", async () => {
    h.bySquareId = { id: "doc1", doc_number: "INV-1", type: "invoice" };
    h.recordResult = { ok: false, updated: false, receipt: "not_sent", mismatch: true, error: "nope" };
    const body = JSON.stringify({
      type: "invoice.updated",
      data: { object: { invoice: { id: "sqinv_1", status: "PAID", invoice_number: "INV-1", payment_requests: [{ total_completed_amount_money: { amount: 100 } }] } } },
    });
    expect((await post(body, sign(body))).status).toBe(200);
    expect(h.notify.mock.calls.at(-1)?.[0].title).toMatch(/does not match/);
  });

  it("asks Square to retry when recording fails", async () => {
    h.bySquareId = { id: "doc1", doc_number: "INV-1", type: "invoice" };
    h.recordResult = { ok: false, updated: true, receipt: "failed", error: "The receipt email didn't go out." };
    const body = JSON.stringify({
      type: "invoice.payment_made",
      data: { object: { invoice: { id: "sqinv_1", status: "PAID", invoice_number: "INV-1" } } },
    });
    expect((await post(body, sign(body))).status).toBe(500);
  });
});
