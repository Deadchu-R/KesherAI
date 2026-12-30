/**
 * Tests for playtest-tool.ts: the `playtest_receipts` chat tool over a made-up run.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { playtestTools } from "./playtest-tool.js";
import { findReceiptFiles } from "./playtest-receipt.js";

async function run(input: Record<string, unknown>) {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-playtest-tool-"));
  const tool = playtestTools({ dataDir })[0]!;
  const result = await tool.run(input, {} as never);
  return { dataDir, result };
}

describe("playtest_receipts", () => {
  it("saves one receipt for a CLIP and one for a STUCK, and returns their tool outputs", async () => {
    const { dataDir, result } = await run({
      engine: "unity",
      project: "TestGame",
      scene: "Main",
      samples: [
        { t_ms: 0, position: { x: 0, y: 0, z: 0 }, velocity: { x: 1, y: 0, z: 0 }, fps: 60 },
        { t_ms: 1000, position: { x: 1, y: 0, z: 0 }, velocity: { x: 1, y: 0, z: 0 }, fps: 60 },
        // 100 m in 1000 ms = 100 m/s, over the 50 m/s CLIP limit.
        { t_ms: 2000, position: { x: 101, y: 0, z: 0 }, velocity: { x: 1, y: 0, z: 0 }, fps: 60 },
        // Then stuck: velocity below threshold for over 5 s.
        { t_ms: 3000, position: { x: 101, y: 0, z: 0 }, velocity: { x: 0.01, y: 0, z: 0 }, fps: 60 },
        { t_ms: 4000, position: { x: 101, y: 0, z: 0 }, velocity: { x: 0.01, y: 0, z: 0 }, fps: 60 },
        { t_ms: 5000, position: { x: 101, y: 0, z: 0 }, velocity: { x: 0.01, y: 0, z: 0 }, fps: 60 },
        { t_ms: 6000, position: { x: 101, y: 0, z: 0 }, velocity: { x: 0.01, y: 0, z: 0 }, fps: 60 },
        { t_ms: 9001, position: { x: 101, y: 0, z: 0 }, velocity: { x: 0.01, y: 0, z: 0 }, fps: 60 },
      ],
      logs: [],
    });
    assert.equal(result.isError, undefined);
    assert.match(result.output, /2 anomalies/);
    assert.match(result.output, /CLIP|מעבר דרך קיר/);
    assert.match(result.output, /STUCK|השחקן נתקע/);
    const files = await findReceiptFiles(dataDir, "TestGame");
    assert.equal(files.length, 2, "two receipts saved");
    const kinds = new Set<string>();
    for (const f of files) {
      const receipt = JSON.parse(await readFile(join(dataDir, "playtest-receipts", "TestGame", f), "utf-8")) as { anomaly_type: string };
      kinds.add(receipt.anomaly_type);
    }
    assert.deepEqual([...kinds].sort(), ["CLIP", "STUCK"]);
  });

  it("saves no receipts for an empty run", async () => {
    const { dataDir, result } = await run({ engine: "unreal", project: "EmptyGame", scene: "Level", samples: [], logs: [] });
    assert.equal(result.isError, undefined);
    assert.match(result.output, /No anomalies/);
    assert.deepEqual(await findReceiptFiles(dataDir, "EmptyGame"), []);
  });

  it("rejects a bad project name", async () => {
    const { dataDir, result } = await run({ engine: "unity", project: "../evil", scene: "Main", samples: [], logs: [] });
    assert.equal(result.isError, true);
    assert.match(result.output, /Bad project or date name/);
    assert.deepEqual(await findReceiptFiles(dataDir, "../evil"), []);
    assert.deepEqual(await readdir(dataDir), [], "nothing was written");
  });
});
