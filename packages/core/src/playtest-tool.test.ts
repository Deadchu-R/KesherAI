/**
 * Tests for playtest-tool.ts: converting playtest runs into bug receipts and text.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import type { TestLine } from "./blueprint-test.js";
import type { PositionSample } from "./playtest-receipt.js";
import { playtestRunToReceipts } from "./playtest-tool.js";

function sample(t_ms: number, x: number, y: number, z: number, vx = 1, vy = 0, vz = 0, fps = 60): PositionSample {
  return { t_ms, position: { x, y, z }, velocity: { x: vx, y: vy, z: vz }, fps };
}

describe("playtestRunToReceipts", () => {
  it("returns empty receipts and a short text when no anomalies are found", () => {
    const result = playtestRunToReceipts({
      samples: [sample(0, 0, 0, 0), sample(1000, 1, 0, 0), sample(2000, 2, 0, 0)],
      logs: [{ kind: "log", category: "LogTemp", text: "ok" }],
      project: "Demo",
      scene: "Main",
    });
    assert.deepEqual(result.receipts, []);
    assert.equal(result.cards, undefined);
    assert.ok(result.output.includes("No anomalies found"));
    assert.ok(result.output.includes("Demo / Main"));
    assert.ok(result.output.includes("2.0 s"));
  });

  it("builds a receipt and summary text for a detected FALL_THROUGH anomaly", () => {
    const logs: TestLine[] = [{ kind: "warning", category: "LogPhysics", text: "fell out of world" }];
    const result = playtestRunToReceipts({
      samples: [sample(0, 0, 0, 0), sample(1500, 2, -120, 4, 0, -10, 0, 45)],
      logs,
      engine: "unity",
      project: "Game",
      scene: "Level1",
      agentPhase: "patrol",
    });
    assert.ok(result.receipts.length >= 1);
    const receipt = result.receipts.find((r) => r.anomaly_type === "FALL_THROUGH")!;
    assert.equal(receipt.anomaly_type, "FALL_THROUGH");
    assert.equal(receipt.severity, "critical");
    assert.equal(receipt.engine, "unity");
    assert.equal(receipt.project, "Game");
    assert.equal(receipt.scene_or_level, "Level1");
    assert.equal(receipt.agent_phase, "patrol");
    assert.equal(receipt.total_run_seconds, 1.5);
    assert.equal(receipt.fps_at_detection, 45);
    assert.deepEqual(receipt.player_transform.position, { x: 2, y: -120, z: 4 });
    assert.deepEqual(receipt.engine_log_trace, logs);
    assert.ok(result.output.includes("Fell through the floor"));
    assert.ok(result.output.includes(receipt.receipt_id));
  });

  it("handles log-only SHADER_ERROR when samples array is empty", () => {
    const logs: TestLine[] = [{ kind: "error", category: "LogShaderCompilers", text: "compile failed" }];
    const result = playtestRunToReceipts({ samples: [], logs });
    assert.equal(result.receipts.length, 1);
    const receipt = result.receipts[0]!;
    assert.equal(receipt.anomaly_type, "SHADER_ERROR");
    assert.equal(receipt.engine, "unreal");
    assert.equal(receipt.project, "unknown");
    assert.equal(receipt.scene_or_level, "unknown");
    assert.equal(receipt.total_run_seconds, 0);
    assert.deepEqual(receipt.player_transform.position, { x: 0, y: 0, z: 0 });
    assert.ok(result.output.includes("Shader error"));
  });

  it("combines multiple anomalies and emits screenshot image cards", () => {
    const samples: PositionSample[] = [
      sample(0, 0, 0, 0, 1, 0, 0, 60),
      sample(1000, 1, -150, 0, 0, -5, 0, 30),
    ];
    const logs: TestLine[] = [{ kind: "error", category: "Shader", text: "missing uniform" }];
    const result = playtestRunToReceipts({
      samples,
      logs,
      screenshot: { path: "shots/run1.png", size: 2048 },
      totalSeconds: 10,
      config: { clipSpeed: 1000 },
    });
    assert.equal(result.receipts.length, 2);
    assert.ok(result.receipts.every((r) => r.total_run_seconds === 10));
    assert.ok(result.receipts.every((r) => r.screenshot_path === "shots/run1.png"));
    assert.ok(result.output.includes("2 anomalies found"));
    assert.equal(result.cards?.length, 2);
    assert.equal(result.cards?.[0]?.kind, "image");
    assert.equal(result.cards?.[0]?.path, "shots/run1.png");
  });

  it("omits cards when screenshot is not an image", () => {
    const logs: TestLine[] = [{ kind: "error", category: "Shader", text: "boom" }];
    const result = playtestRunToReceipts({
      samples: [],
      logs,
      screenshot: { path: "shots/run1.txt", size: 12 },
    });
    assert.equal(result.receipts.length, 1);
    assert.equal(result.cards, undefined);
  });
});
