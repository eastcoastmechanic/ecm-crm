import { describe, expect, it } from "vitest";
import {
  DONE_LOG_WINDOW_DAYS,
  QUO_SEND_STARTS_AT,
  completedByOwner,
  doneLine,
  doneLogPlan,
  isMoneyItem,
  logSectionFor,
  needsCrmLog,
  resultFor,
  shouldRetryFailedPushes,
  stateDoneBy,
  textCardSendable,
  type DoneItem,
} from "../rundown-done";

const OWNER = "owner-planner-id";
const JOB = "11111111-1111-4111-8111-111111111111";
const LEAD = "33333333-3333-4333-8333-333333333333";
const CUSTOMER = "22222222-2222-4222-8222-222222222222";
const APP = "https://crm.example.test";
const WHEN = "11/27/2026, 9:02 AM";
const NOW = new Date("2026-11-28T15:00:00.000Z");

function item(over: Partial<DoneItem> = {}): DoneItem {
  return {
    title: "Call back about the boiler",
    section: "next",
    source: null,
    job_id: null,
    lead_id: null,
    customer_id: null,
    text_draft: null,
    status: "done",
    done_at: "2026-11-27T14:02:00.000Z",
    done_by: OWNER,
    done_source: "planner",
    crm_logged_at: null,
    sent_at: null,
    ...over,
  };
}

describe("isMoneyItem", () => {
  it("money section or a money source", () => {
    expect(isMoneyItem({ section: "money", source: null })).toBe(true);
    expect(isMoneyItem({ section: "next", source: "invoice" })).toBe(true);
    expect(isMoneyItem({ section: "waiting", source: "quote" })).toBe(true);
    expect(isMoneyItem({ section: "next", source: "mass_save" })).toBe(true);
    expect(isMoneyItem({ section: "next", source: "board" })).toBe(false);
    expect(isMoneyItem({ section: "happened", source: null })).toBe(false);
  });
});

describe("completedByOwner", () => {
  it("only the plan owner's Planner id counts", () => {
    expect(completedByOwner(OWNER, OWNER)).toBe(true);
    expect(completedByOwner("someone", OWNER)).toBe(false);
    expect(completedByOwner(null, OWNER)).toBe(false);
    expect(completedByOwner(OWNER, null)).toBe(false);
    expect(completedByOwner("", "")).toBe(false);
  });
});

describe("needsCrmLog", () => {
  it("a recent Planner completion not logged yet", () => {
    expect(needsCrmLog(item(), NOW)).toBe(true);
  });
  it("skips logged, open, dropped, Grok-closed and auto-closed items", () => {
    expect(needsCrmLog(item({ crm_logged_at: "2026-11-27T14:05:00Z" }), NOW)).toBe(false);
    expect(needsCrmLog(item({ status: "open", done_at: null, done_source: null }), NOW)).toBe(false);
    expect(needsCrmLog(item({ status: "dropped" }), NOW)).toBe(false);
    expect(needsCrmLog(item({ done_source: "grok", done_by: "bot:grok" }), NOW)).toBe(false);
    expect(needsCrmLog(item({ done_source: "auto", done_by: "auto" }), NOW)).toBe(false);
  });
  it("skips completions older than the window", () => {
    const old = new Date(NOW.getTime() - (DONE_LOG_WINDOW_DAYS + 1) * 86_400_000).toISOString();
    expect(needsCrmLog(item({ done_at: old }), NOW)).toBe(false);
    expect(needsCrmLog(item({ done_at: "not a date" }), NOW)).toBe(false);
  });
});

describe("logSectionFor", () => {
  it("maps sources to the closest log section", () => {
    expect(logSectionFor(item({ source: "quo" }))).toBe("texts");
    expect(logSectionFor(item({ text_draft: { customer_id: CUSTOMER, body: "Hi" } }))).toBe("texts");
    expect(logSectionFor(item({ source: "board" }))).toBe("jobs");
    expect(logSectionFor(item({ job_id: JOB }))).toBe("jobs");
    expect(logSectionFor(item({ lead_id: LEAD }))).toBe("texts");
    expect(logSectionFor(item({ source: "email" }))).toBe("plans");
    expect(logSectionFor(item({ source: null }))).toBe("plans");
  });
});

describe("doneLine", () => {
  it("names the card and the New York time", () => {
    expect(doneLine(item(), WHEN)).toBe(`Done in Planner: Call back about the boiler (${WHEN})`);
  });
  it("text cards say the text was not sent", () => {
    const line = doneLine(item({ text_draft: { customer_id: CUSTOMER, body: "Hi" } }), WHEN);
    expect(line).toContain("not sent");
  });
});

describe("doneLogPlan", () => {
  it("someone other than Josh: nothing written", () => {
    expect(doneLogPlan(item({ done_by: "someone", job_id: JOB }), OWNER, WHEN, APP)).toEqual({ kind: "not_owner" });
    expect(resultFor({ kind: "not_owner" })).toBe("not_owner");
  });

  it("job item: a job note", () => {
    const plan = doneLogPlan(item({ job_id: JOB, source: "board" }), OWNER, WHEN, APP);
    expect(plan).toEqual({ kind: "job_note", jobId: JOB, body: `Done in Planner: Call back about the boiler (${WHEN})`, leadId: null });
    expect(resultFor(plan)).toBe("job_note");
  });

  it("money on a job: no job note (techs read it), /log only, no Teams", () => {
    const plan = doneLogPlan(item({ job_id: JOB, section: "money", source: "invoice" }), OWNER, WHEN, APP);
    expect(plan.kind).toBe("log");
    if (plan.kind !== "log") return;
    expect(plan.section).toBe("jobs");
    expect(plan.jobId).toBe(JOB);
    expect(plan.teams).toBe(false);
    expect(resultFor(plan)).toBe("money_log");
  });

  it("lead item (no job): log entry linked to the lead, posts to Teams", () => {
    const plan = doneLogPlan(item({ lead_id: LEAD }), OWNER, WHEN, APP);
    expect(plan.kind).toBe("log");
    if (plan.kind !== "log") return;
    expect(plan.section).toBe("texts");
    expect(plan.leadId).toBe(LEAD);
    expect(plan.teams).toBe(true);
    expect(plan.useLeadCustomer).toBe(true);
    expect(plan.body).toContain(`${APP}/leads`);
    expect(resultFor(plan)).toBe("lead_log");
  });

  it("lead with a customer keeps that customer", () => {
    const plan = doneLogPlan(item({ lead_id: LEAD, customer_id: CUSTOMER }), OWNER, WHEN, APP);
    expect(plan.kind === "log" && plan.customerId).toBe(CUSTOMER);
    expect(plan.kind === "log" && plan.useLeadCustomer).toBe(false);
  });

  it("lead plus job: the job note wins", () => {
    const plan = doneLogPlan(item({ lead_id: LEAD, job_id: JOB }), OWNER, WHEN, APP);
    expect(plan).toMatchObject({ kind: "job_note", jobId: JOB, leadId: LEAD });
  });

  it("money with no job: Plans section, no Teams", () => {
    const plan = doneLogPlan(item({ section: "money", source: "invoice" }), OWNER, WHEN, APP);
    expect(plan).toMatchObject({ kind: "log", section: "plans", teams: false, jobId: null });
  });

  it("money lead: no Teams either", () => {
    const plan = doneLogPlan(item({ lead_id: LEAD, source: "quote" }), OWNER, WHEN, APP);
    expect(plan).toMatchObject({ kind: "log", section: "plans", teams: false });
  });

  it("text card: Texts section with the draft's customer, says not sent", () => {
    const plan = doneLogPlan(
      item({ source: "quo", section: "waiting", text_draft: { customer_id: CUSTOMER, body: "Hi" } }),
      OWNER,
      WHEN,
      APP
    );
    expect(plan).toMatchObject({ kind: "log", section: "texts", customerId: CUSTOMER, teams: true });
    expect(plan.kind === "log" && plan.body).toContain("not sent");
  });

  it("anything else: one log entry by source", () => {
    expect(doneLogPlan(item({ source: "email" }), OWNER, WHEN, APP)).toMatchObject({ kind: "log", section: "plans", teams: true });
    expect(doneLogPlan(item({ source: "board" }), OWNER, WHEN, APP)).toMatchObject({ kind: "log", section: "jobs", jobId: null });
  });
});

describe("textCardSendable (step 4 hook)", () => {
  const text = item({ text_draft: { customer_id: CUSTOMER, body: "Hi" } });

  it("nothing is sendable until step 4 sets the start time", () => {
    expect(QUO_SEND_STARTS_AT).toBeNull();
    expect(textCardSendable(text, OWNER)).toBe(false);
  });

  it("cards completed before the start time never send", () => {
    expect(textCardSendable(text, OWNER, "2026-11-28T00:00:00Z")).toBe(false);
  });

  it("after the start time: only Josh's completions, only once, only text cards", () => {
    const start = "2026-11-27T00:00:00Z";
    expect(textCardSendable(text, OWNER, start)).toBe(true);
    expect(textCardSendable({ ...text, done_by: "someone" }, OWNER, start)).toBe(false);
    expect(textCardSendable({ ...text, sent_at: "2026-11-27T15:00:00Z" }, OWNER, start)).toBe(false);
    expect(textCardSendable({ ...text, done_source: "grok" }, OWNER, start)).toBe(false);
    expect(textCardSendable(item(), OWNER, start)).toBe(false);
  });
});

describe("stateDoneBy", () => {
  it("Planner ids become josh or someone_else; bot closes pass through", () => {
    expect(stateDoneBy({ done_by: OWNER, done_source: "planner" }, OWNER)).toBe("josh");
    expect(stateDoneBy({ done_by: "other", done_source: "planner" }, OWNER)).toBe("someone_else");
    expect(stateDoneBy({ done_by: "other", done_source: "planner" }, null)).toBe("josh");
    expect(stateDoneBy({ done_by: "bot:grok", done_source: "grok" }, OWNER)).toBe("bot:grok");
    expect(stateDoneBy({ done_by: null, done_source: null }, OWNER)).toBeNull();
  });
});

describe("shouldRetryFailedPushes", () => {
  it("only the :40 to :44 run retries failed cards", () => {
    expect(shouldRetryFailedPushes(new Date("2026-11-28T15:40:00Z"))).toBe(true);
    expect(shouldRetryFailedPushes(new Date("2026-11-28T15:44:59Z"))).toBe(true);
    expect(shouldRetryFailedPushes(new Date("2026-11-28T15:45:00Z"))).toBe(false);
    expect(shouldRetryFailedPushes(new Date("2026-11-28T15:35:00Z"))).toBe(false);
    expect(shouldRetryFailedPushes(new Date("2026-11-28T15:00:00Z"))).toBe(false);
  });
});
