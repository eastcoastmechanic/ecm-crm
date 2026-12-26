"use client";

import { useActionState } from "react";
import { buttonSecondaryClass, errorClass, subTextClass } from "../../ui";
import { setInvoiceRemindersPaused, type FormState } from "./actions";

export default function PauseRemindersForm({ id, paused, paid }: { id: string; paused: boolean; paid: boolean }) {
  const [state, save, saving] = useActionState<FormState, FormData>(setInvoiceRemindersPaused, null);
  if (paid) {
    return <p className={subTextClass}>Paid. Past-due reminders are off.</p>;
  }
  return (
    <form action={save} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="paused" value={paused ? "off" : "on"} />
      <button type="submit" disabled={saving} className={`${buttonSecondaryClass} disabled:opacity-50`}>
        {saving ? "Saving…" : paused ? "Resume reminders" : "Pause reminders"}
      </button>
      <span className={subTextClass}>
        {paused ? "Past-due reminder emails are paused for this invoice." : "Past-due reminder emails are on."}
      </span>
      {state?.error && (
        <p role="alert" className={errorClass}>
          {state.error}
        </p>
      )}
    </form>
  );
}
