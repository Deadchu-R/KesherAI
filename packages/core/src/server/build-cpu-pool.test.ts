import { test } from "node:test";
import assert from "node:assert/strict";
import { hasRouterMode, plainCcdRange, presetCheckLine, presetIni, roleArgs } from "./build-cpu-pool.js";

test("router mode only on builds that have it", () => {
  assert.equal(hasRouterMode("b12110"), true);
  assert.equal(hasRouterMode("b6500"), false);
  assert.equal(hasRouterMode(undefined), false);
});

test("the plain CCD of a two-CCD X3D is the upper half; one-CCD and other chips are not pinned", () => {
  assert.equal(plainCcdRange("AMD Ryzen 9 9950X3D 16-Core Processor", 16, 32), "16-31");
  assert.equal(plainCcdRange("AMD Ryzen 7 9800X3D 8-Core Processor", 8, 16), undefined);
  assert.equal(plainCcdRange("Intel(R) Core(TM) i9-14900K", 24, 32), undefined);
});

test("every role runs on the CPU at low priority; embeddings get their batch flags", () => {
  const args = roleArgs("embeddings", { file: "/m/e.gguf", ramMb: 700, embeddings: true }, 7, "16-31");
  assert.deepEqual(args.slice(0, 6), [["n-gpu-layers", "0"], ["threads", "7"], ["ctx-size", "8192"], ["parallel", "1"], ["cache-ram", "0"], ["prio", "-1"]]);
  assert.ok(args.some(([k]) => k === "embeddings"));
  assert.ok(args.some(([k, v]) => k === "cpu-range" && v === "16-31"));
});

test("the router's preset has one section per role, named after it", () => {
  const ini = presetIni([
    { role: "watchdog", spec: { file: "/m/Qwen3.5-2B-Q4_K_M.gguf", ramMb: 1500 }, threads: 7 },
    { role: "translator", spec: { file: "/m/translategemma-4b.gguf", ramMb: 3000 }, threads: 7 },
  ]);
  assert.match(ini, /\[watchdog\]\nmodel = \/m\/Qwen3\.5-2B-Q4_K_M\.gguf\nn-gpu-layers = 0\nthreads = 7/);
  assert.match(ini, /\[translator\]/);
  assert.doesNotMatch(ini, /embeddings = true/);
  // One slot and no host-RAM prompt cache in every section: llama.cpp's defaults (4 slots, 8 GB cache) made a 1.8 GB
  // model hold 7.3 GB on the PC (7.12).
  assert.equal(ini.match(/^parallel = 1$/gm)?.length, 2);
  assert.equal(ini.match(/^cache-ram = 0$/gm)?.length, 2);
});

test("the router check line says which preset roles are listed, their status and whether their arguments match", () => {
  const entries = [
    { role: "gate" as const, spec: { file: "/m/small-2b.gguf", ramMb: 1 }, threads: 4 },
    { role: "chat" as const, spec: { file: "C:\\m\\chat.gguf", ramMb: 1 }, threads: 6 },
    { role: "watchdog" as const, spec: { file: "/m/w.gguf", ramMb: 1 }, threads: 2 },
  ];
  const list = {
    data: [
      { id: "gate", status: { value: "unloaded", args: ["llama-server", "-m", "/m/small-2b.gguf", "--threads", "4", "--ctx-size", "8192"] } },
      { id: "chat", status: { value: "loaded", failed: true, args: ["llama-server", "-m", "C:\\m\\chat.gguf", "--threads=8", "-c", "8192"] } },
    ],
  };
  const line = presetCheckLine(list, entries);
  // Model keys and statuses only, never a path: the log is enough to see that the router really started.
  assert.equal(line, "CPU pool: router started with 2/3 preset models (gate ok [unloaded]; chat differs: threads 8≠6 [loaded failed]; watchdog missing).");
  assert.doesNotMatch(line, /gguf|\/m\/|[A-Z]:\\/);
  assert.match(presetCheckLine({ data: [{ id: "gate", status: {} }] }, entries.slice(0, 1)), /1\/1 .*gate listed \(no args shown\) \[no status\]/);
  assert.match(presetCheckLine("not json", entries.slice(0, 1)), /0\/1 .*gate missing/);
});
