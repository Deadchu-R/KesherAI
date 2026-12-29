/**
 * CP1.1 (docs/RUST_TASKS.md): a recording of a chat's open, send, stop and resume, with its events, as the TypeScript
 * does them today. The real server on a new data folder, a scripted model and made-up chats only (chat-scripted.ts).
 *
 * Writes `chat-open.jsonl`; `packages/core/src/chat-open.scenarios.test.ts` holds it to the TypeScript. One line per
 * part: `open` (make, read, list the events of), `send` (messages and their refusals), `stream` (the live event
 * stream), `stop` (and "try again", "another answer") and `resume` (a turn that a restart cut).
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/chat-open.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The model turn: the messages and the tools in, text and tool calls out; Stop aborts it. `heard` in each part is
 *   what the turns that took an answer were given last.
 * - Checkpoints of a code chat's folder: `snapshot(key, folder, label)` before a turn, `has`, `restore`, `forget`
 *   (a fake here: the real one runs git).
 * - The data folder: one JSON file per chat, and the list of turns a restart cut (`resume`).
 * - `isLocalRequest` and the phone's key, `notifier.messageFromPhone`, `computer.userSpoke`, the game picture waiting
 *   for a chat (`takeGameShot`), random ids and the clock.
 */
import { record, settle, steps, until, watcher, type Obj, type World } from "./chat-scripted.js";

const url = (id: string, more = "") => `/api/conversations/${id}${more}`;

async function open(w: World): Promise<Obj> {
  const { list, ask } = steps(w);
  const made = await ask("a new chat", "POST", "/api/conversations", { kind: "chat", modelId: "scripted/m", auto: false });
  await ask("it is read before anything was sent", "GET", url(made.id));
  await ask("an unknown mode", "POST", "/api/conversations", { kind: "chat", mode: "example" });
  await ask("no such chat", "GET", url("no-such-chat"));
  await ask("no events for no such chat", "GET", url("no-such-chat", "/events"));
  const code = await w.chat({ kind: "code" });
  await ask("a code chat in a folder", "GET", url(code));
  return { steps: list, heard: w.script.heard };
}

async function send(w: World): Promise<Obj> {
  const { list, ask } = steps(w);
  const id = await w.chat({ kind: "code" });
  const see = watcher(w, id);
  const views: Obj[] = [];
  const after = async (why: string) => {
    await w.idle(id);
    views.push({ why, ...(await see()) });
  };
  await ask("no text", "POST", url(id, "/messages"), { text: "  " });
  await ask("no such chat", "POST", url("no-such-chat", "/messages"), { text: "hello" });
  w.script.push({ text: "Hello." });
  await ask("a message", "POST", url(id, "/messages"), { text: "Say hello" });
  await after("answered");
  w.script.push({ tools: [["write_file", { path: "example.txt", content: "one\n" }]] }, { text: "Written." });
  await ask("a message whose answer changes a file", "POST", url(id, "/messages"), { text: "Write the example file" }, "phone");
  await until(async () => (await w.get(id)).session.pendingApprovals.length > 0, "the card");
  const waiting = await see();
  views.push({ why: "waits for a yes", ...waiting });
  const card = (waiting.events as Obj[]).find((e) => e.type === "approval_request")!;
  await ask("yes", "POST", url(id, `/approvals/${card.requestId as string}`), { decision: "allow" });
  await after("written");
  w.script.push({ error: "The example model is not available." });
  await ask("a turn that fails", "POST", url(id, "/messages"), { text: "Once more" });
  await after("failed");
  return { steps: list, views, heard: w.script.heard, hostCalls: w.hostCalls };
}

async function stream(w: World): Promise<Obj> {
  const id = await w.chat();
  await w.server.app.listen({ port: 0, host: "127.0.0.1" });
  const port = (w.server.app.server.address() as { port: number }).port;
  /** Reads the stream until `enough` says so, then hangs up. */
  const listen = async (after: number | undefined, enough: (frames: Obj[]) => boolean, during?: () => Promise<unknown>) => {
    const stop = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}${url(id, "/events")}${after === undefined ? "" : `?after=${after}`}`, { signal: stop.signal });
    const frames: Obj[] = [];
    let text = "";
    const reading = (async () => {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        text += Buffer.from(chunk).toString("utf8");
        for (let end = text.indexOf("\n\n"); end >= 0; end = text.indexOf("\n\n")) {
          frames.push(JSON.parse(text.slice(6, end)) as Obj);
          text = text.slice(end + 2);
        }
      }
    })().catch(() => undefined);
    await until(() => frames.length > 0, "the first frame");
    await during?.();
    await until(() => enough(frames), "the stream's frames");
    stop.abort();
    await reading;
    // Token counts differ between computers; an info frame is kept as what the chat is doing.
    return {
      status: res.status,
      type: res.headers.get("content-type"),
      frames: frames.filter((f) => !["usage", "context", "ping"].includes(f.type as string)).map((f) => (f.type === "info" ? { type: "info", status: f.status } : f)),
    };
  };
  const idleAfter = (text: string) => (frames: Obj[]) => frames.some((f) => f.type === "assistant" && f.text === text) && frames.at(-1)?.type === "info" && frames.at(-1)?.status === "idle";
  const empty = await listen(undefined, (f) => f.some((x) => x.type === "info"));
  w.script.push({ text: "First." });
  const live = await listen(undefined, idleAfter("First."), () => w.call("POST", url(id, "/messages"), { text: "one" }));
  await w.idle(id);
  const replay = await listen(undefined, (f) => f.some((x) => x.type === "info"));
  const last = Math.max(...((await w.get(id)).events as Obj[]).map((e) => e.seq as number));
  const fromLast = await listen(last - 1, (f) => f.some((x) => x.type === "info"));
  const fromEnd = await listen(last, (f) => f.some((x) => x.type === "info"));
  return { empty, live, replay, fromLast, fromEnd };
}

async function stop(w: World): Promise<Obj> {
  const { list, ask } = steps(w);
  const id = await w.chat();
  const see = watcher(w, id);
  const views: Obj[] = [];
  const after = async (why: string) => {
    await w.idle(id);
    views.push({ why, ...(await see()) });
  };
  await ask("no such chat", "POST", url("no-such-chat", "/stop"), {});
  await ask("stop an idle chat", "POST", url(id, "/stop"), {});
  await after("nothing happened");
  await ask("another answer with none yet", "POST", url(id, "/regenerate"), {});
  await ask("try again with nothing sent", "POST", url(id, "/retry"), {});
  w.script.push({ hold: true, text: "never" });
  await ask("a message", "POST", url(id, "/messages"), { text: "a long question" });
  await until(() => w.script.heard.length === 1, "the model's turn");
  views.push({ why: "answering", ...(await see()) });
  await ask("stop", "POST", url(id, "/stop"), {});
  await after("stopped");
  w.script.push({ text: "The answer." });
  await ask("try again", "POST", url(id, "/retry"), {});
  await after("tried again");
  w.script.push({ text: "Another answer." });
  await ask("another answer", "POST", url(id, "/regenerate"), {});
  await after("answered again");
  return { steps: list, views, heard: w.script.heard };
}

async function resume(w: World): Promise<Obj> {
  const { list, ask } = steps(w);
  const views: Obj[] = [];
  const cut: string[] = [];
  for (const text of ["the first long task", "the second long task"]) {
    const id = await w.chat();
    cut.push(id);
    w.script.push({ hold: true });
    await w.call("POST", url(id, "/messages"), { text });
    await until(() => w.script.heard.length === cut.length, "the model's turn");
  }
  const [first, second] = cut as [string, string];
  const sees = [watcher(w, first), watcher(w, second)];
  await settle(600);
  await w.restart();
  w.script.release();
  views.push({ why: "after a restart", ...(await sees[0]!()) });
  views.push({ why: "after a restart, the other", ...(await sees[1]!()) });
  w.script.push({ text: "Went on." });
  await ask("continue", "POST", url(first, "/resume"), {});
  await w.idle(first);
  views.push({ why: "continued", ...(await sees[0]!()) });
  await ask("continue again", "POST", url(first, "/resume"), {});
  await ask("dismiss", "POST", url(second, "/resume"), { dismiss: true });
  views.push({ why: "dismissed", ...(await sees[1]!()) });
  await ask("no such chat", "POST", url("no-such-chat", "/resume"), {});
  return { steps: list, views, heard: w.script.heard };
}

await record("chat-open", [["open", open], ["send", send], ["stream", stream], ["stop", stop], ["resume", resume]]);
