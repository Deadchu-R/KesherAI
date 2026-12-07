#!/usr/bin/env node
/**
 * Keeps Kesher Companion's copy of the shared update helpers equal to the source
 * (packages/shared/src/update-helpers.ts, companion-remote.ts and replace-file.ts). The Companion runs with Node's own modules only and ships a flat `dist`,
 * so it cannot import @kesher/shared; this makes the copy instead of letting it drift.
 *
 * `node tools/sync-companion-helpers.mjs` writes the copy; `--check` only compares (exit 1 when they differ).
 */
import process from "node:process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
/** The shared files the Companion keeps a byte-equal copy of (each has no imports). */
const FILES = ["update-helpers.ts", "companion-remote.ts", "replace-file.ts"];
let bad = false;
for (const name of FILES) {
  const from = join(root, "packages/shared/src", name);
  const to = join(root, "packages/companion/src", name);
  const source = readFileSync(from, "utf8");
  if (process.argv.includes("--check")) {
    if (!existsSync(to) || readFileSync(to, "utf8") !== source) {
      process.stderr.write(`packages/companion/src/${name} differs from packages/shared/src/${name}: run node tools/sync-companion-helpers.mjs\n`);
      bad = true;
    }
  } else {
    writeFileSync(to, source);
  }
}
if (bad) process.exit(1);
