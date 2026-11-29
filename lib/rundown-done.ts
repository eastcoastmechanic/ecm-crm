import type { LogSection } from "@/lib/running-log";
import type { RundownItemRow } from "@/lib/rundown-rules";

/**
 * What a completed Daily Rundown card writes into the CRM (step 3). Pure rules only, so
 * all of it is tested (lib/__tests__/rundown-done.test.ts). The database side is
 * lib/rundown-done-log.ts.
 *
 * A card Josh completes in Planner is logged once:
 * - linked to a job: a job note "Done in Planner: <title>" (Notebook, OneNote, job log file);
 * - linked to a lead (no job): a running-log entry with the lead's customer, and the lead's
 *   next step cleared if it was this card;
 * - anything else: one running-log entry in the closest section.
 * Money items never go where a tech can read: no job note (techs see their job's Notebook)
 * and no Teams post (the log channels may have techs in them). They still land on /log,
 * which is owner and office only.
 *
 * Nothing here changes a job status or money. A text card's draft is sent (or refused) by
 * lib/rundown-send-store.ts first; the log line here says which.
 */

/** Sources that carry prices or money (quotes, invoices, Mass Save rebates). */
export const MONEY_SOURCES = ["invoice", "quote", "mass_save"] as const;

/** Only completions this recent are logged (old ones from before the column existed are left alone). */
export const DONE_LOG_WINDOW_DAYS = 14;

export const DONE_NOTE_AUTHOR = "Daily Rundown";

export type DoneItem = Pick<
  RundownItemRow,
  "title" | "section" | "source" | "job_id" | "lead_id" | "customer_id" | "text_draft" | "status" | "done_at" | "done_by" | "done_source"
> & {
  crm_logged_at?: string | null;
  sent_at?: string | null;
};

export function isMoneyItem(item: Pick<DoneItem, "section" | "source">): boolean {
  return item.section === "money" || (MONEY_SOURCES as readonly string[]).includes(item.source ?? "");
}

/** True only when the Planner user who completed the card is the plan owner (Josh). */
export function completedByOwner(doneBy: string | null | undefined, ownerUserId: string | null | undefined): boolean {
  return Boolean(doneBy && ownerUserId && doneBy === ownerUserId);
}

/** Completed on the board (not closed by Grok or auto-closed), not logged yet, and recent. */
export function needsCrmLog(item: DoneItem, now: Date = new Date()): boolean {
  if (item.status !== "done" || item.done_source !== "planner" || item.crm_logged_at) return false;
  if (!item.done_at) return false;
  const doneAt = new Date(item.done_at).getTime();
  if (Number.isNaN(doneAt)) return false;
  return now.getTime() - doneAt <= DONE_LOG_WINDOW_DAYS * 86_400_000;
}

/** Running-log section for an item that doesn't go on a job. */
export function logSectionFor(item: Pick<DoneItem, "source" | "text_draft" | "job_id" | "lead_id">): LogSection {
  if (item.text_draft || item.source === "quo") return "texts";
  if (item.job_id || item.source === "board") return "jobs";
  // Leads post to the Leads channel, which is the Texts section's channel.
  if (item.lead_id) return "texts";
  return "plans";
}

/** What happened to a text card's draft (step 4, lib/rundown-send.ts), for the CRM log line. */
export type SendOutcome =
  /** Not a send case: sending was off, or the card was completed before it was turned on. */
  | { kind: "off" }
  | { kind: "sent" }
  /** Final: refused or failed. Josh texts from Quo himself if it still needs to go. */
  | { kind: "not_sent"; reason: string; maybeSent?: boolean }
  /** Try again on the next sync (another run is sending, or Quo said try later). */
  | { kind: "wait" };

/** The text-draft line under "Done in Planner: ...". */
export function sendOutcomeLine(outcome: SendOutcome | undefined): string {
  if (outcome?.kind === "sent") return "Text sent via Quo.";
  if (outcome?.kind === "not_sent" && outcome.maybeSent) {
    return `Text may or may not have gone out via Quo: ${outcome.reason}. Check the thread in Quo before texting again.`;
  }
  if (outcome?.kind === "not_sent") {
    return `Text not sent via Quo: ${outcome.reason}. Text from Quo yourself if it still needs to go.`;
  }
  return "Text draft not sent from the board (Quo sending was off when you completed it); text from Quo yourself if it still needs to go.";
}

/** "Done in Planner: <title> (11/27/2026, 9:02 AM)". `when` is already New York time. */
export function doneLine(item: Pick<DoneItem, "title" | "text_draft">, when: string, outcome?: SendOutcome): string {
  const base = `Done in Planner: ${item.title.trim()} (${when})`;
  return item.text_draft ? `${base}\n${sendOutcomeLine(outcome)}` : base;
}

export type DoneLogPlan =
  /** Someone other than Josh completed it: mark logged, write nothing. */
  | { kind: "not_owner" }
  | { kind: "job_note"; jobId: string; body: string; leadId: string | null }
  | {
      kind: "log";
      section: LogSection;
      body: string;
      jobId: string | null;
      customerId: string | null;
      leadId: string | null;
      teams: boolean;
      /** The lead's customer goes on the entry once looked up. */
      useLeadCustomer: boolean;
    };

export type DoneLogResult = "job_note" | "money_log" | "lead_log" | "log" | "not_owner";

export function resultFor(plan: DoneLogPlan): DoneLogResult {
  if (plan.kind !== "log") return plan.kind;
  if (!plan.teams) return "money_log";
  return plan.leadId ? "lead_log" : "log";
}

/** Where one completed card is written. */
export function doneLogPlan(
  item: DoneItem,
  ownerUserId: string | null,
  when: string,
  appUrl: string,
  outcome?: SendOutcome
): DoneLogPlan {
  if (!completedByOwner(item.done_by, ownerUserId)) return { kind: "not_owner" };
  const money = isMoneyItem(item);
  const line = doneLine(item, when, outcome);
  const customerId = item.customer_id ?? item.text_draft?.customer_id ?? null;
  const leadLink = item.lead_id ? `\nLead: ${appUrl.replace(/\/$/, "")}/leads` : "";

  if (item.job_id && !money) {
    return { kind: "job_note", jobId: item.job_id, body: line, leadId: item.lead_id };
  }
  if (item.job_id) {
    // Money on a job: /log only (owner and office), linked to the job, no Notebook copy.
    return {
      kind: "log",
      section: "jobs",
      body: line,
      jobId: item.job_id,
      customerId,
      leadId: item.lead_id,
      teams: false,
      useLeadCustomer: false,
    };
  }
  return {
    kind: "log",
    section: item.lead_id ? (money ? "plans" : "texts") : money ? "plans" : logSectionFor(item),
    body: `${line}${leadLink}`,
    jobId: null,
    customerId,
    leadId: item.lead_id,
    teams: !money,
    useLeadCustomer: Boolean(item.lead_id && !customerId),
  };
}

/** Who finished an item, as Grok sees it. A Planner id means nothing to Grok. */
export function stateDoneBy(
  item: Pick<DoneItem, "done_by" | "done_source">,
  ownerUserId: string | null
): string | null {
  if (item.done_source !== "planner") return item.done_by ?? null;
  // Before the owner id is known every Planner completion is Josh's (the group is his alone).
  if (!ownerUserId) return "josh";
  return completedByOwner(item.done_by, ownerUserId) ? "josh" : "someone_else";
}

/**
 * The completion pull runs every 5 minutes. Cards whose Planner write failed are retried
 * once an hour (the run at :40 to :44), so a broken card isn't hammered every 5 minutes.
 */
export function shouldRetryFailedPushes(now: Date = new Date()): boolean {
  const minute = now.getUTCMinutes();
  return minute >= 40 && minute < 45;
}
