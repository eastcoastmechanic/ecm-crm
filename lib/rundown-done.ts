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
 * Nothing here changes a job status or money, and nothing is sent to a customer.
 */

/** Sources that carry prices or money (quotes, invoices, Mass Save rebates). */
export const MONEY_SOURCES = ["invoice", "quote", "mass_save"] as const;

/** Only completions this recent are logged (old ones from before the column existed are left alone). */
export const DONE_LOG_WINDOW_DAYS = 14;

export const DONE_NOTE_AUTHOR = "Daily Rundown";

/**
 * Step 4 (Quo send) hook. Text cards ("Texts to approve") completed before step 4 ships
 * must never be sent: they were completed when completing meant "done", not "send it".
 * Step 4 sets this to the time it goes live and sends only cards that pass
 * textCardSendable. Until then it is null and nothing is ever sendable.
 */
export const QUO_SEND_STARTS_AT: string | null = null;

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

/**
 * Whether a completed text card may be sent through Quo. Always false until step 4 sets
 * QUO_SEND_STARTS_AT; after that only cards Josh completed at or after that time, never
 * one already sent. Consent (sms_consent + canText) is still checked by the sender.
 */
export function textCardSendable(
  item: DoneItem,
  ownerUserId: string | null,
  sendStartsAt: string | null = QUO_SEND_STARTS_AT
): boolean {
  if (!sendStartsAt || !item.text_draft || item.sent_at) return false;
  if (item.status !== "done" || item.done_source !== "planner" || !item.done_at) return false;
  if (!completedByOwner(item.done_by, ownerUserId)) return false;
  return new Date(item.done_at).getTime() >= new Date(sendStartsAt).getTime();
}

/** "Done in Planner: <title> (11/27/2026, 9:02 AM)". `when` is already New York time. */
export function doneLine(item: Pick<DoneItem, "title" | "text_draft">, when: string): string {
  const base = `Done in Planner: ${item.title.trim()} (${when})`;
  return item.text_draft ? `${base}\nText draft not sent from the board; text from Quo yourself if it still needs to go.` : base;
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
  appUrl: string
): DoneLogPlan {
  if (!completedByOwner(item.done_by, ownerUserId)) return { kind: "not_owner" };
  const money = isMoneyItem(item);
  const line = doneLine(item, when);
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
