/**
 * SD2.1 (docs/RUST_TASKS.md): a recording of the journal's captures and analyses, the recorded ideas' analyses and the
 * chats' timers, as the TypeScript does them today. Screens, meetings, recordings and models are made-up stand-ins,
 * the clock is the recording's own and the files are in a temporary folder.
 *
 * Writes `journal.jsonl`; `packages/core/src/journal.scenarios.test.ts` holds it to the TypeScript. One line per story
 * (`journal`, `ideas`, `timers`): each step with what came back, what was asked of the stand-ins and the files after;
 * then `prompts` (each system prompt once, named `<promptN>` in the steps). Random ids are written `<idN>`, and local
 * date texts as `<local ISO-time>` (they differ between computers). The time zone is UTC.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/journal.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The clock, the local time zone and timers; new random ids; files under the journal's, ideas' and chats' folders.
 * - Journal: take a capture (window, text, frame), the model (or none; on this computer or cloud), old meeting
 *   recordings to prune.
 * - Ideas: the model, speech to text, kept recordings, projects, search of past chats, start research and wait for it,
 *   save a note, add a task.
 * - Timers: send a message to a chat, whether the chat exists, a new chat, the check-back and scheduled signals,
 *   a notification.
 */
import { mock } from "node:test";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { writeGolden } from "../golden.mjs";

process.env.TZ = "UTC";
type Obj = Record<string, unknown>;
const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
const MIN = 60_000;
const DAY = 86_400_000;
const realDelay = globalThis.setTimeout;
Date.prototype.toLocaleString = function (this: Date) {
  return `<local ${this.toISOString()}>`;
};
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: T0 });
// A file save that meets a busy file (Windows) and a taken file lock wait a moment and try again: real time for those,
// or the made-up clock never gets there and the step hangs.
const madeUpDelay = globalThis.setTimeout;
globalThis.setTimeout = ((fn: (...a: unknown[]) => void, ms?: number, ...rest: unknown[]) =>
  (/(replace-file|store-lock)\.[jt]s/.test(new Error().stack ?? "") ? realDelay : madeUpDelay)(fn, ms, ...rest)) as typeof setTimeout;

const { Journal } = await import("../../../packages/core/src/journal.js");
const { Ideas, plainError } = await import("../../../packages/core/src/ideas.js");
const { ChatTimers, parseWhen, timerTools } = await import("../../../packages/core/src/chat-timers.js");
const schedule = await import("../../../packages/core/src/chat-schedule.js");
const { SUMMARY_PROMPT, TRIED_PROMPT } = await import("../../../packages/shared/src/ideas.js");

const top = realpathSync(await mkdtemp(join(tmpdir(), "journal-")));
const lines: Obj[] = [];
const ids = new Map<string, string>();
const prompts = new Map<string, string>();
const id = (value: string) => ids.get(value) ?? (ids.set(value, `<id${ids.size + 1}>`), ids.get(value)!);
const text = (s: string) => {
  let t = s.split(top).join("ROOT");
  if (t.includes("ROOT")) t = t.replaceAll("\\", "/");
  return t.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, id)
    // Timers and runs cut a random id to 8 characters.
    .replace(/(?<![\w-])(?=[0-9]*[a-f]|[a-f]*[0-9])[0-9a-f]{8}(?![\w-])/g, id);
};
const masked = (v: unknown, key = ""): unknown => {
  if (key === "platform") return "<platform>";
  if (typeof v === "string") return (key === "id" || key === "taskId") && /^[0-9a-f]{8}$/.test(v) ? id(v) : text(v);
  if (Array.isArray(v)) return v.map((x) => masked(x, key));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), masked(x, k)]));
  return v;
};
/** Waits (in real time) for work that runs on its own; the recording's clock does not move. */
const until = async (ready: () => unknown) => {
  for (let i = 0; i < 1000; i++) {
    if (await ready()) return;
    await new Promise((done) => realDelay(done, 5));
  }
  throw new Error("the work did not finish");
};
const settle = () => new Promise((done) => realDelay(done, 50));
async function files(dir: string): Promise<Obj> {
  const out: Array<[string, unknown]> = [];
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => [])) {
    if (!e.isFile()) continue;
    const path = join(e.parentPath, e.name);
    const body = await readFile(path, "utf8").catch(() => "");
    out.push([text(relative(dir, path).replaceAll("\\", "/")), body]);
  }
  return Object.fromEntries(out.sort(([a], [b]) => (a < b ? -1 : 1)));
}
let log: unknown[] = [];
let steps: unknown[] = [];
let folder = top;
let before: Obj = {};
/** One step: what came back, what was asked of the stand-ins, and the files that changed. */
async function step(what: string, act: () => unknown): Promise<unknown> {
  log = [];
  let result: unknown;
  try {
    result = await act();
  } catch (e) {
    result = { error: (e as Error).message };
  }
  await settle();
  // A save still under way (a busy file is tried again) ends before the files are read.
  await until(async () => !(await readdir(folder, { recursive: true }).catch(() => [])).some((f) => /\.(tmp|lock)$/.test(f)));
  const after = await files(folder);
  const changed: Obj = Object.fromEntries(Object.entries(after).filter(([k, v]) => before[k] !== v));
  for (const k of Object.keys(before)) if (!(k in after)) changed[k] = null;
  before = after;
  steps.push(masked({ what, ...(result === undefined ? {} : { result }), ...(log.length ? { log } : {}), ...(Object.keys(changed).length ? { files: changed } : {}) }));
  return result;
}
const begin = (name: string) => {
  mock.timers.setTime(T0);
  ids.clear();
  steps = [];
  before = {};
  folder = join(top, name);
};
const end = (part: string, name: string) => void lines.push({ part, name, steps });
const ask = (system: string) => {
  if (!prompts.has(system)) prompts.set(system, `<prompt${prompts.size + 1}>`);
  return prompts.get(system)!;
};

// ---------- the journal ----------

{
  begin("journal");
  let next: Obj | Error = {};
  let answer: string | Error = "{}";
  let model: { local: boolean; id: string } | undefined = { local: true, id: "example-local" };
  const journal = new Journal(
    folder,
    () =>
      model && {
        ...model,
        turn: (async (req: { messages: Array<{ role: string; content: string }> }) => {
          log.push({ model: { system: ask(req.messages[0]!.content), user: req.messages[1]!.content } });
          if (answer instanceof Error) throw answer;
          return { text: answer };
        }) as never,
      },
    async (frame, s) => {
      log.push({ capture: { frame, exclude: s.excludeApps } });
      if (next instanceof Error) throw next;
      await writeFile(frame, "frame");
      return { t: Date.now(), app: "Editor", title: "example.txt", frame: "", hash: "h1", ...next } as never;
    },
  );
  const capture = (what: string, value: Obj | Error, minutes = 1) =>
    step(what, async () => {
      mock.timers.setTime(Date.now() + minutes * MIN);
      next = value;
      await (journal as never as { captureOnce(): Promise<void> }).captureOnce();
      return (await journal.info()).status;
    });
  const day = "2026-12-28";
  await step("first look", () => journal.info());
  await step("settings", () => journal.update({ enabled: true, intervalSec: 5, excludeApps: ["Secret.exe", ""], keepFramesDays: 999, phone: true, modelId: "example-local" }));
  await step("settings cleared", () => journal.update({ modelId: "", pausedUntil: T0 + 5 * MIN, keepFramesDays: 7 }));
  await step("phone allowed", () => journal.phoneAllowed());
  await step("too little to sum up", () => journal.summarize(day));
  await capture("a screen", { text: "Fold the example boat today\nshort\nAsk Dana for paper" });
  await capture("the same screen", {});
  await capture("another screen", { app: "Mail", title: "Inbox - example", hash: "h2", text: "x".repeat(6500) });
  await capture("a password manager", { app: "KeePass.exe", title: "vault" });
  await capture("an excluded app", { app: "secret", title: "notes" });
  await capture("a private window", { app: "Browser", title: "Example (Incognito)" });
  await capture("skipped by the reader", { skipped: "rule", app: "Bank", title: "balance" });
  await capture("away", { idle: true, app: "", title: "", frame: undefined });
  await capture("the reader fails", new Error("no screen"));
  await capture("a meeting window", { app: "Zoom", title: "Zoom Meeting", hash: "h3" });
  await capture("still meeting", { app: "Zoom", title: "Zoom Meeting", hash: "h4" }, 3);
  model = undefined;
  await step("no model", () => journal.summarize(day));
  model = { local: false, id: "example-cloud" };
  await step("a cloud model", () => journal.summarize(day));
  model = { local: true, id: "example-local" };
  answer = new Error("model is loading");
  await step("the model fails", () => journal.summarize(day));
  answer = JSON.stringify({ observations: [{ from: "12:01", to: "12:05", kind: "focus", text: "Worked on the example boat." }, { text: "No times." }, { from: "bad" }], actions: [{ text: "Send Dana the plan", who: "Dana" }, { text: "Buy paper" }], entities: [{ name: "Dana", kind: "person", note: "asked for paper" }, { name: "Boat", kind: "odd" }, { name: "x" }] });
  const summed = (await step("summed up", () => journal.summarize(day))) as { actions: Array<{ id: string }> };
  await step("nothing new", () => journal.summarize(day));
  await step("summed up again", () => journal.summarize(day, true));
  await step("the day", () => journal.day(day));
  await step("the week", () => journal.week(day));
  const entities = await journal.listEntities();
  await step("edit an entity", () => journal.editEntity(entities[0]!.id, { name: " Dana Example ", kind: "person", merge: [entities[1]!.id], parent: entities[0]!.id }));
  await step("edit no entity", () => journal.editEntity("nobody", {}));
  await step("an action done", () => journal.setAction(day, summed.actions[0]!.id, "done"));
  await step("open actions", () => journal.openActions());
  const started = (await step("a meeting starts", () => journal.startMeeting("  Example planning  "))) as { meeting: { id: string } };
  const meeting = started.meeting.id;
  await step("too little said", () => journal.finishMeeting(day, meeting));
  await step("said by me", () => journal.addSegment(day, meeting, T0 + 21 * MIN, "  We should ship the example boat on Friday.  ", "me"));
  await step("said by others", () => journal.addSegment(day, meeting, T0 + 20 * MIN, "Agreed, if the sail is ready.", "others", [{ start: 0, end: 1, text: "Agreed" }]));
  await step("speakers told apart", () => journal.replaceOthers(day, meeting, [{ t: T0 + 20 * MIN, text: "Agreed, if the sail is ready.", who: "others", speaker: 2 }]));
  await step("a recording kept", () => journal.setRecording(day, meeting, { start: T0 + 20 * MIN, seconds: 60 }));
  answer = JSON.stringify({ summary: "The boat ships Friday.", decisions: ["Ship Friday", 3], actions: [{ text: "Finish the sail", who: "Dana" }] });
  await step("written up", () => journal.finishMeeting(day, meeting));
  answer = "plain words, not JSON";
  await step("written up in plain words", () => journal.finishMeeting(day, meeting));
  await step("no such meeting", () => journal.addSegment(day, "00000000-0000-0000-0000-000000000000", 0, "x"));
  await step("a bad meeting name", () => journal.deleteMeeting(day, "../x"));
  for (const q of ["boat", "dana paper", "zoom", "", "nothing-like-this"]) await step(`search ${q}`, () => journal.search(q));
  await step("a frame", async () => [!!(await journal.frame(day, "120100.jpg")), !!(await journal.frame(day, "../x.jpg"))]);
  await step("forget the last minutes", () => journal.forgetRecent(10));
  await step("delete the meeting", () => journal.deleteMeeting(day, meeting));
  await step("frames age out", () => journal.cleanup(T0 + 9 * DAY));
  await step("text ages out", () => journal.cleanup(T0 + 100 * DAY));
  await capture("a new day", { hash: "h9" }, 24 * 60);
  await step("forget the day", () => journal.forgetDay("2026-12-29"));
  answer = "{}";
  await step("the timer's own look", async () => {
    await journal.update({ pausedUntil: 0 });
    next = { hash: "h10" };
    await journal.tick();
  });
  journal.close();
  end("journal", "captures, analyses, meetings");
}

// ---------- ideas ----------

{
  begin("ideas");
  type Reply = (system: string, user: string) => string;
  let reply: Reply = () => "[]";
  let heard: string | { text: string; language?: string } | Error = "";
  let hits: Obj[] = [];
  const ideas = new Ideas(folder, {
    ask: async (system, user, _signal, onText, strong) => {
      log.push({ model: { system: ask(system), user, strong: !!strong } });
      const out = reply(system, user);
      onText?.(out);
      return out;
    },
    transcribe: async (file, lang, language) => {
      log.push({ transcribe: { file, lang: lang ?? null, language: language ?? null } });
      if (heard instanceof Error) throw heard;
      return heard;
    },
    projects: () => ["Example boats", "Example sails"],
    search: async (q) => (log.push({ search: q }), hits as never),
    startResearch: async (title, body) => (log.push({ startResearch: { title, body } }), "conv-research"),
    settle: async (c) => (log.push({ settle: c }), "done"),
    saveNote: async (title, markdown) => (log.push({ saveNote: { title, markdown } }), "note-1"),
    addTask: async (task) => (log.push({ addTask: task }), "task-1"),
  });
  const idea = (title: string, more: Obj = {}) => ({ title, prompt: `Make ${title.toLowerCase()} for the pond`, verdict: "maybe", why: "cheap", audience: "children", category: "toys", projects: ["Example boats"], kind: "idea", ...more });
  const done = (sid: string) => until(async () => ["done", "error"].includes((await ideas.get(sid)).status));
  const transcript = "I was thinking about a paper boat with a sail, and maybe a lantern on the mast, and a map of the pond for children.";
  const three = JSON.stringify([idea("Paper boat", { verdict: "good" }), idea("Lantern mast"), idea("Pond map", { verdict: "weak", kind: "task" })]);
  const run = async (what: string, input: Parameters<typeof ideas.start>[0]) => {
    mock.timers.setTime(Date.now() + MIN);
    let sid = "";
    await step(what, async () => {
      const s = await ideas.start(input);
      sid = s.id;
      await done(sid);
      return ideas.get(sid);
    });
    return sid;
  };
  reply = (system) => (system === TRIED_PROMPT ? JSON.stringify([{ i: 0, tried: true, note: "Tried in spring" }]) : three);
  hits = [{ id: "c1", title: "Old boats", snippet: "we folded one", score: 10 }, { id: "c2", title: "Weak", snippet: "x", score: 1 }];
  const first = await run("from typed words", { text: transcript });
  hits = [];
  const two = JSON.stringify([idea("Paper boat"), idea("Lantern mast")]);
  reply = () => two;
  await run("few ideas get a second pass", { text: transcript, incognito: true });
  reply = (system) => (system === SUMMARY_PROMPT ? JSON.stringify({ summary: "About boats.", directions: [idea("A direction")] }) : "no ideas here");
  await run("nothing found: a summary and directions", { text: transcript });
  reply = () => "no ideas here";
  await run("nothing at all from the model", { text: transcript });
  reply = () => three;
  heard = { text: transcript, language: "en" };
  await mkdir(folder, { recursive: true });
  await run("from a recording", { file: join(folder, "example.webm"), seconds: 95.4, lang: "he" });
  heard = new Error("503 UNAVAILABLE");
  await run("speech to text fails", { file: join(folder, "example.webm") });
  heard = "";
  await run("no speech", { file: join(folder, "example.webm") });
  await step("deeper", async () => {
    const s = await ideas.deeper(first);
    await done(first);
    return [s, await ideas.get(first)];
  });
  await step("list", () => ideas.list());
  await step("list by words", () => ideas.list("lantern"));
  const ideasOf = (await ideas.get(first)).ideas;
  await step("edit", () => ideas.edit(first, ideasOf[0]!.id, { title: "  A better boat ", verdict: "good" }));
  await step("merge", () => ideas.merge(first, [ideasOf[0]!.id, ideasOf[1]!.id]));
  await step("merge one", () => ideas.merge(first, [ideasOf[2]!.id]));
  const merged = (await ideas.get(first)).ideas[0]!.id;
  await step("split by lines", () => ideas.split(first, merged, ["First half", "Second half"]));
  const half = (await ideas.get(first)).ideas[0]!.id;
  reply = () => JSON.stringify([idea("Part one"), idea("Part two")]);
  await step("split by the model", () => ideas.split(first, half));
  reply = () => "[]";
  const part = (await ideas.get(first)).ideas[0]!.id;
  await step("cannot split", () => ideas.split(first, part));
  await step("save a note", () => ideas.saveNote(first, part, false));
  await step("save the note again", () => ideas.saveNote(first, part, false));
  await step("make a task", () => ideas.toTask(first, part));
  await step("research", () => ideas.research(first, part, false));
  await step("research all", async () => {
    await ideas.researchAll(first, false);
    await until(async () => !(await ideas.get(first)).researchAll);
    return ideas.get(first);
  });
  await step("stop all", () => ideas.stopAll(first));
  await step("remove an idea", () => ideas.removeIdea(first, part));
  await step("no such idea", () => ideas.edit(first, "nothing", {}));
  await step("no such session", () => ideas.get("../x"));
  await step("unknown language", () => ideas.retranscribe(first, "English"));
  await step("no kept recording", () => ideas.retranscribe(first, "he"));
  reply = () => three;
  await step("read again", async () => {
    await ideas.reset(first);
    await done(first);
    return ideas.get(first);
  });
  await step("remove the session", () => ideas.remove(first));
  lines.push({ part: "errors", cases: ["503 UNAVAILABLE", "429 quota", "fetch failed", "POST http://127.0.0.1:1/x refused", "[{broken", ""].map((m) => [m, plainError(m)]) });
  end("ideas", "from words and recordings");
}

// ---------- timers ----------

{
  begin("timers");
  await mkdir(folder, { recursive: true });
  let fail = "";
  const gone = new Set(["conv-gone"]);
  const deps = {
    send: async (conv: string, message: string) => {
      log.push({ send: [conv, message] });
      if (fail) throw new Error(fail);
    },
    exists: async (conv: string) => !gone.has(conv),
    create: async (from: string, title: string) => (log.push({ create: [from, title] }), from === "conv-full" ? undefined : "conv-new"),
    onCheckBack: (conv: string) => void log.push({ checkBack: conv }),
    onScheduled: (conv: string) => void log.push({ scheduled: conv }),
  };
  let timers = new ChatTimers(join(folder, "timers.json"), deps);
  await step("start", () => timers.start());
  const tools = () => [...timerTools(timers, "conv-a", async (title, body) => void log.push({ notify: [title, body] })), ...schedule.scheduleTools(timers, "conv-a")];
  const tool = (what: string, name: string, input: Obj, info: Obj = {}) =>
    step(what, async () => {
      const t = tools().find((x) => x.spec.name === name)!;
      const gate = t.gate ? await t.gate(input as never, {} as never, info as never) : undefined;
      // A refused tool does not run.
      if (gate?.action === "deny") return { gate };
      const preview = t.preview ? await t.preview(input as never, {} as never) : undefined;
      return { ...(gate ? { gate } : {}), ...(preview === undefined ? {} : { preview }), ...((await t.run(input as never, {} as never)) as Obj) };
    });
  await tool("a timer", "set_timer", { in: "45m", prompt: "  check the example download  " });
  await tool("a timer at a time", "set_timer", { at: "2026-12-29 09:00", prompt: "say good morning" });
  await tool("a timer too soon", "set_timer", { in: "10s", prompt: "x" });
  await tool("a timer with no prompt", "set_timer", { in: "1h", prompt: " " });
  await tool("check back", "check_back_later", { minutes: 20, note: "is the build done" });
  await tool("check back too long", "check_back_later", { minutes: 721, note: "x" });
  for (let i = 0; i < 4; i++) await timers.add("conv-a", `check ${i}`, Date.now() + (i + 30) * MIN, "checkback");
  await tool("too many check-backs", "check_back_later", { minutes: 5, note: "one more" });
  await tool("a notification", "notify_user", { message: "The example is ready" });
  await tool("a second too soon", "notify_user", { message: "again" });
  await tool("a schedule", "schedule_task", { name: "Morning news", prompt: "summarise", when: "daily 08:30" });
  await tool("a schedule in a new chat", "schedule_task", { name: "Weekly", prompt: "look", when: "weekly mon 18:00", new_chat: true });
  await tool("a schedule in plan mode", "schedule_task", { name: "x", prompt: "y", when: "every 2 hours" }, { plan: true });
  await tool("a bad schedule", "schedule_task", { name: "x", prompt: "y", when: "sometimes" });
  await tool("list", "list_scheduled", {});
  await step("for a gone chat", () => timers.add("conv-gone", "never", Date.now() + MIN));
  await step("the routes' lists", () => ({ all: timers.list(), scheduled: timers.scheduled(), runs: timers.runs() }));
  await step("nothing due", () => timers.tick());
  await step("the clock wakes it", async () => {
    const had = timers.list().length;
    mock.timers.tick(MIN);
    await until(() => timers.list().length < had);
  });
  await step("check-back due", async () => {
    mock.timers.setTime(T0 + 21 * MIN);
    await timers.tick();
  });
  await step("late after being closed", async () => {
    timers.stop();
    mock.timers.setTime(T0 + 3 * DAY);
    timers = new ChatTimers(join(folder, "timers.json"), deps);
    await timers.start();
    await timers.tick();
  });
  const task = () => timers.scheduled()[0]!.id;
  await step("run finished", () => timers.finishRun("conv-a", "All good.\n".repeat(40)));
  await step("run now, sending fails", async () => {
    fail = "chat is busy";
    const ran = await timers.runNow(task());
    fail = "";
    return ran;
  });
  await step("run now, no new chat", async () => {
    await timers.schedule("conv-full", { name: "Full", prompt: "p", when: "weekdays 09:00", newChat: true });
    return timers.runNow(timers.scheduled("conv-full")[0]!.id);
  });
  await step("pause", () => timers.setPaused(task(), true));
  await step("resume", () => timers.setPaused(task(), false));
  await step("move the schedule", () => timers.reschedule(task(), { when: "every 6 hours" }));
  await step("a repeating task given a time", () => timers.reschedule(task(), { at: "2027-01-02T10:00" }));
  await step("move to a bad time", () => timers.reschedule(task(), { when: "daily 25:00" }));
  await step("move nothing", () => timers.reschedule("nothing", {}));
  await step("once", async () => {
    await timers.schedule("conv-a", { name: "Once", prompt: "p", when: "2027-01-01T09:00" });
    const id2 = timers.scheduled("conv-a").find((t) => t.name === "Once")!.id;
    await timers.reschedule(id2, { at: "2027-01-03T09:00" });
    mock.timers.setTime(Date.parse("2027-01-03T09:00:01Z"));
    await timers.tick();
  });
  await tool("delete a schedule", "cancel_scheduled", { id: "nothing" });
  await step("cancel", async () => [await timers.cancel(task()), await timers.cancel("nothing")]);
  await step("forget a chat", () => timers.forget("conv-a"));
  timers.stop();
  end("timers", "one-shot, check-back, scheduled");
  const texts = ["daily 08:30", "weekdays 9:05", "weekly monday 18:00", "weekly mo 1:00", "every 1 hour", "every 0 hours", "every 200 h", "2027-01-01 09:00", "2020-01-01T09:00", "2027-13-01", "", "daily 24:00"];
  const zones = ["Asia/Jerusalem", "America/New_York", "UTC"];
  lines.push({
    part: "schedule",
    now: T0,
    parse: texts.map((t) => {
      const sc = schedule.parseSchedule(t, T0);
      return typeof sc === "string" ? { text: t, error: sc } : { text: t, schedule: sc, words: schedule.scheduleText(sc), next: zones.map((z) => schedule.nextRun(sc, T0 + 3 * DAY, schedule.weekendDays(z))) };
    }),
    when: [{ in: "45m" }, { in: "in 2 hours" }, { in: "1.5 d" }, { in: "90 sec" }, { in: "10s" }, { in: "31 days" }, { in: "soon" }, { at: "2026-12-28T13:00" }, { at: "soon" }, {}].map((w) => [w, parseWhen(w, T0)]),
  });
}

lines.push({ part: "prompts", prompts: Object.fromEntries([...prompts].map(([body, name]) => [name, body])) });
mock.timers.reset();
await rm(top, { recursive: true, force: true });
writeGolden("journal", lines);
process.exit(0);
