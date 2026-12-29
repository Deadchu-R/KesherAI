import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { categoryFromTitle, heldDrafts, type InboxState, type InboxTaskView, openWorkItems, workListLines } from "@kesher/shared";
import { INBOX_DEFAULTS } from "./task-inbox.js";
import { feedAddInput, feederOn, type FeedLane, type FeedPick, type FeedInput, lanesOf, planFeed, READY_FILE, readyTasks, splitGoal, WorkFeeder } from "./work-feeder.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

process.env.TZ = "UTC";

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
  "kesherd",
].join("\n");
const READY = "# Ready\n## Tasks\n\n### RT-1: Tests for the week view\nSize S · Who ANY · Paths apps/web/**, docs/x.md\nCheck: pnpm -s typecheck\nAdd tests for the week view.\n\n### RT-2: The delete dialog\nSize M · Who CLAUDE\nBuild it.\n\n### RT-4: The api key screen\nSize S\nNeeds the owner's API key.\n";

/** The list as the shared helpers read it, which the Rust side takes as given. */
function parts(workList: string, tasks: FeedInput["tasks"]) {
  const items = openWorkItems(workList);
  return {
    lines: workListLines(workList, { partial: true }).map((l) => ({ id: l.id, title: l.title, status: l.status })),
    items: items.map((x) => ({ id: x.id, name: x.name, text: x.text, waits: !!x.waits })),
    drafts: heldDrafts(items, tasks.map((t) => ({ id: t.id, status: t.status, title: t.title, goal: t.goal, ...(t.note ? { note: t.note } : {}) }))).map((d) => ({ itemId: d.itemId, title: d.title, goal: d.goal, category: d.category, size: d.size })),
  };
}
const categories = (ready: string) => readyTasks(ready).map((t) => [t.title, categoryFromTitle(t.title) ?? null]);

const lane = (executor: FeedLane["executor"], room: number, open = true): FeedLane => ({ executor, room, open });
const ALL = [lane("codex", 1), lane("ghostcli", 1), lane("claude", 1)];
const base = { workList: LIST, kesherd: KESHERD, ready: "", tasks: [] as FeedInput["tasks"], made: [] as string[], lanes: ALL, busyTitles: [] as string[], allowedPaths: INBOX_DEFAULTS.allowedPaths, commands: INBOX_DEFAULTS.commands, limit: 9, private: "" };
const failed = (id: string) => ({ id: "r-1", title: "t", goal: `WORK_LIST item: ${id}`, note: "", status: "failed" as const });
const k2 = workListLines(LIST).find((l) => l.title.includes("K2:"))!.id;

const PLANS: (typeof base)[] = [
  base,
  { ...base, lanes: [lane("codex", 5), lane("ghostcli", 5), lane("claude", 0, false)] },
  { ...base, workList: LIST.replace("one module for each page", "check the passwords of each page"), lanes: [lane("codex", 5)] },
  { ...base, lanes: [lane("codex", 5)], made: [k2] },
  { ...base, lanes: [lane("codex", 5)], tasks: [failed(k2)] },
  { ...base, lanes: [lane("codex", 5)], busyTitles: ["Rust K2 and K9"] },
  { ...base, workList: LIST.replace("K2: one module for each page.", "K2: one module for each page in tools/identity/run.mjs."), lanes: [lane("codex", 5)] },
  { ...base, commands: [...INBOX_DEFAULTS.commands, "cargo test"], limit: 1 },
  { ...base, ready: READY, lanes: [lane("codex", 1), lane("claude", 1)] },
  { ...base, ready: READY.replace("apps/web/**", ".github/**"), lanes: [lane("codex", 1)], made: ["RT-2"] },
  { ...base, ready: READY, busyTitles: ["RT-1"], private: "page" },
  { ...base, lanes: [] },
  { ...base, workList: "", kesherd: "" },
];

const state = (tasks: Array<Record<string, unknown>> = [], o: Record<string, unknown> = {}, settings: Record<string, unknown> = {}) => ({
  settings: { allowedPaths: INBOX_DEFAULTS.allowedPaths, commands: INBOX_DEFAULTS.commands, codex: { enabled: true, parallel: 2, dailyCap: 9 }, ghostcli: { enabled: true, parallel: 3, dailyCap: 9 }, claude: { enabled: true, askRun: false }, ...settings },
  tasks: tasks.map((t, n) => ({ id: `t-${n}`, title: "t", goal: "g", note: "", status: "waiting", runBy: "codex", ...t })),
  codex: { used: 0 }, ghostcli: { ready: true, used: 0 }, claude: { used: 0 }, ...o,
});
const NOW = Date.UTC(2026, 11, 24, 12);
const LANES = [
  state(),
  state([{ status: "running" }, { status: "waiting" }, { status: "done" }, { runBy: "claude", status: "running" }, { status: "needs-approval" }, { runBy: "ghostcli", status: "deferred-quota" }]),
  state([], { codex: { used: 8 }, ghostcli: { ready: true, used: 0, until: NOW + 1 }, claude: { used: 0, blocked: { why: "85%" } } }),
  state([], { codex: { used: 0, blocked: { why: "x" } }, ghostcli: { ready: true, answering: false }, claude: undefined }),
  state([], { codex: undefined, ghostcli: { ready: false }, claude: null }),
  state([], { ghostcli: { ready: true, used: 299, until: NOW - 1 } }, { codex: { enabled: true, parallel: 99.5, dailyCap: 1e9 }, ghostcli: undefined, claude: {} }),
  state([], { codex: { used: 3 } }, { codex: { enabled: "yes", parallel: "2" }, ghostcli: { enabled: false }, claude: { enabled: true } }),
  state([], { codex: { used: 3 } }, { codex: { enabled: true, parallel: -4, dailyCap: 2.5 }, ghostcli: { dailyCap: 2 }, claude: { askRun: false, enabled: false } }),
  state([], {}, { codex: { enabled: true, dailyCap: 5000 } }),
];
const ON = { enabled: true, paused: false, loop: true, feeder: true, repo: "r" };
const SWITCHES = [ON, { ...ON, enabled: false }, { ...ON, paused: true }, { ...ON, loop: false }, { ...ON, loop: undefined }, { ...ON, feeder: undefined }, { ...ON, feeder: false }, { ...ON, repo: "" }, { enabled: true, feeder: true, repo: "/p" }];

interface Tick {
  at: number;
  state?: ReturnType<typeof state>;
  workList?: string;
  kesherd?: string;
  ready?: string;
  enabled?: boolean;
  there?: boolean;
  busy?: string[];
  addFail?: number;
}
const HOUR = 3_600_000;
const DONE4 = [1, 2, 3, 4].map((n) => ({ id: `n-${n}`, status: "failed", endedAt: NOW - n, runBy: "codex" }));
const FEEDERS: { file?: string; ticks: Tick[] }[] = [
  { ticks: [{ at: NOW }, { at: NOW + 300_000 }] },
  { ticks: [{ at: NOW, enabled: false }, { at: NOW, there: false }, { at: NOW, there: false }, { at: NOW, there: true }] },
  { ticks: [{ at: NOW, workList: "" }, { at: NOW, workList: "" }, { at: NOW + 24 * HOUR, workList: "" }] },
  { ticks: [{ at: NOW, addFail: 400 }] },
  { ticks: [{ at: NOW, addFail: 500 }, { at: NOW }] },
  { file: JSON.stringify({ day: "2026-12-24", count: "199", made: {} }), ticks: [{ at: NOW }, { at: NOW }] },
  { file: JSON.stringify({ day: "2026-12-23", count: 200, made: null, goneTold: true, extra: 1 }), ticks: [{ at: NOW }] },
  { file: "not json", ticks: [{ at: NOW, busy: ["Cloud K2"] }, { at: NOW, busy: [] }] },
  { file: JSON.stringify({ made: { a: "n-1", b: "n-2", c: "n-3", d: "n-4" } }), ticks: [{ at: NOW, state: state(DONE4) }, { at: NOW, state: state(DONE4) }, { at: NOW + 25 * HOUR, state: state(DONE4) }] },
  { ticks: [{ at: NOW, workList: "## 16 – x\n- ⬜ [S] A note no one wrote as a task yet." }, { at: NOW + HOUR, workList: "## 16 – x\n- ⬜ [S] Another note without a row." }, { at: NOW + 5 * HOUR, workList: "## 16 – x\n- ⬜ [S] Another note without a row.", ready: "## Tasks\n### RT-40: Old one here\nDONE\n" }] },
  { ticks: [{ at: NOW, workList: "nothing" }, { at: NOW + 9 * 60_000, workList: "nothing" }, { at: NOW + 11 * 60_000, workList: "## x\n- 👤 [S] K8: the owner first.\n- 🔨 [S] K9: busy." }, { at: NOW + 12 * 60_000, workList: "nothing" }] },
  { ticks: [{ at: NOW, workList: "nothing" }, { at: NOW + 11 * 60_000, workList: LIST, kesherd: "" }] },
  { ticks: [{ at: NOW, state: state([], { codex: undefined, ghostcli: undefined, claude: undefined }) }] },
];

async function runFeeder(s: { file?: string; ticks: Tick[] }) {
  const dir = await mkdtemp(join(tmpdir(), "kesher-feed-"));
  const file = join(dir, "feeder.json");
  if (s.file !== undefined) await writeFile(file, s.file);
  let tick = s.ticks[0]!;
  let adds: unknown[] = [];
  let notes: unknown[] = [];
  let next = 0;
  const feeder = new WorkFeeder({
    file,
    now: () => tick.at,
    enabled: () => tick.enabled !== false,
    projectThere: () => tick.there !== false,
    state: async () => (tick.state ?? state()) as unknown as InboxState,
    docs: async () => {
      const workList = tick.workList ?? LIST;
      return { ...(workList ? { workList } : {}), kesherd: tick.kesherd ?? KESHERD, ready: tick.ready ?? "" };
    },
    add: async (p: FeedPick) => {
      adds.push(feedAddInput(p));
      if (tick.addFail) throw Object.assign(new Error("no"), { code: tick.addFail });
      return { id: `n-${++next}` };
    },
    busyTitles: async () => tick.busy ?? [],
    notify: (n) => notes.push(n),
  });
  const out: unknown[] = [];
  for (const t of s.ticks) {
    tick = t;
    adds = [];
    notes = [];
    const n = await feeder.tick();
    out.push({ n, adds, notes, file: await readFile(file, "utf8").catch(() => null) });
  }
  await rm(dir, { recursive: true, force: true });
  return out;
}

test("work_feeder_2 identity fixture matches TypeScript", async () => {
  const cases: unknown[] = [{ op: "readyFile", in: null, out: READY_FILE }];
  for (const [items, lastId, ready, kesherd] of [[["w-1: a", "w-2: ב"], 0, false, false], [["w-1: a"], 12, true, true], [[], 99999, true, false]] as const)
    cases.push({ op: "splitGoal", in: [items, lastId, ready, kesherd], out: splitGoal(items, lastId, ready, kesherd) });
  for (const s of LANES) cases.push({ op: "lanesOf", in: [s, NOW], out: lanesOf(s as unknown as InboxState, NOW) });
  for (const s of SWITCHES) cases.push({ op: "feederOn", in: s, out: feederOn(s as Parameters<typeof feederOn>[0]) });
  for (const p of PLANS) {
    const r = planFeed({ ...p, made: new Set(p.made), ...(p.private ? { holdsPrivate: (t: string) => t.includes(p.private) } : {}) });
    const { workList, ...rest } = p;
    cases.push({ op: "planFeed", in: { ...rest, ...parts(workList, p.tasks), categories: categories(p.ready) }, out: r });
    for (const pick of r.picks) cases.push({ op: "feedAddInput", in: pick, out: feedAddInput(pick) });
  }
  for (const s of FEEDERS) {
    const ticks = s.ticks.map((t) => ({ ...t, state: t.state ?? state(), workList: t.workList ?? LIST, kesherd: t.kesherd ?? KESHERD, ready: t.ready ?? "" }));
    cases.push({ op: "feeder", in: { ...(s.file === undefined ? {} : { file: s.file }), ticks: ticks.map((t) => ({ ...t, ...parts(t.workList, t.state.tasks as unknown as InboxTaskView[]), categories: categories(t.ready) })) }, out: await runFeeder({ ...s, ticks }) });
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("work_feeder_2", cases);
  assert.deepEqual(readGolden("work_feeder_2").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
