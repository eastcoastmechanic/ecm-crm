// Database side of Employee Day. The wording rules live in lib/employee-day.ts.
// Sending lives in lib/employee-day-send.ts. If SQL 0090 has not been run, reads
// fall back and writes return an error instead of throwing.

import { randomUUID } from "node:crypto";
import { supabase } from "@/lib/supabase";
import { isMissingTable } from "@/lib/checklist-rules";
import { phoneKey } from "@/lib/phone";
import { etDateAtHour, etDayRange, formatEtDate, formatEtTime } from "@/lib/tz";
import { ensureChecklists } from "@/lib/job-checklist";
import { scheduleJobLogSync } from "@/lib/job-log";
import { scheduleJobOneNote } from "@/lib/onenote-sync";
import {
  DEFAULT_TEMPLATES,
  buildDayMessage,
  buildStop,
  checklistNote,
  fitEmployeeText,
  isDelivery,
  lineItemNames,
  matchTemplate,
  scopeFromLineItems,
  stripMoney,
  type BuiltStop,
  type ChecklistKind,
  type DayJob,
  type DayTemplate,
  type Delivery,
  type TemplateItem,
} from "@/lib/employee-day";

export const MIGRATION_HINT = "Run db/migrations/0090_employee_day.sql in the Supabase SQL editor, then reload this page.";

export type EmployeeRow = {
  id: string;
  name: string;
  email: string;
  role: string;
  phone: string | null;
  teamsUpn: string | null;
  delivery: Delivery;
  active: boolean;
};

export type PacketRow = {
  id: string;
  staffId: string;
  workDate: string;
  token: string;
  message: string;
  stops: BuiltStop[];
  status: string;
  sentAt: string | null;
  sentSmsAt: string | null;
  sentTeamsAt: string | null;
  teamsVia: string | null;
  sendError: string | null;
  quoMessageId: string | null;
  updatedAt: string;
};

type DbError = { code?: string; message?: string } | null;

export function migrationMissing(error: DbError): boolean {
  if (!error) return false;
  if (isMissingTable(error)) return true;
  return error.code === "42703" || error.code === "PGRST204" || /column .* does not exist/i.test(error.message ?? "");
}

export function appBase(): string {
  return (process.env.NEXT_PUBLIC_APP_URL ?? "https://ecm-crm.vercel.app").replace(/\/$/, "");
}

export function checklistLink(token: string): string {
  return `${appBase()}/day/${token}`;
}

export function dateLabel(workDate: string): string {
  const when = etDateAtHour(workDate, 12);
  if (!when) return workDate;
  return formatEtDate(when, { weekday: "short", month: "short", day: "numeric" });
}

function asTemplates(rows: {
  slug: string;
  name: string;
  job_types: string[] | null;
  keywords: string[] | null;
  position: number;
  steps: unknown;
  items: unknown;
}[]): DayTemplate[] {
  return rows.map((row) => ({
    slug: row.slug,
    name: row.name,
    jobTypes: row.job_types ?? [],
    keywords: row.keywords ?? [],
    position: row.position,
    steps: Array.isArray(row.steps) ? row.steps.filter((s): s is string => typeof s === "string") : [],
    items: Array.isArray(row.items) ? (row.items as TemplateItem[]) : [],
  }));
}

export async function loadTemplates(): Promise<{ templates: DayTemplate[]; migration: boolean }> {
  const { data, error } = await supabase
    .from("employee_day_templates")
    .select("slug, name, job_types, keywords, position, steps, items")
    .order("position", { ascending: true });
  if (migrationMissing(error)) return { templates: DEFAULT_TEMPLATES, migration: true };
  if (error) return { templates: DEFAULT_TEMPLATES, migration: false };
  const rows = data ?? [];
  if (rows.length === 0) {
    const seeded = DEFAULT_TEMPLATES.map((t) => ({
      slug: t.slug,
      name: t.name,
      job_types: t.jobTypes,
      keywords: t.keywords,
      position: t.position,
      steps: t.steps,
      items: t.items,
    }));
    const { error: insertError } = await supabase.from("employee_day_templates").insert(seeded);
    if (insertError && !migrationMissing(insertError)) {
      console.error("[employee-day] starter procedures were not saved:", insertError.code ?? "error");
    }
    return { templates: DEFAULT_TEMPLATES, migration: migrationMissing(insertError) };
  }
  return { templates: asTemplates(rows as Parameters<typeof asTemplates>[0]), migration: false };
}

export async function loadEmployees(): Promise<{ employees: EmployeeRow[]; migration: boolean }> {
  const full = await supabase
    .from("staff")
    .select("id, name, email, role, phone, teams_upn, day_delivery, active")
    .order("name", { ascending: true });
  if (migrationMissing(full.error)) {
    const basic = await supabase.from("staff").select("id, name, email, role").order("name", { ascending: true });
    const employees = (basic.data ?? []).map((row) => ({
      id: row.id as string,
      name: (row.name as string | null)?.trim() || (row.email as string),
      email: row.email as string,
      role: row.role as string,
      phone: null,
      teamsUpn: null,
      delivery: "sms" as const,
      active: true,
    }));
    return { employees, migration: true };
  }
  const employees = (full.data ?? []).map((row) => ({
    id: row.id as string,
    name: (row.name as string | null)?.trim() || (row.email as string),
    email: row.email as string,
    role: row.role as string,
    phone: (row.phone as string | null) ?? null,
    teamsUpn: (row.teams_upn as string | null) ?? null,
    delivery: isDelivery(String(row.day_delivery ?? "")) ? (row.day_delivery as Delivery) : "sms",
    active: row.active !== false,
  }));
  return { employees, migration: false };
}

function packetFrom(row: {
  id: string;
  staff_id: string;
  work_date: string;
  token: string;
  message: string;
  stops: unknown;
  status: string;
  sent_at: string | null;
  sent_sms_at: string | null;
  sent_teams_at: string | null;
  teams_via: string | null;
  send_error: string | null;
  quo_message_id: string | null;
  updated_at: string;
}): PacketRow {
  return {
    id: row.id,
    staffId: row.staff_id,
    workDate: row.work_date,
    token: row.token,
    message: row.message,
    stops: Array.isArray(row.stops) ? (row.stops as BuiltStop[]) : [],
    status: row.status,
    sentAt: row.sent_at,
    sentSmsAt: row.sent_sms_at,
    sentTeamsAt: row.sent_teams_at,
    teamsVia: row.teams_via,
    sendError: row.send_error,
    quoMessageId: row.quo_message_id,
    updatedAt: row.updated_at,
  };
}

const PACKET_COLUMNS =
  "id, staff_id, work_date, token, message, stops, status, sent_at, sent_sms_at, sent_teams_at, teams_via, send_error, quo_message_id, updated_at";

type Rel<T> = T | T[] | null;
function one<T>(value: Rel<T>): T | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

export type DayJobSummary = {
  id: string;
  timeLabel: string;
  customer: string;
  address: string;
  jobType: string | null;
  assignedStaffId: string | null;
};

/** Jobs on a New York date, plus the detail an assigned job needs for a day packet. */
export async function loadDayJobs(workDate: string, staffId: string): Promise<{ assigned: DayJob[]; summaries: DayJobSummary[] }> {
  const range = etDayRange(workDate);
  const { data: rows } = await supabase
    .from("jobs")
    .select("id, job_type, scheduled_at, notes, document_id, assigned_staff_id, customers(name, phone), properties(address, access_notes)")
    .neq("status", "cancelled")
    .gte("scheduled_at", range.start.toISOString())
    .lt("scheduled_at", range.end.toISOString())
    .order("scheduled_at", { ascending: true });
  const jobs = (rows ?? []) as {
    id: string;
    job_type: string | null;
    scheduled_at: string | null;
    notes: string | null;
    document_id: string | null;
    assigned_staff_id: string | null;
    customers: Rel<{ name: string | null; phone: string | null }>;
    properties: Rel<{ address: string | null; access_notes: string | null }>;
  }[];
  const summaries: DayJobSummary[] = jobs.map((job) => ({
    id: job.id,
    timeLabel: job.scheduled_at ? formatEtTime(job.scheduled_at) : "Time not set",
    customer: one(job.customers)?.name?.trim() || "Customer not set",
    address: one(job.properties)?.address?.trim() || "No address",
    jobType: job.job_type,
    assignedStaffId: job.assigned_staff_id,
  }));
  const mine = jobs.filter((job) => job.assigned_staff_id === staffId);
  if (mine.length === 0) return { assigned: [], summaries };

  const ids = mine.map((job) => job.id);
  const docIds = mine.map((job) => job.document_id).filter((id): id is string => Boolean(id));
  const [{ data: notes }, { data: linked }, { data: byJob }] = await Promise.all([
    supabase.from("job_notes").select("job_id, body").in("job_id", ids).order("created_at", { ascending: false }).limit(80),
    docIds.length
      ? supabase.from("documents").select("id, line_items").in("id", docIds)
      : Promise.resolve({ data: [] as { id: string; line_items: unknown }[] }),
    supabase.from("documents").select("job_id, line_items").in("job_id", ids).limit(40),
  ]);
  const notesByJob = new Map<string, string[]>();
  for (const note of notes ?? []) {
    const list = notesByJob.get(note.job_id as string) ?? [];
    if (list.length < 4 && typeof note.body === "string") list.push(stripMoney(note.body));
    notesByJob.set(note.job_id as string, list);
  }
  const docById = new Map((linked ?? []).map((doc) => [doc.id as string, doc.line_items]));
  const docByJob = new Map<string, unknown>();
  for (const doc of byJob ?? []) {
    if (!docByJob.has(doc.job_id as string)) docByJob.set(doc.job_id as string, doc.line_items);
  }
  const assigned: DayJob[] = mine.map((job) => {
    const lineItems = (job.document_id ? docById.get(job.document_id) : null) ?? docByJob.get(job.id) ?? null;
    const customer = one(job.customers);
    const property = one(job.properties);
    return {
      id: job.id,
      jobType: job.job_type,
      scheduledAt: job.scheduled_at,
      notes: job.notes,
      scope: scopeFromLineItems(lineItems),
      lineDescriptions: lineItemNames(lineItems),
      notebook: (notesByJob.get(job.id) ?? []).filter(Boolean),
      customerName: customer?.name ?? null,
      customerPhone: customer?.phone ?? null,
      address: property?.address ?? null,
      accessNotes: property?.access_notes ?? null,
    };
  });
  return { assigned, summaries };
}

export async function loadPacket(staffId: string, workDate: string): Promise<PacketRow | null> {
  const { data, error } = await supabase
    .from("employee_day_packets")
    .select(PACKET_COLUMNS)
    .eq("staff_id", staffId)
    .eq("work_date", workDate)
    .maybeSingle();
  if (error || !data) return null;
  return packetFrom(data as Parameters<typeof packetFrom>[0]);
}

export async function loadPacketByToken(token: string): Promise<PacketRow | null> {
  const { data, error } = await supabase.from("employee_day_packets").select(PACKET_COLUMNS).eq("token", token).maybeSingle();
  if (error || !data) return null;
  return packetFrom(data as Parameters<typeof packetFrom>[0]);
}

export async function saveBuiltDay(input: {
  staffId: string;
  employeeName: string;
  workDate: string;
  jobs: DayJob[];
  createdBy: string | null;
}): Promise<{ error?: string; packet?: PacketRow }> {
  if (input.jobs.length === 0) return { error: "No jobs are assigned to this person on that day." };
  const { templates, migration } = await loadTemplates();
  if (migration) return { error: MIGRATION_HINT };

  const existing = await loadPacket(input.staffId, input.workDate);
  const token = existing?.token ?? randomUUID();
  const ordered = [...input.jobs].sort((a, b) => (a.scheduledAt ?? "").localeCompare(b.scheduledAt ?? ""));
  const stops = ordered.map((job, index) => {
    const haystack = [job.jobType, job.notes, job.scope, job.lineDescriptions.join(" "), job.notebook.join(" ")].filter(Boolean).join("\n");
    const template = matchTemplate({ jobType: job.jobType, haystack }, templates);
    return buildStop(job, template, index + 1);
  });
  const messageInput = {
    employeeName: input.employeeName,
    dateLabel: dateLabel(input.workDate),
    stops,
    checklistUrl: checklistLink(token),
  };
  const message = fitEmployeeText(buildDayMessage(messageInput), messageInput);
  const now = new Date().toISOString();
  const row = {
    staff_id: input.staffId,
    work_date: input.workDate,
    token,
    message,
    stops,
    updated_at: now,
    ...(input.createdBy ? { created_by: input.createdBy } : {}),
  };

  const saved = existing
    ? await supabase.from("employee_day_packets").update(row).eq("id", existing.id).select(PACKET_COLUMNS).single()
    : await supabase.from("employee_day_packets").insert(row).select(PACKET_COLUMNS).single();
  if (migrationMissing(saved.error)) return { error: MIGRATION_HINT };
  if (saved.error || !saved.data) return { error: "Couldn't save the day. Try again." };
  const packet = packetFrom(saved.data as Parameters<typeof packetFrom>[0]);

  const { data: previous } = await supabase
    .from("employee_day_items")
    .select("job_id, label, answer, done_at")
    .eq("packet_id", packet.id);
  const kept = new Map<string, { answer: string | null; done_at: string | null }>();
  for (const item of previous ?? []) {
    kept.set(`${item.job_id ?? ""}:${item.label}`, { answer: item.answer as string | null, done_at: item.done_at as string | null });
  }
  await supabase.from("employee_day_items").delete().eq("packet_id", packet.id);
  const items = stops.flatMap((stop) =>
    stop.items.map((item, index) => {
      const prior = kept.get(`${stop.jobId}:${item.label}`);
      return {
        packet_id: packet.id,
        job_id: stop.jobId,
        stop_position: stop.position,
        item_position: index + 1,
        label: item.label,
        kind: item.kind,
        prompt: item.prompt,
        required: item.required,
        answer: prior?.answer ?? null,
        done_at: prior?.done_at ?? null,
      };
    })
  );
  const { error: itemError } = await supabase.from("employee_day_items").insert(items);
  if (itemError) return { error: "The text was saved, but the checklist questions were not. Build the day again." };

  await ensureChecklists(ordered.map((job) => ({ id: job.id, job_type: job.jobType })));
  return { packet };
}

export function phoneProblem(phone: string): string | null {
  const trimmed = phone.trim();
  if (!trimmed) return null;
  if (phoneKey(trimmed).length !== 10) return "Enter a 10-digit mobile number.";
  return null;
}

export type ChecklistItemRow = {
  id: string;
  jobId: string | null;
  stopPosition: number;
  label: string;
  kind: ChecklistKind;
  prompt: string;
  required: boolean;
  answer: string | null;
  done: boolean;
};

export async function loadChecklistItems(packetId: string): Promise<ChecklistItemRow[]> {
  const { data } = await supabase
    .from("employee_day_items")
    .select("id, job_id, stop_position, label, kind, prompt, required, answer, done_at")
    .eq("packet_id", packetId)
    .order("stop_position", { ascending: true })
    .order("item_position", { ascending: true });
  return (data ?? []).map((row) => ({
    id: row.id as string,
    jobId: (row.job_id as string | null) ?? null,
    stopPosition: row.stop_position as number,
    label: row.label as string,
    kind: row.kind as ChecklistKind,
    prompt: row.prompt as string,
    required: Boolean(row.required),
    answer: (row.answer as string | null) ?? null,
    done: Boolean(row.done_at),
  }));
}

export async function writeChecklistNote(input: {
  packet: PacketRow;
  employeeName: string;
  items: ChecklistItemRow[];
}): Promise<void> {
  const byJob = new Map<string, ChecklistItemRow[]>();
  for (const item of input.items) {
    if (!item.jobId) continue;
    const list = byJob.get(item.jobId) ?? [];
    list.push(item);
    byJob.set(item.jobId, list);
  }
  const when = dateLabel(input.packet.workDate);
  for (const [jobId, items] of byJob) {
    const body = checklistNote({
      employeeName: input.employeeName,
      dateLabel: when,
      items: items.map((item) => ({ label: item.label, prompt: item.prompt, answer: item.answer, done: item.done })),
    });
    const author = `${input.employeeName} checklist`;
    const marker = `Employee checklist, ${when}`;
    const { data: existing } = await supabase
      .from("job_notes")
      .select("id")
      .eq("job_id", jobId)
      .eq("author_name", author)
      .ilike("body", `${marker}%`)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (existing?.id) {
      await supabase.from("job_notes").update({ body }).eq("id", existing.id);
    } else {
      await supabase.from("job_notes").insert({ job_id: jobId, author_staff_id: null, author_name: author, body });
    }
    const doneLabels = items.filter((item) => item.done).map((item) => item.label);
    if (doneLabels.length > 0) {
      await supabase
        .from("job_checklist_items")
        .update({ done_at: new Date().toISOString() })
        .eq("job_id", jobId)
        .in("label", doneLabels)
        .is("done_at", null);
    }
    scheduleJobOneNote(jobId);
    scheduleJobLogSync(jobId);
  }
}
