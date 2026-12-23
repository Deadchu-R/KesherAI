/**
 * Golden fixtures of the terminal output filter (K15): what packages/agent's output-filter.ts answers, for
 * apps/kesherd/crates/kesher-core/tests/agent_output_filter.rs to replay. Made-up data only.
 */
import { filterTerminalOutput } from "../../../packages/agent/src/output-filter.js";
import { writeGolden } from "../golden.mjs";

let seed = 11;
const rand = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;

const LINES = [
  "", "   ", "same", "שלום עולם", "\u001b[1;32mBuilding\u001b[0m   ", "\u001b]0;title\u0007after", "\u001b]8;;http://x.invalid\u001b\\link", "\u001b]unended", "\u001b[ unended", "\u001bMup", "\u001b7",
  "10%\r50%\r100%", "crlf\r", "abc\b\bX", "😀\bz", "bell\u0007 nul\u0000 del\u007f", "tab\tkept\t ", "nbsp\u00a0\u00a0", "bom\ufeff", "nel\u0085",
  "   Compiling serde v1.0.200", "   Compiling tokio v1.37.0 (registry)", "  Checking a b", "Updating crates.io index foo", "Requirement already satisfied: numpy in ./venv",
  "[==========>          ] 50%", "████████░░ 80 %", "45%|████   |", "45 % [==]", "⠋ Installing deps...", "- removing...", "\\ x...", "/ y ... ",
  "Downloading pkg 12.3 MB", "Fetching index...", "Extracting 45 %", "Downloadingx 1 MB", "remote: Counting objects:  10% (1/10)", "Resolving deltas: 100% (3/3), done.",
  "Progress: resolved 10, reused 9, downloaded 1, added 1", "npm http fetch GET 200", "npm verbose x", "npm sill y",
  "✔ adds", "✓ subs", "ok 3 - works", "PASS src/a.test.ts", "--- PASS: TestX", "test a::b ... ok", "a.py::test_x PASSED",
  "✖ breaks", "not ok 4 - no", "FAIL src/b.test.ts", "--- FAIL: TestY", "test a::c ... FAILED", "a.py::test_y FAILED", "× cross",
  "error[E0308]: mismatched types", "WARNING: x", "Errors: 2", "terror", "err! boom", "err!x", "Traceback (most recent call last):", '  File "a.py", line 3', "    at run (a.js:1:2)",
  "src/app.ts:12:5 - message", "a.b:7", "+ added", "  - removed", "   ^^^^", "not found", "NOT FOUND", "failures", "item 1 of 50", "item 2 of 50", "item 3.5 of 50", "v1.2.3.4", "٣ arabic 3",
];

const cases: unknown[] = [];
const add = (raw: string) => {
  for (const level of ["off", "light", "normal", "strict"] as const) cases.push({ raw, level, out: filterTerminalOutput(raw, level) });
};
add("");
add("\n\n\n");
for (const line of LINES) add(line);
for (let run = 0; run < 60; run++) {
  const out: string[] = [];
  const length = rand(run % 2 ? 140 : 20);
  // Few different lines in one output, so that runs of the same and of numbered lines happen.
  const pool = Array.from({ length: 2 + rand(12) }, () => LINES[rand(LINES.length)]!);
  if (run % 3 === 0) pool.push("step one", "step two", "plain text");
  for (let i = 0; i < length; i++) {
    const pick = rand(10);
    if (pick === 0) for (let k = 0; k < 2 + rand(5); k++) out.push(`count ${i}${k} done`);
    else if (pick === 1) out.push(out.at(-1) ?? "x", out.at(-1) ?? "x");
    else if (pick < 6 && run % 2) out.push(`plain words ${"abcdefghij"[rand(10)]}`);
    else out.push(pool[rand(pool.length)]!);
  }
  add(out.join(rand(5) === 0 ? "\r\n" : "\n"));
}
writeGolden("output-filter", cases);
