"use server";

import { revalidatePath } from "next/cache";
import { requireOwner } from "@/lib/require-role";
import { setupRundownPlanner, syncRundownPlanner } from "@/lib/rundown-planner";
import { supabase } from "@/lib/supabase";

export type RundownActionState = { error?: string; message?: string; signIn?: string } | null;

/** Owner-only. Makes the private group and the ECM Daily Rundown plan (safe to press again). */
export async function createRundownPlanner(_prev: RundownActionState, formData: FormData): Promise<RundownActionState> {
  try {
    await requireOwner();
  } catch {
    return { error: "Only the owner can do this." };
  }
  const signIn = String(formData.get("sign_in") ?? "").trim();
  const result = await setupRundownPlanner(signIn);
  revalidatePath("/account");
  return result.ok ? { message: result.message, signIn } : { error: result.error, signIn };
}

/**
 * Owner-only. Turns "Send approved texts through Quo" on (stores the time: only cards
 * completed from now on are sent) or off (clears it).
 */
export async function setQuoSending(enabled: boolean): Promise<RundownActionState> {
  try {
    await requireOwner();
  } catch {
    return { error: "Only the owner can do this." };
  }
  if (enabled && !process.env.QUO_API_KEY?.trim()) {
    return { error: "Add QUO_API_KEY in Vercel (Production) and redeploy first." };
  }
  const { data, error } = await supabase
    .from("rundown_planner")
    .update({ quo_send_enabled_at: enabled ? new Date().toISOString() : null, updated_at: new Date().toISOString() })
    .eq("id", 1)
    .select("id");
  if (error) {
    return { error: /quo_send_enabled_at/.test(error.message) ? "Run SQL 0089 first." : "Couldn't save. Try again." };
  }
  if (!data || data.length === 0) return { error: "Set up the Daily Rundown planner first." };
  revalidatePath("/account");
  return {
    message: enabled
      ? "On. Text cards you complete from now on are texted from your Quo number. Cards completed before now are never sent."
      : "Off. Completing a text card no longer sends anything.",
  };
}

/** Owner-only. Reads completions back from Planner and writes any waiting cards now. */
export async function syncRundownNow(): Promise<RundownActionState> {
  try {
    await requireOwner();
  } catch {
    return { error: "Only the owner can do this." };
  }
  const summary = await syncRundownPlanner();
  revalidatePath("/account");
  if (!summary.configured) return { error: "The planner isn't set up yet." };
  const pulled = summary.pulled ? `${summary.pulled.done} done, ${summary.pulled.dropped} removed. ` : "Couldn't read Planner. ";
  const crm = summary.crm?.needsSql
    ? "Run SQL 0088 to log finished cards in the CRM. "
    : summary.crm && summary.crm.logged + summary.crm.failed > 0
      ? `${summary.crm.logged} logged in the CRM${summary.crm.failed ? `, ${summary.crm.failed} not yet` : ""}. `
      : "";
  const t = summary.crm?.texts;
  const texts =
    t && t.sent + t.notSent + t.waiting > 0
      ? `Texts: ${t.sent} sent via Quo${t.notSent ? `, ${t.notSent} not sent` : ""}${t.waiting ? `, ${t.waiting} waiting` : ""}. `
      : "";
  return {
    message: `${pulled}${crm}${texts}${summary.pushed} card(s) written${summary.failed ? `, ${summary.failed} failed (retries hourly)` : ""}${summary.remaining ? ", more waiting" : ""}.`,
  };
}
