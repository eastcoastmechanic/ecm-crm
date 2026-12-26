// Square webhook events for a paid invoice or a completed payment. Matched to one
// CRM invoice by Square invoice id, order, or an exact doc number. No match alerts
// the owner. Recording goes through recordPayment, so a retry does not email twice.

import { matchCrmInvoice, safeDocNumber, type DocRef, type PaymentMatch } from "@/lib/payment-match";
import { centsToMoney, notifyOwnerOfMoney } from "@/lib/notify-owner";
import { recordPayment } from "@/lib/record-payment";
import { supabase } from "@/lib/supabase";

type SquareMoney = { amount?: number };

export type SquareWebhookInvoice = {
  id?: string;
  status?: string;
  invoice_number?: string | null;
  order_id?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
  payment_requests?: Array<{
    computed_amount_money?: SquareMoney;
    total_completed_amount_money?: SquareMoney;
    tenders?: Array<{ payment_id?: string }>;
  }>;
};

export type SquareWebhookPayment = {
  id?: string;
  status?: string;
  order_id?: string | null;
  note?: string | null;
  reference_id?: string | null;
  created_at?: string | null;
  amount_money?: SquareMoney;
  total_money?: SquareMoney;
};

export type SquareWebhookEvent = {
  type?: string;
  data?: {
    id?: string;
    object?: {
      invoice?: SquareWebhookInvoice;
      payment?: SquareWebhookPayment;
    };
  };
};

type Lookup = { match: PaymentMatch; squareInvoiceId: string | null } | { error: string };

function paymentIdFromInvoice(invoice: SquareWebhookInvoice): string | null {
  const requests = invoice.payment_requests ?? [];
  for (let i = requests.length - 1; i >= 0; i--) {
    const tenders = requests[i]?.tenders ?? [];
    for (let j = tenders.length - 1; j >= 0; j--) {
      if (tenders[j]?.payment_id) return tenders[j].payment_id ?? null;
    }
  }
  return null;
}

function invoiceAmountCents(invoice: SquareWebhookInvoice): number | null {
  const requests = invoice.payment_requests ?? [];
  const paid = requests.reduce((sum, req) => sum + (req.total_completed_amount_money?.amount ?? 0), 0);
  if (paid > 0) return paid;
  const total = requests.reduce((sum, req) => sum + (req.computed_amount_money?.amount ?? 0), 0);
  return total > 0 ? total : null;
}

async function lookup(opts: {
  squareInvoiceId?: string | null;
  orderId?: string | null;
  numbers: (string | null | undefined)[];
}): Promise<Lookup> {
  let linkedDocument: DocRef | null = null;
  if (opts.squareInvoiceId) {
    const { data, error } = await supabase
      .from("documents")
      .select("id, doc_number, type")
      .eq("square_invoice_id", opts.squareInvoiceId)
      .maybeSingle();
    if (error) return { error: error.message };
    const row = data as (DocRef & { type?: string | null }) | null;
    if (row?.type === "invoice") linkedDocument = { id: row.id, doc_number: row.doc_number };
  }

  let orderDocumentId: string | null = null;
  let orderInvoiceId: string | null = null;
  if (opts.orderId) {
    const { data, error } = await supabase
      .from("square_invoices")
      .select("document_id, square_invoice_id")
      .eq("square_order_id", opts.orderId)
      .limit(5);
    if (error) return { error: error.message };
    const rows = data ?? [];
    const ids = [...new Set(rows.map((row) => row.document_id).filter((id): id is string => !!id))];
    if (ids.length > 1) return { match: { status: "ambiguous" }, squareInvoiceId: null };
    orderDocumentId = ids[0] ?? null;
    const invoiceIds = [...new Set(rows.map((row) => row.square_invoice_id).filter((id): id is string => !!id))];
    orderInvoiceId = invoiceIds.length === 1 ? invoiceIds[0] : null;
  }

  const keys = [...new Set(opts.numbers.map((value) => safeDocNumber(value)).filter((value): value is string => !!value))];
  let documentsByNumber: DocRef[] = [];
  if (keys.length > 0) {
    const { data, error } = await supabase
      .from("documents")
      .select("id, doc_number")
      .eq("type", "invoice")
      .or(keys.map((key) => `doc_number.ilike.${key}`).join(","));
    if (error) return { error: error.message };
    documentsByNumber = (data ?? []) as DocRef[];
  }

  return {
    match: matchCrmInvoice({
      linkedDocument,
      orderDocumentId,
      numbers: opts.numbers,
      documentsByNumber,
    }),
    squareInvoiceId: opts.squareInvoiceId ?? orderInvoiceId,
  };
}

async function recordOrAlert(opts: {
  lookup: Lookup;
  amountCents: number | null;
  paidAt: string | null;
  reference: string | null;
  detail: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  if ("error" in opts.lookup) return { ok: false, error: opts.lookup.error };
  const match = opts.lookup.match;
  if (match.status !== "matched") {
    const why = match.status === "ambiguous" ? "matches more than one CRM invoice" : "could not be matched to a CRM invoice";
    await notifyOwnerOfMoney({
      title: `Square payment ${why}`,
      body: `${opts.detail} for ${centsToMoney(opts.amountCents)} ${why}. Nothing was marked paid. Record it on the invoice if it belongs there.`,
    });
    return { ok: true };
  }

  const result = await recordPayment({
    documentId: match.documentId,
    method: "square",
    amountCents: opts.amountCents,
    paidAt: opts.paidAt,
    reference: opts.reference,
    squareInvoiceId: opts.lookup.squareInvoiceId,
  });
  if (result.mismatch) {
    await notifyOwnerOfMoney({
      title: "Square payment does not match the invoice",
      body: `${opts.detail} for ${centsToMoney(opts.amountCents)} does not match the invoice total. The invoice was NOT marked paid.`,
      path: `/documents/${match.documentId}`,
    });
    return { ok: true };
  }
  if (result.duplicate) {
    await notifyOwnerOfMoney({
      title: "Possible double payment from Square",
      body: `${opts.detail} landed on an invoice that is already paid. The CRM did not email another receipt. Check Square and refund the extra payment if the customer paid twice.`,
      path: `/documents/${match.documentId}`,
    });
    return { ok: true };
  }
  if (result.error) return { ok: false, error: result.error };
  return { ok: true };
}

/** Process one verified Square event. A database or receipt failure asks Square to retry. */
export async function processSquareEvent(event: SquareWebhookEvent): Promise<{ ok: true } | { ok: false; error: string }> {
  const type = event.type ?? "";
  const invoice = event.data?.object?.invoice;
  const payment = event.data?.object?.payment;

  if ((type === "invoice.payment_made" || type === "invoice.updated") && invoice?.id) {
    if (invoice.status !== "PAID") return { ok: true };
    const paymentId = paymentIdFromInvoice(invoice);
    return recordOrAlert({
      lookup: await lookup({
        squareInvoiceId: invoice.id,
        orderId: invoice.order_id,
        numbers: [invoice.invoice_number],
      }),
      amountCents: invoiceAmountCents(invoice),
      paidAt: invoice.updated_at ?? invoice.created_at ?? null,
      reference: paymentId ?? `square-invoice:${invoice.id}`,
      detail: `Square invoice ${invoice.invoice_number ?? invoice.id}`,
    });
  }

  if ((type === "payment.updated" || type === "payment.created") && payment?.id) {
    if (payment.status !== "COMPLETED") return { ok: true };
    const amount = payment.total_money?.amount ?? payment.amount_money?.amount ?? null;
    return recordOrAlert({
      lookup: await lookup({
        orderId: payment.order_id,
        numbers: [payment.reference_id, payment.note],
      }),
      amountCents: amount != null && amount > 0 ? amount : null,
      paidAt: payment.created_at ?? null,
      reference: payment.id,
      detail: `Square payment ${payment.id}`,
    });
  }

  return { ok: true };
}
