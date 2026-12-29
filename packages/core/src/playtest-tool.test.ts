import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ToolContext } from "@kesher/agent";
import { playtestReceiptsTool } from "./playtest-tool.js";
import { findReceiptFiles } from "./playtest-receipt.js";

const ctx = { signal: new AbortController().signal, recordChange() {} } as unknown as ToolContext;

test("a run with a stuck and a clip event makes two saved receipts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
  try {
    const samples = [0, 1000, 2000, 3000, 4000, 5000, 6000].map((t) => ({
      t_ms: t,
      position: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
    }));
    samples.push({ t_ms: 6100, position: { x: 100, y: 0, z: 0 }, velocity: { x: 10, y: 0, z: 0 } });
    const r = await playtestReceiptsTool({ dataDir: dir }).run({ project: "demo", samples, logs: [], scene: "Level1" }, ctx);
    assert.match(r.output, /2 receipts saved/);
    assert.match(r.output, /Player stuck/);
    assert.match(r.output, /Clipped through geometry/);
    assert.equal((await findReceiptFiles(dir, "demo")).length, 2);
    assert.ok((await readdir(join(dir, "playtest-receipts", "demo"))).length >= 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a run file outside the data folder is refused", async () => {
  const dir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
  try {
    const r = await playtestReceiptsTool({ dataDir: dir }).run({ project: "demo", runFile: "../x.json" }, ctx);
    assert.match(r.output, /inside the data folder/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
