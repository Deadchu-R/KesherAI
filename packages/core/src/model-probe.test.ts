import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { runModelProbe, type ProbeHost } from "./model-probe.js";

/** A fake host that returns scripted answers for each check. */
function fakeHost(overrides: Partial<Record<string, (prompt: string) => { text: string; usage?: { outputTokens?: number }; ms?: number }>> = {}): ProbeHost {
  const defaultAnswer = (prompt: string) => ({ text: "default answer", usage: { outputTokens: 3 }, ms: 10 });
  return {
    async chat(req) {
      const prompt = req.messages.at(-1)?.content ?? "";
      const fn = overrides.chat?.(prompt) ?? defaultAnswer(prompt);
      return { text: fn.text, usage: fn.usage, requestId: "test-req-id", ms: fn.ms ?? 10 };
    },
    async chatWithTools(req) {
      const prompt = req.messages.at(-1)?.content ?? "";
      const fn = overrides.chatWithTools?.(prompt) ?? defaultAnswer(prompt);
      return { text: fn.text, usage: fn.usage, requestId: "test-req-id", ms: fn.ms ?? 10 };
    },
  };
}

describe("model-probe six-check runner", () => {
  test("passes when all checks succeed", async () => {
   const host = fakeHost({
   chat: (p) => {
   if (/Token reconciliation/.test(p)) return { text: "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty", usage: { outputTokens: 20 }, ms: 50 };
   if (/Nonce/.test(p)) return { text: "The sky is blue because of Rayleigh scattering.", usage: { outputTokens: 10 }, ms: 30 };
   if (/Answer with ONLY the letter/.test(p)) return { text: "B", usage: { outputTokens: 1 }, ms: 20 };
   if (/Timing round/.test(p)) return { text: "Tides are caused by the moon. They rise and fall daily. Coastal areas experience them most.", usage: { outputTokens: 15 }, ms: 100 };
   if (/train leaves at 9:15/.test(p)) return { text: "152", usage: { outputTokens: 1 }, ms: 40 };
   if (/17 \* 23/.test(p)) return { text: "436", usage: { outputTokens: 1 }, ms: 40 };
   if (/range\(5\)/.test(p)) return { text: "[4, 3, 2, 1, 0]", usage: { outputTokens: 5 }, ms: 40 };
   if (/shirt costs/.test(p)) return { text: "50", usage: { outputTokens: 1 }, ms: 40 };
   if (/prime numbers/.test(p)) return { text: "8", usage: { outputTokens: 1 }, ms: 40 };
   return { text: "ok", usage: { outputTokens: 1 }, ms: 10 };
   },
   chatWithTools: (p) => {
    const m = p.match(/SECRET:\s*(NEEDLE-[a-f0-9]+)/);
    const needle = m ? m[1] : "NEEDLE-missing";
    return { text: `Found ${needle}`, usage: { outputTokens: 5 }, ms: 200 };
    },
   });
   const run = await runModelProbe(host, { id: "test-provider" }, { id: "test-model" });
   assert.equal(run.passed, true, `expected pass but got failures: ${JSON.stringify(run.checks.filter((c) => !c.pass).map((c) => ({ id: c.id, reason: c.reason })))}`);
   assert.equal(run.evidence, undefined);
   assert.equal(run.checks.length, 6);
   for (const c of run.checks) assert.equal(c.pass, true, `${c.id} should pass`);
   });

  test("fails and produces evidence bundle when nonce-repeat diverges", async () => {
    let call = 0;
    const host = fakeHost({
      chat: (p) => {
        if (/Nonce/.test(p)) {
          call++;
          return { text: call % 2 === 0 ? "answer A" : "answer B", usage: { outputTokens: 2 }, ms: 10 };
        }
        if (/Token reconciliation/.test(p)) return { text: "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty", usage: { outputTokens: 20 }, ms: 50 };
        if (/Answer with ONLY the letter/.test(p)) return { text: "B", usage: { outputTokens: 1 }, ms: 20 };
        if (/Timing round/.test(p)) return { text: "Tides rise. Tides fall. The moon pulls water.", usage: { outputTokens: 8 }, ms: 100 };
        if (/train leaves|17 \* 23|range\(5\)|shirt costs|prime numbers/.test(p)) return { text: "wrong", usage: { outputTokens: 1 }, ms: 40 };
        return { text: "ok", usage: { outputTokens: 1 }, ms: 10 };
      },
      chatWithTools: () => ({ text: "no needle here", usage: { outputTokens: 3 }, ms: 200 }),
    });
    const run = await runModelProbe(host, { id: "fail-provider" }, { id: "fail-model" });
    assert.equal(run.passed, false);
    assert.ok(run.evidence, "evidence bundle must be present on failure");
    assert.equal(run.evidence.requestId, "test-req-id");
    assert.equal(run.evidence.providerId, "fail-provider");
    assert.equal(run.evidence.modelId, "fail-model");
    assert.ok(run.evidence.failures.some((f) => f.id === "nonce-repeat"), "nonce-repeat must fail");
    assert.ok(run.evidence.samples.length > 0, "samples must be kept");
  });

  test("skip option omits named checks", async () => {
    const host = fakeHost();
    const run = await runModelProbe(host, { id: "p" }, { id: "m" }, { skip: ["token-reconciliation", "nonce-repeat", "stat-choice", "needle", "timing", "reasoning"] });
    assert.equal(run.passed, true);
    assert.equal(run.checks.length, 0);
  });
});