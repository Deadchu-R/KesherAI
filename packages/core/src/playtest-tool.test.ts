/**
 * Tests for playtest-tool.ts: the `playtest_receipts` chat tool over a made-up run.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolContext } from "@kesher/agent";
import { playtestReceiptsTool } from "./playtest-tool.js";
import { findReceiptFiles, loadReceipt } from "./playtest-receipt.js";

function ctx(workspace: string): ToolContext {
  return { workspace, signal: new AbortController().signal, recordChange: () => undefined };
}

/** A run with a stuck stretch (low velocity for over 5 s) and a clip jump (100 m in 100 ms). */
function runSamples() {
  const samples: Array<Record<string, unknown>> = [];
  for (let i = 0; i <= 6; i++) {
    samples.push({ t_ms: i * 1000, position: { x: i * 0.01, y: 0, z: 0 }, velocity: { x: 0.01, y: 0, z: 0 }, fps: 60 });
  }
  samples.push({ t_ms: 6100, position: { x: 100, y: 0, z: 0 }, velocity: { x: 1, y: 0, z: 0 }, fps: 60 });
  return samples;
}

describe("playtest_receipts", () => {
  it("saves STUCK and CLIP receipts and returns the card text", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kesher-playtest-tool-"));
    const tool = playtestReceiptsTool(dataDir);
    const out = await tool.run({ engine: "unity", project: "DemoGame", scene: "Main", samples: runSamples(), logs: [] }, ctx(dataDir));
    assert.equal(out.isError, undefined);
    assert.match(out.output, /2 receipt\(s\) saved for DemoGame/);
    assert.match(out.output, /השחקן נתקע/);
    assert.match(out.output, /מעבר דרך קיר/);
    const files = await findReceiptFiles(dataDir, "DemoGame");
    assert.equal(files.length, 2, "one receipt file per anomaly");
    const receipts = await Promise.all(files.map((f) => loadReceipt(dataDir, "DemoGame", f.split(/[\\/]/).pop()!.replace(/\.json$/, ""))));
    assert.deepEqual(
      receipts.map((r) => r?.anomaly_type).sort(),
      ["CLIP", "STUCK"],
    );
    assert.ok(receipts.every((r) => r?.project === "DemoGame" && r?.scene_or_level === "Main" && r?.engine === "unity"));
  });

  it("reads a run from a JSON file inside the chat folder", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kesher-playtest-file-"));
    const chatDir = await mkdtemp(join(tmpdir(), "kesher-playtest-chat-"));
    await writeFile(join(chatDir, "run.json"), JSON.stringify({ engine: "unreal", project: "FileGame", scene: "Level1", samples: runSamples(), logs: [] }));
    const out = await playtestReceiptsTool(dataDir).run({ file: "run.json" }, ctx(chatDir));
    assert.equal(out.isError, undefined);
    assert.match(out.output, /2 receipt\(s\) saved for FileGame/);
    assert.equal((await findReceiptFiles(dataDir, "FileGame")).length, 2);
  });

  it("reports no anomalies and saves nothing for a clean run", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kesher-playtest-clean-"));
    const samples = [0, 1000, 2000].map((t_ms, i) => ({ t_ms, position: { x: i, y: 0, z: 0 }, velocity: { x: 1, y: 0, z: 0 }, fps: 60 }));
    const out = await playtestReceiptsTool(dataDir).run({ project: "CleanGame", samples, logs: [] }, ctx(dataDir));
    assert.match(out.output, /No anomalies/);
    assert.deepEqual(await findReceiptFiles(dataDir, "CleanGame"), []);
  });

  it("rejects a run without a project or samples", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kesher-playtest-bad-"));
    const tool = playtestReceiptsTool(dataDir);
    assert.equal((await tool.run({ samples: runSamples() }, ctx(dataDir))).isError, true);
    assert.equal((await tool.run({ project: "DemoGame" }, ctx(dataDir))).isError, true);
    assert.equal((await tool.run({ project: "DemoGame", samples: [{ t_ms: 0 }] }, ctx(dataDir))).isError, true);
  });

  it("keeps the saved receipt JSON readable", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kesher-playtest-json-"));
    await playtestReceiptsTool(dataDir).run({ project: "DemoGame", scene: "Main", samples: runSamples(), logs: [] }, ctx(dataDir));
    const [file] = await findReceiptFiles(dataDir, "DemoGame");
    const parts = file!.split(/[\\/]/);
    const saved = JSON.parse(await readFile(join(dataDir, "playtest-receipts", "DemoGame", parts[0]!, parts[1]!), "utf-8")) as { anomaly_type: string };
    assert.ok(["STUCK", "CLIP"].includes(saved.anomaly_type));
  });
});
