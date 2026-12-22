import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildGpuTelemetry,
  classifyDriverMode,
  gpuTelemetryWarnings,
  parseNvidiaSmiCsv,
  type GpuTelemetry,
} from "./gpu-telemetry.js";

const SAMPLE =
  "NVIDIA GeForce RTX 5090, 32607, 12000, 576.28\n" +
  "NVIDIA GeForce RTX 4070, 12288, 900, 551.23\n";

describe("parseNvidiaSmiCsv", () => {
  it("parses name, total and free VRAM in MiB into bytes", () => {
    const gpus = parseNvidiaSmiCsv(SAMPLE);
    assert.equal(gpus.length, 2);
    assert.equal(gpus[0].name, "NVIDIA GeForce RTX 5090");
    assert.equal(gpus[0].vramTotalBytes, 32607 * 1024 * 1024);
    assert.equal(gpus[0].vramFreeBytes, 12000 * 1024 * 1024);
    assert.equal(gpus[0].driverVersion, "576.28");
    assert.equal(gpus[0].driverMode, "unknown");
    assert.equal(gpus[0].unavailable, false);
  });

  it("computes headroom as free/total", () => {
    const [gpu] = parseNvidiaSmiCsv(SAMPLE);
    assert.ok(Math.abs(gpu.headroom! - 12000 / 32607) < 1e-9);
  });

  it("skips blank lines and tolerates [N/A] fields", () => {
    const gpus = parseNvidiaSmiCsv("\n  \nGPU X, [N/A], [N/A], [N/A]\n");
    assert.equal(gpus.length, 1);
    assert.equal(gpus[0].name, "GPU X");
    assert.equal(gpus[0].vramTotalBytes, undefined);
    assert.equal(gpus[0].headroom, undefined);
    assert.equal(gpus[0].driverVersion, undefined);
  });

  it("returns an empty array for empty output", () => {
    assert.deepEqual(parseNvidiaSmiCsv(""), []);
    assert.deepEqual(parseNvidiaSmiCsv("   \n\n"), []);
  });
});

describe("classifyDriverMode", () => {
  it("reports test-signed when test signing is on", () => {
    assert.equal(classifyDriverMode({ testSigned: true }), "test-signed");
    assert.equal(
      classifyDriverMode({ testSigned: true, whqlSigned: true }),
      "test-signed",
    );
  });

  it("reports whql when signed and not test-signed", () => {
    assert.equal(classifyDriverMode({ whqlSigned: true }), "whql");
  });

  it("reports unknown when nothing is known", () => {
    assert.equal(classifyDriverMode({}), "unknown");
    assert.equal(classifyDriverMode({ testSigned: false, whqlSigned: false }), "unknown");
  });
});

describe("gpuTelemetryWarnings", () => {
  const base: GpuTelemetry = {
    name: "Test GPU",
    vramTotalBytes: 100 * 1024 * 1024,
    vramFreeBytes: 50 * 1024 * 1024,
    headroom: 0.5,
    driverMode: "whql",
    unavailable: false,
  };

  it("warns on low headroom below the threshold", () => {
    const warnings = gpuTelemetryWarnings([{ ...base, headroom: 0.05 }]);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].kind, "low-headroom");
    assert.equal(warnings[0].severity, "warn");
    assert.match(warnings[0].message, /Test GPU/);
  });

  it("does not warn when headroom is healthy", () => {
    assert.deepEqual(gpuTelemetryWarnings([base]), []);
  });

  it("reports test-signed drivers as informational", () => {
    const warnings = gpuTelemetryWarnings([{ ...base, driverMode: "test-signed" }]);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].kind, "test-signed");
    assert.equal(warnings[0].severity, "info");
  });

  it("reports unavailable when no GPUs were read", () => {
    const warnings = gpuTelemetryWarnings([]);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].kind, "unavailable");
    assert.equal(warnings[0].severity, "info");
  });

  it("respects a custom threshold", () => {
    const gpu = { ...base, headroom: 0.2 };
    assert.deepEqual(gpuTelemetryWarnings([gpu]), []);
    assert.equal(gpuTelemetryWarnings([gpu], { lowHeadroomFraction: 0.25 }).length, 1);
  });
});

describe("buildGpuTelemetry", () => {
  it("applies the driver mode to every parsed GPU without mutating input", () => {
    const parsed = parseNvidiaSmiCsv(SAMPLE);
    const merged = buildGpuTelemetry(parsed, { testSigned: true });
    assert.equal(merged[0].driverMode, "test-signed");
    assert.equal(merged[1].driverMode, "test-signed");
    assert.equal(parsed[0].driverMode, "unknown");
  });
});
