/**
 * Tests for playtest-tool.ts: a made-up run in a temp folder gives saved receipts and tool output.
 */
import { strict as assert } from "node:assert";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { ToolContext } from "@kesher/agent";
import type { PositionSample } from "./playtest-receipt.js";
import { findReceiptFiles } from "./playtest-receipt.js";
import { playtestReceiptsTools } from "./playtest-tool.js";

const s = (t_ms: number, x: number, vx: number): PositionSample => ({ t_ms, position: { x, y: 1, z: 0 }, velocity: { x: vx, y: 0, z: 0 } });

/** Moving, stuck for 6 s, moving, then a 100 m jump in 100 ms. */
const samples: PositionSample[] = [
  s(0, 0, 1),
  s(1000, 1, 0),
  s(3000, 1, 0),
  s(7000, 1, 0),
  s(7500, 2, 1),
  s(8000, 3, 1),
  s(8100, 103, 1),
];
const logs = [{ kind: "error" as const, category: "LogShaderCompilers", text: "Shader compile failed: M_Wall" }];

describe("playtest_receipts tool", () => {
  it("saves a receipt for stuck, clip and shader error and returns them", async () => {
    const dir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
    try {
      const tool = playtestReceiptsTools(dir)[0]!;
      const out = await tool.run({ engine: "unity", project: "Demo", scene: "Level1", samples, logs }, {} as ToolContext);
      assert.ok(!out.isError, out.output);
      assert.match(out.output, /Player stuck/);
      assert.match(out.output, /Clipped through geometry/);
      assert.match(out.output, /Shader error/);
      assert.match(out.output, /Shader compile failed/);
      const files = await findReceiptFiles(dir, "Demo");
      assert.equal(files.length, 3);
      const kinds: string[] = [];
      for (const f of files) kinds.push(JSON.parse(await readFile(join(dir, "playtest-receipts", "Demo", f), "utf-8")).anomaly_type);
      assert.deepEqual(kinds.sort(), ["CLIP", "SHADER_ERROR", "STUCK"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reports a clean run and rejects bad input", async () => {
    const dir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
    try {
      const tool = playtestReceiptsTools(dir)[0]!;
      const clean = await tool.run({ engine: "unity", project: "Demo", samples: [s(0, 0, 1), s(1000, 1, 1)] }, {} as ToolContext);
      assert.match(clean.output, /No anomalies/);
      const bad = await tool.run({ engine: "godot", project: "Demo", samples: [] }, {} as ToolContext);
      assert.equal(bad.isError, true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
