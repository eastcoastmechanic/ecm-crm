import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QUO_API_BASE, quoMessageRequest, resolveQuoFrom, sendQuoText } from "../quo";

const KEY = "test-quo-key";

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("quoMessageRequest", () => {
  it("POST /v1/messages, raw key in Authorization, { content, from, to: [E.164] }", () => {
    const { url, init } = quoMessageRequest({ apiKey: KEY, from: "PNabc123", to: "+15085550100", content: "Hi" });
    expect(url).toBe("https://api.quo.com/v1/messages");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ Authorization: KEY, "Content-Type": "application/json" });
    expect(JSON.parse(init.body as string)).toEqual({ content: "Hi", from: "PNabc123", to: ["+15085550100"] });
  });
});

describe("sendQuoText", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("QUO_API_KEY", KEY);
    vi.stubEnv("QUO_FROM_NUMBER", "PNfrom1");
  });
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("sends to the E.164 number and returns Quo's message id", async () => {
    fetchMock.mockResolvedValueOnce(json(202, { data: { id: "ACmsg1", status: "queued" } }));
    const result = await sendQuoText("(508) 555-0100", "  Tuesday at 9 works.  ");
    expect(result).toEqual({ ok: true, id: "ACmsg1" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${QUO_API_BASE}/v1/messages`);
    expect((init.headers as Record<string, string>).Authorization).toBe(KEY);
    expect(JSON.parse(init.body)).toEqual({ content: "Tuesday at 9 works.", from: "PNfrom1", to: ["+15085550100"] });
    expect(init.signal).toBeDefined();
  });

  it("E.164 QUO_FROM_NUMBER is accepted as is", async () => {
    vi.stubEnv("QUO_FROM_NUMBER", "508-555-0199");
    fetchMock.mockResolvedValueOnce(json(202, { data: { id: "ACmsg2" } }));
    await sendQuoText("+15085550100", "Hi");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).from).toBe("+15085550199");
  });

  it("no key: nothing is called", async () => {
    vi.stubEnv("QUO_API_KEY", "");
    expect(await sendQuoText("+15085550100", "Hi")).toEqual({ ok: false, error: "QUO_API_KEY is not set." });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("bad phone or empty text: nothing is called", async () => {
    expect((await sendQuoText("555-0100", "Hi")).ok).toBe(false);
    expect((await sendQuoText(null, "Hi")).ok).toBe(false);
    expect((await sendQuoText("+15085550100", "   ")).ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("Quo refusal: Quo's words, not retryable", async () => {
    fetchMock.mockResolvedValueOnce(json(400, { title: "User Opted Out", message: "Recipient opted out", code: "0201400" }));
    const result = await sendQuoText("+15085550100", "Hi");
    expect(result.ok).toBe(false);
    expect(result.retryable).toBe(false);
    expect(result.maybeSent).toBe(false);
    expect(result.error).toContain("Quo 400 User Opted Out");
    expect(result.error).not.toContain("5085550100");
  });

  it("429 and 503 are retryable; 500 is not (it may have sent)", async () => {
    fetchMock.mockResolvedValueOnce(json(429, { title: "Too Many Requests" }));
    expect((await sendQuoText("+15085550100", "Hi")).retryable).toBe(true);
    fetchMock.mockResolvedValueOnce(json(503, {}));
    expect((await sendQuoText("+15085550100", "Hi")).retryable).toBe(true);
    fetchMock.mockResolvedValueOnce(json(500, {}));
    const five = await sendQuoText("+15085550100", "Hi");
    expect(five.retryable).toBe(false);
    expect(five.maybeSent).toBe(true);
  });

  it("timeout: never thrown, not retryable, flagged as maybe sent", async () => {
    const err = new Error("timed out");
    err.name = "TimeoutError";
    fetchMock.mockRejectedValueOnce(err);
    const result = await sendQuoText("+15085550100", "Hi");
    expect(result.ok).toBe(false);
    expect(result.retryable).toBeFalsy();
    expect(result.maybeSent).toBe(true);
    expect(result.error).toContain("10 seconds");
  });
});

describe("resolveQuoFrom", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("QUO_FROM_NUMBER", "");
  });
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("no setting and exactly one workspace number: uses it", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { data: [{ id: "PNonly", number: "+15085550199" }] }));
    expect(await resolveQuoFrom(KEY)).toEqual({ from: "PNonly" });
    expect(fetchMock.mock.calls[0][0]).toBe(`${QUO_API_BASE}/v1/phone-numbers`);
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ Authorization: KEY });
  });

  it("more than one number: asks for QUO_FROM_NUMBER", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { data: [{ id: "PNa" }, { id: "PNb" }] }));
    const result = await resolveQuoFrom(KEY);
    expect("error" in result && result.error).toContain("QUO_FROM_NUMBER");
  });

  it("a setting that isn't a number id or phone: error, no call", async () => {
    vi.stubEnv("QUO_FROM_NUMBER", "main line");
    const result = await resolveQuoFrom(KEY);
    expect("error" in result).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
