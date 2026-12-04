"use client";

import { useActionState, useState } from "react";
import { saveProcedure, type DayFormState } from "../actions";
import { formatTemplateItems, type DayTemplate } from "@/lib/employee-day";
import { buttonClass, errorClass, inputClass } from "../../ui";

const empty: DayFormState = {};

export default function TemplateForm({ template }: { template: DayTemplate }) {
  const [state, action, pending] = useActionState(saveProcedure, empty);
  const [name, setName] = useState(template.name);
  const [jobTypes, setJobTypes] = useState(template.jobTypes.join(", "));
  const [keywords, setKeywords] = useState(template.keywords.join(", "));
  const [steps, setSteps] = useState(template.steps.join("\n"));
  const [items, setItems] = useState(formatTemplateItems(template.items));

  return (
    <form action={action} className="flex flex-col gap-3 rounded-xl border border-white/8 bg-white/3 p-4">
      <input type="hidden" name="slug" value={template.slug} />
      <input type="hidden" name="position" value={String(template.position)} />
      <label className="flex flex-col gap-1 text-xs text-g300">
        Name
        <input name="name" value={name} onChange={(event) => setName(event.target.value)} className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Job types (install, service, repair, maintenance, warranty)
        <input name="job_types" value={jobTypes} onChange={(event) => setJobTypes(event.target.value)} className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Keywords, comma separated. A keyword match beats the job type.
        <input name="keywords" value={keywords} onChange={(event) => setKeywords(event.target.value)} className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Steps, one per line
        <textarea name="steps" value={steps} onChange={(event) => setSteps(event.target.value)} rows={8} className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Questions, one per line: kind | yes/no | label | question. Kind is check, text, number, photo, or signoff.
        <textarea name="items" value={items} onChange={(event) => setItems(event.target.value)} rows={8} className={inputClass} />
      </label>
      <button type="submit" disabled={pending} className={`${buttonClass} w-fit disabled:opacity-50`}>
        {pending ? "Saving…" : "Save procedure"}
      </button>
      {state.error && <p className={errorClass}>{state.error}</p>}
      {state.saved && <p className="text-xs text-g300">Saved. The next day you build uses this.</p>}
    </form>
  );
}
