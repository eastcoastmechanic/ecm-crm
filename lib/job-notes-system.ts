import { supabase } from "@/lib/supabase";
import { scheduleJobOneNote } from "@/lib/onenote-sync";
import { scheduleJobLogSync } from "@/lib/job-log";
import { isMissingClientActionColumn, isUniqueViolation } from "@/lib/offline-sync-rules";

/**
 * A job note written by the CRM itself (no signed-in person), for example the Daily
 * Rundown logging a card Josh completed. Same side effects as the Notebook's addJobNote:
 * copied to OneNote and the job log file after the response. Nothing goes to Teams or to
 * the customer. The caller decides what's safe to write: techs read their job's notes,
 * so never put money in one.
 *
 * `actionId` (a uuid) makes it once-only: it is stored as job_notes.client_action_id
 * (unique, SQL 0076), so a repeat returns { ok: true, already: true } and writes nothing.
 */
export async function addSystemJobNote(input: {
  jobId: string;
  body: string;
  authorName: string;
  actionId: string;
}): Promise<{ ok: true; already?: boolean } | { ok: false; error: string }> {
  const body = input.body.trim();
  if (!body) return { ok: false, error: "empty note" };
  const row = { job_id: input.jobId, author_staff_id: null, author_name: input.authorName, body: body.slice(0, 4000) };

  let { error } = await supabase.from("job_notes").insert({ ...row, client_action_id: input.actionId });
  if (isUniqueViolation(error)) return { ok: true, already: true };
  if (error && isMissingClientActionColumn(error)) ({ error } = await supabase.from("job_notes").insert(row));
  if (error) return { ok: false, error: `job note: ${error.code ?? "error"}` };

  scheduleJobOneNote(input.jobId);
  scheduleJobLogSync(input.jobId);
  return { ok: true };
}
