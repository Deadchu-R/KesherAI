/**
 * Tests for playtest-tool.ts: a made-up run makes STUCK and CLIP receipts that are saved under a temp data folder.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findReceiptFiles, loadReceipt } from "./playtest-receipt.js";
import { parseSamples, playtestTools } from "./playtest-tool.js";

/** Hand-made run: walks, stands still for 6 s (STUCK), then jumps 200 m in 100 ms (CLIP). */
const samples = [
  { t_ms: 0, position: { x: 0, y: 0, z: 0 }, velocity: { x: 1, y: 0, z: 0 } },
  { t_ms: 1000, position: { x: 1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
  { t_ms: 3000, position: { x: 1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
  { t_ms: 5000, position: { x: 1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
  { t_ms: 7000, position: { x: 1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
  { t_ms: 7100, position: { x: 201, y: 0, z: 0 }, velocity: { x: 1, y: 0, z: 0 } },
  { t_ms: 8000, position: { x: 202, y: 0, z: 0 }, velocity: { x: 1, y: 0, z: 0 } },
];
const logs = [
  { kind: "warning", category: "LogPhysics", text: "Overlap with wall mesh" },
  { kind: "log", category: "LogTemp", text: "Player teleported" },
];

describe("playtest_receipts tool", () => {
  it("saves STUCK and CLIP receipts from arrays", async () => {
    const data = await mkdtemp(join(tmpdir(), "kesher-playtest-"));
    try {
      const tool = playtestTools({ dataDir: data, workDir: () => data })[0]!;
      const out = await tool.run({ project: "Demo", scene: "Level1", engine: "unreal", samples, logs }, {} as never);
      assert.match(out.output, /Player stuck/);
      assert.match(out.output, /Clipped through geometry/);
      const files = await findReceiptFiles(data, "Demo");
      assert.equal(files.length, 2);
      const kinds: string[] = [];
      for (const f of files) {
        const id = f.split(/[\\/]/).pop()!.replace(".json", "");
        kinds.push((await loadReceipt(data, "Demo", id))!.anomaly_type);
      }
      assert.deepEqual(kinds.sort(), ["CLIP", "STUCK"]);
    } finally {
      await rm(data, { recursive: true, force: true });
    }
  });

  it("reads the run from a JSON file inside the folder, and refuses paths outside", async () => {
    const data = await mkdtemp(join(tmpdir(), "kesher-playtest-"));
    try {
      await writeFile(join(data, "run.json"), JSON.stringify({ samples, logs }));
      const tool = playtestTools({ dataDir: join(data, "d"), workDir: () => data })[0]!;
      const ok = await tool.run({ project: "Demo", run_file: "run.json" }, {} as never);
      assert.match(ok.output, /2 receipt/);
      const bad = await tool.run({ project: "Demo", run_file: "../x.json" }, {} as never);
      assert.match(bad.output, /^Error/);
    } finally {
      await rm(data, { recursive: true, force: true });
    }
  });

  it("reports a clean run and drops bad samples", async () => {
    assert.equal(parseSamples([{ t_ms: "x" }, { t_ms: 1, position: { x: 0, y: 0, z: 0 } }]).length, 1);
    const data = await mkdtemp(join(tmpdir(), "kesher-playtest-"));
    try {
      const tool = playtestTools({ dataDir: data, workDir: () => data })[0]!;
      const out = await tool.run({ project: "Demo", samples: [], logs: [] }, {} as never);
      assert.match(out.output, /No anomalies/);
    } finally {
      await rm(data, { recursive: true, force: true });
    }
  });
});
