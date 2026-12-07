/**
 * Dependency gate: runs `pnpm audit --prod --json`, fails on high and critical advisories that are not on the ignore
 * list in docs/audit-ignore.json. An unreachable registry only prints a note (offline-safe).
 *
 * Usage: pnpm audit:check   (exit code 1 when something blocks)
 */
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { checkAudit, parseAuditIgnore } from "../packages/shared/src/audit-check.js";

const root = resolve(import.meta.dirname, "..");

let ignoreRaw: unknown;
try {
  ignoreRaw = JSON.parse(await readFile(resolve(root, "docs/audit-ignore.json"), "utf8"));
} catch {
  ignoreRaw = undefined; // No file: no exceptions.
}
const ignore = parseAuditIgnore(ignoreRaw);

// pnpm exits non-zero when it finds anything, so the exit code is not used; the JSON is.
const run = spawnSync("pnpm", ["audit", "--prod", "--json"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, shell: process.platform === "win32", timeout: 120_000 });
let parsed: unknown;
try {
  parsed = JSON.parse(run.stdout);
} catch {
  parsed = { error: { code: run.error ? "NO_PNPM_OUTPUT" : "UNPARSEABLE" } };
}

const result = checkAudit(parsed, ignore.entries, new Date().toISOString().slice(0, 10));
const findings = [...ignore.findings, ...result.findings];
for (const n of result.notes) console.log(`- ${n}`);
for (const f of findings) console.log(`✗ [${f.check}] ${f.message}`);
if (findings.length === 0) console.log("✓ no high or critical advisories in production dependencies (beyond the ignore list)");
process.exitCode = findings.length ? 1 : 0;
