"use client";

import { useState } from "react";
import { useActionState } from "react";
import { buildEmployeeDay, sendEmployeeDay, type DayFormState } from "./actions";
import { buttonClass, buttonSecondaryClass, errorClass } from "../ui";

const empty: DayFormState = {};

export default function DayEditor({
  staffId,
  workDate,
  packetId,
  message,
  deliveryLabel,
  checklistUrl,
}: {
  staffId: string;
  workDate: string;
  packetId: string | null;
  message: string;
  deliveryLabel: string;
  checklistUrl: string | null;
}) {
  const [built, build, building] = useActionState(buildEmployeeDay, empty);
  const [sent, send, sending] = useActionState(sendEmployeeDay, empty);
  const [text, setText] = useState(message);

  return (
    <div className="flex flex-col gap-4">
      <form action={build} className="flex flex-wrap items-center gap-3">
        <input type="hidden" name="staff_id" value={staffId} />
        <input type="hidden" name="work_date" value={workDate} />
        <button type="submit" disabled={building} className={`${buttonSecondaryClass} disabled:opacity-50`}>
          {building ? "Building…" : "Build day"}
        </button>
        <p className="text-xs text-g300">Builds the text and the checklist. Nothing is sent.</p>
        {built.error && <p className={errorClass}>{built.error}</p>}
        {built.saved && !built.error && <p className="text-xs text-g300">Day built. Read it, edit it, then send.</p>}
      </form>

      {packetId && (
        <form action={send} className="flex flex-col gap-3 rounded-xl border border-white/8 bg-white/3 p-4">
          <input type="hidden" name="packet_id" value={packetId} />
          <label className="flex flex-col gap-1 text-xs text-g300">
            Text to review ({deliveryLabel})
            <textarea
              name="message"
              value={text}
              onChange={(event) => setText(event.target.value)}
              rows={16}
              className="w-full rounded-lg border border-white/8 bg-navy px-3 py-2 font-mono text-sm leading-relaxed text-white outline-none focus:border-accent"
            />
          </label>
          <p className="text-xs text-g300">
            {text.trim().length} characters. A text has to be 1,600 or under. Teams gets this wording plus the steps and checklist on a card.
            {checklistUrl ? ` Checklist link: ${checklistUrl}` : ""}
          </p>
          <button type="submit" disabled={sending || text.trim().length === 0} className={`${buttonClass} w-fit disabled:opacity-50`}>
            {sending ? "Sending…" : "Send"}
          </button>
          {sent.error && <p className={errorClass}>{sent.error}</p>}
          {sent.sent && <p className="text-sm text-white">{sent.detail ?? "Sent."}</p>}
        </form>
      )}
    </div>
  );
}
