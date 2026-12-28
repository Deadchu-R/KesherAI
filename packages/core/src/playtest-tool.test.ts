import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { findReceiptFiles } from "./playtest-receipt.js";
import { createPlaytestTool } from "./playtest-tool.js";

const run = {
  samples: [
    { t_ms: 0, position: { x: 0, y: 1, z: 0 }, velocity: { x: 1, y: 0, z: 0 } },
    { t_ms: 100, position: { x: 30, y: 1, z: 0 }, velocity: { x: 1, y: 0, z: 0 } },
  ],
  logs: [{ kind: "error", category: "LogShaderCompilers", text: "Shader compile failed" }],
};

test("a jump over 50 m/s and a shader error make two saved receipts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
  try {
    const tool = createPlaytestTool({ dataDir: dir, projectRoot: dir });
    const r = await tool.run({ project: "Demo", scene: "Level1", ...run }, undefined as never);
    assert.ok(!r.isError, r.output);
    assert.match(r.output, /Clipped through geometry/);
    assert.match(r.output, /Shader error/);
    assert.equal((await findReceiptFiles(dir, "Demo")).length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("reads a run file inside the project and refuses one outside", async () => {
  const dir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
  try {
    await mkdir(join(dir, "proj"));
    await writeFile(join(dir, "proj", "run.json"), JSON.stringify(run));
    const tool = createPlaytestTool({ dataDir: dir, projectRoot: join(dir, "proj") });
    const ok = await tool.run({ project: "Demo", run_file: "run.json" }, undefined as never);
    assert.ok(!ok.isError, ok.output);
    assert.equal((await findReceiptFiles(dir, "Demo")).length, 2);
    const bad = await tool.run({ project: "Demo", run_file: "../x.json" }, undefined as never);
    assert.equal(bad.isError, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
