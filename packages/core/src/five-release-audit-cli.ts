/**
 * Runner for the every-5-releases audit: reads what the tools wrote into one folder, judges each gate
 * (`@kesher/shared` five-release-audit) and writes `five-release-audit-<version>.md` and `.json`.
 *
 * Usage (from the repository root):
 *   node --conditions=source --import tsx packages/core/src/five-release-audit-cli.ts [--dir audit-out] [--out docs/audits]
 *     [--version 0.6.NN] [--budgets docs/audits/five-release-budgets.json] [--build apps/web/dist] [--strict] [--run-audit]
 *
 * Files read from `--dir` (each missing one makes its gate `skipped`): `semgrep.json`, `codeql/*.sarif` (or `codeql.sarif`),
 * `npm-audit.json` (with `--run-audit`, `pnpm audit --prod --json` is run when it is missing), `lighthouse.json`,
 * `k6-summary.json`. The bundle gate measures `--build` itself. Exit code 1 when the overall result is `fail`.
 * The CI workflow is .github/workflows/five-release-audit.yml.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import {
  buildFiveReleaseReport,
  judgeBundle,
  judgeCodeql,
  judgeK6,
  judgeLighthouse,
  judgeNpmAudit,
  judgeSemgrep,
  parseFiveReleaseBudgets,
  renderFiveReleaseMarkdown,
  skippedGate,
  type BundleFile,
  type FiveReleaseGate,
} from "@kesher/shared";

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

const readJson = async (file: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return undefined;
  }
};

/** Every file under a folder, with its size. */
const walk = async (dir: string, base = dir): Promise<BundleFile[]> => {
  const out: BundleFile[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p, base)));
    else out.push({ path: relative(base, p).replace(/\\/g, "/"), bytes: (await stat(p)).size });
  }
  return out;
};

/** CodeQL writes one SARIF per language: merge their runs. */
const readSarif = async (dir: string): Promise<unknown> => {
  const runs: unknown[] = [];
  const folder = join(dir, "codeql");
  const files = existsSync(folder) ? (await readdir(folder)).filter((f) => f.endsWith(".sarif")).map((f) => join(folder, f)) : [];
  if (existsSync(join(dir, "codeql.sarif"))) files.push(join(dir, "codeql.sarif"));
  for (const f of files) {
    const s = (await readJson(f)) as { runs?: unknown[] } | undefined;
    if (Array.isArray(s?.runs)) runs.push(...s.runs);
  }
  return files.length ? { runs } : undefined;
};

const main = async (): Promise<void> => {
  const root = process.cwd();
  const dir = resolve(root, arg("--dir") ?? "audit-out");
  const outDir = resolve(root, arg("--out") ?? "docs/audits");
  const build = resolve(root, arg("--build") ?? "apps/web/dist");
  const strict = process.argv.includes("--strict");
  const version = arg("--version") ?? String(((await readJson(join(root, "package.json"))) as { version?: string } | undefined)?.version ?? "unknown");
  const budgets = parseFiveReleaseBudgets(await readJson(resolve(root, arg("--budgets") ?? "docs/audits/five-release-budgets.json")));
  const today = new Date().toISOString().slice(0, 10);
  const gates: FiveReleaseGate[] = [];

  const semgrep = await readJson(join(dir, "semgrep.json"));
  gates.push(semgrep ? judgeSemgrep(semgrep, budgets) : skippedGate("semgrep", "Semgrep", "semgrep.json missing"));

  const sarif = await readSarif(dir);
  gates.push(sarif ? judgeCodeql(sarif, budgets) : skippedGate("codeql", "CodeQL", "no SARIF in codeql/"));

  let audit = await readJson(join(dir, "npm-audit.json"));
  if (!audit && process.argv.includes("--run-audit")) {
    // pnpm exits non-zero when it finds anything, so only the JSON counts.
    const run = spawnSync("pnpm", ["audit", "--prod", "--json"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, shell: process.platform === "win32", timeout: 120_000 });
    try {
      audit = JSON.parse(run.stdout);
    } catch {
      audit = undefined;
    }
  }
  gates.push(audit ? judgeNpmAudit(audit, await readJson(join(root, "docs/audit-ignore.json")), today) : skippedGate("npm-audit", "Dependency audit", "npm-audit.json missing"));

  gates.push(existsSync(build) ? judgeBundle(await walk(build), budgets) : skippedGate("bundle", "Bundle size", `${relative(root, build)} not built`));

  const lhr = await readJson(join(dir, "lighthouse.json"));
  gates.push(lhr ? judgeLighthouse(lhr, budgets) : skippedGate("lighthouse", "Lighthouse", "lighthouse.json missing"));

  const k6 = await readJson(join(dir, "k6-summary.json"));
  gates.push(k6 ? judgeK6(k6, budgets) : skippedGate("k6", "k6 load", "k6-summary.json missing"));

  const report = buildFiveReleaseReport(version, today, gates, strict);
  await mkdir(outDir, { recursive: true });
  const base = join(outDir, `five-release-audit-${version}`);
  await writeFile(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  const md = renderFiveReleaseMarkdown(report);
  await writeFile(`${base}.md`, md, "utf8");
  console.log(md);
  console.log(`Wrote ${relative(root, base)}.md and .json`);
  if (report.overall === "fail") process.exitCode = 1;
};

void main();
