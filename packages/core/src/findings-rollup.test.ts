import { test } from "node:test";
import assert from "node:assert/strict";
import type { ModelTurn } from "@kesher/agent";
import { ROLLUP_CHARS, ROLLUP_TOKENS, formatRollup, parseRollup, rollupFor, roughTokens } from "./findings-rollup.js";
import { reportFor, rollupTurn } from "./delegate.js";

/** A long fake helper log: hundreds of tool steps and their outputs, then a report. */
function fakeLog(rollup: boolean): string {
  const steps = Array.from({ length: 300 }, (_, i) => `read_file packages/core/src/file${i}.ts\n${"const x = 1; // output line\n".repeat(5)}`).join("\n");
  const block = rollup
    ? `\n\n\`\`\`json\n${JSON.stringify({ summary: "The token budget lives in budget.ts.", findings: Array.from({ length: 20 }, (_, i) => `Finding ${i}: ${"detail ".repeat(60)}`), files: ["packages/agent/src/budget.ts:40", "/etc/passwd", "../outside.ts"], confidence: 85, open: ["Whether the cloud path prunes too"] })}\n\`\`\``
    : "";
  return `${steps}\n\nReport: the budget is in budget.ts.${block}`;
}

const run = (report: string) => ({ id: "h1", kind: "research", model: "m", state: "done", step: 9, maxSteps: 10, report: report.slice(0, 6000), cut: report.length > 6000, full: report }) as Parameters<typeof reportFor>[0];

test("roll-up: a long helper log with a roll-up adds under 400 tokens to the lead", () => {
  const log = fakeLog(true);
  assert.ok(roughTokens(log) > 10_000, "the fake log is long");
  const text = reportFor(run(log));
  assert.ok(roughTokens(text) < ROLLUP_TOKENS, `lead grows by ${roughTokens(text)} tokens`);
  assert.match(text, /The token budget lives in budget\.ts\./);
  assert.match(text, /Confidence: 0\.85/);
  assert.match(text, /helper_result id "h1" from 0/);
  assert.doesNotMatch(text, /read_file packages/, "tool steps stay out of the lead's history");
});

test("roll-up: a long log without one is cut to the ceiling, with where the rest starts", () => {
  const text = reportFor(run(fakeLog(false)));
  assert.ok(roughTokens(text) < ROLLUP_TOKENS, `lead grows by ${roughTokens(text)} tokens`);
  assert.match(text, /helper_result id "h1" from \d+/);
  // A short report reaches the lead whole, without a "rest" line.
  assert.doesNotMatch(reportFor(run("Found it in a.ts:3.")), /helper_result/);
});

test("roll-up: parsing caps fields, keeps safe paths only and reads a fenced or bare object", () => {
  const r = parseRollup(fakeLog(true))!;
  assert.equal(r.findings.length, 8);
  assert.deepEqual(r.files, ["packages/agent/src/budget.ts:40"]);
  assert.equal(r.confidence, 0.85);
  assert.ok(formatRollup(r).length <= ROLLUP_CHARS);
  assert.equal(parseRollup('{"summary": "ok", "findings": [], "confidence": 1}')?.summary, "ok");
  assert.equal(parseRollup("Just text, no object."), undefined);
  assert.equal(parseRollup('{"findings": [], "confidence": 1}'), undefined, "nothing found is no roll-up");
  assert.deepEqual(rollupFor("short"), { text: "short" });
});

test("roll-up: a local helper without one gets one grammar-held turn, capped at the ceiling", async () => {
  const seen: Parameters<ModelTurn>[0][] = [];
  const llama: ModelTurn = async (req) => {
    seen.push(req);
    return { text: "", toolCalls: [{ id: "r", name: "findings_rollup", arguments: { summary: "Budget in budget.ts", findings: ["pruneToolOutputs cuts old outputs"], confidence: 0.9 } }] };
  };
  const block = await rollupTurn(llama, "A long free report about budget.ts.", new AbortController().signal);
  assert.equal(seen[0]?.jsonSchema?.name, "findings_rollup");
  assert.equal(seen[0]?.maxTokens, ROLLUP_TOKENS);
  assert.deepEqual(seen[0]?.tools, []);
  assert.equal(parseRollup(`report${block}`)?.summary, "Budget in budget.ts");
  // A failed or empty turn adds nothing: the report's start still reaches the lead.
  assert.equal(await rollupTurn(async () => { throw new Error("down"); }, "r", new AbortController().signal), "");
  assert.equal(await rollupTurn(async () => ({ text: "no json", toolCalls: [] }), "r", new AbortController().signal), "");
});
