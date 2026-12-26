import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import type { ChildProcess } from "node:child_process";
import { LlamaEngine } from "./llamacpp.js";

// The replay test that comes before a port of /api/models/fit (docs/KESHERD.md, K62): the TypeScript route's
// llama-fit-params runs against a fake program, and what it was started with (argv, env) and what it answered are
// pinned. No real llama program or model is started; the program is a hand-made stand-in behind `LlamaEngine.host`.

const STDERR = `0.00.512.000 I print_info: n_layer               = 64
0.01.561.041 I common_params_fit_impl:   - CUDA0 (NVIDIA GeForce RTX 3090): 60 layers,  16727 MiB used,   1237 MiB free
0.01.561.047 I common_fit_params: successfully fit params to free device memory
0.01.600.000 I something else that is not kept
`;

interface Call {
  binary: string;
  args: string[];
  env: Record<string, string>;
}

/** A program that prints `out` and `err`, then ends; every start is recorded. */
function fakeProgram(calls: Call[], answer: (args: string[]) => { out: string; err: string }): NonNullable<typeof LlamaEngine.host> {
  return async (binary, args, env) => {
    calls.push({ binary, args: [...args], env: { ...env } });
    const proc = new EventEmitter() as ChildProcess;
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    Object.assign(proc, { stdout, stderr, kill: () => true });
    const { out, err } = answer(args);
    setImmediate(() => {
      stderr.end(err);
      stdout.end(out);
      setImmediate(() => proc.emit("close", 0));
    });
    return proc;
  };
}

test("fitPreview replays against a fake llama-fit-params: the same argv, the plan, the host line", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-fit-replay-"));
  const before = LlamaEngine.host;
  t.after(async () => {
    LlamaEngine.host = before;
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  });
  // Only the files' names matter: they are looked at, never started.
  const binary = join(dir, "llama-server.exe");
  await writeFile(binary, "");
  await writeFile(join(dir, "llama-fit-params.exe"), "");
  const calls: Call[] = [];
  LlamaEngine.host = fakeProgram(calls, (args) => (args.includes("--fit-print") ? { out: "CUDA0 20480 1024 512\nHost 5000 0 120\n", err: "" } : { out: "-c 49152 -ngl 60\n", err: STDERR }));

  const engine = new LlamaEngine({ dir, binaryPath: binary, version: "b12110", port: 8080, args: [] });
  const model = join(dir, "model.gguf");
  const plan = await engine.fitPreview(model);

  assert.equal(calls.length, 2, "one planning run, one --fit-print run");
  assert.equal(calls[0]!.binary, join(dir, "llama-fit-params.exe"));
  assert.deepEqual(calls[0]!.args.slice(0, 4), ["-lv", "5", "-m", model]);
  assert.ok(!calls[0]!.args.includes("--fit-print"), "the first run only plans");
  assert.ok(!calls[0]!.args.includes("--checkpoint-min-step") && !calls[0]!.args.includes("-cms"), "a server-only setting is left out");
  assert.deepEqual(calls[1]!.args.slice(-2), ["--fit-print", "on"]);
  assert.deepEqual(calls[1]!.args.slice(0, 2), ["-m", model]);
  assert.ok(calls[1]!.args.includes("-c") && calls[1]!.args.includes("49152"), "the second run gets the plan's own arguments");
  assert.equal(plan.ok, true);
  assert.equal(plan.context, 49152);
  assert.equal(plan.gpuLayers, 60);
  assert.deepEqual(plan.devices, [{ name: "NVIDIA GeForce RTX 3090 (CUDA0)", layers: 60, usedMiB: 16727, freeMiB: 1237 }]);
  assert.equal(plan.hostMiB, 5120);
});

test("fitPreview: no engine, an old build and a missing fit tool each answer with their own message", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-fit-replay-"));
  t.after(() => rm(dir, { recursive: true, force: true }).catch(() => undefined));
  const binary = join(dir, "llama-server.exe");
  await assert.rejects(new LlamaEngine({ dir, port: 1, args: [] }).fitPreview("m.gguf"), /not installed/);
  await writeFile(binary, "");
  await assert.rejects(new LlamaEngine({ dir, binaryPath: binary, version: "b7000", port: 1, args: [] }).fitPreview("m.gguf"), /cannot plan the memory/);
  await assert.rejects(new LlamaEngine({ dir, binaryPath: binary, version: "b12110", port: 1, args: [] }).fitPreview("m.gguf"), /no llama-fit-params/);
});
