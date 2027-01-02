/**
 * Tests for playtest-tool.ts: the `playtest_receipts` chat tool.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { playtestReceiptTools } from "./playtest-tool.js";
import type { BugReceipt } from "./playtest-receipt.js";

const ctx = {} as never;

function sample(t_ms: number, x: number, y: number, z: number, vx = 0, vy = 0, vz = 0) {
  return { t_ms, position: { x, y, z }, velocity: { x: vx, y: vy, z: vz } };
}

/** A run with a stuck player, then a clip through a wall, plus a shader error in the log. */
function badRun() {
  const samples = [
    sample(0, 0, 0, 0, 1, 0, 1),
    sample(1000, 0.01, 0, 0.01, 0.01, 0, 0.01),
    sample(2000, 0.02, 0, 0.02, 0.01, 0, 0.01),
    sample(3000, 0.03, 0, 0.03, 0.01, 0, 0.01),
    sample(4000, 0.04, 0, 0.04, 0.01, 0, 0.01),
    sample(5000, 0.05, 0, 0.05, 0.01, 0, 0.01),
    sample(6001, 0.06, 0, 0.06, 0.01, 0, 0.01),
    sample(7000, 100, 0, 0.06, 1, 0, 1),
  ];
  const logs = [{ kind: "error", category: "LogShaderCompilers", text: "Shader compile failed: missing include" }];
  return { samples, logs };
}

async function savedReceipts(dataDir: string, project: string): Promise<BugReceipt[]> {
  const base = join(dataDir, "playtest-receipts", project);
  const out: BugReceipt[] = [];
  for (const date of await readdir(base).catch(() => [] as string[])) {
    for (const file of await readdir(join(base, date)).catch(() => [] as string[])) {
      if (file.endsWith(".json")) out.push(JSON.parse(await readFile(join(base, date, file), "utf-8")) as BugReceipt);
    }
  }
  return out;
}

describe("playtest_receipts", () => {
  it("has the expected definition", () => {
    const tool = playtestReceiptTools("data")[0]!;
    assert.equal(tool.spec.name, "playtest_receipts");
    assert.match(tool.spec.description, /Hebrew/);
    assert.deepEqual(tool.spec.inputSchema.required, ["engine", "project", "scene", "samples", "logs"]);
    assert.deepEqual(tool.spec.inputSchema.properties.engine.enum, ["unity", "unreal"]);
  });

  it("turns a run into one saved receipt per anomaly", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kesher-playtest-tool-"));
    const tool = playtestReceiptTools(dataDir)[0]!;
    const { samples, logs } = badRun();
    const out = await tool.run({ engine: "unity", project: "Demo", scene: "Main", samples, logs }, ctx);
    assert.match(out.output, /STUCK|CLIP|SHADER_ERROR|השחקן נתקע|מעבר דרך קיר|שגיאת shader/);
    const receipts = await savedReceipts(dataDir, "Demo");
    assert.deepEqual(
      receipts.map((r) => r.anomaly_type).sort(),
      ["CLIP", "SHADER_ERROR", "STUCK"],
    );
    for (const r of receipts) {
      assert.equal(r.engine, "unity");
      assert.equal(r.project, "Demo");
      assert.equal(r.scene_or_level, "Main");
      assert.ok(r.receipt_id);
    }
  });

  it("saves nothing for an empty run", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kesher-playtest-tool-"));
    const tool = playtestReceiptTools(dataDir)[0]!;
    const out = await tool.run(
      {
        engine: "unreal",
        project: "Demo",
        scene: "Main",
        samples: [sample(0, 0, 0, 0, 1, 0, 1), sample(1000, 1, 0, 1, 1, 0, 1)],
        logs: [],
      },
      ctx,
    );
    assert.match(out.output, /No anomalies/);
    assert.deepEqual(await savedReceipts(dataDir, "Demo"), []);
  });

  it("refuses bad input", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kesher-playtest-tool-"));
    const tool = playtestReceiptTools(dataDir)[0]!;
    const base = { engine: "unity", project: "Demo", scene: "Main", samples: [], logs: [] };
    await assert.rejects(tool.run({ ...base, engine: "godot" }, ctx), /engine/);
    await assert.rejects(tool.run({ ...base, project: "" }, ctx), /project/);
    await assert.rejects(tool.run({ ...base, samples: [{ t_ms: 0 }] }, ctx), /position/);
    await assert.rejects(tool.run({ ...base, logs: [{ kind: "info", category: "X", text: "hi" }] }, ctx), /kind/);
    await assert.rejects(tool.run({ ...base, config: { clipSpeed: "fast" } }, ctx), /clipSpeed/);
  });
});
