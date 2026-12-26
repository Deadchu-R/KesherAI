import assert from "node:assert/strict";
import test from "node:test";
import { planBatch, type BatchCandidate } from "./batch-plan.js";

const item = (id: string, extra: Partial<BatchCandidate> = {}): BatchCandidate => ({ id, kind: "research", provider: "gemini", chars: 100, ...extra });

test("eligible items are grouped per provider in input order", () => {
  const p = planBatch([item("a"), item("b", { provider: "anthropic" }), item("c")]);
  assert.deepEqual(p.groups.map((g) => [g.provider, g.ids]), [["gemini", ["a", "c"]], ["anthropic", ["b"]]]);
  assert.equal(p.skipped.length, 0);
});

test("skip reasons: urgent, sensitive, tools, kind, provider", () => {
  const p = planBatch([
    item("u", { urgent: true }), item("s", { sensitive: true }), item("t", { needsTools: true }),
    item("k", { kind: "code" }), item("p", { provider: "local" }),
  ]);
  assert.deepEqual(p.skipped.map((x) => x.reason), ["urgent", "sensitive", "tools", "kind", "provider"]);
  assert.equal(p.groups.length, 0);
});

test("groups split by item count and by characters", () => {
  const many = [item("1"), item("2"), item("3")];
  assert.deepEqual(planBatch(many, { maxItems: 2 }).groups.map((g) => g.ids), [["1", "2"], ["3"]]);
  const big = [item("1", { chars: 60 }), item("2", { chars: 60 })];
  assert.deepEqual(planBatch(big, { maxChars: 100 }).groups.map((g) => g.ids), [["1"], ["2"]]);
  assert.deepEqual(planBatch([item("x", { chars: 500 })], { maxChars: 100 }).groups.map((g) => g.ids), [["x"]]);
});
