import { expect, it, vi } from "vitest";
import { POST } from "@/app/assistant/route";
import { createItem, getItem, listMovements } from "@/lib/inventory";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({
    "X-Floo-User-Id": "staff", "X-Floo-User-Email": "staff@example.test", "X-Floo-User-Role": "member",
  }),
}));
const stream = vi.hoisted(() => vi.fn());
vi.mock("@/lib/model", () => ({
  MODEL: "fixture", modelClient: async () => ({ messages: { stream } }),
  modelErrorMessage: () => "unexpected error",
}));

async function send(body: object) {
  const response = await POST(new Request("http://localhost/assistant", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }));
  expect(response.status).toBe(200);
  return (await response.text()).trim().split("\n").map(line => JSON.parse(line)).at(-1);
}

// Only scripts/test-postgres sets up this disposable socket and database.
const local = process.env.DATABASE_URL === "postgres:///postgres" &&
  /^\/tmp\/floo-check\.[a-zA-Z0-9]{8}$/.test(process.env.PGHOST ?? "");

it.skipIf(!local)("applies one stock movement when two tabs confirm the same proposal", async () => {
  const item = await createItem({
    sku: "TAPE", name: "Packing tape", location: "A1", unit: "roll", openingQuantity: 5, reorderPoint: 3,
  }, { id: "fixture", name: "Admin" });
  const call = {
    type: "tool_use", id: "move", name: "record_movements",
    input: { movements: [{ itemId: item.id, kind: "out", quantity: 2, note: "job 47" }] },
  };
  const proposal = () => Object.assign([], {
    finalMessage: async () => ({ stop_reason: "tool_use", content: [call] }),
  });
  stream.mockImplementationOnce(proposal)
    .mockImplementation(() => Object.assign([], {
      finalMessage: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: "Saved" }] }),
    }));

  const first = await send({ text: "Use two rolls" });
  expect(first.entries.at(-1)).toMatchObject({ status: "pending" });
  const decision = { conversationId: first.conversationId, toolUseId: call.id, confirm: true };
  const declined = await send({ ...decision, confirm: false });
  expect(declined.entries).toContainEqual(expect.objectContaining({ status: "declined" }));
  expect((await getItem(item.id))?.quantityOnHand).toBe(5);

  stream.mockImplementationOnce(proposal);
  const second = await send({ text: "Use two rolls" });
  expect(second.entries.at(-1)).toMatchObject({ status: "pending" });
  const confirm = { ...decision, conversationId: second.conversationId };
  const replies = await Promise.all([send(confirm), send(confirm)]);
  expect(replies.filter(reply => reply.error)).toEqual([{ error: "This change was already answered." }]);
  expect(replies.find(reply => reply.entries).entries).toContainEqual(expect.objectContaining({ status: "done" }));
  expect((await getItem(item.id))?.quantityOnHand).toBe(3);
  expect((await listMovements(item.id, 10)).filter(row => row.kind === "out")).toHaveLength(1);
});
