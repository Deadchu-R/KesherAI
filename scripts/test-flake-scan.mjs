#!/usr/bin/env node
/**
 * Flaky-test scan: a tiny pattern search (no dependencies) for two classes of test failures that only show up in CI.
 *
 *  1. `import(<variable>)` with an absolute path. On Windows `import("C:\\x\\y.js")` fails (the drive letter reads as
 *     a URL scheme). Use `import(pathToFileURL(file).href)`. A line passes when it names `pathToFileURL`, ends the
 *     argument in `.href`, or loads a relative specifier written as a literal.
 *  2. A test asserting that a random string (ciphertext, base64, hex, id) does NOT contain a short literal made of
 *     base64 letters (under 8 characters). A random base64 text of a few hundred characters contains any 3-4 letter
 *     literal by chance now and then. Check the decoded bytes against a longer sentence, or check the structure.
 *  3. A fixed sleep (`await wait(30)`, `await sleep(30)`, `await new Promise((r) => setTimeout(r, 30))`) on a line of
 *     its own, directly followed by an assertion: it checks that something happened after "long enough", which fails on
 *     a slow runner. Poll with `waitFor(cond)` (packages/core/src/test-util.ts) on what should have happened. A wait that
 *     proves something did NOT happen (nothing to poll for) is marked `// flake-scan-ok: absence`.
 *
 * A line that is fine on purpose carries `// flake-scan-ok: <why>` (same line or the line above).
 *
 * Run: `pnpm test:flake-scan` (before a release, see docs/HANDOFF.md "Release recipe"). Exit code 1 lists the lines.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "vendor", "out", "release", ".turbo", "coverage"]);
const CODE = /\.(m?[jt]sx?)$/;
const TEST = /\.test\.(m?[jt]sx?)$/;
/** Names that usually hold random text: ciphertext, base64, hex, nonces, sealed envelopes. */
const RANDOM_NAME = /\b(?:\w+\.)*(?:ct|cipher\w*|sealed\w*|b64\w*|base64\w*|hex\w*|nonce|iv|env|envelope|blob|enc)\b/i;
/** Characters that can occur in base64 / base64url / hex text. Anything else (space, `#`, `:` …) can never match by chance. */
const B64_ONLY = /^[A-Za-z0-9+/=_-]+$/;
const SHORT = 8;

/** @returns Every code file under `dir` (skips build output and dependencies). */
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (CODE.test(name)) out.push(p);
  }
  return out;
}

/** @returns Class 1 findings for one file: dynamic imports of a variable that are not file URLs. */
export function scanImports(text) {
  const found = [];
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
    for (const m of line.matchAll(/\b(?:await|return)\s+import\(\s*(.*)$/g)) {
      const arg = m[1].trim();
      if (/^["'][^"']*["']\s*\)/.test(arg)) continue; // a literal specifier is fine
      if (/^`[^`$]*`\s*\)/.test(arg)) continue; // a template with nothing in it
      if (/pathToFileURL|\.href\b/.test(arg)) continue;
      if (/flake-scan-ok/.test(line) || /flake-scan-ok/.test(lines[i - 1] ?? "")) continue;
      found.push({ line: i + 1, why: "import() of a variable: wrap an absolute path in pathToFileURL(...).href", text: line.trim() });
    }
  });
  return found;
}

/** @returns Class 2 findings for one test file: "random text does not include a short literal" assertions. */
export function scanShortLiterals(text) {
  const found = [];
  const lines = text.split("\n");
  const pats = [
    // !x.includes("lit")   /  assert.ok(!x.includes("lit"))
    /!\s*([\w.$()[\]"'`, -]*?)\.includes\(\s*(["'`])([^"'`$\\]*)\2\s*\)/g,
    // x.includes("lit"), false   /  assert.equal(x.includes("lit"), false)
    /([\w.$()[\]"'`, -]*?)\.includes\(\s*(["'`])([^"'`$\\]*)\2\s*\)\s*,\s*false\b/g,
  ];
  lines.forEach((line, i) => {
    if (/^\s*(\/\/|\*)/.test(line)) return;
    if (/flake-scan-ok/.test(line) || /flake-scan-ok/.test(lines[i - 1] ?? "")) return;
    for (const re of pats) {
      for (const m of line.matchAll(re)) {
        const hay = m[1];
        const lit = m[3];
        if (lit.length >= SHORT || !B64_ONLY.test(lit)) continue;
        if (!RANDOM_NAME.test(hay)) continue;
        found.push({ line: i + 1, why: `random text must not "include" the short literal "${lit}": decode and use a longer sentence`, text: line.trim() });
      }
    }
    // assert.doesNotMatch(x.ct, /abc/)
    for (const m of line.matchAll(/doesNotMatch\(\s*([^,]+),\s*\/([^/]*)\/\w*\s*[,)]/g)) {
      const lit = m[2];
      if (lit.length >= SHORT || !B64_ONLY.test(lit) || !RANDOM_NAME.test(m[1])) continue;
      found.push({ line: i + 1, why: `random text must not match the short pattern /${lit}/`, text: line.trim() });
    }
  });
  return found;
}

/** @returns Class 3 findings for one test file: a statement-level fixed sleep followed at once by an assertion. */
export function scanFixedWaits(text) {
  const found = [];
  const lines = text.split("\n");
  const SLEEP = /^\s*await\s+(?:new Promise\(\(\w+\) => setTimeout\(\w+,\s*[\d_]+\)\)|(?:sleep|wait|delay|nap)\(\s*[\d_]+\s*\))\s*;?\s*(?:\/\/.*)?$/;
  lines.forEach((line, i) => {
    if (!SLEEP.test(line)) return;
    if (/flake-scan-ok/.test(line) || /flake-scan-ok/.test(lines[i - 1] ?? "")) return;
    const next = lines.slice(i + 1).find((l) => l.trim() && !/^\s*\/\//.test(l)) ?? "";
    if (!/^\s*(?:await\s+)?(?:assert\b|expect\()/.test(next)) return;
    found.push({ line: i + 1, why: "fixed sleep before an assertion: poll with waitFor(...) on what should have happened", text: line.trim() });
  });
  return found;
}

/** Scans the repository and prints the findings; exits 1 when there are any. */
function main() {
  let count = 0;
  for (const file of walk(ROOT)) {
    const text = readFileSync(file, "utf8");
    const rel = relative(ROOT, file).split(sep).join("/");
    if (rel === "packages/shared/src/test-flake-scan.test.ts") continue; // its samples are the bad patterns on purpose
    const hits = [...scanImports(text), ...(TEST.test(file) ? [...scanShortLiterals(text), ...scanFixedWaits(text)] : [])];
    for (const h of hits) {
      count++;
      console.log(`${rel}:${h.line}: ${h.why}\n    ${h.text.slice(0, 160)}`);
    }
  }
  if (count) {
    console.log(`\n${count} flaky-test pattern(s). Fix them, or mark a line that is fine on purpose with "// flake-scan-ok: <why>".`);
    process.exit(1);
  }
  console.log("test-flake-scan: no flaky patterns found.");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
