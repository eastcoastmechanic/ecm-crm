import { NextResponse } from "next/server";
import Stripe from "stripe";
import { stripe } from "@/lib/stripe";
import { supabase } from "@/lib/supabase";
import { recordPayment } from "@/lib/record-payment";
import { matchCrmInvoice, safeDocNumber, type DocRef } from "@/lib/payment-match";
import { centsToMoney, notifyOwnerOfMoney } from "@/lib/notify-owner";
import { DEPOSIT_KIND, REPLACE_STRIPE_CUSTOMER } from "@/lib/invoice-checkout";
import { recordOnlineDeposit } from "@/lib/online-deposit";
import { formatEtDateTime } from "@/lib/tz";

type DocRow = {
  id?: string;
  doc_number: string | null;
  total?: number | string | null;
  status?: string | null;
  stripe_payment_intent_id?: string | null;
  payment_source?: string | null;
  customers?: { name: string | null } | { name: string | null }[] | null;
};

function customerName(doc: DocRow | null | undefined) {
  const c = Array.isArray(doc?.customers) ? doc?.customers[0] : doc?.customers;
  return c?.name ?? null;
}

/** "INV-1042, Pat Smith" style label; falls back to whatever is known. */
function docLabel(doc: DocRow | null | undefined, fallbackId?: string) {
  return [doc?.doc_number ?? fallbackId ?? null, customerName(doc)].filter(Boolean).join(", ");
}

function idOf(ref: string | { id: string } | null | undefined) {
  if (!ref) return null;
  return typeof ref === "string" ? ref : ref.id;
}

export async function POST(request: Request) {
  const body = await request.text();
  const signature = request.headers.get("stripe-signature");
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!signature || !webhookSecret) {
    return NextResponse.json({ error: "Missing webhook signature or secret" }, { status: 400 });
  }

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, signature, webhookSecret);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid signature";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const type = event.type as string;
  if (type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded") {
    const failed = await handleCheckoutPaid(event.data.object as Stripe.Checkout.Session);
    if (failed) return NextResponse.json({ error: failed }, { status: 500 });
  } else if (type === "invoice.paid" || type === "invoice.payment_succeeded") {
    const failed = await handleInvoicePaid(event.data.object as HostedInvoice);
    if (failed) return NextResponse.json({ error: failed }, { status: 500 });
  } else if (type === "payment_intent.succeeded") {
    const failed = await handlePaymentIntentSucceeded(event.data.object as HostedIntent);
    if (failed) return NextResponse.json({ error: failed }, { status: 500 });
  } else if (event.type === "charge.refunded") {
    await handleRefund(event.data.object as Stripe.Charge);
  } else if (event.type === "charge.dispute.created") {
    await handleDispute(event.data.object as Stripe.Dispute);
  }

  // Every other event type, and every alert above, answers 200 so Stripe does
  // not retry forever.
  return NextResponse.json({ received: true });
}

/** Returns an error message when Stripe should retry, otherwise null. */
async function handleCheckoutPaid(session: Stripe.Checkout.Session): Promise<string | null> {
  const documentId = session.metadata?.document_id;
  const customerId = session.metadata?.customer_id;
  const paymentIntentId = idOf(session.payment_intent as string | { id: string } | null);

  // A contract deposit is recorded on the contract, never marks it paid.
  if (session.metadata?.kind === DEPOSIT_KIND) {
    if (documentId && session.payment_status === "paid") {
      const result = await recordOnlineDeposit({
        documentId,
        paymentIntentId,
        paidCents: session.amount_total ?? 0,
        sessionId: session.id,
      });
      if (result.status === "error") return result.error;
    }
    return saveStripeCustomer(session, customerId);
  }

  // Only money actually received marks an invoice paid. Delayed-payment
  // sessions complete unpaid and arrive again as async_payment_succeeded.
  if (documentId && session.payment_status === "paid") {
    const { data: doc, error: docError } = await supabase
      .from("documents")
      .select("doc_number, total, customers(name)")
      .eq("id", documentId)
      .single();

    if (docError) return docError.message;

    const paidCents = session.amount_total ?? 0;
    const expectedCents = Math.round(Number(doc?.total ?? 0) * 100);
    if (Math.abs(paidCents - expectedCents) > 1) {
      // Money was taken but does not match the invoice (edited after the
      // link went out, or a partial amount). Do not mark it paid; a human
      // reconciles. Respond 200 so Stripe does not retry forever.
      console.error(
        `[stripe-webhook] amount mismatch for document ${documentId}: paid ${paidCents}c, invoice ${expectedCents}c (session ${session.id})`
      );
      await notifyOwnerOfMoney({
        title: `Stripe payment does not match the invoice (${docLabel(doc as DocRow, documentId)})`,
        body: `The customer paid ${centsToMoney(paidCents)} but the invoice is ${centsToMoney(expectedCents)}. The invoice was NOT marked paid. Check it in the CRM and in Stripe (payment ${paymentIntentId ?? session.id}).`,
        path: `/documents/${documentId}`,
      });
    } else {
      const result = await recordPayment({
        documentId,
        method: "stripe",
        stripePaymentIntentId: paymentIntentId,
        reference: paymentIntentId,
        amountCents: paidCents,
      });
      if (result.mismatch) {
        await notifyOwnerOfMoney({
          title: `Stripe payment does not match the invoice (${docLabel(doc as DocRow, documentId)})`,
          body: `The customer paid ${centsToMoney(paidCents)} but the invoice total changed before it was recorded. The invoice was NOT marked paid. Check it in the CRM and in Stripe (payment ${paymentIntentId ?? session.id}).`,
          path: `/documents/${documentId}`,
        });
        return null;
      }
      if (result.error) return result.error;
      if (!result.updated) await checkSecondPayment(documentId, paymentIntentId, paidCents);
    }
  }

  return saveStripeCustomer(session, customerId);
}

/**
 * recordPayment changed nothing, so the document was already paid. A replay
 * of the same payment is fine. A different payment (or one on a document paid
 * by cash, check, Rho or Square) means the customer may have paid twice.
 */
const PAID_BY: Record<string, string> = {
  stripe: "an earlier Stripe payment",
  square: "Square",
  manual: "hand in the CRM",
  cash_check: "cash or check",
  check: "check",
  rho: "Rho",
};

type HostedInvoice = {
  id?: string;
  number?: string | null;
  metadata?: Stripe.Metadata | null;
  amount_paid?: number | null;
  payment_intent?: string | { id: string } | null;
  status_transitions?: { paid_at?: number | null } | null;
};

type HostedIntent = {
  id: string;
  amount?: number | null;
  amount_received?: number | null;
  created?: number | null;
  metadata?: Stripe.Metadata | null;
  invoice?: string | { id: string } | null;
};

/** Keep a reported 0. Only a missing amount becomes null, and that must not mark an invoice paid. */
function reportedCents(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Stripe says an invoice was paid outside the CRM checkout button. Match it, then record it. */
async function handleInvoicePaid(invoice: HostedInvoice): Promise<string | null> {
  const paymentIntentId = idOf(invoice.payment_intent);
  const paidAt = invoice.status_transitions?.paid_at
    ? new Date(invoice.status_transitions.paid_at * 1000).toISOString()
    : null;
  return recordMatchedStripePayment({
    documentId: invoice.metadata?.document_id ?? invoice.metadata?.crm_document_id ?? null,
    number: invoice.number ?? null,
    amountCents: reportedCents(invoice.amount_paid),
    paymentIntentId,
    paidAt,
    reference: paymentIntentId ?? (invoice.id ? `stripe-invoice:${invoice.id}` : null),
    stripeId: invoice.id ?? paymentIntentId ?? "unknown",
  });
}

/**
 * payment_intent.succeeded covers a hosted-invoice payment and a retry of the
 * CRM checkout payment. Deposits and plan renewals are not invoices. The same
 * payment intent id makes a second event a replay, not a second receipt.
 */
async function handlePaymentIntentSucceeded(intent: HostedIntent): Promise<string | null> {
  if (intent.metadata?.kind === DEPOSIT_KIND) return null;
  if (intent.metadata?.service_contract_id && !intent.metadata.document_id) return null;
  const amountCents = reportedCents(intent.amount_received ?? intent.amount);
  const paidAt = intent.created ? new Date(intent.created * 1000).toISOString() : null;
  if (intent.metadata?.document_id) {
    return recordMatchedStripePayment({
      documentId: intent.metadata.document_id,
      number: null,
      amountCents,
      paymentIntentId: intent.id,
      paidAt,
      reference: intent.id,
      stripeId: intent.id,
    });
  }
  const invoiceId = idOf(intent.invoice);
  if (!invoiceId) return null;
  try {
    const invoice = await stripe.invoices.retrieve(invoiceId);
    return handleInvoicePaid(invoice as HostedInvoice);
  } catch (err) {
    return err instanceof Error ? err.message : "Could not read the Stripe invoice";
  }
}

async function findStripeInvoice(opts: { documentId?: string | null; number?: string | null }) {
  const explicit = opts.documentId?.trim() || null;
  if (explicit) {
    const { data, error } = await supabase
      .from("documents")
      .select("id, doc_number, type")
      .eq("id", explicit)
      .maybeSingle();
    if (error) return { error: error.message as string };
    const row = data as (DocRef & { type?: string | null }) | null;
    const documentById = row?.type === "invoice" ? { id: row.id, doc_number: row.doc_number } : null;
    return { match: matchCrmInvoice({ documentId: explicit, documentById }) };
  }

  const number = safeDocNumber(opts.number);
  let documentsByNumber: DocRef[] = [];
  if (number) {
    const { data, error } = await supabase
      .from("documents")
      .select("id, doc_number")
      .eq("type", "invoice")
      .ilike("doc_number", number);
    if (error) return { error: error.message as string };
    documentsByNumber = (data ?? []) as DocRef[];
  }
  return { match: matchCrmInvoice({ numbers: [opts.number], documentsByNumber }) };
}

async function recordMatchedStripePayment(opts: {
  documentId: string | null;
  number: string | null;
  amountCents: number | null;
  paymentIntentId: string | null;
  paidAt: string | null;
  reference: string | null;
  stripeId: string;
}): Promise<string | null> {
  const found = await findStripeInvoice({ documentId: opts.documentId, number: opts.number });
  if ("error" in found && found.error) return found.error;
  const match = found.match;
  if (!match || match.status !== "matched") {
    const why = match?.status === "ambiguous" ? "matches more than one CRM invoice" : "could not be matched to a CRM invoice";
    await notifyOwnerOfMoney({
      title: `Stripe payment ${why}`,
      body: `Stripe ${opts.stripeId}${opts.number ? ` (invoice number ${opts.number})` : ""} for ${centsToMoney(opts.amountCents)} ${why}. Nothing was marked paid. Match it in the CRM with Record payment if it belongs on an invoice.`,
    });
    return null;
  }

  // A hosted invoice event with no amount, or amount 0, must not skip the check.
  // 0 is passed through so it is compared with the invoice total. A missing amount stops here.
  if (opts.amountCents == null) {
    await notifyOwnerOfMoney({
      title: "Stripe payment had no amount",
      body: `Stripe ${opts.stripeId}${opts.number ? ` (invoice number ${opts.number})` : ""} matched a CRM invoice but reported no amount. The invoice was NOT marked paid.`,
      path: `/documents/${match.documentId}`,
    });
    return null;
  }

  const result = await recordPayment({
    documentId: match.documentId,
    method: "stripe",
    amountCents: opts.amountCents,
    paidAt: opts.paidAt,
    reference: opts.reference,
    stripePaymentIntentId: opts.paymentIntentId,
  });
  if (result.mismatch) {
    await notifyOwnerOfMoney({
      title: "Stripe payment does not match the invoice",
      body: `Stripe took ${centsToMoney(opts.amountCents)} (${opts.stripeId}) but it does not match the invoice total. The invoice was NOT marked paid.`,
      path: `/documents/${match.documentId}`,
    });
    return null;
  }
  if (result.duplicate) {
    await checkSecondPayment(match.documentId, opts.paymentIntentId, opts.amountCents ?? 0);
    return null;
  }
  if (result.error) return result.error;
  return null;
}

async function checkSecondPayment(documentId: string, paymentIntentId: string | null, paidCents: number) {
  const { data: doc, error } = await supabase
    .from("documents")
    .select("doc_number, status, stripe_payment_intent_id, payment_source, customers(name)")
    .eq("id", documentId)
    .single();

  if (error) {
    // Better a false alarm than a missed double charge.
    console.error(`[stripe-webhook] could not re-read paid document ${documentId}: ${error.message}`);
  } else if (doc?.status !== "paid" || (paymentIntentId && doc.stripe_payment_intent_id === paymentIntentId)) {
    return;
  }

  const row = (doc ?? null) as DocRow | null;
  const before = row?.stripe_payment_intent_id
    ? `Stripe payment ${row.stripe_payment_intent_id}`
    : (PAID_BY[row?.payment_source ?? ""] ?? "an earlier payment");
  await notifyOwnerOfMoney({
    title: `Possible double payment, refund one (${docLabel(row, documentId)})`,
    body: `Stripe just took ${centsToMoney(paidCents)} (payment ${paymentIntentId ?? "unknown"}) for an invoice that was already marked paid by ${before}. Check both in Stripe and refund the extra one.`,
    path: `/documents/${documentId}`,
  });
}

/**
 * Keeps the Stripe customer that checkout used, so a saved card can be reused
 * for plan renewals. Never overwrites an existing id: plan renewals charge the
 * card saved on that customer (service_contracts.stripe_payment_method_id), and
 * swapping it would orphan that card. The one exception is a stored customer
 * that no longer exists in Stripe (lib/invoice-checkout.ts flags it); then the
 * old customer's saved card is cleared too, since it went with it.
 */
async function saveStripeCustomer(session: Stripe.Checkout.Session, customerId: string | undefined) {
  const stripeCustomerId = idOf(session.customer as string | { id: string } | null);
  if (!customerId || !stripeCustomerId) return null;

  const deadId = session.metadata?.[REPLACE_STRIPE_CUSTOMER];
  const base = supabase.from("customers").update({ stripe_customer_id: stripeCustomerId }).eq("id", customerId);
  // When replacing, also match a row already holding the new id: that is a
  // Stripe retry after the card cleanup below failed, and it must run again.
  // (Clearing is safe to repeat; renewals fall back to the customer's cards.)
  const { data, error } = await (
    deadId ? base.in("stripe_customer_id", [deadId, stripeCustomerId]) : base.is("stripe_customer_id", null)
  ).select("id");
  if (error) return `Could not save the Stripe customer: ${error.message}`;

  if (deadId && data && data.length > 0) {
    const { error: pmError } = await supabase
      .from("service_contracts")
      .update({ stripe_payment_method_id: null })
      .eq("customer_id", customerId)
      .not("stripe_payment_method_id", "is", null);
    if (pmError) return `Could not clear the old saved card: ${pmError.message}`;
  }
  return null;
}

/** Finds the CRM document (or plan) a Stripe payment belongs to, for alerts. Never throws. */
async function findPaymentTarget(paymentIntentId: string | null): Promise<{ label: string; path?: string; deposit?: boolean }> {
  if (!paymentIntentId) return { label: "no payment id" };
  try {
    const { data: rows } = await supabase
      .from("documents")
      .select("id, doc_number, customers(name)")
      .eq("stripe_payment_intent_id", paymentIntentId)
      .limit(1);
    const doc = rows?.[0] as DocRow | undefined;
    if (doc?.id) return { label: docLabel(doc, doc.id), path: `/documents/${doc.id}` };

    // Not linked yet (or not an invoice payment): the payment's own metadata
    // says what it was for.
    const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
    const documentId = intent.metadata?.document_id;
    if (documentId) {
      const { data: byId } = await supabase
        .from("documents")
        .select("id, doc_number, customers(name)")
        .eq("id", documentId)
        .maybeSingle();
      const deposit = intent.metadata?.kind === DEPOSIT_KIND;
      return { label: `${deposit ? "deposit on " : ""}${docLabel(byId as DocRow | null, documentId)}`, path: `/documents/${documentId}`, deposit };
    }
    if (intent.metadata?.service_contract_id) return { label: "plan renewal charge" };
    return { label: intent.description || `payment ${paymentIntentId}` };
  } catch (err) {
    console.error(
      `[stripe-webhook] could not look up payment ${paymentIntentId}:`,
      err instanceof Error ? err.message : err
    );
    return { label: `payment ${paymentIntentId}` };
  }
}

async function handleRefund(charge: Stripe.Charge) {
  const target = await findPaymentTarget(idOf(charge.payment_intent as string | { id: string } | null));
  const full = charge.amount_refunded >= charge.amount;
  await notifyOwnerOfMoney({
    title: `Stripe refund: ${centsToMoney(charge.amount_refunded)} (${target.label})`,
    body: `${full ? "Full refund" : "Partial refund"}: ${centsToMoney(charge.amount_refunded)} refunded so far of ${centsToMoney(charge.amount)}. ${target.deposit ? "The CRM did not change the recorded deposit. Update it on the contract by hand if needed." : "The CRM did not change the invoice. Update it by hand if needed."}`,
    path: target.path,
  });
}

async function handleDispute(dispute: Stripe.Dispute) {
  const target = await findPaymentTarget(idOf(dispute.payment_intent as string | { id: string } | null));
  const dueBy = dispute.evidence_details?.due_by
    ? ` Respond in the Stripe dashboard by ${formatEtDateTime(new Date(dispute.evidence_details.due_by * 1000))} ET.`
    : " Respond in the Stripe dashboard.";
  await notifyOwnerOfMoney({
    title: `Card dispute opened: ${centsToMoney(dispute.amount)} (${target.label})`,
    body: `The customer's bank opened a dispute (reason: ${dispute.reason.replace(/_/g, " ")}). Stripe has pulled the money back while it is open.${dueBy} ${target.deposit ? "The CRM did not change the recorded deposit." : "The CRM did not change the invoice."}`,
    path: target.path,
  });
}
