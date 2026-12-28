/**
 * Tests for playtest-tool.ts: a fake position stream and log through the chat tool.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { mkdtemp, mkdir, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PositionSample } from "./playtest-receipt.js";
import { parseLogLine, runPlaytestTool } from "./playtest-tool.js";

function s(t_ms: number, x: number, y: number, z: number): PositionSample {
  return { t_ms, position: { x, y, z }, velocity: { x: 1, y: 0, z: 0 } };
}

/** Walks, jumps 200 m in 100 ms (clip), then drops below -100 (fall-through). */
const STREAM: PositionSample[] = [s(0, 0, 0, 0), s(1000, 1, 0, 0), s(1100, 201, 0, 0), s(1200, 201, -150, 0)];

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "playtest-tool-"));
  const folder = join(root, "chat");
  const dataDir = join(root, "data");
  await mkdir(folder, { recursive: true });
  return { root, folder, dataDir };
}

describe("playtest tool", () => {
  it("parses log lines", () => {
    assert.deepEqual(parseLogLine("error LogShaderCompilers: bad shader"), { kind: "error", category: "LogShaderCompilers", text: "bad shader" });
    assert.equal(parseLogLine("just text").kind, "log");
  });

  it("saves three receipts for a fall-through, a clip and a shader error", async () => {
    const { folder, dataDir } = await setup();
    await writeFile(join(folder, "stream.json"), JSON.stringify(STREAM));
    await writeFile(join(folder, "run.log"), "log LogTemp: hello\nerror LogShaderCompilers: cannot compile Lit.shader\n");
    const r = await runPlaytestTool({ project: "Demo", scene: "L1", samples_file: "stream.json", log_file: "run.log" }, { folder, dataDir });
    assert.equal(r.isError, undefined);
    assert.equal(r.receipts.length, 3);
    assert.deepEqual(r.receipts.map((x) => x.anomaly_type).sort(), ["CLIP", "FALL_THROUGH", "SHADER_ERROR"]);
    assert.equal(r.files.length, 3);
    const dates = await readdir(join(dataDir, "playtest-receipts", "Demo"));
    assert.equal(dates.length, 1);
    assert.equal((await readdir(join(dataDir, "playtest-receipts", "Demo", dates[0]!))).length, 3);
    assert.match(r.output, /Fell through the floor/);
    assert.match(r.output, /Clipped through geometry/);
    assert.match(r.output, /Shader error/);
  });

  it("works with lines given in the call", async () => {
    const { folder, dataDir } = await setup();
    const r = await runPlaytestTool({ project: "Demo", samples: STREAM, log_lines: ["error LogShaderCompilers: x"] }, { folder, dataDir });
    assert.equal(r.receipts.length, 3);
  });

  it("refuses a path outside the chat's folder", async () => {
    const { root, folder, dataDir } = await setup();
    await writeFile(join(root, "outside.json"), JSON.stringify(STREAM));
    for (const name of ["../outside.json", join(root, "outside.json")]) {
      const r = await runPlaytestTool({ project: "Demo", samples_file: name }, { folder, dataDir });
      assert.equal(r.isError, true);
      assert.match(r.output, /outside the chat's folder/);
      assert.equal(r.files.length, 0);
    }
  });
});
