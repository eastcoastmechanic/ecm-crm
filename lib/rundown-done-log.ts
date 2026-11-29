import { supabase } from "@/lib/supabase";
import { formatEtShortDateTime } from "@/lib/tz";
import { addSystemJobNote } from "@/lib/job-notes-system";
import { addSystemLogEntry } from "@/lib/running-log-store";
import { ITEM_COLUMNS } from "@/lib/rundown";
import {
  DONE_LOG_WINDOW_DAYS,
  DONE_NOTE_AUTHOR,
  completedByOwner,
  doneLogPlan,
  needsCrmLog,
  resultFor,
  type SendOutcome,
} from "@/lib/rundown-done";
import { SENDS_PER_RUN, textCardSendable } from "@/lib/rundown-send";
import { SEND_COLUMNS, loadQuoSendEnabledAt, sendApprovedText, type SendRow } from "@/lib/rundown-send-store";

/**
 * Writes completed Daily Rundown cards into the CRM, once per item (SQL 0088). Called by
 * the 5-minute rundown sync after it pulls completions from Planner.
 *
 * Once per item, even with two syncs running at once:
 * - the job note carries the rundown item id as job_notes.client_action_id (unique, SQL 0076);
 * - the log entry carries it as log_entries.rundown_item_id (unique, SQL 0088);
 * a second writer hits the unique index, writes nothing and posts nothing to Teams, and just
 * stamps crm_logged_at. Before SQL 0088 runs, nothing is logged at all (no repeats).
 *
 * Never changes job status or money. A text card Josh approved (completed) is sent through
 * Quo first by lib/rundown-send-store.ts when "Send approved texts through Quo" is on, and
 * the log line says "Text sent via Quo" or why not. While a send waits for the next sync
 * (another run holds it, or Quo said try later) the card is left unlogged.
 */

/** Items per run. Each is one or two inserts, so this stays far inside the cron's minute. */
export const DONE_LOG_BATCH = 25;

const APP_URL = (process.env.NEXT_PUBLIC_APP_URL ?? "https://ecm-crm.vercel.app").replace(/\/$/, "");

export type DoneLogSummary = {
  logged: number;
  failed: number;
  needsSql?: true;
  /** Approved texts this run: sent through Quo, refused or failed for good, waiting for the next sync. */
  texts?: { sent: number; notSent: number; waiting: number };
};

function missingCrmColumns(message: string | undefined): boolean {
  return /crm_logged_at|crm_log_result|rundown_item_id/.test(message ?? "");
}

type Row = SendRow;

const WAIT = "__send_waiting__";

type SendContext = { enabledAt: string | null; sendsLeft: number; texts: { sent: number; notSent: number; waiting: number } };

async function leadCustomer(leadId: string): Promise<string | null> {
  const { data } = await supabase.from("leads").select("customer_id").eq("id", leadId).maybeSingle();
  return (data?.customer_id as string | null | undefined) ?? null;
}

/** Clears the lead's next step only if it is still this card's title. */
async function clearLeadNextStep(leadId: string, title: string) {
  const { error } = await supabase.from("leads").update({ next_step: null }).eq("id", leadId).eq("next_step", title.trim());
  if (error && !/next_step/.test(error.message)) console.error("[rundown-done] lead next step not cleared:", error.code ?? "error");
}

async function logOne(row: Row, ownerUserId: string | null, ctx: SendContext): Promise<string | null> {
  let outcome: SendOutcome | undefined;
  if (row.text_draft && completedByOwner(row.done_by, ownerUserId)) {
    if (textCardSendable(row, ownerUserId, ctx.enabledAt)) {
      if (ctx.sendsLeft <= 0) return WAIT;
      ctx.sendsLeft--;
    }
    outcome = await sendApprovedText(row, ownerUserId, ctx.enabledAt);
    if (outcome.kind === "wait") return WAIT;
    if (outcome.kind === "sent" && !row.sent_at) ctx.texts.sent++;
    if (outcome.kind === "not_sent") ctx.texts.notSent++;
  }
  const when = formatEtShortDateTime(row.done_at);
  const plan = doneLogPlan(row, ownerUserId, when, APP_URL, outcome);

  if (plan.kind === "not_owner") {
    console.warn("[rundown-done] card completed by someone other than the plan owner; no CRM note written");
  } else if (plan.kind === "job_note") {
    const result = await addSystemJobNote({ jobId: plan.jobId, body: plan.body, authorName: DONE_NOTE_AUTHOR, actionId: row.id });
    if (!result.ok) return result.error;
    if (plan.leadId) await clearLeadNextStep(plan.leadId, row.title);
  } else {
    const customerId = plan.useLeadCustomer && plan.leadId ? await leadCustomer(plan.leadId) : plan.customerId;
    const result = await addSystemLogEntry({
      section: plan.section,
      body: plan.body,
      jobId: plan.jobId,
      customerId,
      via: DONE_NOTE_AUTHOR,
      teams: plan.teams,
      rundownItemId: row.id,
    });
    if (!result.ok) return result.error;
    if (plan.leadId) await clearLeadNextStep(plan.leadId, row.title);
  }

  const { error } = await supabase
    .from("rundown_items")
    .update({ crm_logged_at: new Date().toISOString(), crm_log_result: resultFor(plan) })
    .eq("id", row.id)
    .is("crm_logged_at", null);
  return error ? `stamp: ${error.message.slice(0, 200)}` : null;
}

/** Logs recently completed cards that aren't logged yet. Never throws. */
export async function logRundownCompletions(ownerUserId: string | null): Promise<DoneLogSummary> {
  const summary: DoneLogSummary = { logged: 0, failed: 0 };
  try {
    const since = new Date(Date.now() - DONE_LOG_WINDOW_DAYS * 86_400_000).toISOString();
    // Sending is on only once SQL 0089 has run and Josh turned it on; until then the send
    // columns aren't read and no card is ever sent.
    const enabledAt = await loadQuoSendEnabledAt();
    const ctx: SendContext = { enabledAt, sendsLeft: SENDS_PER_RUN, texts: { sent: 0, notSent: 0, waiting: 0 } };
    summary.texts = ctx.texts;
    const { data, error } = await supabase
      .from("rundown_items")
      .select(`id, ${ITEM_COLUMNS}, sent_at, crm_logged_at${enabledAt ? `, ${SEND_COLUMNS}` : ""}`)
      .eq("status", "done")
      .eq("done_source", "planner")
      .is("crm_logged_at", null)
      .gte("done_at", since)
      .order("done_at")
      .limit(DONE_LOG_BATCH);
    if (error) {
      if (missingCrmColumns(error.message)) return { ...summary, needsSql: true };
      console.error("[rundown-done] couldn't read done items:", error.code ?? "error");
      return summary;
    }
    const now = new Date();
    for (const row of (data ?? []) as unknown as Row[]) {
      if (!needsCrmLog(row, now)) continue;
      let problem: string | null;
      try {
        problem = await logOne(row, ownerUserId, ctx);
      } catch (err) {
        problem = err instanceof Error ? err.message.slice(0, 200) : "failed";
      }
      if (problem === WAIT) {
        // Text not settled yet: left unlogged, the next sync looks again.
        ctx.texts.waiting++;
      } else if (problem) {
        // Left unstamped: the next sync tries again (the unique keys stop a second copy).
        summary.failed++;
        console.error("[rundown-done] item not logged:", problem);
      } else {
        summary.logged++;
      }
    }
  } catch (err) {
    console.error("[rundown-done] failed:", err instanceof Error ? err.name : "error");
  }
  return summary;
}
