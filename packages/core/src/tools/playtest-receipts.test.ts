/**
 * Tests for the playtest_receipts chat tool.
 */
import { strict as assert } from "node:assert";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { playtestReceiptsTool } from "./playtest-receipts.js";

const ctx = {} as never;
const run = (t: ReturnType<typeof playtestReceiptsTool>, input: Record<string, unknown>) => t.run(input, ctx);

describe("playtest_receipts tool", () => {
  it("is listed with its name and returns receipts for a made-up run (saved in the data folder)", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kesher-pt-"));
    try {
      const tool = playtestReceiptsTool({ dataDir, projectDir: () => undefined });
      assert.equal(tool.spec.name, "playtest_receipts");
      const out = await run(tool, {
        samples: [
          { t_ms: 0, position: { x: 0, y: 0, z: 0 }, velocity: { x: 1, y: 0, z: 0 }, fps: 60 },
          { t_ms: 1500, position: { x: 2, y: -120, z: 4 }, velocity: { x: 0, y: -10, z: 0 }, fps: 45 },
        ],
        logs: [{ kind: "warning", category: "LogPhysics", text: "fell out of world" }],
        project: "Demo",
        scene: "Main",
      });
      assert.ok(out.output.length > 0);
      assert.ok((await readdir(join(dataDir, "playtest-receipts", "Demo"))).length >= 1);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("refuses a screenshot path outside the project", async () => {
    const tool = playtestReceiptsTool({ dataDir: tmpdir(), projectDir: () => join(tmpdir(), "proj") });
    await assert.rejects(run(tool, { samples: [], screenshot: { path: join(tmpdir(), "other.png"), size: 1 } }), /inside the project/);
    await assert.rejects(run(tool, { samples: [], screenshot: { path: "../x.png", size: 1 } }), /inside the project/);
  });
});
