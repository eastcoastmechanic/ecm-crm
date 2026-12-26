"use client";

import { startTransition, useActionState } from "react";
import { buttonClass, errorClass, inputClass, subTextClass } from "../../ui";
import { recordInvoicePayment, sendInvoiceReceipt, type FormState } from "./actions";

export default function RecordPaymentForm({
  id,
  total,
  todayKey,
  paid,
  receiptSent,
}: {
  id: string;
  total: number | null;
  todayKey: string;
  paid: boolean;
  receiptSent: boolean;
}) {
  const [state, save, saving] = useActionState<FormState, FormData>(paid ? sendInvoiceReceipt : recordInvoicePayment, null);
  if (paid && receiptSent) return null;
  if (paid) {
    return (
      <form
        action={save}
        className="rounded-xl border border-white/8 bg-white/3 p-4"
      >
        <input type="hidden" name="id" value={id} />
        <div className="text-xs font-bold uppercase tracking-wide text-g300">Receipt</div>
        <p className={`mt-1 ${subTextClass}`}>The payment is recorded. The PAID receipt has not been emailed yet.</p>
        <button type="submit" disabled={saving} className={`${buttonClass} mt-3 disabled:opacity-50`}>
          {saving ? "Sending…" : "Email receipt"}
        </button>
        {state?.error && (
          <p role="alert" className={`mt-2 ${errorClass}`}>
            {state.error}
          </p>
        )}
      </form>
    );
  }

  return (
    <div className="rounded-xl border border-white/8 bg-white/3 p-4">
      <div className="text-xs font-bold uppercase tracking-wide text-g300">Record payment</div>
      <p className={`mt-1 ${subTextClass}`}>Check, Rho, or cash. This marks the invoice paid, stops past-due reminders, and emails a receipt.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          startTransition(() => save(data));
        }}
        className="mt-3 flex flex-wrap items-end gap-2"
      >
        <input type="hidden" name="id" value={id} />
        <label className="flex flex-col gap-1 text-[10px] font-bold uppercase tracking-wide text-g300">
          Amount
          <input
            name="amount"
            inputMode="decimal"
            defaultValue={total ?? ""}
            className={`${inputClass} w-28`}
          />
        </label>
        <label className="flex flex-col gap-1 text-[10px] font-bold uppercase tracking-wide text-g300">
          Method
          <select name="method" defaultValue="check" className={`${inputClass} w-32`}>
            <option value="check">Check</option>
            <option value="rho">Rho</option>
            <option value="cash_check">Cash</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[10px] font-bold uppercase tracking-wide text-g300">
          Date
          <input name="paid_on" type="date" defaultValue={todayKey} className={`${inputClass} w-40`} />
        </label>
        <label className="flex flex-col gap-1 text-[10px] font-bold uppercase tracking-wide text-g300">
          Reference
          <input name="reference" placeholder="Check or Rho #" className={`${inputClass} w-40`} />
        </label>
        <button type="submit" disabled={saving} className={`${buttonClass} disabled:opacity-50`}>
          {saving ? "Saving…" : "Record payment"}
        </button>
      </form>
      {state?.error && (
        <p role="alert" className={`mt-2 ${errorClass}`}>
          {state.error}
        </p>
      )}
      {state?.saved && <p className="mt-2 text-sm text-green">Payment recorded. The receipt was emailed.</p>}
    </div>
  );
}
