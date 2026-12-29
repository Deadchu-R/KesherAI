/**
 * Tests for playtest-tool.ts: a made-up run saves receipts and returns their text.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PositionSample } from "./playtest-receipt.js";
import { findReceiptFiles } from "./playtest-receipt.js";
import { runPlaytestTool } from "./playtest-tool.js";

function sample(t_ms: number, x: number, v: number): PositionSample {
  return { t_ms, position: { x, y: 0, z: 0 }, velocity: { x: v, y: 0, z: 0 } };
}

describe("runPlaytestTool", () => {
  it("saves a STUCK and a CLIP receipt and returns their text", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kesher-playtest-tool-"));
    try {
      const samples = [
        sample(0, 0, 0),
        sample(2000, 0, 0),
        sample(4000, 0, 0),
        sample(6000, 0, 0),
        sample(7000, 500, 0),
      ];
      const res = await runPlaytestTool(dir, { project: "Demo", scene: "Level1", engine: "unity", samples });
      const kinds = res.receipts.map((r) => r.anomaly_type);
      assert.ok(kinds.includes("STUCK"));
      assert.ok(kinds.includes("CLIP"));
      assert.equal(res.files.length, res.receipts.length);
      assert.equal((await findReceiptFiles(dir, "Demo")).length, res.receipts.length);
      assert.ok(res.output.includes("Player stuck"));
      assert.ok(res.output.includes("Clipped through geometry"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("says so when nothing is found", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kesher-playtest-tool-"));
    try {
      const res = await runPlaytestTool(dir, { project: "Demo", scene: "L", engine: "unreal", samples: [sample(0, 0, 3), sample(1000, 3, 3)] });
      assert.equal(res.receipts.length, 0);
      assert.ok(res.output.includes("No anomalies"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
