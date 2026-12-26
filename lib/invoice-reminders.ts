// Which overdue invoices still get a past-due email. Paid, paused, and opted-out
// invoices are skipped. The cron in app/api/cron/email-reminders/route.ts uses this
// so a status that was never flipped to paid (a Rho payment, a paused flag Billing
// set) cannot keep mailing "invoice is past due".

export type InvoiceReminderSkip = "paid" | "paused" | "opted_out";

type CustomerContact = {
  name?: string | null;
  email?: string | null;
  email_opt_out_at?: string | null;
};

export type InvoiceReminderCandidate = {
  status?: string | null;
  paid_at?: string | null;
  /** Boolean pause. Billing may already have set this; the office toggle sets it too. */
  reminders_paused?: boolean | null;
  /** Timestamp pause. Honored on its own so an older flag still stops the email. */
  reminders_paused_at?: string | null;
  customers?: CustomerContact | CustomerContact[] | null;
};

function customerOf(row: InvoiceReminderCandidate): CustomerContact | null {
  const customers = row.customers;
  if (!customers) return null;
  if (Array.isArray(customers)) return customers[0] ?? null;
  return customers;
}

/**
 * Why this invoice must not get a past-due reminder, or null when the email may go.
 * Paid wins over the other reasons. A missing email is not a reason here: the caller
 * already skips a customer with no address, and that is not an opt-out.
 */
export function invoiceReminderSkipReason(row: InvoiceReminderCandidate): InvoiceReminderSkip | null {
  if (row.status === "paid" || row.paid_at) return "paid";
  if (row.reminders_paused === true || !!row.reminders_paused_at) return "paused";
  if (customerOf(row)?.email_opt_out_at) return "opted_out";
  return null;
}
