"use client";

import { useActionState, useState } from "react";
import { saveProcedure, type DayFormState } from "../actions";
import { buttonClass, errorClass, inputClass } from "../../ui";

const empty: DayFormState = {};

export default function NewProcedure() {
  const [state, action, pending] = useActionState(saveProcedure, empty);
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [steps, setSteps] = useState("");
  const [items, setItems] = useState("check | yes | Done | Is the work on this job finished?\nphoto | yes | Photos | List the photos you took, including the data plate.\nsignoff | yes | Customer sign-off | Customer name for sign-off.");

  return (
    <form action={action} className="flex flex-col gap-3 rounded-xl border border-dashed border-white/15 p-4">
      <h2 className="font-display text-lg font-bold">New procedure</h2>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Short id (letters and dashes)
        <input name="slug" value={slug} onChange={(event) => setSlug(event.target.value)} className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Name
        <input name="name" value={name} onChange={(event) => setName(event.target.value)} className={inputClass} />
      </label>
      <input type="hidden" name="position" value="80" />
      <input type="hidden" name="job_types" value="" />
      <label className="flex flex-col gap-1 text-xs text-g300">
        Keywords
        <input name="keywords" className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Steps
        <textarea name="steps" value={steps} onChange={(event) => setSteps(event.target.value)} rows={5} className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Questions
        <textarea name="items" value={items} onChange={(event) => setItems(event.target.value)} rows={5} className={inputClass} />
      </label>
      <button type="submit" disabled={pending} className={`${buttonClass} w-fit disabled:opacity-50`}>
        {pending ? "Saving…" : "Add procedure"}
      </button>
      {state.error && <p className={errorClass}>{state.error}</p>}
      {state.saved && <p className="text-xs text-g300">Added.</p>}
    </form>
  );
}
