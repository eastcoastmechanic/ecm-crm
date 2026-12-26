"use client";

import { useActionState, useState } from "react";
import { saveDayChecklist, type ChecklistState } from "./actions";
import type { ChecklistKind } from "@/lib/employee-day";

export type ChecklistQuestion = {
  id: string;
  kind: ChecklistKind;
  label: string;
  prompt: string;
  required: boolean;
  answer: string | null;
  done: boolean;
};

const empty: ChecklistState = {};

function isBox(kind: ChecklistKind) {
  return kind === "check" || kind === "photo";
}

export default function ChecklistForm({ token, items }: { token: string; items: ChecklistQuestion[] }) {
  const [state, action, pending] = useActionState(saveDayChecklist, empty);
  const [values, setValues] = useState<Record<string, { answer: string; done: boolean }>>(() =>
    Object.fromEntries(items.map((item) => [item.id, { answer: item.answer ?? "", done: item.done }]))
  );

  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="token" value={token} />
      {items.map((item) => {
        const value = values[item.id] ?? { answer: "", done: false };
        return (
          <label key={item.id} className="flex flex-col gap-2 rounded-xl border border-white/10 bg-white/5 p-4">
            <span className="text-base font-semibold text-white">
              {item.label}
              {item.required ? "" : " (optional)"}
            </span>
            <span className="text-sm leading-relaxed text-g100">{item.prompt}</span>
            {isBox(item.kind) ? (
              <span className="flex items-center gap-3 text-base text-white">
                <input
                  type="checkbox"
                  name={`done:${item.id}`}
                  checked={value.done}
                  onChange={(event) => setValues((prev) => ({ ...prev, [item.id]: { answer: event.target.checked ? "yes" : "", done: event.target.checked } }))}
                  className="h-6 w-6"
                />
                Done
              </span>
            ) : (
              <>
                <input type="hidden" name={`done:${item.id}`} value={value.answer.trim() ? "yes" : ""} />
                {item.kind === "number" ? (
                  <input
                    name={`answer:${item.id}`}
                    inputMode="decimal"
                    value={value.answer}
                    onChange={(event) => setValues((prev) => ({ ...prev, [item.id]: { answer: event.target.value, done: event.target.value.trim().length > 0 } }))}
                    className="min-h-12 rounded-lg border border-white/15 bg-navy px-3 text-base text-white"
                  />
                ) : (
                  <textarea
                    name={`answer:${item.id}`}
                    value={value.answer}
                    rows={item.kind === "signoff" ? 2 : 3}
                    placeholder={item.kind === "signoff" ? "Customer name" : ""}
                    onChange={(event) => setValues((prev) => ({ ...prev, [item.id]: { answer: event.target.value, done: event.target.value.trim().length > 0 } }))}
                    className="min-h-12 rounded-lg border border-white/15 bg-navy px-3 py-2 text-base text-white"
                  />
                )}
              </>
            )}
            {isBox(item.kind) && <input type="hidden" name={`answer:${item.id}`} value={value.done ? "yes" : ""} />}
          </label>
        );
      })}
      <button
        type="submit"
        disabled={pending}
        className="min-h-12 rounded-lg bg-gradient-to-br from-accent to-accent-2 px-4 text-sm font-bold uppercase tracking-wide text-white disabled:opacity-50"
      >
        {pending ? "Saving…" : "Save checklist"}
      </button>
      {state.error && <p className="text-sm text-accent">{state.error}</p>}
      {state.saved && <p className="text-sm text-white">Saved on the job.</p>}
    </form>
  );
}
