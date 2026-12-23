import { AssistantRequest, converse, listConversations, readConversation } from "@/lib/assistant";
import { getIdentity } from "@/lib/identity";
import { UserError, parse } from "@/lib/inventory";

// Serves the assistant panel. It sits outside /api because the browser calls it as the
// signed-in person; /api is for programs. Every conversation belongs to one person.

export async function GET(request: Request): Promise<Response> {
  const user = await getIdentity();
  const id = new URL(request.url).searchParams.get("conversation");
  if (!id) return Response.json({ conversations: await listConversations(user) });
  const entries = AssistantRequest.options[1].shape.conversationId.safeParse(id).success
    ? await readConversation(user, id) : undefined;
  return entries ? Response.json({ entries }) : Response.json({ error: "This conversation no longer exists." }, { status: 404 });
}

/** Answers with one JSON event per line, as the assistant works. */
export async function POST(request: Request): Promise<Response> {
  const user = await getIdentity();
  // Another site cannot send JSON with this person's cookies: the browser asks this app first, and it never agrees.
  if (request.headers.get("Content-Type") !== "application/json") {
    return Response.json({ error: "Send JSON." }, { status: 415 });
  }
  let input;
  try {
    input = parse(AssistantRequest, await request.json().catch(() => undefined));
  } catch (error) {
    if (error instanceof UserError) return Response.json({ error: error.message }, { status: 400 });
    throw error;
  }

  // Closing the panel's request stops the model call too, so nobody pays for an unread answer.
  const abort = new AbortController();
  const events = converse(user, input, abort.signal);
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    async pull(controller) {
      const { value, done } = await events.next();
      if (done) controller.close();
      else controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
    },
    cancel: () => abort.abort(),
  }), { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
}
