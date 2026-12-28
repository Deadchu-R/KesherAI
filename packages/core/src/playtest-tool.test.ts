import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findReceiptFiles, loadReceipt, type PositionSample } from "./playtest-receipt.js";
import { playtestTools } from "./playtest-tool.js";

/** A made-up run: stuck and low fps for 6 s, a teleport, then a fall; plus one shader error. */
function madeUpRun() {
  const samples: PositionSample[] = [];
  for (let i = 0; i <= 6; i++) {
    samples.push({ t_ms: i * 1000, position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, fps: 10 });
  }
  samples.push({ t_ms: 6100, position: { x: 100, y: 0, z: 0 }, fps: 60 });
  samples.push({ t_ms: 7000, position: { x: 100, y: -200, z: 0 }, fps: 60 });
  const logs = [{ kind: "error", category: "LogShaderCompilers", text: "Failed to compile M_Rock" }];
  return { samples, logs };
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "playtest-tool-"));
  const dataDir = join(root, "data");
  const projectRoot = join(root, "proj");
  await mkdir(projectRoot, { recursive: true });
  const [tool] = playtestTools({ dataDir, projectRoot });
  return { root, dataDir, projectRoot, tool: tool! };
}

test("an inline run makes receipts on disk and the tool output", async () => {
  const { root, dataDir, tool } = await setup();
  try {
    const out = await tool.run({ project: "Demo", scene: "Level1", ...madeUpRun() }, {} as never);
    assert.match(out.output, /5 receipt\(s\) saved/);
    for (const kind of ["Player stuck", "Fell through the floor", "Clipped through geometry", "Shader error", "FPS drop"]) {
      assert.ok(out.output.includes(kind), kind);
    }
    const files = await findReceiptFiles(dataDir, "Demo");
    assert.equal(files.length, 5);
    const id = files[0]!.split(/[\\/]/).pop()!.replace(".json", "");
    const receipt = await loadReceipt(dataDir, "Demo", id);
    assert.equal(receipt?.project, "Demo");
    assert.equal(receipt?.scene_or_level, "Level1");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a run file inside the project works; one outside is refused", async () => {
  const { root, dataDir, projectRoot, tool } = await setup();
  try {
    await writeFile(join(projectRoot, "run.json"), JSON.stringify(madeUpRun()));
    await writeFile(join(root, "outside.json"), JSON.stringify(madeUpRun()));
    const ok = await tool.run({ project: "Demo", run_file: "run.json" }, {} as never);
    assert.match(ok.output, /5 receipt\(s\) saved/);
    const bad = await tool.run({ project: "Other", run_file: "../outside.json" }, {} as never);
    assert.match(bad.output, /inside the project/);
    assert.equal((await findReceiptFiles(dataDir, "Other")).length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a quiet run saves nothing", async () => {
  const { root, dataDir, tool } = await setup();
  try {
    const samples = [0, 1000, 2000].map((t_ms) => ({ t_ms, position: { x: t_ms / 1000, y: 0, z: 0 }, velocity: { x: 1, y: 0, z: 0 }, fps: 60 }));
    const out = await tool.run({ project: "Quiet", samples, logs: [] }, {} as never);
    assert.match(out.output, /No anomalies/);
    assert.equal((await findReceiptFiles(dataDir, "Quiet")).length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
