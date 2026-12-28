/**
 * CP1.2 (docs/RUST_TASKS.md): a recording of a chat's queue, goal, steering and restart as the TypeScript does them
 * today. The real server on a new data folder, a scripted model and made-up chats only (chat-scripted.ts).
 *
 * Writes `chat-queue.jsonl`; `packages/core/src/chat-queue.scenarios.test.ts` holds it to the TypeScript. One line per
 * part: `queue` (change, move, remove, send now, empty), `stop` (what Stop leaves of the queue), `steer`, `goal` and
 * `restart`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/chat-queue.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The model turn: the messages and the tools in, text and tool calls out; Stop aborts it. `heard` in each part is
 *   what the turns that took an answer were given last.
 * - The goal check: a model turn without tools, given the goal and the latest work, answering `{"done","missing"}`
 *   (`checks` in `goal`).
 * - Checkpoints of a code chat's folder (see chat-open.ts).
 * - The data folder: one JSON file per chat (the goal is kept in it), and the list of turns a restart cut.
 * - `notifier`, `computer.userSpoke`, timers (the queue's next try), random ids and the clock.
 */
import { record, settle, steps, until, watcher, type Obj, type World } from "./chat-scripted.js";

const url = (id: string, more = "") => `/api/conversations/${id}${more}`;

/** A chat that is answering (held), with what a part needs to look at it. */
async function busy(w: World, body: Obj = {}) {
  const id = await w.chat(body);
  const see = watcher(w, id);
  const { list, ask } = steps(w);
  const views: Obj[] = [];
  const look = async (why: string) => void views.push({ why, ...(await see()) });
  const heard = (n: number) => until(() => w.script.heard.length >= n, `model turn ${n}`);
  const queued = async () => ((await w.get(id)).session.queued ?? []) as Array<{ id: string; text: string }>;
  const send = (text: string, more: Obj = {}) => ask(`send ${text}`, "POST", url(id, "/messages"), { text, ...more });
  return { id, list, ask, views, look, heard, queued, send };
}

async function queue(w: World): Promise<Obj> {
  const c = await busy(w);
  w.script.push({ hold: true, text: "First answered." });
  await c.send("first");
  await c.heard(1);
  for (const text of ["a", "b", "c", "d"]) await c.send(text);
  await c.look("four wait");
  const [a, b, third, d] = (await c.queued()) as [{ id: string }, { id: string }, { id: string }, { id: string }];
  await c.ask("change a message", "PATCH", url(c.id, `/queue/${b.id}`), { text: "b, changed" });
  await c.ask("an empty change", "PATCH", url(c.id, `/queue/${b.id}`), { text: " " });
  await c.ask("change what is not there", "PATCH", url(c.id, "/queue/no-such"), { text: "x" });
  await c.ask("move the third first", "POST", url(c.id, `/queue/${third.id}/move`), { to: 0 });
  await c.ask("a bad position", "POST", url(c.id, `/queue/${third.id}/move`), { to: "x" });
  await c.ask("move what is not there", "POST", url(c.id, "/queue/no-such/move"), { to: 1 });
  await c.ask("remove one", "DELETE", url(c.id, `/queue/${d.id}`));
  await c.ask("remove it again", "DELETE", url(c.id, `/queue/${d.id}`));
  await c.ask("send now what is not there", "POST", url(c.id, "/queue/no-such/now"), {});
  await c.look("changed");
  await c.ask("send now", "POST", url(c.id, `/queue/${a.id}/now`), {});
  await settle(400);
  await c.look("after send now");
  w.script.release();
  await w.idle(c.id);
  await c.look("all answered");
  w.script.push({ hold: true, text: "Held." });
  const before = w.script.heard.length;
  await c.send("again");
  await c.heard(before + 1);
  await c.send("e");
  await c.send("f");
  await c.ask("empty the queue", "DELETE", url(c.id, "/queue"));
  await c.ask("empty it again", "DELETE", url(c.id, "/queue"));
  w.script.release();
  await w.idle(c.id);
  await c.look("emptied");
  return { steps: c.list, views: c.views, heard: w.script.heard };
}

async function stop(w: World): Promise<Obj> {
  const out: Obj[] = [];
  for (const [name, body] of [["stop", {}], ["stop and send next", { after: "next" }], ["stop and clear", { after: "clear" }]] as const) {
    const c = await busy(w);
    const from = w.script.heard.length;
    w.script.push({ hold: true }, { text: "Next answered." }, { text: "And the last." });
    await c.send("first");
    await c.heard(from + 1);
    await c.send("g");
    await c.send("h");
    await c.ask(name, "POST", url(c.id, "/stop"), body);
    await w.idle(c.id);
    await c.look("after stop");
    await c.ask("let the queue go on", "POST", url(c.id, "/queue/resume"), {});
    await w.idle(c.id);
    await c.look("went on");
    w.script.queue.length = 0;
    out.push({ name, steps: c.list, views: c.views, heard: w.script.heard.slice(from) });
  }
  return { scenarios: out };
}

async function steer(w: World): Promise<Obj> {
  const c = await busy(w, { kind: "code", mode: "auto-edit" });
  w.script.push({ hold: true, tools: [["write_file", { path: "one.txt", content: "1\n" }]] }, { text: "Done, with the note." });
  await c.send("write the file");
  await c.heard(1);
  await c.send("and keep it short", { steer: true });
  await c.look("the note waits for the next step");
  w.script.release();
  await w.idle(c.id);
  await c.look("joined the turn");
  w.script.push({ text: "Plain." });
  await c.send("a note while free", { steer: true });
  await w.idle(c.id);
  await c.look("sent as a message");
  return { steps: c.list, views: c.views, heard: w.script.heard };
}

async function goal(w: World): Promise<Obj> {
  const checks: string[] = [];
  const verdicts: string[] = [];
  w.script.side = (system, last, hasTools) => {
    if (system.startsWith("You check whether a goal is fully done")) {
      checks.push(last);
      const verdict = verdicts.shift() ?? '{"done": false, "missing": "the example is not finished"}';
      return verdict === "fail" ? { error: "The check's model is not available." } : { text: verdict };
    }
    return hasTools ? undefined : { text: "ok" };
  };
  const out: Obj[] = [];
  const run = async (name: string, answers: string[], ends: RegExp, rounds: number) => {
    const c = await busy(w);
    const from = { heard: w.script.heard.length, checks: checks.length };
    verdicts.splice(0, verdicts.length, ...answers);
    for (let i = 0; i < rounds; i++) w.script.push({ text: `Round ${i + 1}.` });
    await c.ask("no goal yet", "GET", url(c.id, "/goal"));
    await c.ask("set the goal", "POST", url(c.id, "/goal"), { goal: "  Make the example complete  " });
    await until(async () => ((await w.get(c.id)).events as Obj[]).some((e) => e.type === "note" && ends.test(e.text as string)), `${name}: the end of the goal`);
    await w.idle(c.id);
    await c.look("ended");
    await c.ask("the goal after", "GET", url(c.id, "/goal"));
    w.script.queue.length = 0;
    out.push({ name, steps: c.list, views: c.views, heard: w.script.heard.slice(from.heard), checks: checks.slice(from.checks) });
  };
  await run("reached on the second round", ['{"done": false, "missing": "the list"}', '{"done": true}'], /^Goal reached/, 2);
  await run("given up after seven rounds", [], /^Stopped after 7 rounds/, 7);
  await run("the check fails", ["fail"], /^The goal check failed/, 1);

  const c = await busy(w);
  w.script.push({ hold: true });
  const before = w.script.heard.length;
  await c.ask("set a goal", "POST", url(c.id, "/goal"), { goal: "Another example" });
  await c.heard(before + 1);
  await c.ask("take it off while working", "POST", url(c.id, "/goal"), { goal: "" });
  await c.ask("take it off again", "POST", url(c.id, "/goal"), { goal: "" });
  w.script.release();
  await w.idle(c.id);
  await c.look("no goal");
  await c.ask("no such chat", "POST", url("no-such-chat", "/goal"), { goal: "x" });
  out.push({ name: "taken off", steps: c.list, views: c.views });
  return { scenarios: out };
}

/**
 * A restart with messages waiting after Stop, and one in the middle of a goal's turn. A restart while messages wait
 * behind a running turn is not recorded: how far they get before the app is gone depends on the computer's speed.
 */
async function restart(w: World): Promise<Obj> {
  const waiting = await busy(w);
  w.script.push({ hold: true });
  await waiting.send("first");
  await waiting.heard(1);
  await waiting.send("waiting one");
  await waiting.send("waiting two");
  await waiting.ask("stop", "POST", url(waiting.id, "/stop"), {});
  await w.idle(waiting.id);
  await waiting.look("stopped with two waiting");

  const goal = await busy(w);
  w.script.push({ hold: true });
  await goal.ask("set a goal", "POST", url(goal.id, "/goal"), { goal: "Outlive a restart" });
  await goal.heard(2);
  await goal.look("working on the goal");
  await settle(600);
  await w.restart();
  w.script.release();

  await waiting.look("after the restart");
  await waiting.ask("let the queue go on", "POST", url(waiting.id, "/queue/resume"), {});
  await w.idle(waiting.id);
  await waiting.look("after the queue's go on");

  await goal.look("after the restart");
  await goal.ask("the goal is still there", "GET", url(goal.id, "/goal"));
  w.script.side = (system, _last, hasTools) => (system.startsWith("You check whether a goal is fully done") ? { text: '{"done": true}' } : hasTools ? undefined : { text: "ok" });
  w.script.push({ text: "Finished." });
  await goal.ask("continue", "POST", url(goal.id, "/resume"), {});
  await until(async () => ((await w.get(goal.id)).events as Obj[]).some((e) => e.type === "note" && /^Goal reached/.test(e.text as string)), "the goal is reached");
  await w.idle(goal.id);
  await goal.look("the goal is checked after the restart");
  return { waiting: { steps: waiting.list, views: waiting.views }, goal: { steps: goal.list, views: goal.views }, heard: w.script.heard };
}

await record("chat-queue", [["queue", queue], ["stop", stop], ["steer", steer], ["goal", goal], ["restart", restart]]);
