/**
 * A deterministic filter for terminal output, in the style of RTK (rtk-ai/rtk): before a command's output reaches the
 * model, noise that carries no information is removed by fixed rules, with no model and no randomness.
 *
 * Why deterministic (docs/RESEARCH_LOG.md, "Token and speed optimizations for agents"): billed runs showed that
 * rewriting tool output *later* breaks the prompt cache and raised cost. Filtering once, when the result is first made,
 * gives the same text every time for the same output, so the history stays byte-stable and the cache holds.
 *
 * Three levels (each includes the one before):
 * - `light` (default): escape codes (colours, cursor moves) removed, carriage-return rewrites resolved to the last
 *   state of the line, trailing spaces trimmed, runs of blank lines folded to one, identical consecutive lines folded
 *   to one line with a count.
 * - `normal`: also progress bars and download/compile chatter, runs of lines that differ only in numbers (counters,
 *   percentages) folded to their first and last line, and passing test lines when the run has failures.
 * - `strict`: also, for long output, only the lines around errors and warnings and the closing summary are kept.
 *
 * `off` returns the text unchanged. Language and weight: plain TypeScript string work, linear in the output size;
 * a native port (Rust, as RTK is) would gain little, because the command itself costs far more than this pass.
 */

/** How much {@link filterTerminalOutput} removes. */
export type OutputFilterLevel = "off" | "light" | "normal" | "strict";

/** The levels, in order, for tool schemas and settings. */
export const OUTPUT_FILTER_LEVELS: readonly OutputFilterLevel[] = ["off", "light", "normal", "strict"];

/** What {@link filterTerminalOutput} returns. */
export interface FilteredOutput {
  /** The filtered text. */
  text: string;
  /** Lines in the input (after escape codes and carriage returns were resolved). */
  linesIn: number;
  /** Lines in the result. */
  linesOut: number;
}

// CSI (colours, cursor), OSC (titles, links; ended by BEL or ST) and single-character escapes.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
// Other control characters except tab and newline.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** Lines that only report progress: bars, spinners, download and compile chatter. */
const NOISE: readonly RegExp[] = [
  /^\s*[[(]?[=#>\-.\s█▉▊▋▌▍▎▏░▒▓■□●○*]{8,}[\])]?\s*\d{1,3}(?:\.\d+)?\s*%/, // [=====>    ] 45%
  /^\s*\d{1,3}(?:\.\d+)?\s*%\s*[|[][^|\]]*[|\]]/, // 45%|████   |
  /^\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏|/\\-]\s+\S.*\.\.\.\s*$/, // spinner frames: "⠋ Installing..."
  /^\s*(?:Downloading|Downloaded|Fetching|Unpacking|Extracting|Resolving)\b.*(?:\d+(?:\.\d+)?\s*(?:[kKMG]i?B|B\/s|%)|\.\.\.)\s*$/,
  /^\s*Requirement already satisfied: /, // pip
  /^\s*(?:Compiling|Checking|Fresh|Downloaded|Locking|Adding|Updating crates\.io index)\s+\S+(?:\s+v[\d.]+\S*)?(?:\s+\(.*\))?\s*$/, // cargo
  /^\s*(?:remote: )?(?:Counting|Compressing|Receiving|Resolving|Enumerating|Writing) (?:objects|deltas):\s+\d{1,3}%/, // git
  /^\s*Progress: resolved \d+, reused \d+, downloaded \d+, added \d+/, // pnpm
  /^\s*(?:npm (?:http|timing|sill|verb))\b/, // npm debug chatter
];

/** A line that reports a passing test (node:test, TAP, Jest/Vitest, pytest -v, Go, cargo test). */
const PASS = /^\s*(?:✔|✓|√|ok \d+ - |PASS\s|--- PASS:|test \S+ \.\.\. ok$|\S+::\S+ PASSED)/;
/** A line that reports a failing test. */
const FAIL = /^\s*(?:✖|✗|×|not ok \d+|FAIL\s|--- FAIL:|test \S+ \.\.\. FAILED$|\S+::\S+ FAILED)/;
/** A line that matters in strict mode: errors, warnings, failures, stack frames and assertion diffs. */
const IMPORTANT = /\b(?:error|errors|err!|warn(?:ing)?|fail(?:ed|ure|s)?|fatal|panic(?:ked)?|exception|traceback|assert(?:ion)?|expected|actual|denied|not found|cannot|could not|undefined reference|segmentation fault)\b|^\s*(?:at |File "|\S+\.\w+:\d+(?::\d+)?)|✖|✗|^\s*[+-]\s|^\s*\^/i;

/** Lines kept after each important line in strict mode (the message usually continues there). */
const STRICT_AFTER = 2;
/** Lines kept before each important line in strict mode. */
const STRICT_BEFORE = 1;
/** The closing lines always kept in strict mode (summaries and exit messages live there). */
const STRICT_TAIL = 15;
/** Output shorter than this is left whole in strict mode: cutting it saves little and may hide the point. */
const STRICT_MIN_LINES = 40;

/**
 * Applies backspaces and carriage returns as a terminal would show them: a `\r` starts the line again, so only the
 * last rewrite of a progress line remains.
 *
 * @param line - One line without its newline.
 * @returns The line as it would finally look.
 */
function resolveRewrites(line: string): string {
  let s = line;
  if (s.includes("\b")) {
    const out: string[] = [];
    for (const ch of s) {
      if (ch === "\b") out.pop();
      else out.push(ch);
    }
    s = out.join("");
  }
  if (s.includes("\r")) {
    const parts = s.split("\r").filter((p) => p.length > 0);
    s = parts.at(-1) ?? "";
  }
  return s;
}

/**
 * The shape of a line with its numbers taken out, so "Downloading 3/200" and "Downloading 4/200" match.
 *
 * @param line - The line.
 * @returns The line with every run of digits replaced by "#".
 */
function shapeOf(line: string): string {
  return line.replace(/\d+(?:\.\d+)?/g, "#");
}

/**
 * Folds runs of identical consecutive lines into one line with a count.
 *
 * @param lines - The lines.
 * @returns The folded lines.
 */
function foldRepeats(lines: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    let j = i + 1;
    while (j < lines.length && lines[j] === lines[i]) j++;
    const run = j - i;
    if (run > 1 && lines[i]!.trim()) out.push(`${lines[i]}  [×${run}]`);
    else out.push(lines[i]!);
    i = j;
  }
  return out;
}

/**
 * Folds runs of 3 or more lines that differ only in their numbers (counters, percentages, sizes) to the first and the
 * last line, with how many were left out between.
 *
 * @param lines - The lines.
 * @returns The folded lines.
 */
function foldCounters(lines: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    const shape = shapeOf(lines[i]!);
    let j = i + 1;
    if (shape.includes("#") && lines[i]!.trim()) while (j < lines.length && shapeOf(lines[j]!) === shape) j++;
    const run = j - i;
    if (run >= 3) out.push(lines[i]!, `  … [${run - 2} similar lines]`, lines[j - 1]!);
    else for (let k = i; k < j; k++) out.push(lines[k]!);
    i = j;
  }
  return out;
}

/**
 * Keeps the lines around errors and warnings and the closing lines; the gaps are marked with how many lines they held.
 *
 * @param lines - The lines.
 * @returns The kept lines.
 */
function keepImportant(lines: readonly string[]): string[] {
  if (lines.length < STRICT_MIN_LINES) return [...lines];
  const keep = new Uint8Array(lines.length);
  lines.forEach((line, i) => {
    if (!IMPORTANT.test(line)) return;
    for (let k = Math.max(0, i - STRICT_BEFORE); k <= Math.min(lines.length - 1, i + STRICT_AFTER); k++) keep[k] = 1;
  });
  for (let k = Math.max(0, lines.length - STRICT_TAIL); k < lines.length; k++) keep[k] = 1;
  const out: string[] = [];
  let gap = 0;
  for (let i = 0; i < lines.length; i++) {
    if (keep[i]) {
      if (gap) out.push(`  … [${gap} lines without errors or warnings]`);
      gap = 0;
      out.push(lines[i]!);
    } else gap++;
  }
  return out;
}

/**
 * Filters a command's output before the model sees it (see the file comment for what each level removes). The same
 * input and level always give the same result.
 *
 * @param output - The command's raw output (stdout and stderr as captured).
 * @param level - How much to remove; `off` returns the text as it is.
 * @returns The filtered text and the line counts before and after.
 */
export function filterTerminalOutput(output: string, level: OutputFilterLevel = "light"): FilteredOutput {
  return runFilter(output, level, () => undefined);
}

/**
 * The filter's stages; `check` runs between them and may throw {@link OverBudget} to stop.
 *
 * @param output - The raw output.
 * @param level - How much to remove.
 * @param check - Called between stages.
 * @returns The filtered text and the line counts.
 */
function runFilter(output: string, level: OutputFilterLevel, check: () => void): FilteredOutput {
  if (level === "off") {
    const n = output ? output.split("\n").length : 0;
    return { text: output, linesIn: n, linesOut: n };
  }
  let lines = output
    .replace(ANSI, "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => resolveRewrites(l).replace(CONTROL, "").replace(/\s+$/, ""));
  const linesIn = lines.length;
  check();
  if (level === "normal" || level === "strict") {
    lines = lines.filter((l) => !NOISE.some((re) => re.test(l)));
    check();
    const failing = lines.some((l) => FAIL.test(l));
    if (failing) {
      const passed = lines.filter((l) => PASS.test(l)).length;
      if (passed) {
        lines = lines.filter((l) => !PASS.test(l));
        lines.push(`[${passed} passing test lines hidden]`);
      }
    }
  }
  // Blank-line runs fold to one; leading and trailing blank lines go.
  lines = lines.filter((l, i) => l !== "" || (i > 0 && lines[i - 1] !== ""));
  while (lines.length && lines[0] === "") lines.shift();
  while (lines.length && lines.at(-1) === "") lines.pop();
  lines = foldRepeats(lines);
  check();
  if (level === "normal" || level === "strict") lines = foldCounters(lines);
  check();
  if (level === "strict") lines = keepImportant(lines);
  return { text: lines.join("\n"), linesIn, linesOut: lines.length };
}

/**
 * Whether a value is one of the filter levels.
 *
 * @param v - Any value (from a tool's input or a setting).
 * @returns True for "off", "light", "normal" or "strict".
 */
export function isOutputFilterLevel(v: unknown): v is OutputFilterLevel {
  return typeof v === "string" && (OUTPUT_FILTER_LEVELS as readonly string[]).includes(v);
}

/** The time {@link guardedFilter} may spend before it gives up and returns the raw output (Never Blocks). */
export const FILTER_BUDGET_MS = 25;

/** Thrown inside {@link runFilter} when the time budget is spent. */
class OverBudget extends Error {}

/** What {@link guardedFilter} returns: the text for the model and which guarantee decided it. */
export interface GuardedOutput extends FilteredOutput {
  /**
   * `filtered`: the filter's result was used. `raw-timeout`: the budget ran out, the raw output is used (Never Blocks).
   * `raw-not-smaller`: the filter saved nothing, the raw output is used (Never Worse). `off`: the level was off.
   */
  outcome: "filtered" | "raw-timeout" | "raw-not-smaller" | "off";
  /** How long the filter ran, in milliseconds. */
  ms: number;
  /** One line telling the model what was left out and how to see it all; empty when no line was left out (Nothing Hidden). */
  note: string;
}

/**
 * {@link filterTerminalOutput} with three guarantees, in the style of RTK:
 * - **Never Blocks**: the filter checks the clock between its stages and, past `budgetMs` (25 ms by default), stops and
 *   returns the raw output; a command's result is never held back by the filter.
 * - **Never Worse**: when the filtered text is not shorter than the raw text, the raw text is returned unchanged.
 * - **Nothing Hidden**: whenever lines were left out, `note` says how many and that `output_filter: "off"` shows them;
 *   every fold inside the text already carries its count (`[×3]`, `… [12 similar lines]`).
 *
 * Deterministic for the prompt cache except at the time limit, which only output far larger than usual (megabytes)
 * reaches.
 *
 * @param output - The command's raw output.
 * @param level - How much to remove.
 * @param budgetMs - The time budget in milliseconds.
 * @param now - The clock (tests pass their own).
 * @returns The text to show and how it was decided.
 */
export function guardedFilter(output: string, level: OutputFilterLevel = "light", budgetMs = FILTER_BUDGET_MS, now: () => number = () => performance.now()): GuardedOutput {
  const start = now();
  const raw = (outcome: GuardedOutput["outcome"]): GuardedOutput => {
    const n = output ? output.split("\n").length : 0;
    return { text: output, linesIn: n, linesOut: n, outcome, ms: now() - start, note: "" };
  };
  if (level === "off") return raw("off");
  let f: FilteredOutput;
  try {
    f = runFilter(output, level, () => {
      if (now() - start > budgetMs) throw new OverBudget();
    });
  } catch (e) {
    if (e instanceof OverBudget) return raw("raw-timeout");
    throw e;
  }
  if (f.text.length >= output.length) return raw("raw-not-smaller");
  const note = f.linesOut < f.linesIn ? `[${level} filter: ${f.linesOut} of ${f.linesIn} lines kept; output_filter "off" shows all]` : "";
  return { ...f, outcome: "filtered", ms: now() - start, note };
}
