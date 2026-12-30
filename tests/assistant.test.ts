import Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("@/db", () => ({ getDb: () => { throw new Error("tests never open a database"); } }));
vi.mock("@/lib/inventory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/inventory")>()),
  getItems: vi.fn(),
}));

import { headers } from "next/headers";
import { POST } from "../app/assistant/route";
import { type StoredMessage, modelMessages, openCall, transcript } from "../lib/assistant";
import { type Item, getItems } from "../lib/inventory";
import { ModelUnavailable, modelClient, modelErrorMessage } from "../lib/model";

const itemId = "0b8f3c2e-6a1d-4f5b-9c7e-2d4a6b8c0e1f";
const thinking = { type: "thinking" as const, thinking: "", signature: "sig" };
const said = (text: string): StoredMessage => ({
  role: "user", content: [{ type: "text", text: "Context from the app: it is noon." }, { type: "text", text }],
});
const proposal: StoredMessage = {
  role: "assistant",
  content: [thinking, {
    type: "tool_use", id: "call-1", name: "record_movements",
    input: { movements: [{ itemId, kind: "out", quantity: 2, note: "job 47" }] },
  }],
};
const answered = (result: object): StoredMessage => ({
  role: "user", content: [{ type: "tool_result", tool_use_id: "call-1", content: JSON.stringify(result) }],
});

beforeEach(() => {
  vi.mocked(getItems).mockResolvedValue([{ id: itemId, sku: "PKG-0140", name: "Packing tape", unit: "roll" } as Item]);
});

describe("openCall", () => {
  it("is the change waiting for the person, until it has a result", () => {
    expect(openCall([said("used 2"), proposal])?.id).toBe("call-1");
    expect(openCall([said("used 2"), proposal, answered({ status: "done" })])).toBeUndefined();
  });
});

describe("modelMessages", () => {
  it("sends thinking back within the current turn and drops it from earlier turns", () => {
    const turn = [said("used 2"), proposal, answered({ status: "done" })];
    expect(modelMessages(turn)).toEqual(turn);
    const [, earlier] = modelMessages([...turn, { role: "assistant", content: [thinking] }, said("thanks")]);
    expect(earlier.content).toEqual([proposal.content[1]]);
  });

  it("never sends an empty message", () => {
    const sent = modelMessages([said("hi"), { role: "assistant", content: [thinking] }, said("hello?")]);
    expect(sent.map(({ role }) => role)).toEqual(["user", "user"]);
  });
});

describe("transcript", () => {
  it("shows the person's words without the added context, and names the item in a proposal", async () => {
    expect(await transcript([said("used 2"), proposal])).toEqual([
      { kind: "user", text: "used 2" },
      {
        kind: "proposal", toolUseId: "call-1", status: "pending", message: undefined,
        lines: [{ itemId, item: "Packing tape (PKG-0140)", change: "Out: -2 roll, job 47" }],
      },
    ]);
  });

  it("shows how a proposal ended, and hides one the app refused before asking", async () => {
    expect((await transcript([proposal, answered({ status: "declined" })]))[0]).toMatchObject({ status: "declined" });
    expect(await transcript([proposal, answered({ status: "refused", message: "Only 1 roll on hand." })])).toEqual([]);
  });
});

describe("modelErrorMessage", () => {
  const failure = (status: number, code: string) => Anthropic.APIError.generate(status, { detail: { code } }, undefined, new Headers());

  it("explains floo's refusals and hides everything else", () => {
    expect(modelErrorMessage(failure(402, "AI_CUSTOMER_LIMIT_REACHED"))).toContain("this month's assistant limit");
    expect(modelErrorMessage(failure(402, "PLAN_FEATURE_MODEL_CALLS"))).toContain("plan");
    expect(modelErrorMessage(failure(429, "AI_ORG_CONCURRENCY_LIMIT"))).toContain("busy");
    expect(modelErrorMessage(new ModelUnavailable("Deployed app only."))).toBe("Deployed app only.");
    expect(modelErrorMessage(new Error("connect ECONNREFUSED 10.0.0.1"))).toBe("The assistant could not answer. Try again.");
  });
});

describe("modelClient", () => {
  const user = { kind: "user" as const, id: "user-1", email: "pat@example.com", name: "Pat", role: "member" };
  const fetched = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetched.mockReset().mockResolvedValue(new Response("identity-token"));
    vi.stubGlobal("fetch", fetched);
    vi.stubEnv("FLOO_AI_BASE_URL", "https://floo.test/v1");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("uses the session's key under floo dev, without asking for an identity token", async () => {
    vi.stubEnv("FLOO_AI_API_KEY", "session-key");
    expect((await modelClient(user)).apiKey).toBe("session-key");
    expect(fetched).not.toHaveBeenCalled();
  });

  it("uses the app's identity token when deployed", async () => {
    vi.stubEnv("FLOO_AI_API_KEY", undefined);
    expect((await modelClient(user)).apiKey).toBe("identity-token");
  });
});

describe("POST /assistant", () => {
  const post = (body: string, type = "application/json") =>
    POST(new Request("http://app/assistant", { method: "POST", headers: { "Content-Type": type }, body }));

  beforeEach(() => {
    vi.mocked(headers).mockResolvedValue(new Headers({
      "X-Floo-User-Id": "user-1", "X-Floo-User-Email": "pat@example.com", "X-Floo-User-Role": "member",
    }) as Awaited<ReturnType<typeof headers>>);
  });

  it("refuses the form-style post another site could send", async () => {
    expect((await post('{"text":"hi"}', "text/plain")).status).toBe(415);
  });

  it.each(["not json", "{}", '{"text":"  "}', '{"conversationId":"1","toolUseId":"call-1","confirm":true}'])("answers %s with 400", async (body) => {
    expect((await post(body)).status).toBe(400);
  });

  it("refuses a request that did not come through the gateway", async () => {
    vi.mocked(headers).mockResolvedValue(new Headers() as Awaited<ReturnType<typeof headers>>);
    await expect(post('{"text":"hi"}')).rejects.toThrow("did not come through the floo gateway");
  });
});
