#!/usr/bin/env node
/**
 * Keeps Kesher Companion's copy of the shared update helpers equal to the source
 * (packages/shared/src/update-helpers.ts). The Companion runs with Node's own modules only and ships a flat `dist`,
 * so it cannot import @kesher/shared; this makes the copy instead of letting it drift.
 *
 * `node tools/sync-companion-helpers.mjs` writes the copy; `--check` only compares (exit 1 when they differ).
 */
import process from "node:process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const from = join(root, "packages/shared/src/update-helpers.ts");
const to = join(root, "packages/companion/src/update-helpers.ts");
const source = readFileSync(from, "utf8");
if (process.argv.includes("--check")) {
  if (!existsSync(to) || readFileSync(to, "utf8") !== source) {
    process.stderr.write("packages/companion/src/update-helpers.ts differs from packages/shared/src/update-helpers.ts: run node tools/sync-companion-helpers.mjs\n");
    process.exit(1);
  }
} else {
  writeFileSync(to, source);
}
