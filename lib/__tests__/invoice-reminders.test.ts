import { describe, expect, it } from "vitest";
import { invoiceReminderSkipReason } from "@/lib/invoice-reminders";

const open = {
  status: "sent",
  paid_at: null,
  reminders_paused: false,
  reminders_paused_at: null,
  customers: { name: "Pat", email: "pat@example.test", email_opt_out_at: null },
};

describe("invoice reminder skip", () => {
  it("sends for an open invoice that is not paused or opted out", () => {
    expect(invoiceReminderSkipReason(open)).toBeNull();
  });

  it("skips a paid invoice, including one whose status was left at sent", () => {
    expect(invoiceReminderSkipReason({ ...open, status: "paid" })).toBe("paid");
    expect(invoiceReminderSkipReason({ ...open, paid_at: "2026-12-01T15:00:00Z" })).toBe("paid");
  });

  it("skips when reminders are paused by the boolean or by a timestamp Billing set", () => {
    expect(invoiceReminderSkipReason({ ...open, reminders_paused: true })).toBe("paused");
    expect(invoiceReminderSkipReason({ ...open, reminders_paused_at: "2026-12-01T15:00:00Z" })).toBe("paused");
    expect(invoiceReminderSkipReason({ ...open, reminders_paused: false, reminders_paused_at: null })).toBeNull();
  });

  it("skips a customer who unsubscribed, including when the relation comes back as an array", () => {
    expect(
      invoiceReminderSkipReason({
        ...open,
        customers: { email: "pat@example.test", email_opt_out_at: "2026-11-01T00:00:00Z" },
      })
    ).toBe("opted_out");
    expect(
      invoiceReminderSkipReason({
        ...open,
        customers: [{ email: "pat@example.test", email_opt_out_at: "2026-11-01T00:00:00Z" }],
      })
    ).toBe("opted_out");
  });

  it("paid wins over paused and opted out", () => {
    expect(
      invoiceReminderSkipReason({
        ...open,
        status: "paid",
        reminders_paused: true,
        customers: { email_opt_out_at: "2026-11-01T00:00:00Z" },
      })
    ).toBe("paid");
  });
});
