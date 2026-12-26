"use client";

import { useActionState, useState } from "react";
import { createJobFromBoard, assignDayJob, type DayFormState } from "./actions";
import { JOB_TYPES, JOB_TYPE_LABEL } from "@/lib/job-edit-rules";
import { buttonClass, buttonSecondaryClass, errorClass, inputClass } from "../ui";

const empty: DayFormState = {};

export function AssignButton({ jobId, staffId }: { jobId: string; staffId: string }) {
  const [state, action, pending] = useActionState(assignDayJob, empty);
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="job_id" value={jobId} />
      <input type="hidden" name="staff_id" value={staffId} />
      <button type="submit" disabled={pending} className={`${buttonSecondaryClass} disabled:opacity-50`}>
        {pending ? "Assigning…" : "Assign to this person"}
      </button>
      {state.error && <span className={errorClass}>{state.error}</span>}
    </form>
  );
}

export function BoardJobForm({
  staffId,
  notes,
  scheduledLocal,
  customers,
  properties,
}: {
  staffId: string;
  notes: string;
  scheduledLocal: string;
  customers: { id: string; name: string }[];
  properties: { id: string; customerId: string; address: string }[];
}) {
  const [state, action, pending] = useActionState(createJobFromBoard, empty);
  const [customerId, setCustomerId] = useState("");
  const [propertyId, setPropertyId] = useState("");
  const [jobType, setJobType] = useState("service");
  const [when, setWhen] = useState(scheduledLocal);
  const [text, setText] = useState(notes);
  const choices = properties.filter((property) => property.customerId === customerId);

  return (
    <form action={action} className="mt-2 grid gap-2 rounded-lg border border-white/8 bg-navy/40 p-3">
      <input type="hidden" name="staff_id" value={staffId} />
      <p className="text-xs text-g300">This is not a CRM job yet. Pick the customer and the address, then create it. Nothing is guessed.</p>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Customer
        <select
          name="customer_id"
          value={customerId}
          onChange={(event) => {
            setCustomerId(event.target.value);
            setPropertyId("");
          }}
          className={inputClass}
        >
          <option value="">Pick a customer</option>
          {customers.map((customer) => (
            <option key={customer.id} value={customer.id}>
              {customer.name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Address
        <select name="property_id" value={propertyId} onChange={(event) => setPropertyId(event.target.value)} className={inputClass}>
          <option value="">Pick an address</option>
          {choices.map((property) => (
            <option key={property.id} value={property.id}>
              {property.address}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Job type
        <select name="job_type" value={jobType} onChange={(event) => setJobType(event.target.value)} className={inputClass}>
          {JOB_TYPES.map((type) => (
            <option key={type} value={type}>
              {JOB_TYPE_LABEL[type] ?? type}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Date and time (New York)
        <input type="datetime-local" name="scheduled_at" value={when} onChange={(event) => setWhen(event.target.value)} className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Notes from the board
        <textarea name="notes" value={text} onChange={(event) => setText(event.target.value)} rows={3} className={inputClass} />
      </label>
      <button type="submit" disabled={pending} className={`${buttonClass} w-fit disabled:opacity-50`}>
        {pending ? "Creating…" : "Create job"}
      </button>
      {state.error && <p className={errorClass}>{state.error}</p>}
      {state.saved && <p className="text-xs text-g300">{state.detail ?? "Created."}</p>}
    </form>
  );
}
