// The PAID receipt email. Sent once from recordPayment, for every way an invoice
// gets paid. Branded the same as the invoice email, with the method, date and reference.

import { EMAIL_LOGO_URL } from "@/lib/brand";
import { getDocumentForPdf } from "@/lib/documents";
import { invoiceEmailHtml, invoiceEmailSubject, invoiceEmailText } from "@/lib/invoice-email";
import { paymentMethodLabel, type PaymentSource } from "@/lib/payment-source";
import { renderDocumentPdf } from "@/lib/pdf";
import { resend, RESEND_FROM_EMAIL, RESEND_REPLY_TO } from "@/lib/resend";
import { formatEtDate } from "@/lib/tz";

const longDate = { year: "numeric", month: "long", day: "numeric" } as const;

export async function sendPaidReceipt(opts: {
  documentId: string;
  to: string;
  method: PaymentSource;
  paidAt: string | null;
  reference: string | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const loaded = await getDocumentForPdf(opts.documentId);
  if (loaded.error || !loaded.data?.invoice) {
    return { ok: false, error: loaded.error ?? "Couldn't load this invoice for the receipt." };
  }

  const extras = loaded.data.invoice;
  const view = { ...extras.view, paid: true, balanceDueCents: 0 };
  const paidAt = opts.paidAt ?? extras.paidAt;
  const emailInput = {
    customerName: loaded.data.customer_name,
    docNumber: loaded.data.doc_number,
    serviceAddress: loaded.data.property_address,
    view,
    dueDate: extras.dueDate,
    todayKey: extras.todayKey,
    checkoutUrl: null,
    portalUrl: extras.portalUrl,
    logoUrl: EMAIL_LOGO_URL,
    receipt: {
      methodLabel: paymentMethodLabel(opts.method),
      paidOn: paidAt ? formatEtDate(paidAt, longDate) : null,
      reference: opts.reference,
    },
  };

  let pdf: Buffer | null = null;
  try {
    pdf = await renderDocumentPdf({ ...loaded.data, invoice: { ...extras, view, paidAt } });
  } catch (err) {
    console.error(
      `[payment-receipt] PDF failed for ${opts.documentId}:`,
      err instanceof Error ? err.message : err
    );
  }

  const { error } = await resend.emails.send({
    from: `East Coast Mechanical <${RESEND_FROM_EMAIL}>`,
    replyTo: RESEND_REPLY_TO,
    to: opts.to,
    subject: invoiceEmailSubject(emailInput),
    text: invoiceEmailText(emailInput),
    html: invoiceEmailHtml(emailInput),
    ...(pdf ? { attachments: [{ filename: `${loaded.data.doc_number ?? "Invoice"}.pdf`, content: pdf }] } : {}),
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}
