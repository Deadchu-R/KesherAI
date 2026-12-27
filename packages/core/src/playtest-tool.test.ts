/**
 * Tests for playtest-tool.ts: a made-up run with one CLIP and one STUCK saves two receipts.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PositionSample } from "./playtest-receipt.js";
import { findReceiptFiles } from "./playtest-receipt.js";
import { runPlaytestTool } from "./playtest-tool.js";

function s(t_ms: number, x: number, speed: number): PositionSample {
  return { t_ms, position: { x, y: 0, z: 0 }, velocity: { x: speed, y: 0, z: 0 } };
}

/** Moves normally, jumps 100 m in 1 s (CLIP), then stands still for 6 s (STUCK). */
function madeUpRun(): PositionSample[] {
  const run = [s(0, 0, 2), s(1000, 2, 2), s(2000, 102, 2)];
  for (let t = 3000; t <= 9000; t += 1000) run.push(s(t, 102, 0));
  return run;
}

describe("runPlaytestTool", () => {
  it("saves two receipts for one CLIP and one STUCK (inline)", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
    const chatDir = await mkdtemp(join(tmpdir(), "playtest-chat-"));
    const res = await runPlaytestTool({ project: "Demo", samples: madeUpRun(), logs: [] }, { dataDir, chatDir });
    assert.equal(res.receiptIds.length, 2);
    assert.equal((await findReceiptFiles(dataDir, "Demo")).length, 2);
    assert.match(res.output, /מעבר דרך קיר/);
    assert.match(res.output, /Player stuck/);
    assert.match(res.summary, /2 bug/);
  });

  it("reads the run from a file in the chat folder and refuses paths outside it", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
    const chatDir = await mkdtemp(join(tmpdir(), "playtest-chat-"));
    await writeFile(join(chatDir, "run.json"), JSON.stringify({ samples: madeUpRun(), logs: [] }));
    const res = await runPlaytestTool({ project: "Demo", file: "run.json" }, { dataDir, chatDir });
    assert.equal(res.receiptIds.length, 2);
    await assert.rejects(runPlaytestTool({ project: "Demo", file: "../run.json" }, { dataDir, chatDir }), /inside the chat folder/);
  });

  it("reports a clean run without receipts", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
    const chatDir = await mkdtemp(join(tmpdir(), "playtest-chat-"));
    const res = await runPlaytestTool({ project: "Demo", samples: [s(0, 0, 2), s(1000, 2, 2)] }, { dataDir, chatDir });
    assert.equal(res.receiptIds.length, 0);
    assert.match(res.summary, /Clean run/);
  });
});
