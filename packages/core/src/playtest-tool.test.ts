/**
 * Tests for playtest-tool.ts: a made-up run gives one receipt of each detector kind.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolContext } from "@kesher/agent";
import { findReceiptFiles, loadReceipt } from "./playtest-receipt.js";
import { makePlaytestDetectTool, parseRun, playtestToolGroup } from "./playtest-tool.js";

/** A made-up run: walks, stands still 6 s, slow frames, a jump through a wall, a fall. */
function madeUpRun(): unknown {
  const samples: unknown[] = [];
  let x = 0;
  for (let s = 0; s <= 3; s++) samples.push({ t_ms: s * 1000, position: { x: x++, y: 0, z: 0 }, fps: 60 });
  for (let s = 4; s <= 10; s++) samples.push({ t_ms: s * 1000, position: { x, y: 0, z: 0 }, fps: 60 });
  for (let s = 11; s <= 15; s++) samples.push({ t_ms: s * 1000, position: { x: x++, y: 0, z: 0 }, fps: 8 });
  samples.push({ t_ms: 16_000, position: { x: x + 500, y: 0, z: 0 }, fps: 60 });
  samples.push({ t_ms: 17_000, position: { x: x + 501, y: -200, z: 0 }, fps: 60 });
  return {
    project: "Demo",
    scene: "Level1",
    samples,
    logs: [
      { kind: "log", category: "LogTemp", text: "hello" },
      { kind: "error", category: "LogShaderCompilers", text: "Failed to compile M_Water" },
    ],
  };
}

describe("playtest_detect", () => {
  it("writes one receipt of each kind for a made-up run", async () => {
    const dir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
    const work = join(dir, "chat");
    const data = join(dir, "data");
    await mkdir(work);
    await writeFile(join(work, "run.json"), JSON.stringify(madeUpRun()));
    const tool = makePlaytestDetectTool(data);
    const res = await tool.run({ path: "run.json" }, { workspace: work, signal: new AbortController().signal } as ToolContext);
    const files = await findReceiptFiles(data, "Demo");
    assert.equal(files.length, 5);
    const kinds: string[] = [];
    for (const f of files) {
      const id = f.split(/[\\/]/).pop()!.replace(".json", "");
      kinds.push((await loadReceipt(data, "Demo", id))!.anomaly_type);
    }
    assert.deepEqual(kinds.sort(), ["CLIP", "FALL_THROUGH", "FPS_DROP", "SHADER_ERROR", "STUCK"]);
    assert.match(res.output, /5 receipt/);
  });

  it("finds nothing in a clean run and rejects a bad file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "playtest-tool-"));
    await writeFile(join(dir, "ok.json"), JSON.stringify({ project: "P", samples: [0, 1, 2, 3, 4, 5, 6, 7].map((s) => ({ t_ms: s * 1000, position: { x: s, y: 0, z: 0 }, fps: 60 })) }));
    await writeFile(join(dir, "bad.json"), "{not json");
    const tool = makePlaytestDetectTool(join(dir, "data"));
    const ctx = { workspace: dir, signal: new AbortController().signal } as ToolContext;
    assert.match((await tool.run({ path: "ok.json" }, ctx)).output, /No problems/);
    await assert.rejects(() => tool.run({ path: "bad.json" }, ctx), /not valid JSON/);
    await assert.rejects(() => tool.run({ path: "../x.json" }, ctx));
    assert.throws(() => parseRun({ project: "P", samples: [{ t_ms: 1 }] }), /position/);
  });

  it("hands the tool and its line to the merger", () => {
    const g = playtestToolGroup("x");
    assert.equal(g.tools[0]!.spec.name, "playtest_detect");
    assert.equal(g.notes.length, 1);
  });
});
