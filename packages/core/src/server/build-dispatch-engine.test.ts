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
