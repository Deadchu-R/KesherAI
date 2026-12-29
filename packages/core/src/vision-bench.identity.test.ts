import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain JavaScript helper without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import type { VisionModel } from "@kesher/shared";
import type { GroundResult, Rect } from "./vision-ground.js";
import { BENCH_TASKS, inBox, median, runVisionBench } from "./vision-bench.js";

/** What the fake model says for one task: a result, or a thrown message. */
type Say = { result: GroundResult } | { throws: string };

interface Scenario {
  at: string;
  models: Array<{ id: string; name: string; loadMs?: number; loadError?: string }>;
  taskIds: string[];
  /** Per task id: the target box, or the message the drawing fails with. */
  draws: Record<string, { target: Rect; width: number; height: number } | { error: string }>;
  /** Per `model|task`. */
  says: Record<string, Say>;
}

const ok = (x: number, y: number, ms: number, confidence?: number): Say => ({
  result: { found: true, x, y, ms, model: "m", ...(confidence !== undefined ? { confidence } : {}) },
});
const none = (why: string, ms: number): Say => ({ result: { found: false, why, ms, model: "m" } });

/** Runs the TypeScript on a scenario with a fake model (never a real one). */
async function play(s: Scenario) {
  const tasks = BENCH_TASKS.filter((t) => s.taskIds.includes(t.id));
  const progress: Array<[number, number, string]> = [];
  const run = await runVisionBench({
    models: s.models.map((m) => ({ id: m.id, name: m.name }) as unknown as VisionModel),
    tasks,
    now: () => new Date(s.at),
    load: async (m) => {
      const d = s.models.find((x) => x.id === m.id)!;
      if (d.loadError !== undefined) throw new Error(d.loadError);
      return d.loadMs ?? 0;
    },
    draw: async (t) => {
      const d = s.draws[t.id]!;
      if ("error" in d) throw new Error(d.error);
      return { png: Buffer.alloc(0), width: d.width, height: d.height, target: d.target };
    },
    ground: async (m, req) => {
      const say = s.says[`${m.id}|${req.query}`] ?? none("no answer", 0);
      if ("throws" in say) throw new Error(say.throws);
      return say.result;
    },
    progress: (done, of, model) => progress.push([done, of, model]),
  });
  return { run, progress };
}

const box = (target: Rect) => ({ target, width: 800, height: 600 });
const ids = ["web-save", "notepad-file", "notepad-zoom"];
const queryOf = (id: string) => BENCH_TASKS.find((t) => t.id === id)!.query;

function scenarios(): Scenario[] {
  const q = queryOf;
  return [
    {
      at: "2026-01-02T03:04:05.678Z",
      models: [
        { id: "a", name: "Model A", loadMs: 1200 },
        { id: "b", name: "מודל ב", loadError: "No memory left" },
        { id: "c", name: "Model C", loadMs: 30 },
      ],
      taskIds: ids,
      draws: { "web-save": box([100, 100, 50, 20]), "notepad-file": { error: "Page crashed" }, "notepad-zoom": box([10, 10, 30, 10]) },
      says: {
        [`a|${q("web-save")}`]: ok(120, 110, 400, 0.9),
        [`a|${q("notepad-zoom")}`]: ok(5, 10, 250),
        [`c|${q("web-save")}`]: ok(154, 124, 100),
        [`c|${q("notepad-zoom")}`]: none("The model says it is not on the screen.", 90),
      },
    },
    {
      at: "2027-12-31T23:59:59.999Z",
      models: [{ id: "x", name: "X" }],
      taskIds: ["web-save", "notepad-file", "notepad-zoom"],
      draws: { "web-save": box([0, 0, 10, 10]), "notepad-file": box([0, 0, 10, 10]), "notepad-zoom": box([0, 0, 10, 10]) },
      says: {
        [`x|${q("web-save")}`]: { throws: "Server is down" },
        [`x|${q("notepad-file")}`]: ok(14, 14, 3),
        [`x|${q("notepad-zoom")}`]: ok(15, 5, 4, 0),
      },
    },
    { at: "2026-06-01T00:00:00.000Z", models: [], taskIds: ids, draws: {}, says: {} },
    { at: "2026-06-01T00:00:00.000Z", models: [{ id: "a", name: "A", loadMs: 5 }], taskIds: [], draws: {}, says: {} },
  ];
}

async function buildCases(): Promise<unknown[]> {
  const cases: unknown[] = [];
  for (const t of BENCH_TASKS) cases.push({ fn: "task", out: { id: t.id, kind: t.kind, query: t.query, html: t.html } });
  const rects: Rect[] = [[10, 20, 30, 40], [0, 0, 0, 0], [-5, -5, 10, 10], [100.5, 20.25, 3.5, 8]];
  const points: Array<[number, number]> = [[10, 20], [6, 16], [5.99, 16], [44, 64], [44.01, 64], [45, 20], [25, 30], [-1, -1], [1000, 1000], [0, 0]];
  for (const r of rects) for (const [x, y] of points) cases.push({ fn: "inBox", in: [x, y, r], out: inBox(x, y, r) });
  const lists: number[][] = [[], [5], [3, 1], [1, 2, 3], [4, 1, 3, 2], [1, 2], [1.5, 2], [2.5, 3], [10, 9, 100, 1], [-3, -2], [0, 0, 0], [7, 7, 8, 8], [1000, 10, 100]];
  for (const l of lists) cases.push({ fn: "median", in: l, out: median(l) });
  for (const s of scenarios()) {
    const { run, progress } = await play(s);
    cases.push({ fn: "run", in: s, out: { run, progress } });
  }
  return cases;
}

test("the vision test matches the Rust port's fixture", async () => {
  const cases = await buildCases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("vision_bench", cases);
  const want = readGolden("vision_bench") as unknown[];
  assert.equal(want.length, cases.length);
  cases.forEach((c, i) => assert.equal(JSON.stringify(want[i]), JSON.stringify(c)));
});
