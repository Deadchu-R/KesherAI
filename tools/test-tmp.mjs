/**
 * Test preload (`node --import ./tools/test-tmp.mjs --test …`): gives every test process its own temp folder and deletes
 * it when the process ends, so tests that make `mkdtemp(tmpdir())` folders and forget to delete them cannot fill the
 * drive. (2026-12: `worker-XXXXXX` folders from self-work-worker.test.ts, one per run, took 166 GB of the PC's C drive.)
 *
 * The folder is named `kesher-test-<pid>-…`, so the app's temp janitor (packages/core/src/temp-janitor.ts) also deletes
 * it later when a killed process could not.
 */
/* global process, URL */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { isMainThread } from "node:worker_threads";
import { leakedNames, listNames } from "./temp-leaks.mjs";

// Child processes reuse process.execArgv; make this preload's path absolute so a child started in another folder
// (plugin hosts, workers) still finds it.
// Components import their stylesheet (ui/base.css); node loads it as an empty module in tests.
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);

const self = import.meta.url; // a file:// URL: --import needs a URL on Windows (d:\ is read as a scheme)
for (let i = 0; i < process.execArgv.length; i++) if (/(^|[\\/])test-tmp\.mjs$/.test(process.execArgv[i]) && process.execArgv[i] !== self) process.execArgv[i] = self;

// The real OS temp before the override: anything KesherAI-looking that appears there outside `mine` is a leak (a test that
// wrote to a fixed temp path, or a child that ignored TMPDIR). The process fails and names the test file.
// --test-force-exit calls process.exit() while the end of a test file's report may still wait in the async stdout pipe
// (Linux): that output is lost, so the counts differ from run to run and a failed test's name can vanish. Blocking writes
// leave nothing behind. Only the runner and its test files: other children keep the normal stdout.
const isTestFile = !!process.env.NODE_TEST_CONTEXT && /\.test\.[cm]?[jt]sx?$/.test(process.argv[1] ?? "");
if (isTestFile || process.execArgv.includes("--test")) process.stdout._handle?.setBlocking?.(true);

// A test file that ends early (a process.exit(0) in a test or in the code under test) would pass with its remaining
// tests never run: only the test runner may end a test file successfully.
if (isTestFile) {
  const exit = process.exit.bind(process);
  process.exit = (code) => {
    if (Number(code ?? process.exitCode ?? 0) === 0 && !new Error().stack?.split("\n")[2]?.includes("node:internal/test_runner")) {
      process.stderr.write(`TEST FILE DID NOT FINISH: ${process.argv[1]} called process.exit before all its tests ran\n`);
      return exit(1);
    }
    return exit(code);
  };
}

// The web app downloads only the language in use (apps/web/src/i18n.ts); its tests get both at once.
if (isTestFile && /[\\/]apps[\\/]web[\\/]/.test(process.argv[1])) await import(new URL("../apps/web/src/i18n-node.ts", import.meta.url).href);

const osTemp = tmpdir();
// A helper of a test (a plugin host, a worker thread, a spawned node) already lives in that test's folder: what shows up
// there while it runs is the test's own data folders, not a leak (under load the two overlap and the run failed). It
// still gets its own folder; the test file and the runner do the checking.
const isHelper = !isMainThread || (!isTestFile && !process.execArgv.includes("--test") && /^kesher-test-\d+-/.test(basename(osTemp)));
const before = listNames(osTemp);
// Its real name: Windows may give the temp folder in the short 8.3 spelling (RUNNER~1), which the code under test then
// expands, so recorded tests could not match the paths they made against the paths they got back.
const mine = realpathSync.native(mkdtempSync(join(tmpdir(), `kesher-test-${process.pid}-`)));
for (const k of ["TMPDIR", "TEMP", "TMP"]) process.env[k] = mine;

process.on("exit", () => {
  try {
    rmSync(mine, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    // locked on Windows: the janitor deletes it within hours
  }
  const leaked = isHelper ? [] : leakedNames(before, listNames(osTemp));
  if (leaked.length) {
    process.stderr.write(`TEMP LEAK in ${process.argv[1] ?? "(unknown test)"}: left ${leaked.slice(0, 10).join(", ")} in ${osTemp} (outside its own kesher-test-* folder)\n`);
    process.exitCode = 1;
  }
});
