import { test } from "node:test";
import assert from "node:assert/strict";
import { cpuExplainReady, explainRunners } from "./log-explain-runner.js";

const locate = (id: string) => (id.startsWith("cloud/") ? "cloud" : id.startsWith("local/") || id.startsWith("llamacpp/") ? "local" : undefined);

test("explainRunners: a pick wins alone; else CPU first, then beside, main, local chat; never cloud unasked", () => {
  assert.deepEqual(explainRunners({ asked: "cloud/x", locate, cpuReady: true, beside: "local/b" }), [{ kind: "model", id: "cloud/x", cloud: true }]);
  assert.deepEqual(explainRunners({ asked: "nope", locate, cpuReady: true }), []);
  assert.deepEqual(explainRunners({ locate, cpuReady: true, beside: "local/b", main: "llamacpp/m", chat: "local/c" }), [
    { kind: "cpu" },
    { kind: "model", id: "local/b", cloud: false },
    { kind: "model", id: "llamacpp/m", cloud: false },
    { kind: "model", id: "local/c", cloud: false },
  ]);
  // No CPU pool: the old order; a cloud chat model is left out; the same id only once.
  assert.deepEqual(explainRunners({ locate, cpuReady: false, main: "llamacpp/m", chat: "llamacpp/m" }), [{ kind: "model", id: "llamacpp/m", cloud: false }]);
  assert.deepEqual(explainRunners({ locate, cpuReady: false, chat: "cloud/c" }), []);
});

test("cpuExplainReady: off, game, full game mode or processor pause keep the CPU model out", () => {
  const ok = { playing: false, stopped: false, throttle: "none" };
  assert.equal(cpuExplainReady(ok, true, false), true);
  assert.equal(cpuExplainReady(ok, false, false), false);
  assert.equal(cpuExplainReady(undefined, true, false), false);
  assert.equal(cpuExplainReady(ok, true, true), false);
  assert.equal(cpuExplainReady({ ...ok, playing: true }, true, false), false);
  assert.equal(cpuExplainReady({ ...ok, stopped: true }, true, false), false);
  assert.equal(cpuExplainReady({ ...ok, throttle: "pause" }, true, false), false);
  assert.equal(cpuExplainReady({ ...ok, throttle: "half" }, true, false), true);
});
