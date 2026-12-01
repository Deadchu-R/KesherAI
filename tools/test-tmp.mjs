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
import { fileURLToPath } from "node:url";

// Child processes reuse process.execArgv; make this preload's path absolute so a child started in another folder
// (plugin hosts, workers) still finds it.
const self = fileURLToPath(import.meta.url);
for (let i = 0; i < process.execArgv.length; i++) if (/(^|[\\/])test-tmp\.mjs$/.test(process.execArgv[i]) && process.execArgv[i] !== self) process.execArgv[i] = self;

const mine = mkdtempSync(join(tmpdir(), `kesher-test-${process.pid}-`));
for (const k of ["TMPDIR", "TEMP", "TMP"]) process.env[k] = mine;

process.on("exit", () => {
  try {
    rmSync(mine, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    // locked on Windows: the janitor deletes it within hours
  }
});
