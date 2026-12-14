import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { formatRollup, parseRollup, ROLLUP_CHARS } from "./helper-rollup.js";

describe("FindingsRollup (CH-2)", () => {
  test("parses plain text into a summary-only roll-up", () => {
    const r = parseRollup("Found the bug in parser.ts: readLine skipped empty lines.");
    assert.equal(r.summary, "Found the bug in parser.ts: readLine skipped empty lines.");
    assert.equal(r.items, undefined);
  });

  test("parses a fenced JSON roll-up", () => {
    const raw = '```json\n{"summary":"ok","items":["a.ts:10","b.ts:20"],"blockers":["no tests"]}\n```';
    const r = parseRollup(raw);
    assert.equal(r.summary, "ok");
    assert.deepEqual(r.items, ["a.ts:10", "b.ts:20"]);
    assert.deepEqual(r.blockers, ["no tests"]);
  });

  test("falls back to summary when JSON is invalid", () => {
    const r = parseRollup('{"summary": "unclosed');
    assert.ok(r.summary?.startsWith('{"summary": "unclosed'));
  });

  test("strips <think> blocks before parsing", () => {
    const r = parseRollup("<think>secret reasoning</think>\nReal answer.");
    assert.equal(r.summary, "Real answer.");
  });

  test("formatRollup output stays under ROLLUP_CHARS even with a long fake helper log", () => {
    // Simulate a helper that ignored the schema and dumped a multi-KB tool-log-style report.
    const longLine = "tool_call: read_file packages/core/src/delegate.ts offset=1 limit=200 → 8 KB of source code returned, including imports, types and the full delegateTool implementation…";
    const huge = Array.from({ length: 200 }, () => longLine).join("\n");
    assert.ok(huge.length > ROLLUP_CHARS * 4, `fake log ${huge.length} must exceed ceiling ${ROLLUP_CHARS}`);
    const r = parseRollup(huge);
    const out = formatRollup(r);
    assert.ok(out.length <= ROLLUP_CHARS, `output ${out.length} exceeds ceiling ${ROLLUP_CHARS}`);
    // ~400 tokens ≈ 1,600 chars; parent context growth is bounded by this.
    assert.ok(out.length <= 1600, "parent context would grow beyond ~400 tokens");
  });

  test("formatRollup preserves structured fields within the ceiling", () => {
    const r = {
      summary: "Found three call sites.",
      items: ["a.ts:10", "b.ts:20", "c.ts:30"],
      blockers: ["no typecheck"],
      next: ["add tests"],
    };
    const out = formatRollup(r);
    assert.ok(out.includes("Found three call sites."));
    assert.ok(out.includes("- a.ts:10"));
    assert.ok(out.includes("Blockers: no typecheck"));
    assert.ok(out.includes("Next: add tests"));
    assert.ok(out.length <= ROLLUP_CHARS);
  });
}); 
