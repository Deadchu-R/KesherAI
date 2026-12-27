import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findReceiptFiles } from "./playtest-receipt.js";
import { playtestTools } from "./playtest-tool.js";

const ctx = { signal: new AbortController().signal, recordChange() {} };

function madeUpRun() {
  const samples = [];
  for (let i = 0; i <= 8; i++) {
    samples.push({ t_ms: i * 1000, position: { x: 1, y: 0, z: 2 }, velocity: { x: 0, y: 0, z: 0 }, fps: 60 });
  }
  const logs = [{ kind: "error", category: "LogShaderCompilers", text: "Shader compile failed: M_Water" }];
  return { samples, logs };
}

test("a stuck stretch and a shader error make two receipts with Hebrew and English text", async () => {
  const dir = await mkdtemp(join(tmpdir(), "playtest-"));
  try {
    const [tool] = playtestTools(dir);
    const res = await tool!.run({ project: "Demo", scene: "L1", ...madeUpRun() }, ctx as never);
    assert.ok(!res.isError, res.output);
    assert.equal((await findReceiptFiles(dir, "Demo")).length, 2);
    assert.match(res.output, /השחקן נתקע/);
    assert.match(res.output, /Player stuck/);
    assert.match(res.output, /שגיאת shader/);
    assert.match(res.output, /Shader error/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a clean run saves nothing; bad input is an error", async () => {
  const dir = await mkdtemp(join(tmpdir(), "playtest-"));
  try {
    const [tool] = playtestTools(dir);
    const ok = await tool!.run({ project: "Demo", samples: [{ t_ms: 0, position: { x: 0, y: 0, z: 0 }, velocity: { x: 1, y: 0, z: 0 } }], logs: [] }, ctx as never);
    assert.ok(!ok.isError);
    assert.deepEqual(await readdir(dir), []);
    const bad = await tool!.run({ project: "Demo", samples: [{ nope: 1 }] }, ctx as never);
    assert.equal(bad.isError, true);
    const outside = await tool!.run({ project: "Demo", file: "../x.json" }, { ...ctx, workspace: dir } as never);
    assert.equal(outside.isError, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
