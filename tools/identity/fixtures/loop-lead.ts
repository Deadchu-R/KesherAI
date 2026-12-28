/**
 * UA1.4 (docs/RUST_TASKS.md): a recording of what the lead chat, the night, the outside agents and the resume board
 * answer and report, as the TypeScript does it today. Scripted chats, models, builds and git, a clock of the recording's
 * own and made-up data only; no model, program or network.
 *
 * Writes `loop-lead.jsonl`; `packages/core/src/loop-lead.scenarios.test.ts` holds it to the TypeScript. One line per
 * part: `desk` (the lead chat), `inbox` (lead and Claude's messages), `morning`, `session` (resume after a restart),
 * `watchdog` (the lead at night), `night` (night builds), `external` (outside agents), `resume` (the resume board and
 * its sources), `status` (the lead's status report).
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/loop-lead.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - Lead chat: the task chat desk (inbox tasks, add, research, companion, inbox commands), the context's gather, Claude's
 *   quota, a small model (and whether it is there), send to Claude, the clock.
 * - Lead inbox, morning, session, night watchdog: their state files, new ids, the clock and local time zone (here UTC),
 *   the tasks, set priority, skip, post, wake, notify, whether an update waits, which files the project has.
 * - Night builds: the store file, log files and build folders, the projects, what is busy, the project's git changes, the
 *   build runner, notify, whether the user is active, the clock.
 * - Outside agents: observe (the Activity list), the phone, git (`fetch`, `rev-parse`, `log`), where it last looked,
 *   the clock.
 * - Resume: resume-board.json (written whole, then renamed), each source's chats, helpers, inbox, self-work and engine
 *   sync, the clock.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { InboxTaskView, LeadContextInput, TaskChatAsk } from "../../../packages/shared/src/index.js";
import { cleanExternalInput, ExternalAgents, type ExternalNote, parseHelperTrailer } from "../../../packages/core/src/external-agents.js";
import { TaskChatDesk, type TaskChatDeps } from "../../../packages/core/src/hub-task-chat.js";
import { LeadDesk, type LeadDeps } from "../../../packages/core/src/lead-chat.js";
import { LeadInbox } from "../../../packages/core/src/lead-inbox.js";
import { LeadMorning } from "../../../packages/core/src/lead-morning.js";
import { LeadSession } from "../../../packages/core/src/lead-session.js";
import { leadStatusTools } from "../../../packages/core/src/lead-status-tool.js";
import { buildScorecard, countIssues, dueSlot, NIGHT_DEFAULTS, NightBuilds, NightStore, projectSlug, readSettings, trimLog, type IdleState } from "../../../packages/core/src/night-build.js";
import { inNightWindow, NightLeadWatchdog } from "../../../packages/core/src/night-lead-watchdog.js";
import { chatKindForTool, ResumeBoard, type ResumeItem } from "../../../packages/core/src/resume-board.js";
import { chatResumeSource, engineSyncResumeSource, helperResumeSource, inboxResumeSource, selfWorkResumeSource } from "../../../packages/core/src/resume-sources.js";
import { writeGolden } from "../golden.mjs";

process.env.TZ = "UTC";
type Obj = Record<string, unknown>;
const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** The recording's clock: `Date.now()` and `new Date()` read it too. */
let now = T0;
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...a: unknown[]) {
    super(...((a.length ? a : [now]) as [number]));
  }
  static override now(): number {
    return now;
  }
} as DateConstructor;

/** The temporary folder; the recording names it "ROOT". */
let root = "";
/** Built here so no key-like text is in the source or the recording. */
const FAKE_KEY = `sk-ant-${"example0".repeat(5)}`;
const mask = (s: string): string => {
  const named = s.split(root).join("ROOT").split(FAKE_KEY).join("<a made-up key>");
  return named.includes("ROOT") ? named.replaceAll("\\", "/") : named;
};
const masked = (v: unknown): unknown => (typeof v === "string" ? mask(v) : Array.isArray(v) ? v.map(masked) : typeof v === "object" && v !== null ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, masked(x)])) : v);
/** Waits for the state file a class is still writing. */
const saved = (o: unknown) => (o as { saving?: Promise<void> }).saving;
const readJson = (file: string) => readFile(file, "utf8").then((t) => JSON.parse(t) as unknown, () => null);
const refused = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);

const inboxTask = (id: string, title: string, status: string, more: Obj = {}) => ({ id, title, status, runBy: "local", executor: "local", ...more }) as unknown as InboxTaskView;

async function desk(): Promise<Obj> {
  const conversations: Obj[] = [];
  const input: LeadContextInput = {
    handoff: "## State\n- Released 0.0.1 of the example app.",
    workList: "## Alpha\n- ⬜ build the example list\n- ✅ write the example header\n## Beta\n- ⬜ check the example page",
    tasks: [inboxTask("r-1", "Fix the example page", "waiting")],
    researchIndex: [{ id: "r-20261203-56", title: "Example research: light and heavy models", file: "example.md" }] as never,
  };
  const talk = async (why: string, says: Array<string | { op: "apply" | "cancel" | "undo" }>, o: { quota?: number; model?: "ok" | "empty" | "slow" | "fails"; input?: LeadContextInput | null } = {}) => {
    now = T0;
    const did: Obj[] = [];
    const tasks: TaskChatDeps = {
      inboxTasks: async () => [inboxTask("r-1", "Fix the example page", "waiting")],
      addTask: async (t) => (did.push({ add: t }), inboxTask("n-1", t.title, "waiting")),
      addResearch: async (topic) => (did.push({ research: topic }), 7),
      removeResearch: async (id) => void did.push({ unresearch: id }),
      companion: async (c) => (did.push({ companion: c }), { ok: true, text: "done" }),
      inboxCommand: async (command, id) => (did.push({ command, id }), { ok: true, text: "ok" }),
    };
    const stop = new AbortController();
    const complete: NonNullable<LeadDeps["complete"]> = async (messages, opts) => {
      did.push({ model: messages, maxTokens: opts.maxTokens, temperature: opts.temperature });
      if (o.model === "fails") throw new Error("made-up fault");
      if (o.model === "slow") {
        queueMicrotask(() => stop.abort());
        return new Promise<string>(() => undefined);
      }
      return o.model === "empty" ? "  " : "**The example** list is next.\n\nOne item.";
    };
    const lead = new LeadDesk(
      {
        tasks: new TaskChatDesk(tasks, () => now),
        gather: async () => {
          if (o.input === null) throw new Error("cannot read");
          return o.input ?? input;
        },
        ...(o.quota === undefined ? {} : { claudeQuota: async () => ({ at: now, sevenDay: { usedPercentage: o.quota!, resetsAt: T0 + DAY } }) }),
        ...(o.model ? { complete, hasModel: () => true } : {}),
        forClaude: (kind, text) => void did.push({ forClaude: kind, text }),
        log: (line) => void did.push({ log: line }),
      },
      () => now,
    );
    const turns: Obj[] = [];
    let proposal = "";
    // A proposal's id is random: the recording numbers them.
    const ids = new Map<string, string>();
    const name = (id: string) => ids.get(id) ?? (ids.set(id, `P${ids.size + 1}`), ids.get(id)!);
    for (const say of says) {
      did.length = 0;
      const ask = { chatId: "c1", at: now, ...(typeof say === "string" ? { op: "say", text: say } : { ...say, ...(say.op === "undo" ? {} : { proposalId: proposal }) }) } as TaskChatAsk;
      const answer = await lead.handle(ask, undefined, stop.signal);
      proposal = answer.proposal?.id ?? proposal;
      const kept = { ...answer, ...(answer.proposalId ? { proposalId: name(answer.proposalId) } : {}), ...(answer.proposal ? { proposal: { ...answer.proposal, id: name(answer.proposal.id) } } : {}) };
      turns.push({ say, answer: kept, did: structuredClone(did) });
      now += MIN;
    }
    conversations.push({ why, ...(o.quota === undefined ? {} : { quota: o.quota }), ...(o.model ? { model: o.model } : {}), ...(o.input === null ? { context: "unreadable" } : {}), turns });
  };
  await talk("research joins the queue, undo takes it out", ["research how example apps group their lists", { op: "undo" }]);
  await talk("a design task", ["design the example settings screen"]);
  await talk("code goes to an executor", ["add an export button to the sample gallery"]);
  await talk("big code goes to Claude", ["rewrite the architecture of the sample plugins"], { quota: 40 });
  await talk("Claude is over the week's stop", ["rewrite the architecture of the sample plugins"], { quota: 97 });
  await talk("already on the board", ["fix the example page"]);
  await talk("the companion", ["update KesherAI", { op: "apply" }, "stop the companion", { op: "cancel" }, "open the sample companion app"]);
  await talk("status and next", ["status", "what's next?", "status of the categories"]);
  await talk("status with no context", ["status", "what's next?"], { input: null });
  await talk("a key is not passed on", [`add the key ${FAKE_KEY} to the example page`]);
  await talk("for Claude", ["ask claude: which example first?"]);
  await talk("a question, by the small model", ["why is the example list empty?"], { model: "ok" });
  await talk("the model answers nothing", ["why is the example list empty?"], { model: "empty" });
  await talk("the model fails", ["why is the example list empty?"], { model: "fails" });
  await talk("the model is too slow", ["why is the example list empty?"], { model: "slow" });
  await talk("no model", ["why is the example list empty?"]);
  return { part: "desk", context: input, conversations };
}

async function inbox(): Promise<Obj> {
  now = T0;
  const file = join(root, "lead-inbox.json");
  const box = await new LeadInbox(file, () => now).load();
  const ids = new Map<string, string>();
  const named = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (k, x: unknown) => (k === "id" && typeof x === "string" ? (ids.get(x) ?? (ids.set(x, `M${ids.size + 1}`), ids.get(x))) : x)));
  let woken = 0;
  const stop = box.watch(() => woken++);
  const sent = named([box.send("decision", "Which example first?"), box.send("nonsense", "x ".repeat(500)), box.reply("The first one.", "abc-1"), box.reply("y".repeat(900), "not an id!")]);
  const steps = [{ keep: named(box.pending(true)) }, { take: named(box.pending()) }, { again: named(box.pending()) }];
  stop();
  for (let i = 0; i < LeadInbox.MAX; i++) box.send("question", `example ${i}`);
  await saved(box);
  const reloaded = (await new LeadInbox(file, () => now).load()).list();
  await writeFile(file, JSON.stringify([{ id: "a", text: "kept", from: "lead", at: 1 }, { id: 2 }, null]));
  return { part: "inbox", max: LeadInbox.MAX, sent, steps, woken, after: { count: reloaded.length, first: reloaded[0]?.text, last: reloaded.at(-1)?.text }, broken: (await new LeadInbox(file, () => now).load()).list() };
}

async function morning(): Promise<Obj> {
  now = T0;
  const file = join(root, "lead-morning.json");
  const old = T0 - 60 * DAY;
  const tasks = [
    { id: "t-1", title: "Add the example export button", status: "waiting", runBy: "codex", addedAt: T0 - 2 * DAY },
    { id: "t-2", title: "Add the example export button again", status: "waiting", runBy: "codex", addedAt: T0 - DAY },
    { id: "t-3", title: "An old example chore", status: "waiting", runBy: "local", addedAt: old },
    { id: "t-4", title: "Security fix for example pairing", status: "queued", runBy: "claude", priority: "low", addedAt: T0 },
    { id: "t-5", title: "Polish the example video editor", status: "waiting", runBy: "claude", priority: "high", addedAt: T0, goal: "x".repeat(3000), size: "L" },
    { id: "t-6", title: "Finished example", status: "done", runBy: "local", addedAt: old },
  ];
  const did: Obj[] = [];
  let settings: Obj = { on: false };
  const make = () =>
    new LeadMorning({
      file,
      settings: () => settings,
      tasks: async () => tasks,
      actors: {
        setPriority: async (id, to) => void did.push({ setPriority: id, to }),
        skip: async (id, note) => void did.push({ skip: id, note }),
        forClaude: (kind, text) => void did.push({ forClaude: kind, text }),
      },
      notify: (count) => void did.push({ notify: count }),
      now: () => now,
    });
  let m = await make().load();
  const steps: Obj[] = [];
  const step = async (why: string, act: () => Promise<unknown>) => {
    did.length = 0;
    const result = (await act()) ?? null;
    await saved(m);
    steps.push({ why, at: new Date().toISOString(), result, list: m.list(), memory: m.memorySize(), did: [...did] });
  };
  await step("off", () => m.tick());
  settings = { on: true, time: "12:30" };
  await step("before its time", () => m.tick());
  now = T0 + 30 * MIN;
  await step("its time", () => m.tick());
  await step("once a day", () => m.tick());
  const ids = m.list().map((p) => p.id);
  for (const [i, decision] of (["approve", "reject", "later", "approve", "approve"] as const).entries())
    if (ids[i]) await step(`${decision} ${ids[i]}`, () => m.decide(ids[i]!, decision));
  await step("one that is not there", () => m.decide("none", "approve"));
  await step("after a restart", async () => void (m = await make().load()));
  now = T0 + DAY + HOUR;
  await step("the next day", () => m.tick());
  now = T0 + 120 * DAY;
  await step("months later the choices are forgotten", () => m.run());
  return { part: "morning", tasks, steps };
}

async function session(): Promise<Obj> {
  const cases: Obj[] = [];
  let made = 0;
  interface Look {
    at: number;
    do: "seen" | "restartNote" | "newStart" | "tick" | "restart";
    reason?: string;
    version?: string;
    draining?: boolean;
    wakeFails?: boolean;
  }
  const run = async (why: string, looks: Look[], wake = true) => {
    const file = join(root, `lead-resume${++made}.json`);
    let cur: Look = { at: 0, do: "tick" };
    const did: Obj[] = [];
    now = T0;
    const make = () =>
      new LeadSession({
        file,
        now: () => now,
        post: (text) => void did.push({ post: text }),
        ...(wake ? { wake: async (prompt: string) => { did.push({ wake: prompt }); if (cur.wakeFails) throw new Error("made-up fault"); } } : {}),
        hasFile: (f) => f === "docs/HANDOFF.md",
        notify: (text) => void did.push({ notify: text }),
        draining: () => !!cur.draining,
      });
    let s = make();
    const steps: Obj[] = [];
    for (const look of looks) {
      cur = look;
      now = T0 + look.at * MIN;
      did.length = 0;
      let result: unknown = null;
      if (look.do === "seen") s.seen();
      else if (look.do === "restartNote") result = (await s.beforeRestart(look.reason!, look.version)) ?? null;
      else if (look.do === "newStart") s = make();
      else if (look.do === "restart") result = await refused(s.restart("an example prompt"));
      else result = await s.tick();
      steps.push({ ...look, result, last: s.last() ?? null, hold: s.hold(T0), note: s.pendingNote() ?? null, file: await readJson(file), did: [...did] });
    }
    cases.push({ why, wake, steps });
  };
  const cut: Look[] = [{ at: 0, do: "seen" }, { at: 1, do: "restartNote", reason: "update", version: "0.0.2" }, { at: 2, do: "newStart" }];
  await run("cut off by an update: woken after the grace", [...cut, { at: 2, do: "tick" }, { at: 30, do: "tick" }, { at: 31, do: "tick" }]);
  await run("the lead answers by itself", [...cut, { at: 3, do: "seen" }, { at: 4, do: "tick" }]);
  await run("an old note expires", [...cut, { at: 2000, do: "tick" }]);
  await run("the wake fails", [...cut, { at: 30, do: "tick", wakeFails: true }]);
  await run("no way to wake", [...cut, { at: 30, do: "tick" }], false);
  await run("a quiet lead leaves no note", [{ at: 0, do: "seen" }, { at: 600, do: "restartNote", reason: "restart" }]);
  await run("an update waits: told once", [{ at: 0, do: "seen" }, { at: 1, do: "tick", draining: true }, { at: 2, do: "tick", draining: true }, { at: 3, do: "tick" }, { at: 4, do: "tick", draining: true }]);
  await run("restart by hand", [{ at: 0, do: "restart" }, { at: 1, do: "restart", wakeFails: true }]);
  return { part: "session", cases };
}

async function watchdog(): Promise<Obj> {
  const cases: Obj[] = [];
  let made = 0;
  const run = async (why: string, o: { seenAt?: number; off?: boolean; wake?: "ok" | "fails" | "none" }, hours: number[]) => {
    const file = join(root, `night-lead${++made}.json`);
    const did: Obj[] = [];
    const dog = new NightLeadWatchdog({
      file,
      now: () => now,
      lastSeen: () => o.seenAt,
      enabled: () => !o.off,
      ...(o.wake === "none" ? {} : { wake: async (prompt: string) => { did.push({ wake: prompt }); if (o.wake === "fails") throw new Error("made-up fault"); } }),
      notify: (text) => void did.push({ notify: text }),
    });
    const looks: Obj[] = [];
    for (const h of hours) {
      now = T0 + h * HOUR;
      did.length = 0;
      const event = (await dog.tick()) ?? null;
      looks.push({ at: new Date().toISOString(), event, did: [...did] });
    }
    await saved(dog);
    cases.push({ why, ...o, looks, list: dog.list(), file: await readJson(file) });
  };
  await run("silent in the night", { seenAt: T0 + 9 * HOUR }, [2, 10, 11, 12, 20]);
  await run("no lead since the start", {}, [12]);
  await run("switched off", { seenAt: T0, off: true }, [12]);
  await run("the wake fails", { seenAt: T0, wake: "fails" }, [12]);
  await run("no way to wake", { seenAt: T0, wake: "none" }, [12]);
  return { part: "watchdog", window: [0, 7, 8, 22, 23].map((h) => ({ hour: h, night: inNightWindow(new RealDate(Date.UTC(2026, 11, 28, h))) })), cases };
}

async function night(): Promise<Obj> {
  const file = join(root, "night", "night.json");
  const store = new NightStore(file);
  const alpha = join(root, "games", "alpha");
  const beta = join(root, "games", "beta");
  const idle: IdleState = { chats: 0, selfWork: false, downloads: 0, updating: false, editorOpen: false };
  let state: IdleState = idle;
  let active = false;
  let runner: "ok" | "fails" | "throws" | "smoke" = "ok";
  const did: Obj[] = [];
  const builds = new NightBuilds({
    store,
    runner: async (r) => {
      did.push({ run: r });
      now += 7 * MIN;
      if (runner === "throws") throw new Error("made-up fault");
      if (runner === "fails") return { ok: false, log: "example warning: old call\nerror CS0001: example\n0 errors in the second part" };
      return { ok: true, log: "warning: example\nBuild succeeded, 0 errors", sizeBytes: 3 * 1024 ** 2, ...(r.smoke ? { smoke: { ok: runner !== "smoke", note: "example" } } : {}), ...(r.platform === "android" ? { apkPath: join(r.outDir, "example.apk") } : {}) };
    },
    projects: async () => [{ kind: "unity", name: "Alpha game", path: alpha }, { kind: "unreal", name: "Beta game", path: beta }],
    idle: async () => state,
    changes: async (_p, since) => ({ head: "abc1234", lines: [`example change since ${since ?? "the start"}`] }),
    outDir: (_name, project, id) => join(root, "night", "builds", basename(project), id),
    notify: (card, note) => void did.push({ card, note }),
    active: () => active,
    now: () => new Date(),
  });
  const steps: Obj[] = [];
  const tick = async (why: string, at: number) => {
    now = at;
    did.length = 0;
    const worked = await builds.tick();
    const status = builds.status();
    steps.push({ why, at: new RealDate(at).toISOString(), worked, waiting: Object.entries(status.waiting).map(([path, hold]) => [basename(path).toLowerCase(), hold]), did: structuredClone(did) });
  };
  const two = Date.UTC(2026, 11, 29, 2, 0, 0);
  await tick("nothing is on", two);
  await store.setSettings(alpha, { ...NIGHT_DEFAULTS, enabled: true, platforms: ["windows", "android"] });
  await store.setSettings(beta, { ...NIGHT_DEFAULTS, enabled: true, time: "03:00", smoke: false });
  await tick("before the time", two - HOUR);
  state = { ...idle, editorOpen: true };
  await tick("an editor is open", two);
  state = { ...idle, chats: 1 };
  await tick("a chat answers", two + MIN);
  state = idle;
  await tick("alpha is built", two + 2 * MIN);
  runner = "fails";
  await tick("beta fails", two + HOUR);
  await tick("morning: one report", two + 5 * HOUR);
  await tick("already reported", two + 5 * HOUR + MIN);
  runner = "throws";
  await tick("the next night the runner stops", two + DAY + HOUR);
  active = true;
  await tick("the user is up early", two + DAY + 4 * HOUR);
  runner = "smoke";
  for (let d = 2; d < 8; d++) await tick(`night ${d + 1}: the smoke run fails`, two + d * DAY);
  const results = (await store.results()).map(({ project, ...r }) => ({ project: basename(project), ...r }));
  const log = "[1][  2]LogExample: Error: thing 1\nok\n[2][  3]LogExample: Error: thing 2\n0 errors\nfatal: example";
  const times = ["02:00", "7:05", "24:00", "soon", 5];
  return {
    part: "night",
    steps,
    results,
    settings: { alpha: await store.settings(alpha), none: await store.settings(join(root, "games", "none")) },
    read: [{}, { enabled: true, time: "7:05", platforms: ["android", "mac"], smoke: false }, { time: "25:00", platforms: [] }].map((raw) => ({ raw, settings: readSettings(raw) })),
    cannot: readSettings({ platforms: ["android"] }, NIGHT_DEFAULTS, ["windows"]),
    due: times.map((time) => ({ time, slot: dueSlot({ time: time as string }, new RealDate(two)) ?? null })),
    logs: [log, "one\ntwo"].map((l) => ({ log: l, issues: countIssues(l), trimmed: trimLog(l) })),
    noCard: buildScorecard([]) ?? null,
    slug: projectSlug("An example: game", alpha).replace(/-[0-9a-f]{8}$/, "-HASH"),
  };
}

async function external(): Promise<Obj> {
  now = T0;
  const notes: ExternalNote[] = [];
  const seen: unknown[] = [];
  const calls: string[] = [];
  const sha = (c: string) => c.repeat(40);
  const entry = (c: string, at: number, message: string) => `${sha(c)}\x1f${Math.floor(at / 1000)}\x1f${message}\x1e`;
  let head = "a";
  let log = "";
  let saved: string | undefined;
  const agents = new ExternalAgents({
    observe: (s) => void seen.push(s),
    phone: (n) => void notes.push(n),
    git: () => async (args) => {
      calls.push(args.filter((a) => !a.startsWith("--format")).join(" "));
      if (args[0] === "rev-parse") return `${sha(head)}\n`;
      return args[0] === "log" ? log : "";
    },
    store: { load: async () => saved, save: (s) => void (saved = s) },
    now: () => now,
    manual: true,
  });
  const steps: Obj[] = [];
  const step = async (why: string, at: number, act: () => unknown) => {
    now = T0 + at;
    notes.length = seen.length = calls.length = 0;
    const result = (await act()) ?? null;
    steps.push({ why, at, result: structuredClone(result), notes: [...notes], observed: [...seen], git: [...calls] });
  };
  await step("a run starts", 0, () => void agents.report({ id: "h1", title: "An example helper", status: "running", steps: 4, step: "read the list" }));
  await step("the first look at main only learns it", 0, () => agents.watch());
  await step("a step", MIN, () => void agents.report({ id: "h1", status: "running", step: "write the page" }));
  await step("quiet: no update so soon", MIN + 1000, () => agents.tick());
  await step("a later update", 2 * MIN, () => agents.tick());
  head = "b";
  log = entry("b", T0 + 3 * MIN, "Example commit\n\nHelper: h1\n") + entry("c", T0, "No trailer");
  await step("a commit is a step", 3 * MIN, () => agents.watch());
  await step("it ends", 4 * MIN, () => void agents.report({ id: "h1", status: "done", result: "All done." }));
  await step("a second run goes silent", 5 * MIN, () => void agents.report({ id: "h2", status: "running" }));
  await step("three hours without a report", 5 * MIN + 3 * HOUR + 1, () => agents.tick());
  await step("it starts again", 4 * HOUR, () => void agents.report({ id: "h2", status: "running" }));
  await step("it fails", 4 * HOUR + MIN, () => void agents.report({ id: "h2", status: "failed" }));
  head = "d";
  log = entry("d", T0 + 4 * HOUR, "Work while closed\n\nHelper: h3") + entry("e", T0 - DAY, "Long ago\n\nHelper: h4") + entry("b", T0, "Seen\n\nHelper: h1");
  await step("caught up from git", 5 * HOUR, () => agents.catchUp());
  await step("too many runs: the oldest ended go", 6 * HOUR, () => {
    for (let i = 0; i < 32; i++) agents.report({ id: `n${i}`, status: i ? "done" : "running" });
    return agents.list().map((r) => r.id);
  });
  agents.close();
  const bodies = [null, {}, { id: "a b", status: "done" }, { id: "a", status: "x" }, { id: "a", status: "done", title: 1 }, { id: "a", status: "done", steps: 201 }, { id: "a", status: "running", title: ` t\u0007  ${"x".repeat(200)}`, step: "s", steps: 3, result: "r" }];
  return { part: "external", steps, saved: saved ?? null, inputs: bodies.map((body) => ({ body, ...cleanExternalInput(body) })), trailers: ["Helper: a\nHelper: b", "helper:  x-1 ", "Helpers: a", "Helper: two words"].map((m) => ({ message: m, id: parseHelperTrailer(m) ?? null })) };
}

async function resume(): Promise<Obj> {
  now = T0;
  const file = join(root, "resume", "resume-board.json");
  const did: Obj[] = [];
  const world = { interrupted: true, helper: "running", inbox: "failed", selfWork: "running", waiting: 2 };
  const board = () => {
    const b = new ResumeBoard(file);
    b.add("chat", chatResumeSource({ working: () => ["c1", "c2", "me"], runningTool: (id) => (id === "c1" ? "generate_image" : undefined), interrupted: async () => (world.interrupted ? [{ id: "c1", at: "2026-12-28T11:00:00.000Z" }, { id: "c3", at: "2026-12-28T10:00:00.000Z", why: "stuck" as const, minutes: 20 }] : []), resume: async (id, dismiss) => (did.push({ chat: id, dismiss }), id !== "c2"), title: (id) => (id === "c1" ? "An example chat" : undefined), skip: () => "me" }));
    b.add("helper", helperResumeSource({ resumed: () => [{ id: "h1", chatId: "c1", title: "An example helper" }], state: () => world.helper, stop: (id) => (did.push({ stopHelper: id }), true) }));
    b.add("inbox", inboxResumeSource({ running: () => ({ id: "r-1", title: "An example task" }), status: async () => world.inbox, runHere: async (id) => void did.push({ runHere: id }), ask: async (id) => void did.push({ ask: id }) }));
    b.add("self-work", selfWorkResumeSource({ current: () => ({ status: world.selfWork, goal: "An example goal\nmore" }), resume: async () => void did.push({ resumeSelfWork: true }), stop: async () => void did.push({ stopSelfWork: true }) }));
    b.add("engine-sync", engineSyncResumeSource({ running: async () => [{ engine: "unity", project: "example/games/alpha" }], waiting: async () => world.waiting, sync: async (engine, project) => void did.push({ sync: engine, project }) }));
    return b;
  };
  let b = board();
  const steps: Obj[] = [];
  const step = async (why: string, act: () => Promise<unknown>) => {
    did.length = 0;
    const result = (await act()) ?? null;
    steps.push({ why, world: { ...world }, result, did: [...did], file: await readJson(file) });
  };
  await step("saved before an update", () => b.save("update"));
  await step("after the restart", async () => ((b = board()), (world.selfWork = "stopped"), b.list()));
  await step("continue a chat here", () => b.act("chat:c1", "continue", { local: true }));
  await step("a chat that no longer waits", () => refused(b.act("chat:c2", "continue", { local: true })));
  await step("an inbox task from the phone", () => b.act("inbox:r-1", "continue", { local: false }));
  await step("not there", () => b.act("chat:none", "drop", { local: true }));
  const pushed: ResumeItem = { id: "chat:c9", source: "chat", kind: "chat", title: "Pushed", at: "2026-12-28T12:00:00.000Z", auto: false, ref: "c9" };
  await step("pushed; a bad link is not taken", async () => (await b.push(pushed), await b.push({ ...pushed, id: "x", link: "https://example.com" }), await b.push({ ...pushed, id: "y", source: "none" }), b.list()));
  await step("what ended goes off the list", async () => (Object.assign(world, { interrupted: false, helper: "done", waiting: 0 }), b.list()));
  await step("drop all that wait", () => b.dropWaiting());
  await writeFile(file, "not json");
  await step("a broken file", async () => ((b = board()), b.list()));
  const tools = [undefined, "render_video", "build_game", "generate_image", "comfy_run", "lipsync", "read_file"];
  return { part: "resume", steps, kinds: tools.map((t) => ({ tool: t ?? null, kind: chatKindForTool(t) })) };
}

async function status(): Promise<Obj> {
  const tasks = [
    inboxTask("a", "A waiting example", "waiting", { runBy: "codex" }),
    inboxTask("b", `A running example ${"with a long title ".repeat(10)}`, "running", { runBy: "claude", plan: { n: 1, m: 3 }, startedAt: T0 - HOUR }),
    inboxTask("c", "A failed example", "failed", { endedAt: T0 - HOUR }),
    inboxTask("d", "A finished example", "done", { endedAt: T0 - 2 * HOUR }),
    inboxTask("e", "One that asks to run", "needs-approval", { runAsk: true }),
  ];
  const cases: Obj[] = [];
  for (const [why, list, approvals] of [["a busy board", tasks, 2], ["an empty board", [], 0], ["neither can be read", null, null]] as const) {
    const [tool] = leadStatusTools({ tasks: async () => { if (!list) throw new Error("x"); return list; }, approvals: async () => { if (approvals === null) throw new Error("x"); return approvals; }, now: () => T0 });
    const r = await tool!.run({} as never, {} as never);
    cases.push({ why, output: (r as { output: string }).output, surface: (r as { surface?: unknown }).surface });
  }
  return { part: "status", tasks, cases };
}

async function main(): Promise<void> {
  root = await mkdtemp(join(tmpdir(), "loop-lead-"));
  await mkdir(root, { recursive: true });
  const lines = [await desk(), await inbox(), await morning(), await session(), await watchdog(), await night(), await external(), await resume(), await status()];
  writeGolden("loop-lead", lines.map(masked));
  await rm(root, { recursive: true, force: true });
}
await main();
