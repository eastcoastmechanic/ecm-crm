"use server";

import { revalidatePath } from "next/cache";
import { supabase } from "@/lib/supabase";
import { requireOffice } from "@/lib/require-role";
import { getMyStaffId } from "@/lib/job-access";
import { assignJobToStaff } from "../jobs/actions";
import { syncJobToGraph } from "@/lib/graph-connector";
import { scheduleJobOneNote } from "@/lib/onenote-sync";
import { syncJobToPlanner } from "@/lib/planner-connector";
import { JOB_TYPES } from "@/lib/job-edit-rules";
import { parseEtLocal } from "@/lib/tz";
import { stripMoney, isDelivery, parseJobTypes, parseSteps, parseTemplateItems } from "@/lib/employee-day";
import { MIGRATION_HINT, loadDayJobs, loadEmployees, phoneProblem, saveBuiltDay } from "@/lib/employee-day-store";
import { sendEmployeePacket, type DaySendResult } from "@/lib/employee-day-send";

export type DayFormState = DaySendResult & { saved?: boolean };

function dateKey(value: string): string | null {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

export async function buildEmployeeDay(_prev: DayFormState, formData: FormData): Promise<DayFormState> {
  try {
    await requireOffice();
  } catch {
    return { error: "Not allowed." };
  }
  const staffId = String(formData.get("staff_id") ?? "");
  const workDate = dateKey(String(formData.get("work_date") ?? ""));
  if (!staffId || !workDate) return { error: "Pick a person and a day." };
  const { employees, migration } = await loadEmployees();
  if (migration) return { error: MIGRATION_HINT };
  const employee = employees.find((row) => row.id === staffId && row.active);
  if (!employee) return { error: "That person isn't on the active list." };
  const { assigned } = await loadDayJobs(workDate, staffId);
  const saved = await saveBuiltDay({
    staffId,
    employeeName: employee.name,
    workDate,
    jobs: assigned,
    createdBy: await getMyStaffId(),
  });
  if (saved.error) return { error: saved.error };
  revalidatePath("/employee-day");
  return { saved: true };
}

export async function sendEmployeeDay(_prev: DayFormState, formData: FormData): Promise<DayFormState> {
  try {
    await requireOffice();
  } catch {
    return { error: "Not allowed." };
  }
  const packetId = String(formData.get("packet_id") ?? "");
  const message = String(formData.get("message") ?? "");
  if (!packetId) return { error: "Build the day before you send it." };
  const { data, error } = await supabase
    .from("employee_day_packets")
    .select("id, staff_id, work_date, token, message, stops, status, sent_at, sent_sms_at, sent_teams_at, teams_via, send_error, quo_message_id, updated_at, send_claimed_at")
    .eq("id", packetId)
    .maybeSingle();
  if (error || !data) return { error: "That day isn't saved. Build it again." };
  const { employees } = await loadEmployees();
  const employee = employees.find((row) => row.id === data.staff_id);
  if (!employee) return { error: "That person is no longer on the list." };
  const result = await sendEmployeePacket({
    packet: {
      id: data.id,
      staffId: data.staff_id,
      workDate: data.work_date,
      token: data.token,
      message: data.message,
      stops: Array.isArray(data.stops) ? data.stops : [],
      status: data.status,
      sentAt: data.sent_at,
      sentSmsAt: data.sent_sms_at,
      sentTeamsAt: data.sent_teams_at,
      teamsVia: data.teams_via,
      sendError: data.send_error,
      quoMessageId: data.quo_message_id,
      updatedAt: data.updated_at,
    },
    employee,
    message,
  });
  revalidatePath("/employee-day");
  revalidatePath("/jobs");
  return result;
}

export async function assignDayJob(_prev: DayFormState, formData: FormData): Promise<DayFormState> {
  try {
    await requireOffice();
  } catch {
    return { error: "Not allowed." };
  }
  const result = await assignJobToStaff(String(formData.get("job_id") ?? ""), String(formData.get("staff_id") ?? "") || null);
  if (result.error) return { error: result.error };
  revalidatePath("/employee-day");
  revalidatePath("/dispatch");
  return { saved: true };
}

export async function saveEmployee(_prev: DayFormState, formData: FormData): Promise<DayFormState> {
  try {
    await requireOffice();
  } catch {
    return { error: "Not allowed." };
  }
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const phone = String(formData.get("phone") ?? "").trim();
  const teamsUpn = String(formData.get("teams_upn") ?? "").trim();
  const delivery = String(formData.get("day_delivery") ?? "");
  const active = formData.get("active") === "yes";
  if (!id) return { error: "Missing person." };
  if (!name) return { error: "Name is required." };
  if (!isDelivery(delivery)) return { error: "Pick text, Teams, or both." };
  const phoneError = phoneProblem(phone);
  if (phoneError) return { error: phoneError };
  const { error } = await supabase
    .from("staff")
    .update({
      name,
      phone: phone || null,
      teams_upn: teamsUpn || null,
      day_delivery: delivery,
      active,
    })
    .eq("id", id);
  if (error) return { error: error.code === "42703" || error.code === "PGRST204" ? MIGRATION_HINT : "Couldn't save that person." };
  revalidatePath("/employee-day");
  return { saved: true };
}

export async function addEmployee(_prev: DayFormState, formData: FormData): Promise<DayFormState> {
  try {
    await requireOffice();
  } catch {
    return { error: "Not allowed." };
  }
  const name = String(formData.get("name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const phone = String(formData.get("phone") ?? "").trim();
  const teamsUpn = String(formData.get("teams_upn") ?? "").trim();
  const role = String(formData.get("role") ?? "tech");
  const delivery = String(formData.get("day_delivery") ?? "sms");
  if (!name) return { error: "Name is required." };
  if (!email.includes("@")) return { error: "Email is required. Use their Microsoft sign-in if that's the address you have." };
  if (role !== "tech" && role !== "office") return { error: "Role is tech or office." };
  if (!isDelivery(delivery)) return { error: "Pick text, Teams, or both." };
  const phoneError = phoneProblem(phone);
  if (phoneError) return { error: phoneError };
  const { error } = await supabase.from("staff").insert({
    name,
    email,
    role,
    phone: phone || null,
    teams_upn: teamsUpn || null,
    day_delivery: delivery,
    active: true,
  });
  if (error) return { error: error.code === "42703" || error.code === "PGRST204" ? MIGRATION_HINT : "Couldn't add that person." };
  revalidatePath("/employee-day");
  return { saved: true };
}

export async function createJobFromBoard(_prev: DayFormState, formData: FormData): Promise<DayFormState> {
  try {
    await requireOffice();
  } catch {
    return { error: "Not allowed." };
  }
  const customerId = String(formData.get("customer_id") ?? "");
  const propertyId = String(formData.get("property_id") ?? "");
  const staffId = String(formData.get("staff_id") ?? "");
  const jobType = String(formData.get("job_type") ?? "");
  const when = parseEtLocal(String(formData.get("scheduled_at") ?? ""));
  const notes = stripMoney(String(formData.get("notes") ?? "")).slice(0, 2000);
  if (!customerId || !propertyId) return { error: "Pick the customer and the address. Nothing is created until those are filled in." };
  if (!JOB_TYPES.includes(jobType as (typeof JOB_TYPES)[number])) return { error: "Pick a job type." };
  if (!when) return { error: "Pick a date and time (New York)." };
  const { data: property } = await supabase.from("properties").select("id, customer_id").eq("id", propertyId).maybeSingle();
  if (!property || property.customer_id !== customerId) return { error: "That address doesn't belong to that customer." };
  const { data: job, error } = await supabase
    .from("jobs")
    .insert({
      customer_id: customerId,
      property_id: propertyId,
      job_type: jobType,
      status: "scheduled",
      scheduled_at: when.toISOString(),
      notes: notes || null,
      created_via: "manual",
    })
    .select("id")
    .single();
  if (error || !job) return { error: "Couldn't create the job. Try again." };
  if (staffId) {
    const assigned = await assignJobToStaff(job.id, staffId);
    if (assigned.error) return { error: assigned.error };
  }
  try {
    await syncJobToPlanner(job.id, "scheduled", { note: true });
    await syncJobToGraph(job.id);
    scheduleJobOneNote(job.id);
  } catch (err) {
    console.error("[employee-day] job created, follow-up sync failed:", err instanceof Error ? err.name : "error");
  }
  revalidatePath("/employee-day");
  revalidatePath("/dispatch");
  revalidatePath("/jobs");
  return { saved: true, detail: "Job created and put on this day." };
}

export async function saveProcedure(_prev: DayFormState, formData: FormData): Promise<DayFormState> {
  try {
    await requireOffice();
  } catch {
    return { error: "Not allowed." };
  }
  const slug = String(formData.get("slug") ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-|-$/g, "");
  const name = String(formData.get("name") ?? "").trim();
  const jobTypes = parseJobTypes(String(formData.get("job_types") ?? ""));
  const steps = parseSteps(String(formData.get("steps") ?? ""));
  const items = parseTemplateItems(String(formData.get("items") ?? ""));
  const keywords = String(formData.get("keywords") ?? "")
    .split(",")
    .map((word) => word.trim().toLowerCase())
    .filter(Boolean)
    .slice(0, 12);
  const position = Number(formData.get("position") ?? 0);
  if (!slug || !name) return { error: "Name is required." };
  if ("error" in jobTypes) return { error: jobTypes.error };
  if ("error" in steps) return { error: steps.error };
  if ("error" in items) return { error: items.error };
  const { error } = await supabase.from("employee_day_templates").upsert(
    {
      slug,
      name,
      job_types: jobTypes,
      keywords,
      position: Number.isFinite(position) ? position : 0,
      steps,
      items,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "slug" }
  );
  if (error) return { error: error.code === "42P01" || error.code === "PGRST205" ? MIGRATION_HINT : "Couldn't save that procedure." };
  revalidatePath("/employee-day/templates");
  revalidatePath("/employee-day");
  return { saved: true };
}
