// Pure rules for an employee's day: which procedure fits the job, the text Josh
// reviews, and the checklist questions the tech answers. No database and no
// sending. Prices never belong in this text.

import { JOB_TYPES } from "@/lib/job-edit-rules";
import { formatEtTime } from "@/lib/tz";

export const QUO_CONTENT_MAX = 1_600;
export const DELIVERIES = ["sms", "teams", "both"] as const;
export type Delivery = (typeof DELIVERIES)[number];
export const CHECKLIST_KINDS = ["check", "text", "number", "photo", "signoff"] as const;
export type ChecklistKind = (typeof CHECKLIST_KINDS)[number];

export type TemplateItem = {
  kind: ChecklistKind;
  required: boolean;
  label: string;
  prompt: string;
};

export type DayTemplate = {
  slug: string;
  name: string;
  jobTypes: string[];
  keywords: string[];
  position: number;
  steps: string[];
  items: TemplateItem[];
};

export type DayJob = {
  id: string;
  jobType: string | null;
  scheduledAt: string | null;
  notes: string | null;
  scope: string | null;
  lineDescriptions: string[];
  notebook: string[];
  customerName: string | null;
  customerPhone: string | null;
  address: string | null;
  accessNotes: string | null;
};

export type BuiltStop = {
  jobId: string;
  position: number;
  timeLabel: string;
  address: string;
  mapsUrl: string | null;
  customerName: string;
  customerPhone: string | null;
  work: string;
  steps: string[];
  items: TemplateItem[];
  templateSlug: string;
  templateName: string;
};

const PAYMENT_START = /^\s*(total|deposit|balance|amount due|payment|invoice)\b/i;
const PAYMENT_PHRASE = /\b(balance due|amount due|payment terms|total due)\b/i;

/** Remove prices and payment lines. Leaves trade words like "static pressure total". */
export function stripMoney(text: string): string {
  const kept: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    // A numbered step ("1. Confirm") is not the end of a sentence.
    for (const part of line.split(/(?<=(?<!\d)\.)\s+/)) {
      if (PAYMENT_START.test(part) || PAYMENT_PHRASE.test(part)) continue;
      kept.push(part);
    }
  }
  return kept
    .join("\n")
    .replace(/\$\s?\d[\d,]*(?:\.\d{2})?/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function priceInEmployeeText(text: string): boolean {
  return /\$\s?\d/.test(text);
}

export function mapsUrl(address: string | null | undefined): string | null {
  const trimmed = address?.trim();
  if (!trimmed) return null;
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(trimmed)}`;
}

export function scopeFromLineItems(lineItems: unknown): string | null {
  if (!lineItems || typeof lineItems !== "object" || Array.isArray(lineItems)) return null;
  const scope = (lineItems as { scopeOfWork?: unknown }).scopeOfWork;
  if (typeof scope !== "string") return null;
  const clean = stripMoney(scope);
  return clean || null;
}

const NAME_KEYS = ["name", "description", "label", "title", "item", "price_book_item_name"] as const;

function lineRows(lineItems: unknown): unknown[] {
  if (Array.isArray(lineItems)) return lineItems;
  if (!lineItems || typeof lineItems !== "object") return [];
  const rec = lineItems as { items?: unknown; line_items?: unknown };
  if (Array.isArray(rec.items)) return rec.items;
  if (Array.isArray(rec.line_items)) return rec.line_items;
  return [];
}

/** Names of materials and equipment on a document. Prices on those rows are ignored. */
export function lineItemNames(lineItems: unknown): string[] {
  const names: string[] = [];
  for (const row of lineRows(lineItems)) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    if (typeof rec.category === "string" && rec.category.trim().toLowerCase() === "labor") continue;
    for (const key of NAME_KEYS) {
      const value = rec[key];
      if (typeof value === "string" && value.trim()) {
        const clean = stripMoney(value);
        if (clean) names.push(clean);
        break;
      }
    }
  }
  return [...new Set(names)];
}

function item(kind: ChecklistKind, label: string, prompt: string, required = true): TemplateItem {
  return { kind, required, label, prompt };
}

const PHOTO = item(
  "photo",
  "Photos",
  "Photos taken? List them: data plate, the work area, and the finished job."
);
const SIGNOFF = item("signoff", "Customer sign-off", "Customer name for sign-off (they walked through the work).");
const OFFICE = item(
  "text",
  "For the office",
  "Anything the office needs to know? Parts used, by name and quantity only. No prices.",
  false
);

function steps(lines: string[]): string[] {
  return lines.map((line, i) => `${i + 1}. ${line}`);
}

export const DEFAULT_TEMPLATES: DayTemplate[] = [
  {
    slug: "mini-split-install",
    name: "Mini-split install",
    jobTypes: [],
    keywords: ["mini-split", "minisplit", "mini split", "ductless"],
    position: 10,
    steps: steps([
      "Confirm the head count, the rooms, and the equipment on the job before you unload.",
      "Set the outdoor pad level and clear of the roof drip line. Check the clearance the manufacturer wants.",
      "Set each indoor head level, with the drain falling the right way.",
      "Run the line set. Keep it capped until you flare, and write down the length.",
      "Flare, torque to the manufacturer spec, and pressure-test with nitrogen. No standing pressure drop.",
      "Evacuate and write the microns it held.",
      "Open the valves, set the charge for the line-set length, and run heat and cool if the weather allows.",
      "Confirm the drain, the disconnect, and the breaker.",
      "Photograph both data plates, the line set, and the finished heads.",
      "Walk the customer through the remotes and get a sign-off.",
    ]),
    items: [
      item("check", "Equipment matches the job", "Head count and rooms match what is written on the job?"),
      item("text", "Data plate", "Indoor and outdoor model and serial, from the data plate."),
      item("text", "Line set", "Line-set length and size."),
      item("number", "Vacuum", "Microns the vacuum held."),
      item("check", "Pressure test", "Nitrogen pressure test held with no drop?"),
      item("check", "Drain and power", "Condensate drain tested, and the breaker and disconnect match the unit?"),
      PHOTO,
      SIGNOFF,
      OFFICE,
    ],
  },
  {
    slug: "boiler-flush",
    name: "Boiler service / flush",
    jobTypes: [],
    keywords: ["boiler flush", "power flush", "flush the boiler", "boiler service"],
    position: 20,
    steps: steps([
      "Confirm which boiler, and that the zones are safe to isolate.",
      "Photograph the data plate and the boiler before you open it.",
      "Isolate, drain, and flush until the water runs clear. Write the cleaner if you used one.",
      "Fill, purge the air, and set the pressure.",
      "Fire the boiler. Write the incoming and outgoing temperature.",
      "Check the pumps, valves, and air vent for leaks.",
      "Photograph the finished boiler.",
      "Tell the customer what you did and get a sign-off.",
    ]),
    items: [
      item("text", "Data plate", "Boiler model and serial, from the data plate."),
      item("text", "Temperatures", "Incoming and outgoing temperature after it was fired."),
      item("text", "Cleaner", "Cleaner or inhibitor used, by name. Write none if you didn't add one."),
      item("text", "Pressure", "Pressure after the fill."),
      item("check", "Leaks", "Pumps, valves, and the air vent checked for leaks?"),
      PHOTO,
      SIGNOFF,
      OFFICE,
    ],
  },
  {
    slug: "altherma",
    name: "Altherma",
    jobTypes: [],
    keywords: ["altherma"],
    position: 30,
    steps: steps([
      "Confirm the indoor and outdoor model numbers against the job before you start.",
      "Check the outdoor clearances, the coil, and the condensate.",
      "Check the flow or the temperature difference across the heat exchanger and write the numbers.",
      "Check backup heat and any error history on the controller.",
      "Check the relief, the air vent, and the system pressure.",
      "Photograph both data plates and the controller.",
      "Write what you found and get a sign-off.",
    ]),
    items: [
      item("text", "Data plate", "Indoor and outdoor model and serial, from the data plates."),
      item("text", "Flow", "Flow rate or temperature difference. Write the numbers you read."),
      item("check", "Backup heat", "Backup heat checked?"),
      item("text", "Errors", "Error history on the controller. Write none if the history was clear."),
      item("check", "Outdoor unit", "Clearances, coil, and condensate checked?"),
      PHOTO,
      SIGNOFF,
      OFFICE,
    ],
  },
  {
    slug: "pm-visit",
    name: "PM visit",
    jobTypes: ["maintenance"],
    keywords: ["tune-up", "tune up", "preventive", "maintenance visit"],
    position: 40,
    steps: steps([
      "Confirm the system and where the filter is with the customer.",
      "Inspect or replace the filter. Write the size and the condition.",
      "Inspect the indoor coil, the blower, and the condensate drain. Clear the drain.",
      "Inspect the outdoor coil and clear debris. Look at the contactor and the capacitor.",
      "Run the system. Write the temperature split or the pressures you actually read.",
      "Check the thermostat schedule and the safety controls you tested.",
      "Photograph the data plate and anything the office should see.",
      "Walk the customer through what you found and get a sign-off. Do not quote a price.",
    ]),
    items: [
      item("text", "Filter", "Filter size and condition."),
      item("text", "Readings", "Temperature split, static pressure, or the pressures you read. Write n/a if it could not be run."),
      item("check", "Drain", "Condensate drain clear and the pan dry?"),
      item("check", "Outdoor coil", "Outdoor coil clear and the contactor looked at?"),
      item("check", "Thermostat", "Thermostat schedule checked?"),
      item("text", "Data plate", "Model and serial from the data plate, if you could read it."),
      PHOTO,
      SIGNOFF,
      OFFICE,
    ],
  },
  {
    slug: "install",
    name: "Install",
    jobTypes: ["install"],
    keywords: [],
    position: 50,
    steps: steps([
      "Confirm the equipment and the scope on the job before you unload.",
      "Protect the floors and the work area.",
      "Set the equipment and make the connections the scope calls for.",
      "Pressure-test, evacuate, or fill, whichever this equipment needs. Write the numbers.",
      "Start it and confirm it runs in the mode the job asks for.",
      "Photograph the data plates and the finished work.",
      "Clean up, walk the customer through it, and get a sign-off.",
    ]),
    items: [
      item("check", "Scope", "The equipment on the truck matches the scope on the job?"),
      item("text", "Data plate", "Model and serial from each data plate."),
      item("text", "Test numbers", "Pressure, microns, or fill pressure. Write what you measured."),
      item("check", "Runs", "It starts and runs in the mode the job asks for?"),
      PHOTO,
      SIGNOFF,
      OFFICE,
    ],
  },
  {
    slug: "service-call",
    name: "Service call",
    jobTypes: ["service", "repair", "warranty"],
    keywords: [],
    position: 60,
    steps: steps([
      "Read the complaint on the job and confirm it in the customer's words.",
      "Make the system safe before you open panels.",
      "Find the cause. Write what you tested and what you found.",
      "Do the repair written on the job. If it needs a price or a part you don't have, call the office. Do not quote a price.",
      "Run the system and write the readings.",
      "Photograph the data plate and the repair.",
      "Tell the customer what you did and get a sign-off.",
    ]),
    items: [
      item("text", "Complaint", "The complaint in the customer's words."),
      item("text", "Findings", "What did you find? Write what you tested."),
      item("text", "Readings", "Readings you took (temperatures, amps, pressures). Write n/a if you could not run it."),
      item("text", "Repair", "What you did, and any part used, by name and quantity. No prices."),
      item("text", "Data plate", "Model and serial from the data plate, if this visit identified the unit."),
      PHOTO,
      SIGNOFF,
      OFFICE,
    ],
  },
];

function keywordHit(haystack: string, keyword: string): boolean {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return false;
  return haystack.includes(needle);
}

/** Highest score wins. A keyword match beats a plain job-type match. Ties go to the earlier template. */
export function matchTemplate(input: { jobType: string | null; haystack: string }, templates: DayTemplate[]): DayTemplate {
  const list = templates.length > 0 ? templates : DEFAULT_TEMPLATES;
  const haystack = input.haystack.toLowerCase();
  const jobType = (input.jobType ?? "").toLowerCase();
  let best = list[0];
  let bestScore = -1;
  for (const template of list) {
    let score = 0;
    if (jobType && template.jobTypes.includes(jobType)) score += 3;
    for (const keyword of template.keywords) {
      if (keywordHit(haystack, keyword)) score += 10;
    }
    if (score > bestScore || (score === bestScore && template.position < best.position)) {
      best = template;
      bestScore = score;
    }
  }
  if (bestScore > 0) return best;
  return list.find((t) => t.slug === "service-call") ?? list[0];
}

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

export function buildStop(job: DayJob, template: DayTemplate, position: number): BuiltStop {
  const notes = job.notes ? stripMoney(job.notes) : "";
  const scope = job.scope ? stripMoney(job.scope) : "";
  const notebook = job.notebook.map((n) => stripMoney(n)).filter(Boolean);
  const names = job.lineDescriptions.map((n) => stripMoney(n)).filter(Boolean);
  const parts = [notes, scope ? `Scope: ${scope}` : "", notebook.length ? `Notebook: ${notebook.join(" ")}` : ""]
    .map((p) => p.trim())
    .filter(Boolean);
  const work = parts.join("\n").trim() || template.name;

  const items: TemplateItem[] = [];
  if (notes || scope) {
    items.push(
      item("text", "Work on this job", `Confirm this is the work: ${clip([notes, scope].filter(Boolean).join(" "), 240)}`)
    );
  }
  if (job.accessNotes?.trim()) {
    items.push(
      item("text", "Access", `Access note: ${clip(stripMoney(job.accessNotes), 200)}. Could you get in? Write the problem if you could not.`)
    );
  }
  if (names.length > 0) {
    items.push(
      item("check", "Materials named on the job", `Bring or confirm these, with no prices: ${names.join("; ")}.`)
    );
  }
  items.push(
    ...template.items.map((row) => ({
      ...row,
      label: stripMoney(row.label),
      prompt: stripMoney(row.prompt),
    }))
  );

  const when = job.scheduledAt ? formatEtTime(job.scheduledAt) : "Time not set";
  return stripStopForEmployee({
    jobId: job.id,
    position,
    timeLabel: when,
    address: job.address?.trim() || "No address on the job",
    mapsUrl: mapsUrl(job.address),
    customerName: job.customerName?.trim() || "Customer not set",
    customerPhone: job.customerPhone?.trim() || null,
    work,
    steps: template.steps.map((step) => stripMoney(step)),
    items,
    templateSlug: template.slug,
    templateName: template.name,
  });
}

/** A stop safe to show a tech: procedure text is stripped again, in case a saved procedure has a price. */
export function stripStopForEmployee(stop: BuiltStop): BuiltStop {
  return {
    ...stop,
    work: stripMoney(stop.work),
    steps: stop.steps.map((step) => stripMoney(step)).filter(Boolean),
    items: stop.items
      .map((row) => ({ ...row, label: stripMoney(row.label), prompt: stripMoney(row.prompt) }))
      .filter((row) => row.label && row.prompt),
  };
}

/** True when every submitted checklist id still belongs to this day. A rebuild replaces the ids. */
export function checklistIdsCurrent(submittedIds: string[], currentIds: Iterable<string>): boolean {
  if (submittedIds.length === 0) return false;
  const current = new Set(currentIds);
  return submittedIds.every((id) => current.has(id));
}

/** Planner cards whose id is already on a CRM job are not offered as a new job. */
export function tasksWithoutJobs<T extends { id: string }>(tasks: T[], jobTaskIds: Iterable<string>): T[] {
  const linked = new Set(jobTaskIds);
  return tasks.filter((task) => task.id && !linked.has(task.id));
}

export type DayMessageInput = {
  employeeName: string;
  dateLabel: string;
  stops: BuiltStop[];
  checklistUrl: string;
};

function stopBlock(stop: BuiltStop, detail: "full" | "steps" | "short"): string {
  const lines = [
    `${stop.position}. ${stop.timeLabel} — ${stop.templateName}`,
    stop.address,
    stop.mapsUrl ? `Map: ${stop.mapsUrl}` : "",
    `Customer: ${stop.customerName}${stop.customerPhone ? `, ${stop.customerPhone}` : ""}`,
    `Work: ${stop.work.replace(/\n/g, " ")}`,
  ];
  if (detail === "full" || detail === "steps") {
    lines.push("Steps:", ...stop.steps);
  }
  if (detail === "full") {
    lines.push("Checklist:");
    for (const item of stop.items) lines.push(`- ${item.prompt}`);
  }
  if (detail === "steps") lines.push("Checklist questions are on the link above.");
  return lines.filter(Boolean).join("\n");
}

function dayHeader(input: DayMessageInput, note: string | null): string {
  return [
    `East Coast Mechanical — ${input.dateLabel}`,
    `${input.employeeName}'s day`,
    note,
    `Checklist: ${input.checklistUrl}`,
    "",
  ]
    .filter((line) => line !== null)
    .join("\n");
}

/** The full day, including every step and every question. May be longer than one text. */
export function buildDayMessage(input: DayMessageInput): string {
  return `${dayHeader(input, null)}${input.stops.map((stop) => stopBlock(stop, "full")).join("\n\n")}`.trim();
}

/** Steps stay, and the questions are left on the checklist link. */
export function stepsDayMessage(input: DayMessageInput): string {
  return `${dayHeader(input, null)}${input.stops.map((stop) => stopBlock(stop, "steps")).join("\n\n")}`.trim();
}

/** A shorter text that still names every stop and keeps the checklist link. */
export function shortDayMessage(input: DayMessageInput): string {
  return `${dayHeader(input, "Steps and the questions to answer are on the checklist.")}${input.stops.map((stop) => stopBlock(stop, "short")).join("\n\n")}`.trim();
}

/**
 * Full text when it fits in one Quo message. Otherwise keep the steps and point
 * at the checklist for the questions. The short form is only when the steps
 * themselves do not fit.
 */
export function fitEmployeeText(full: string, input: DayMessageInput): string {
  if (full.length <= QUO_CONTENT_MAX) return full;
  const withSteps = stepsDayMessage(input);
  if (withSteps.length <= QUO_CONTENT_MAX) return withSteps;
  const short = shortDayMessage(input);
  if (short.length <= QUO_CONTENT_MAX) return short;
  return `${short.slice(0, QUO_CONTENT_MAX - 1).trimEnd()}…`;
}

export function channelsFor(delivery: Delivery): ("sms" | "teams")[] {
  if (delivery === "both") return ["sms", "teams"];
  if (delivery === "teams") return ["teams"];
  return ["sms"];
}

export type TeamsRoute =
  | { kind: "graph_chat"; senderUpn: string }
  | { kind: "graph_channel"; teamId: string; channelId: string }
  | { kind: "webhook"; envKey: "TEAMS_WEBHOOK_EMPLOYEE_DAY" | "TEAMS_WEBHOOK_DISPATCH" };

export function teamsRoutes(env: {
  graphConfigured: boolean;
  employeeUpn: string | null;
  senderUpn: string | null;
  teamId: string | null;
  channelId: string | null;
  employeeWebhook: boolean;
  dispatchWebhook: boolean;
}): TeamsRoute[] {
  const routes: TeamsRoute[] = [];
  if (env.graphConfigured && env.employeeUpn && env.senderUpn) {
    routes.push({ kind: "graph_chat", senderUpn: env.senderUpn });
  }
  if (env.graphConfigured && env.teamId && env.channelId) {
    routes.push({ kind: "graph_channel", teamId: env.teamId, channelId: env.channelId });
  }
  if (env.employeeWebhook) routes.push({ kind: "webhook", envKey: "TEAMS_WEBHOOK_EMPLOYEE_DAY" });
  else if (env.dispatchWebhook) routes.push({ kind: "webhook", envKey: "TEAMS_WEBHOOK_DISPATCH" });
  return routes;
}

/**
 * Why this send must not go out. Null means the channels can be tried.
 * A price in the text blocks every channel. An opted-out mobile blocks SMS only
 * when SMS is the only channel; combined delivery reports the SMS block from the sender.
 */
export function sendBlockers(input: {
  message: string;
  channels: ("sms" | "teams")[];
  phone: string | null;
  canText: boolean;
  teamsRoutes: TeamsRoute[];
}): string | null {
  const message = input.message.trim();
  if (!message) return "The text is empty.";
  if (priceInEmployeeText(message)) return "Take the prices out before sending. Employee texts can't include prices.";
  if (input.channels.includes("sms")) {
    if (!input.phone?.trim()) return "Add a mobile number for this employee first.";
    if (message.length > QUO_CONTENT_MAX) return `The text is over ${QUO_CONTENT_MAX} characters. Shorten it, then send.`;
    if (!input.canText && !input.channels.includes("teams")) {
      return "That mobile is opted out or has no text consent, so the text was not sent.";
    }
  }
  if (input.channels.includes("teams") && input.teamsRoutes.length === 0 && !input.channels.includes("sms")) {
    return "Teams isn't set up. Add TEAMS_CHAT_SENDER_UPN, a team and channel, or TEAMS_WEBHOOK_EMPLOYEE_DAY.";
  }
  if (input.channels.includes("teams") && input.teamsRoutes.length === 0 && input.channels.includes("sms") && !input.canText) {
    return "The text can't go: the mobile is opted out, and Teams isn't set up.";
  }
  return null;
}

export function checklistNote(input: {
  employeeName: string;
  dateLabel: string;
  items: { label: string; prompt: string; answer: string | null; done: boolean }[];
}): string {
  const lines = [`Employee checklist, ${input.dateLabel}, ${input.employeeName}`];
  for (const item of input.items) {
    const answer = item.answer?.trim();
    if (answer) lines.push(`${item.label}: ${stripMoney(answer)}`);
    else if (item.done) lines.push(`${item.label}: done`);
    else lines.push(`${item.label}: not done`);
  }
  return lines.join("\n").slice(0, 4000);
}

export function parseTemplateItems(text: string): TemplateItem[] | { error: string } {
  const items: TemplateItem[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const parts = line.split("|").map((p) => p.trim());
    if (parts.length < 4) return { error: `Each checklist line needs kind, yes/no, label, and the question. Check: ${line}` };
    const [kindRaw, requiredRaw, label, ...rest] = parts;
    const kind = kindRaw.toLowerCase();
    if (!CHECKLIST_KINDS.includes(kind as ChecklistKind)) {
      return { error: `Checklist kind must be check, text, number, photo, or signoff. "${kindRaw}" isn't one of those.` };
    }
    const requiredWord = requiredRaw.toLowerCase();
    if (requiredWord !== "yes" && requiredWord !== "no") {
      return { error: `The second column is yes or no (required). Check: ${line}` };
    }
    const prompt = rest.join(" | ").trim();
    if (!label || !prompt) return { error: `Each checklist line needs a label and a question. Check: ${line}` };
    items.push({ kind: kind as ChecklistKind, required: requiredWord === "yes", label, prompt });
  }
  if (items.length === 0) return { error: "Add at least one checklist question." };
  return items;
}

export function formatTemplateItems(items: TemplateItem[]): string {
  return items.map((i) => `${i.kind} | ${i.required ? "yes" : "no"} | ${i.label} | ${i.prompt}`).join("\n");
}

export function parseSteps(text: string): string[] | { error: string } {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return { error: "Add at least one step." };
  return lines.map((line, index) => (/^\d+\.\s/.test(line) ? line : `${index + 1}. ${line}`));
}

export function parseJobTypes(text: string): string[] | { error: string } {
  const picked = text
    .split(/[,\s]+/)
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  const allowed = new Set<string>(JOB_TYPES);
  const bad = picked.filter((p) => !allowed.has(p));
  if (bad.length > 0) return { error: `Job type must be ${JOB_TYPES.join(", ")}. "${bad[0]}" isn't one of those.` };
  return [...new Set(picked)];
}

export function isDelivery(value: string): value is Delivery {
  return (DELIVERIES as readonly string[]).includes(value);
}

/** Adaptive Card 1.4. The edited text is first, then each stop's steps and questions. */
export function employeeDayCard(input: DayMessageInput & { message: string }): Record<string, unknown> {
  const body: Record<string, unknown>[] = [
    { type: "TextBlock", text: `${input.employeeName} — ${input.dateLabel}`, weight: "Bolder", size: "Medium", wrap: true },
    { type: "TextBlock", text: stripMoney(input.message.trim()), wrap: true },
  ];
  for (const stop of input.stops.map(stripStopForEmployee)) {
    body.push({
      type: "TextBlock",
      text: `${stop.position}. ${stop.timeLabel} — ${stop.address}`,
      weight: "Bolder",
      wrap: true,
      separator: true,
    });
    body.push({ type: "TextBlock", text: stop.work, wrap: true });
    body.push({ type: "TextBlock", text: stop.steps.join("\n"), wrap: true });
    body.push({
      type: "TextBlock",
      text: stop.items.map((i) => `• ${i.prompt}`).join("\n"),
      wrap: true,
    });
  }
  return {
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    type: "AdaptiveCard",
    version: "1.4",
    body,
    actions: [{ type: "Action.OpenUrl", title: "Open the checklist", url: input.checklistUrl }],
  };
}
