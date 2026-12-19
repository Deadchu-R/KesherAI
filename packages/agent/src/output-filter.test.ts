import { test } from "node:test";
import assert from "node:assert/strict";
import { FILTER_BUDGET_MS, filterTerminalOutput, guardedFilter } from "./output-filter.js";

test("guarded filter: Never Blocks: past the budget the raw output comes back", () => {
  let t = 0;
  const raw = "a\na\na\n\u001b[31mx\u001b[0m";
  const g = guardedFilter(raw, "normal", 25, () => (t += 10));
  assert.equal(g.outcome, "raw-timeout");
  assert.equal(g.text, raw);
  assert.equal(g.note, "");
});

test("guarded filter: Never Worse: no saving gives the raw text unchanged", () => {
  const raw = "one\ntwo\nthree";
  const g = guardedFilter(raw, "strict");
  assert.equal(g.outcome, "raw-not-smaller");
  assert.equal(g.text, raw);
});

test("guarded filter: Nothing Hidden: left-out lines are counted with the way to see them", () => {
  const raw = ["item 1 of 9", "item 2 of 9", "item 3 of 9", "item 4 of 9", "item 5 of 9", "item 6 of 9", "done"].join("\n");
  const g = guardedFilter(raw, "normal");
  assert.equal(g.outcome, "filtered");
  assert.match(g.text, /\[4 similar lines\]/);
  assert.match(g.note, /4 of 7 lines kept; output_filter "off" shows all/);
  assert.equal(guardedFilter(raw, "off").text, raw);
});

test("guarded filter: 20,000 lines of build output are filtered within the budget", () => {
  const lines: string[] = [];
  for (let i = 0; i < 20_000; i++) lines.push(i % 50 === 0 ? `src/a.ts:${i}:1 error TS2322: bad ${i}` : `\u001b[32m   Compiling crate${i} v1.0.${i}\u001b[0m`);
  const raw = lines.join("\n");
  guardedFilter(raw, "strict", 1_000); // warm the regular expressions
  const g = guardedFilter(raw, "strict", 1_000);
  assert.equal(g.outcome, "filtered");
  assert.ok(g.ms < FILTER_BUDGET_MS, `took ${g.ms.toFixed(1)} ms`);
  assert.ok(g.text.length < raw.length / 5);
});

test("output filter: off returns the text unchanged", () => {
  const raw = "\u001b[31mred\u001b[0m\r\n\n\n\nx";
  assert.equal(filterTerminalOutput(raw, "off").text, raw);
});

test("output filter: light removes colours, resolves progress rewrites, folds blanks and repeats", () => {
  const raw = "\u001b[1;32mBuilding\u001b[0m   \n10%\r50%\r100%\n\n\n\nsame\nsame\nsame\ndone\n";
  const f = filterTerminalOutput(raw, "light");
  assert.equal(f.text, "Building\n100%\n\nsame  [×3]\ndone");
  assert.ok(f.linesOut < f.linesIn);
});

test("output filter: light keeps every distinct line, including passing tests", () => {
  const raw = "✔ adds\n✖ subtracts\nexpected 2, got 3";
  assert.equal(filterTerminalOutput(raw, "light").text, raw);
});

test("output filter: normal drops progress chatter and folds counters", () => {
  const raw = [
    "   Compiling serde v1.0.200",
    "   Compiling tokio v1.37.0 (registry)",
    "Requirement already satisfied: numpy in ./venv",
    "[==========>          ] 50%",
    "item 1 of 50",
    "item 2 of 50",
    "item 3 of 50",
    "item 4 of 50",
    "error[E0308]: mismatched types",
  ].join("\n");
  const f = filterTerminalOutput(raw, "normal");
  assert.equal(f.text, ["item 1 of 50", "  … [2 similar lines]", "item 4 of 50", "error[E0308]: mismatched types"].join("\n"));
});

test("output filter: normal hides passing tests only when some test failed", () => {
  const ok = "✔ a\n✔ b\n# pass 2";
  assert.equal(filterTerminalOutput(ok, "normal").text, ok);
  const bad = "✔ a\n✔ b\n✖ c\n  expected 1 got 2\n# fail 1";
  assert.equal(filterTerminalOutput(bad, "normal").text, "✖ c\n  expected 1 got 2\n# fail 1\n[2 passing test lines hidden]");
});

test("output filter: strict keeps errors with context and the closing lines of long output", () => {
  const lines = Array.from({ length: 100 }, (_, i) => `step done ${"abcdefghij"[i % 10]}`);
  lines[30] = "src/app.ts:12:5 - error TS2322: Type 'string' is not assignable";
  lines[31] = "  12 const x: number = 'a';";
  const f = filterTerminalOutput(lines.join("\n"), "strict");
  assert.match(f.text, /error TS2322/);
  assert.match(f.text, /const x: number/);
  assert.match(f.text, /lines without errors or warnings/);
  assert.ok(f.text.endsWith(lines[99]!));
  assert.ok(f.linesOut < 30, `kept ${f.linesOut}`);
});

test("output filter: strict leaves short output whole", () => {
  const raw = "a\nb\nc";
  assert.equal(filterTerminalOutput(raw, "strict").text, raw);
});

test("output filter: the same input always gives the same text (cache-safe)", () => {
  const raw = "\u001b[33mwarn\u001b[0m x\n".repeat(50) + "Downloading pkg 12.3 MB\nend";
  for (const level of ["light", "normal", "strict"] as const) assert.equal(filterTerminalOutput(raw, level).text, filterTerminalOutput(raw, level).text);
});
