import { supabase } from "@/lib/supabase";
import { graphFetch } from "@/lib/graph-auth";
import { canText } from "@/lib/sms-consent";
import { toE164 } from "@/lib/phone";
import { quoApiKey, sendQuoText } from "@/lib/quo";
import { notifyOwnerOfMoney, notifyOwnerOfSystemProblem } from "@/lib/notify-owner";
import { isMoneyItem } from "@/lib/rundown-done";
import {
  MAYBE_SENT_PREFIX,
  SEND_MAX_ATTEMPTS,
  afterFailure,
  preSendStep,
  refusalText,
  sendCheck,
  type SendCustomer,
  type SendItem,
  type SendOutcome,
} from "@/lib/rundown-send";

/**
 * Step 4, database and Quo side: sends one approved Daily Rundown text (rules in
 * lib/rundown-send.ts). Called by lib/rundown-done-log.ts for each completed text card,
 * before the CRM log line is written, so the line says what happened.
 *
 * Once only (SQL 0089): the run claims the item with a conditional update
 * (sent_at null, send_claimed_at null, send_attempts unchanged) before calling Quo. A run
 * that loses the claim sends nothing. A claim left behind by a run that died mid-send is
 * never resent; Josh is told to check Quo. Refusals and final failures alert the owner
 * once (the item is marked used up, so a repeat run reads the stored reason instead).
 *
 * Never throws. Never logs the phone number or the text.
 */

/** The send columns a text card row needs (SQL 0089), on top of ITEM_COLUMNS. */
export const SEND_COLUMNS = "planner_task_id, send_claimed_at, send_attempts, send_error, quo_message_id";

export type SendRow = SendItem & { id: string; planner_task_id?: string | null };

/** When "Send approved texts through Quo" was turned on, or null (off, or SQL 0089 not run). */
export async function loadQuoSendEnabledAt(): Promise<string | null> {
  const { data, error } = await supabase.from("rundown_planner").select("quo_send_enabled_at").eq("id", 1).maybeSingle();
  if (error || !data) return null;
  return (data.quo_send_enabled_at as string | null) ?? null;
}

/** The card's current notes from Planner (Josh may have edited the wording). null = couldn't read. */
async function cardDescription(taskId: string): Promise<{ description: string } | null> {
  try {
    const res = await graphFetch(`/planner/tasks/${taskId}/details`);
    if (res.status === 404) return { description: "" }; // card deleted after completing: stored draft
    if (!res.ok) return null;
    const json = (await res.json()) as { description?: string | null };
    return { description: json.description ?? "" };
  } catch {
    return null;
  }
}

async function loadCustomer(customerId: string): Promise<{ customer: SendCustomer | null } | null> {
  const { data, error } = await supabase.from("customers").select("phone, sms_consent").eq("id", customerId).maybeSingle();
  if (error) return null;
  return { customer: (data as SendCustomer | null) ?? null };
}

type TranscriptEntry = { role: "user" | "assistant"; content: string; via?: string; at?: string };

/**
 * Puts the sent text on the customer's text thread (ai_conversations, channel sms), the
 * same table the office reply and the text receptionist write, so it shows under
 * Conversations and on the customer Timeline. The entry is marked via "quo".
 */
async function recordOnThread(customerId: string, phone: string, body: string) {
  const number = toE164(phone);
  const entry: TranscriptEntry = { role: "assistant", content: body, via: "quo", at: new Date().toISOString() };
  try {
    const { data: thread } = await supabase
      .from("ai_conversations")
      .select("id, transcript, customer_id")
      .eq("channel", "sms")
      .eq("phone_number", number)
      .eq("status", "open")
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (thread) {
      const transcript = Array.isArray(thread.transcript) ? (thread.transcript as TranscriptEntry[]) : [];
      const { error } = await supabase
        .from("ai_conversations")
        .update({
          transcript: [...transcript, entry],
          customer_id: (thread.customer_id as string | null) ?? customerId,
          updated_at: new Date().toISOString(),
        })
        .eq("id", thread.id);
      if (error) console.error("[rundown-send] text sent, thread not updated:", error.code ?? "error");
      return;
    }
    const { error } = await supabase
      .from("ai_conversations")
      .insert({ channel: "sms", phone_number: number, customer_id: customerId, transcript: [entry] });
    if (error) console.error("[rundown-send] text sent, thread not saved:", error.code ?? "error");
  } catch {
    console.error("[rundown-send] text sent, thread not saved");
  }
}

/**
 * Owner alert for a card that won't be sent. `maybeSent`: Quo timed out or a run died
 * mid-send, so the customer may already have it; Josh checks Quo before texting again.
 * Money cards go to the private Money channel (no text), never Teams General, because
 * the card title can carry amounts and General may have techs in it.
 */
async function alertNotSent(row: SendRow, reason: string, customerId: string | null, maybeSent = false) {
  const alert = {
    title: maybeSent ? "Daily Rundown text may not have sent" : "Daily Rundown text not sent",
    body: [
      `Card: ${row.title.trim()}`,
      `Why: ${reason}.`,
      maybeSent
        ? "It may or may not have reached the customer. Check the thread in Quo before texting again."
        : "Nothing went to the customer. Text from Quo yourself if it still needs to go.",
    ].join("\n"),
    path: customerId ? `/customers/${customerId}` : "/log",
  };
  if (isMoneyItem(row)) await notifyOwnerOfMoney({ ...alert, text: false });
  else await notifyOwnerOfSystemProblem(alert);
}

/** Gives the item up for good: the reason is kept and no later run tries again. */
async function giveUp(row: SendRow, reason: string, maybeSent = false) {
  const { error } = await supabase
    .from("rundown_items")
    .update({
      send_claimed_at: null,
      send_error: `${maybeSent ? MAYBE_SENT_PREFIX : ""}${reason}`.slice(0, 500),
      send_attempts: SEND_MAX_ATTEMPTS,
    })
    .eq("id", row.id)
    .is("sent_at", null);
  if (error) console.error("[rundown-send] couldn't record the refusal:", error.code ?? "error");
}

/** Lets go of the claim after a try that may be repeated (attempt already counted). */
async function release(row: SendRow, reason: string) {
  const { error } = await supabase
    .from("rundown_items")
    .update({ send_claimed_at: null, send_error: reason.slice(0, 500) })
    .eq("id", row.id)
    .is("sent_at", null);
  if (error) console.error("[rundown-send] couldn't release the claim:", error.code ?? "error");
}

/**
 * Sends one completed text card if the rules allow, once. Returns what happened for the
 * log line: off, sent, not_sent (final, owner alerted) or wait (look again next sync).
 */
export async function sendApprovedText(
  row: SendRow,
  ownerUserId: string | null,
  sendEnabledAt: string | null
): Promise<SendOutcome> {
  const step = preSendStep(row, ownerUserId, sendEnabledAt);
  if (step.kind === "off" || step.kind === "sent" || step.kind === "wait") return { kind: step.kind };
  const customerId = row.text_draft?.customer_id ?? null;
  if (step.kind === "given_up") {
    // A run died mid-send: tell Josh once, then it is final.
    if (row.send_claimed_at) {
      await giveUp(row, step.reason, Boolean(step.maybeSent));
      await alertNotSent(row, step.reason, customerId, Boolean(step.maybeSent));
    }
    return { kind: "not_sent", reason: step.reason, maybeSent: step.maybeSent };
  }

  // Claim.
  const attempts = row.send_attempts ?? 0;
  const { data: claimed, error: claimError } = await supabase
    .from("rundown_items")
    .update({ send_claimed_at: new Date().toISOString(), send_attempts: attempts + 1 })
    .eq("id", row.id)
    .is("sent_at", null)
    .is("send_claimed_at", null)
    .eq("send_attempts", attempts)
    .select("id");
  if (claimError) {
    console.error("[rundown-send] claim failed:", claimError.code ?? "error");
    return { kind: "wait" };
  }
  if (!claimed || claimed.length === 0) return { kind: "wait" };
  const triesUsed = attempts + 1;

  // Customer, consent, wording.
  const loaded = customerId ? await loadCustomer(customerId) : { customer: null };
  if (!loaded) {
    const why = "couldn't read the customer record";
    if (afterFailure(triesUsed, true) === "wait") {
      await release(row, why);
      return { kind: "wait" };
    }
    await giveUp(row, why);
    await alertNotSent(row, why, customerId);
    return { kind: "not_sent", reason: why };
  }
  const phone = loaded.customer?.phone ?? null;
  const canTextOk = phone ? await canText(phone) : false;
  let description: string | null = null;
  if (row.planner_task_id) {
    const card = await cardDescription(row.planner_task_id);
    if (!card) {
      // Josh's edit could be there: never fall back to the stored draft on a failed read.
      const why = "couldn't read the card from Planner";
      if (afterFailure(triesUsed, true) === "wait") {
        await release(row, why);
        return { kind: "wait" };
      }
      await giveUp(row, why);
      await alertNotSent(row, why, customerId);
      return { kind: "not_sent", reason: why };
    }
    description = card.description;
  }
  const check = sendCheck({
    quoReady: Boolean(quoApiKey()),
    customer: loaded.customer,
    canTextOk,
    description,
    storedBody: row.text_draft?.body ?? null,
  });
  if (!check.ok) {
    const why = refusalText(check.reason);
    await giveUp(row, why);
    await alertNotSent(row, why, customerId);
    return { kind: "not_sent", reason: why };
  }

  // Send. The phone is the CRM customer's, never Grok's or the card's.
  const result = await sendQuoText(phone, check.body);
  if (result.ok) {
    const { error } = await supabase
      .from("rundown_items")
      .update({ sent_at: new Date().toISOString(), quo_message_id: result.id ?? null, send_error: null })
      .eq("id", row.id);
    // The claim stays either way, so the item can never be sent twice.
    if (error) console.error("[rundown-send] text sent, but sent_at not saved:", error.code ?? "error");
    if (customerId && phone) await recordOnThread(customerId, phone, check.body);
    return { kind: "sent" };
  }
  const why = result.error ?? "Quo didn't take it";
  if (afterFailure(triesUsed, Boolean(result.retryable)) === "wait") {
    await release(row, why);
    return { kind: "wait" };
  }
  await giveUp(row, why, Boolean(result.maybeSent));
  await alertNotSent(row, why, customerId, Boolean(result.maybeSent));
  return { kind: "not_sent", reason: why, maybeSent: result.maybeSent };
}
