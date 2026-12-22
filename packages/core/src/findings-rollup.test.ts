import { test } from "node:test";
import assert from "node:assert/strict";
import { ROLLUP_MAX_CHARS, parseRollup, renderRollup, rollUpHelper } from "./findings-rollup.js";

test("a long helper log stays out of the parent: under 400 tokens, log goes to the stream", () => {
  const log = Array.from({ length: 500 }, (_, i) => `read_file src/file${i}.ts ${"x".repeat(200)}`);
  const final = JSON.stringify({ summary: "Found it.", findings: [{ text: "bug in a.ts", where: "a.ts:10" }], files: ["a.ts"], open: [], checksPassed: true });
  const streamed: string[] = [];
  const out = rollUpHelper(final, log, (l) => streamed.push(l));
  assert.equal(streamed.length, 500);
  assert.ok(out.length / 4 < 400);
  assert.ok(!out.includes("file499"));
  assert.match(out, /bug in a\.ts \(a\.ts:10\)/);
});

test("free text or oversized JSON is clipped to the ceiling", () => {
  assert.ok(renderRollup(parseRollup("word ".repeat(5000))).length <= ROLLUP_MAX_CHARS);
  const big = JSON.stringify({ summary: "s", findings: Array.from({ length: 50 }, () => ({ text: "y".repeat(900) })), files: [], open: ["z".repeat(900)] });
  const r = parseRollup(`\`\`\`json\n${big}\n\`\`\``);
  assert.equal(r.findings.length, 6);
  assert.ok(renderRollup(r).length <= ROLLUP_MAX_CHARS);
});
