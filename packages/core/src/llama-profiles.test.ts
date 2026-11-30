/**
 * The two llama-server profiles: their ports and flags are the ones KesherAI provisions (the acceptance of
 * provision-llama-cpp-dual-serve), their health is read from `/health`, and the graphics memory comes from
 * `nvidia-smi`. The starting of a real server is checked by hand, not here: it needs the card and a model.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CPU_GATE_PROFILE,
  GPU_PROFILE,
  LLAMA_PROFILES,
  healthStatus,
  nvidiaVram,
  profileArgs,
  profileStatuses,
} from "./llama-profiles.js";

test("the profiles are the provisioned ones", () => {
  assert.equal(GPU_PROFILE.port, 8080);
  assert.deepEqual([...GPU_PROFILE.args], ["--flash-attn", "-ngl", "99", "--cache-type-k", "q8_0", "--cache-type-v", "q8_0"]);
  assert.equal(CPU_GATE_PROFILE.port, 8081);
  assert.deepEqual([...CPU_GATE_PROFILE.args], ["-ngl", "0", "-t", "12"]);
  assert.deepEqual(LLAMA_PROFILES.map((p) => p.id), ["gpu", "cpu-gate"]);
});

test("a profile's arguments hold its model, host, port and flags", () => {
  const args = profileArgs(GPU_PROFILE, "C:/models/qwen.gguf");
  assert.deepEqual(args.slice(0, 6), ["-m", "C:/models/qwen.gguf", "--host", "127.0.0.1", "--port", "8080"]);
  assert.deepEqual(args.slice(6), [...GPU_PROFILE.args]);
  assert.ok(profileArgs(CPU_GATE_PROFILE, "small.gguf").includes("8081"));
});

test("a port with nothing on it answers health 0", async () => {
  assert.equal(await healthStatus(1, 500), 0);
});

test("both statuses are asked at once", async () => {
  const statuses = await profileStatuses();
  assert.deepEqual(statuses.map((s) => s.port), [8080, 8081]);
  assert.ok(
    statuses.every((s) => s.health === 0 || s.health === 200),
    "a health answer is either 200 or (nothing there) 0",
  );
});

test("the graphics memory comes from nvidia-smi's own lines", async () => {
  const reading = await nvidiaVram(async () => "1767 MiB, 24576 MiB\n");
  assert.deepEqual(reading, { usedMiB: 1767, totalMiB: 24576 });
  assert.equal(await nvidiaVram(async () => ""), undefined);
  assert.equal(await nvidiaVram(async () => "No devices were found"), undefined);
  assert.equal(
    await nvidiaVram(async () => {
      throw new Error("nvidia-smi not found");
    }),
    undefined,
    "a computer without the tool is not an error",
  );
});
