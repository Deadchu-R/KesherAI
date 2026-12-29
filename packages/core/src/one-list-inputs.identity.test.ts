import { test } from "node:test";
import assert from "node:assert/strict";
import { openWorkItems, workListLines, type InboxTaskView } from "@kesher/shared";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { oneListItemsOf, oneListTasksOf, paceOf, planDataOf, rollupOf, rollupTasksOf, workItemsCache, workLineReader } from "./one-list-inputs.js";
import { paramsOf, pickForHardware, runSplit, type RemoteLoad, type SplitWorker } from "./split-task.js";

const GB = 1024 ** 3;
const MIN = 60_000;

function task(overrides: Partial<InboxTaskView> & { id: string }): InboxTaskView {
  return {
    title: "Task title",
    from: "claude",
    executor: "claude",
    risk: "low",
    base: "main",
    allowedPaths: [],
    forbiddenPaths: [],
    check: "",
    maxMinutes: 30,
    maxFiles: 5,
    goal: "Do the work",
    status: "waiting",
    runBy: "claude",
    branch: `claude/${overrides.id}`,
    addedAt: 1000,
    ...overrides,
  };
}

function makeMdList(): string {
  return [
    "# Work List",
    "",
    "## 0a – Autonomy",
    "- ⬜ Build the **order line** parser for sync. Extra details here.",
    "- 🟨 [S] Verify the `runner` queue.\n  - Left: check on real device.",
    "- ✅ Completed item already done.",
    "",
    "## Backlog 12 – Models",
    "- 🔨 (L) Add quantized loader support for local GPU.",
    "- 👤 Owner decision needed on defaults.",
    "- ⏸ Paused for later review.",
    "",
    "## 0a2 – Sub-autonomy",
    "- ⬜ cat 16 – עיצוב מחדש: Improve Rust kesherd module performance.",
    "",
    "## No Number Heading",
    "- ⬜ משימה בעברית לבדיקת שמירת תווים מדויקת.",
    "```",
    "- ⬜ Ignored inside code fence.",
    "```",
    "- ⬜ Build the order line parser for sync. Second identical start.",
  ].join("\n");
}

function makeSampleTasks(itemId: string): InboxTaskView[] {
  const base: InboxTaskView[] = [];
  // 5 real claude S runs (so claude gets provider-specific S pace)
  for (let i = 0; i < 5; i++) {
    base.push(
      task({
        id: `r-20261201-${i + 1}`,
        title: `Small ${i}`,
        status: "done",
        size: "S",
        runBy: "claude",
        startedAt: 0,
        endedAt: (10 + i * 2) * MIN,
        steps: 5,
      }),
    );
  }
  // 3 real codex M runs
  for (let i = 0; i < 3; i++) {
    base.push(
      task({
        id: `r-20261202-${i + 1}`,
        title: `Med ${i}`,
        status: i === 2 ? "partial" : "done",
        size: "M",
        runBy: "codex",
        startedAt: 0,
        endedAt: (30 + i * 5) * MIN,
        steps: 8,
      }),
    );
  }
  // Non-real runs (too short or too few steps) and failed run
  base.push(task({ id: "r-20261203-1", status: "done", size: "L", runBy: "claude", startedAt: 0, endedAt: 30_000, steps: 5 }));
  base.push(task({ id: "r-20261203-2", status: "done", size: "L", runBy: "claude", startedAt: 0, endedAt: 20 * MIN, steps: 2 }));
  base.push(task({ id: "r-20261203-3", status: "failed", size: "M", runBy: "claude", startedAt: 0, endedAt: 20 * MIN, steps: 10 }));
  // Open tasks
  base.push(
    task({
      id: "r-20261204-1",
      title: "0a – Open running task",
      goal: `Covers ${itemId}`,
      status: "running",
      category: "0a",
      maxFiles: 2,
      risk: "low",
      runBy: "ghostcli",
    }),
  );
  base.push(
    task({
      id: "r-20261204-2",
      title: "Held task בעברית",
      goal: "Needs network access",
      note: "Held for you: needs internet",
      status: "partial",
      category: "models",
      maxFiles: 35,
      risk: "medium",
      runBy: "claude",
    }),
  );
  base.push(
    task({
      id: "r-20261204-3",
      title: "Queued big task",
      goal: "Another open task",
      note: "Regular note",
      status: "queued",
      runBy: "codex",
      maxFiles: 10,
      risk: "medium",
    }),
  );
  return base;
}

async function buildCases(): Promise<unknown[]> {
  const md = makeMdList();
  const parsedLines = workListLines(md, { partial: true });
  const firstId = parsedLines[0]!.id;
  const tasks = makeSampleTasks(firstId);
  const runMinutesMap = new Map<string, number>([
    ["r-20261204-1", 12],
    ["r-20261204-3", 45],
  ]);
  const estTasksMap = new Map<string, { estMinutes: number }>([["r-20261204-1", { estMinutes: 7 }]]);
  const openItems = openWorkItems(md);

  const cases: unknown[] = [];

  // 1. oneListTasksOf
  cases.push({ fn: "oneListTasksOf", in: [], out: oneListTasksOf([]) });
  const olInput = [
    task({ id: "t-1", title: "Simple", goal: "Goal text", status: "waiting", category: "0a" }),
    task({ id: "t-2", title: "With note", goal: "Goal A", note: "Note B", status: "done" }),
    task({ id: "t-3", title: "עברית", goal: "", note: "הערה", status: "partial", category: "redesign" }),
  ];
  cases.push({ fn: "oneListTasksOf", in: olInput, out: oneListTasksOf(olInput) });

  // 2. oneListItemsOf
  cases.push({ fn: "oneListItemsOf", in: "", out: oneListItemsOf("") });
  cases.push({ fn: "oneListItemsOf", in: md, out: oneListItemsOf(md) });
  const mdEdge = "## 17 – Future\n- ⬜ Single sentence! Second sentence.\n## Backlog 3: Tools\n- 🟨 Built item.\n## Not a cat 99\n- ⬜ Item with `code` and [link](https://example.com) and ~~old~~ and *em* and **bold** and <span>tag</span>.";
  cases.push({ fn: "oneListItemsOf", in: mdEdge, out: oneListItemsOf(mdEdge) });

  // 3. workLineReader
  {
    let reads = 0;
    let clock = 0;
    const reader = workLineReader(async () => (reads++, md), 1000, () => clock);
    const noItem = task({ id: "x-1", goal: "no item here" });
    const withItem = task({ id: "x-2", goal: `WORK_LIST item: ${firstId}` });
    const step1 = reader([noItem])(noItem) ?? null;
    const reads1 = reads;
    const step2 = reader([withItem])(withItem) ?? null;
    await new Promise((r) => setImmediate(r));
    const step3 = reader([withItem])(withItem) ?? null;
    const reads2 = reads;
    clock = 500;
    const step4 = reader([withItem])(withItem) ?? null;
    const reads3 = reads;
    clock = 1500;
    const step5 = reader([withItem])(withItem) ?? null;
    await new Promise((r) => setImmediate(r));
    const reads4 = reads;
    cases.push({
      fn: "workLineReader",
      firstId,
      md,
      out: { step1, reads1, step2, step3, reads2, step4, reads3, step5, reads4 },
    });
  }

  // 4. rollupTasksOf
  cases.push({ fn: "rollupTasksOf", tasks: [], runMinutes: [], out: rollupTasksOf([], new Map()) });
  cases.push({ fn: "rollupTasksOf", tasks, runMinutes: [...runMinutesMap], out: rollupTasksOf(tasks, runMinutesMap) });

  // 5. paceOf
  cases.push({ fn: "paceOf", tasks: [], out: paceOf([]) });
  cases.push({ fn: "paceOf", tasks: tasks.slice(0, 2), out: paceOf(tasks.slice(0, 2)) });
  cases.push({ fn: "paceOf", tasks, out: paceOf(tasks) });

  // 6. rollupOf
  cases.push({
    fn: "rollupOf",
    items: [],
    tasks: [],
    eta: { runMinutes: [] },
    at: 1_700_000_000_000,
    out: rollupOf([], [], { runMinutes: new Map() }, 1_700_000_000_000),
  });
  cases.push({
    fn: "rollupOf",
    items: openItems,
    tasks,
    eta: { runMinutes: [...runMinutesMap], accuracy: { factor: 1.25, runs: 8 } },
    at: 1_700_000_000_000,
    out: rollupOf(openItems, tasks, { runMinutes: runMinutesMap, accuracy: { factor: 1.25, runs: 8 } }, 1_700_000_000_000),
  });

  // 7. planDataOf
  cases.push({
    fn: "planDataOf",
    items: openItems,
    tasks,
    eta: { runMinutes: [...runMinutesMap], tasks: [...estTasksMap] },
    claude: { ceilings: { fiveHourMax: 80, weekMax: 90 } },
    out: planDataOf(openItems, tasks, { runMinutes: runMinutesMap, tasks: estTasksMap }, { ceilings: { fiveHourMax: 80, weekMax: 90 } }),
  });
  cases.push({
    fn: "planDataOf",
    items: [],
    tasks: [],
    eta: { runMinutes: [], tasks: [] },
    claude: {},
    out: planDataOf([], [], { runMinutes: new Map(), tasks: new Map() }, {}),
  });

  // 8. workItemsCache
  {
    let reads = 0;
    let clock = 100;
    const cache = workItemsCache(async () => (reads++, md), 1000, () => clock);
    const f1 = await cache.fresh();
    const r1 = reads;
    clock = 500;
    const n1 = cache.now();
    const r2 = reads;
    clock = 1200;
    const f2 = await cache.fresh();
    const r3 = reads;
    cases.push({ fn: "workItemsCache", md, out: { f1, r1, n1Len: n1.length, r2, f2Len: f2.length, r3 } });
  }

  // 9. paramsOf
  const paramInputs = [
    "",
    "llamacpp/Qwen3-4B-Q4_K_M",
    "lmstudio/qwen/qwen3-coder-30b",
    "lmstudio/qwen3.5-9b-deepseek-v4-flash",
    "model_0.5b_q4",
    "model-12.5 b-chat",
    "model-0b",
    "model-2000b",
    "model-1999b",
    "model-12ba",
    "model-3000b-4b",
    "no-size-here",
    "מודל-7B-עברית",
  ];
  for (const id of paramInputs) {
    cases.push({ fn: "paramsOf", in: id, out: paramsOf(id) ?? null });
  }

  // 10. pickForHardware
  const laptop: RemoteLoad = { cards: [{ temp: 60, util: 10, memUsed: 2 * GB, memTotal: 6 * GB }], system: { ramUsed: 8 * GB, ramTotal: 16 * GB, cpu: 20 } };
  const pc: RemoteLoad = { cards: [{ temp: 55, util: 5, memUsed: 4 * GB, memTotal: 24 * GB }] };
  const cpuOnly: RemoteLoad = { system: { ramUsed: 4 * GB, ramTotal: 16 * GB, cpu: 10 } };
  const zeroRam: RemoteLoad = { system: { ramUsed: 0, ramTotal: 0, cpu: 0 } };
  const pickCases: Array<{ models: string[]; load?: RemoteLoad; preferred?: string }> = [
    { models: [], load: laptop },
    { models: ["a/qwen3-4b"], load: { ...laptop, paused: true } },
    { models: ["a/qwen3-4b"], load: { ...laptop, cooling: true } },
    { models: ["a/qwen3-4b"], load: { ...laptop, systemHold: "the processor is 91 °C" } },
    { models: ["a/qwen3-4b"], load: { cards: [{ temp: 70, util: 85, memUsed: 1, memTotal: 8 * GB }] } },
    { models: ["a/qwen3-30b", "a/qwen3-9b", "a/qwen3-4b"], load: laptop },
    { models: ["a/qwen3-30b", "a/qwen3-4b"], load: laptop, preferred: "a/qwen3-30b" },
    { models: ["a/qwen3-30b", "a/qwen3-4b"], load: laptop, preferred: "a/qwen3-4b" },
    { models: ["a/qwen3-30b", "a/qwen3-4b"], load: pc },
    { models: ["a/qwen3-30b", "a/qwen3-10b", "a/qwen3-8b"], load: cpuOnly },
    { models: ["a/qwen3-30b", "a/unknown"], load: laptop },
    { models: ["a/qwen3-30b"], load: laptop },
    { models: ["a/x", "a/y"], load: undefined, preferred: "a/y" },
    { models: ["a/x", "a/y"], load: zeroRam, preferred: "a/y" },
    { models: ["a/x", "a/y"], load: zeroRam },
  ];
  for (const c of pickCases) {
    cases.push({ fn: "pickForHardware", models: c.models, load: c.load ?? null, preferred: c.preferred ?? null, out: pickForHardware(c.models, c.load, c.preferred) });
  }

  // 11. runSplit (deterministic summary checks matching split-task.test.ts)
  {
    let emptyError = "";
    try {
      await runSplit([{ title: "p0", task: "do 0" }], [], { signal: new AbortController().signal });
    } catch (err) {
      emptyError = (err as Error).message;
    }
    const wOk = (name: string): SplitWorker => ({
      name,
      modelId: `${name}/m`,
      turn: async (req) => ({ text: `${name}: ${(req.messages.at(-1) as { content: string }).content.split("\n").pop()}`, toolCalls: [] }),
    });
    const wFail = (name: string): SplitWorker => ({
      name,
      modelId: `${name}/m`,
      turn: async () => {
        throw new Error("offline");
      },
    });
    const rFailover = await runSplit(
      [
        { title: "p0", task: "do 0" },
        { title: "p1", task: "עשה 1" },
      ],
      [wFail("dead"), wOk("pc")],
      { signal: new AbortController().signal },
    );
    const rAllFail = await runSplit([{ title: "p0", task: "do 0" }], [wFail("dead")], { signal: new AbortController().signal });
    const ac = new AbortController();
    ac.abort();
    const rAborted = await runSplit([{ title: "p0", task: "do 0" }], [wOk("pc")], { signal: ac.signal });
    cases.push({
      fn: "runSplit",
      out: {
        emptyError,
        failover: rFailover.map(({ title, computer, modelId, ok, text }) => ({ title, computer, modelId, ok, text })),
        allFail: rAllFail.map(({ title, computer, modelId, ok, text }) => ({ title, computer, modelId, ok, text })),
        aborted: rAborted.map(({ title, computer, modelId, ok, text }) => ({ title, computer, modelId, ok, text })),
      },
    });
  }

  return cases;
}

test("one_list_inputs identity fixture matches TypeScript", async () => {
  const cases = await buildCases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    writeGolden("one_list_inputs", cases);
  }
  const expected = readGolden("one_list_inputs");
  assert.deepEqual(
    expected.map((c) => JSON.stringify(c)),
    cases.map((c) => JSON.stringify(c)),
  );
});
