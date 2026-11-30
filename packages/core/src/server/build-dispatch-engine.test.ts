import { test } from "node:test";
import assert from "node:assert/strict";
import type { KesherConfig } from "../config.js";
import type { LlamaEngine } from "../llamacpp.js";
import { buildDispatchEngine } from "./build-dispatch-engine.js";

test("two questions for different models at once leave one engine running (the first is stopped)", async () => {
  const made: Array<{ file?: string; stopped: boolean }> = [];
  const engine = buildDispatchEngine({
    dir: "/engines",
    config: { engines: {} } as unknown as KesherConfig,
    binary: () => "/engines/llama-server",
    resolve: async (name) => `/models/${name}`,
    log: () => undefined,
    // Each engine takes a moment to make (the free port), so the two questions overlap.
    make: async () => {
      await new Promise((r) => setTimeout(r, 20));
      const e = { file: undefined as string | undefined, stopped: false };
      made.push(e);
      return {
        load: async (file: string) => void (e.file = file),
        stop: async () => void (e.stopped = true),
        status: () => ({ running: !e.stopped }),
        baseUrl: "http://127.0.0.1:1",
        apiKey: "k",
      } as unknown as LlamaEngine;
    },
  });
  await Promise.all([engine.ask("a.gguf", 2), engine.ask("b.gguf", 2)]);
  assert.equal(made.length, 2);
  assert.deepEqual(made.filter((e) => !e.stopped).map((e) => e.file), ["/models/b.gguf"]);
  // The same model again reuses the running engine.
  await engine.ask("b.gguf", 2);
  assert.equal(made.length, 2);
  await engine.stop();
  assert.ok(made.every((e) => e.stopped));
});

test("the same file as a CPU pool role: questions go through the pool's copy, no own engine", async () => {
  let made = 0;
  const calls: string[] = [];
  let poolOn = true;
  const engine = buildDispatchEngine({
    dir: "/engines",
    config: { engines: {} } as unknown as KesherConfig,
    binary: () => "/engines/llama-server",
    resolve: async (name) => `/models/${name}`,
    log: () => undefined,
    make: async () => {
      made++;
      return { load: async () => undefined, stop: async () => undefined, status: () => ({ running: true }), baseUrl: "http://127.0.0.1:1", apiKey: "k" } as unknown as LlamaEngine;
    },
    shared: () => (poolOn ? {
      roleFor: async (file) => (file === "/models/router-2b.gguf" ? "watchdog" : undefined),
      complete: async (role, messages, o) => (calls.push(`${role}:${messages[1]!.content}:${typeof o.schema}`), '{"pick":"local"}'),
    } : undefined),
  });
  const ask = await engine.ask("router-2b.gguf", 4);
  assert.equal(await ask!("sys", "which?", { type: "object" }, new AbortController().signal), '{"pick":"local"}');
  assert.deepEqual(calls, ["watchdog:which?:object"]);
  assert.equal(engine.sharedRole(), "watchdog");
  assert.equal(made, 0, "no second copy of the 2B");
  // Another file (or the pool off) still gets its own CPU-only instance.
  await engine.ask("other.gguf", 4);
  assert.equal(made, 1);
  assert.equal(engine.sharedRole(), undefined);
  poolOn = false;
  await engine.ask("router-2b.gguf", 4);
  assert.equal(made, 2);
  await engine.stop();
});
