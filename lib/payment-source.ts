// How an invoice was paid. The check constraint lives in db/migrations/0090.
// 'cash_check' stayed from 0043; 'check' and 'rho' are the ones the office records by hand.

export const PAYMENT_SOURCES = ["stripe", "square", "manual", "cash_check", "check", "rho"] as const;

export type PaymentSource = (typeof PAYMENT_SOURCES)[number];

export function isPaymentSource(value: string): value is PaymentSource {
  return (PAYMENT_SOURCES as readonly string[]).includes(value);
}

/** Short label for a receipt, a timeline line, or an owner alert. */
export function paymentMethodLabel(source: PaymentSource): string {
  switch (source) {
    case "stripe":
      return "card (Stripe)";
    case "square":
      return "Square";
    case "manual":
      return "recorded in the office";
    case "cash_check":
      return "cash";
    case "check":
      return "check";
    case "rho":
      return "Rho";
    default: {
      const neverSource: never = source;
      return neverSource;
    }
  }
}
