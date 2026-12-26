// The one path that records a payment on an invoice: marks it paid, stops its
// past-due reminders, and emails one PAID receipt. Stripe, Square, the office
// button and the status dropdown all come through here.
//
// Idempotent. A webhook retry of the same payment does not send a second receipt.
// The receipt is claimed (receipt_sent_at) before the email goes out, and the
// claim is cleared if the send fails so the retry can try again.

import { markDocumentPaid } from "@/lib/document-paid";
import { sendPaidReceipt } from "@/lib/payment-receipt";
import type { PaymentSource } from "@/lib/payment-source";
import { supabase } from "@/lib/supabase";
import { formatCents } from "@/lib/invoice-view";

export type RecordPaymentInput = {
  documentId: string;
  method: PaymentSource;
  /** Cents actually received. When set, it has to match the invoice total (a cent of rounding is ok). */
  amountCents?: number | null;
  paidAt?: string | null;
  /** Check number, Rho reference, Stripe payment id, or Square payment id. */
  reference?: string | null;
  stripePaymentIntentId?: string | null;
  /** Set when this payment belongs to a Square invoice, so the invoice event and the payment event count as one. */
  squareInvoiceId?: string | null;
};

export type RecordPaymentResult = {
  ok: boolean;
  updated: boolean;
  receipt: "sent" | "already_sent" | "skipped_no_email" | "failed" | "not_sent";
  duplicate?: boolean;
  mismatch?: boolean;
  error?: string;
};

type InvoiceRow = {
  id: string;
  type: string | null;
  status: string | null;
  total: number | string | null;
  paid_at: string | null;
  payment_source: string | null;
  payment_reference: string | null;
  stripe_payment_intent_id: string | null;
  square_invoice_id: string | null;
  reminders_paused_at: string | null;
  receipt_sent_at: string | null;
  receipt_reference: string | null;
  customers: { name?: string | null; email?: string | null } | { name?: string | null; email?: string | null }[] | null;
};

const INVOICE_COLUMNS =
  "id, type, status, total, paid_at, payment_source, payment_reference, stripe_payment_intent_id, square_invoice_id, reminders_paused_at, receipt_sent_at, receipt_reference, customers(name, email)";

function customerEmail(row: InvoiceRow): string | null {
  const customers = row.customers;
  const one = Array.isArray(customers) ? customers[0] : customers;
  const email = one?.email?.trim();
  return email || null;
}

function isPaid(row: InvoiceRow): boolean {
  return row.status === "paid" || !!row.paid_at;
}

function isSamePayment(row: InvoiceRow, input: RecordPaymentInput): boolean {
  const reference = input.reference?.trim() || null;
  const intent = input.stripePaymentIntentId?.trim() || null;
  if (intent && row.stripe_payment_intent_id && intent === row.stripe_payment_intent_id) return true;
  if (reference && row.payment_reference && reference === row.payment_reference) return true;
  if (reference && row.receipt_reference && reference === row.receipt_reference) return true;
  if (input.squareInvoiceId && row.square_invoice_id && input.squareInvoiceId === row.square_invoice_id) return true;
  // A save with no new id (the status dropdown, or a retry that didn't carry one) is the payment already on the row.
  if (!reference && !intent && !input.squareInvoiceId) return true;
  if (!row.payment_reference && !row.stripe_payment_intent_id && !input.squareInvoiceId && input.method === row.payment_source) {
    return true;
  }
  return false;
}

function missingColumn(message: string): boolean {
  return /does not exist|schema cache/i.test(message);
}

async function loadInvoice(documentId: string): Promise<{ row: InvoiceRow | null; error?: string }> {
  const full = await supabase.from("documents").select(INVOICE_COLUMNS).eq("id", documentId).maybeSingle();
  if (!full.error) return { row: (full.data as InvoiceRow | null) ?? null };
  if (!missingColumn(full.error.message)) return { row: null, error: full.error.message };
  // 0090 not applied yet: read the columns that have been there since 0043.
  const basic = await supabase
    .from("documents")
    .select("id, type, status, total, paid_at, payment_source, stripe_payment_intent_id, square_invoice_id, customers(name, email)")
    .eq("id", documentId)
    .maybeSingle();
  if (basic.error) return { row: null, error: basic.error.message };
  return { row: basic.data ? ({ ...basic.data, payment_reference: null, reminders_paused_at: null, receipt_sent_at: null, receipt_reference: null } as InvoiceRow) : null };
}

async function storePaymentFacts(row: InvoiceRow, input: RecordPaymentInput, reference: string | null, amountCents: number | null) {
  const patch: Record<string, unknown> = {
    reminders_paused: true,
    reminders_paused_at: row.reminders_paused_at ?? new Date().toISOString(),
  };
  if (reference && !row.payment_reference) patch.payment_reference = reference;
  if (amountCents != null) patch.payment_amount_cents = amountCents;
  const { error } = await supabase.from("documents").update(patch).eq("id", row.id);
  if (error && !missingColumn(error.message)) {
    console.error(`[record-payment] could not store payment details for ${row.id}: ${error.message}`);
  }

  if (input.squareInvoiceId && !row.square_invoice_id) {
    const { error: linkError } = await supabase
      .from("documents")
      .update({ square_invoice_id: input.squareInvoiceId })
      .eq("id", row.id)
      .is("square_invoice_id", null);
    if (linkError && !/duplicate|unique/i.test(linkError.message)) {
      console.error(`[record-payment] could not link Square invoice for ${row.id}: ${linkError.message}`);
    }
  }
}

type Claim = { won: boolean; columnMissing: boolean; error?: string };

async function claimReceipt(documentId: string, reference: string | null): Promise<Claim> {
  const { data, error } = await supabase
    .from("documents")
    .update({ receipt_sent_at: new Date().toISOString(), receipt_reference: reference })
    .eq("id", documentId)
    .is("receipt_sent_at", null)
    .select("id");
  if (error) {
    if (missingColumn(error.message)) return { won: false, columnMissing: true };
    console.error(`[record-payment] receipt claim failed for ${documentId}: ${error.message}`);
    return { won: false, columnMissing: false, error: error.message };
  }
  return { won: (data?.length ?? 0) > 0, columnMissing: false };
}

async function clearReceiptClaim(documentId: string, reference: string | null) {
  const update = supabase.from("documents").update({ receipt_sent_at: null, receipt_reference: null }).eq("id", documentId);
  const { error } = await (reference ? update.eq("receipt_reference", reference) : update.is("receipt_reference", null));
  if (error) console.error(`[record-payment] could not clear the receipt claim for ${documentId}: ${error.message}`);
}

/**
 * Record one payment. `updated` is true only the first time the invoice flips to paid.
 * `receipt: "already_sent"` on a retry of the same payment. A different payment on an
 * invoice that is already paid comes back `duplicate` and does not email again.
 */
export async function recordPayment(input: RecordPaymentInput): Promise<RecordPaymentResult> {
  const loaded = await loadInvoice(input.documentId);
  if (loaded.error) return { ok: false, updated: false, receipt: "not_sent", error: loaded.error };
  const row = loaded.row;
  if (!row) return { ok: false, updated: false, receipt: "not_sent", error: "Invoice not found." };
  if (row.type !== "invoice") {
    return { ok: false, updated: false, receipt: "not_sent", error: "Payments can only be recorded on invoices." };
  }

  const expectedCents = Math.round(Number(row.total ?? 0) * 100);
  if (input.amountCents != null && Math.abs(input.amountCents - expectedCents) > 1) {
    return {
      ok: false,
      updated: false,
      receipt: "not_sent",
      mismatch: true,
      error: `That amount doesn't match the invoice (${formatCents(expectedCents)}).`,
    };
  }

  const reference = input.reference?.trim() || input.stripePaymentIntentId?.trim() || null;
  const alreadyPaid = isPaid(row);
  if (alreadyPaid && !isSamePayment(row, { ...input, reference })) {
    return { ok: true, updated: false, receipt: "already_sent", duplicate: true };
  }

  let updated = false;
  if (!alreadyPaid) {
    const marked = await markDocumentPaid(row.id, {
      source: input.method,
      paidAt: input.paidAt,
      stripePaymentIntentId: input.stripePaymentIntentId,
    });
    if (marked.error) return { ok: false, updated: false, receipt: "not_sent", error: marked.error };
    updated = marked.updated;
    if (!marked.updated) {
      const again = await loadInvoice(row.id);
      if (again.row && isPaid(again.row) && !isSamePayment(again.row, { ...input, reference })) {
        return { ok: true, updated: false, receipt: "already_sent", duplicate: true };
      }
    }
  }

  await storePaymentFacts(row, input, reference, input.amountCents ?? null);

  // A duplicate payment already returned above, so a receipt on this row is for this payment.
  if (row.receipt_sent_at) return { ok: true, updated, receipt: "already_sent" };

  const email = customerEmail(row);
  if (!email) return { ok: true, updated, receipt: "skipped_no_email" };

  const claim = await claimReceipt(row.id, reference);
  // A database error is not "already sent". The webhook must retry, or the receipt never goes out.
  if (claim.error) return { ok: false, updated, receipt: "failed", error: "Couldn't save the receipt. Try again." };
  // No receipt column yet: only the call that actually flipped the invoice to paid sends,
  // so a retry (updated false) cannot send a second email.
  if (claim.columnMissing && !updated) return { ok: true, updated, receipt: "already_sent" };
  if (!claim.columnMissing && !claim.won) return { ok: true, updated, receipt: "already_sent" };

  const sent = await sendPaidReceipt({
    documentId: row.id,
    to: email,
    method: input.method,
    paidAt: row.paid_at ?? input.paidAt ?? (updated ? new Date().toISOString() : null),
    reference,
  });
  if (!sent.ok) {
    if (claim.won) await clearReceiptClaim(row.id, reference);
    return { ok: false, updated, receipt: "failed", error: "The receipt email didn't go out." };
  }
  return { ok: true, updated, receipt: "sent" };
}
