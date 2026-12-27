/**
 * Golden fixtures for the Rust port (docs/KESHERD.md, "Identity tests"): the TypeScript writes one `JSON.stringify`
 * line per case, and `cargo test` must read and write the same bytes (apps/kesherd/crates/kesher-core/tests/golden.rs).
 * Made-up data only. A generator is a file in tools/identity/fixtures/; run one with
 * `node --conditions=source --import tsx tools/identity/fixtures/<name>.ts`.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Where the fixtures are kept; `KESHER_GOLDEN_DIR` lets a test write them elsewhere and compare. */
export const FIXTURES = process.env.KESHER_GOLDEN_DIR || join(dirname(fileURLToPath(import.meta.url)), "../../apps/kesherd/crates/kesher-core/tests/fixtures");

/**
 * Writes a fixture file, one case per line.
 *
 * @param {string} name - The file name without `.jsonl`.
 * @param {unknown[]} cases - The cases, in order.
 */
export function writeGolden(name, cases) {
  mkdirSync(FIXTURES, { recursive: true });
  writeFileSync(join(FIXTURES, `${name}.jsonl`), cases.map((c) => `${JSON.stringify(c)}\n`).join(""));
}

/**
 * Reads a fixture file.
 *
 * @param {string} name - The file name without `.jsonl`.
 * @returns {unknown[]} The cases.
 */
export function readGolden(name) {
  return readFileSync(join(FIXTURES, `${name}.jsonl`), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}
