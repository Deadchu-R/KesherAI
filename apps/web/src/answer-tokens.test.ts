import { test } from "node:test";
import assert from "node:assert/strict";
import { answerTokens, cachePercent } from "./answer-tokens.js";

const ev = (seq: number, e: { type: string } & Record<string, unknown>) => ({ seq, at: "2026-11-20T00:00:00Z", ...e });
const use = (seq: number, u: Record<string, unknown>) => ev(seq, { type: "usage", modelId: "llamacpp/Qwen-8B.gguf", role: "main", input: 0, output: 0, estimated: false, tools: [], ...u });

test("sums each answer's calls; cache only from the calls that reported it", () => {
  const m = answerTokens([
    ev(1, { type: "user", text: "q" }),
    use(2, { modelId: "router/small", role: "router", input: 100, output: 5 }),
    use(3, { input: 1000, output: 50, cached: 800 }),
    use(4, { input: 1200, output: 70, cached: 1100 }),
    ev(5, { type: "assistant", text: "a" }),
    ev(6, { type: "user", text: "q2" }),
    ev(7, { type: "assistant", text: "no usage" }),
  ]);
  assert.deepEqual(m.get(5), { modelId: "llamacpp/Qwen-8B.gguf", input: 2300, output: 125, cached: 1900, cacheBase: 2200, estimated: false });
  assert.equal(m.has(7), false);
});

test("no cache field when no call reported it; cached never above input", () => {
  const m = answerTokens([ev(1, { type: "user" }), use(2, { input: 10, output: 3, estimated: true }), ev(3, { type: "assistant" }), use(4, { input: 10, output: 1, cached: 50 }), ev(5, { type: "assistant" })]);
  assert.equal(m.get(3)!.cached, undefined);
  assert.equal(m.get(3)!.estimated, true);
  assert.equal(m.get(5)!.cached, 10);
});

test("cache percent", () => {
  assert.equal(cachePercent(1900, 2200), 86);
  assert.equal(cachePercent(undefined, 100), undefined);
  assert.equal(cachePercent(5, 0), undefined);
  assert.equal(cachePercent(500, 100), 100);
});

test("cache writes (Anthropic) are summed per answer, only when any", () => {
  const m = answerTokens([ev(1, { type: "user" }), use(2, { input: 1000, output: 5, cached: 0, cacheWrite: 990 }), use(3, { input: 1100, output: 5, cached: 990, cacheWrite: 100 }), ev(4, { type: "assistant" })]);
  assert.equal(m.get(4)!.cacheWrite, 1090);
  assert.equal(m.get(4)!.cached, 990);
});

test("context %: the answer's last main call with its window; prefix kept", () => {
  const m = answerTokens([
    ev(1, { type: "user", text: "q" }),
    use(2, { input: 4000, window: 10000, prefix: 1500 }),
    use(3, { input: 7100, window: 10000, prefix: 1500 }),
    use(4, { role: "reviewer", input: 9900, window: 10000 }),
    ev(5, { type: "assistant", text: "a" }),
    ev(6, { type: "user", text: "q2" }),
    use(7, { input: 100 }),
    ev(8, { type: "assistant", text: "b" }),
  ]);
  assert.equal(m.get(5)!.context, 71);
  assert.equal(m.get(5)!.prefix, 1500);
  assert.equal(m.get(8)!.context, undefined);
});

test("pictures per step (S4): the most one call carried and how many calls carried any", () => {
  const m = answerTokens([
    ev(1, { type: "user", text: "move the cube" }),
    use(2, { input: 900, output: 30, images: 1 }),
    use(3, { input: 950, output: 30 }),
    use(4, { input: 990, output: 30, images: 2 }),
    ev(5, { type: "assistant", text: "done" }),
    ev(6, { type: "user", text: "thanks" }),
    use(7, { input: 100, output: 5 }),
    ev(8, { type: "assistant", text: "ok" }),
  ]);
  assert.deepEqual(m.get(5)?.images, { perStep: 2, steps: 2 });
  assert.equal(m.get(8)?.images, undefined);
});
