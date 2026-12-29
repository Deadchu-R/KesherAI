/** Tests for the playtest_receipts chat tool. */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findReceiptFiles, type BugReceipt } from "./playtest-receipt.js";
import { playtestTool } from "./playtest-tool.js";

/** A made-up run: standing still for 6 s, then a 200 m jump, plus a shader error line. */
function madeUpRun() {
  const samples = [];
  for (let i = 0; i <= 6; i++) samples.push({ t_ms: i * 1000, position: { x: 1, y: 0, z: 1 }, velocity: { x: 0, y: 0, z: 0 } });
  samples.push({ t_ms: 7000, position: { x: 201, y: 0, z: 1 }, velocity: { x: 5, y: 0, z: 0 } });
  const logs = [{ kind: "error", category: "LogShaderCompilers", text: "Shader compile failed: M_Wall" }];
  return { samples, logs };
}

const ctxFor = (workspace?: string) => ({ workspace }) as unknown as Parameters<ReturnType<typeof playtestTool>["run"]>[1];

describe("playtest_receipts tool", () => {
  it("saves a receipt for each anomaly and returns their text", async () => {
    const dir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
    const tool = playtestTool({ dataDir: dir });
    const r = await tool.run({ ...madeUpRun(), project: "demo", scene: "Level1" }, ctxFor());
    assert.match(r.output, /3 bugs found/);
    assert.match(r.output, /Player stuck/);
    assert.match(r.output, /Clipped through geometry/);
    assert.match(r.output, /Shader error/);
    const files = await findReceiptFiles(dir, "demo");
    assert.equal(files.length, 3);
    const kinds = (await Promise.all(files.map(async (f) => (JSON.parse(await readFile(join(dir, "playtest-receipts", "demo", f), "utf8")) as BugReceipt).anomaly_type))).sort();
    assert.deepEqual(kinds, ["CLIP", "SHADER_ERROR", "STUCK"]);
  });

  it("reads the run from a json file in the chat folder", async () => {
    const dir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
    const ws = await mkdtemp(join(tmpdir(), "playtest-ws-"));
    await writeFile(join(ws, "run.json"), JSON.stringify(madeUpRun()));
    const r = await playtestTool({ dataDir: dir }).run({ file: "run.json", project: "demo" }, ctxFor(ws));
    assert.match(r.output, /3 bugs found/);
  });

  it("says so when nothing is found or the input is empty", async () => {
    const dir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
    const tool = playtestTool({ dataDir: dir });
    const calm = await tool.run({ samples: [{ t_ms: 0, position: { x: 0, y: 0, z: 0 }, velocity: { x: 1, y: 0, z: 0 } }] }, ctxFor());
    assert.match(calm.output, /No bug found/);
    const empty = await tool.run({}, ctxFor());
    assert.match(empty.output, /needs the run/);
  });
});
