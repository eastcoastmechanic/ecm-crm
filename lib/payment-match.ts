// Match a Stripe or Square payment to one CRM invoice. An explicit document id
// is trusted and never falls through to a number. Anything else has to hit exactly
// one invoice. Two hits, or none, are not a guess.

export type DocRef = { id: string; doc_number: string | null };

export type PaymentMatch =
  | { status: "matched"; documentId: string }
  | { status: "unmatched" }
  | { status: "ambiguous" };

function norm(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

/**
 * @param documentId Metadata id. When this is set, a missing row is unmatched.
 *   The invoice number is not tried, so a wrong id cannot land on a different invoice.
 * @param documentById The invoice row for that id, or null when it is missing or not an invoice.
 * @param linkedDocument The invoice already stored against this Square invoice id.
 * @param orderDocumentId The invoice id on the Square order, when that order points at exactly one.
 * @param numbers Invoice number, payment reference, or a note that is the whole doc number.
 * @param documentsByNumber Invoices the caller loaded for those numbers.
 */
export function matchCrmInvoice(opts: {
  documentId?: string | null;
  documentById?: DocRef | null;
  linkedDocument?: DocRef | null;
  orderDocumentId?: string | null;
  numbers?: (string | null | undefined)[];
  documentsByNumber?: DocRef[];
}): PaymentMatch {
  const explicit = (opts.documentId ?? "").trim();
  if (explicit) {
    if (opts.documentById && opts.documentById.id === explicit) {
      return { status: "matched", documentId: explicit };
    }
    return { status: "unmatched" };
  }

  const ids = new Set<string>();
  if (opts.linkedDocument?.id) ids.add(opts.linkedDocument.id);
  if (opts.orderDocumentId) ids.add(opts.orderDocumentId);

  const wanted = new Set((opts.numbers ?? []).map(norm).filter((value) => value.length > 0));
  if (wanted.size > 0) {
    for (const doc of opts.documentsByNumber ?? []) {
      const number = norm(doc.doc_number);
      if (number && wanted.has(number)) ids.add(doc.id);
    }
  }

  if (ids.size === 1) {
    const documentId = [...ids][0];
    return { status: "matched", documentId };
  }
  if (ids.size > 1) return { status: "ambiguous" };
  return { status: "unmatched" };
}

/** A doc number safe to put in a PostgREST filter: letters, digits, and dashes only. */
export function safeDocNumber(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,40}$/.test(trimmed)) return null;
  return trimmed;
}
