"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { AssistantEvent, AssistantRequest, Entry } from "@/lib/assistant";

type Conversation = { id: string; title: string };
type Proposal = Extract<Entry, { kind: "proposal" }>;

const SUGGESTIONS = ["What do I need to reorder?", "Which items are out of stock?", "I need to record a delivery."];
const OUTCOME = { done: "Done", declined: "Not changed", failed: "Could not be changed", refused: "" } as const;

const button = "cursor-pointer rounded-sm px-3 py-2 text-sm font-medium disabled:cursor-default disabled:opacity-60";
const primary = `${button} bg-accent text-white hover:bg-accent-hover`;
const quiet = `${button} border bg-panel hover:bg-surface`;

/** Reads the response as it arrives, one JSON event per line. */
async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<AssistantEvent> {
  const reader = body.pipeThrough(new TextDecoderStream() as ReadableWritablePair<string, Uint8Array>).getReader();
  let buffered = "";
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    const lines = (buffered + chunk.value).split("\n");
    buffered = lines.pop()!;
    for (const line of lines) yield JSON.parse(line);
  }
}

function ProposalCard({ proposal, busy, onDecide }: { proposal: Proposal; busy: boolean; onDecide: (confirm: boolean) => void }) {
  return (
    <section aria-label="Proposed change" className="rounded-md border bg-panel p-4">
      <ul className="space-y-2">
        {proposal.lines.map((line, index) => (
          <li key={index}>
            <span className="block font-medium wrap-anywhere">{line.item}</span>
            <span className="text-muted wrap-anywhere">{line.change}</span>
          </li>
        ))}
      </ul>
      {proposal.status === "pending" ? (
        <div className="mt-4 flex gap-2">
          <button type="button" className={primary} disabled={busy} onClick={() => onDecide(true)}>Confirm</button>
          <button type="button" className={quiet} disabled={busy} onClick={() => onDecide(false)}>Cancel</button>
        </div>
      ) : (
        <p className={`mt-3 ${proposal.status === "done" ? "text-success" : proposal.status === "failed" ? "text-danger" : "text-muted"}`}>
          {OUTCOME[proposal.status]}{proposal.status === "failed" && proposal.message ? `: ${proposal.message}` : ""}
        </p>
      )}
    </section>
  );
}

/** The nav button and the chat it opens. It lives in the layout, so a conversation stays open across pages. */
export function AssistantPanel() {
  const router = useRouter();
  const page = usePathname();
  const [open, setOpen] = useState(false);
  const [conversationId, setConversationId] = useState<string>();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [reply, setReply] = useState("");
  const [error, setError] = useState<string>();
  const [draft, setDraft] = useState("");
  const [history, setHistory] = useState<Conversation[]>();
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController>(undefined);
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [entries, reply, error, busy, open]);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);

  function close() {
    setOpen(false);
    toggle.current?.focus();
  }

  function show(id: string | undefined, shown: Entry[]) {
    setConversationId(id);
    setEntries(shown);
    setHistory(undefined);
    setError(undefined);
  }

  async function send(body: AssistantRequest) {
    const controller = request.current = new AbortController();
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch("/assistant", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        const failure = await response.json().catch(() => ({}));
        throw new Error(failure.error);
      }
      for await (const event of readEvents(response.body)) {
        if ("entries" in event) {
          setConversationId(event.conversationId);
          setEntries(event.entries);
          setReply("");
        } else if ("text" in event) {
          setReply((current) => current + event.text);
        } else {
          setError(event.error);
        }
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(failure instanceof Error && !(failure instanceof TypeError) && failure.message || "The connection dropped. Try again.");
      }
    } finally {
      setReply("");
      setBusy(false);
      // A confirmed change shows on the page behind the panel, even when the reply after it failed.
      if ("confirm" in body && body.confirm) router.refresh();
    }
  }

  function ask(text: string) {
    if (busy || !text.trim()) return;
    setDraft("");
    setEntries((current) => [...current, { kind: "user", text: text.trim() }]);
    void send({ conversationId, text, page });
  }

  async function openHistory() {
    if (history) return setHistory(undefined);
    const response = await fetch("/assistant");
    if (response.ok) setHistory((await response.json()).conversations);
    else setError("Your conversations could not be loaded. Try again.");
  }

  async function openConversation(id: string) {
    const response = await fetch(`/assistant?conversation=${id}`);
    if (response.ok) show(id, (await response.json()).entries);
    else setError("This conversation could not be opened. Try again.");
  }

  return (
    <>
      <button ref={toggle} type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="cursor-pointer text-sm text-muted hover:text-ink">Assistant</button>
      {open && (
        <aside aria-label="Assistant" onKeyDown={(event) => { if (event.key === "Escape") close(); }}
          className="fixed inset-y-0 right-0 z-10 flex w-full flex-col border-l bg-canvas text-sm text-ink shadow-xl sm:w-96">
          <header className="flex h-14 shrink-0 items-center gap-4 border-b bg-panel px-4 text-muted">
            <h2 className="mr-auto font-semibold text-ink">Assistant</h2>
            <button type="button" disabled={busy} aria-expanded={Boolean(history)} onClick={openHistory} className="cursor-pointer hover:text-ink disabled:opacity-60">History</button>
            <button type="button" disabled={busy} onClick={() => { show(undefined, []); input.current?.focus(); }} className="cursor-pointer hover:text-ink disabled:opacity-60">New</button>
            <button type="button" onClick={close} className="cursor-pointer hover:text-ink">Close</button>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {history ? (
              history.length === 0 ? <p className="text-muted">No conversations yet.</p> : (
                <ul aria-label="Your conversations" className="space-y-1">
                  {history.map((conversation) => (
                    <li key={conversation.id}>
                      <button type="button" onClick={() => openConversation(conversation.id)}
                        className="w-full cursor-pointer truncate rounded-sm px-3 py-2 text-left hover:bg-surface">{conversation.title}</button>
                    </li>
                  ))}
                </ul>
              )
            ) : (
              <div role="log" aria-label="Conversation" className="space-y-4">
                {entries.length === 0 && (
                  <>
                    <p className="text-muted">Ask about your stock, or say what came in or went out. You confirm every change before it is made.</p>
                    <div className="flex flex-col items-start gap-2">
                      {SUGGESTIONS.map((text) => <button key={text} type="button" className={quiet} onClick={() => ask(text)}>{text}</button>)}
                    </div>
                  </>
                )}
                {entries.map((entry, index) => {
                  if (entry.kind === "proposal") {
                    return <ProposalCard key={index} proposal={entry} busy={busy}
                      onDecide={(confirm) => send({ conversationId: conversationId!, toolUseId: entry.toolUseId, confirm })} />;
                  }
                  if (entry.kind === "step") return <p key={index} className="text-xs text-muted">{entry.text}</p>;
                  return (
                    <p key={index} className={`whitespace-pre-wrap wrap-anywhere ${entry.kind === "user" ? "ml-8 rounded-md bg-surface px-3 py-2" : ""}`}>
                      {entry.text}
                    </p>
                  );
                })}
                {reply && <p className="whitespace-pre-wrap wrap-anywhere">{reply}</p>}
                {busy && !reply && <p className="text-muted">Working…</p>}
              </div>
            )}
            {error && <p role="alert" className="mt-4 rounded-sm bg-danger-soft px-3 py-2 text-danger">{error}</p>}
            <div ref={end} />
          </div>

          {!history && (
            <form className="flex shrink-0 items-end gap-2 border-t bg-panel p-3" onSubmit={(event) => { event.preventDefault(); ask(draft); }}>
              <textarea ref={input} value={draft} onChange={(event) => setDraft(event.target.value)} rows={2} maxLength={4000}
                aria-label="Message the assistant" placeholder="Ask, or record stock" className="min-w-0 flex-1 resize-none text-base sm:text-sm placeholder:text-muted"
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    ask(draft);
                  }
                }} />
              {busy
                ? <button type="button" className={quiet} onClick={() => request.current?.abort()}>Stop</button>
                : <button type="submit" className={primary} disabled={!draft.trim()}>Send</button>}
            </form>
          )}
        </aside>
      )}
    </>
  );
}
