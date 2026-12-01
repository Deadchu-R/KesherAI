/**
 * Test preload (`node --import ./tools/test-tmp.mjs --test …`): gives every test process its own temp folder and deletes
 * it when the process ends, so tests that make `mkdtemp(tmpdir())` folders and forget to delete them cannot fill the
 * drive. (2026-12: `worker-XXXXXX` folders from self-work-worker.test.ts, one per run, took 166 GB of the PC's C drive.)
 *
 * The folder is named `kesher-test-<pid>-…`, so the app's temp janitor (packages/core/src/temp-janitor.ts) also deletes
 * it later when a killed process could not.
 */
/* global process */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { leakedNames, listNames } from "./temp-leaks.mjs";

// Child processes reuse process.execArgv; make this preload's path absolute so a child started in another folder
// (plugin hosts, workers) still finds it.
const self = import.meta.url; // a file:// URL: --import needs a URL on Windows (d:\ is read as a scheme)
for (let i = 0; i < process.execArgv.length; i++) if (/(^|[\\/])test-tmp\.mjs$/.test(process.execArgv[i]) && process.execArgv[i] !== self) process.execArgv[i] = self;

// The real OS temp before the override: anything KesherAI-looking that appears there outside `mine` is a leak (a test that
// wrote to a fixed temp path, or a child that ignored TMPDIR). The process fails and names the test file.
const osTemp = tmpdir();
const before = listNames(osTemp);
const mine = mkdtempSync(join(tmpdir(), `kesher-test-${process.pid}-`));
for (const k of ["TMPDIR", "TEMP", "TMP"]) process.env[k] = mine;

process.on("exit", () => {
  try {
    rmSync(mine, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    // locked on Windows: the janitor deletes it within hours
  }
  const leaked = leakedNames(before, listNames(osTemp));
  if (leaked.length) {
    process.stderr.write(`TEMP LEAK in ${process.argv[1] ?? "(unknown test)"}: left ${leaked.slice(0, 10).join(", ")} in ${osTemp} (outside its own kesher-test-* folder)\n`);
    process.exitCode = 1;
  }
});
