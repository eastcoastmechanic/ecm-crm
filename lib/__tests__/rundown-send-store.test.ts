import { beforeEach, describe, expect, it, vi } from "vitest";

// A tiny stand-in for the Supabase query builder: records every call and answers from `respond`.
type Call = { table: string; op: string; payload?: unknown; filters: [string, string, unknown][] };
const calls: Call[] = [];
let respond: (call: Call) => { data: unknown; error: unknown } = () => ({ data: null, error: null });

function builder(table: string) {
  const call: Call = { table, op: "select", filters: [] };
  const chain: Record<string, unknown> = {};
  const filter = (name: string) => (col: string, val: unknown) => {
    call.filters.push([name, col, val]);
    return chain;
  };
  chain.select = () => chain;
  chain.update = (payload: unknown) => {
    call.op = "update";
    call.payload = payload;
    return chain;
  };
  chain.insert = (payload: unknown) => {
    call.op = "insert";
    call.payload = payload;
    return chain;
  };
  for (const f of ["eq", "is", "lt", "gte", "not"]) chain[f] = filter(f);
  chain.order = () => chain;
  chain.limit = () => chain;
  chain.maybeSingle = () => chain;
  chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
    calls.push(call);
    return Promise.resolve(respond(call)).then(resolve, reject);
  };
  return chain;
}

vi.mock("@/lib/supabase", () => ({ supabase: { from: (t: string) => builder(t) } }));
const canTextMock = vi.fn(async () => true);
vi.mock("@/lib/sms-consent", () => ({ canText: () => canTextMock() }));
const graphMock = vi.fn();
vi.mock("@/lib/graph-auth", () => ({ graphFetch: (...args: unknown[]) => graphMock(...args) }));
const sendMock = vi.fn();
vi.mock("@/lib/quo", () => ({
  quoApiKey: () => (process.env.QUO_API_KEY ? "k" : null),
  sendQuoText: (...args: unknown[]) => sendMock(...args),
}));
const alertMock = vi.fn(async (alert: unknown) => void alert);
const moneyMock = vi.fn(async (alert: unknown) => void alert);
vi.mock("@/lib/notify-owner", () => ({
  notifyOwnerOfSystemProblem: (a: unknown) => alertMock(a),
  notifyOwnerOfMoney: (a: unknown) => moneyMock(a),
}));

import { sendApprovedText, type SendRow } from "../rundown-send-store";
import { TEXT_DRAFT_END, TEXT_DRAFT_START } from "../rundown-rules";

const OWNER = "owner-planner-id";
const CUSTOMER = "22222222-2222-4222-8222-222222222222";
const ENABLED = "2026-11-28T12:00:00.000Z";

function row(over: Partial<SendRow> = {}): SendRow {
  return {
    id: "item-1",
    title: "Reply about Tuesday",
    section: "waiting",
    source: "quo",
    job_id: null,
    lead_id: null,
    customer_id: CUSTOMER,
    text_draft: { customer_id: CUSTOMER, body: "Grok's draft" },
    status: "done",
    done_at: new Date().toISOString(),
    done_by: OWNER,
    done_source: "planner",
    sent_at: null,
    planner_task_id: "task-1",
    send_claimed_at: null,
    send_attempts: 0,
    send_error: null,
    ...over,
  };
}

const card = (body: string) =>
  new Response(JSON.stringify({ description: `${TEXT_DRAFT_START}\n${body}\n${TEXT_DRAFT_END}` }), { status: 200 });

function happyDb(customer: unknown = { phone: "5085550100", sms_consent: true }, claimWins = true) {
  respond = (call) => {
    if (call.table === "rundown_items" && call.op === "update" && (call.payload as Record<string, unknown>).send_claimed_at) {
      return { data: claimWins ? [{ id: "item-1" }] : [], error: null };
    }
    if (call.table === "customers") return { data: customer, error: null };
    return { data: null, error: null };
  };
}

beforeEach(() => {
  calls.length = 0;
  canTextMock.mockReset().mockResolvedValue(true);
  graphMock.mockReset().mockImplementation(async () => card("Josh's edit"));
  sendMock.mockReset().mockResolvedValue({ ok: true, id: "ACmsg1" });
  alertMock.mockClear();
  moneyMock.mockClear();
  vi.stubEnv("QUO_API_KEY", "set");
  happyDb();
});

describe("sendApprovedText", () => {
  it("claims once (conditional update), sends Josh's edited wording to the CRM phone, records sent_at and the thread", async () => {
    expect(await sendApprovedText(row(), OWNER, ENABLED)).toEqual({ kind: "sent" });
    const claim = calls.find((c) => c.op === "update" && (c.payload as Record<string, unknown>).send_claimed_at);
    expect(claim?.filters).toEqual(
      expect.arrayContaining([
        ["eq", "id", "item-1"],
        ["is", "sent_at", null],
        ["is", "send_claimed_at", null],
        ["eq", "send_attempts", 0],
      ])
    );
    expect(sendMock).toHaveBeenCalledWith("5085550100", "Josh's edit");
    const sent = calls.find((c) => c.op === "update" && (c.payload as Record<string, unknown>).sent_at);
    expect(sent?.payload).toMatchObject({ quo_message_id: "ACmsg1", send_error: null });
    const thread = calls.find((c) => c.table === "ai_conversations" && c.op === "insert");
    expect(thread?.payload).toMatchObject({ channel: "sms", phone_number: "+15085550100", customer_id: CUSTOMER });
    expect(alertMock).not.toHaveBeenCalled();
  });

  it("another run won the claim: nothing sent", async () => {
    happyDb(undefined, false);
    expect(await sendApprovedText(row(), OWNER, ENABLED)).toEqual({ kind: "wait" });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("sending off or completed before it was on: no claim, no send", async () => {
    expect(await sendApprovedText(row(), OWNER, null)).toEqual({ kind: "off" });
    expect(await sendApprovedText(row({ done_at: "2026-11-28T11:00:00.000Z" }), OWNER, ENABLED)).toEqual({ kind: "off" });
    expect(calls).toHaveLength(0);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("no consent: refused, marked used up, owner alerted, nothing sent", async () => {
    happyDb({ phone: "5085550100", sms_consent: false });
    const out = await sendApprovedText(row(), OWNER, ENABLED);
    expect(out).toMatchObject({ kind: "not_sent" });
    expect(sendMock).not.toHaveBeenCalled();
    const giveUp = calls.find((c) => c.op === "update" && (c.payload as Record<string, unknown>).send_attempts === 3);
    expect(giveUp?.payload).toMatchObject({ send_claimed_at: null });
    expect(alertMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(alertMock.mock.calls[0])).not.toContain("5085550100");
  });

  it("opted out (canText false): refused", async () => {
    canTextMock.mockResolvedValue(false);
    expect(await sendApprovedText(row(), OWNER, ENABLED)).toMatchObject({ kind: "not_sent", reason: expect.stringContaining("opted out") });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("no phone: refused", async () => {
    happyDb({ phone: null, sms_consent: true });
    expect(await sendApprovedText(row(), OWNER, ENABLED)).toMatchObject({ kind: "not_sent", reason: expect.stringContaining("no phone") });
  });

  it("Quo not set up: refused", async () => {
    vi.stubEnv("QUO_API_KEY", "");
    expect(await sendApprovedText(row(), OWNER, ENABLED)).toMatchObject({ kind: "not_sent", reason: expect.stringContaining("Quo not set up") });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("Planner card unreadable: never falls back to the stored draft; waits", async () => {
    graphMock.mockImplementation(async () => new Response("", { status: 500 }));
    expect(await sendApprovedText(row(), OWNER, ENABLED)).toEqual({ kind: "wait" });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("Quo says try later: claim released for the next sync; a hard refusal is final", async () => {
    sendMock.mockResolvedValueOnce({ ok: false, error: "Quo 429", retryable: true });
    expect(await sendApprovedText(row(), OWNER, ENABLED)).toEqual({ kind: "wait" });
    const released = calls.find((c) => c.op === "update" && (c.payload as Record<string, unknown>).send_error === "Quo 429");
    expect(released?.payload).toMatchObject({ send_claimed_at: null });
    expect(alertMock).not.toHaveBeenCalled();

    sendMock.mockResolvedValueOnce({ ok: false, error: "Quo 400 User Opted Out" });
    expect(await sendApprovedText(row(), OWNER, ENABLED)).toMatchObject({ kind: "not_sent" });
    expect(alertMock).toHaveBeenCalledTimes(1);
  });

  it("last try used on a try-later answer: final", async () => {
    sendMock.mockResolvedValueOnce({ ok: false, error: "Quo 503", retryable: true });
    expect(await sendApprovedText(row({ send_attempts: 2 }), OWNER, ENABLED)).toMatchObject({ kind: "not_sent" });
  });

  it("Quo timeout: final, flagged maybe sent, alert says check Quo (never 'nothing went out')", async () => {
    sendMock.mockResolvedValueOnce({ ok: false, error: "Quo didn't answer within 10 seconds", maybeSent: true });
    expect(await sendApprovedText(row(), OWNER, ENABLED)).toMatchObject({ kind: "not_sent", maybeSent: true });
    const alert = JSON.stringify(alertMock.mock.calls[0]);
    expect(alert).toContain("Check the thread in Quo");
    expect(alert).not.toContain("Nothing went to the customer");
  });

  it("money card refused: alert goes to the private Money channel, not Teams General", async () => {
    happyDb({ phone: "5085550100", sms_consent: false });
    await sendApprovedText(row({ section: "money" }), OWNER, ENABLED);
    expect(alertMock).not.toHaveBeenCalled();
    expect(moneyMock).toHaveBeenCalledTimes(1);
    expect(moneyMock.mock.calls[0][0]).toMatchObject({ text: false });
  });

  it("already sent: no claim, no send", async () => {
    expect(await sendApprovedText(row({ sent_at: "2026-11-28T13:00:00.000Z" }), OWNER, ENABLED)).toEqual({ kind: "sent" });
    expect(calls).toHaveLength(0);
  });

  it("a claim left by a dead run: given up, owner told to check Quo, never resent", async () => {
    const out = await sendApprovedText(row({ send_claimed_at: "2026-11-28T00:00:00.000Z" }), OWNER, ENABLED);
    expect(out).toMatchObject({ kind: "not_sent", maybeSent: true });
    expect(sendMock).not.toHaveBeenCalled();
    expect(alertMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(alertMock.mock.calls[0])).toContain("may or may not have reached the customer");
    const giveUp = calls.find((c) => c.op === "update" && (c.payload as Record<string, unknown>).send_attempts === 3);
    expect(String((giveUp?.payload as Record<string, unknown>).send_error)).toMatch(/^maybe sent: /);
  });
});
