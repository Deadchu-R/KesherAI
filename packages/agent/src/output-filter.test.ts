import { test } from "node:test";
import assert from "node:assert/strict";
import { filterTerminalOutput } from "./output-filter.js";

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
