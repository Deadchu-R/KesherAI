/**
 * Tests for playtest-tool.ts with a made-up run.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PositionSample } from "./playtest-receipt.js";
import { findReceiptFiles, loadReceipt } from "./playtest-receipt.js";
import { runPlaytestReceipts } from "./playtest-tool.js";

function s(t_ms: number, y: number, fps = 60): PositionSample {
  return { t_ms, position: { x: t_ms / 1000, y, z: 0 }, velocity: { x: 1, y: 0, z: 0 }, fps };
}

const run = {
  samples: [s(0, 0), s(1000, 0), s(2000, -150), s(3000, -200)],
  logs: [{ kind: "error" as const, category: "LogShaderCompilers", text: "Shader failed" }],
};

describe("runPlaytestReceipts", () => {
  it("saves a receipt per anomaly and returns the card text", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
    const res = await runPlaytestReceipts(
      { engine: "unity", project: "Demo", scene: "Main", run, screenshot: { path: "shots/a.png", size: 10 } },
      { dataDir, chatDir: dataDir },
    );
    const kinds = res.receipts.map((r) => r.anomaly_type).sort();
    assert.deepEqual(kinds, ["FALL_THROUGH", "SHADER_ERROR"]);
    assert.equal((await findReceiptFiles(dataDir, "Demo")).length, 2);
    assert.ok(await loadReceipt(dataDir, "Demo", res.receipts[0]!.receipt_id));
    assert.match(res.output, /Fell through the floor/);
    assert.equal(res.cards?.length, 2);
  });

  it("reads a run file inside the chat folder and refuses one outside", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
    const deps = { dataDir, chatDir: join(dataDir, "chat"), readText: async () => JSON.stringify(run) };
    const res = await runPlaytestReceipts({ engine: "unreal", project: "Demo", scene: "L1", runFile: "run.json" }, deps);
    assert.equal(res.receipts.length, 2);
    await assert.rejects(runPlaytestReceipts({ engine: "unreal", project: "Demo", scene: "L1", runFile: "../x.json" }, deps), /inside the chat folder/);
  });

  it("saves nothing for a clean run", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
    const res = await runPlaytestReceipts(
      { engine: "unity", project: "Demo", scene: "Main", run: { samples: [s(0, 0), s(1000, 0)], logs: [] } },
      { dataDir, chatDir: dataDir },
    );
    assert.equal(res.receipts.length, 0);
    assert.deepEqual(await findReceiptFiles(dataDir, "Demo"), []);
  });
});
