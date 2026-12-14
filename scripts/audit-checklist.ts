/**
 * Writes docs/audits/audit-<version>.md: the 6-point manual checklist for the 5-release security + performance scan.
 *
 * Usage: pnpm audit:checklist [--from <sha-or-tag>] [--back 5]
 * Default range start: the commit of the release 5 releases before the latest `0.6.NN:` commit.
 */
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pickAuditRange, renderAuditChecklist } from "../packages/shared/src/audit-checklist.js";

const root = resolve(import.meta.dirname, "..");
const git = (...args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

const commits = git("log", "-n", "3000", "--format=%H %s").split("\n").filter(Boolean).map((l) => ({ sha: l.slice(0, l.indexOf(" ")), subject: l.slice(l.indexOf(" ") + 1) }));
const back = Number(arg("--back") ?? 5);
const range = pickAuditRange(commits, back);
if (!range) {
  console.error("No `0.6.NN:` release commit found in the history.");
  process.exit(1);
}
const from = arg("--from") ?? range.from;
const files = from ? git("diff", "--name-only", `${from}..HEAD`).split("\n").filter(Boolean) : [];
const out = resolve(root, "docs/audits", `audit-${range.version}.md`);
await mkdir(resolve(root, "docs/audits"), { recursive: true });
await writeFile(out, renderAuditChecklist(range.version, from, files, new Date().toISOString().slice(0, 10)), "utf8");
console.log(`wrote ${out} (${files.length} files since ${from ?? "unknown"})`);
