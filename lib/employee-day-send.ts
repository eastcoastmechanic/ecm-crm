// Sends a reviewed employee-day text. The office action calls this after
// requireOffice(). Nothing here runs on a timer.

import { randomUUID } from "node:crypto";
import { supabase } from "@/lib/supabase";
import { canText } from "@/lib/sms-consent";
import { sendQuoText } from "@/lib/quo";
import { addSystemJobNote } from "@/lib/job-notes-system";
import { ingestFieldBoardEvent } from "@/lib/field-board";
import { channelsFor, checklistIdsCurrent, sendBlockers, type BuiltStop } from "@/lib/employee-day";
import { deliverEmployeeTeams, employeeTeamsPlan } from "@/lib/employee-day-teams";
import {
  checklistLink,
  dateLabel,
  loadChecklistItems,
  loadPacketByToken,
  migrationMissing,
  writeChecklistNote,
  type EmployeeRow,
  type PacketRow,
} from "@/lib/employee-day-store";

const CLAIM_MS = 2 * 60 * 1000;

export type DaySendResult = { error?: string; sent?: boolean; detail?: string };

async function claim(packet: PacketRow): Promise<boolean> {
  const cutoff = new Date(Date.now() - CLAIM_MS).toISOString();
  const { data, error } = await supabase
    .from("employee_day_packets")
    .update({ send_claimed_at: new Date().toISOString() })
    .eq("id", packet.id)
    .or(`send_claimed_at.is.null,send_claimed_at.lt."${cutoff}"`)
    .select("id");
  if (error || !data || data.length === 0) return false;
  return true;
}

async function release(packetId: string, patch: Record<string, unknown>) {
  await supabase
    .from("employee_day_packets")
    .update({ ...patch, send_claimed_at: null, updated_at: new Date().toISOString() })
    .eq("id", packetId);
}

async function logSend(packet: PacketRow, employeeName: string, how: string) {
  const line = `Employee day sent to ${employeeName} (${how}). Checklist: ${checklistLink(packet.token)}`;
  for (const stop of packet.stops) {
    if (!stop.jobId) continue;
    await addSystemJobNote({
      jobId: stop.jobId,
      body: line,
      authorName: "Employee day",
      actionId: randomUUID(),
    });
    await ingestFieldBoardEvent({
      source: "employee-day",
      title: `Day text sent to ${employeeName}`,
      body: line,
      job_id: stop.jobId,
      external_ref: `employee-day:${packet.id}:${stop.jobId}:${Date.now()}`,
      board_status: "note",
    });
  }
}

export async function sendEmployeePacket(input: {
  packet: PacketRow;
  employee: EmployeeRow;
  message: string;
}): Promise<DaySendResult> {
  const message = input.message.trim();
  const channels = channelsFor(input.employee.delivery);
  const routes = employeeTeamsPlan(input.employee.teamsUpn);
  const textAllowed = input.employee.phone ? await canText(input.employee.phone, { allowUnknown: true }) : false;
  const blocked = sendBlockers({
    message,
    channels,
    phone: input.employee.phone,
    canText: textAllowed,
    teamsRoutes: routes,
  });
  if (blocked) return { error: blocked };

  if (!(await claim(input.packet))) return { error: "A send is already in progress. Wait a moment and look at the result before trying again." };

  const messageSaved = await supabase.from("employee_day_packets").update({ message }).eq("id", input.packet.id);
  if (migrationMissing(messageSaved.error)) {
    await release(input.packet.id, {});
    return { error: "Run db/migrations/0090_employee_day.sql in the Supabase SQL editor, then try again." };
  }

  let sms: "sent" | "skipped" | "failed" = channels.includes("sms") ? "failed" : "skipped";
  let teams: "sent" | "skipped" | "failed" = channels.includes("teams") ? "failed" : "skipped";
  let quoId: string | null = null;
  let teamsVia: string | null = null;
  const problems: string[] = [];

  if (channels.includes("sms")) {
    if (!textAllowed) {
      sms = "skipped";
      problems.push("The text was not sent: that mobile is opted out or has no text consent.");
    } else {
      const result = await sendQuoText(input.employee.phone, message);
      if (result.ok) {
        sms = "sent";
        quoId = result.id ?? null;
      } else {
        sms = "failed";
        problems.push(result.maybeSent ? `${result.error} Check Quo before you press Send again.` : (result.error ?? "The text was not sent."));
      }
    }
  }

  if (channels.includes("teams") && routes.length > 0) {
    const cardInput = {
      employeeName: input.employee.name,
      dateLabel: dateLabel(input.packet.workDate),
      stops: input.packet.stops as BuiltStop[],
      checklistUrl: checklistLink(input.packet.token),
      message,
      employeeUpn: input.employee.teamsUpn,
    };
    const result = await deliverEmployeeTeams(cardInput);
    if (result.ok) {
      teams = "sent";
      teamsVia = result.via;
    } else {
      teams = "failed";
      problems.push(result.error);
    }
  } else if (channels.includes("teams")) {
    teams = "failed";
    problems.push("Teams isn't set up. Add TEAMS_CHAT_SENDER_UPN, a team and channel, or TEAMS_WEBHOOK_EMPLOYEE_DAY.");
  }

  const smsOk = sms === "sent" || sms === "skipped";
  const teamsOk = teams === "sent" || teams === "skipped";
  const anySent = sms === "sent" || teams === "sent";
  const how = [
    sms === "sent" ? "text" : null,
    teams === "sent" ? `Teams (${teamsVia ?? "teams"})` : null,
  ]
    .filter(Boolean)
    .join(" and ");

  await release(input.packet.id, {
    message,
    ...(anySent
      ? {
          status: "sent",
          sent_at: new Date().toISOString(),
          ...(sms === "sent" ? { sent_sms_at: new Date().toISOString(), quo_message_id: quoId } : {}),
          ...(teams === "sent" ? { sent_teams_at: new Date().toISOString(), teams_via: teamsVia } : {}),
          send_error: problems.length ? problems.join(" ") : null,
        }
      : { send_error: problems.join(" ") || "Nothing was sent." }),
  });

  if (anySent) {
    const fresh = { ...input.packet, stops: input.packet.stops, token: input.packet.token };
    await logSend(fresh, input.employee.name, how);
  }

  if (anySent && problems.length === 0) {
    return { sent: true, detail: how === "text" ? "Text sent." : how.startsWith("Teams") ? "Sent on Teams." : "Text sent, and sent on Teams." };
  }
  if (anySent) return { sent: true, error: problems.join(" "), detail: `Sent by ${how}.` };
  if (!smsOk || !teamsOk) return { error: problems.join(" ") || "Nothing was sent." };
  return { error: problems.join(" ") || "Nothing was sent." };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isToken(value: string): boolean {
  return UUID.test(value);
}

export async function saveChecklistAnswers(input: {
  token: string;
  answers: { id: string; answer: string | null; done: boolean }[];
}): Promise<{ error?: string; saved?: boolean }> {
  if (!isToken(input.token)) return { error: "This link isn't valid." };
  const packet = await loadPacketByToken(input.token);
  if (!packet) return { error: "This link isn't valid." };
  const items = await loadChecklistItems(packet.id);
  const allowed = new Map(items.map((item) => [item.id, item]));
  if (!checklistIdsCurrent(input.answers.map((answer) => answer.id), allowed.keys())) {
    return { error: "This checklist was rebuilt. Reload the link and enter the answers again." };
  }
  const now = new Date().toISOString();
  for (const answer of input.answers) {
    const item = allowed.get(answer.id);
    if (!item) continue;
    const text = answer.answer?.trim() ? answer.answer.trim().slice(0, 1000) : null;
    const patch: { answer: string | null; done_at?: string | null } = { answer: text };
    if (answer.done && !item.done) patch.done_at = now;
    if (!answer.done) patch.done_at = null;
    const { error } = await supabase.from("employee_day_items").update(patch).eq("id", item.id).eq("packet_id", packet.id);
    if (error) return { error: "Couldn't save. Try again in a minute." };
    item.answer = text;
    item.done = answer.done;
  }
  const { data: staff } = await supabase.from("staff").select("name, email").eq("id", packet.staffId).maybeSingle();
  const employeeName = (staff?.name as string | null)?.trim() || (staff?.email as string | undefined) || "Employee";
  await writeChecklistNote({ packet, employeeName, items });
  return { saved: true };
}
