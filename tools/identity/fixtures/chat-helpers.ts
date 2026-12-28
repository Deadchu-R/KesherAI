/**
 * CP1.7 (docs/RUST_TASKS.md): a recording of a chat's helper runs, chat checks, background commands and coach as the
 * TypeScript does them today. The real server on a new data folder, a scripted model, a fake process and made-up chats
 * only (chat-scripted.ts); no program is run.
 *
 * Writes `chat-helpers.jsonl`; `packages/core/src/chat-helpers.scenarios.test.ts` holds it to the TypeScript. One line
 * per part: `helpers`, `checks`, `background` and `coach`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/chat-helpers.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The model turn, of the chat and of each helper (`helperHeard`); the coach's turn without tools (`briefs`), with the
 *   chat's tool names, plugins and models. Reported token counts.
 * - What a helper's model is picked from: the graphics card's memory, the local model files, the loaded engine (none
 *   here, so a helper takes the chat's model), and whether that model is in the cloud; the once-per-project answer in
 *   the settings (`config.helpers.cloudProjects`).
 * - The chat checks' file of runs, a temporary chat and its folder per scenario, deleted after.
 * - Background commands: `spawn(command, folder, env)`, `kill(pid)`, a process's start time, its output and end, free
 *   memory, the clock, the log file and list in `background/`, and a message into the chat when one ends (`hostCalls`;
 *   fakes here). "Run in background" on a command already running takes over a real process: only its refusal is here.
 * - The coach's notes file, the data folder's chats (usage totals), random ids and the clock.
 */
import { EventEmitter } from "node:events";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { BackgroundCommands } from "../../../packages/core/src/background-commands.js";
import { record, settle, steps, until, watcher, type Json, type Obj, type Reply, type World } from "./chat-scripted.js";

const url = (id: string, more = "") => `/api/conversations/${id}${more}`;

async function helpers(w: World): Promise<Obj> {
  const helperQueue: Reply[] = [];
  const helperHeard: Obj[] = [];
  w.script.side = (system, last, hasTools) => {
    if (system.includes("You are a helper of another assistant")) {
      helperHeard.push({ last: last.split("\n\n[KesherAI]")[0] });
      return helperQueue.shift() ?? { text: "Nothing more to report." };
    }
    return hasTools ? undefined : { text: "ok" };
  };
  const folder = await w.folder("example-project");
  await writeFile(join(folder, "example.txt"), "The example number is 41.\n");
  const id = await w.chat({ kind: "code", mode: "auto-edit", workspace: folder });
  const see = watcher(w, id);
  const { list, ask } = steps(w);
  const views: Obj[] = [];
  const look = async (why: string) => void views.push({ why, ...(await see()) });
  const runs = async () => (await w.call("GET", url(id, "/helpers"))).reply.runs as Array<{ id: string; state: string; title?: string }>;
  const state = (title: string, wanted: string) => until(async () => (await runs()).find((r) => r.title === title && r.state === wanted), `${title} ${wanted}`);
  const part = (title: string, more: Obj = {}) => ({ task: `${title}: read example.txt and say the number.`, title, type: "lookup", ...more });
  await ask("before any", "GET", url(id, "/helpers"));

  w.script.push({ tools: [["delegate", { parts: [part("Find the number")] }]] }, { text: "The number is 41." });
  helperQueue.push({ tools: [["read_file", { path: "example.txt" }]] }, { text: "example.txt says 41." });
  await ask("a message that hands work to a helper", "POST", url(id, "/messages"), { text: "Find the example number" });
  const asking = await state("Find the number", "asking");
  await ask("it asks before a cloud model reads the project", "GET", url(id, `/helpers/${asking.id}`));
  await ask("yes", "POST", url(id, `/helpers/${asking.id}/answer`), { yes: true });
  await w.idle(id);
  await look("reported");
  await ask("the run", "GET", url(id, `/helpers/${asking.id}`));
  await ask("a note after it ended", "POST", url(id, `/helpers/${asking.id}/message`), { text: "one more thing" });
  await ask("stop after it ended", "POST", url(id, `/helpers/${asking.id}/stop`), {});

  w.script.push({ tools: [["delegate", { parts: [part("Watch one", { background: true }), part("Watch two", { background: true })], goal: "Two example watches" }]] }, { text: "Both are running." });
  helperQueue.push({ hold: true, text: "The first is done." }, { hold: true, text: "The second is done." });
  await ask("two in the background", "POST", url(id, "/messages"), { text: "Watch in the background" });
  const one = await state("Watch one", "running");
  const two = await state("Watch two", "running");
  await w.idle(id);
  await until(() => helperHeard.length >= 4, "both helpers asked the model");
  await look("running behind the chat");
  await ask("no such run", "GET", url(id, "/helpers/no-such-run"));
  await ask("another chat's run", "GET", url("no-such-chat", `/helpers/${one.id}`));
  await ask("an empty note", "POST", url(id, `/helpers/${one.id}/message`), { text: " " });
  await ask("a note", "POST", url(id, `/helpers/${one.id}/message`), { text: "Look at the second line too." });
  await ask("continue one that still runs", "POST", url(id, `/helpers/${one.id}/continue`), { text: "go on" });
  await ask("continue with nothing", "POST", url(id, `/helpers/${one.id}/continue`), { text: "" });
  await ask("a name and a note of the owner's", "PUT", url(id, `/helpers/${one.id}/label`), { name: "Example watcher", note: "mine" });
  await ask("review with no decision", "POST", url(id, `/helpers/${one.id}/review`), {});
  await ask("a bad path", "POST", url(id, `/helpers/${one.id}/review`), { decision: "accepted", path: 5 });
  await ask("hunks without a file", "POST", url(id, `/helpers/${one.id}/review`), { decision: "accepted", hunks: [0] });
  await ask("review a run with no changes", "POST", url(id, `/helpers/${one.id}/review`), { decision: "accepted" });
  await ask("stop one", "POST", url(id, `/helpers/${two.id}/stop`), {});
  await state("Watch two", "stopped");
  w.script.release();
  await state("Watch one", "done");
  await settle();
  w.script.push({ text: "I read the report." });
  await ask("the next message carries the report", "POST", url(id, "/messages"), { text: "What did they find?" });
  await w.idle(id);
  await look("the report reached the chat");

  helperQueue.push({ text: "The second line is empty." });
  await ask("continue an ended one", "POST", url(id, `/helpers/${one.id}/continue`), { text: "And the second line?" });
  await state("Watch one", "done");
  await settle();
  w.script.push({ tools: [["delegate", { parts: [part("Watch three", { background: true })] }]] }, { text: "Running." });
  helperQueue.push({ hold: true });
  await w.call("POST", url(id, "/messages"), { text: "One more watch" });
  await state("Watch three", "running");
  await w.idle(id);
  await ask("stop all", "POST", url(id, "/helpers/stop"), {});
  await state("Watch three", "stopped");
  await ask("stop all with none", "POST", url(id, "/helpers/stop"), {});
  await ask("the runs", "GET", url(id, "/helpers"));
  await ask("only an outside agent is started here", "POST", url(id, "/helpers"), { kind: "lookup", task: "x" });
  await ask("an outside agent in no such chat", "POST", url("no-such-chat", "/helpers"), { kind: "external", task: "x" });
  return { steps: list, views, heard: w.script.heard, helperHeard };
}

async function checks(w: World): Promise<Obj> {
  const { list, ask } = steps(w);
  // A run reads "done" a moment before the runner is free for the next one.
  const job = async (id: string) => until(async () => {
    const all = (await w.call("GET", "/api/chat-checks")).reply as { running: unknown; runs: Array<{ id: string; state: string }> };
    return !all.running && all.runs.some((r) => r.id === id && r.state !== "running");
  }, "the checks' run");
  // The scenarios' words change as checks are added: only their ids are kept.
  const summary = (r: Json) => ({ ...r, scenarios: r.scenarios.map((s: Obj) => s.id).filter((s: string) => ["plain-math", "english-reply"].includes(s)) });
  const start = async (why: string, body: Obj) => ((await ask(why, "POST", "/api/chat-checks/run", body)) as { job: string }).job;
  await ask("nothing ran yet", "GET", "/api/chat-checks", undefined, undefined, summary);
  await ask("another device only looks", "GET", "/api/chat-checks", undefined, "phone", summary);
  await ask("another device runs none", "POST", "/api/chat-checks/run", {}, "phone");
  await ask("another device stops none", "POST", "/api/chat-checks/stop", {}, "phone");
  await ask("an unknown scenario", "POST", "/api/chat-checks/run", { ids: ["no-such-check"] });
  await ask("stop with nothing running", "POST", "/api/chat-checks/stop", {});
  await ask("no such run", "GET", "/api/chat-checks/no-such-run");
  w.script.push({ text: "391" }, { text: "The capital of Japan is Kyoto." });
  const first = await start("two checks, one answered wrong", { ids: ["plain-math", "english-reply"] });
  await job(first);
  await ask("the result", "GET", `/api/chat-checks/${first}`);
  w.script.push({ hold: true, text: "391" });
  const before = w.script.heard.length;
  const second = await start("a run that is stopped", { ids: ["plain-math", "english-reply"], model: "scripted/n" });
  await until(() => w.script.heard.length > before, "the first check's turn");
  await ask("one at a time", "POST", "/api/chat-checks/run", {});
  await ask("stop", "POST", "/api/chat-checks/stop", {});
  w.script.release();
  await job(second);
  await ask("what the stopped run holds", "GET", `/api/chat-checks/${second}`);
  await ask("both runs, newest first", "GET", "/api/chat-checks", undefined, undefined, summary);
  await settle();
  await ask("the checks' chats are gone", "GET", "/api/conversations");
  return { steps: list, heard: w.script.heard };
}

/** A process that prints and ends when the recording says so. */
class FakeProcess extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  constructor(readonly pid: number) {
    super();
  }
}

async function background(w: World): Promise<Obj> {
  const hostCalls: Obj[] = [];
  const processes: FakeProcess[] = [];
  let free = 8 * 1024 ** 3;
  // The server keeps the commands' object to itself: it is caught as it starts, on a new start of the server.
  let registry: { deps: Obj } | undefined;
  const real = BackgroundCommands.prototype.start;
  BackgroundCommands.prototype.start = function (this: BackgroundCommands) {
    registry = this as unknown as { deps: Obj };
    return real.call(this);
  };
  await w.restart();
  if (!registry) throw new Error("the background commands were not made");
  Object.assign(registry.deps, {
    spawn: (command: string, cwd: string) => {
      const child = new FakeProcess(1000 + processes.length);
      processes.push(child);
      hostCalls.push({ host: "spawn", command, cwd, pid: child.pid });
      return child;
    },
    kill: (pid: number) => void hostCalls.push({ host: "kill", pid }),
    startedAtOf: async () => undefined,
    now: () => Date.UTC(2020, 0, 1),
    lowMemoryStop: () => true,
    memory: () => ({ free, total: 16 * 1024 ** 3 }),
    memoryPollMs: 20,
  });
  const folder = await w.folder("example-project");
  const id = await w.chat({ kind: "code", mode: "ask", workspace: folder });
  const see = watcher(w, id);
  const { list, ask } = steps(w);
  const views: Obj[] = [];
  const look = async (why: string) => void views.push({ why, ...(await see()) });
  const commands = async () => (await w.call("GET", url(id, "/commands"))).reply.commands as Array<{ id: string; state: string }>;
  /** A turn that starts one command in the background, with the yes it asks for. */
  const start = async (command: string) => {
    w.script.push({ tools: [["run_command", { command, background: true }]] }, { text: `Started ${command}.` });
    await w.call("POST", url(id, "/messages"), { text: `Start ${command}` });
    const card = await until(async () => ((await w.get(id)).session.pendingApprovals as string[])[0], "the card");
    await w.call("POST", url(id, `/approvals/${card}`), { decision: "allow" });
    await w.idle(id);
    return (await commands()).find((c) => c.state === "running")!.id;
  };
  const output = (cid: string, lines: string) => {
    processes.at(-1)!.stdout.write(lines);
    return until(async () => ((await w.call("GET", url(id, `/commands/${cid}/output`))).reply.output as string).includes(lines.trim().split("\n").at(-1)!), "the output");
  };
  await ask("none yet", "GET", url(id, "/commands"));
  await ask("no such chat", "GET", url("no-such-chat", "/commands"));

  const first = await start("example-build");
  await look("started");
  await ask("running", "GET", url(id, "/commands"));
  await output(first, "step 1\nstep 2\nstep 3\n");
  await ask("its last lines", "GET", url(id, `/commands/${first}/output?tail=2`));
  await ask("another chat's command", "GET", url("no-such-chat", `/commands/${first}/output`));
  await ask("run in background what is not running", "POST", url(id, "/tool-calls/no-such-call/background"), {});
  w.script.push({ text: "The build ended well." });
  processes.at(-1)!.emit("close", 0);
  await until(async () => ((await w.get(id)).events as Obj[]).some((e) => e.type === "assistant" && e.text === "The build ended well."), "the wake");
  await w.idle(id);
  await look("it ended and the chat was told");
  await ask("ended", "GET", url(id, "/commands"));
  await ask("stop what ended", "POST", url(id, `/commands/${first}/stop`), {});

  const second = await start("example-server");
  await ask("stop", "POST", url(id, `/commands/${second}/stop`), {});
  await ask("stop no such command", "POST", url(id, "/commands/no-such/stop"), {});
  processes.at(-1)!.emit("close", null);
  await settle();
  await look("a stopped command wakes nothing");

  const third = await start("example-watch");
  w.script.push({ text: "I see it was stopped." });
  free = 1024 ** 2 * 100;
  await until(async () => (await commands()).find((c) => c.id === third)?.state === "stopped", "the low-memory stop");
  await until(async () => ((await w.get(id)).events as Obj[]).some((e) => e.type === "assistant" && e.text === "I see it was stopped."), "told of the stop");
  await w.idle(id);
  free = 8 * 1024 ** 3;
  await look("stopped for low memory");
  await ask("its output says why", "GET", url(id, `/commands/${third}/output`));
  const listed = (reply: Json) => ({ commands: [...reply.commands].sort((a, b) => (a.command < b.command ? -1 : 1)) });
  await ask("all three", "GET", url(id, "/commands"), undefined, undefined, listed);
  await w.call("DELETE", url(id));
  await ask("gone with the chat", "GET", url(id, "/commands"));
  return { steps: list, views, hostCalls };
}

async function coach(w: World): Promise<Obj> {
  const briefs: string[] = [];
  const answers: Reply[] = [
    { text: 'Here is my answer: {"suggestions":[{"kind":"prompt","title":"Name the file","why":"The read failed once.","example":"Read example.txt"}],"learned":["Prefers short answers"]}' },
    { text: "no JSON here" },
    { error: "The coach's model is not available." },
  ];
  w.script.side = (system, last, hasTools) => {
    if (!system.startsWith("You are the coach")) return hasTools ? undefined : { text: "ok" };
    // The list of tools differs between Windows and Linux.
    briefs.push(last.replace(/^Tools the model has: .*$/m, "Tools the model has: <the chat's tools>"));
    return answers.shift() ?? { text: "{}" };
  };
  const { list, ask } = steps(w);
  /** The counts as reported by the model, under names the cleaner does not take for estimates. */
  const counts = (stats: Json[]) => stats.map(({ inputTokens, outputTokens, wastedTokens, ...rest }) => ({ ...rest, in: inputTokens, out: outputTokens, wasted: wastedTokens }));
  const id = await w.chat({ kind: "code", mode: "auto-edit" });
  await ask("a chat with no requests", "GET", url(id, "/usage"), undefined, undefined, counts);
  await ask("the coach has nothing to read", "POST", url(id, "/coach"), {});
  w.script.push({ tools: [["read_file", { path: "no-such-file.txt" }]], usage: [1000, 40] }, { text: "It is not there.", usage: [1100, 20] });
  await w.call("POST", url(id, "/messages"), { text: "Read the example file" });
  await w.idle(id);
  w.script.push({ text: "Hello.", usage: [1200, 5] });
  await w.call("POST", url(id, "/messages"), { text: "Say hello" });
  await w.idle(id);
  await ask("per request", "GET", url(id, "/usage"), undefined, undefined, counts);
  await ask("no such chat", "GET", url("no-such-chat", "/usage"));
  const coached = (reply: Json) => ({ ...reply, ...(reply.stats ? { stats: counts(reply.stats) } : {}) });
  await ask("ask the coach", "POST", url(id, "/coach"), {}, undefined, coached);
  await ask("an answer with no JSON", "POST", url(id, "/coach"), { modelId: "scripted/n" }, undefined, coached);
  await ask("the coach's model fails", "POST", url(id, "/coach"), {}, undefined, coached);
  await ask("an unknown model", "POST", url(id, "/coach"), { modelId: "no-such/model" });
  await ask("no such chat", "POST", url("no-such-chat", "/coach"), {});
  await w.restart();
  await ask("per request, from the file", "GET", url(id, "/usage"), undefined, undefined, counts);
  await ask("totals", "GET", "/api/usage", undefined, undefined, (r: Json) => ({
    requests: r.totals.requests,
    calls: r.totals.calls,
    in: r.totals.inputTokens,
    out: r.totals.outputTokens,
    wasted: r.totals.wastedTokens,
    failedSteps: r.totals.failedSteps,
    estimated: r.totals.estimated,
    byModel: r.byModel,
    byDay: Object.values(r.byDay),
    costly: r.costly.map((c: Json) => ({ conversationId: c.conversationId, title: c.title, prompt: c.prompt, total: c.tokens, wasted: c.wasted })),
  }));
  await ask("what it learned", "GET", "/api/coach/profile");
  await ask("an empty note", "POST", "/api/coach/profile", { text: " " });
  await ask("a note", "POST", "/api/coach/profile", { text: "Works on an example project" });
  await ask("the same note in capitals", "POST", "/api/coach/profile", { text: "WORKS ON AN EXAMPLE PROJECT" });
  await ask("change one", "PUT", "/api/coach/profile/0", { text: "Prefers very short answers" });
  await ask("change what is not there", "PUT", "/api/coach/profile/9", { text: "x" });
  await ask("remove one", "DELETE", "/api/coach/profile?index=0");
  await ask("remove all", "DELETE", "/api/coach/profile");
  await ask("settings", "PUT", "/api/coach/settings", { learn: true, modelId: "scripted/n" });
  await ask("the settings are kept", "GET", "/api/coach/profile");
  await ask("back to the chat's model", "PUT", "/api/coach/settings", { modelId: null, learn: false });
  await ask("as before", "GET", "/api/coach/profile");
  return { steps: list, briefs };
}

await record("chat-helpers", [["helpers", helpers], ["checks", checks], ["background", background], ["coach", coach]]);
