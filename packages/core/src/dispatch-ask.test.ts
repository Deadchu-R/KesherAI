import assert from "node:assert/strict";
import { test } from "node:test";
import type { DispatchPick, DispatchRanking, TaskClass } from "@kesher/shared";
import { ASK_BUDGET_MS, DispatchAsk, REASON_LATER_MS, measureDispatch } from "./dispatch-ask.js";
import type { AskJson } from "./tool-router.js";

const pick = (executor: DispatchPick["executor"], score: number): DispatchPick => ({ executor, score, rate: score, runs: 3, reason: { he: "סיבה", en: `scorer: ${executor}` } });
/** A ranking of the given picks; the class is passed through so a test can see which class was scored. */
const ranking = (cls: TaskClass, ...picks: DispatchPick[]): DispatchRanking => ({ cls, picks, excluded: [] });
const free = async () => false;

/** A fake engine: answers by the system prompt's first words, records every call. */
function fake(answers: { cls?: string; pick?: string; reason?: boolean; raw?: string; delayMs?: number }): { ask: AskJson; calls: string[] } {
  const calls: string[] = [];
  const ask: AskJson = async (system, _user, _schema, signal) => {
    calls.push(system.split(" ").slice(0, 3).join(" "));
    if (answers.delayMs) await new Promise((r) => setTimeout(r, answers.delayMs).unref?.());
    if (signal.aborted) throw new Error("aborted");
    if (answers.raw !== undefined) return answers.raw;
    if (system.startsWith("You sort")) return JSON.stringify({ cls: answers.cls ?? "docs" });
    return JSON.stringify({ ...(answers.pick ? { pick: answers.pick } : {}), he: "הסבר\nקצר", en: "short\texplanation" });
  };
  return { ask, calls };
}

test("no model: the plain scorer's ranking, nothing asked", async () => {
  const d = await new DispatchAsk({ ask: undefined, paused: free }).decide({ title: "t" }, "code", (c) => ranking(c, pick("ghostcli", 1)));
  assert.equal(d.fellBack, "off");
  assert.equal(d.cls, "code");
  assert.equal(d.executor, undefined);
  assert.equal(d.reason, undefined);
});

test("classifies only when the words gave the fallback class", async () => {
  const f = fake({ cls: "docs" });
  const scored: TaskClass[] = [];
  const a = new DispatchAsk({ ask: f.ask, paused: free });
  const d = await a.decide({ title: "Tidy the readme" }, "code", (c) => (scored.push(c), ranking(c, pick("ghostcli", 1))));
  assert.equal(d.cls, "docs");
  assert.deepEqual(scored, ["docs"]);
  assert.equal(d.did.classified, true);
  // A class the words found is kept: no classification call, only the reason.
  const g = fake({});
  const e = await new DispatchAsk({ ask: g.ask, paused: free }).decide({ title: "Fix the crash" }, "fix", (c) => ranking(c, pick("ghostcli", 1)));
  assert.equal(e.cls, "fix");
  assert.deepEqual(g.calls, ["You explain in"]);
});

test("a class the model invents is refused", async () => {
  const f = fake({ cls: "deploy-to-mars" });
  const d = await new DispatchAsk({ ask: f.ask, paused: free }).decide({ title: "x" }, "code", (c) => ranking(c, pick("ghostcli", 1)));
  assert.equal(d.cls, "code");
  assert.equal(d.fellBack, "failed");
});

test("tie-break only within 5%: the model picks between the top two", async () => {
  const close = fake({ pick: "opencode" });
  const a = await new DispatchAsk({ ask: close.ask, paused: free }).decide({ title: "t" }, "fix", (c) => ranking(c, pick("ghostcli", 1), pick("opencode", 0.96), pick("local", 0.5)));
  assert.equal(a.executor, "opencode");
  assert.equal(a.did.tieBreak, true);
  assert.deepEqual(a.reason, { he: "הסבר קצר", en: "short explanation" });
  // 94%: not a tie, so the pick is not asked and the model's pick is ignored; only the reason is written.
  const far = fake({ pick: "opencode" });
  const b = await new DispatchAsk({ ask: far.ask, paused: free }).decide({ title: "t" }, "fix", (c) => ranking(c, pick("ghostcli", 1), pick("opencode", 0.94)));
  assert.equal(b.executor, undefined);
  assert.equal(b.did.tieBreak, false);
  assert.deepEqual(far.calls, ["You explain in"]);
});

test("hard rules hold: an executor outside the scorer's top two cannot be chosen", async () => {
  // The scorer excluded claude and local (hard rules): they are not in the picks, and the model names one anyway.
  for (const evil of ["claude", "local", "antigravity", "x"]) {
    const f = fake({ pick: evil });
    const d = await new DispatchAsk({ ask: f.ask, paused: free }).decide({ title: "t" }, "fix", (c) => ranking(c, pick("ghostcli", 1), pick("opencode", 0.99)));
    assert.equal(d.executor, undefined, evil);
    assert.equal(d.fellBack, "failed");
  }
  // The only way an executor is returned is by being one of the two shown.
  const f = fake({ pick: "ghostcli" });
  assert.equal((await new DispatchAsk({ ask: f.ask, paused: free }).decide({ title: "t" }, "fix", (c) => ranking(c, pick("ghostcli", 1), pick("opencode", 0.99)))).executor, "ghostcli");
});

test("a bad or non-JSON answer falls back to the plain scorer", async () => {
  for (const raw of ["not json", "[]", "null", "{\"pick\":5}"]) {
    const f = fake({ raw });
    const d = await new DispatchAsk({ ask: f.ask, paused: free }).decide({ title: "t" }, "fix", (c) => ranking(c, pick("ghostcli", 1), pick("opencode", 1)));
    assert.equal(d.executor, undefined, raw);
    assert.equal(d.reason, undefined, raw);
    assert.equal(d.fellBack, "failed", raw);
  }
});

test("a slow answer is dropped at the budget, even from an engine that ignores the signal", async () => {
  const slow: AskJson = () => new Promise((r) => setTimeout(() => r("{\"pick\":\"opencode\",\"he\":\"א\",\"en\":\"a\"}"), 400).unref?.());
  const t0 = Date.now();
  const d = await new DispatchAsk({ ask: slow, paused: free, budgetMs: 40 }).decide({ title: "t" }, "fix", (c) => ranking(c, pick("ghostcli", 1), pick("opencode", 1)));
  assert.ok(Date.now() - t0 < 300);
  assert.equal(d.executor, undefined);
  assert.equal(d.fellBack, "failed");
  assert.equal(ASK_BUDGET_MS, 3000);
});

test("paused while the PC is busy (a game): the model is never asked", async () => {
  const f = fake({ pick: "opencode" });
  const d = await new DispatchAsk({ ask: f.ask, paused: async () => true }).decide({ title: "t" }, "code", (c) => ranking(c, pick("ghostcli", 1), pick("opencode", 1)));
  assert.equal(d.fellBack, "paused");
  assert.equal(f.calls.length, 0);
  assert.equal(d.executor, undefined);
  // A busy check that throws counts as busy.
  const e = await new DispatchAsk({ ask: f.ask, paused: async () => { throw new Error("x"); } }).decide({ title: "t" }, "code", (c) => ranking(c, pick("ghostcli", 1)));
  assert.equal(e.fellBack, "paused");
});

test("reason lines are one clean line, cut to 140 characters", async () => {
  const long = "w ".repeat(200);
  const f = fake({ raw: JSON.stringify({ he: `${long}\u0000`, en: "ok\n\nline" }) });
  const d = await new DispatchAsk({ ask: f.ask, paused: free }).decide({ title: "t" }, "fix", (c) => ranking(c, pick("ghostcli", 1)));
  assert.ok(d.reason && d.reason.he.length <= 140 && [...d.reason.he].every((c) => c.charCodeAt(0) >= 32));
  assert.equal(d.reason?.en, "ok line");
});

test("measure: 10 samples, p50/p95, parsed count, peak memory", async () => {
  let n = 0;
  const f = fake({ pick: "ghostcli" });
  const counted: AskJson = async (...a) => (n++, f.ask(...a));
  const m = await measureDispatch(counted, { model: "Qwen3.5-2B-Q4_K_M.gguf", threads: 4, peakRssMb: async () => 2100 });
  assert.equal(m.model, "Qwen3.5-2B-Q4_K_M.gguf");
  assert.equal(m.samples, 10);
  assert.equal(m.calls, n);
  assert.equal(m.parsed, m.calls);
  assert.ok(m.ms.p95 >= m.ms.p50 && m.ms.p50 >= 0);
  assert.equal(m.withinBudget, 10);
  assert.equal(m.peakRssMb, 2100);
  // A broken engine: nothing parses, no memory figure when the engine reports none.
  const bad = await measureDispatch(fake({ raw: "oops" }).ask, { model: "m.gguf", threads: 2 });
  assert.equal(bad.parsed, 0);
  assert.equal(bad.withinBudget, 0);
  assert.equal("peakRssMb" in bad, false);
});

test("reasonLater: a clear win is decided at once, its reason comes after within its own budget", async () => {
  const f = fake({ delayMs: 120 });
  const t0 = Date.now();
  const d = await new DispatchAsk({ ask: f.ask, paused: free, reasonLater: true, budgetMs: 40 }).decide({ title: "t" }, "fix", (c) => ranking(c, pick("ghostcli", 1), pick("opencode", 0.5)));
  assert.ok(Date.now() - t0 < 100, "the decision does not wait for the reason");
  assert.equal(d.reason, undefined);
  assert.equal(d.did.reason, false);
  assert.equal(d.fellBack, undefined);
  assert.deepEqual(await d.later, { he: "הסבר קצר", en: "short explanation" });
  assert.equal(REASON_LATER_MS, 15000);
});

test("reasonLater: a tie is still broken within the decision; a slow later reason ends at its budget", async () => {
  const f = fake({ pick: "opencode" });
  const d = await new DispatchAsk({ ask: f.ask, paused: free, reasonLater: true }).decide({ title: "t" }, "fix", (c) => ranking(c, pick("ghostcli", 1), pick("opencode", 1)));
  assert.equal(d.executor, "opencode");
  assert.equal(d.later, undefined);
  assert.ok(d.reason);
  const slow: AskJson = () => new Promise((r) => setTimeout(() => r("{\"he\":\"א\",\"en\":\"a\"}"), 400).unref?.());
  const t0 = Date.now();
  const e = await new DispatchAsk({ ask: slow, paused: free, reasonLater: true, laterBudgetMs: 40 }).decide({ title: "t" }, "fix", (c) => ranking(c, pick("ghostcli", 1)));
  assert.equal(await e.later, undefined);
  assert.ok(Date.now() - t0 < 300);
  // Paused (a game): nothing is asked, now or later.
  const g = fake({});
  const p = await new DispatchAsk({ ask: g.ask, paused: async () => true, reasonLater: true }).decide({ title: "t" }, "fix", (c) => ranking(c, pick("ghostcli", 1)));
  assert.equal(p.later, undefined);
  assert.equal(g.calls.length, 0);
});
