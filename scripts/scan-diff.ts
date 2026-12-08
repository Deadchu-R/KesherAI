/**
 * The pattern half of the security and performance scan (due after every 5 builds, `pnpm release:check` says when):
 * reads what the commits since the last scan added and lists the lines the rules in packages/shared/src/scan-rules.ts
 * point at. Advisory: exit code 0 unless `--strict`. Usage: `pnpm scan:diff [--since <commit>] [--strict]`.
 */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { formatScanReport, parseDiffAdded, scanAddedLines } from "../packages/shared/src/scan-rules.js";

const root = resolve(import.meta.dirname, "..");
const git = (args: string[]): string => execFileSync("git", args, { cwd: root, maxBuffer: 256 * 1024 * 1024 }).toString("utf8");

const argv = process.argv.slice(2);
const given = argv.indexOf("--since") >= 0 ? argv[argv.indexOf("--since") + 1] : undefined;
// The last commit whose subject names a security scan; else the last 50 commits.
const lastScan = git(["log", "-n", "300", "--format=%H%x09%s"]).split("\n").find((l) => /scan/i.test(l.split("\t")[1] ?? "") && /security/i.test(l.split("\t")[1] ?? ""))?.split("\t")[0];
const base = given ?? lastScan ?? "HEAD~50";
if (!/^[\w.~^/-]+$/.test(base)) throw new Error("--since takes a commit, tag or branch name");

const diff = git(["diff", "-U0", "--no-color", "--diff-filter=AM", `${base}..HEAD`, "--", "*.ts", "*.tsx", "*.js", "*.mjs", "*.cjs"]);
const findings = scanAddedLines(parseDiffAdded(diff));
console.log(`Scan of the lines added since ${base.slice(0, 10)}: ${findings.length} pattern finding(s)`);
for (const line of formatScanReport(findings)) console.log(line);
process.exitCode = argv.includes("--strict") && findings.length ? 1 : 0;
