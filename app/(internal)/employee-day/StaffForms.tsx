"use client";

import { useActionState, useState } from "react";
import { addEmployee, saveEmployee, type DayFormState } from "./actions";
import { buttonClass, buttonSecondaryClass, errorClass, inputClass } from "../ui";
import type { EmployeeRow } from "@/lib/employee-day-store";

const empty: DayFormState = {};

function deliveryOptions(value: string) {
  return (
    <select name="day_delivery" defaultValue={value} className={inputClass}>
      <option value="sms">Text</option>
      <option value="teams">Teams</option>
      <option value="both">Text and Teams</option>
    </select>
  );
}

export function StaffRow({ employee }: { employee: EmployeeRow }) {
  const [state, action, pending] = useActionState(saveEmployee, empty);
  const [name, setName] = useState(employee.name);
  const [phone, setPhone] = useState(employee.phone ?? "");
  const [teamsUpn, setTeamsUpn] = useState(employee.teamsUpn ?? "");
  const [delivery, setDelivery] = useState(employee.delivery);
  const [active, setActive] = useState(employee.active);
  return (
    <form action={action} className="grid gap-2 rounded-xl border border-white/8 bg-white/3 p-3 md:grid-cols-6">
      <input type="hidden" name="id" value={employee.id} />
      <label className="flex flex-col gap-1 text-xs text-g300">
        Name
        <input name="name" value={name} onChange={(event) => setName(event.target.value)} className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Mobile
        <input name="phone" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="508-555-0100" className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Teams sign-in
        <input name="teams_upn" value={teamsUpn} onChange={(event) => setTeamsUpn(event.target.value)} placeholder={employee.email} className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Send by
        <select name="day_delivery" value={delivery} onChange={(event) => setDelivery(event.target.value as EmployeeRow["delivery"])} className={inputClass}>
          <option value="sms">Text</option>
          <option value="teams">Teams</option>
          <option value="both">Text and Teams</option>
        </select>
      </label>
      <label className="flex items-end gap-2 pb-2 text-xs text-g300">
        <input type="checkbox" name="active" value="yes" checked={active} onChange={(event) => setActive(event.target.checked)} />
        Active
      </label>
      <div className="flex flex-col justify-end gap-1">
        <button type="submit" disabled={pending} className={`${buttonSecondaryClass} disabled:opacity-50`}>
          {pending ? "Saving…" : "Save"}
        </button>
        {state.error && <p className={errorClass}>{state.error}</p>}
        {state.saved && <p className="text-xs text-g300">Saved.</p>}
      </div>
      <p className="text-xs text-g500 md:col-span-6">
        {employee.role} · {employee.email}
      </p>
    </form>
  );
}

export function AddEmployee() {
  const [state, action, pending] = useActionState(addEmployee, empty);
  return (
    <form action={action} className="grid gap-2 rounded-xl border border-dashed border-white/15 p-3 md:grid-cols-6">
      <label className="flex flex-col gap-1 text-xs text-g300">
        Name
        <input name="name" className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Email
        <input name="email" type="email" className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Mobile
        <input name="phone" className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Teams sign-in
        <input name="teams_upn" placeholder="If different from email" className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Role
        <select name="role" defaultValue="tech" className={inputClass}>
          <option value="tech">Tech</option>
          <option value="office">Office</option>
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-g300">
        Send by
        {deliveryOptions("sms")}
      </label>
      <button type="submit" disabled={pending} className={`${buttonClass} w-fit disabled:opacity-50`}>
        {pending ? "Adding…" : "Add person"}
      </button>
      {state.error && <p className={errorClass}>{state.error}</p>}
      {state.saved && <p className="text-xs text-g300">Added.</p>}
    </form>
  );
}
