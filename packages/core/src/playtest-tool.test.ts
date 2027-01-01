/**
 * Tests for playtest-tool.ts: one receipt per detector kind, none for a clean run.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import type { PositionSample } from "./playtest-receipt.js";
import { analyzePlaytestRun, playtestDetectTool, type FrameTime, type PlaytestToolInput } from "./playtest-tool.js";

const base = { engine: "unity" as const, project: "Demo", scene_or_level: "Main" };

function moving(t_ms: number, x: number, y = 1): PositionSample {
  return { t_ms, position: { x, y, z: 0 }, velocity: { x: 5, y: 0, z: 0 } };
}

describe("playtest-tool", () => {
  it("makes one receipt per detector kind with the right severity", () => {
    const samples: PositionSample[] = [];
    for (let i = 0; i < 3; i++) samples.push(moving(i * 1000, i * 5));
    // Stand still for 6 s (STUCK).
    for (let i = 3; i <= 9; i++) samples.push({ t_ms: i * 1000, position: { x: 10, y: 1, z: 0 }, velocity: { x: 0, y: 0, z: 0 } });
    // Jump 200 m in one second (CLIP), then fall through the floor.
    samples.push(moving(10_000, 210));
    samples.push(moving(11_000, 215, -500));
    const frame_times: FrameTime[] = [];
    for (let i = 0; i < 12; i++) frame_times.push({ t_ms: i * 1000, frame_ms: i >= 4 && i <= 9 ? 200 : 16 });
    const input: PlaytestToolInput = {
      ...base,
      samples,
      frame_times,
      inputs: [{ t_ms: 3000, device: "keyboard", key: "W", action: "press" }],
      shader_log: ["Shader error in 'Lit': failed to compile", "Shader warning: unused"],
    };
    const res = analyzePlaytestRun(input);
    const by = Object.fromEntries(res.receipts.map((r) => [r.anomaly_type, r.severity]));
    assert.deepEqual(by, { STUCK: "critical", FALL_THROUGH: "critical", CLIP: "high", SHADER_ERROR: "medium", FPS_DROP: "low" });
    assert.equal(res.receipts.length, 5);
    assert.equal(res.summary.anomalies_count, 5);
    assert.equal(res.summary.has_critical, true);
    assert.deepEqual(res.summary.receipt_ids, res.receipts.map((r) => r.receipt_id));
  });

  it("makes no receipts for a clean run", async () => {
    const samples = Array.from({ length: 10 }, (_, i) => moving(i * 1000, i * 5));
    const frame_times = samples.map((s) => ({ t_ms: s.t_ms, frame_ms: 16 }));
    const res = await playtestDetectTool.handler({ ...base, samples, frame_times, shader_log: ["Shader compiled ok"] });
    assert.equal(res.receipts.length, 0);
    assert.equal(res.summary.anomalies_count, 0);
    assert.equal(res.summary.has_critical, false);
  });

  it("has a tool shape", () => {
    assert.equal(playtestDetectTool.name, "playtest_detect");
    assert.ok(playtestDetectTool.description.length > 0);
    assert.ok((playtestDetectTool.inputSchema as { required: string[] }).required.includes("samples"));
  });
});
