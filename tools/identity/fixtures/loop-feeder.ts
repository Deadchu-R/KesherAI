/**
 * UA1.1 (docs/RUST_TASKS.md): a recording of what the work feeder and the work loop pick, and why they leave the rest,
 * as the TypeScript does it today. Made-up lists and board, scripted answers and a clock of the recording's own; no
 * model, program or network.
 *
 * Writes `loop-feeder.jsonl`; `packages/core/src/loop-feeder.scenarios.test.ts` holds it to the TypeScript. One line per
 * part: `plan` (`planFeed`: the picks and the skip counts), `lanes` (`lanesOf`, `feederOn`), `feeder` (`WorkFeeder`
 * look after look: its tasks, its notices and its state file), `loop` (the work loop's pure decisions).
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/loop-feeder.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - Feeder: the clock and its local day (here UTC), its state file (read, write, rename), the switches, whether the
 *   project's folder is there, the privacy scan, the inbox's state, the lists from `main`, the inbox's "add task", the
 *   titles of running cloud agents, notify.
 * - Loop: the clock and its local time zone (here UTC), the interface language (here the default), which files the
 *   project has.
 */
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_DEFAULTS } from "../../../packages/core/src/task-inbox.js";
import { FEED, feedAddInput, feederOn, type FeedLane, lanesOf, planFeed, WorkFeeder } from "../../../packages/core/src/work-feeder.js";
import { clock, dailySummary, loopState, type LoopInput, localDay, nextLocalMidnight, savingsLines, standingDue, standingLoopNote, summaryDue } from "../../../packages/core/src/work-loop.js";
import { writeGolden } from "../golden.mjs";

process.env.TZ = "UTC";
type Obj = Record<string, unknown>;
const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;

const LIST = [
  "## 16 – Rust port work items",
  "- ⬜ 23.12 cat 16 [S] K1: shared reader for the lists. ~2 h, GhostCLI.",
  "- ⬜ 23.12 cat 16 [M] K2: one module for each page. ~4 h, GhostCLI. After: K1.",
  "- ⬜ 23.12 cat 16 [M] K3: the folder scan as a module. ~4 h, GhostCLI/Codex. After: K9.",
  "- ⬜ 23.12 cat 16 [M] K4: the reader of big files. ~4 h, GhostCLI. After: K1.",
  "- ⬜ 23.12 cat 16 [M] K5: the running chats move over. ~6 h, Claude.",
  "- 🔨 23.12 cat 16 [M] K6: someone is on it already. ~6 h, Claude.",
  "- ⬜ 23.12 cat 16 [M] K7: the writes of the notes store. ~4 h, Claude.",
  "- 👤 23.12 cat 16 [M] K8: the owner decides about it first. ~4 h, Claude.",
  "- ⬜ 23.12 cat 16 [L] K10: every table of the example store. ~20 h, Codex.",
  "- ⬜ 23.12 cat 16 [S] K11: read the list from tools/example/run.mjs. ~1 h, Codex.",
  "- ⬜ 23.12 cat 16 [S] K12: download the example pictures. ~1 h, Codex.",
  "## Backlog 13 – Editors",
  "- ⬜ [S] A note about the picture editor that no one wrote as a task yet.",
].join("\n");
const KESHERD = [
  "| Item | Hours left | Crate | Needs |",
  "| K5 | 6 | - | live chats (D5) |",
  "| K1 | Server | shared reader (built) | S | 2 | GhostCLI | - |",
  "| K2 | Server | one module for each page | M | 4 | GhostCLI | K1 |",
  "| K3 | Scan | the folder scan | M | 4 | GhostCLI | K9 |",
  "| K4 | Files | the reader of big files (part built) | M | 4 | GhostCLI | K1 |",
  "| K5 | Chats | the running chats | M | 6 | Claude | - |",
  "| K7 | Notes | the writes of the notes store | M | 4 | Claude | - |",
  "| K10 | Store | every table | L | 20 | Codex | - |",
  "| K11 | Scan | the list | S | 1 | Codex | - |",
  "| K12 | Files | the pictures | S | 1 | Codex | - |",
].join("\n");
const READY = [
  "# Ready tasks",
  "## Tasks",
  "### RT-1: A list of example names",
  "Size S · Who ANY · Paths apps/web/**",
  "Check: `pnpm -s test`",
  "Show the names in a list.",
  "### RT-2: A header for the example page",
  "Size M · Who CLAUDE",
  "Write the header.",
  "### RT-3: Finished already",
  "DONE in an earlier run.",
  "### RT-4: Needs a key",
  "This needs an API key.",
  "### RT-5: Outside the folders",
  "Size S · Who ANY · Paths native/**",
  "Change the native part.",
].join("\n");

const lane = (executor: FeedLane["executor"], room: number, open = true): FeedLane => ({ executor, room, open });
const all = (n: number) => [lane("codex", n), lane("ghostcli", n), lane("claude", n)];

function plans(): Obj {
  const base = { workList: LIST, kesherd: KESHERD, ready: "", tasks: [] as Obj[], made: [] as string[], lanes: all(1), busyTitles: [] as string[], allowedPaths: INBOX_DEFAULTS.allowedPaths, commands: INBOX_DEFAULTS.commands, limit: 9 };
  const first = planFeed({ ...base, tasks: [], made: new Set() });
  const id = (p: { goal: string }) => /WORK_LIST item: (\S+)/.exec(p.goal)?.[1] ?? "";
  const k2 = id(first.picks[0]!);
  const cases: Array<[string, Partial<typeof base> & { privateWord?: string }]> = [
    ["one place each", {}],
    ["no lane for Claude", { lanes: [lane("codex", 5), lane("ghostcli", 5), lane("claude", 0, false)] }],
    ["no room anywhere", { lanes: all(0) }],
    ["a limit of one", { lanes: all(5), limit: 1 }],
    ["made already", { lanes: all(5), made: [k2] }],
    ["on the board already", { lanes: all(5), tasks: [{ id: "r-1", title: "example", goal: `WORK_LIST item: ${k2}`, status: "failed" }] }],
    ["a cloud agent has it", { lanes: all(5), busyTitles: ["Rust K2 and K9"] }],
    ["security words go to Claude", { workList: LIST.replace("one module for each page", "check the passwords of each page"), lanes: all(5) }],
    ["private text goes to Claude", { lanes: all(5), privateWord: "page" }],
    ["cargo test is allowed", { kesherd: `${KESHERD}\nkesherd`, commands: ["cargo test"], lanes: all(5) }],
    ["ready tasks first", { ready: READY, lanes: all(9) }],
    ["a ready task that a task names", { ready: READY, lanes: all(9), tasks: [{ id: "r-2", title: "example", goal: "Ready task: RT-1", status: "done" }] }],
    ["no Rust table", { kesherd: "", lanes: all(5) }],
  ];
  return {
    part: "plan",
    lists: { workList: LIST, kesherd: KESHERD, ready: READY },
    cases: cases.map(([why, change]) => {
      const i = { ...base, ...change };
      const { privateWord, ...rest } = i as typeof i & { privateWord?: string };
      const r = planFeed({ ...rest, tasks: i.tasks as never, made: new Set(i.made), ...(privateWord ? { holdsPrivate: (t: string) => t.includes(privateWord) } : {}) });
      const input = Object.fromEntries(Object.entries(change).filter(([k]) => !["workList", "kesherd", "ready"].includes(k)));
      return { why, input, picks: r.picks, add: r.picks.map(feedAddInput), ready: r.ready, skipped: r.skipped, split: r.split };
    }),
  };
}

const settings = (more: Obj = {}) => ({ ...INBOX_DEFAULTS, enabled: true, paused: false, feeder: true, repo: "example/example", codex: { enabled: true, parallel: 1, dailyCap: 30 }, ghostcli: { enabled: true, parallel: 1, dailyCap: 30 }, claude: { enabled: true, askRun: false }, ...more });
const state = (more: Obj = {}) => ({ settings: settings(), tasks: [] as Obj[], codex: { used: 0 }, ghostcli: { ready: true, used: 0 }, claude: {}, ...more });
const boardTask = (id: string, runBy: string, status: string, more: Obj = {}) => ({ id, title: "example task", goal: "an example goal", runBy, status, ...more });

function lanes(): Obj {
  const cases: Array<[string, Obj]> = [
    ["all open and free", state()],
    ["held places", state({ tasks: [boardTask("a", "codex", "running"), boardTask("b", "codex", "queued"), boardTask("c", "claude", "needs-approval"), boardTask("d", "ghostcli", "done")] })],
    ["daily caps used up", state({ codex: { used: 30 }, ghostcli: { ready: true, used: 29 } })],
    ["blocked and not answering", state({ codex: { used: 0, blocked: "quota" }, ghostcli: { ready: true, answering: false }, claude: { blocked: "signed out" } })],
    ["GhostCLI waits until later", state({ ghostcli: { ready: true, until: T0 + HOUR } })],
    ["nothing signed in", state({ codex: undefined, ghostcli: undefined, claude: undefined })],
    ["switched off", state({ settings: settings({ codex: { enabled: false }, ghostcli: { enabled: false }, claude: { enabled: false } }) })],
    ["Claude asks each run", state({ settings: settings({ claude: { enabled: true, askRun: true } }) })],
  ];
  const switches: Obj[] = [{}, { enabled: false }, { paused: true }, { loop: false }, { feeder: false }, { feeder: undefined }, { repo: "" }];
  return {
    part: "lanes",
    cases: cases.map(([why, s]) => ({ why, now: T0, lanes: lanesOf(s as never, T0) })),
    feederOn: switches.map((change) => ({ change, on: feederOn(settings(change) as never) })),
  };
}

async function feeder(root: string): Promise<Obj> {
  const runs: Obj[] = [];
  let made = 0;
  interface Look {
    at?: number;
    s?: ReturnType<typeof state>;
    enabled?: boolean;
    there?: boolean;
    docs?: { workList?: string; kesherd?: string; ready?: string };
    busy?: string[];
    addFails?: number;
    /** A new feeder that reads the same state file. */
    restart?: boolean;
  }
  const run = async (why: string, looks: Look[], saved = true) => {
    const file = join(root, `feeder${++made}.json`);
    let now = T0;
    let cur: Look = {};
    let next = 0;
    const out: { added: Obj[]; notes: Obj[] } = { added: [], notes: [] };
    const make = () =>
      new WorkFeeder({
        ...(saved ? { file } : {}),
        now: () => now,
        enabled: () => cur.enabled ?? true,
        projectThere: () => cur.there ?? true,
        state: async () => (cur.s ?? state()) as never,
        docs: async () => cur.docs ?? { workList: LIST, kesherd: KESHERD },
        add: async (p) => {
          if (cur.addFails) throw Object.assign(new Error("made-up refusal"), { code: cur.addFails });
          const id = `r-${++next}`;
          out.added.push({ id, itemId: p.itemId, executor: p.executor, title: p.title, size: p.size, category: p.category, ...(p.paths ? { paths: p.paths } : {}), ...(p.itemId === "split" ? { goal: p.goal } : {}) });
          return { id };
        },
        busyTitles: async () => cur.busy ?? [],
        notify: (n) => void out.notes.push(n),
      });
    let f = make();
    const steps: Obj[] = [];
    for (const look of looks) {
      cur = look;
      now = T0 + (look.at ?? 0) * MIN;
      if (look.restart) f = make();
      out.added.length = 0;
      out.notes.length = 0;
      const n = await f.tick();
      const kept = await readFile(file, "utf8").then((t) => JSON.parse(t) as unknown, () => null);
      steps.push({ at: look.at ?? 0, ...(look.enabled === false ? { enabled: false } : {}), ...(look.there === false ? { there: false } : {}), ...(look.restart ? { restart: true } : {}), ...(look.busy ? { busy: look.busy } : {}), ...(look.addFails ? { addFails: look.addFails } : {}), ...(look.s ? { board: look.s.tasks } : {}), n, added: [...out.added], notes: [...out.notes], saved: kept });
    }
    runs.push({ why, steps });
  };
  const nothing = { workList: "## 16 – Rust port work items\n", kesherd: "" };
  const onlyNotes = { workList: "## Backlog 13 – Editors\n- ⬜ [S] A note about the picture editor that no one wrote as a task yet.", kesherd: "" };
  await run("switched off", [{ enabled: false }]);
  await run("feeds, then does not repeat", [{}, { at: 5 }, { at: 10, restart: true }]);
  await run("the drive goes and comes back", [{ there: false }, { at: 5, there: false }, { at: 10 }]);
  await run("the list cannot be read: told once a day", [{ docs: {} }, { at: 5, docs: {} }, { at: 24 * 60, docs: {} }]);
  await run("a refused add stays tried", [{ addFails: 400 }, { at: 5 }]);
  await run("another fault forgets and stops", [{ addFails: 500 }, { at: 5 }]);
  const failed = state({ tasks: [1, 2, 3, 4].map((i) => boardTask(`r-${i}`, i < 3 ? "codex" : "ghostcli", "failed", { endedAt: T0 + i * MIN })) });
  await run("four failures stop it for the day", [{ s: state() }, { at: 5 }, { at: 10, s: failed }, { at: 15, s: failed }, { at: 26 * 60, s: failed }]);
  await run("cloud agents end: told once", [{ busy: ["K9"], docs: nothing }, { at: 5, docs: nothing }, { at: 10, docs: nothing }]);
  await run("idle with nothing ready: told once", [{ docs: nothing }, { at: 9, docs: nothing }, { at: 10, docs: nothing }, { at: 20, docs: nothing }]);
  await run("a split, not again within four hours", [{ docs: onlyNotes }, { at: 5, docs: onlyNotes }, { at: FEED.splitMs / MIN, docs: onlyNotes }]);
  await run("memory only", [{}, { at: 5, restart: true }], false);
  return { part: "feeder", numbers: FEED, runs };
}

function loop(): Obj {
  const base: LoopInput = { on: true, inboxOn: true, families: ["example-a", "example-b"], capReached: false, now: T0 };
  const states: Array<[string, Partial<LoopInput>]> = [
    ["running", {}],
    ["switched off", { on: false }],
    ["inbox off", { inboxOn: false }],
    ["quota", { quotaUntil: T0 + HOUR }],
    ["quota over", { quotaUntil: T0 - 1 }],
    ["one family out", { familyUntil: { "example-a": T0 + HOUR } }],
    ["every family out", { familyUntil: { "example-a": T0 + 2 * HOUR, "example-b": T0 + HOUR } }],
    ["no families", { families: [] }],
    ["cap", { capReached: true }],
    ["quota past the cap's end", { capReached: true, quotaUntil: T0 + 20 * HOUR }],
  ];
  const due = { running: true, backlogEmpty: true, idle: true, now: T0 };
  const standing = [{}, { running: false }, { backlogEmpty: false }, { idle: false }, { lastDay: "2026-12-28" }, { lastDay: "2026-12-27" }].map((c) => ({ change: c, due: standingDue({ ...due, ...c }) }));
  const evening = Date.UTC(2026, 11, 28, 21, 0, 0);
  const summaries = ([[evening - 1, undefined], [evening, undefined], [evening, "2026-12-28"], [evening, "2026-12-27"], [evening + 3 * HOUR, "2026-12-27"]] as const).map(([now, last]) => ({ now, last: last ?? null, due: summaryDue(now, last) }));
  const ended = (id: string, status: string, ago: number, more: Obj = {}) => ({ id, title: id, status, endedAt: T0 - ago * HOUR, ...more });
  const tasks = [ended("a", "done", 1, { pushed: true }), ended("b", "partial", 2), ended("c", "failed", 3), ended("d", "done", 72, { pushed: true }), ended("e", "done", 2, { pushed: true, merged: true }), ended("f", "done", 200, { pushed: true })];
  const savings = [{ why: "example reason", numbers: { saved: 3 } }, { why: `a longer example reason ${"that goes on ".repeat(10)}`, numbers: { saved: 8 } }];
  const next = ["First example task", `A very long example title ${"and more ".repeat(10)}`, "Third", "Fourth"];
  const inputs = [
    { why: "a full day", tasks, next, since: T0 - 24 * HOUR, state: { state: "running" as const }, savings },
    { why: "paused, nothing in line", tasks: [], next: [], since: T0 - 24 * HOUR, state: { state: "paused" as const, until: T0 + HOUR, why: "quota" as const } },
  ];
  return {
    part: "loop",
    states: states.map(([why, change]) => ({ why, change, state: loopState({ ...base, ...change }) })),
    standing,
    summaries,
    daily: inputs.map((i) => ({ why: i.why, input: i, summary: dailySummary(i as never) })),
    savings: [undefined, [], [savings[0]!], [{ why: "", numbers: {} }]].map((l) => ({ list: l ?? null, lines: savingsLines(l as never) })),
    notes: { every: standingLoopNote(), none: standingLoopNote(() => false) },
    times: { day: localDay(T0), midnight: nextLocalMidnight(T0), clock: clock(T0) },
  };
}

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "loop-feeder-"));
  await mkdir(root, { recursive: true });
  writeGolden("loop-feeder", [plans(), lanes(), await feeder(root), loop()]);
  await rm(root, { recursive: true, force: true });
}
await main();
