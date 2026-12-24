import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ExecutorRoom, FAILOVER_DEFAULTS, type FailoverTask, type InboxState, type InboxTaskView, pickFailover, pickHandoff, workListLines } from "@kesher/shared";
import { INBOX_DEFAULTS } from "./task-inbox.js";
import { FEED, feedAddInput, feederOn, type FeedLane, type FeedPick, itemAfter, itemKey, kesherdRows, lanesOf, pathsOutside, planFeed, READY_FILE, readyTasks, SPLIT_ID, WorkFeeder, type WorkFeederDeps } from "./work-feeder.js";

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
].join("\n");
const idOf = (key: string) => workListLines(LIST).find((l) => l.title.includes(`${key}:`))!.id;
const lane = (executor: FeedLane["executor"], room: number, open = true): FeedLane => ({ executor, room, open });
const base = { workList: LIST, kesherd: KESHERD, tasks: [], made: new Set<string>(), allowedPaths: INBOX_DEFAULTS.allowedPaths, commands: INBOX_DEFAULTS.commands, limit: 9 };
const names = (picks: readonly FeedPick[]) => picks.map((p) => `${itemKey(p.title.split(": ").slice(1).join(": ")) ?? p.itemId}>${p.executor}`);

test("feeder: keys, what an item comes after, and the Rust table's built and blocked rows", () => {
  assert.equal(itemKey("[M] K38: chat queue"), "K38");
  assert.equal(itemKey("K-G5: the header"), "K-G5");
  assert.equal(itemKey("Add a loader"), undefined);
  assert.deepEqual(itemAfter("x. ~3 h, GhostCLI. After: K30, K-G5, K-G7. One at a time."), ["K30", "K-G5", "K-G7"]);
  const r = kesherdRows(KESHERD);
  assert.deepEqual([[...r.built], [...r.blocked]], [["K1"], ["K5"]]);
  assert.match(r.row.get("K5")!, /the running chats/);
});

test("feeder: gives only what is ready, each to an executor that may do it, and counts why the rest stayed", () => {
  const r = planFeed({ ...base, lanes: [lane("codex", 1), lane("ghostcli", 1), lane("claude", 1)] });
  assert.deepEqual(names(r.picks), ["K2>codex", "K4>ghostcli", "K7>claude"]);
  assert.deepEqual(r.skipped, { owner: 1, building: 1, built: 1, after: 1, runtime: 1, unclear: 1 });
  assert.equal(r.split.length, 2, "the big move and the unwritten note are what a split may take");
  assert.match(r.picks[0]!.goal, new RegExp(`WORK_LIST item: ${idOf("K2")}`));
  assert.match(r.picks[0]!.goal, /Its row in docs\/KESHERD\.md:\n\| K2 /);
});

test("feeder: what the list gives to Claude never goes to another executor", () => {
  const r = planFeed({ ...base, lanes: [lane("codex", 5), lane("ghostcli", 5), lane("claude", 0, false)] });
  assert.deepEqual(names(r.picks), ["K2>codex", "K4>codex"]);
  assert.equal(r.skipped["claude-only"], 1);
  // Security words in the text do the same, whatever the list says.
  const sec = planFeed({ ...base, workList: LIST.replace("one module for each page", "check the passwords of each page"), lanes: [lane("codex", 5)] });
  assert.deepEqual(names(sec.picks), ["K4>codex"]);
});

test("feeder: an item is made once: not when the feeder made it, a task names it, or a cloud agent has it", () => {
  const lanes = [lane("codex", 5)];
  assert.deepEqual(names(planFeed({ ...base, lanes, made: new Set([idOf("K2")]) }).picks), ["K4>codex"]);
  const failed = { id: "r-1", title: "t", goal: `WORK_LIST item: ${idOf("K2")}`, status: "failed" as const };
  assert.deepEqual(names(planFeed({ ...base, lanes, tasks: [failed] }).picks), ["K4>codex"]);
  assert.deepEqual(names(planFeed({ ...base, lanes, busyTitles: ["Rust K2 and K9"] }).picks), ["K4>codex"]);
});

test("feeder: an item that names a file outside the allowed paths is not started", () => {
  assert.deepEqual(pathsOutside("change packages/companion/native/src/main.rs and apps/web/src/a.ts, and/or x/y", INBOX_DEFAULTS.allowedPaths), ["packages/companion/native/src/main.rs"]);
  const r = planFeed({ ...base, workList: LIST.replace("K2: one module for each page.", "K2: one module for each page in tools/identity/run.mjs."), lanes: [lane("codex", 5)] });
  assert.deepEqual(names(r.picks), ["K4>codex"]);
  assert.equal(r.skipped.paths, 1);
});

test("feeder: the Rust check is added only when the owner allowed cargo test", () => {
  const lanes = [lane("codex", 1)];
  assert.equal(planFeed({ ...base, kesherd: `${KESHERD}\nkesherd`, lanes }).picks[0]!.check, undefined);
  assert.match(planFeed({ ...base, kesherd: `${KESHERD}\nkesherd`, lanes, commands: [...base.commands, "cargo test"] }).picks[0]!.check ?? "", /^cargo test --manifest-path apps\/kesherd/);
});

const READY = "# Ready\n```\n### RT-99: An example in the head\nx\n```\n## Tasks\n\n### RT-1: Tests for the week view\nSize S · Who ANY · Paths apps/web/**, docs/x.md\nCheck: pnpm -s typecheck\nAdd tests for the week view.\n\n### RT-2: The delete dialog\nSize M · Who CLAUDE\nBuild it.\n\n### RT-3: Old one\nDONE in 0.6.688\n";

test("feeder: ready tasks are read with their parts, come before the work list, and keep inside their own paths", () => {
  assert.deepEqual(readyTasks(READY).map((t) => [t.id, t.size, t.claude, t.paths, t.check]), [["RT-1", "S", false, ["apps/web/**", "docs/x.md"], "pnpm -s typecheck"], ["RT-2", "M", true, undefined, undefined]]);
  const r = planFeed({ ...base, ready: READY, lanes: [lane("codex", 1), lane("claude", 1)] });
  assert.deepEqual(r.picks.map((p) => [p.itemId, p.executor, p.paths]), [["RT-1", "codex", ["apps/web/**", "docs/x.md"]], ["RT-2", "claude", undefined]]);
  const out = planFeed({ ...base, ready: READY.replace("apps/web/**", ".github/**"), lanes: [lane("codex", 1)] });
  assert.equal(out.skipped.paths, 1);
});

test("feeder: the file in the repository has the format it describes", async () => {
  const md = await readFile(new URL(`../../../${READY_FILE}`, import.meta.url), "utf8");
  assert.match(md, /^## Tasks$/m);
  assert.equal(readyTasks(md).length, (md.slice(md.indexOf("\n## Tasks")).match(/^### (?![\s\S]*?\n(?:Size[^\n]*\n)?DONE)/gm) ?? []).length);
});

/** An inbox state with everything on. */
function state(tasks: Array<Partial<InboxTaskView>> = [], o: Partial<InboxState> = {}): InboxState {
  return {
    settings: { ...INBOX_DEFAULTS, codex: { enabled: true, parallel: 2, dailyCap: 9 }, ghostcli: { enabled: true, parallel: 3, dailyCap: 9 }, claude: { enabled: true, askRun: false } },
    tasks: tasks.map((t, n) => ({ id: `t-${n}`, title: "t", goal: "g", status: "waiting", runBy: "codex", ...t })),
    codex: { installed: true, used: 0 }, ghostcli: { ready: true, used: 0, models: [] }, claude: { installed: true, used: 0 }, ...o,
  } as unknown as InboxState;
}

test("feeder: an executor's room is its lanes and one spare, less what it holds; closed ones have none", () => {
  const rooms = (s: InboxState) => lanesOf(s, 1000).map((l) => l.room);
  assert.deepEqual(rooms(state()), [3, 4, 2]);
  assert.deepEqual(rooms(state([{ status: "running" }, { status: "waiting" }, { status: "done" }, { runBy: "claude", status: "running" }])), [1, 4, 1]);
  assert.deepEqual(rooms(state([], { codex: { installed: true, used: 8 }, ghostcli: { ready: true, used: 0, models: [], until: 2000 }, claude: { installed: true, used: 0, blocked: { why: "85%" } } } as Partial<InboxState>)), [1, 0, 0]);
  const tap = state();
  tap.settings.claude = { ...tap.settings.claude!, askRun: true };
  assert.equal(rooms(tap)[2], 0, "Run tap per task: the owner starts Claude Code's tasks");
});

/** A feeder over a fake inbox. */
async function rig(o: { tasks?: Array<Partial<InboxTaskView>>; workList?: string; kesherd?: string; enabled?: boolean; file?: string; cloud?: string[] } = {}) {
  const clock = { now: new Date(2026, 11, 24, 12).getTime() };
  const added: FeedPick[] = [];
  const notes: string[] = [];
  const s = state(o.tasks);
  const make = (file = o.file, over: Partial<WorkFeederDeps> = {}) =>
    new WorkFeeder({
      ...(file ? { file } : {}), now: () => clock.now, enabled: () => o.enabled !== false, state: async () => s,
      docs: async () => ({ ...(o.workList === undefined ? { workList: LIST } : o.workList ? { workList: o.workList } : {}), kesherd: o.kesherd ?? KESHERD }),
      add: async (p) => {
        added.push(p);
        const t = { id: `n-${added.length}`, title: p.title, goal: p.goal, status: "waiting", runBy: p.executor } as unknown as InboxTaskView;
        s.tasks.push(t);
        return t;
      },
      busyTitles: async () => o.cloud ?? [],
      notify: (n) => void notes.push(n.title),
      ...over,
    });
  return { clock, added, notes, s, make };
}

test("feeder: a look makes the ready tasks once, also after a restart; off, it does nothing", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "kesher-feeder-")), "f.json");
  const r = await rig({ file });
  assert.equal(await r.make().tick(), 3);
  r.s.tasks.length = 0; // the board forgot them; the feeder's own file did not
  assert.equal((await r.make().tick()), 1, "only the split is left to make");
  assert.deepEqual(r.added.map((p) => p.itemId), [idOf("K2"), idOf("K4"), idOf("K7"), SPLIT_ID]);
  const off = await rig({ enabled: false });
  assert.equal(await off.make().tick(), 0);
  assert.equal(off.added.length, 0);
});

test("feeder: nothing ready and an agent free: one split task, only into the ready file, not again for hours", async () => {
  const r = await rig({ workList: LIST.split("\n").filter((l) => !/K[247]:/.test(l)).join("\n") });
  const f = r.make();
  assert.equal(await f.tick(), 1);
  assert.deepEqual([r.added[0]!.itemId, r.added[0]!.executor, r.added[0]!.paths], [SPLIT_ID, "claude", [READY_FILE]]);
  assert.match(r.added[0]!.goal, /ids go on from RT-1\)[\s\S]*K5: the running chats/);
  r.s.tasks.length = 0;
  assert.equal(await f.tick(), 0);
  r.clock.now += FEED.splitMs;
  assert.equal(await f.tick(), 0, "the same items are never split twice");
});

test("feeder: agents idle with nothing ready: the owner is told once, after ten minutes, with the reasons", async () => {
  const r = await rig({ workList: "## 16 – Rust\n- 👤 cat 16 K8: the owner decides about this one first.\n" });
  const f = r.make();
  await f.tick();
  assert.equal(r.notes.length, 0);
  r.clock.now += FEED.idleMs;
  await f.tick();
  await f.tick();
  assert.equal(r.notes.length, 1);
  assert.match(r.notes[0]!, /Codex, GhostCLI, Claude Code/);
});

test("feeder: a work list that cannot be read is said, once a day, not taken for an empty one", async () => {
  const r = await rig({ workList: "" });
  const f = r.make();
  await f.tick();
  await f.tick();
  assert.deepEqual(r.notes, ["⚠ רשימת העבודה לא נקראת / The work list cannot be read"]);
  assert.equal(r.added.length, 0);
});

test("feeder: four failures in a row among its own tasks stop it until the next day", async () => {
  const items = Array.from({ length: 12 }, (_, n) => `- ⬜ cat 16 [S] K${n + 20}: build the small part number ${n + 20}. ~1 h, GhostCLI.`).join("\n");
  const rows = Array.from({ length: 12 }, (_, n) => `| K${n + 20} | X | part ${n + 20} | S | 1 | GhostCLI | - |`).join("\n");
  const r = await rig({ workList: `## 16 – Rust\n${items}`, kesherd: rows });
  const f = r.make();
  assert.equal(await f.tick(), FEED.perPass);
  for (const t of r.s.tasks) Object.assign(t, { status: "failed", endedAt: r.clock.now });
  assert.equal(await f.tick(), 0);
  assert.equal(await f.tick(), 0);
  assert.equal(r.notes.length, 1);
  r.clock.now += 25 * 3_600_000;
  assert.ok((await f.tick()) > 0, "the next day it goes on");
});

test("feeder: when the lead's last cloud agent ends, the owner is told once", async () => {
  const cloud = ["Rust K2", "Rust K4"];
  const r = await rig({ cloud });
  const f = r.make();
  await f.tick();
  cloud.length = 0;
  await f.tick();
  await f.tick();
  assert.deepEqual(r.notes, ["☁ כל סוכני הענן סיימו / All cloud agents ended"]);
});

test("feeder: what needs the owner, a key, a download or a release is never handed out", () => {
  const lanes = [lane("codex", 9), lane("claude", 9)];
  for (const need of ["with an API key", "after you download the model", "with npm install of a package", "then release it", "once approved", "and the owner decides the colours", "with a new dependency", "להוריד את הקובץ"]) {
    const r = planFeed({ ...base, lanes, workList: LIST.replace("one module for each page", `one module for each page ${need}`), ready: `## Tasks\n\n### RT-7: A small job here\nSize S\nDo it ${need}.\n` });
    assert.ok(!r.picks.some((p) => p.itemId === "RT-7" || /K2:/.test(p.title)), need);
    assert.ok(!r.split.some((x) => /K2:/.test(x)), need);
  }
});

test("feeder: private data goes only to Claude Code", () => {
  const holdsPrivate = (t: string) => t.includes("each page");
  assert.deepEqual(names(planFeed({ ...base, holdsPrivate, lanes: [lane("codex", 5), lane("claude", 1)] }).picks).slice(0, 2), ["K2>claude", "K4>codex"]);
  assert.equal(planFeed({ ...base, holdsPrivate, lanes: [lane("codex", 5)] }).picks.some((p) => /K2:/.test(p.title)), false);
});

test("feeder: a fed task can never be moved by itself to Antigravity or a local model", () => {
  const input = feedAddInput({ itemId: "w-1", executor: "codex", title: "t", goal: "g", category: "redesign", size: "S" });
  assert.deepEqual([input.risk, input.executor], ["medium", "codex"]);
  const out: ExecutorRoom = { open: false, reason: "out" };
  const rooms = { codex: out, ghostcli: out, opencode: out, "gemini-code": { open: true }, local: { open: true }, antigravity: { open: true, needsTap: true } };
  const task: FailoverTask = { size: "S", risk: "medium", status: "waiting", executor: "codex", runBy: "codex", relayOk: true, trainOk: true, sensitive: false };
  assert.equal(pickFailover(task, rooms, FAILOVER_DEFAULTS).action, "stay");
  assert.equal(pickHandoff(task, rooms, FAILOVER_DEFAULTS, []), undefined);
});

test("feeder: its own switch, the work loop's, pause, the inbox and the hours each stop it", () => {
  const on = { enabled: true, paused: false, repo: "E:/x", feeder: true };
  const noon = new Date(2026, 11, 24, 12);
  assert.equal(feederOn(on, noon), true);
  assert.equal(feederOn({ ...on, feeder: undefined }, noon), false, "off until the owner turns it on");
  for (const off of [{ enabled: false }, { paused: true }, { loop: false }, { feeder: false }, { repo: "" }, { autonomousHours: { enabled: true, from: "23:00", to: "08:00" } }]) assert.equal(feederOn({ ...on, ...off }, noon), false, JSON.stringify(off));
});

test("feeder: with the project's drive gone nothing is read or made, and the owner is told once", async () => {
  const r = await rig();
  let there = false;
  const f = r.make(undefined, { projectThere: () => there });
  await f.tick();
  await f.tick();
  assert.deepEqual([r.added.length, r.notes.length], [0, 1]);
  there = true;
  assert.equal(await f.tick(), 3);
});

test("feeder: an add that fails for another reason than the task keeps the item for later; a refused one does not", async () => {
  const fail = (code?: number) => async () => {
    throw Object.assign(new Error("no"), code ? { code } : {});
  };
  const file = join(await mkdtemp(join(tmpdir(), "kesher-feeder-")), "f.json");
  const r = await rig({ file });
  assert.equal(await r.make(file, { add: fail() }).tick(), 0);
  assert.equal(await r.make(file).tick(), 3, "nothing was used up");
  const s = await rig();
  const g = s.make(undefined, { add: fail(400) });
  await g.tick();
  await g.tick();
  assert.equal(s.added.length, 0);
});

test("feeder: failed split tasks count for the stop too", async () => {
  const rows = Array.from({ length: 48 }, (_, n) => `- ⬜ cat 16 A loose note number ${n} about the pictures.`).join("\n");
  const r = await rig({ workList: `## 16 – Rust\n${rows}` });
  const f = r.make();
  for (let n = 0; n < FEED.brake; n++) {
    assert.equal(await f.tick(), 1);
    Object.assign(r.s.tasks.at(-1)!, { status: "failed", endedAt: r.clock.now });
    r.clock.now += FEED.splitMs;
  }
  assert.equal(await f.tick(), 0);
  assert.match(r.notes.at(-1)!, /Feeding stopped/);
});
