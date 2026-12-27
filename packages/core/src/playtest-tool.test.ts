import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ToolContext } from "@kesher/agent";
import type { BugReceipt } from "./playtest-receipt.js";
import { playtestTool } from "./playtest-tool.js";

const ctx = { signal: new AbortController().signal, recordChange() {} } as unknown as ToolContext;

/** A made-up run: walks, stands still 6 s, jumps 80 m in 100 ms, then drops under the floor. */
function madeUpRun() {
  const samples: Array<Record<string, unknown>> = [];
  for (let t = 0; t <= 1000; t += 500) samples.push({ t_ms: t, position: { x: t / 100, y: 1, z: 0 }, velocity: { x: 5, y: 0, z: 0 }, fps: 60 });
  for (let t = 1500; t <= 7500; t += 500) samples.push({ t_ms: t, position: { x: 10, y: 1, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, fps: 60 });
  samples.push({ t_ms: 7600, position: { x: 90, y: 1, z: 0 }, velocity: { x: 5, y: 0, z: 0 }, fps: 60 });
  samples.push({ t_ms: 8100, position: { x: 91, y: -250, z: 0 }, velocity: { x: 5, y: -9, z: 0 }, fps: 60 });
  const log = [
    { kind: "log", category: "LogTemp", text: "hello" },
    { kind: "error", category: "LogShaderCompilers", text: "Shader compile failed: M_Wall" },
  ];
  return { samples, log };
}

test("playtest_receipts saves a receipt per anomaly and returns their cards", async () => {
  const dir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
  try {
    const tool = playtestTool({ dataDir: dir });
    const r = await tool.run({ project: "Demo", scene: "Level1", engine: "unreal", ...madeUpRun() }, ctx);
    for (const kind of ["Player stuck", "Fell through the floor", "Clipped through geometry", "Shader error"]) assert.match(r.output, new RegExp(kind));
    assert.match(r.output, /4 bug receipts saved/);

    const folder = join(dir, "playtest-receipts", "Demo");
    const days = await readdir(folder);
    assert.equal(days.length, 1);
    const files = await readdir(join(folder, days[0]!));
    assert.equal(files.length, 4);
    const receipts = await Promise.all(files.map(async (f) => JSON.parse(await readFile(join(folder, days[0]!, f), "utf8")) as BugReceipt));
    assert.deepEqual(receipts.map((x) => x.anomaly_type).sort(), ["CLIP", "FALL_THROUGH", "SHADER_ERROR", "STUCK"]);
    const shader = receipts.find((x) => x.anomaly_type === "SHADER_ERROR")!;
    assert.equal(shader.engine, "unreal");
    assert.equal(shader.scene_or_level, "Level1");
    assert.match(shader.engine_log_trace[0]!.text, /M_Wall/);
    for (const x of receipts) assert.match(r.output, new RegExp(x.receipt_id));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("playtest_receipts: a quiet run saves nothing, empty input is refused", async () => {
  const dir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
  try {
    const tool = playtestTool({ dataDir: dir });
    const quiet = [0, 500, 1000].map((t) => ({ t_ms: t, position: { x: t / 100, y: 1, z: 0 }, velocity: { x: 5, y: 0, z: 0 }, fps: 60 }));
    assert.match((await tool.run({ samples: quiet }, ctx)).output, /No bugs found/);
    assert.match((await tool.run({}, ctx)).output, /needs samples or log lines/);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
