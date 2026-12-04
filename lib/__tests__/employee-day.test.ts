import { describe, expect, it } from "vitest";
import {
  DEFAULT_TEMPLATES,
  buildDayMessage,
  buildStop,
  channelsFor,
  checklistIdsCurrent,
  checklistNote,
  employeeDayCard,
  fitEmployeeText,
  lineItemNames,
  matchTemplate,
  parseTemplateItems,
  priceInEmployeeText,
  scopeFromLineItems,
  sendBlockers,
  stripMoney,
  tasksWithoutJobs,
  teamsRoutes,
  type DayJob,
  type DayTemplate,
} from "../employee-day";

const LINK = "https://ecm-crm.vercel.app/day/11111111-1111-4111-8111-111111111111";

function job(over: Partial<DayJob> = {}): DayJob {
  return {
    id: "job-1",
    jobType: "service",
    scheduledAt: "2026-12-04T14:00:00.000Z",
    notes: "No heat upstairs.",
    scope: null,
    lineDescriptions: [],
    notebook: [],
    customerName: "Sample Customer",
    customerPhone: "(508) 555-0100",
    address: "1 Example Street, Plymouth, MA",
    accessNotes: null,
    ...over,
  };
}

describe("stripMoney", () => {
  it("drops dollar amounts and payment lines", () => {
    const out = stripMoney("Replace the capacitor.\nTotal $450.00\nDeposit $225 due at signing.\nStatic pressure total 0.5 in.");
    expect(out).toContain("Replace the capacitor.");
    expect(out).toContain("Static pressure total 0.5 in.");
    expect(out).not.toMatch(/\$/);
    expect(out.toLowerCase()).not.toContain("deposit");
  });
});

describe("scope and line names", () => {
  it("reads scope and skips payment terms and prices", () => {
    expect(
      scopeFromLineItems({
        scopeOfWork: "Install two heads. Balance due $8,400.",
        paymentTerms: "50% deposit",
      })
    ).toBe("Install two heads.");
  });

  it("keeps item names and drops prices", () => {
    const names = lineItemNames({
      line_items: [
        { name: "12k wall head", good: 2400, better: 2800, best: 3100 },
        { description: "Line set 25 ft", unit_price: 180 },
      ],
    });
    expect(names).toEqual(["12k wall head", "Line set 25 ft"]);
    expect(names.join(" ")).not.toMatch(/\d{3,}/);
  });

  it("reads the items array documents actually store, and skips labor", () => {
    const names = lineItemNames({
      items: [
        { description: "12k wall head", category: "Equipment", good: 2400, better: 2400, best: 2400 },
        { description: "Labor (2 hr @ $125/hr)", category: "Labor", good: 125 },
      ],
      totals: { good: 2650, better: 2650, best: 2650 },
    });
    expect(names).toEqual(["12k wall head"]);
    expect(names.join(" ")).not.toMatch(/\$/);
  });
});

describe("matchTemplate", () => {
  it("picks a keyword template over the job type", () => {
    const hit = matchTemplate(
      { jobType: "install", haystack: "mini-split in the living room and bedroom" },
      DEFAULT_TEMPLATES
    );
    expect(hit.slug).toBe("mini-split-install");
  });

  it("uses the maintenance template for a PM visit", () => {
    expect(matchTemplate({ jobType: "maintenance", haystack: "fall tune-up" }, DEFAULT_TEMPLATES).slug).toBe("pm-visit");
  });

  it("uses the boiler template when the job says flush", () => {
    expect(
      matchTemplate({ jobType: "service", haystack: "boiler flush, no heat" }, DEFAULT_TEMPLATES).slug
    ).toBe("boiler-flush");
  });

  it("uses Altherma when the notes name it", () => {
    expect(matchTemplate({ jobType: "service", haystack: "Altherma outdoor unit icing" }, DEFAULT_TEMPLATES).slug).toBe(
      "altherma"
    );
  });

  it("falls back to a service call", () => {
    expect(matchTemplate({ jobType: "warranty", haystack: "noise" }, DEFAULT_TEMPLATES).slug).toBe("service-call");
  });
});

describe("buildStop", () => {
  it("asks for the readings, photos and sign-off that belong to a mini-split", () => {
    const template = DEFAULT_TEMPLATES.find((t) => t.slug === "mini-split-install") as DayTemplate;
    const stop = buildStop(
      job({
        jobType: "install",
        notes: "Mini-split, two heads.",
        scope: "Living room and primary bedroom. Deposit $4,000.",
        lineDescriptions: ["12k wall head", "9k wall head"],
        accessNotes: "Lockbox on the side door",
      }),
      template,
      1
    );
    const asked = stop.items.map((i) => `${i.label} ${i.prompt}`).join("\n").toLowerCase();
    expect(stop.steps.length).toBeGreaterThan(3);
    expect(stop.steps[0]).toMatch(/^\d+\. /);
    expect(asked).toContain("model");
    expect(asked).toContain("serial");
    expect(asked).toContain("line set");
    expect(asked).toContain("micron");
    expect(asked).toContain("photo");
    expect(asked).toContain("sign-off");
    expect(asked).toContain("lockbox");
    expect(asked).toContain("12k wall head");
    expect(stop.work).toContain("two heads");
    expect(stop.work).not.toMatch(/\$/);
    expect(stop.mapsUrl).toContain("google.com/maps");
    expect(stop.customerPhone).toBe("(508) 555-0100");
  });

  it("asks a service call for the complaint, the cause and the readings", () => {
    const template = DEFAULT_TEMPLATES.find((t) => t.slug === "service-call") as DayTemplate;
    const stop = buildStop(job(), template, 1);
    const asked = stop.items.map((i) => i.prompt.toLowerCase()).join(" ");
    expect(asked).toContain("customer's words");
    expect(asked).toContain("what did you find");
    expect(asked).toContain("readings");
    expect(asked).toContain("sign");
  });
});

describe("buildDayMessage", () => {
  it("lists the address, the customer, the steps and the checklist link, with no prices", () => {
    const template = DEFAULT_TEMPLATES.find((t) => t.slug === "service-call") as DayTemplate;
    const stop = buildStop(job({ notes: "No heat. Quote was $640." }), template, 1);
    const message = buildDayMessage({
      employeeName: "Alex",
      dateLabel: "Thu, Dec 4",
      stops: [stop],
      checklistUrl: LINK,
    });
    expect(message).toContain("Alex");
    expect(message).toContain("1 Example Street, Plymouth, MA");
    expect(message).toContain("Sample Customer");
    expect(message).toContain("(508) 555-0100");
    expect(message).toContain(LINK);
    expect(message).toMatch(/1\. /);
    expect(message).toContain("Read the complaint");
    expect(message).not.toMatch(/\$/);
    expect(priceInEmployeeText(message)).toBe(false);
  });

  it("keeps the procedure steps in one text when the questions would make it too long", () => {
    const template = DEFAULT_TEMPLATES.find((t) => t.slug === "mini-split-install") as DayTemplate;
    const stop = buildStop(
      job({
        jobType: "install",
        notes: "Mini-split, two heads. Living room and bedroom.",
        scope: "Set the outdoor unit and two wall heads.",
        lineDescriptions: ["12k wall head", "Line set"],
        accessNotes: "Lockbox on the side door",
      }),
      template,
      1
    );
    const input = { employeeName: "Alex", dateLabel: "Thu, Dec 4", stops: [stop], checklistUrl: LINK };
    const sms = fitEmployeeText(buildDayMessage(input), input);
    expect(sms.length).toBeLessThanOrEqual(1600);
    expect(sms).toContain("Confirm the head count");
    expect(sms).toContain(LINK);
    expect(sms).not.toMatch(/\$/);
  });

  it("shortens a long day so it still fits a text and keeps the link", () => {
    const template = DEFAULT_TEMPLATES.find((t) => t.slug === "pm-visit") as DayTemplate;
    const stops = [1, 2, 3, 4].map((n) =>
      buildStop(job({ id: `job-${n}`, address: `${n} Example Street, Plymouth, MA`, notes: "x".repeat(400) }), template, n)
    );
    const full = buildDayMessage({ employeeName: "Alex", dateLabel: "Thu, Dec 4", stops, checklistUrl: LINK });
    const sms = fitEmployeeText(full, {
      employeeName: "Alex",
      dateLabel: "Thu, Dec 4",
      stops,
      checklistUrl: LINK,
    });
    expect(full.length).toBeGreaterThan(1600);
    expect(sms.length).toBeLessThanOrEqual(1600);
    expect(sms).toContain(LINK);
    expect(sms).toContain("1 Example Street");
    expect(sms).not.toMatch(/\$/);
  });
});

describe("procedure prices", () => {
  it("strips a price typed into a procedure before the checklist or the Teams card", () => {
    const template = {
      ...(DEFAULT_TEMPLATES.find((t) => t.slug === "service-call") as DayTemplate),
      steps: ["1. Replace the $450 capacitor."],
      items: [{ kind: "text" as const, required: true, label: "Part $20", prompt: "Confirm the $450 part." }],
    };
    const stop = buildStop(job(), template, 1);
    expect(stop.steps.join(" ")).not.toMatch(/\$/);
    expect(stop.steps.join(" ")).toContain("capacitor");
    expect(stop.items.map((row) => `${row.label} ${row.prompt}`).join(" ")).not.toMatch(/\$/);
    const card = JSON.stringify(
      employeeDayCard({
        employeeName: "Alex",
        dateLabel: "Thu, Dec 4",
        stops: [{ ...stop, steps: ["1. Charge $450."] }],
        checklistUrl: LINK,
        message: "No price in the reviewed text. The card still had $450.",
      })
    );
    expect(card).not.toMatch(/\$\s?\d/);
  });
});

describe("checklist rebuild", () => {
  it("refuses a save whose item ids are no longer on the day", () => {
    expect(checklistIdsCurrent(["old-item"], ["new-item"])).toBe(false);
    expect(checklistIdsCurrent(["new-item"], ["new-item"])).toBe(true);
    expect(checklistIdsCurrent([], ["new-item"])).toBe(false);
  });
});

describe("planner cards", () => {
  it("hides a card that already belongs to a CRM job", () => {
    const tasks = [
      { id: "task-linked", title: "Install" },
      { id: "task-open", title: "Callback" },
    ];
    expect(tasksWithoutJobs(tasks, ["task-linked"]).map((task) => task.id)).toEqual(["task-open"]);
  });
});

describe("delivery", () => {
  it("maps the preference to channels", () => {
    expect(channelsFor("sms")).toEqual(["sms"]);
    expect(channelsFor("teams")).toEqual(["teams"]);
    expect(channelsFor("both")).toEqual(["sms", "teams"]);
  });

  it("tries a Graph chat first, then a channel, then a webhook", () => {
    const routes = teamsRoutes({
      graphConfigured: true,
      employeeUpn: "tech@eastcoast.test",
      senderUpn: "josh@eastcoast.test",
      teamId: "team",
      channelId: "channel",
      employeeWebhook: true,
      dispatchWebhook: true,
    });
    expect(routes.map((r) => r.kind)).toEqual(["graph_chat", "graph_channel", "webhook"]);
  });

  it("uses the dispatch webhook when no employee webhook is set", () => {
    const routes = teamsRoutes({
      graphConfigured: false,
      employeeUpn: null,
      senderUpn: null,
      teamId: null,
      channelId: null,
      employeeWebhook: false,
      dispatchWebhook: true,
    });
    expect(routes).toEqual([{ kind: "webhook", envKey: "TEAMS_WEBHOOK_DISPATCH" }]);
  });

  it("blocks a text when the number is opted out, and blocks Teams when nothing is configured", () => {
    expect(
      sendBlockers({
        message: "Day",
        channels: ["sms"],
        phone: "5085550100",
        canText: false,
        teamsRoutes: [],
      })
    ).toMatch(/opted out|consent/i);
    expect(
      sendBlockers({
        message: "Day $20",
        channels: ["teams"],
        phone: null,
        canText: false,
        teamsRoutes: [{ kind: "webhook", envKey: "TEAMS_WEBHOOK_DISPATCH" }],
      })
    ).toMatch(/price/i);
    expect(
      sendBlockers({
        message: "Day",
        channels: ["teams"],
        phone: null,
        canText: false,
        teamsRoutes: [],
      })
    ).toMatch(/Teams/i);
  });
});

describe("checklistNote", () => {
  it("writes the answers back without prices", () => {
    const note = checklistNote({
      employeeName: "Alex",
      dateLabel: "Thu, Dec 4",
      items: [
        { label: "Data plate", prompt: "Model and serial", answer: "ABC-1 / SN9", done: true },
        { label: "Sign-off", prompt: "Customer name", answer: "Sample Customer", done: true },
      ],
    });
    expect(note).toContain("Data plate: ABC-1 / SN9");
    expect(note).toContain("Sign-off: Sample Customer");
    expect(note).not.toMatch(/\$/);
  });
});

describe("parseTemplateItems", () => {
  it("reads a line of kind, required, label and prompt", () => {
    const items = parseTemplateItems("text | yes | Data plate | Model and serial from the plate");
    expect(items).toEqual([
      { kind: "text", required: true, label: "Data plate", prompt: "Model and serial from the plate" },
    ]);
  });

  it("rejects a bad kind", () => {
    expect(parseTemplateItems("money | yes | Price | How much")).toEqual({ error: expect.stringMatching(/kind/i) });
  });
});
