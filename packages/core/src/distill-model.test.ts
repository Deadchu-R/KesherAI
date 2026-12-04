import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { distillAsk, type OnDemand } from "./distill-model.js";

const signal = new AbortController().signal;
const req = { system: "s", user: "u", signal };

/** A fake on-demand engine that counts starts and stops. */
function fakeEngine(log: string[]): () => OnDemand {
  return () => ({
    async start(path) {
      log.push(`start ${path.endsWith("small.gguf") ? "small" : path}`);
      return { baseUrl: "http://fake", apiKey: "k" };
    },
    async stop() {
      log.push("stop");
    },
  });
}

test("no file and nothing beside: no model (the output passes unchanged)", async () => {
  const ask = distillAsk({ file: () => undefined, beside: () => undefined, engine: fakeEngine([]), ask: async () => "never" });
  assert.equal(await ask(req), undefined);
});

test("no file chosen: the model beside the main one answers, nothing is loaded", async () => {
  const log: string[] = [];
  const ask = distillAsk({ file: () => undefined, beside: () => ({ baseUrl: "http://beside", apiKey: "k" }), engine: fakeEngine(log), ask: async (e) => `from ${e.baseUrl}` });
  assert.equal(await ask(req), "from http://beside");
  assert.deepEqual(log, []);
});

test("a chosen file is loaded for the call and unloaded right after; overlapping calls share one load", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-distill-"));
  const file = join(dir, "small.gguf");
  await writeFile(file, "gguf");
  const log: string[] = [];
  const ask = distillAsk({ file: () => file, beside: () => undefined, engine: fakeEngine(log), ask: async () => { await new Promise((r) => setTimeout(r, 10)); return "short"; } });
  assert.deepEqual(await Promise.all([ask(req), ask(req)]), ["short", "short"]);
  assert.deepEqual(log, ["start small", "stop"]);
  // A file that is gone (or not a GGUF) is no model.
  const gone = distillAsk({ file: () => join(dir, "missing.gguf"), beside: () => undefined, engine: fakeEngine(log), ask: async () => "x" });
  assert.equal(await gone(req), undefined);
});

test("the engine is unloaded even when the call fails", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-distill-"));
  const file = join(dir, "small.gguf");
  await writeFile(file, "gguf");
  const log: string[] = [];
  const ask = distillAsk({ file: () => file, beside: () => undefined, engine: fakeEngine(log), ask: async () => { throw new Error("boom"); } });
  await assert.rejects(ask(req), /boom/);
  assert.deepEqual(log, ["start small", "stop"]);
});
